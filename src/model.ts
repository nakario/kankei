import { createHash, randomUUID } from 'node:crypto'

export const VERSION = '0.3'
export const TOOL_VERSION = '0.6.0'
export type SupportedVersion = typeof VERSION
export type AnchorKind =
  | 'definition'
  | 'use'
  | 'heading'
  | 'paragraph'
  | 'mention'
  | 'url'
  | 'request'
  | 'selection'
  | 'file'
  | 'path'
  | 'directory'
  | 'region'
export type Range = { kind: 'text'; start: number; end: number }
export type Rect = { kind: 'rect'; x: number; y: number; width: number; height: number }
export type Selector = Range | Rect | { kind: 'file' } | { kind: 'path' } | { kind: 'directory'; entries?: boolean }
export type TextBinding = Range & { revision: string; exact: string; prefix: string; suffix: string }
export type FileBinding = { kind: 'file'; revision: string }
export type RectBinding = Rect & { revision: string }
export type PathBinding = { kind: 'path' }
export type DirectoryBinding = { kind: 'directory'; revision?: string }
export type CoreBinding = TextBinding | FileBinding | RectBinding | PathBinding | DirectoryBinding
// Unique-symbol brand keeps Binding a strict discriminated union for core kinds; at runtime kind is a validated string.
declare const extensionBindingKind: unique symbol
export type ExtensionBindingKind = typeof extensionBindingKind
export type ExtensionBinding = { kind: ExtensionBindingKind; revision: string; [key: string]: unknown }
export type Binding = CoreBinding | ExtensionBinding
export const isExistenceBinding = (b: { kind: string | symbol; revision?: unknown }): b is PathBinding | DirectoryBinding =>
  b.kind === 'path' || (b.kind === 'directory' && !b.revision)
export const isCoreBinding = (b: { kind: string | symbol }): b is CoreBinding =>
  b.kind === 'text' || b.kind === 'file' || b.kind === 'rect' || b.kind === 'path' || b.kind === 'directory'
export type Candidate = { path?: string; binding: Binding; reason: string }
export type Anchor = {
  id: string
  path: string
  kind: AnchorKind
  label: string
  status: 'resolved' | 'review' | 'unresolved'
  binding: Binding
  // A signature without the declared name. Never used as an ID.
  fingerprint?: string
  issue?: string
  candidates?: Candidate[]
}
export type DurableOwner = 'human' | 'agent' | 'capture'
export type LinkOwner = DurableOwner | 'syntax' | 'http' | 'markdown' | 'mentions'
export type Link = {
  id: string
  source: string
  target: string
  rel: string
  owner: LinkOwner
  status: 'active' | 'review' | 'retired'
  evidence?: string
  note?: string
  reviewedBy?: string
}
export type Resource = { path: string; revision: string; format: string; size: number }
export type Diagnostic = { path: string; message: string }
export type Graph = {
  kankei: SupportedVersion
  policy?: string
  resources: Resource[]
  anchors: Anchor[]
  links: Link[]
  diagnostics: Diagnostic[]
}
export type ConfigLimits = {
  maxFiles?: number
  maxTotalBytes?: number
  maxEntries?: number
  maxAnchors?: number
  maxAnchorsPerFile?: number
}
import type { CustomLanguageConfig } from './languages'

export type Config = {
  mentions?: boolean
  commentMentions?: boolean
  services?: { name: string; clients: string[]; servers: string[] }[]
  limits?: ConfigLimits
  languages?: CustomLanguageConfig[]
}
export type Endpoint = string | { path: string; revision?: string; selector: Selector }
export function empty(): Graph {
  return { kankei: VERSION, resources: [], anchors: [], links: [], diagnostics: [] }
}
export function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}
export function requireValue<T>(v: T | undefined | null, code: string, message: string): T {
  return v ?? fail(code, message)
}
export const hash = (bytes: Buffer | string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
export const DIRECTORY_REVISION = hash('directory')
export const fresh = (type: 'a' | 'l') => type + '_' + randomUUID()
export function shortLabel(text: string) {
  return Array.from(text.trim().replace(/\s+/gu, ' ')).slice(0, 120).join('') || '(selection)'
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableJson(v)).join(',') + '}'
}
export function shape(b: Selector | Binding): string {
  if (b.kind === 'text') return 't' + b.start + '-' + b.end
  if (b.kind === 'rect') return 'r' + [b.x, b.y, b.width, b.height].join(',')
  if (b.kind === 'file') return 'f'
  if (b.kind === 'path') return 'p'
  if (b.kind === 'directory') {
    const tracked = ('entries' in b && !!b.entries) || ('revision' in b && !!b.revision)
    return tracked ? 'de' : 'd'
  }
  const rest = Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'kind' && k !== 'revision'))
  return 'x:' + String(b.kind) + ':' + stableJson(rest)
}
export const pair = (l: Pick<Link, 'source' | 'target' | 'rel' | 'owner'>) =>
  JSON.stringify([l.source, l.target, l.rel, l.owner])
export const durable = (l: Link) => l.owner === 'human' || l.owner === 'agent' || l.owner === 'capture'
export const isCaptureOrSyntax = (l: Pick<Link, 'owner'>) => l.owner === 'syntax' || l.owner === 'capture'
export const findAnchor = (g: Graph, id: string) =>
  requireValue(
    g.anchors.find((a) => a.id === id),
    'notFound',
    'Unknown anchor ' + id,
  )
export const findLink = (g: Graph, id: string) =>
  requireValue(
    g.links.find((l) => l.id === id),
    'notFound',
    'Unknown link ' + id,
  )
export function anchorAt(g: Graph, path: string, byte: number) {
  return g.anchors
    .filter(
      (a) =>
        a.path === path &&
        a.status === 'resolved' &&
        a.binding.kind === 'text' &&
        byte >= a.binding.start &&
        byte < a.binding.end,
    )
    .sort((a, b) => {
      const width = (x: Binding) => (x.kind === 'text' ? x.end - x.start : 0)
      return width(a.binding) - width(b.binding)
    })
}
export function pendingAnchors(g: Graph) {
  const open = new Set(
    g.links.filter((l) => l.status === 'review' && durable(l)).flatMap((l) => [l.source, l.target]),
  )
  return g.anchors.filter((a) => a.status !== 'resolved' && open.has(a.id))
}
export function stats(g: Graph) {
  return {
    files: g.resources.length,
    anchors: g.anchors.length,
    links: g.links.filter((l) => l.status === 'active').length,
    pendingAnchors: pendingAnchors(g).length,
    pendingLinks: g.links.filter((l) => l.status === 'review' && durable(l)).length,
    diagnostics: g.diagnostics.length,
  }
}
