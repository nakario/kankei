import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Anchor, Graph, Link, Resource, VERSION, durable, empty, fail, hash, pair } from './model'
import { Workspace, checkGraph, readGraph } from './storage'

export const LINKS_FILE = 'links.json'
export const LINKS_DIR = 'links'
const SYNC_MARKER = '.linkbase-sync'
const SHARD_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

function anchorSortKey(a: Anchor) {
  const start = a.binding.kind === 'text' ? a.binding.start : -1
  return [a.path, String(start).padStart(12, '0'), a.id].join('\0')
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

export function canonicalize(g: Graph, filter?: (l: Link) => boolean): Graph {
  const links = g.links.filter((l) => durable(l) && (!filter || filter(l)))
  const ids = new Set(links.flatMap((l) => [l.source, l.target]))
  const anchors = g.anchors.filter((a) => ids.has(a.id)).sort((a, b) => compareText(anchorSortKey(a), anchorSortKey(b)))
  const byId = new Map(anchors.map((a) => [a.id, a]))
  const paths = new Set<string>()
  for (const a of anchors) {
    paths.add(a.path)
    for (const c of a.candidates ?? []) if (c.path) paths.add(c.path)
  }
  const resources = g.resources
    .filter((r) => paths.has(r.path))
    .sort((a, b) => compareText(a.path, b.path))
  const sortedLinks = [...links].sort((a, b) => {
    const sa = byId.get(a.source)?.path ?? ''
    const sb = byId.get(b.source)?.path ?? ''
    const ta = byId.get(a.target)?.path ?? ''
    const tb = byId.get(b.target)?.path ?? ''
    return (
      compareText(sa, sb) ||
      compareText(a.rel, b.rel) ||
      compareText(ta, tb) ||
      compareText(a.id, b.id)
    )
  })
  return {
    kankei: VERSION,
    resources,
    anchors,
    links: sortedLinks,
    diagnostics: [],
  }
}

export function listLinkbaseFiles(ws: Workspace): string[] {
  const files: string[] = []
  const mainFile = path.join(ws.dir, LINKS_FILE)
  if (fs.existsSync(mainFile)) {
    const st = fs.lstatSync(mainFile)
    if (st.isSymbolicLink() || !st.isFile()) fail('unsafePath', '.kankei/links.json must be a regular file')
    files.push(mainFile)
  }
  const shardDir = path.join(ws.dir, LINKS_DIR)
  if (fs.existsSync(shardDir)) {
    const st = fs.lstatSync(shardDir)
    if (st.isSymbolicLink() || !st.isDirectory()) fail('unsafePath', '.kankei/links must be a directory')
    for (const entry of fs.readdirSync(shardDir, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name))) {
      if (entry.name.startsWith('.')) continue
      if (!entry.name.endsWith('.json') && !entry.name.endsWith('.kankei')) continue
      if (entry.isSymbolicLink() || !entry.isFile())
        fail('unsafePath', 'Shard must be a regular file: ' + entry.name)
      files.push(path.join(shardDir, entry.name))
    }
  }
  return files
}

export function linkbaseDigest(ws: Workspace): string | undefined {
  const files = listLinkbaseFiles(ws)
  if (!files.length) return undefined
  const parts = files.map((file) => path.relative(ws.dir, file) + '\0' + hash(fs.readFileSync(file)))
  return hash(parts.join('\n'))
}

export function readSyncMarker(ws: Workspace): string | undefined {
  const marker = path.join(ws.cacheDir, SYNC_MARKER)
  try {
    if (fs.lstatSync(marker).isSymbolicLink()) return undefined
    return fs.readFileSync(marker, 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

export function writeSyncMarker(ws: Workspace, digest: string) {
  const cacheDir = ws.ensureCacheDir()
  fs.writeFileSync(path.join(cacheDir, SYNC_MARKER), digest + '\n', { mode: 0o600 })
}

export function cleanupLegacyCache(ws: Workspace) {
  for (const name of ['index.json', 'parse-cache.json', SYNC_MARKER]) {
    const legacy = path.join(ws.dir, name)
    try {
      const st = fs.lstatSync(legacy)
      if (st.isFile() && !st.isSymbolicLink()) fs.unlinkSync(legacy)
    } catch {}
  }
}

export type LoadedLinkbase = {
  present: boolean
  files: string[]
  resources: Resource[]
  anchors: Anchor[]
  links: Link[]
  shardByLinkId: Map<string, string>
}

export function loadLinkbase(ws: Workspace): LoadedLinkbase {
  const files = listLinkbaseFiles(ws)
  if (!files.length) {
    return { present: false, files: [], resources: [], anchors: [], links: [], shardByLinkId: new Map() }
  }
  const resources = new Map<string, Resource>()
  const anchors = new Map<string, Anchor>()
  const links: Link[] = []
  const linkIds = new Set<string>()
  const linkPairs = new Set<string>()
  const shardByLinkId = new Map<string, string>()

  for (const file of files) {
    const g = readGraph(file)
    if (g.links.some((l) => !durable(l))) {
      fail('invalidGraph', 'Linkbase file must contain only durable links: ' + path.basename(file))
    }
    const relFile = path.relative(ws.dir, file)
    const idMap = new Map<string, string>()
    for (const r of g.resources) {
      if (!resources.has(r.path)) resources.set(r.path, r)
    }
    for (const a of g.anchors) {
      if (anchors.has(a.id)) {
        idMap.set(a.id, a.id)
      } else {
        anchors.set(a.id, a)
        idMap.set(a.id, a.id)
      }
    }
    for (const l of g.links) {
      const mapped: Link = { ...l, source: idMap.get(l.source) ?? l.source, target: idMap.get(l.target) ?? l.target }
      if (linkIds.has(mapped.id) || linkPairs.has(pair(mapped))) continue
      linkIds.add(mapped.id)
      linkPairs.add(pair(mapped))
      links.push(mapped)
      shardByLinkId.set(mapped.id, relFile)
    }
  }
  return {
    present: true,
    files,
    resources: [...resources.values()],
    anchors: [...anchors.values()],
    links,
    shardByLinkId,
  }
}

/**
 * Hydrate committed linkbase entries into a pre-reconciliation workspace graph.
 * When replaceDurable is true (fresh clone, CI, or external git pull/checkout),
 * durable links in the local cache are replaced with the committed linkbase.
 */
export function hydrateGraph(ws: Workspace, local: Graph, replaceDurable: boolean): Graph {
  const lb = loadLinkbase(ws)
  if (!lb.present) return local
  if (!replaceDurable) return local

  const generatedLinks = local.links.filter((l) => !durable(l))
  const generatedIds = new Set(generatedLinks.flatMap((l) => [l.source, l.target]))
  const resourceMap = new Map<string, Resource>()
  for (const r of local.resources) resourceMap.set(r.path, r)
  for (const r of lb.resources) {
    if (!resourceMap.has(r.path)) resourceMap.set(r.path, r)
  }

  const anchorMap = new Map<string, Anchor>()
  for (const a of local.anchors) {
    if (generatedIds.has(a.id) || !['selection', 'region', 'file', 'path', 'directory'].includes(a.kind)) {
      anchorMap.set(a.id, a)
    }
  }
  for (const a of lb.anchors) {
    anchorMap.set(a.id, a)
  }

  const links: Link[] = [...lb.links]
  const seenPairs = new Set(links.map(pair))
  for (const l of generatedLinks) {
    if (!seenPairs.has(pair(l)) && anchorMap.has(l.source) && anchorMap.has(l.target)) {
      seenPairs.add(pair(l))
      links.push(l)
    }
  }

  return {
    kankei: VERSION,
    policy: local.policy,
    resources: [...resourceMap.values()],
    anchors: [...anchorMap.values()],
    links,
    diagnostics: local.diagnostics,
  }
}

function writeJsonAtomic(filePath: string, data: Graph, tmpDir: string) {
  checkGraph(data)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const tmp = path.join(tmpDir, '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o644, flag: 'wx' })
    fs.renameSync(tmp, filePath)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

export function writeLinkbase(
  ws: Workspace,
  g: Graph,
  options?: { shard?: string; linkId?: string; linkIds?: string[]; force?: boolean },
) {
  const existingFiles = listLinkbaseFiles(ws)
  const hasDurable = g.links.some(durable)
  if (!hasDurable && !existingFiles.length && !options?.force && !options?.shard) return

  if (options?.shard !== undefined) {
    if (!SHARD_NAME.test(options.shard))
      fail('unsafePath', 'Shard name must match ^[a-z0-9][a-z0-9._-]{0,63}$')
  }

  const loaded = loadLinkbase(ws)
  const shardMap = new Map(loaded.shardByLinkId)
  if (options?.shard) {
    const targetShard = path.join(LINKS_DIR, options.shard + '.json')
    if (options.linkId) shardMap.set(options.linkId, targetShard)
    for (const id of options.linkIds ?? []) shardMap.set(id, targetShard)
  }

  const cacheDir = ws.ensureCacheDir()
  const shardDir = path.join(ws.dir, LINKS_DIR)
  const hasShardFiles = existingFiles.some((f) => path.dirname(f) === shardDir) || !!options?.shard
  if (!hasShardFiles) {
    const out = canonicalize(g)
    writeJsonAtomic(path.join(ws.dir, LINKS_FILE), out, cacheDir)
  } else {
    // Group durable links by target file; unassigned links default to links.json.
    const groups = new Map<string, Set<string>>()
    for (const f of existingFiles) {
      groups.set(path.relative(ws.dir, f), new Set())
    }
    for (const l of g.links.filter(durable)) {
      const target = shardMap.get(l.id) ?? LINKS_FILE
      if (!groups.has(target)) groups.set(target, new Set())
      groups.get(target)!.add(l.id)
    }
    if (options?.force && !groups.has(LINKS_FILE)) {
      groups.set(LINKS_FILE, new Set())
    }
    for (const [relFile, ids] of groups) {
      const out = canonicalize(g, (l) => ids.has(l.id))
      writeJsonAtomic(path.join(ws.dir, relFile), out, cacheDir)
    }
  }

  const digest = linkbaseDigest(ws)
  if (digest) writeSyncMarker(ws, digest)
}

export function initLinkbase(ws: Workspace): { createdLinksFile: boolean; gitignoreUpdated: boolean } {
  const cacheDir = ws.ensureCacheDir()
  let createdLinksFile = false
  const mainFile = path.join(ws.dir, LINKS_FILE)
  if (!listLinkbaseFiles(ws).length) {
    writeJsonAtomic(mainFile, empty(), cacheDir)
    createdLinksFile = true
  }
  const digest = linkbaseDigest(ws)
  if (digest && (createdLinksFile || !readSyncMarker(ws))) writeSyncMarker(ws, digest)

  // Keep local ephemeral cache files under .kankei/cache/ gitignored via a self-contained .kankei/.gitignore
  // so repository root .gitignore stays untouched while .kankei/links.json and .kankei/links/ remain tracked.
  const gitignorePath = path.join(ws.dir, '.gitignore')
  let existing = ''
  let gitignoreUpdated = false
  if (fs.existsSync(gitignorePath)) {
    const st = fs.lstatSync(gitignorePath)
    if (st.isSymbolicLink() || !st.isFile()) fail('unsafePath', '.kankei/.gitignore must be a regular file')
    existing = fs.readFileSync(gitignorePath, 'utf8')
  }
  const lines = new Set(
    existing
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#')),
  )
  const ignoresCache =
    lines.has('cache/') ||
    lines.has('/cache/') ||
    lines.has('cache') ||
    lines.has('/cache') ||
    ((lines.has('*') || lines.has('/*')) && (lines.has('!links.json') || lines.has('!/links.json')))
  if (!ignoresCache) {
    const prefix = existing && !existing.endsWith('\n') ? '\n' : ''
    const block =
      (existing ? prefix + '\n' : '') +
      '# Kankei local cache (keep links.json and links/ in Git)\n' +
      'cache/\n'
    fs.writeFileSync(gitignorePath, existing + block, 'utf8')
    gitignoreUpdated = true
  }
  cleanupLegacyCache(ws)
  return { createdLinksFile, gitignoreUpdated }
}

export function hasKankeiLinkbase(dir: string): boolean {
  const kankeiDir = path.join(dir, '.kankei')
  try {
    if (fs.existsSync(kankeiDir) && fs.lstatSync(kankeiDir).isDirectory()) {
      const ws = new Workspace(dir)
      return listLinkbaseFiles(ws).length > 0
    }
  } catch {
    // Ignore unreadable directories.
  }
  return false
}

export function findKankeiRoot(startDir: string): string | undefined {
  let dir: string
  try {
    dir = fs.realpathSync(startDir)
  } catch {
    return undefined
  }
  while (true) {
    if (hasKankeiLinkbase(dir)) return dir
    // Stop at repository root boundary so unrelated parent folders are never picked up.
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return undefined
    } catch {
      // Ignore unreadable directories while walking upward.
    }
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export function findGitRoot(startDir: string): string | undefined {
  let dir: string
  try {
    dir = fs.realpathSync(startDir)
  } catch {
    return undefined
  }
  while (true) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return dir
    } catch {
      // Ignore unreadable directories while walking upward.
    }
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export function resolveWorkspaceRoot(startDir: string = process.cwd()): string {
  const kankeiRoot = findKankeiRoot(startDir)
  if (kankeiRoot) return kankeiRoot
  const gitRoot = findGitRoot(startDir)
  if (gitRoot) return gitRoot
  try {
    return fs.realpathSync(startDir)
  } catch {
    return path.resolve(startDir)
  }
}

