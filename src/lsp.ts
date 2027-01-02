import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { Workspace, assertPath } from './storage'
import { Document } from './document'
import { anchorAt, Endpoint, fail, Graph, shape, TOOL_VERSION } from './model'
import { verify, createLink } from './actions'
import { CustomLanguageConfig, resolveLspLanguageId } from './languages'

type Point = { line: number; character: number }
type Span = { start: Point; end: Point }
type Location = { uri: string; range: Span }
type LocationLink = { targetUri: string; targetRange: Span; targetSelectionRange?: Span }
type Request = { textDocument: { uri: string }; position: Point; context?: { includeDeclaration?: boolean } }
type Spec = Exclude<Endpoint, string>
type Source = { uri: string; text: string }

function relative(ws: Workspace, uri: string) {
  if (!uri?.startsWith('file:')) fail('unsafePath', 'Expected a file URI')
  const p = path.relative(ws.root, fileURLToPath(uri)).split(path.sep).join('/')
  assertPath(p)
  return p
}
function offset(doc: Document, p: Point) {
  if (!Number.isInteger(p.line) || !Number.isInteger(p.character) || p.line < 0 || p.character < 0)
    fail('badPosition', 'Invalid LSP position')
  const { start, end } = doc.lineRange(p.line)
  const index = start + p.character + (p.line === 0 && doc.text.startsWith('\ufeff') ? 1 : 0)
  if (index > end) fail('badPosition', 'LSP column outside line')
  return doc.byte(index)
}
function localText(doc: Document) {
  return doc.text.replace(/^\ufeff/, '')
}
function locations(ws: Workspace, g: Graph, params: Request, open: Map<string, string>, references: boolean) {
  const p = relative(ws, params.textDocument.uri)
  const doc = ws.read(p)
  if (open.has(p) && open.get(p) !== localText(doc)) return []
  const byte = offset(doc, params.position)
  const ids = new Set(
    anchorAt(g, p, byte)
      .filter((a) => a.binding.kind === 'text' && a.binding.revision === doc.info.revision)
      .map((a) => a.id),
  )
  const outgoing = new Set<string>(),
    results = new Set<string>()
  const links = g.links.filter((l) => l.status === 'active')
  for (const l of links) if (ids.has(l.source)) outgoing.add(l.target)
  if (references) {
    const targets = new Set(ids)
    // Do not use a stale intermediate definition to discover sibling uses.
    for (const a of g.anchors)
      if (outgoing.has(a.id)) {
        try {
          const dest = verify(ws, a)
          if (!dest || !open.has(a.path) || open.get(a.path) === localText(dest)) targets.add(a.id)
        } catch {
          /* ignore unconfirmed definitions */
        }
      }
    for (const l of links) if (targets.has(l.target)) results.add(l.source)
    if (params.context?.includeDeclaration) for (const id of targets) results.add(id)
  } else for (const id of outgoing) results.add(id)
  const rows: Location[] = []
  for (const a of g.anchors) {
    const b = a.binding
    if (!results.has(a.id) || b.kind !== 'text') continue
    try {
      const dest = verify(ws, a)
      if (!dest) continue
      if (open.has(a.path) && open.get(a.path) !== localText(dest)) continue
      const uri = pathToFileURL(ws.absolute(a.path)).href
      rows.push({ uri, range: { start: dest.position(b.start), end: dest.position(b.end) } })
    } catch {
      /* A stale target is not safe to jump to. */
    }
  }
  return rows
}

// Read-only bridge for editors which already speak LSP, including Neovim.
// Input is framed with Content-Length, independently from the Kankei NDJSON server.
export function serveLsp(ws: Workspace) {
  const rpc = createMessageConnection(
    new StreamMessageReader(process.stdin),
    new StreamMessageWriter(process.stdout),
  )
  const open = new Map<string, string>()
  let stopped = false,
    initialized = false
  rpc.onRequest('initialize', () => {
    initialized = true
    return {
      capabilities: {
        positionEncoding: 'utf-16',
        definitionProvider: true,
        referencesProvider: true,
        textDocumentSync: { openClose: true, change: 1 },
      },
      serverInfo: { name: 'kankei', version: TOOL_VERSION },
    }
  })
  function remember(uri: string, text?: string) {
    try {
      const rel = relative(ws, uri)
      if (typeof text === 'string') open.set(rel, text.replace(/^\ufeff/, ''))
      else open.delete(rel)
    } catch {
      /* outside this workspace */
    }
  }
  rpc.onNotification('textDocument/didOpen', (p: { textDocument: Source }) =>
    remember(p.textDocument.uri, p.textDocument.text),
  )
  rpc.onNotification(
    'textDocument/didChange',
    (p: { textDocument: { uri: string }; contentChanges: { text: string }[] }) =>
      remember(p.textDocument.uri, p.contentChanges.at(-1)?.text),
  )
  rpc.onNotification('textDocument/didClose', (p: { textDocument: { uri: string } }) =>
    remember(p.textDocument.uri),
  )
  for (const name of ['definition', 'references']) {
    rpc.onRequest('textDocument/' + name, (p: Request) => {
      if (stopped || !initialized) return []
      try {
        return locations(ws, ws.load(), p, open, name === 'references')
      } catch {
        return []
      }
    })
  }
  rpc.onRequest('shutdown', () => {
    stopped = true
    return null
  })
  rpc.onNotification('exit', () => {
    rpc.dispose()
    process.exit(stopped ? 0 : 1)
  })
  rpc.onClose(() => rpc.dispose())
  rpc.listen()
}

function asSpec(
  ws: Workspace,
  g: Graph,
  l: Location | LocationLink,
  customLanguages?: CustomLanguageConfig[],
  trackedFiles?: Set<string>,
): Spec | undefined {
  const uri = 'targetUri' in l ? l.targetUri : l.uri
  const r = 'targetUri' in l ? (l.targetSelectionRange ?? l.targetRange) : l.range
  let p: string
  try {
    p = relative(ws, uri)
  } catch {
    return
  }
  const indexed = g.resources.find((res) => res.path === p)
  let doc: Document
  let revision: string
  if (indexed) {
    doc = ws.current(p, indexed.revision)
    revision = indexed.revision
  } else if (trackedFiles?.has(p)) {
    try {
      doc = ws.read(p, customLanguages)
    } catch {
      return
    }
    if (!doc.text) return
    revision = doc.info.revision
  } else {
    return
  }
  const start = offset(doc, r.start),
    end = offset(doc, r.end)
  if (end <= start) return
  return { path: p, revision, selector: { kind: 'text', start, end } }
}
const key = (s: Spec) => JSON.stringify([s.path, shape(s.selector)])

export type CaptureLspOptions = {
  languageId?: string
}

// An executable is accepted solely from the user-supplied CLI after "--".
// No commands are inferred from workspace files or from RPC messages.
export async function capture(
  ws: Workspace,
  file: string,
  at: string,
  argv: string[],
  options?: CaptureLspOptions,
) {
  if (!argv.length || !/^[1-9]\d*:[1-9]\d*$/.test(at))
    fail('usage', 'capture FILE LINE:COLUMN -- SERVER [ARGS...]')
  const before = ws.load()
  const cfg = ws.config()
  const trackedFiles = new Set(ws.listFiles())
  const resource = before.resources.find((r) => r.path === file)
  let source: Document
  if (resource) {
    source = ws.current(file, resource.revision)
  } else if (trackedFiles.has(file)) {
    source = ws.read(file, cfg.languages)
    if (!source.text) fail('unsupportedFile', 'Expected UTF-8 text file for LSP capture: ' + file)
  } else {
    fail('notIndexed', 'Index the source file first')
  }
  const [line, character] = at.split(':').map((n) => Number(n) - 1)
  const position = { line, character }
  offset(source, position)
  const rootUri = pathToFileURL(ws.root).href,
    uri = pathToFileURL(ws.absolute(file)).href
  const languageId =
    options?.languageId?.trim() || resolveLspLanguageId(file, source.info.format, cfg.languages)
  const child = spawn(argv[0], argv.slice(1), {
    cwd: ws.root,
    shell: false,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const rpc = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  )
  let timer: NodeJS.Timeout
  const abort = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Language server timed out after 30 seconds')), 30000)
    child.once('error', reject)
    rpc.onClose(() => reject(new Error('Language server closed the connection')))
  })
  const request = <T>(method: string, p?: unknown) =>
    Promise.race([p === undefined ? rpc.sendRequest<T>(method) : rpc.sendRequest<T>(method, p), abort])
  try {
    rpc.onRequest('workspace/configuration', (p: { items: unknown[] }) => p.items.map(() => null))
    rpc.onRequest('window/workDoneProgress/create', () => null)
    rpc.listen()
    const init = await request<{ capabilities: { positionEncoding?: string } }>('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(ws.root) }],
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        textDocument: { definition: { linkSupport: true } },
      },
    })
    if ((init.capabilities.positionEncoding ?? 'utf-16') !== 'utf-16')
      fail('encoding', 'Server did not negotiate UTF-16')
    await rpc.sendNotification('initialized', {})
    await rpc.sendNotification('textDocument/didOpen', {
      textDocument: { uri, text: localText(source), version: 1, languageId },
    })
    const params = { textDocument: { uri }, position }
    const definitions = await request<Location | Location[] | LocationLink[] | null>(
      'textDocument/definition',
      params,
    )
    const candidates = new Map<string, Spec>()
    for (const r of Array.isArray(definitions) ? definitions : definitions ? [definitions] : []) {
      const s = asSpec(ws, before, r, cfg.languages, trackedFiles)
      if (s) candidates.set(key(s), s)
    }
    if (candidates.size !== 1)
      fail('ambiguous', 'Expected one indexed local definition; found ' + candidates.size)
    const target = [...candidates.values()][0]
    const refs = await request<Location[] | null>('textDocument/references', {
      ...params,
      context: { includeDeclaration: false },
    })
    if (!Array.isArray(refs) || !refs.length) fail('notFound', 'The language server returned no references')
    if (refs.length > 500) fail('tooLarge', 'At most 500 locations per capture')
    const specs = new Map<string, Spec>()
    for (const r of refs) {
      const s = asSpec(ws, before, r, cfg.languages, trackedFiles)
      if (s && key(s) !== key(target)) specs.set(key(s), s)
    }
    if (!specs.size) fail('notFound', 'No indexed local references')
    await request('shutdown')
    await rpc.sendNotification('exit')
    return await ws.update((g) => {
      ws.current(file, source.info.revision)
      const links = [...specs.values()].map((s) =>
        createLink(ws, g, s, target, 'references', 'capture', { evidence: 'lsp' }),
      )
      return { captured: links.length, links }
    })
  } finally {
    clearTimeout(timer!)
    rpc.dispose()
    child.stdin.end()
    if (child.exitCode === null) {
      const stop = setTimeout(() => child.kill(), 500)
      stop.unref()
      child.once('exit', () => clearTimeout(stop))
    }
  }
}
