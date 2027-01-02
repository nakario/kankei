import {
  Anchor,
  Binding,
  Candidate,
  DIRECTORY_REVISION,
  Graph,
  Link,
  Resource,
  TextBinding,
  VERSION,
  durable,
  empty,
  fresh,
  isExistenceBinding,
  pair,
  shape,
  fail,
} from './model'
import { Document } from './document'
import { Workspace, checkGraph } from './storage'
import { discover, loadParseCache, saveParseCache } from './adapters'
import { isStructuredFile, parseStructuredSections } from './structured'
import { extractWebSectionIdFromText, isWebPageFile, parseWebSections } from './webpage'
import {
  cleanupLegacyCache,
  hydrateGraph,
  linkbaseDigest,
  loadLinkbase,
  readSyncMarker,
  writeLinkbase,
  writeSyncMarker,
} from './linkbase'
import {
  ExternalAdapterOptions,
  ExternalAdapterPool,
  loadExternalAdaptersConfig,
  loadPushedAdapterFacts,
} from './external-adapter'

function group<T>(items: T[], key: (x: T) => string) {
  const m = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item),
      entry = m.get(k)
    if (entry) entry.push(item)
    else m.set(k, [item])
  }
  return m
}
function context(a: TextBinding, b: TextBinding) {
  let prefix = 0,
    suffix = 0
  while (
    prefix < Math.min(a.prefix.length, b.prefix.length) &&
    a.prefix.at(-1 - prefix) === b.prefix.at(-1 - prefix)
  )
    prefix++
  while (suffix < Math.min(a.suffix.length, b.suffix.length) && a.suffix[suffix] === b.suffix[suffix])
    suffix++
  return prefix + suffix
}
function uniqueContext<T extends { binding: Binding }>(old: TextBinding, options: T[]) {
  const scores = options
    .map((x) => ({ x, score: x.binding.kind === 'text' ? context(old, x.binding) : 0 }))
    .sort((a, b) => b.score - a.score)
  if (scores.length && scores[0].score >= 8 && scores[0].score > (scores[1]?.score ?? 0) + 4)
    return scores[0].x
}
function grams(s: string) {
  const chars = Array.from(s.toLowerCase().replace(/\s+/gu, ' '))
  return new Set(chars.map((v, i) => v + (chars[i + 1] ?? '')))
}
function similarLines(doc: Document, old: TextBinding): Candidate[] {
  const original = grams(old.exact),
    ranked: { binding: TextBinding; score: number }[] = []
  for (let i = 0; i < doc.lines.length && i < 10000; i++) {
    const { start, end } = doc.lineRange(i)
    if (end <= start || end - start > 4000) continue
    const text = doc.text.slice(start, end)
    if (!text.trim()) continue
    const b = doc.range(start, end)
    const next = grams(text)
    let common = 0
    for (const s of next) if (original.has(s)) common++
    const sim = (2 * common) / (next.size + original.size)
    const score = sim + Math.min(0.6, context(old, b) / 16)
    if (score >= 0.18) ranked.push({ binding: b, score })
  }
  return ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ binding }) => ({ binding, reason: 'nearby context or similar text' }))
}

function pending(a: Anchor, issue: string, candidates: Candidate[] = []): Anchor {
  return { ...a, status: candidates.length ? 'review' : 'unresolved', issue, candidates }
}
function relocateSelection(a: Anchor, doc: Document): Anchor {
  const old = a.binding
  if (old.kind === 'path') {
    if (a.status !== 'resolved')
      return pending(a, 'File reappeared', [{ binding: { kind: 'path' }, reason: 'same path' }])
    return { ...a, status: 'resolved', label: doc.path, binding: { kind: 'path' } }
  }
  if (old.kind === 'directory') {
    return pending(a, 'Path is now a file, not a directory')
  }
  if (old.kind === 'file') {
    if (a.status !== 'resolved')
      return pending(a, 'File reappeared', [{ binding: doc.bind(old), reason: 'same path' }])
    return { ...a, status: 'resolved', label: doc.path, binding: doc.bind(old) }
  }
  if (old.kind === 'rect') {
    try {
      return pending(a, 'Image changed', [{ binding: doc.bind(old), reason: 'previous coordinates' }])
    } catch {
      return pending(a, 'Image changed or resized')
    }
  }
  if (old.kind !== 'text') {
    return pending(a, 'File changed; unsupported binding kind "' + String(old.kind) + '" cannot be auto-relocated')
  }
  const choices: Candidate[] = []
  for (let i = 0; choices.length < 10;) {
    i = doc.text.indexOf(old.exact, i)
    if (i < 0) break
    choices.push({ binding: doc.range(i, i + old.exact.length), reason: 'exact quote' })
    i += 1
  }
  const picked =
    choices.length === 1 ? choices[0] : choices.length < 10 ? uniqueContext(old, choices) : undefined
  if (picked && a.status === 'resolved' && a.kind === 'selection') return { ...a, binding: picked.binding }
  if (choices.length) return pending(a, 'Confirm the intended occurrence', choices)
  const fallbackCandidates: Candidate[] = []
  if (isStructuredFile(doc.path)) {
    const keyMatch =
      /^\s*"([^"]+)"\s*:/.exec(old.exact) ??
      /^\s*\[\[?\s*([^\]#]+?)\s*\]?\]/.exec(old.exact) ??
      /^\s*([A-Za-z0-9_.-]+)\s*[:=]/.exec(old.exact)
    if (keyMatch) {
      const targetKey = keyMatch[1].trim()
      const sec = parseStructuredSections(doc).find((s) => s.key === targetKey || s.key.endsWith('.' + targetKey))
      if (sec && Buffer.byteLength(sec.exact) <= 16384) {
        try {
          fallbackCandidates.push({
            binding: doc.range(sec.start, sec.end),
            reason: 'updated structured section "' + sec.key + '"',
          })
        } catch {}
      }
    }
  } else if (isWebPageFile(doc.path)) {
    const secId = extractWebSectionIdFromText(old.exact)
    if (secId) {
      const oldKind = /^\s*case\s+/.test(old.exact)
        ? 'case'
        : /^\s*\{\s*id\s*:/.test(old.exact)
          ? 'entry'
          : /^\s*<h[1-6]\b/i.test(old.exact)
            ? 'heading'
            : 'element'
      const matching = parseWebSections(doc)
        .filter((s) => s.id.toLowerCase() === secId.toLowerCase() && Buffer.byteLength(s.exact) <= 16384)
        .sort((a, b) => (a.kind === oldKind ? -1 : 0) - (b.kind === oldKind ? -1 : 0))
      for (const sec of matching.slice(0, 2)) {
        try {
          fallbackCandidates.push({
            binding: doc.range(sec.start, sec.end),
            reason: 'updated web section "#' + sec.id + '"',
          })
        } catch {}
      }
    }
  }
  for (const c of similarLines(doc, old)) {
    if (fallbackCandidates.length >= 4) break
    fallbackCandidates.push(c)
  }
  return pending(a, 'Original text no longer found', fallbackCandidates)
}

function proseBlockContext(b: TextBinding) {
  const pre = b.prefix.replace(/\r\n/g, '\n').split('\n')
  const suf = b.suffix.replace(/\r\n/g, '\n').split('\n')
  const sameBefore = pre.at(-1) ?? ''
  const sameAfter = suf[0] ?? ''
  // Capture immediately adjacent non-blank lines within the same contiguous block (list/paragraph/table)
  // so prepending or appending a bullet/line inside the block triggers review without false-flagging
  // unrelated paragraphs separated by blank lines.
  const prevBlock = sameBefore === '' && pre.length >= 2 ? pre.at(-2)!.trim() : ''
  const nextBlock = sameAfter === '' && suf.length >= 2 ? suf[1]!.trim() : ''
  return [sameBefore, sameAfter, prevBlock, nextBlock].join('\0')
}

function matchDocument(
  doc: Document,
  previous: Anchor[],
  next: Anchor[],
  pinned: Set<string>,
  changed: Set<string>,
) {
  const old = previous.filter((a) => a.status === 'resolved' && !isExistenceBinding(a.binding))
  const assigned = new Set<Anchor>(),
    matched = new Set<string>()
  function bind(a: Anchor, b: Anchor) {
    b.id = a.id
    assigned.add(b)
    matched.add(a.id)
    if (a.fingerprint && a.fingerprint !== b.fingerprint && (a.kind === 'definition' || a.kind === 'heading'))
      changed.add(a.id)
    if (a.binding.kind === 'file' && b.binding.kind === 'file' && a.binding.revision !== b.binding.revision)
      changed.add(a.id)
    if (
      doc.info.format === 'markdown' &&
      a.kind === 'paragraph' &&
      a.binding.kind === 'text' &&
      b.binding.kind === 'text' &&
      a.binding.revision !== b.binding.revision &&
      proseBlockContext(a.binding) !== proseBlockContext(b.binding)
    )
      changed.add(a.id)
  }
  const key = (a: Anchor) => a.kind + '\0' + (a.binding.kind === 'text' ? a.binding.exact : shape(a.binding))
  const prior = group(old, key),
    current = group(next, key)
  const sameRange = new Map(next.map((n) => [n.kind + shape(n.binding), n]))
  for (const a of old) {
    if (!isExistenceBinding(a.binding) && a.binding.revision === doc.info.revision) {
      const b = sameRange.get(a.kind + shape(a.binding))
      if (b && !assigned.has(b)) bind(a, b)
      continue
    }
    const k = key(a),
      options = current.get(k) ?? [],
      before = prior.get(k)!
    if (before.length === 1 && options.length === 1) {
      bind(a, options[0])
      continue
    }
    if (a.binding.kind !== 'text' || options.length > 128 || before.length > 128) continue
    const b = uniqueContext(a.binding, options)
    if (b && !assigned.has(b) && b.binding.kind === 'text' && uniqueContext(b.binding, before) === a)
      bind(a, b)
  }
  // Only infer a rename on a unique, unchanged declaration or call shape.
  // Repeated signatures, swaps and previously missing nodes require explicit review.
  const sig = (a: Anchor) => a.kind + '\0' + a.fingerprint
  const prevSig = group(
      old.filter((a) => !!a.fingerprint),
      sig,
    ),
    nextSig = group(
      next.filter((a) => !!a.fingerprint),
      sig,
    )
  for (const a of old) {
    if (!a.fingerprint || matched.has(a.id) || !['definition', 'use'].includes(a.kind)) continue
    const options = nextSig.get(sig(a))
    if (
      prevSig.get(sig(a))?.length === 1 &&
      options?.length === 1 &&
      !assigned.has(options[0]) &&
      !current.has(key(a)) &&
      !prior.has(key(options[0]))
    )
      bind(a, options[0])
  }
  const result: Anchor[] = []
  for (const a of previous) {
    if (!pinned.has(a.id) || matched.has(a.id)) continue
    if (a.status === 'resolved' && a.binding.kind === 'path') {
      result.push(a)
    } else if (a.status === 'resolved' && !isExistenceBinding(a.binding) && a.binding.revision === doc.info.revision) {
      result.push(a)
    } else if (
      a.status === 'review' &&
      a.candidates?.length &&
      a.candidates.every(
        (c) => !c.path && !isExistenceBinding(c.binding) && c.binding.revision === doc.info.revision,
      )
    ) {
      result.push(a)
    } else {
      const updated = relocateSelection(a, doc)
      if (updated.status !== 'resolved' || a.binding.kind === 'file') changed.add(a.id)
      if (
        ['markdown', 'text'].includes(doc.info.format) &&
        a.binding.kind === 'text' &&
        updated.binding.kind === 'text'
      ) {
        if (proseBlockContext(a.binding) !== proseBlockContext(updated.binding)) changed.add(a.id)
      }
      result.push(updated)
    }
  }
  return result
}

function captureRevisionChanged(prev?: Anchor, cur?: Anchor) {
  if (!prev || !cur) return false
  if (isExistenceBinding(prev.binding) || isExistenceBinding(cur.binding)) return false
  return prev.binding.revision !== cur.binding.revision
}

function inferMovedDirectory(oldDir: string, moved: Map<string, string>, allDirs: Set<string>): string | undefined {
  const prefix = oldDir + '/'
  const destinations = new Set<string>()
  for (const [oldFile, newFile] of moved) {
    if (!oldFile.startsWith(prefix)) continue
    const rel = oldFile.slice(prefix.length)
    const suffix = '/' + rel
    if (!newFile.endsWith(suffix)) return undefined
    const dest = newFile.slice(0, newFile.length - suffix.length)
    if (!dest) return undefined
    destinations.add(dest)
    if (destinations.size > 1) return undefined
  }
  if (destinations.size !== 1) return undefined
  const [dest] = destinations
  return allDirs.has(dest) ? dest : undefined
}

async function reconcileGraph(
  ws: Workspace,
  g: Graph,
  writeCache = false,
  adapterOptions?: ExternalAdapterOptions,
): Promise<Graph> {
  const cfg = ws.config()
  const policy = ws.policy()
  const diagnostics: Graph['diagnostics'] = []
  const adapterEntries = loadExternalAdaptersConfig(adapterOptions)
  const pushedFacts = loadPushedAdapterFacts(ws.cacheDir)
  const pool = adapterEntries.length ? new ExternalAdapterPool(ws.root, adapterEntries) : undefined
  try {
    if (pool) await pool.discoverDynamicCapabilities()
    const retained = new Set(g.links.filter(durable).flatMap((l) => [l.source, l.target]))
    const extra = new Set(g.anchors.filter((a) => retained.has(a.id)).map((a) => a.path))
    for (const p of pushedFacts.keys()) extra.add(p)
    const { docs, dirs, allDirs, stamps, includeAsset } = ws.scan(
      extra,
      diagnostics,
      cfg,
      pool?.extraExtensions,
    )
    for (const [p, rec] of pushedFacts) {
      const existing = docs.get(p)
      if (existing && existing.info.format === 'asset' && rec.format && rec.format !== 'asset') {
        docs.set(p, new Document(p, existing.data, rec.format))
      }
    }
    const cache = loadParseCache(ws.cacheDir)
    const { all, edges, nextCache } = await discover(docs, cfg, includeAsset, cache, {
      pool,
      pushedFacts,
    })
    const oldFiles = new Set(g.resources.filter((d) => d.format !== 'directory').map((d) => d.path))
    const freshFiles = group(
      [...docs.values()].filter((d) => !oldFiles.has(d.path)),
      (d) => d.info.revision,
    )
    const gone = group(
      g.resources.filter((d) => d.format !== 'directory' && !docs.has(d.path)),
      (d) => d.revision,
    )
    const moved = new Map<string, string>()
    for (const [rev, prev] of gone) {
      const possible = freshFiles.get(rev)
      if (prev.length === 1 && possible?.length === 1 && possible[0].info.format === prev[0].format)
        moved.set(prev[0].path, possible[0].path)
    }
    const before = group(
      g.anchors
        .filter((a) => a.binding.kind !== 'directory')
        .map((a) => {
          if (a.binding.kind === 'path') return a
          return {
            ...a,
            path: moved.get(a.path) ?? a.path,
            label: a.kind === 'file' ? (moved.get(a.path) ?? a.label) : a.label,
          }
        }),
      (a) => a.path,
    )
    const oldById = new Map(g.anchors.map((a) => [a.id, a]))
    const failed = new Set<string>()
    for (const f of all.values()) {
      diagnostics.push(...f.diagnostics)
      if (f.diagnostics.some((d) => d.message.startsWith('Syntax error'))) failed.add(f.path)
    }
    const preserved = g.links.filter(
      (l) => durable(l) || [l.source, l.target].some((id) => failed.has(oldById.get(id)!.path)),
    )
    const pinned = new Set(preserved.flatMap((l) => [l.source, l.target]))
    const changed = new Set<string>()
    const anchors: Anchor[] = []
    for (const [p, f] of all) {
      anchors.push(...f.items, ...matchDocument(f.doc, before.get(p) ?? [], f.items, pinned, changed))
    }
    for (const [p, old] of before)
      if (!docs.has(p)) {
        for (const a of old)
          if (pinned.has(a.id)) {
            if (a.binding.kind === 'path' && moved.has(p)) {
              const dest = moved.get(p)!
              anchors.push(
                pending(a, 'File moved or renamed', [
                  { path: dest, binding: { kind: 'path' }, reason: 'moved file (identical content)' },
                ]),
              )
            } else {
              anchors.push(pending(a, 'File missing, ignored or unavailable'))
            }
            changed.add(a.id)
          }
      }
    const dirResources = new Map<string, Resource>(dirs)
    for (const a of g.anchors) {
      if (a.binding.kind !== 'directory' || !pinned.has(a.id)) continue
      if (dirs.has(a.path)) {
        if (a.binding.revision) {
          const current = ws.readDirectoryEntries(a.path)
          if (a.status === 'resolved' && a.binding.revision === current.revision) {
            anchors.push(a)
          } else {
            const issue = a.status === 'unresolved' ? 'Directory reappeared' : 'Directory entries changed'
            anchors.push(
              pending(a, issue, [
                {
                  binding: { kind: 'directory', revision: current.revision },
                  reason: `updated directory entries (${current.entries.length} items)`,
                },
              ]),
            )
            changed.add(a.id)
          }
        } else if (a.status === 'resolved') {
          anchors.push(a)
        } else {
          anchors.push(pending(a, 'Directory reappeared', [{ binding: { kind: 'directory' }, reason: 'same path' }]))
          changed.add(a.id)
        }
      } else {
        const dest = inferMovedDirectory(a.path, moved, allDirs)
        if (dest) {
          dirResources.set(dest, { path: dest, revision: DIRECTORY_REVISION, format: 'directory', size: 0 })
          const movedBinding: Binding = a.binding.revision
            ? { kind: 'directory', revision: ws.readDirectoryEntries(dest).revision }
            : { kind: 'directory' }
          anchors.push(
            pending(a, 'Directory moved or renamed', [
              { path: dest, binding: movedBinding, reason: 'moved directory (matching files)' },
            ]),
          )
        } else {
          anchors.push(pending(a, 'Directory missing, ignored or unavailable'))
        }
        changed.add(a.id)
      }
    }
    const current = new Map(anchors.map((a) => [a.id, a]))
    const links: Link[] = preserved.map((l) => {
      const stale = [l.source, l.target].some(
        (id) =>
          changed.has(id) ||
          current.get(id)?.status !== 'resolved' ||
          (l.owner === 'capture' && captureRevisionChanged(oldById.get(id), current.get(id))),
      )
      if (l.status === 'retired') return l
      return stale || !durable(l) ? { ...l, status: 'review' } : l
    })
    const known = new Set(links.map(pair))
    const priorLinks = new Map(g.links.map((l) => [pair(l), l.id]))
    for (const { source, target, owner, rel, evidence } of edges) {
      const e = { source: source.id, target: target.id, owner, rel }
      const k = pair(e)
      if (known.has(k) || e.source === e.target) continue
      known.add(k)
      links.push({ ...e, id: priorLinks.get(k) ?? fresh('l'), status: 'active', evidence })
    }
    // Verify files did not change concurrently during indexing without re-hashing unchanged files.
    for (const d of docs.values()) {
      const stamp = stamps.get(d.path)
      if (stamp) ws.unchangedSince(d.path, stamp, d.info.revision)
      else ws.current(d.path, d.info.revision)
    }
    if (policy !== ws.policy()) fail('revisionMismatch', 'Configuration changed during indexing')
    if (writeCache) saveParseCache(ws.cacheDir, nextCache)
    return {
      kankei: VERSION,
      policy,
      resources: [...[...docs.values()].map((d) => d.info), ...dirResources.values()],
      anchors,
      links,
      diagnostics,
    }
  } finally {
    if (pool) await pool.close()
  }
}

/**
 * Fast reconciliation path for hooks and large-repo drift checks:
 * inspects only files referenced by durable links. Automatically falls back
 * to a full workspace scan (returns undefined) if any linked file is missing
 * (so unchanged file moves are still detected cleanly).
 */
async function reconcileLinkedFast(
  ws: Workspace,
  base: Graph,
  adapterOptions?: ExternalAdapterOptions,
): Promise<Graph | undefined> {
  const durableLinks = base.links.filter(durable)
  if (!durableLinks.length) {
    return { kankei: VERSION, resources: [], anchors: [], links: [], diagnostics: [] }
  }
  const pinned = new Set(durableLinks.flatMap((l) => [l.source, l.target]))
  const oldAnchors = base.anchors.filter((a) => pinned.has(a.id))
  if (oldAnchors.some((a) => a.status !== 'resolved' && isExistenceBinding(a.binding))) {
    return undefined
  }
  const oldById = new Map(oldAnchors.map((a) => [a.id, a]))
  const before = group(oldAnchors, (a) => a.path)
  const linkedPaths = [...before.keys()].sort()

  const cfg = ws.config()
  const docs = new Map<string, Document>()
  const dirs = new Map<string, Resource>()
  for (const p of linkedPaths) {
    const groupAnchors = before.get(p) ?? []
    const expectsDir = groupAnchors.some((a) => a.binding.kind === 'directory')
    const expectsFile = groupAnchors.some((a) => a.binding.kind !== 'directory')
    if (expectsDir && expectsFile) return undefined
    try {
      if (expectsDir) {
        dirs.set(p, ws.readDirectory(p))
        for (const a of groupAnchors) {
          if (a.binding.kind === 'directory' && a.binding.revision) {
            if (a.status !== 'resolved' || ws.readDirectoryEntries(p).revision !== a.binding.revision) {
              return undefined
            }
          }
        }
      } else {
        docs.set(p, ws.read(p, cfg.languages))
      }
    } catch {
      // Missing or unreadable linked entry -> fall back to full scan for move detection.
      return undefined
    }
  }

  const dirtyDocs = new Map<string, Document>()
  for (const [p, doc] of docs) {
    const prev = before.get(p) ?? []
    if (
      prev.some(
        (a) =>
          a.status !== 'resolved' || (!isExistenceBinding(a.binding) && a.binding.revision !== doc.info.revision),
      )
    ) {
      dirtyDocs.set(p, doc)
    }
  }

  const resources = linkedPaths.map((p) => dirs.get(p) ?? docs.get(p)!.info)

  // Zero-parse fast exit: every linked anchor is resolved at the file's current revision and no durable link needs review.
  if (dirtyDocs.size === 0 && durableLinks.every((l) => l.status !== 'review')) {
    return {
      kankei: VERSION,
      resources,
      anchors: oldAnchors,
      links: durableLinks,
      diagnostics: [],
    }
  }

  // Partial parse: parse only the modified linked files without loading the full-repo parse cache.
  const adapterEntries = loadExternalAdaptersConfig(adapterOptions)
  const pushedFacts = loadPushedAdapterFacts(ws.cacheDir)
  const dirtyFormats = new Set([...dirtyDocs.values()].map((d) => d.info.format))
  const relevantAdapters = adapterEntries.filter(
    (e) => !e.formats?.length || e.formats.some((fmt) => dirtyFormats.has(fmt)),
  )
  const pool = relevantAdapters.length ? new ExternalAdapterPool(ws.root, relevantAdapters) : undefined
  let all: Map<string, import('./facts').Facts>
  try {
    if (pool) {
      await pool.discoverDynamicCapabilities()
      for (const [p, doc] of dirtyDocs) {
        if (doc.info.format === 'asset') {
          const upgraded = ws.read(p, cfg.languages, pool.extraExtensions)
          dirtyDocs.set(p, upgraded)
          docs.set(p, upgraded)
        }
      }
    }
    const discovered = dirtyDocs.size
      ? await discover(dirtyDocs, cfg, () => undefined, undefined, { pool, pushedFacts })
      : { all: new Map() }
    all = discovered.all
  } finally {
    if (pool) await pool.close()
  }
  const diagnostics: Graph['diagnostics'] = []
  for (const f of all.values()) {
    for (const d of f.diagnostics) {
      if (d.message.startsWith('Syntax error')) diagnostics.push(d)
    }
  }

  const changed = new Set<string>()
  const anchors: Anchor[] = []
  for (const p of linkedPaths) {
    const parsed = all.get(p)
    if (parsed) {
      anchors.push(...parsed.items, ...matchDocument(parsed.doc, before.get(p) ?? [], parsed.items, pinned, changed))
    } else {
      anchors.push(...(before.get(p) ?? []))
    }
  }
  const current = new Map(anchors.map((a) => [a.id, a]))
  const links: Link[] = durableLinks.map((l) => {
    const stale = [l.source, l.target].some(
      (id) =>
        changed.has(id) ||
        current.get(id)?.status !== 'resolved' ||
        (l.owner === 'capture' && captureRevisionChanged(oldById.get(id), current.get(id))),
    )
    if (l.status === 'retired') return l
    return stale ? { ...l, status: 'review' } : l
  })

  // Keep only anchors referenced by durableLinks so the fast graph stays compact and valid.
  const keptAnchors = anchors.filter((a) => pinned.has(a.id))
  const finalResources = linkedPaths.map((p) => dirs.get(p) ?? docs.get(p)!.info)
  return {
    kankei: VERSION,
    resources: finalResources,
    anchors: keptAnchors,
    links,
    diagnostics,
  }
}

export async function reconcileWorkspace(
  ws: Workspace,
  options?: { fast?: boolean } & ExternalAdapterOptions,
): Promise<Graph> {
  const digest = linkbaseDigest(ws)
  if (options?.fast && digest) {
    // Hydrate directly from committed .kankei/links.json without loading the full .kankei/cache/index.json cache.
    const fastBase = hydrateGraph(ws, empty(), true)
    const fastGraph = await reconcileLinkedFast(ws, fastBase, options)
    if (fastGraph) {
      checkGraph(fastGraph)
      return fastGraph
    }
  }
  const hasIndex = ws.hasIndex()
  const local = hasIndex ? ws.load() : empty()
  const shouldHydrate = !!digest && (!hasIndex || readSyncMarker(ws) !== digest)
  const base = hydrateGraph(ws, local, shouldHydrate)
  if (options?.fast && !digest) {
    const fastGraph = await reconcileLinkedFast(ws, base, options)
    if (fastGraph) {
      checkGraph(fastGraph)
      return fastGraph
    }
  }
  const next = await reconcileGraph(ws, base, false, options)
  checkGraph(next)
  return next
}

export async function indexWorkspace(
  ws: Workspace,
  options?: { syncLinkbase?: boolean } & ExternalAdapterOptions,
): Promise<Graph> {
  const hasIndex = ws.hasIndex()
  const digest = linkbaseDigest(ws)
  const shouldHydrate = !!digest && (!hasIndex || readSyncMarker(ws) !== digest)
  const graph = await ws.update(async (g) => {
    const base = hydrateGraph(ws, g, shouldHydrate)
    const next = await reconcileGraph(ws, base, true, options)
    Object.assign(g, next)
    return g
  }, true)
  if (options?.syncLinkbase) {
    writeLinkbase(ws, graph)
  } else if (digest) {
    writeSyncMarker(ws, digest)
  }
  cleanupLegacyCache(ws)
  return graph
}

/**
 * Load the local index graph, automatically hydrating durable links from `.kankei/links.json`
 * (or `.kankei/links/*.json`) whenever the linkbase on disk changed since the last sync.
 * Prevents stale cache durable links from being resurrected after manual edits or git operations.
 */
export async function ensureSyncedIndex(ws: Workspace): Promise<Graph> {
  if (!ws.hasIndex()) return indexWorkspace(ws)
  const digest = linkbaseDigest(ws)
  if (digest && readSyncMarker(ws) !== digest) {
    const local = ws.load()
    const lb = loadLinkbase(ws)
    const localRev = new Map(local.resources.map((r) => [r.path, r.revision]))
    const compatible = lb.resources.every(
      (r) => !localRev.has(r.path) || localRev.get(r.path) === r.revision,
    )
    if (compatible) {
      const updated = await ws.update((g) => {
        Object.assign(g, hydrateGraph(ws, g, true))
        return g
      })
      writeSyncMarker(ws, digest)
      return updated
    }
    return indexWorkspace(ws)
  }
  return ws.load()
}
