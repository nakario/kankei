import fs from 'node:fs'
import path from 'node:path'
import { createLink } from './actions'
import { Document } from './document'
import { Endpoint, fail, Link, shape } from './model'
import { assertPath, Workspace } from './storage'

export const MAX_SCIP_BYTES = 64 * 1024 * 1024
export const DEFAULT_SCIP_MAX_LINKS = 1000
export const MAX_SCIP_LINKS = 50000

const SCIP_ROLE_DEFINITION = 0x1
const SCIP_ROLE_FORWARD_DEFINITION = 0x40
const MAX_TEXT_SPAN = 16384

export type ScipPositionEncoding = 0 | 1 | 2 | 3

export type ScipMetadata = {
  version: number
  toolName?: string
  toolVersion?: string
  projectRoot?: string
}

export type ScipOccurrence = {
  range: number[]
  symbol: string
  symbolRoles: number
}

export type ScipDocument = {
  relativePath: string
  language: string
  positionEncoding: ScipPositionEncoding
  occurrences: ScipOccurrence[]
}

export type ScipIndex = {
  metadata?: ScipMetadata
  documents: ScipDocument[]
}

export type CaptureScipOptions = {
  file?: string
  symbol?: string
  includeSameFile?: boolean
  maxLinks?: number
}

export type CaptureScipResult = {
  captured: number
  links: Link[]
  stats: {
    documents: number
    indexedDocuments: number
    skippedDocuments: number
    skippedAmbiguousSymbols: number
  }
}

type Spec = Exclude<Endpoint, string>

class ProtoReader {
  pos: number
  readonly end: number
  constructor(
    readonly buf: Buffer,
    start = 0,
    end = buf.length,
  ) {
    this.pos = start
    this.end = end
  }
  eof() {
    return this.pos >= this.end
  }
  varintBigInt(): bigint {
    let result = 0n
    let shift = 0n
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) fail('badScip', 'Truncated varint in SCIP index')
      const b = this.buf[this.pos++]
      result |= BigInt(b & 0x7f) << shift
      if ((b & 0x80) === 0) return result
      shift += 7n
    }
    fail('badScip', 'Malformed varint in SCIP index')
  }
  int32(): number {
    return Number(BigInt.asIntN(32, this.varintBigInt()))
  }
  uint32(): number {
    const v = this.varintBigInt()
    if (v > 0xffffffffn) fail('badScip', 'Integer overflow in SCIP index')
    return Number(v)
  }
  bytes(): { start: number; end: number } {
    const len = this.uint32()
    const start = this.pos
    const end = start + len
    if (end > this.end) fail('badScip', 'Truncated length-delimited field in SCIP index')
    this.pos = end
    return { start, end }
  }
  string(): string {
    const { start, end } = this.bytes()
    return this.buf.toString('utf8', start, end)
  }
  skip(wireType: number) {
    if (wireType === 0) {
      this.varintBigInt()
    } else if (wireType === 1) {
      if (this.pos + 8 > this.end) fail('badScip', 'Truncated 64-bit field in SCIP index')
      this.pos += 8
    } else if (wireType === 2) {
      this.bytes()
    } else if (wireType === 5) {
      if (this.pos + 4 > this.end) fail('badScip', 'Truncated 32-bit field in SCIP index')
      this.pos += 4
    } else {
      fail('badScip', 'Unsupported protobuf wire type ' + wireType)
    }
  }
}

function parseToolInfo(buf: Buffer, start: number, end: number) {
  const r = new ProtoReader(buf, start, end)
  let name: string | undefined
  let version: string | undefined
  while (!r.eof()) {
    const tag = r.uint32()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 2) name = r.string()
    else if (field === 2 && wire === 2) version = r.string()
    else r.skip(wire)
  }
  return { name, version }
}

function parseMetadata(buf: Buffer, start: number, end: number): ScipMetadata {
  const r = new ProtoReader(buf, start, end)
  const meta: ScipMetadata = { version: 0 }
  while (!r.eof()) {
    const tag = r.uint32()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 0) meta.version = r.int32()
    else if (field === 2 && wire === 2) {
      const slice = r.bytes()
      const tool = parseToolInfo(buf, slice.start, slice.end)
      if (tool.name) meta.toolName = tool.name
      if (tool.version) meta.toolVersion = tool.version
    } else if (field === 3 && wire === 2) meta.projectRoot = r.string()
    else r.skip(wire)
  }
  return meta
}

function parseOccurrence(buf: Buffer, start: number, end: number): ScipOccurrence {
  const r = new ProtoReader(buf, start, end)
  const range: number[] = []
  let symbol = ''
  let symbolRoles = 0
  while (!r.eof()) {
    const tag = r.uint32()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 2) {
      const slice = r.bytes()
      const packed = new ProtoReader(buf, slice.start, slice.end)
      while (!packed.eof()) range.push(packed.int32())
    } else if (field === 1 && wire === 0) {
      range.push(r.int32())
    } else if (field === 2 && wire === 2) {
      symbol = r.string()
    } else if (field === 3 && wire === 0) {
      symbolRoles = r.int32()
    } else {
      r.skip(wire)
    }
  }
  return { range, symbol, symbolRoles }
}

function parseDocument(buf: Buffer, start: number, end: number): ScipDocument {
  const r = new ProtoReader(buf, start, end)
  let relativePath = ''
  let language = ''
  let positionEncoding: ScipPositionEncoding = 0
  const occurrences: ScipOccurrence[] = []
  while (!r.eof()) {
    const tag = r.uint32()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 2) relativePath = r.string()
    else if (field === 2 && wire === 2) {
      const slice = r.bytes()
      occurrences.push(parseOccurrence(buf, slice.start, slice.end))
    } else if (field === 4 && wire === 2) language = r.string()
    else if (field === 6 && wire === 0) {
      const enc = r.int32()
      positionEncoding = enc === 1 || enc === 2 || enc === 3 ? enc : 0
    } else {
      r.skip(wire)
    }
  }
  return { relativePath, language, positionEncoding, occurrences }
}

export function parseScipIndex(data: Buffer): ScipIndex {
  const r = new ProtoReader(data)
  let metadata: ScipMetadata | undefined
  const documents: ScipDocument[] = []
  while (!r.eof()) {
    const tag = r.uint32()
    const field = tag >>> 3
    const wire = tag & 7
    if (field === 1 && wire === 2) {
      const slice = r.bytes()
      metadata = parseMetadata(data, slice.start, slice.end)
    } else if (field === 2 && wire === 2) {
      const slice = r.bytes()
      documents.push(parseDocument(data, slice.start, slice.end))
    } else {
      r.skip(wire)
    }
  }
  return { metadata, documents }
}

function utf8Boundary(bytes: Buffer, n: number) {
  return n === bytes.length || (bytes[n] & 0xc0) !== 0x80
}

function byteOffset(doc: Document, line: number, character: number, encoding: ScipPositionEncoding): number | undefined {
  if (!Number.isInteger(line) || !Number.isInteger(character) || line < 0 || character < 0) return undefined
  if (line >= doc.lines.length) return undefined
  const { start: lineStartU16, end: lineEndU16 } = doc.lineRange(line)
  if (encoding === 2) {
    const bom = line === 0 && doc.text.startsWith('\ufeff') ? 1 : 0
    const u16 = lineStartU16 + bom + character
    if (u16 > lineEndU16) return undefined
    try {
      return doc.byte(u16)
    } catch {
      return undefined
    }
  }
  if (encoding === 3) {
    let u16 = lineStartU16
    let remaining = character
    while (remaining > 0 && u16 < lineEndU16) {
      const cp = doc.text.codePointAt(u16)!
      u16 += cp > 0xffff ? 2 : 1
      remaining--
    }
    if (remaining > 0) return undefined
    try {
      return doc.byte(u16)
    } catch {
      return undefined
    }
  }
  // UTF-8 code unit offset from line start (SCIP default when Unspecified or 1).
  const lineStartByte = doc.byte(lineStartU16)
  const lineEndByte = doc.byte(lineEndU16)
  const target = lineStartByte + character
  if (target < lineStartByte || target > lineEndByte || !utf8Boundary(doc.data, target)) return undefined
  return target
}

function occurrenceToSpec(
  doc: Document,
  revision: string,
  range: number[],
  encoding: ScipPositionEncoding,
): Spec | undefined {
  if (range.length !== 3 && range.length !== 4) return undefined
  const startLine = range[0]
  const startChar = range[1]
  const endLine = range.length === 3 ? startLine : range[2]
  const endChar = range.length === 3 ? range[2] : range[3]
  const start = byteOffset(doc, startLine, startChar, encoding)
  const end = byteOffset(doc, endLine, endChar, encoding)
  if (start === undefined || end === undefined || end <= start || end - start > MAX_TEXT_SPAN) return undefined
  return { path: doc.path, revision, selector: { kind: 'text', start, end } }
}

function normalizeRelativePath(raw: string): string | undefined {
  const cleaned = raw.replace(/^\.\//, '')
  try {
    assertPath(cleaned)
    return cleaned
  } catch {
    return undefined
  }
}

const specKey = (s: Spec) => JSON.stringify([s.path, shape(s.selector)])

function readScipFile(scipFile: string): Buffer {
  const resolved = path.resolve(scipFile)
  let st: fs.Stats
  try {
    st = fs.statSync(resolved)
  } catch {
    fail('notFound', 'SCIP index file not found: ' + scipFile)
  }
  if (!st.isFile()) fail('badParams', 'SCIP index path must be a regular file: ' + scipFile)
  if (st.size > MAX_SCIP_BYTES)
    fail('tooLarge', `SCIP index exceeds ${Math.round(MAX_SCIP_BYTES / (1024 * 1024))} MiB limit`)
  return fs.readFileSync(resolved)
}

export async function captureScip(
  ws: Workspace,
  scipFile: string,
  options: CaptureScipOptions = {},
): Promise<CaptureScipResult> {
  const maxLinks = options.maxLinks ?? DEFAULT_SCIP_MAX_LINKS
  if (!Number.isInteger(maxLinks) || maxLinks < 1 || maxLinks > MAX_SCIP_LINKS) {
    fail('badParams', `maxLinks must be an integer between 1 and ${MAX_SCIP_LINKS}`)
  }
  let filterFile: string | undefined
  if (options.file !== undefined) {
    const normalized = normalizeRelativePath(options.file)
    if (!normalized) fail('unsafePath', 'Invalid --file path: ' + options.file)
    filterFile = normalized
  }

  const data = readScipFile(scipFile)
  const index = parseScipIndex(data)
  const before = ws.load()
  const cfg = ws.config()
  const trackedFiles = new Set(ws.listFiles())
  const resourcesByPath = new Map(before.resources.map((r) => [r.path, r]))
  const docs = new Map<string, { doc: Document; revision: string }>()
  const definitions = new Map<string, Map<string, Spec>>()
  const references = new Map<string, Map<string, Spec>>()
  let skippedDocuments = 0

  for (const scipDoc of index.documents) {
    const rel = normalizeRelativePath(scipDoc.relativePath)
    if (!rel) {
      skippedDocuments++
      continue
    }
    const resource = resourcesByPath.get(rel)
    if (!resource && !trackedFiles.has(rel)) {
      skippedDocuments++
      continue
    }
    let loaded = docs.get(rel)
    if (!loaded) {
      let doc: Document
      if (resource) {
        doc = ws.current(rel, resource.revision)
      } else {
        try {
          doc = ws.read(rel, cfg.languages)
        } catch {
          skippedDocuments++
          continue
        }
      }
      if (!doc.text) {
        skippedDocuments++
        continue
      }
      loaded = { doc, revision: resource ? resource.revision : doc.info.revision }
      docs.set(rel, loaded)
    }

    for (const occ of scipDoc.occurrences) {
      if (!occ.symbol || occ.symbol.startsWith('local ')) continue
      const spec = occurrenceToSpec(loaded.doc, loaded.revision, occ.range, scipDoc.positionEncoding)
      if (!spec) continue
      const k = specKey(spec)
      const isDef = (occ.symbolRoles & SCIP_ROLE_DEFINITION) !== 0
      const isForwardDef = (occ.symbolRoles & SCIP_ROLE_FORWARD_DEFINITION) !== 0
      if (isDef && !isForwardDef) {
        let map = definitions.get(occ.symbol)
        if (!map) {
          map = new Map()
          definitions.set(occ.symbol, map)
        }
        map.set(k, spec)
      } else if (!isDef) {
        let map = references.get(occ.symbol)
        if (!map) {
          map = new Map()
          references.set(occ.symbol, map)
        }
        map.set(k, spec)
      }
    }
  }

  let skippedAmbiguousSymbols = 0
  const edges: { source: Spec; target: Spec; symbol: string }[] = []
  const seenEdges = new Set<string>()
  const sortedSymbols = [...references.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

  for (const symbol of sortedSymbols) {
    if (options.symbol && !symbol.includes(options.symbol)) continue
    const defs = definitions.get(symbol)
    if (!defs || defs.size === 0) continue
    if (defs.size > 1) {
      skippedAmbiguousSymbols++
      continue
    }
    const target = [...defs.values()][0]
    const targetKey = specKey(target)
    const refs = references.get(symbol)!
    for (const [sourceKey, source] of refs) {
      if (sourceKey === targetKey) continue
      if (!options.includeSameFile && source.path === target.path) continue
      if (filterFile && source.path !== filterFile && target.path !== filterFile) continue
      const edgeKey = sourceKey + '\0' + targetKey
      if (seenEdges.has(edgeKey)) continue
      seenEdges.add(edgeKey)
      edges.push({ source, target, symbol })
      if (edges.length > maxLinks) {
        fail(
          'tooLarge',
          `SCIP capture matched more than ${maxLinks} references. Narrow with --file or --symbol, or raise --max-links (up to ${MAX_SCIP_LINKS})`,
        )
      }
    }
  }

  if (!edges.length) fail('notFound', 'No indexed local SCIP references matched')

  const links = await ws.update((g) => {
    for (const [rel, { revision }] of docs) ws.current(rel, revision)
    return edges.map(({ source, target, symbol }) => {
      const evidence = ('scip:' + symbol).slice(0, 2000)
      return createLink(ws, g, source, target, 'references', 'capture', { evidence })
    })
  })

  return {
    captured: links.length,
    links,
    stats: {
      documents: index.documents.length,
      indexedDocuments: docs.size,
      skippedDocuments,
      skippedAmbiguousSymbols,
    },
  }
}
