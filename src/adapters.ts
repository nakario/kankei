import fs from 'node:fs'
import osPath from 'node:path'
import { randomUUID } from 'node:crypto'
import { posix as path } from 'node:path'
import { Anchor, Config, fail, hash } from './model'
import { Document } from './document'
import { Facts, Edge, Imported, SerializedFacts, deserializeFacts, serializeFacts } from './facts'
import { parseCode } from './code'
import { parseProse, slug } from './prose'
import {
  CustomLanguageConfig,
  findCustomLanguageById,
  isBuiltinCodeFormat,
  isTestPath,
} from './languages'
import {
  commentProfileFor,
  extractCommentRefs,
  extractGenericCodeComments,
} from './comments'
import {
  ExternalAdapterPool,
  PushedAdapterFactsMap,
  applyAdapterFacts,
} from './external-adapter'

const CACHE_VERSION = 6
const CACHE_FILE = 'parse-cache.json'
const MAX_CACHE_BYTES = 32 * 1024 * 1024

export type ParseCache = Map<string, SerializedFacts>

export function loadParseCache(metaDir: string): ParseCache {
  const file = osPath.join(metaDir, CACHE_FILE)
  const cache: ParseCache = new Map()
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_CACHE_BYTES) return cache
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || parsed.version !== CACHE_VERSION || typeof parsed.entries !== 'object') return cache
    for (const [k, v] of Object.entries(parsed.entries)) {
      if (v && typeof v === 'object' && Array.isArray((v as SerializedFacts).items)) {
        cache.set(k, v as SerializedFacts)
      }
    }
  } catch {
    // Ignore corrupt or missing parse cache and re-parse cleanly.
  }
  return cache
}

export function findCachedFacts(
  cache: ParseCache,
  filePath: string,
  revision: string,
): SerializedFacts | undefined {
  const prefix = `${filePath}\0${revision}\0`
  for (const [k, v] of cache) {
    if (k.startsWith(prefix)) return v
  }
  return undefined
}

export function saveParseCache(metaDir: string, cache: ParseCache) {
  try {
    fs.mkdirSync(metaDir, { recursive: true })
    const payload = JSON.stringify({ version: CACHE_VERSION, entries: Object.fromEntries(cache) })
    if (Buffer.byteLength(payload) > MAX_CACHE_BYTES) return
    const tmp = osPath.join(metaDir, '.' + randomUUID() + '.tmp')
    try {
      fs.writeFileSync(tmp, payload, { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, osPath.join(metaDir, CACHE_FILE))
    } finally {
      try {
        fs.unlinkSync(tmp)
      } catch {}
    }
  } catch {
    // Cache persistence is best-effort and must never fail indexing.
  }
}

export function isTestFile(p: string, customLanguages?: CustomLanguageConfig[]) {
  return isTestPath(p, customLanguages)
}

function importedPaths(f: Facts, s: Imported) {
  if (s.paths?.length) return s.paths
  const dir = path.dirname(f.path)
  if (f.doc.info.format === 'python') {
    const dots = s.module.match(/^\.+/)?.[0].length ?? 0
    const base = path.join(
      dots ? dir : '.',
      '../'.repeat(Math.max(0, dots - 1)),
      s.module.slice(dots).replaceAll('.', '/'),
    )
    return [base + '.py', path.join(base, '__init__.py')]
  }
  if (!s.module) return []
  const base = path.join(dir, s.module)
  return [
    base,
    ...['.js', '.ts', '.jsx', '.tsx', '.mjs', '.mts'].flatMap((ext) => [
      base + ext,
      path.join(base, 'index' + ext),
    ]),
  ]
}
function add<K, V>(map: Map<K, V[]>, key: K, val: V) {
  let bucket = map.get(key)
  if (!bucket) {
    bucket = []
    map.set(key, bucket)
  }
  bucket.push(val)
}
const key = (...fields: string[]) => JSON.stringify(fields)

export type DiscoverExternalContext = {
  pool?: ExternalAdapterPool
  pushedFacts?: PushedAdapterFactsMap
}

export async function discover(
  docs: Map<string, Document>,
  config: Config,
  includeAsset: (p: string) => Document | undefined,
  cache?: ParseCache,
  external?: DiscoverExternalContext,
) {
  const all = new Map<string, Facts>(),
    edges: Edge[] = []
  const nextCache: ParseCache = new Map()
  let cacheHits = 0
  let cacheMisses = 0
  const defs = new Map<string, Anchor[]>(),
    names = new Map<string, Anchor[]>(),
    qualifiedDefs = new Map<string, Anchor[]>(),
    pkgDefs = new Map<string, Anchor[]>(),
    routes = new Map<string, Anchor[]>()
  const addUnique = (map: Map<string, Anchor[]>, k: string, val: Anchor) => {
    let bucket = map.get(k)
    if (!bucket) {
      bucket = [val]
      map.set(k, bucket)
      return
    }
    if (!bucket.includes(val)) bucket.push(val)
  }
  const pkgKey = (f: Facts, name: string) => key(path.dirname(f.path), f.packageName ?? '', name)
  let count = 0
  const maxAnchorsPerFile = config.limits?.maxAnchorsPerFile ?? 10000
  for (const [p, doc] of docs) {
    const customLang = findCustomLanguageById(doc.info.format, config.languages)
    const adapterSession = external?.pool?.forFormat(doc.info.format)
    const rawPushed = external?.pushedFacts?.get(p)
    const pushed = rawPushed && rawPushed.revision === doc.info.revision ? rawPushed : undefined

    let adapterTag = ''
    if (adapterSession) {
      adapterTag = 'ext:' + adapterSession.cacheTag
    } else if (pushed) {
      adapterTag =
        'push:' +
        (pushed.adapterName ?? 'rpc') +
        '@' +
        (pushed.adapterVersion ?? '0') +
        ':' +
        hash(JSON.stringify(pushed.payload)).slice(7, 19)
    } else if (customLang?.comments) {
      adapterTag = 'decl:' + hash(JSON.stringify(customLang.comments)).slice(7, 19)
    }

    const cacheKey = [
      p,
      doc.info.revision,
      doc.info.format,
      config.mentions ? '1' : '0',
      config.commentMentions ? '1' : '0',
      String(maxAnchorsPerFile),
      adapterTag,
    ].join('\0')
    let f: Facts
    const cached = cache?.get(cacheKey)
    if (cached) {
      f = deserializeFacts(doc, cached, maxAnchorsPerFile)
      nextCache.set(cacheKey, cached)
      cacheHits++
    } else {
      f = new Facts(doc, maxAnchorsPerFile)
      switch (doc.info.format) {
        case 'markdown':
        case 'text':
          parseProse(f, !!config.mentions)
          break
        case 'png':
        case 'jpeg':
        case 'webp':
          break
        case 'asset':
          if (pushed && doc.text) {
            applyAdapterFacts(f, pushed.payload, {
              commentMentions: !!config.commentMentions,
              customLang,
              customLanguages: config.languages,
            })
          }
          break
        default:
          if (adapterSession) {
            try {
              const extracted = await adapterSession.extract(doc, {
                commentMentions: !!config.commentMentions,
                maxAnchors: maxAnchorsPerFile,
              })
              applyAdapterFacts(f, extracted, {
                commentMentions: !!config.commentMentions,
                customLang,
                customLanguages: config.languages,
              })
            } catch (e: any) {
              f.warn(`External adapter "${adapterSession.entry.name}" failed: ${e?.message ?? 'unknown error'}`)
            }
          } else if (pushed) {
            applyAdapterFacts(f, pushed.payload, {
              commentMentions: !!config.commentMentions,
              customLang,
              customLanguages: config.languages,
            })
          } else if (isBuiltinCodeFormat(doc.info.format)) {
            await parseCode(f, { commentMentions: !!config.commentMentions })
          } else if (customLang?.comments && config.commentMentions && doc.text) {
            const profile = commentProfileFor(doc.info.format, config.languages)
            const blocks = extractGenericCodeComments(doc.text, customLang.comments)
            for (const block of blocks) {
              if (block.kind === 'doc' && profile.skipDocCommentsForMentions) continue
              for (const ref of extractCommentRefs(block, doc.info.format)) {
                if (f.atLimit()) break
                const a = f.add('mention', f.doc.range(ref.start, ref.end), ref.rawText)
                f.commentMentions.push({
                  a,
                  symbol: ref.symbol,
                  ...(ref.qualifier ? { qualifier: ref.qualifier } : {}),
                  ...(ref.filePath ? { filePath: ref.filePath } : {}),
                  refKind: ref.refKind,
                  ...(ref.needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
                  line: block.startLine,
                })
              }
            }
          }
      }
      nextCache.set(cacheKey, serializeFacts(f))
      cacheMisses++
    }
    all.set(p, f)
    const maxAnchors = config.limits?.maxAnchors ?? 80000
    if ((count += f.items.length) > maxAnchors) {
      const byDir = new Map<string, number>()
      for (const [fp, facts] of all) {
        const topDir = fp.includes('/') ? fp.split('/')[0] + '/' : '(root)'
        byDir.set(topDir, (byDir.get(topDir) ?? 0) + facts.items.length)
      }
      const topDirs = [...byDir.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([d, n]) => `${d} (${n})`)
        .join(', ')
      const hint = topDirs ? ` Top dirs: ${topDirs}.` : ''
      fail(
        'tooLarge',
        `More than ${maxAnchors} anchors.${hint} Use .kankeiignore or kankei.config.json limits`,
      )
    }
    const fileStem = path.basename(p, path.extname(p))
    for (const { a, scope } of f.definitions) {
      add(defs, key(p, scope, a.label), a)
      add(names, a.label, a)
      if (f.packageName) add(pkgDefs, pkgKey(f, a.label), a)
      if (scope) {
        const qual = scope.includes(':') ? scope.slice(scope.indexOf(':') + 1) : scope
        if (qual) addUnique(qualifiedDefs, key(qual, a.label), a)
      } else {
        if (fileStem) addUnique(qualifiedDefs, key(fileStem, a.label), a)
        if (f.packageName) addUnique(qualifiedDefs, key(f.packageName, a.label), a)
      }
    }
    for (const service of config.services ?? [])
      if (service.servers.includes(p)) {
        for (const { a, method, route } of f.handlers) add(routes, key(service.name, method, route), a)
      }
  }
  function resolveExport(from: Facts, name: string, isDefault: boolean, seen = new Set<string>()): Anchor[] {
    if (seen.has(from.path) || seen.size > 16) return []
    seen.add(from.path)
    const found: Anchor[] = []
    for (const d of from.definitions) {
      if (d.scope !== '') continue
      if (isDefault) {
        if (d.defaultExport) found.push(d.a)
      } else if (d.a.label === name && (d.exported || from.doc.info.format === 'python')) {
        found.push(d.a)
      }
    }
    if (found.length || isDefault) return found
    for (const re of from.reexports) {
      if (!re.star && re.exportedAs !== name) continue
      const targets = importedPaths(from, {
        name: re.name,
        local: re.exportedAs,
        module: re.module,
        paths: re.paths,
      }).filter((m) => all.has(m))
      if (targets.length !== 1) continue
      const next = all.get(targets[0])!
      found.push(...resolveExport(next, re.star ? name : re.name, false, new Set(seen)))
    }
    return found
  }

  for (const [p, f] of all) {
    const alias = new Map<string, Anchor[]>()
    for (const imp of f.imports) {
      const modules = importedPaths(f, imp).filter((m) => all.has(m))
      if (modules.length !== 1) continue
      const from = all.get(modules[0])!
      for (const a of resolveExport(from, imp.name, !!imp.isDefault)) {
        add(alias, imp.local, a)
      }
    }
    const callerIsTest = isTestFile(p, config.languages)
    for (const { a, scope } of f.uses) {
      const local =
        f.packageName && scope === '' ? pkgDefs.get(pkgKey(f, a.label)) : defs.get(key(p, scope, a.label))
      const imported = scope === '' ? alias.get(a.label) : undefined
      const options = [...(local ?? []), ...(imported ?? [])]
      if (options.length === 1) {
        const target = options[0]
        const verifies = callerIsTest && !isTestFile(target.path, config.languages)
        edges.push({
          source: a,
          target,
          owner: 'syntax',
          rel: verifies ? 'verifies' : 'references',
          evidence: verifies
            ? 'test call'
            : imported
              ? 'import'
              : f.packageName
                ? f.doc.info.format === 'go'
                  ? 'Go package'
                  : 'package call'
                : scope.startsWith('class:') || scope.startsWith('impl:')
                  ? 'method call'
                  : 'unqualified call',
        })
      } else if (options.length > 1) f.warn('Ambiguous call: ' + a.label)
    }
    for (const source of f.mentions) {
      const matches = names.get(source.label) ?? []
      if (matches.length === 1)
        edges.push({
          source,
          target: matches[0],
          rel: 'mentions',
          owner: 'mentions',
          evidence: 'unique backtick symbol',
        })
      else if (matches.length > 1) f.warn('Ambiguous mention: ' + source.label)
    }
    if (f.commentMentions.length) {
      const localDefNames = new Set(f.definitions.map((d) => d.a.label))
      const importedNames = new Set(f.imports.flatMap((imp) => [imp.local, imp.name]))
      const commentEvidence: Record<string, string> = {
        backtick: 'comment backtick symbol',
        qualified: 'comment qualified symbol',
        'sphinx-role': 'comment sphinx role',
        'jsdoc-link': 'comment unimported jsdoc link',
        'file-path': 'comment file reference',
      }
      for (const cm of f.commentMentions) {
        if (cm.needsUnimportedCheck) {
          const rootSym = cm.qualifier ?? cm.symbol
          if (localDefNames.has(rootSym) || importedNames.has(rootSym)) continue
        }
        let target: Anchor | undefined
        if (cm.filePath) {
          const relFromDir = path.join(path.dirname(p), cm.filePath)
          const dest = all.get(cm.filePath) ?? all.get(relFromDir)
          if (dest && dest.path !== p) target = dest.whole()
        } else if (cm.qualifier) {
          const matches = qualifiedDefs.get(key(cm.qualifier, cm.symbol)) ?? []
          if (matches.length === 1) target = matches[0]
        } else {
          const matches = names.get(cm.symbol) ?? []
          if (matches.length === 1) {
            target = matches[0]
          } else if (matches.length > 1 && !cm.needsUnimportedCheck) {
            const imported = alias.get(cm.symbol) ?? []
            if (imported.length === 1) target = imported[0]
          }
        }
        if (!target || target.id === cm.a.id) continue
        edges.push({
          source: cm.a,
          target,
          rel: 'mentions',
          owner: 'mentions',
          evidence: commentEvidence[cm.refKind] ?? 'comment mention',
        })
      }
    }
    for (const { a, method, route } of f.requests) {
      const ss = config.services?.filter((s) => s.clients.includes(p)) ?? []
      if (!ss.length) continue
      const opts = ss.flatMap((s) =>
        (routes.get(key(s.name, method, route)) ?? []).map((target) => ({ target, name: s.name })),
      )
      if (opts.length === 1 && ss.length === 1)
        edges.push({
          source: a,
          target: opts[0].target,
          rel: 'calls',
          owner: 'http',
          evidence: opts[0].name + ' ' + method + ' ' + route,
        })
      else f.warn('No unique HTTP handler: ' + method + ' ' + route)
    }
    for (const { a, url } of f.urls) {
      const split = url.indexOf('#')
      let name = split < 0 ? url : url.slice(0, split),
        fragment = split < 0 ? '' : url.slice(split + 1)
      try {
        name = decodeURIComponent(name)
        fragment = decodeURIComponent(fragment)
      } catch {
        f.warn('Invalid URL ' + url)
        continue
      }
      const rawDest = name ? path.join(path.dirname(p), name) : p
      let destination = rawDest
      if (name && !all.has(destination)) {
        // Resolve extensionless VitePress / Docusaurus / MkDocs doc links (e.g. `./features`, `./guide/`).
        const trimmed = destination.replace(/\/+$/, '')
        const candidates = [
          trimmed + '.md',
          trimmed + '.mdx',
          trimmed + '.markdown',
          path.join(trimmed, 'index.md'),
          path.join(trimmed, 'index.mdx'),
          path.join(trimmed, 'README.md'),
        ]
        const resolved = candidates.find((c) => all.has(c))
        if (resolved) destination = resolved
      }
      if (!fragment && !all.has(destination)) {
        const asset = includeAsset(destination)
        if (asset) all.set(destination, new Facts(asset))
      }
      const dest = all.get(destination)
      const target = fragment ? dest?.headings.get(slug(fragment)) : dest?.whole()
      if (target) edges.push({ source: a, target, rel: 'references', owner: 'markdown', evidence: url })
      else f.warn('Missing document or heading: ' + url)
    }
  }
  return { all, edges, nextCache, cacheStats: { cacheHits, cacheMisses } }
}
