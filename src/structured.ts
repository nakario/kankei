import { Document } from './document'

export type StructuredSection = {
  key: string
  start: number
  end: number
  startLine: number
  endLine: number
  exact: string
  depth: number
}

const STRUCTURED_EXT_RE = /\.(json|ya?ml|toml)$/i

export function isStructuredFile(rel: string): boolean {
  return STRUCTURED_EXT_RE.test(rel)
}

function skipWs(text: string, i: number): number {
  while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++
  return i
}

function scanJsonString(text: string, i: number): number {
  if (text[i] !== '"') return -1
  i++
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"') return i + 1
    i++
  }
  return -1
}

function scanJsonValue(text: string, i: number): number {
  i = skipWs(text, i)
  if (i >= text.length) return -1
  const ch = text[i]
  if (ch === '"') return scanJsonString(text, i)
  if (ch === '{' || ch === '[') {
    const close = ch === '{' ? '}' : ']'
    let depth = 1
    i++
    while (i < text.length && depth > 0) {
      const c = text[i]
      if (c === '"') {
        i = scanJsonString(text, i)
        if (i < 0) return -1
        continue
      }
      if (c === ch) depth++
      else if (c === close) depth--
      i++
    }
    return depth === 0 ? i : -1
  }
  // primitive: true, false, null, number
  const start = i
  while (i < text.length && !/[\s,}\]]/.test(text[i])) i++
  return i > start ? i : -1
}

function parseJsonObjectEntries(
  text: string,
  objStart: number,
  prefix: string,
  depth: number,
  maxDepth: number,
  out: { key: string; start: number; end: number; depth: number }[],
) {
  let i = skipWs(text, objStart + 1)
  while (i < text.length && text[i] !== '}') {
    if (text[i] !== '"') return
    const keyStart = i
    const keyEnd = scanJsonString(text, i)
    if (keyEnd < 0) return
    let keyName: string
    try {
      keyName = JSON.parse(text.slice(keyStart, keyEnd))
    } catch {
      return
    }
    i = skipWs(text, keyEnd)
    if (text[i] !== ':') return
    const valStart = skipWs(text, i + 1)
    const valEnd = scanJsonValue(text, valStart)
    if (valEnd < 0) return
    const fullKey = prefix ? `${prefix}.${keyName}` : keyName
    out.push({ key: fullKey, start: keyStart, end: valEnd, depth })
    if (depth < maxDepth && text[valStart] === '{') {
      parseJsonObjectEntries(text, valStart, fullKey, depth + 1, maxDepth, out)
    }
    i = skipWs(text, valEnd)
    if (text[i] === ',') {
      i = skipWs(text, i + 1)
    } else if (text[i] === '}') {
      break
    } else {
      return
    }
  }
}

function parseJsonSections(doc: Document): StructuredSection[] {
  const text = doc.text
  const start = skipWs(text, 0)
  if (text[start] !== '{') return []
  const raw: { key: string; start: number; end: number; depth: number }[] = []
  parseJsonObjectEntries(text, start, '', 0, 1, raw)
  return raw.map((r) => ({
    key: r.key,
    start: r.start,
    end: r.end,
    startLine: doc.lineAt(r.start) + 1,
    endLine: doc.lineAt(Math.max(r.start, r.end - 1)) + 1,
    exact: text.slice(r.start, r.end),
    depth: r.depth,
  }))
}

function unquoteKey(raw: string): string {
  const t = raw.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

function parseYamlSections(doc: Document): StructuredSection[] {
  const text = doc.text
  const lines = doc.lines
  type YamlEntry = { key: string; lineIdx: number; indent: number; depth: number }
  const entries: YamlEntry[] = []
  let currentTop: string | undefined
  let childIndent: number | undefined

  for (let i = 0; i < lines.length; i++) {
    const r = doc.lineRange(i)
    const raw = text.slice(r.start, r.end)
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') continue
    const indent = raw.length - raw.trimStart().length
    const m = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:(?:\s|$)/.exec(trimmed)
    if (!m) {
      if (indent === 0) {
        currentTop = undefined
        childIndent = undefined
      }
      continue
    }
    const name = unquoteKey(m[1])
    if (indent === 0) {
      currentTop = name
      childIndent = undefined
      entries.push({ key: name, lineIdx: i, indent: 0, depth: 0 })
    } else if (currentTop) {
      if (childIndent === undefined) childIndent = indent
      if (indent === childIndent) {
        entries.push({ key: `${currentTop}.${name}`, lineIdx: i, indent, depth: 1 })
      }
    }
  }

  const out: StructuredSection[] = []
  for (let idx = 0; idx < entries.length; idx++) {
    const cur = entries[idx]
    let endLineIdx = lines.length - 1
    for (let j = idx + 1; j < entries.length; j++) {
      if (entries[j].indent <= cur.indent) {
        endLineIdx = entries[j].lineIdx - 1
        break
      }
    }
    // Trim trailing blank / comment / document-end lines.
    while (endLineIdx > cur.lineIdx) {
      const r = doc.lineRange(endLineIdx)
      const t = text.slice(r.start, r.end).trim()
      if (!t || t.startsWith('#') || t === '---' || t === '...') endLineIdx--
      else break
    }
    const startOff = doc.lineRange(cur.lineIdx).start + cur.indent
    const endOff = doc.lineRange(endLineIdx).end
    if (endOff <= startOff) continue
    out.push({
      key: cur.key,
      start: startOff,
      end: endOff,
      startLine: cur.lineIdx + 1,
      endLine: endLineIdx + 1,
      exact: text.slice(startOff, endOff),
      depth: cur.depth,
    })
  }
  return out
}

function parseTomlSections(doc: Document): StructuredSection[] {
  const text = doc.text
  const lines = doc.lines
  const headers: { key: string; lineIdx: number }[] = []
  const topKeys: { key: string; lineIdx: number }[] = []
  let seenHeader = false

  for (let i = 0; i < lines.length; i++) {
    const r = doc.lineRange(i)
    const raw = text.slice(r.start, r.end)
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const hm = /^\[\[?\s*([^\]#]+?)\s*\]?\]\s*(?:#.*)?$/.exec(trimmed)
    if (hm) {
      seenHeader = true
      headers.push({ key: hm[1].trim(), lineIdx: i })
      continue
    }
    if (!seenHeader) {
      const km = /^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=/.exec(trimmed)
      if (km) topKeys.push({ key: unquoteKey(km[1]), lineIdx: i })
    }
  }

  const out: StructuredSection[] = []
  for (const k of topKeys) {
    const r = doc.lineRange(k.lineIdx)
    if (r.end > r.start) {
      out.push({
        key: k.key,
        start: r.start,
        end: r.end,
        startLine: k.lineIdx + 1,
        endLine: k.lineIdx + 1,
        exact: text.slice(r.start, r.end),
        depth: 0,
      })
    }
  }
  for (let idx = 0; idx < headers.length; idx++) {
    const cur = headers[idx]
    let endLineIdx = idx + 1 < headers.length ? headers[idx + 1].lineIdx - 1 : lines.length - 1
    while (endLineIdx > cur.lineIdx) {
      const r = doc.lineRange(endLineIdx)
      const t = text.slice(r.start, r.end).trim()
      if (!t || t.startsWith('#')) endLineIdx--
      else break
    }
    const startOff = doc.lineRange(cur.lineIdx).start
    const endOff = doc.lineRange(endLineIdx).end
    if (endOff <= startOff) continue
    out.push({
      key: cur.key,
      start: startOff,
      end: endOff,
      startLine: cur.lineIdx + 1,
      endLine: endLineIdx + 1,
      exact: text.slice(startOff, endOff),
      depth: cur.key.includes('.') ? 1 : 0,
    })
  }
  return out
}

export function parseStructuredSections(doc: Document): StructuredSection[] {
  if (!doc.text || !isStructuredFile(doc.path)) return []
  const ext = doc.path.toLowerCase().split('.').pop()
  if (ext === 'json') return parseJsonSections(doc)
  if (ext === 'yaml' || ext === 'yml') return parseYamlSections(doc)
  if (ext === 'toml') return parseTomlSections(doc)
  return []
}

export function findStructuredSection(doc: Document, key: string): StructuredSection | undefined {
  const sections = parseStructuredSections(doc)
  const exact = sections.filter((s) => s.key === key)
  if (exact.length === 1) return exact[0]
  const lower = key.toLowerCase()
  const ci = sections.filter((s) => s.key.toLowerCase() === lower)
  if (ci.length === 1) return ci[0]
  return undefined
}
