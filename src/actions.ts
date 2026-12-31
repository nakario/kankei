import { isDeepStrictEqual } from 'node:util'
import {
  Anchor,
  Binding,
  DurableOwner,
  Endpoint,
  Graph,
  Link,
  Selector,
  fail,
  findAnchor,
  findLink,
  fresh,
  pair,
  shape,
  shortLabel,
  durable,
  isCoreBinding,
  pendingAnchors,
} from './model'
import { Workspace, reviewKey, checkGraph } from './storage'
import { Document } from './document'
import { Facts } from './facts'
import { parseProse, slug } from './prose'
import { canonicalize } from './linkbase'

export type LinkMeta = {
  evidence?: string
  note?: string
  reviewedBy?: string
}

function cleanMeta(value: string | undefined, max: number, field: string) {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > max) fail('badParams', field + ' exceeds ' + max + ' characters')
  return trimmed
}

export function verify(ws: Workspace, a: Anchor) {
  if (a.status !== 'resolved') fail('needsReview', 'Confirm the anchor location first: ' + a.id)
  const doc = ws.current(a.path, a.binding.revision)
  if (isCoreBinding(a.binding) && !isDeepStrictEqual(doc.bind(a.binding), a.binding))
    fail('invalidGraph', 'Binding does not match the file: ' + a.id)
  return doc
}
export function endpoint(ws: Workspace, g: Graph, spec: Endpoint) {
  if (typeof spec === 'string') {
    const a = findAnchor(g, spec)
    verify(ws, a)
    return a
  }
  if (!spec || !spec.selector) fail('badSelector', 'Expected anchor ID or path, revision and selector')
  const doc = ws.current(spec.path, spec.revision)
  const b = doc.bind(spec.selector)
  const resource = g.resources.find((r) => r.path === spec.path)
  if (resource && resource.revision !== spec.revision) fail('revisionMismatch', 'Index the saved files first')
  if (!resource) g.resources.push(doc.info)
  const match = g.anchors.find(
    (a) => a.path === spec.path && a.status === 'resolved' && shape(a.binding) === shape(b),
  )
  if (match) {
    verify(ws, match)
    return match
  }
  const a: Anchor = {
    id: fresh('a'),
    path: spec.path,
    kind: b.kind === 'text' ? 'selection' : b.kind === 'file' ? 'file' : 'region',
    label: b.kind === 'text' ? shortLabel(b.exact) : b.kind === 'file' ? spec.path : shape(b),
    binding: b,
    status: 'resolved',
  }
  g.anchors.push(a)
  return a
}
export function createLink(
  ws: Workspace,
  g: Graph,
  from: Endpoint,
  to: Endpoint,
  rel: string,
  owner: DurableOwner = 'human',
  meta?: LinkMeta,
) {
  if (!['human', 'agent', 'lsp'].includes(owner))
    fail('badParams', 'Owner must be human, agent, or lsp')
  if (typeof rel !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(rel))
    fail('badRelation', 'Use a lowercase relation, e.g. explains')
  const source = endpoint(ws, g, from),
    target = endpoint(ws, g, to)
  if (source.id === target.id) fail('badLink', 'Use different endpoints')
  const evidence = cleanMeta(meta?.evidence, 2000, 'evidence')
  const note = cleanMeta(meta?.note, 2000, 'note')
  const reviewedBy = cleanMeta(meta?.reviewedBy, 120, 'reviewedBy')
  const link: Link = {
    id: fresh('l'),
    source: source.id,
    target: target.id,
    owner,
    rel,
    status: 'active',
    ...(evidence ? { evidence } : {}),
    ...(note ? { note } : {}),
    ...(reviewedBy ? { reviewedBy } : {}),
  }
  const exists = g.links.find((l) => pair(l) === pair(link))
  if (exists) {
    if (exists.status !== 'active')
      fail('needsReview', 'Link exists with status ' + exists.status + ': ' + exists.id)
    if (evidence) exists.evidence = evidence
    if (note) exists.note = note
    if (reviewedBy) exists.reviewedBy = reviewedBy
    return exists
  }
  g.links.push(link)
  return link
}

export type ReviewSibling = {
  link: Link
  shared: Anchor
  peer: Anchor
}

export function review(g: Graph) {
  const byId = new Map(g.anchors.map((a) => [a.id, a]))
  const activeDurableByAnchor = new Map<string, Link[]>()
  for (const l of g.links) {
    if (!durable(l) || l.status !== 'active') continue
    for (const id of [l.source, l.target]) {
      const list = activeDurableByAnchor.get(id)
      if (list) list.push(l)
      else activeDurableByAnchor.set(id, [l])
    }
  }
  return {
    anchors: pendingAnchors(g).map((a) => ({ anchor: a, token: reviewKey(a) })),
    links: g.links
      .filter((l) => l.status === 'review' && durable(l))
      .map((link) => {
        const source = byId.get(link.source)!,
          target = byId.get(link.target)!
        const siblings: ReviewSibling[] = []
        const seen = new Set<string>([link.id])
        for (const shared of [target, source]) {
          for (const sib of activeDurableByAnchor.get(shared.id) ?? []) {
            if (seen.has(sib.id)) continue
            seen.add(sib.id)
            const peerId = sib.source === shared.id ? sib.target : sib.source
            const peer = byId.get(peerId)
            if (peer) siblings.push({ link: sib, shared, peer })
            if (siblings.length >= 8) break
          }
          if (siblings.length >= 8) break
        }
        return { link, source, target, token: reviewKey([link, source, target]), siblings }
      }),
  }
}
function expectToken(actual: string, wanted: string) {
  if (actual !== wanted)
    fail('revisionMismatch', 'Review changed. Reload the queue and inspect the latest version.')
}
function updateBinding(a: Anchor, doc: Document, b: Binding, replace: boolean) {
  a.path = doc.path
  a.binding = b
  a.status = 'resolved'
  a.label =
    b.kind === 'text'
      ? shortLabel(b.exact)
      : b.kind === 'file'
        ? doc.path
        : b.kind === 'rect'
          ? shape(b)
          : a.label || String(b.kind)
  if (replace) {
    a.kind = b.kind === 'text' ? 'selection' : b.kind === 'file' ? 'file' : 'region'
    delete a.fingerprint
  }
  delete a.candidates
  delete a.issue
}
export function accept(
  ws: Workspace,
  g: Graph,
  id: string,
  token: string,
  choice: number | Exclude<Endpoint, string>,
) {
  const a = findAnchor(g, id)
  expectToken(reviewKey(a), token)
  if (a.status === 'resolved') fail('badState', 'Anchor is already resolved')
  if (typeof choice === 'number') {
    const c = a.candidates?.[choice]
    if (!c || !Number.isInteger(choice)) fail('badChoice', 'Unknown candidate')
    const doc = ws.current(a.path, c.binding.revision)
    if (isCoreBinding(c.binding) && !isDeepStrictEqual(doc.bind(c.binding), c.binding))
      fail('invalidGraph', 'Invalid proposed location')
    updateBinding(a, doc, c.binding, true)
  } else {
    if (!choice || typeof choice !== 'object' || !choice.selector)
      fail('badChoice', 'Provide a candidate or selector')
    const doc = ws.current(choice.path, choice.revision)
    const r = g.resources.find((r) => r.path === doc.path)
    if (!r) g.resources.push(doc.info)
    else if (r.revision !== doc.info.revision) fail('revisionMismatch', 'Index the saved files first')
    updateBinding(a, doc, doc.bind(choice.selector), true)
  }
  // Keep the reviewed ID if the replacement has an unpinned, generated twin.
  // Redirect generated edges as well, so a lookup by the new quote stays unique.
  const twin = g.anchors.find(
    (b) =>
      b.id !== a.id &&
      b.path === a.path &&
      b.status === 'resolved' &&
      isDeepStrictEqual(a.binding, b.binding),
  )
  if (twin && !g.links.some((l) => durable(l) && (l.source === twin.id || l.target === twin.id))) {
    a.kind = twin.kind
    a.label = twin.label
    if (twin.fingerprint) a.fingerprint = twin.fingerprint
    for (const link of g.links) {
      if (link.source === twin.id) link.source = a.id
      if (link.target === twin.id) link.target = a.id
    }
    g.anchors = g.anchors.filter((b) => b !== twin)
  }
  // Location approval deliberately does not approve any relation.
  return a
}
export function decide(
  ws: Workspace,
  g: Graph,
  id: string,
  token: string,
  decision: 'confirm' | 'retire',
  meta?: { note?: string; reviewedBy?: string },
) {
  const l = findLink(g, id),
    source = findAnchor(g, l.source),
    target = findAnchor(g, l.target)
  expectToken(reviewKey([l, source, target]), token)
  if (!durable(l) || l.status !== 'review') fail('badState', 'Only pending durable relations can be reviewed')
  const note = cleanMeta(meta?.note, 2000, 'note')
  const reviewedBy = cleanMeta(meta?.reviewedBy, 120, 'reviewedBy')
  if (decision === 'confirm') {
    verify(ws, source)
    verify(ws, target)
    l.status = 'active'
  } else if (decision === 'retire') l.status = 'retired'
  else fail('badChoice', 'Use confirm or retire')
  if (note) l.note = note
  if (reviewedBy) l.reviewedBy = reviewedBy
  return l
}
export function remove(g: Graph, id: string) {
  const l = findLink(g, id)
  if (!durable(l)) fail('badState', 'Generated links are managed by their adapter')
  g.links = g.links.filter((x) => x !== l)
  const attached = new Set(g.links.flatMap((e) => [e.source, e.target]))
  g.anchors = g.anchors.filter(
    (a) =>
      attached.has(a.id) || (a.status === 'resolved' && !['selection', 'region', 'file'].includes(a.kind)),
  )
  return l
}
export function related(
  ws: Workspace,
  g: Graph,
  id: string,
  dir: 'in' | 'out' | 'both' = 'both',
  rel?: string,
) {
  if (!['in', 'out', 'both'].includes(dir)) fail('badDirection', 'Use in, out or both')
  const a = findAnchor(g, id)
  verify(ws, a)
  const result = []
  const byId = new Map(g.anchors.map((a) => [a.id, a]))
  for (const link of g.links) {
    if (link.status !== 'active' || (rel && link.rel !== rel)) continue
    const out = link.source === id
    if (!((out && dir !== 'in') || (link.target === id && dir !== 'out'))) continue
    const other = byId.get(out ? link.target : link.source)!
    verify(ws, other)
    result.push({ direction: out ? 'out' : 'in', link, other })
  }
  return result
}
export function validateWorkspace(ws: Workspace, g: Graph) {
  checkGraph(g)
  if (g.policy && g.policy !== ws.policy())
    fail('revisionMismatch', 'Configuration or ignore rules changed. Index again.')
  const docs = new Map(g.resources.map((r) => [r.path, ws.current(r.path, r.revision)]))
  for (const r of g.resources)
    if (docs.get(r.path)!.data.length !== r.size) fail('invalidGraph', 'Incorrect size for ' + r.path)
  if (g.policy) {
    const current = ws.scan(new Set(docs.keys()), []).docs
    if (current.size !== docs.size || [...current.keys()].some((p) => !docs.has(p)))
      fail('revisionMismatch', 'Workspace file list changed. Index again.')
  }
  for (const a of g.anchors) {
    const doc = docs.get(a.path)
    for (const b of [
      ...(a.status === 'resolved' ? [a.binding] : []),
      ...(a.candidates ?? []).map((c) => c.binding),
    ]) {
      if (!doc || doc.info.revision !== b.revision) fail('invalidGraph', 'Invalid selection ' + a.id)
      if (isCoreBinding(b) && !isDeepStrictEqual(doc.bind(b), b)) fail('invalidGraph', 'Invalid selection ' + a.id)
    }
  }
  return true
}
export function portable(g: Graph): Graph {
  return canonicalize(g)
}
export function merge(ws: Workspace, g: Graph, input: Graph) {
  checkGraph(input)
  if (input.links.some((l) => !durable(l)))
    fail('badImport', 'Use a curated export, without generated relations')
  validateWorkspace(ws, input)
  const map = new Map<string, string>()
  for (const r of input.resources) {
    const existing = g.resources.find((s) => s.path === r.path)
    if (existing && existing.revision !== r.revision) fail('revisionMismatch', 'Index the saved files first')
    if (!existing) g.resources.push(r)
  }
  for (const a of input.anchors) {
    const conflict = g.anchors.find((b) => b.id === a.id)
    if (conflict && !isDeepStrictEqual(a, conflict)) fail('conflict', 'Conflicting anchor ID ' + a.id)
    const match =
      conflict ??
      (a.status === 'resolved' &&
        g.anchors.find(
          (b) => b.status === 'resolved' && b.path === a.path && isDeepStrictEqual(b.binding, a.binding),
        ))
    if (!match) g.anchors.push(a)
    map.set(a.id, match ? match.id : a.id)
  }
  let count = 0
  for (const l of input.links) {
    const out = { ...l, source: map.get(l.source)!, target: map.get(l.target)! }
    const conflict = g.links.find((x) => x.id === l.id)
    if (conflict && !isDeepStrictEqual(out, conflict)) fail('conflict', 'Conflicting link ID ' + l.id)
    if (!g.links.some((x) => pair(x) === pair(out))) {
      g.links.push(out)
      count++
    }
  }
  return { added: count }
}

// Human-readable CLI locators are resolved before persistence. The wire format uses selectors.
export function locate(ws: Workspace, g: Graph, input: string): Endpoint {
  if (g.anchors.some((a) => a.id === input)) return input
  const i = input.indexOf('::'),
    p = i === -1 ? input : input.slice(0, i)
  const doc = ws.read(p)
  const value = i === -1 ? '' : input.slice(i + 2)
  let selector: Selector
  if (i === -1) selector = { kind: 'file' }
  else if (/^xywh=\d+,\d+,\d+,\d+$/.test(value)) {
    const [x, y, width, height] = value.slice(5).split(',').map(Number)
    selector = { kind: 'rect', x, y, width, height }
  } else if (/^bytes=\d+,\d+$/.test(value)) {
    const [start, end] = value.slice(6).split(',').map(Number)
    selector = { kind: 'text', start, end }
  } else if (/^L\d+(?:-L?\d+)?$/.test(value)) {
    const m = value.match(/^L(\d+)(?:-L?(\d+))?$/)!
    const startLine = Number(m[1])
    const endLine = m[2] ? Number(m[2]) : startLine
    if (startLine < 1 || endLine < startLine || endLine > doc.lines.length)
      fail('badRange', 'Line range out of bounds in ' + p + ': ' + value)
    const startOffset = doc.lineRange(startLine - 1).start
    const endOffset = doc.lineRange(endLine - 1).end
    if (endOffset <= startOffset) fail('badRange', 'Line range is empty in ' + p + ': ' + value)
    selector = { kind: 'text', start: doc.byte(startOffset), end: doc.byte(endOffset) }
  } else if (value.startsWith('#') && value.length > 1) {
    if (doc.info.format !== 'markdown' && !/\.(rst|adoc|asciidoc)$/i.test(doc.path))
      fail('badSelector', 'Heading locator (#...) requires a Markdown, reStructuredText, or AsciiDoc file')
    let fragment = value.slice(1)
    try {
      fragment = decodeURIComponent(fragment)
    } catch {}
    const facts = new Facts(doc)
    parseProse(facts, false)
    const target = facts.headings.get(fragment.toLowerCase()) ?? facts.headings.get(slug(fragment))
    if (!target || target.binding.kind !== 'text')
      fail('notFound', 'Heading not found in ' + p + ': ' + value)
    selector = { kind: 'text', start: target.binding.start, end: target.binding.end }
  } else {
    const isLiteral = value.startsWith('literal=')
    const text = isLiteral ? value.slice(8) : value
    if (!isLiteral) {
      const lineDisambig = /^(.+)@L(\d+)$/.exec(text)
      if (lineDisambig) {
        const symName = lineDisambig[1]
        const targetLine = Number(lineDisambig[2])
        if (targetLine >= 1 && targetLine <= doc.lines.length) {
          const defs = g.anchors.filter(
            (a) =>
              a.path === p &&
              a.status === 'resolved' &&
              a.kind === 'definition' &&
              a.label === symName &&
              a.binding.kind === 'text' &&
              a.binding.revision === doc.info.revision &&
              doc.position(a.binding.start).line + 1 === targetLine,
          )
          if (defs.length === 1) return defs[0].id
        }
      }
    }
    const start = doc.text.indexOf(text)
    if (!text || start < 0) fail('notFound', 'Quote not found in ' + p)
    if (doc.text.indexOf(text, start + 1) !== -1) {
      if (!isLiteral) {
        const defs = g.anchors.filter(
          (a) =>
            a.path === p &&
            a.status === 'resolved' &&
            a.kind === 'definition' &&
            a.label === text &&
            a.binding.revision === doc.info.revision,
        )
        if (defs.length === 1) return defs[0].id
      }
      fail('ambiguous', 'Quote is not unique. Use an anchor ID, L10-L20, #heading, or bytes=start,end.')
    }
    selector = { kind: 'text', start: doc.byte(start), end: doc.byte(start + text.length) }
  }
  return { path: p, revision: doc.info.revision, selector }
}
export function resolveLocator(ws: Workspace, g: Graph, input: string) {
  const s = locate(ws, g, input)
  if (typeof s === 'string') return s
  const binding = ws.current(s.path, s.revision).bind(s.selector)
  const found = g.anchors.filter(
    (a) => a.path === s.path && a.status === 'resolved' && isDeepStrictEqual(binding, a.binding),
  )
  if (!found.length) fail('notFound', 'Not an indexed anchor. Use kankei anchors.')
  if (found.length > 1) fail('ambiguous', 'Multiple anchors match. Use an ID.')
  return found[0].id
}
