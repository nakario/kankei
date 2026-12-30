import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import ignore from 'ignore'
import { Config, Diagnostic, Graph, empty, fail, hash, pair, Binding } from './model'
import { Document, formatOf, MAX_ASSET, MAX_TEXT } from './document'

// Generated from the distributed schema at build time, no dynamic compilation at runtime.
const validate = require('./validate.cjs')
const MAX_GRAPH = 96 * 1024 * 1024
const excluded = new Set([
  '.git',
  '.kankei',
  '.hg',
  '.svn',
  'node_modules',
  'target',
  'vendor',
  'dist',
  'build',
  'coverage',
  '__pycache__',
  'venv',
  'out',
])
const isMissing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
export function assertPath(p: string) {
  if (
    typeof p !== 'string' ||
    p.length > 4096 ||
    /[:\\\0-\x1f]/.test(p) ||
    p
      .split('/')
      .some(
        (k) =>
          !k ||
          k === '.' ||
          k === '..' ||
          ['.git', '.kankei'].includes(k.toLowerCase()) ||
          /[ .]$/.test(k) ||
          /^(con|aux|prn|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(k),
      )
  )
    fail('unsafePath', 'Expected a relative workspace path without traversal or reserved names')
}

function validateBinding(b: Binding) {
  if (
    b.kind === 'text' &&
    (Buffer.byteLength(b.exact) !== b.end - b.start ||
      b.end - b.start > 16384 ||
      Buffer.byteLength(b.prefix) > 96 ||
      Buffer.byteLength(b.suffix) > 96)
  )
    fail('invalidGraph', 'Invalid UTF-8 span or context')
}
export function checkGraph(value: unknown): asserts value is Graph {
  if (!validate(value)) fail('invalidGraph', 'Schema error: ' + JSON.stringify(validate.errors?.slice(0, 4)))
  const g = value as Graph
  const r = new Map(g.resources.map((e) => [e.path, e]))
  const a = new Map(g.anchors.map((e) => [e.id, e]))
  if (
    r.size !== g.resources.length ||
    a.size !== g.anchors.length ||
    new Set(g.links.map((l) => l.id)).size !== g.links.length ||
    new Set(g.links.map(pair)).size !== g.links.length
  )
    fail('invalidGraph', 'Duplicate resource, anchor or link')
  for (const file of g.resources) assertPath(file.path)
  for (const anchor of g.anchors) {
    assertPath(anchor.path)
    const file = r.get(anchor.path)
    validateBinding(anchor.binding)
    const kind = anchor.kind === 'region' ? 'rect' : anchor.kind === 'file' ? 'file' : 'text'
    if (anchor.binding.kind !== kind) fail('invalidGraph', 'Mismatched selector ' + anchor.id)
    if ((anchor.status === 'review') !== !!anchor.candidates?.length)
      fail('invalidGraph', 'Candidate list does not match status ' + anchor.id)
    if (
      anchor.status === 'resolved' &&
      (!file ||
        file.revision !== anchor.binding.revision ||
        (anchor.binding.kind === 'text' && anchor.binding.end > file.size))
    )
      fail('invalidGraph', 'Invalid current binding ' + anchor.id)
    for (const c of anchor.candidates ?? []) {
      validateBinding(c.binding)
      if (c.binding.revision !== file?.revision) fail('invalidGraph', 'Outdated candidate ' + anchor.id)
    }
  }
  for (const l of g.links) {
    if (!a.has(l.source) || !a.has(l.target) || l.source === l.target)
      fail('invalidGraph', 'Invalid link endpoints ' + l.id)
    if (l.status === 'active' && [l.source, l.target].some((id) => a.get(id)?.status !== 'resolved'))
      fail('invalidGraph', 'Active link has an unconfirmed endpoint ' + l.id)
  }
}

function readFile(file: string, limit: number) {
  const st = fs.lstatSync(file)
  if (!st.isFile() || st.size > limit)
    fail('unsupportedFile', 'Expected a regular file up to ' + limit + ' bytes')
  return fs.readFileSync(file)
}
export function readGraph(file: string) {
  const g: unknown = JSON.parse(readFile(file, MAX_GRAPH).toString('utf8'))
  checkGraph(g)
  return g
}

export class Workspace {
  readonly root: string
  readonly dir: string
  readonly file: string
  constructor(root: string) {
    this.root = fs.realpathSync(root)
    if (!fs.statSync(this.root).isDirectory()) fail('unsafePath', 'Expected a workspace directory')
    this.dir = path.join(this.root, '.kankei')
    this.file = path.join(this.dir, 'index.json')
  }
  absolute(rel: string) {
    assertPath(rel)
    let file = this.root
    for (const part of rel.split('/')) {
      file = path.join(file, part)
      if (fs.lstatSync(file).isSymbolicLink()) fail('unsafePath', 'Symlinks are not supported: ' + rel)
    }
    return file
  }
  read(rel: string) {
    return new Document(rel, readFile(this.absolute(rel), MAX_ASSET))
  }
  current(rel: string, revision: string) {
    let doc: Document
    try {
      doc = this.read(rel)
    } catch (e) {
      if (isMissing(e)) fail('revisionMismatch', 'File missing: ' + rel)
      throw e
    }
    if (doc.info.revision !== revision) fail('revisionMismatch', 'File changed. Index again: ' + rel)
    return doc
  }
  private meta(create = false) {
    if (create)
      try {
        fs.mkdirSync(this.dir, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    if (!fs.lstatSync(this.dir).isDirectory()) fail('unsafePath', '.kankei must be a real directory')
  }
  hasIndex() {
    return fs.existsSync(this.file)
  }
  load(optional = false) {
    try {
      this.meta()
      return readGraph(this.file)
    } catch (e) {
      if (!isMissing(e)) throw e
      if (optional) return empty()
      return fail('notIndexed', 'Run kankei index first')
    }
  }
  async update<T>(change: (g: Graph) => T | Promise<T>, init = false) {
    this.meta(true)
    const lock = path.join(this.dir, 'write.lock')
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        fail('busy', 'Index is locked. Retry after the other writer finishes.')
      throw e
    }
    const tmp = path.join(this.dir, randomUUID() + '.tmp')
    try {
      const g = this.load(init)
      const result = await change(g)
      checkGraph(g)
      const json = JSON.stringify(g) + '\n'
      if (Buffer.byteLength(json) > MAX_GRAPH)
        fail('tooLarge', 'Index too large. Narrow the workspace with .kankeiignore')
      fs.writeFileSync(tmp, json, { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, this.file)
      return result
    } finally {
      try {
        fs.unlinkSync(tmp)
      } catch {}
      fs.unlinkSync(lock)
    }
  }
  private optionalAt(rel: string) {
    try {
      const full = path.join(this.root, ...rel.split('/'))
      const st = fs.lstatSync(full)
      if (!st.isFile() || st.isSymbolicLink() || st.size > 65536) return undefined
      return fs.readFileSync(full, 'utf8')
    } catch (e) {
      if (isMissing(e)) return undefined
      throw e
    }
  }
  private optional(name: string) {
    try {
      return readFile(this.absolute(name), 65536).toString('utf8')
    } catch (e) {
      if (isMissing(e)) return undefined
      throw e
    }
  }
  private collectIgnoreChain(dir: string, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) {
    const gi = this.optionalAt(dir + '.gitignore')
    const ii = this.optionalAt(dir + '.kankeiignore')
    if (!gi && !ii) return chain
    const rules = ignore()
    if (gi) rules.add(gi)
    if (ii) rules.add(ii)
    return [...chain, { prefix: dir, rules }]
  }
  private isIgnored(p: string, isDir: boolean, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) {
    for (const { prefix, rules } of chain) {
      const rel = p.slice(prefix.length)
      if (rel && rules.ignores(rel + (isDir ? '/' : ''))) return true
    }
    return false
  }
  policy() {
    const items: [string, string | null][] = [['kankei.config.json', this.optional('kankei.config.json') ?? null]]
    let entries = 0
    const walk = (dir: string, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) => {
      const nextChain = this.collectIgnoreChain(dir, chain)
      for (const name of ['.gitignore', '.kankeiignore']) {
        const content = this.optionalAt(dir + name)
        if (content !== undefined) items.push([dir + name, content])
      }
      for (const entry of fs
        .readdirSync(path.join(this.root, dir), { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (++entries > 50000) fail('tooLarge', 'Too many entries. Use .kankeiignore')
        const p = dir + entry.name
        if (
          entry.name.startsWith('.') ||
          excluded.has(entry.name) ||
          entry.isSymbolicLink() ||
          !entry.isDirectory() ||
          this.isIgnored(p, true, nextChain)
        )
          continue
        try {
          assertPath(p)
        } catch {
          continue
        }
        walk(p + '/', nextChain)
      }
    }
    walk('', [])
    return hash(JSON.stringify(items))
  }
  config(): Config {
    const raw = this.optional('kankei.config.json')
    if (raw === undefined) return {}
    const obj = JSON.parse(raw)
    if (
      !obj ||
      Array.isArray(obj) ||
      typeof obj !== 'object' ||
      Object.keys(obj).some((k) => !['mentions', 'services'].includes(k)) ||
      ('mentions' in obj && typeof obj.mentions !== 'boolean') ||
      ('services' in obj && !Array.isArray(obj.services))
    )
      fail('badConfig', 'Invalid kankei.config.json')
    const names = new Set()
    for (const s of obj.services ?? []) {
      if (
        !s ||
        typeof s.name !== 'string' ||
        !s.name ||
        names.has(s.name) ||
        !Array.isArray(s.clients) ||
        !Array.isArray(s.servers)
      )
        fail('badConfig', 'Each service needs a unique name, clients and servers')
      names.add(s.name)
      for (const p of [...s.clients, ...s.servers]) assertPath(p)
    }
    return obj
  }
  scan(extra: Set<string>, diagnostics: Diagnostic[]) {
    const docs = new Map<string, Document>()
    let bytes = 0,
      entries = 0
    // Ignore rules are evaluated once during traversal (supporting nested .gitignore and .kankeiignore).
    // A document may request a non-code target only if its path was admitted by this traversal.
    const assets = new Set<string>()
    const include = (p: string) => {
      const fmt = formatOf(p)
      const size = fs.lstatSync(this.absolute(p)).size
      if (size > (['asset', 'png'].includes(fmt) ? MAX_ASSET : MAX_TEXT)) {
        diagnostics.push({ path: p, message: 'Size limit exceeded' })
        return
      }
      if ((bytes += size) > 64 * 1024 * 1024 || docs.size >= 5000)
        fail('tooLarge', 'Index limit (5000 files, 64 MiB). Use .kankeiignore')
      const doc = this.read(p)
      if (doc.data.length && !doc.text && !['asset', 'png'].includes(fmt)) {
        diagnostics.push({ path: p, message: 'Expected UTF-8 text' })
        return
      }
      docs.set(p, doc)
      return doc
    }
    const visit = (dir: string, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) => {
      const nextChain = this.collectIgnoreChain(dir, chain)
      for (const entry of fs
        .readdirSync(path.join(this.root, dir), { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (++entries > 50000) fail('tooLarge', 'Too many entries. Use .kankeiignore')
        const p = dir + entry.name
        if (
          entry.name.startsWith('.') ||
          excluded.has(entry.name) ||
          entry.isSymbolicLink() ||
          this.isIgnored(p, entry.isDirectory(), nextChain)
        )
          continue
        try {
          assertPath(p)
        } catch {
          diagnostics.push({ path: p, message: 'Unsupported path' })
          continue
        }
        if (entry.isDirectory()) {
          visit(p + '/', nextChain)
          continue
        }
        if (!entry.isFile()) continue
        if (formatOf(p) === 'asset' && !extra.has(p)) assets.add(p)
        else include(p)
      }
    }
    visit('', [])
    return { docs, includeAsset: (p: string) => (assets.delete(p) ? include(p) : undefined) }
  }
}
export function reviewKey(item: unknown) {
  return hash(JSON.stringify(item)).slice(7, 31)
}
