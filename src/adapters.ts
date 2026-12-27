import { posix as path } from 'node:path'
import { Anchor, Config, fail } from './model'
import { Document } from './document'
import { Facts, Edge, Imported } from './facts'
import { parseCode } from './code'
import { parseProse, slug } from './prose'

function importedPaths(f: Facts, s: Imported) {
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
export async function discover(
  docs: Map<string, Document>,
  config: Config,
  includeAsset: (p: string) => Document | undefined,
) {
  const all = new Map<string, Facts>(),
    edges: Edge[] = []
  const defs = new Map<string, Anchor[]>(),
    names = new Map<string, Anchor[]>(),
    go = new Map<string, Anchor[]>(),
    routes = new Map<string, Anchor[]>()
  const goKey = (f: Facts, name: string) => key(path.dirname(f.path), f.packageName ?? '', name)
  let count = 0
  for (const [p, doc] of docs) {
    const f = new Facts(doc)
    all.set(p, f)
    switch (doc.info.format) {
      case 'markdown':
      case 'text':
        parseProse(f, !!config.mentions)
        break
      case 'png':
      case 'asset':
        break
      default:
        await parseCode(f)
    }
    if ((count += f.items.length) > 80000) fail('tooLarge', 'More than 80000 anchors. Use .iflpignore')
    for (const { a, scope } of f.definitions) {
      add(defs, key(p, scope, a.label), a)
      add(names, a.label, a)
      if (f.packageName) add(go, goKey(f, a.label), a)
    }
    for (const service of config.services ?? [])
      if (service.servers.includes(p)) {
        for (const { a, method, route } of f.handlers) add(routes, key(service.name, method, route), a)
      }
  }
  for (const [p, f] of all) {
    const alias = new Map<string, Anchor[]>()
    for (const imp of f.imports) {
      const modules = importedPaths(f, imp).filter((p) => all.has(p))
      if (modules.length !== 1) continue
      const from = all.get(modules[0])!
      for (const d of from.definitions)
        if (d.a.label === imp.name && (d.exported || from.doc.info.format === 'python'))
          add(alias, imp.local, d.a)
    }
    for (const { a, scope } of f.uses) {
      const local = f.packageName ? go.get(goKey(f, a.label)) : defs.get(key(p, scope, a.label))
      const imported = alias.get(a.label)
      const options = [...(local ?? []), ...(imported ?? [])]
      if (options.length === 1)
        edges.push({
          source: a,
          target: options[0],
          owner: 'syntax',
          rel: 'references',
          evidence: imported ? 'named import' : f.packageName ? 'Go package' : 'unqualified call',
        })
      else if (options.length > 1) f.warn('Ambiguous call: ' + a.label)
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
      const destination = name ? path.join(path.dirname(p), name) : p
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
  return { all, edges }
}
