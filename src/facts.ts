import { Anchor, AnchorKind, Binding, Diagnostic, Link, fresh, shortLabel, fail } from './model'
import { Document } from './document'
export type Edge = { source: Anchor; target: Anchor; rel: string; owner: Link['owner']; evidence: string }
export type SymbolFact = { a: Anchor; scope: string; exported?: boolean }
export type HttpFact = { a: Anchor; method: string; route: string }
export type Imported = { name: string; local: string; module: string }
export class Facts {
  items: Anchor[] = []
  definitions: SymbolFact[] = []
  uses: SymbolFact[] = []
  imports: Imported[] = []
  requests: HttpFact[] = []
  handlers: HttpFact[] = []
  headings = new Map<string, Anchor>()
  urls: { a: Anchor; url: string }[] = []
  mentions: Anchor[] = []
  file?: Anchor
  diagnostics: Diagnostic[] = []
  packageName?: string
  constructor(readonly doc: Document) {}
  get path() {
    return this.doc.path
  }
  warn(message: string) {
    if (this.diagnostics.length < 50) this.diagnostics.push({ path: this.path, message })
  }
  add(kind: AnchorKind, binding: Binding, label?: string, fingerprint?: string): Anchor {
    if (this.items.length >= 10000) fail('tooLarge', 'Too many anchors in ' + this.path)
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
