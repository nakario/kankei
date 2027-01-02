import readline from 'node:readline'
import { Workspace, assertPath } from './storage'
import { Document } from './document'
import { Facts } from './facts'
import { DurableOwner, VERSION, fail, stats, anchorAt, findAnchor } from './model'
import { accept, createLink, decide, related, remove, review, validateWorkspace, verify } from './actions'
import { indexWorkspace } from './relocate'
import { listLinkbaseFiles, writeLinkbase } from './linkbase'
import { RESERVED_NON_CODE_FORMATS } from './languages'
import {
  ADAPTER_PROTOCOL_VERSION,
  AdapterExtractResult,
  MAX_ADAPTER_FACTS_BATCH,
  applyAdapterFacts,
  loadPushedAdapterFacts,
  savePushedAdapterFacts,
} from './external-adapter'

export const methods = [
  'initialize',
  'workspace/index',
  'workspace/check',
  'anchor/list',
  'anchor/resolve',
  'link/list',
  'link/create',
  'link/remove',
  'review/list',
  'review/accept',
  'review/decide',
  'adapter/references',
  'adapter/facts',
] as const
const LANG_ID_RE = /^[a-z][a-z0-9._-]{0,31}$/
function string(x: unknown) {
  if (typeof x !== 'string' || !x) fail('badParams', 'Expected a non-empty string')
  return x
}
function syncIfLinkbase(ws: Workspace) {
  if (listLinkbaseFiles(ws).length) writeLinkbase(ws, ws.load())
}
export async function dispatch(ws: Workspace, method: string, p: Record<string, any>) {
  switch (method) {
    case 'initialize':
      return {
        kankei: VERSION,
        adapterProtocol: ADAPTER_PROTOCOL_VERSION,
        methods,
        positionEncoding: 'utf-8',
        framing: 'ndjson',
      }
    case 'workspace/index':
      return stats(await indexWorkspace(ws))
    case 'workspace/check': {
      const g = ws.load()
      validateWorkspace(ws, g)
      return { ...stats(g), diagnostics: g.diagnostics }
    }
    case 'anchor/list': {
      const g = ws.load()
      if (p.byte !== undefined) {
        if (!Number.isSafeInteger(p.byte) || p.byte < 0) fail('badParams', 'Invalid byte')
        const path = string(p.path),
          r = g.resources.find((r) => r.path === path)
        if (!r) fail('notFound', 'Unknown path')
        ws.current(path, r.revision)
        return anchorAt(g, path, p.byte)
      }
      return g.anchors.filter(
        (a) =>
          (!p.path || p.path === a.path) &&
          (!p.kind || a.kind === p.kind) &&
          (!p.query || a.label.includes(string(p.query))),
      )
    }
    case 'anchor/resolve': {
      const a = findAnchor(ws.load(), string(p.id))
      verify(ws, a)
      return a
    }
    case 'link/list':
      return related(ws, ws.load(), string(p.id), p.direction, p.rel)
    case 'link/create': {
      const owner: DurableOwner = p.owner === 'agent' ? 'agent' : 'human'
      const res = await ws.update((g) =>
        createLink(ws, g, p.source, p.target, string(p.rel), owner, {
          note: p.note,
          evidence: p.evidence,
          reviewedBy: p.reviewedBy,
        }),
      )
      syncIfLinkbase(ws)
      return res
    }
    case 'link/remove': {
      const res = await ws.update((g) => remove(g, string(p.id)))
      syncIfLinkbase(ws)
      return res
    }
    case 'adapter/references': {
      if (!Array.isArray(p.references) || p.references.length > 500)
        fail('badParams', 'Expected up to 500 references')
      const res = await ws.update((g) =>
        p.references.map((r: any) => {
          if (!r) fail('badParams', 'Expected source and target')
          return createLink(ws, g, r.source, r.target, 'references', 'capture')
        }),
      )
      syncIfLinkbase(ws)
      return res
    }
    case 'adapter/facts': {
      const entries: any[] = Array.isArray(p.files)
        ? p.files
        : p.path && p.facts
          ? [{ path: p.path, revision: p.revision, format: p.format, facts: p.facts }]
          : fail('badParams', 'Expected files array or { path, revision, format, facts }')
      if (!entries.length || entries.length > MAX_ADAPTER_FACTS_BATCH)
        fail('badParams', `Expected 1..${MAX_ADAPTER_FACTS_BATCH} file fact entries`)
      const adapterName = typeof p.adapter?.name === 'string' && p.adapter.name.trim() ? p.adapter.name.trim() : undefined
      const adapterVersion =
        typeof p.adapter?.version === 'string' && p.adapter.version.trim() ? p.adapter.version.trim() : undefined
      const cfg = ws.config()
      const maxAnchorsPerFile = cfg.limits?.maxAnchorsPerFile ?? 10000
      const validated: {
        path: string
        revision: string
        format: string
        payload: AdapterExtractResult
        definitions: number
        uses: number
        comments: number
        commentMentions: number
      }[] = []
      // All-or-nothing validation before persisting pushed adapter facts.
      for (const item of entries) {
        if (!item || typeof item !== 'object') fail('badParams', 'Expected file fact object')
        const rel = string(item.path)
        assertPath(rel)
        const rev = string(item.revision)
        const docOnDisk = ws.current(rel, rev)
        if (!docOnDisk.text) fail('unsupportedFile', 'Adapter facts require a UTF-8 text file: ' + rel)
        const fmt =
          typeof item.format === 'string' && item.format.trim()
            ? item.format.trim()
            : docOnDisk.info.format
        if (!LANG_ID_RE.test(fmt) || RESERVED_NON_CODE_FORMATS.has(fmt)) {
          fail('badParams', `Invalid language format "${fmt}" for ${rel}`)
        }
        const doc = new Document(rel, docOnDisk.data, fmt)
        const f = new Facts(doc, maxAnchorsPerFile)
        applyAdapterFacts(f, item.facts as AdapterExtractResult, {
          commentMentions: !!cfg.commentMentions,
          customLanguages: cfg.languages,
          strict: true,
        })
        validated.push({
          path: rel,
          revision: rev,
          format: fmt,
          payload: item.facts as AdapterExtractResult,
          definitions: f.definitions.length,
          uses: f.uses.length,
          comments: f.comments.length,
          commentMentions: f.commentMentions.length,
        })
      }
      const cacheDir = ws.ensureCacheDir()
      const store = loadPushedAdapterFacts(cacheDir)
      for (const v of validated) {
        store.set(v.path, {
          revision: v.revision,
          format: v.format,
          ...(adapterName ? { adapterName } : {}),
          ...(adapterVersion ? { adapterVersion } : {}),
          payload: v.payload,
        })
      }
      savePushedAdapterFacts(cacheDir, store)
      const indexed = p.reindex ? stats(await indexWorkspace(ws)) : undefined
      return {
        stored: validated.length,
        files: validated.map(({ path: fp, format, revision, definitions, uses, comments, commentMentions }) => ({
          path: fp,
          format,
          revision,
          definitions,
          uses,
          comments,
          commentMentions,
        })),
        ...(indexed ? { indexed } : {}),
      }
    }
    case 'review/list':
      return review(ws.load())
    case 'review/accept': {
      const res = await ws.update((g) => accept(ws, g, string(p.id), string(p.token), p.choice))
      syncIfLinkbase(ws)
      return res
    }
    case 'review/decide': {
      const res = await ws.update((g) =>
        decide(ws, g, string(p.id), string(p.token), p.decision, {
          note: p.note,
          reviewedBy: p.reviewedBy,
        }),
      )
      syncIfLinkbase(ws)
      return res
    }
    default:
      fail('methodNotFound', 'Unknown Kankei method')
  }
}
export async function rpc(ws: Workspace, line: string) {
  let msg: any
  try {
    msg = JSON.parse(line)
  } catch {
    return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
  }
  if (
    !msg ||
    msg.jsonrpc !== '2.0' ||
    typeof msg.method !== 'string' ||
    (msg.id !== undefined && msg.id !== null && typeof msg.id !== 'string' && !Number.isInteger(msg.id))
  )
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }
  const base = { jsonrpc: '2.0', id: msg.id }
  try {
    if (
      msg.params !== undefined &&
      (!msg.params || Array.isArray(msg.params) || typeof msg.params !== 'object')
    )
      fail('badParams', 'Expected named parameters')
    const result = await dispatch(ws, msg.method, msg.params ?? {})
    if (msg.id !== undefined) return { ...base, result }
  } catch (e: any) {
    if (msg.id !== undefined)
      return {
        ...base,
        error: {
          code: e.code === 'methodNotFound' ? -32601 : e.code === 'badParams' ? -32602 : -32000,
          message: e.message,
          data: { reason: e.code ?? 'internal' },
        },
      }
  }
}
export async function serve(ws: Workspace) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of rl) {
    const result = await rpc(ws, line)
    if (result) process.stdout.write(JSON.stringify(result) + '\n')
  }
}
