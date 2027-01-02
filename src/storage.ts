import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import ignore from 'ignore'
import {
  Config,
  Diagnostic,
  DIRECTORY_REVISION,
  Graph,
  Resource,
  empty,
  fail,
  hash,
  isCoreBinding,
  pair,
  Binding,
} from './model'
import { Document, formatOf, isImageFormat, MAX_ASSET, MAX_TEXT } from './document'
import { CustomLanguageConfig, validateCustomLanguages } from './languages'

// Generated from the distributed schema at build time, no dynamic compilation at runtime.
const validate = require('./validate.cjs')
const MAX_GRAPH = 96 * 1024 * 1024
export const excluded = new Set([
  '.git',
  '.kankei',
  '.hg',
  '.svn',
  '.venv',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.turbo',
  '.parcel-cache',
  '.vite',
  '.cache',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.nox',
  '.gradle',
  '.terraform',
  '.direnv',
  '.idea',
  '.DS_Store',
  'Thumbs.db',
  '.env',
  '.env.local',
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
export function normalizePath(p: string) {
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}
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
  for (const file of g.resources) {
    assertPath(file.path)
    if (file.format === 'directory' && (file.revision !== DIRECTORY_REVISION || file.size !== 0))
      fail('invalidGraph', 'Invalid directory resource ' + file.path)
  }
  for (const anchor of g.anchors) {
    assertPath(anchor.path)
    const file = r.get(anchor.path)
    validateBinding(anchor.binding)
    const expectedKind =
      anchor.kind === 'region'
        ? 'rect'
        : anchor.kind === 'file'
          ? 'file'
          : anchor.kind === 'path'
            ? 'path'
            : anchor.kind === 'directory'
              ? 'directory'
              : 'text'
    if (isCoreBinding(anchor.binding)) {
      if (anchor.binding.kind !== expectedKind) fail('invalidGraph', 'Mismatched selector ' + anchor.id)
    } else if (anchor.kind !== 'region' && anchor.kind !== 'selection') {
      fail('invalidGraph', 'Mismatched selector ' + anchor.id)
    }
    if ((anchor.status === 'review') !== !!anchor.candidates?.length)
      fail('invalidGraph', 'Candidate list does not match status ' + anchor.id)
    if (anchor.status === 'resolved') {
      if (anchor.binding.kind === 'directory') {
        if (!file || file.format !== 'directory') fail('invalidGraph', 'Invalid current binding ' + anchor.id)
      } else if (anchor.binding.kind === 'path') {
        if (!file || file.format === 'directory') fail('invalidGraph', 'Invalid current binding ' + anchor.id)
      } else if (
        !file ||
        file.format === 'directory' ||
        file.revision !== anchor.binding.revision ||
        (anchor.binding.kind === 'text' && anchor.binding.end > file.size)
      ) {
        fail('invalidGraph', 'Invalid current binding ' + anchor.id)
      }
    }
    for (const c of anchor.candidates ?? []) {
      if (c.path !== undefined) assertPath(c.path)
      validateBinding(c.binding)
      const targetFile = r.get(c.path ?? anchor.path)
      if (c.binding.kind === 'directory') {
        if (!targetFile || targetFile.format !== 'directory') fail('invalidGraph', 'Outdated candidate ' + anchor.id)
      } else if (c.binding.kind === 'path') {
        if (!targetFile || targetFile.format === 'directory') fail('invalidGraph', 'Outdated candidate ' + anchor.id)
      } else if (!targetFile || targetFile.format === 'directory' || c.binding.revision !== targetFile.revision) {
        fail('invalidGraph', 'Outdated candidate ' + anchor.id)
      }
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
  readonly cacheDir: string
  readonly file: string
  constructor(root: string) {
    this.root = fs.realpathSync(root)
    if (!fs.statSync(this.root).isDirectory()) fail('unsafePath', 'Expected a workspace directory')
    this.dir = path.join(this.root, '.kankei')
    this.cacheDir = path.join(this.dir, 'cache')
    this.file = path.join(this.cacheDir, 'index.json')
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
  private safeLanguages(): CustomLanguageConfig[] | undefined {
    try {
      return this.config().languages
    } catch {
      return undefined
    }
  }
  read(
    rel: string,
    customLanguages?: CustomLanguageConfig[],
    extraExtensions?: Map<string, string>,
  ) {
    const langs = customLanguages ?? this.safeLanguages()
    return new Document(rel, readFile(this.absolute(rel), MAX_ASSET), formatOf(rel, langs, extraExtensions))
  }
  statKind(rel: string): 'file' | 'directory' {
    const st = fs.lstatSync(this.absolute(rel))
    if (st.isDirectory()) return 'directory'
    if (st.isFile()) return 'file'
    fail('unsupportedFile', 'Expected a regular file or directory: ' + rel)
  }
  readDirectory(rel: string): Resource {
    const st = fs.lstatSync(this.absolute(rel))
    if (!st.isDirectory()) fail('unsupportedFile', 'Expected a directory: ' + rel)
    return { path: rel, revision: DIRECTORY_REVISION, format: 'directory', size: 0 }
  }
  readDirectoryEntries(rel: string): { entries: string[]; revision: string } {
    const abs = this.absolute(rel)
    const st = fs.lstatSync(abs)
    if (!st.isDirectory()) fail('unsupportedFile', 'Expected a directory: ' + rel)
    // Build ignore chain from workspace root down to this directory.
    let chain = this.collectIgnoreChain('', [])
    const segs = rel.split('/')
    let prefix = ''
    for (const seg of segs) {
      prefix += seg + '/'
      chain = this.collectIgnoreChain(prefix, chain)
    }
    const entries: string[] = []
    for (const entry of fs
      .readdirSync(abs, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.name.startsWith('.') || excluded.has(entry.name) || entry.isSymbolicLink()) continue
      const isDir = entry.isDirectory()
      if (!isDir && !entry.isFile()) continue
      const childRel = rel + '/' + entry.name
      if (this.isIgnored(childRel, isDir, chain)) continue
      try {
        assertPath(childRel)
      } catch {
        continue
      }
      entries.push(isDir ? entry.name + '/' : entry.name)
    }
    return { entries, revision: hash('directory-entries\n' + entries.join('\n')) }
  }
  currentFile(rel: string) {
    try {
      return this.read(rel)
    } catch (e) {
      if (isMissing(e)) fail('revisionMismatch', 'File missing: ' + rel)
      throw e
    }
  }
  currentDirectory(rel: string) {
    try {
      return this.readDirectory(rel)
    } catch (e) {
      if (isMissing(e)) fail('revisionMismatch', 'Directory missing: ' + rel)
      throw e
    }
  }
  current(rel: string, revision: string) {
    const doc = this.currentFile(rel)
    if (doc.info.revision !== revision) fail('revisionMismatch', 'File changed. Index again: ' + rel)
    return doc
  }
  private meta(create = false) {
    if (create)
      try {
        fs.mkdirSync(this.dir)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    if (!fs.lstatSync(this.dir).isDirectory()) fail('unsafePath', '.kankei must be a real directory')
    if (create)
      try {
        fs.mkdirSync(this.cacheDir, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    if (!fs.lstatSync(this.cacheDir).isDirectory()) fail('unsafePath', '.kankei/cache must be a real directory')
  }
  ensureCacheDir() {
    this.meta(true)
    return this.cacheDir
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
    const lock = path.join(this.cacheDir, 'write.lock')
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        fail('busy', 'Index is locked. Retry after the other writer finishes.')
      throw e
    }
    const tmp = path.join(this.cacheDir, randomUUID() + '.tmp')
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
  resolvedLimits(cfg?: Config) {
    const l = (cfg ?? this.config()).limits ?? {}
    return {
      maxFiles: l.maxFiles ?? 5000,
      maxTotalBytes: l.maxTotalBytes ?? 64 * 1024 * 1024,
      maxEntries: l.maxEntries ?? 50000,
      maxAnchors: l.maxAnchors ?? 80000,
      maxAnchorsPerFile: l.maxAnchorsPerFile ?? 10000,
    }
  }
  policy() {
    const cfg = this.config()
    const limits = this.resolvedLimits(cfg)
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
        if (++entries > limits.maxEntries) fail('tooLarge', 'Too many entries. Use .kankeiignore')
        const p = dir + entry.name
        if (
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
      Object.keys(obj).some((k) => !['mentions', 'commentMentions', 'services', 'limits', 'languages'].includes(k)) ||
      ('mentions' in obj && typeof obj.mentions !== 'boolean') ||
      ('commentMentions' in obj && typeof obj.commentMentions !== 'boolean') ||
      ('services' in obj && !Array.isArray(obj.services)) ||
      ('limits' in obj && (!obj.limits || Array.isArray(obj.limits) || typeof obj.limits !== 'object')) ||
      ('languages' in obj && !Array.isArray(obj.languages))
    )
      fail('badConfig', 'Invalid kankei.config.json')
    if (obj.limits) {
      const bounds: Record<string, [number, number]> = {
        maxFiles: [1, 50000],
        maxTotalBytes: [1024, 512 * 1024 * 1024],
        maxEntries: [1, 500000],
        maxAnchors: [1, 500000],
        maxAnchorsPerFile: [100, 100000],
      }
      for (const [k, v] of Object.entries(obj.limits)) {
        const range = bounds[k]
        if (!range || typeof v !== 'number' || !Number.isInteger(v) || v < range[0] || v > range[1]) {
          fail('badConfig', `Invalid limits.${k} in kankei.config.json`)
        }
      }
    }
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
    if (obj.languages !== undefined) {
      obj.languages = validateCustomLanguages(obj.languages)
    }
    return obj
  }
  unchangedSince(rel: string, prev: { mtimeMs: number; size: number }, revision: string) {
    try {
      const st = fs.lstatSync(this.absolute(rel))
      if (st.isFile() && st.mtimeMs === prev.mtimeMs && st.size === prev.size) return
    } catch {
      // Fall through to strict revision check.
    }
    this.current(rel, revision)
  }
  scan(
    extra: Set<string>,
    diagnostics: Diagnostic[],
    cfg?: Config,
    extraExtensions?: Map<string, string>,
  ) {
    const resolvedCfg = cfg ?? this.config()
    const customLanguages = resolvedCfg.languages
    const limits = this.resolvedLimits(resolvedCfg)
    const docs = new Map<string, Document>()
    const dirs = new Map<string, Resource>()
    const allDirs = new Set<string>()
    const stamps = new Map<string, { mtimeMs: number; size: number }>()
    let bytes = 0,
      entries = 0
    // Ignore rules are evaluated once during traversal (supporting nested .gitignore and .kankeiignore).
    // A document may request a non-code target only if its path was admitted by this traversal.
    const assets = new Set<string>()
    const include = (p: string) => {
      const fmt = formatOf(p, customLanguages, extraExtensions)
      const st = fs.lstatSync(this.absolute(p))
      const size = st.size
      if (size > (fmt === 'asset' || isImageFormat(fmt) ? MAX_ASSET : MAX_TEXT)) {
        diagnostics.push({ path: p, message: 'Size limit exceeded' })
        return
      }
      if ((bytes += size) > limits.maxTotalBytes || docs.size >= limits.maxFiles) {
        const byDir = new Map<string, number>()
        for (const dp of docs.keys()) {
          const topDir = dp.includes('/') ? dp.split('/')[0] + '/' : '(root)'
          byDir.set(topDir, (byDir.get(topDir) ?? 0) + 1)
        }
        const topDirs = [...byDir.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([d, n]) => `${d} (${n})`)
          .join(', ')
        const hint = topDirs ? ` Top dirs: ${topDirs}.` : ''
        fail(
          'tooLarge',
          `Index limit (${limits.maxFiles} files, ${Math.round(limits.maxTotalBytes / (1024 * 1024))} MiB).${hint} Use .kankeiignore or kankei.config.json limits`,
        )
      }
      const doc = this.read(p, customLanguages, extraExtensions)
      if (doc.data.length && !doc.text && fmt !== 'asset' && !isImageFormat(fmt)) {
        diagnostics.push({ path: p, message: 'Expected UTF-8 text' })
        return
      }
      docs.set(p, doc)
      stamps.set(p, { mtimeMs: st.mtimeMs, size: st.size })
      return doc
    }
    const visit = (dir: string, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) => {
      const nextChain = this.collectIgnoreChain(dir, chain)
      for (const entry of fs
        .readdirSync(path.join(this.root, dir), { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (++entries > limits.maxEntries) fail('tooLarge', 'Too many entries. Use .kankeiignore')
        const p = dir + entry.name
        if (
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
          allDirs.add(p)
          if (extra.has(p)) dirs.set(p, { path: p, revision: DIRECTORY_REVISION, format: 'directory', size: 0 })
          visit(p + '/', nextChain)
          continue
        }
        if (!entry.isFile()) continue
        if (formatOf(p, customLanguages, extraExtensions) === 'asset' && !extra.has(p)) assets.add(p)
        else include(p)
      }
    }
    visit('', [])
    return {
      docs,
      dirs,
      allDirs,
      stamps,
      assets,
      includeAsset: (p: string) => (assets.delete(p) ? include(p) : undefined),
    }
  }
  listFiles(maxEntries = 10000): string[] {
    const files: string[] = []
    let entries = 0
    const visit = (dir: string, chain: { prefix: string; rules: ReturnType<typeof ignore> }[]) => {
      if (entries >= maxEntries) return
      const nextChain = this.collectIgnoreChain(dir, chain)
      let dirEntries: fs.Dirent[]
      try {
        dirEntries = fs
          .readdirSync(path.join(this.root, dir), { withFileTypes: true })
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      } catch {
        return
      }
      for (const entry of dirEntries) {
        if (++entries > maxEntries) return
        const p = dir + entry.name
        if (
          excluded.has(entry.name) ||
          entry.isSymbolicLink() ||
          this.isIgnored(p, entry.isDirectory(), nextChain)
        )
          continue
        try {
          assertPath(p)
        } catch {
          continue
        }
        if (entry.isDirectory()) {
          visit(p + '/', nextChain)
        } else if (entry.isFile()) {
          files.push(p)
        }
      }
    }
    visit('', [])
    return files
  }
}
export function reviewKey(item: unknown) {
  return hash(JSON.stringify(item)).slice(7, 31)
}
