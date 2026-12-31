import readline from 'node:readline'
import { Workspace } from './storage'
import { DurableOwner, VERSION, fail, stats, anchorAt, findAnchor } from './model'
import { accept, createLink, decide, related, remove, review, validateWorkspace, verify } from './actions'
import { indexWorkspace } from './relocate'
import { listLinkbaseFiles, writeLinkbase } from './linkbase'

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
] as const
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
      return { kankei: VERSION, methods, positionEncoding: 'utf-8', framing: 'ndjson' }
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
