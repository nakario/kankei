import { Anchor, AnchorKind, Binding, Diagnostic, Link, fresh, shortLabel, fail } from './model'
import { Document } from './document'
import type { CommentRefKind, SerializedCommentBlock } from './comments'

export type Edge = { source: Anchor; target: Anchor; rel: string; owner: Link['owner']; evidence: string }
export type SymbolFact = { a: Anchor; scope: string; exported?: boolean; defaultExport?: boolean }
export type HttpFact = { a: Anchor; method: string; route: string }
export type Imported = { name: string; local: string; module: string; paths?: string[]; isDefault?: boolean }
export type Reexported = { name: string; exportedAs: string; module: string; paths?: string[]; star?: boolean }
export type CommentMentionFact = {
  a: Anchor
  symbol: string
  qualifier?: string
  filePath?: string
  refKind: CommentRefKind
  needsUnimportedCheck?: boolean
  line: number
}

export type SerializedAnchor = {
  kind: AnchorKind
  label: string
  binding: Binding
  fingerprint?: string
}

export type SerializedCommentMention = {
  idx: number
  symbol: string
  qualifier?: string
  filePath?: string
  refKind: CommentRefKind
  needsUnimportedCheck?: boolean
  line: number
}

export type SerializedFacts = {
  items: SerializedAnchor[]
  definitions: { idx: number; scope: string; exported?: boolean; defaultExport?: boolean }[]
  uses: { idx: number; scope: string }[]
  imports: Imported[]
  reexports?: Reexported[]
  requests: { idx: number; method: string; route: string }[]
  handlers: { idx: number; method: string; route: string }[]
  headings: [string, number][]
  urls: { idx: number; url: string }[]
  mentions: number[]
  comments?: SerializedCommentBlock[]
  commentMentions?: SerializedCommentMention[]
  fileIdx?: number
  diagnostics: string[]
  packageName?: string
}

export class Facts {
  items: Anchor[] = []
  definitions: SymbolFact[] = []
  uses: SymbolFact[] = []
  imports: Imported[] = []
  reexports: Reexported[] = []
  requests: HttpFact[] = []
  handlers: HttpFact[] = []
  headings = new Map<string, Anchor>()
  urls: { a: Anchor; url: string }[] = []
  mentions: Anchor[] = []
  comments: SerializedCommentBlock[] = []
  commentMentions: CommentMentionFact[] = []
  file?: Anchor
  diagnostics: Diagnostic[] = []
  packageName?: string
  readonly maxAnchors: number
  constructor(
    readonly doc: Document,
    maxAnchors = 10000,
  ) {
    this.maxAnchors = maxAnchors
  }
  get path() {
    return this.doc.path
  }
  atLimit() {
    return this.items.length >= this.maxAnchors
  }
  warn(message: string) {
    if (this.diagnostics.length < 50) this.diagnostics.push({ path: this.path, message })
  }
  add(kind: AnchorKind, binding: Binding, label?: string, fingerprint?: string): Anchor {
    if (this.items.length >= this.maxAnchors) fail('tooLarge', 'Too many anchors in ' + this.path)
    const a: Anchor = {
      id: fresh('a'),
      path: this.path,
      kind,
      status: 'resolved',
      label: label ?? (binding.kind === 'text' ? shortLabel(binding.exact) : this.path),
      binding,
    }
    if (fingerprint) a.fingerprint = fingerprint
    this.items.push(a)
    return a
  }
  whole(): Anchor {
    return (this.file ??= this.add('file', this.doc.bind({ kind: 'file' })))
  }
}

export function serializeFacts(f: Facts): SerializedFacts {
  const index = new Map<Anchor, number>()
  const items: SerializedAnchor[] = f.items.map((a, i) => {
    index.set(a, i)
    return {
      kind: a.kind,
      label: a.label,
      binding: a.binding,
      ...(a.fingerprint ? { fingerprint: a.fingerprint } : {}),
    }
  })
  return {
    items,
    definitions: f.definitions.map((d) => ({
      idx: index.get(d.a)!,
      scope: d.scope,
      ...(d.exported ? { exported: true } : {}),
      ...(d.defaultExport ? { defaultExport: true } : {}),
    })),
    uses: f.uses.map((u) => ({ idx: index.get(u.a)!, scope: u.scope })),
    imports: f.imports,
    ...(f.reexports.length ? { reexports: f.reexports } : {}),
    requests: f.requests.map((r) => ({ idx: index.get(r.a)!, method: r.method, route: r.route })),
    handlers: f.handlers.map((h) => ({ idx: index.get(h.a)!, method: h.method, route: h.route })),
    headings: [...f.headings.entries()].map(([k, a]) => [k, index.get(a)!]),
    urls: f.urls.map((u) => ({ idx: index.get(u.a)!, url: u.url })),
    mentions: f.mentions.map((a) => index.get(a)!),
    ...(f.comments.length ? { comments: f.comments.map((c) => ({ ...c })) } : {}),
    ...(f.commentMentions.length
      ? {
          commentMentions: f.commentMentions.map((cm) => ({
            idx: index.get(cm.a)!,
            symbol: cm.symbol,
            ...(cm.qualifier ? { qualifier: cm.qualifier } : {}),
            ...(cm.filePath ? { filePath: cm.filePath } : {}),
            refKind: cm.refKind,
            ...(cm.needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
            line: cm.line,
          })),
        }
      : {}),
    ...(f.file ? { fileIdx: index.get(f.file)! } : {}),
    diagnostics: f.diagnostics.map((d) => d.message),
    ...(f.packageName ? { packageName: f.packageName } : {}),
  }
}

export function deserializeFacts(doc: Document, data: SerializedFacts, maxAnchors = 10000): Facts {
  const f = new Facts(doc, Math.max(maxAnchors, data.items.length))
  for (const item of data.items) {
    f.add(item.kind, structuredClone(item.binding), item.label, item.fingerprint)
  }
  for (const d of data.definitions) {
    f.definitions.push({
      a: f.items[d.idx],
      scope: d.scope,
      ...(d.exported ? { exported: true } : {}),
      ...(d.defaultExport ? { defaultExport: true } : {}),
    })
  }
  for (const u of data.uses) f.uses.push({ a: f.items[u.idx], scope: u.scope })
  f.imports = data.imports.map((i) => ({ ...i, ...(i.paths ? { paths: [...i.paths] } : {}) }))
  f.reexports = (data.reexports ?? []).map((r) => ({ ...r, ...(r.paths ? { paths: [...r.paths] } : {}) }))
  for (const r of data.requests) f.requests.push({ a: f.items[r.idx], method: r.method, route: r.route })
  for (const h of data.handlers) f.handlers.push({ a: f.items[h.idx], method: h.method, route: h.route })
  for (const [k, idx] of data.headings) f.headings.set(k, f.items[idx])
  for (const u of data.urls) f.urls.push({ a: f.items[u.idx], url: u.url })
  for (const idx of data.mentions) f.mentions.push(f.items[idx])
  f.comments = (data.comments ?? []).map((c) => ({
    ...c,
    ...(c.localExcluded ? { localExcluded: [...c.localExcluded] } : {}),
    ...(c.calledInScope ? { calledInScope: [...c.calledInScope] } : {}),
  }))
  for (const cm of data.commentMentions ?? []) {
    f.commentMentions.push({
      a: f.items[cm.idx],
      symbol: cm.symbol,
      ...(cm.qualifier ? { qualifier: cm.qualifier } : {}),
      ...(cm.filePath ? { filePath: cm.filePath } : {}),
      refKind: cm.refKind,
      ...(cm.needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
      line: cm.line,
    })
  }
  if (data.fileIdx !== undefined) f.file = f.items[data.fileIdx]
  for (const msg of data.diagnostics) f.warn(msg)
  if (data.packageName) f.packageName = data.packageName
  return f
}
