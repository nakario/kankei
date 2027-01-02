import { spawn, ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'
import { Document } from './document'
import { Facts } from './facts'
import { fail, hash, TextBinding } from './model'
import {
  CustomLanguageConfig,
  isBuiltinCodeFormat,
  normalizeExtension,
  RESERVED_NON_CODE_FORMATS,
} from './languages'
import {
  CommentRefKind,
  SerializedCommentBlock,
  commentBlocksFromSerialized,
  commentProfileFor,
  extractCommentRefs,
  extractGenericCodeComments,
} from './comments'
import { assertPath } from './storage'

export const ADAPTER_PROTOCOL_VERSION = '0.1'
export const ADAPTERS_CONFIG_VERSION = '0.1'
export const ADAPTER_FACTS_STORE_VERSION = '0.1'
export const ADAPTER_FACTS_FILE = 'adapter-facts.json'
export const DEFAULT_ADAPTER_TIMEOUT_MS = 15000
export const MAX_ADAPTER_FACTS_BYTES = 32 * 1024 * 1024
export const MAX_ADAPTER_FACTS_BATCH = 200

const SHA256_RE = /^sha256:[a-f0-9]{64}$/
const LANG_ID_RE = /^[a-z][a-z0-9._-]{0,31}$/
const EXT_RE = /^[a-z0-9][a-z0-9._-]{0,15}$/
const COMMENT_REF_KINDS = new Set<CommentRefKind>([
  'backtick',
  'qualified',
  'sphinx-role',
  'jsdoc-link',
  'file-path',
])

export type ExternalAdapterEntry = {
  name: string
  command: string[]
  formats?: string[]
  extensions?: string[]
  timeoutMs?: number
  enabled?: boolean
}

export type ExternalAdaptersConfig = {
  kankeiAdapters: typeof ADAPTERS_CONFIG_VERSION
  adapters: ExternalAdapterEntry[]
}

export type AdapterInitializeResult = {
  name: string
  version?: string
  adapterProtocol: string
  formats?: string[]
  extensions?: string[]
  positionEncoding?: string
  capabilities?: {
    definitions?: boolean
    uses?: boolean
    imports?: boolean
    comments?: boolean
    commentMentions?: boolean
  }
}

export type AdapterDefinitionFact = {
  start: number
  end: number
  label?: string
  scope?: string
  exported?: boolean
  defaultExport?: boolean
  fingerprint?: string
  signature?: string
}

export type AdapterUseFact = {
  start: number
  end: number
  label?: string
  scope?: string
  fingerprint?: string
  signature?: string
}

export type AdapterImportFact = {
  name: string
  local?: string
  module?: string
  paths?: string[]
  isDefault?: boolean
}

export type AdapterReexportFact = {
  name: string
  exportedAs?: string
  module?: string
  paths?: string[]
  star?: boolean
}

export type AdapterHttpFact = {
  start: number
  end: number
  method: string
  route: string
}

export type AdapterCommentBlockFact = {
  kind: 'doc' | 'normal'
  start: number
  end: number
  enclosingName?: string
  localExcluded?: string[]
  calledInScope?: string[]
}

export type AdapterCommentMentionFact = {
  start: number
  end: number
  symbol: string
  qualifier?: string
  filePath?: string
  refKind?: CommentRefKind
  needsUnimportedCheck?: boolean
  line?: number
}

export type AdapterExtractResult = {
  packageName?: string
  definitions?: AdapterDefinitionFact[]
  uses?: AdapterUseFact[]
  imports?: AdapterImportFact[]
  reexports?: AdapterReexportFact[]
  requests?: AdapterHttpFact[]
  handlers?: AdapterHttpFact[]
  comments?: AdapterCommentBlockFact[]
  commentMentions?: AdapterCommentMentionFact[]
  diagnostics?: string[]
}

export type PushedAdapterFileRecord = {
  revision: string
  format: string
  adapterName?: string
  adapterVersion?: string
  payload: AdapterExtractResult
}

export type PushedAdapterFactsMap = Map<string, PushedAdapterFileRecord>

export type ExternalAdapterOptions = {
  adapters?: ExternalAdapterEntry[]
  adaptersFile?: string
  noAdapters?: boolean
  homeDir?: string
}

export function resolveAdaptersConfigPath(options?: {
  adaptersFile?: string
  homeDir?: string
}): { filePath?: string; explicit: boolean } {
  if (options?.adaptersFile) {
    return { filePath: path.resolve(options.adaptersFile), explicit: true }
  }
  const envPath = process.env.KANKEI_ADAPTERS_FILE?.trim()
  if (envPath) {
    return { filePath: path.resolve(envPath), explicit: true }
  }
  const home = options?.homeDir ?? process.env.KANKEI_HOME ?? os.homedir()
  if (!home) return { explicit: false }
  return { filePath: path.join(home, '.kankei', 'adapters.json'), explicit: false }
}

export function validateExternalAdaptersConfig(raw: unknown): ExternalAdapterEntry[] {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') {
    fail('badConfig', 'External adapters config must be a JSON object')
  }
  const obj = raw as Record<string, unknown>
  if (obj.kankeiAdapters !== ADAPTERS_CONFIG_VERSION) {
    fail('badConfig', `Unsupported kankeiAdapters version (expected "${ADAPTERS_CONFIG_VERSION}")`)
  }
  if (!Array.isArray(obj.adapters) || obj.adapters.length > 32) {
    fail('badConfig', 'adapters must be an array (up to 32 entries)')
  }
  const seenNames = new Set<string>()
  const out: ExternalAdapterEntry[] = []
  const allowedKeys = ['name', 'command', 'formats', 'extensions', 'timeoutMs', 'enabled']

  for (const item of obj.adapters) {
    if (!item || Array.isArray(item) || typeof item !== 'object') {
      fail('badConfig', 'Each external adapter entry must be an object')
    }
    const e = item as Record<string, unknown>
    if (Object.keys(e).some((k) => !allowedKeys.includes(k))) {
      fail('badConfig', 'Unknown key in external adapter entry')
    }
    if (typeof e.name !== 'string' || !e.name.trim() || e.name.length > 64) {
      fail('badConfig', 'Each external adapter requires a non-empty name')
    }
    const name = e.name.trim()
    if (seenNames.has(name)) fail('badConfig', `Duplicate external adapter name "${name}"`)
    seenNames.add(name)

    if (
      !Array.isArray(e.command) ||
      e.command.length === 0 ||
      e.command.length > 64 ||
      e.command.some((arg) => typeof arg !== 'string' || !arg)
    ) {
      fail('badConfig', `External adapter "${name}" requires a non-empty command argv array`)
    }

    let formats: string[] | undefined
    if (e.formats !== undefined) {
      if (!Array.isArray(e.formats) || e.formats.length > 32) {
        fail('badConfig', `Invalid formats for external adapter "${name}"`)
      }
      formats = []
      for (const fmt of e.formats) {
        if (typeof fmt !== 'string' || !LANG_ID_RE.test(fmt) || RESERVED_NON_CODE_FORMATS.has(fmt)) {
          fail('badConfig', `Invalid format "${String(fmt)}" for external adapter "${name}"`)
        }
        if (!formats.includes(fmt)) formats.push(fmt)
      }
    }

    let extensions: string[] | undefined
    if (e.extensions !== undefined) {
      if (!Array.isArray(e.extensions) || e.extensions.length > 32) {
        fail('badConfig', `Invalid extensions for external adapter "${name}"`)
      }
      extensions = []
      for (const rawExt of e.extensions) {
        if (typeof rawExt !== 'string') {
          fail('badConfig', `Invalid extension for external adapter "${name}"`)
        }
        const ext = normalizeExtension(rawExt)
        if (!EXT_RE.test(ext)) {
          fail('badConfig', `Invalid extension "${rawExt}" for external adapter "${name}"`)
        }
        if (!extensions.includes(ext)) extensions.push(ext)
      }
    }

    let timeoutMs: number | undefined
    if (e.timeoutMs !== undefined) {
      if (
        typeof e.timeoutMs !== 'number' ||
        !Number.isInteger(e.timeoutMs) ||
        e.timeoutMs < 1000 ||
        e.timeoutMs > 120000
      ) {
        fail('badConfig', `Invalid timeoutMs for external adapter "${name}" (expected 1000..120000)`)
      }
      timeoutMs = e.timeoutMs
    }

    let enabled = true
    if (e.enabled !== undefined) {
      if (typeof e.enabled !== 'boolean') {
        fail('badConfig', `Invalid enabled flag for external adapter "${name}"`)
      }
      enabled = e.enabled
    }

    if (enabled) {
      out.push({
        name,
        command: e.command as string[],
        ...(formats ? { formats } : {}),
        ...(extensions ? { extensions } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        enabled,
      })
    }
  }
  return out
}

export function loadExternalAdaptersConfig(options?: ExternalAdapterOptions): ExternalAdapterEntry[] {
  if (options?.noAdapters) return []
  const result: ExternalAdapterEntry[] = []

  const { filePath, explicit } = resolveAdaptersConfigPath({
    adaptersFile: options?.adaptersFile,
    homeDir: options?.homeDir,
  })
  if (filePath) {
    if (fs.existsSync(filePath)) {
      const st = fs.lstatSync(filePath)
      if (!st.isFile() || (!explicit && st.isSymbolicLink()) || st.size > 256 * 1024) {
        fail('badConfig', 'External adapters config must be a regular file up to 256 KiB: ' + filePath)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      } catch (e: any) {
        fail('badConfig', 'Invalid external adapters JSON: ' + (e?.message ?? 'parse error'))
      }
      result.push(...validateExternalAdaptersConfig(parsed))
    } else if (explicit) {
      fail('notFound', 'External adapters config not found: ' + filePath)
    }
  }

  if (options?.adapters?.length) {
    for (const entry of options.adapters) {
      if (entry.enabled === false) continue
      result.push(entry)
    }
  }
  return result
}

export function loadPushedAdapterFacts(cacheDir: string): PushedAdapterFactsMap {
  const file = path.join(cacheDir, ADAPTER_FACTS_FILE)
  const map: PushedAdapterFactsMap = new Map()
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ADAPTER_FACTS_BYTES) return map
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
      !parsed ||
      parsed.kankeiAdapterFacts !== ADAPTER_FACTS_STORE_VERSION ||
      typeof parsed.files !== 'object' ||
      !parsed.files
    ) {
      return map
    }
    for (const [rel, rec] of Object.entries(parsed.files)) {
      if (!rec || typeof rec !== 'object') continue
      const r = rec as Record<string, unknown>
      if (typeof r.revision !== 'string' || typeof r.format !== 'string' || !r.payload || typeof r.payload !== 'object')
        continue
      map.set(rel, {
        revision: r.revision,
        format: r.format,
        ...(typeof r.adapterName === 'string' ? { adapterName: r.adapterName } : {}),
        ...(typeof r.adapterVersion === 'string' ? { adapterVersion: r.adapterVersion } : {}),
        payload: r.payload as AdapterExtractResult,
      })
    }
  } catch {
    // Ignore corrupt or missing pushed adapter facts cache.
  }
  return map
}

export function savePushedAdapterFacts(cacheDir: string, store: PushedAdapterFactsMap): void {
  fs.mkdirSync(cacheDir, { recursive: true })
  const payload = JSON.stringify({
    kankeiAdapterFacts: ADAPTER_FACTS_STORE_VERSION,
    files: Object.fromEntries(store),
  })
  if (Buffer.byteLength(payload) > MAX_ADAPTER_FACTS_BYTES) {
    fail('tooLarge', 'Pushed adapter facts cache exceeds 32 MiB limit')
  }
  const tmp = path.join(cacheDir, '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, payload, { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, path.join(cacheDir, ADAPTER_FACTS_FILE))
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

function resolveFingerprint(fp?: string, signature?: string): string | undefined {
  if (typeof fp === 'string' && SHA256_RE.test(fp)) return fp
  if (typeof signature === 'string' && signature.length > 0) return hash(signature)
  return undefined
}

function normalizeStringArray(raw: unknown, maxLen = 256): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item && item.length <= 200) {
      out.push(item)
      if (out.length >= maxLen) break
    }
  }
  return out.length ? out : undefined
}

function bindSpan(f: Facts, start: unknown, end: unknown, strict: boolean, context: string): TextBinding | undefined {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    if (strict) fail('badParams', `Invalid byte span in ${context}`)
    f.warn(`External adapter returned invalid byte span in ${context}`)
    return undefined
  }
  try {
    return f.doc.bind({ kind: 'text', start: start as number, end: end as number }) as TextBinding
  } catch (e: any) {
    if (strict) throw e
    f.warn(`External adapter returned out-of-range span in ${context}: ${e?.message ?? 'invalid range'}`)
    return undefined
  }
}

export function applyAdapterFacts(
  f: Facts,
  payload: AdapterExtractResult,
  options: {
    commentMentions?: boolean
    customLang?: CustomLanguageConfig
    customLanguages?: CustomLanguageConfig[]
    strict?: boolean
  } = {},
): void {
  const strict = !!options.strict
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    if (strict) fail('badParams', 'Adapter facts payload must be an object')
    f.warn('External adapter returned non-object facts payload')
    return
  }

  if (typeof payload.packageName === 'string' && payload.packageName.trim()) {
    f.packageName = payload.packageName.trim()
  }

  if (Array.isArray(payload.diagnostics)) {
    for (const msg of payload.diagnostics) {
      if (typeof msg === 'string' && msg.trim()) f.warn(msg.trim())
    }
  }

  const defaultExported = !isBuiltinCodeFormat(f.doc.info.format)

  if (Array.isArray(payload.definitions)) {
    for (const d of payload.definitions) {
      if (!d || typeof d !== 'object') {
        if (strict) fail('badParams', 'Invalid definition entry in adapter facts')
        continue
      }
      if (!strict && f.atLimit()) break
      const binding = bindSpan(f, d.start, d.end, strict, 'definition')
      if (!binding) continue
      const label = typeof d.label === 'string' && d.label.trim() ? d.label.trim() : binding.exact
      const scope = typeof d.scope === 'string' ? d.scope : ''
      const fp = resolveFingerprint(d.fingerprint, d.signature)
      const a = f.add('definition', binding, label, fp)
      const exported = typeof d.exported === 'boolean' ? d.exported : defaultExported
      f.definitions.push({
        a,
        scope,
        ...(exported ? { exported: true } : {}),
        ...(d.defaultExport ? { defaultExport: true } : {}),
      })
    }
  }

  if (Array.isArray(payload.uses)) {
    for (const u of payload.uses) {
      if (!u || typeof u !== 'object') {
        if (strict) fail('badParams', 'Invalid use entry in adapter facts')
        continue
      }
      if (!strict && f.atLimit()) break
      const binding = bindSpan(f, u.start, u.end, strict, 'use')
      if (!binding) continue
      const label = typeof u.label === 'string' && u.label.trim() ? u.label.trim() : binding.exact
      const scope = typeof u.scope === 'string' ? u.scope : ''
      const fp = resolveFingerprint(u.fingerprint, u.signature)
      const a = f.add('use', binding, label, fp)
      f.uses.push({ a, scope })
    }
  }

  if (Array.isArray(payload.imports)) {
    for (const imp of payload.imports) {
      if (!imp || typeof imp !== 'object' || typeof imp.name !== 'string' || !imp.name) {
        if (strict) fail('badParams', 'Invalid import entry in adapter facts')
        continue
      }
      let paths: string[] | undefined
      if (Array.isArray(imp.paths)) {
        paths = []
        for (const rel of imp.paths) {
          if (typeof rel !== 'string') {
            if (strict) fail('badParams', 'Invalid import path in adapter facts')
            continue
          }
          try {
            assertPath(rel)
            paths.push(rel)
          } catch (e) {
            if (strict) throw e
            f.warn(`External adapter returned unsafe import path: ${rel}`)
          }
        }
      }
      const mod = typeof imp.module === 'string' ? imp.module : ''
      if (!mod && (!paths || !paths.length)) {
        if (strict) fail('badParams', 'Import entry requires module or paths')
        continue
      }
      f.imports.push({
        name: imp.name,
        local: typeof imp.local === 'string' && imp.local ? imp.local : imp.name,
        module: mod,
        ...(paths?.length ? { paths } : {}),
        ...(imp.isDefault ? { isDefault: true } : {}),
      })
    }
  }

  if (Array.isArray(payload.reexports)) {
    for (const re of payload.reexports) {
      if (!re || typeof re !== 'object' || typeof re.name !== 'string' || !re.name) {
        if (strict) fail('badParams', 'Invalid reexport entry in adapter facts')
        continue
      }
      let paths: string[] | undefined
      if (Array.isArray(re.paths)) {
        paths = []
        for (const rel of re.paths) {
          if (typeof rel !== 'string') {
            if (strict) fail('badParams', 'Invalid reexport path in adapter facts')
            continue
          }
          try {
            assertPath(rel)
            paths.push(rel)
          } catch (e) {
            if (strict) throw e
          }
        }
      }
      const mod = typeof re.module === 'string' ? re.module : ''
      if (!mod && (!paths || !paths.length)) {
        if (strict) fail('badParams', 'Reexport entry requires module or paths')
        continue
      }
      f.reexports.push({
        name: re.name,
        exportedAs: typeof re.exportedAs === 'string' && re.exportedAs ? re.exportedAs : re.name,
        module: mod,
        ...(paths?.length ? { paths } : {}),
        ...(re.star ? { star: true } : {}),
      })
    }
  }

  if (Array.isArray(payload.requests)) {
    for (const req of payload.requests) {
      if (!req || typeof req !== 'object' || typeof req.method !== 'string' || typeof req.route !== 'string') {
        if (strict) fail('badParams', 'Invalid request entry in adapter facts')
        continue
      }
      if (!strict && f.atLimit()) break
      const binding = bindSpan(f, req.start, req.end, strict, 'request')
      if (!binding) continue
      const method = req.method.toUpperCase()
      const a = f.add('request', binding, method + ' ' + req.route)
      f.requests.push({ a, method, route: req.route })
    }
  }

  if (Array.isArray(payload.handlers)) {
    for (const h of payload.handlers) {
      if (!h || typeof h !== 'object' || typeof h.method !== 'string' || typeof h.route !== 'string') {
        if (strict) fail('badParams', 'Invalid handler entry in adapter facts')
        continue
      }
      if (!strict && f.atLimit()) break
      const binding = bindSpan(f, h.start, h.end, strict, 'handler')
      if (!binding) continue
      const method = h.method.toUpperCase()
      const existing = f.definitions.find(
        (d) =>
          d.a.binding.kind === 'text' &&
          d.a.binding.start === binding.start &&
          d.a.binding.end === binding.end,
      )
      const a = existing ? existing.a : f.add('definition', binding)
      f.handlers.push({ a, method, route: h.route })
    }
  }

  if (Array.isArray(payload.comments)) {
    for (const c of payload.comments) {
      if (!c || typeof c !== 'object' || (c.kind !== 'doc' && c.kind !== 'normal')) {
        if (strict) fail('badParams', 'Invalid comment entry in adapter facts')
        continue
      }
      if (!Number.isSafeInteger(c.start) || !Number.isSafeInteger(c.end) || c.end <= c.start) {
        if (strict) fail('badParams', 'Invalid comment byte range in adapter facts')
        continue
      }
      try {
        // Verify UTF-8 boundaries cleanly
        f.doc.utf16(c.start)
        f.doc.utf16(c.end)
      } catch (e) {
        if (strict) throw e
        f.warn('External adapter returned invalid comment byte range')
        continue
      }
      const localExcluded = normalizeStringArray(c.localExcluded)
      const calledInScope = normalizeStringArray(c.calledInScope)
      const block: SerializedCommentBlock = {
        kind: c.kind,
        start: c.start,
        end: c.end,
        ...(typeof c.enclosingName === 'string' && c.enclosingName ? { enclosingName: c.enclosingName } : {}),
        ...(localExcluded ? { localExcluded } : {}),
        ...(calledInScope ? { calledInScope } : {}),
      }
      f.comments.push(block)
    }
  }

  if (options.commentMentions) {
    const lang = f.doc.info.format
    if (Array.isArray(payload.commentMentions)) {
      for (const cm of payload.commentMentions) {
        if (!cm || typeof cm !== 'object' || typeof cm.symbol !== 'string' || !cm.symbol) {
          if (strict) fail('badParams', 'Invalid commentMention entry in adapter facts')
          continue
        }
        if (!strict && f.atLimit()) break
        const binding = bindSpan(f, cm.start, cm.end, strict, 'commentMention')
        if (!binding) continue
        const refKind: CommentRefKind =
          cm.refKind && COMMENT_REF_KINDS.has(cm.refKind) ? cm.refKind : 'backtick'
        const line =
          typeof cm.line === 'number' && Number.isInteger(cm.line) && cm.line >= 1
            ? cm.line
            : f.doc.position(binding.start).line + 1
        const a = f.add('mention', binding, binding.exact)
        f.commentMentions.push({
          a,
          symbol: cm.symbol,
          ...(typeof cm.qualifier === 'string' && cm.qualifier ? { qualifier: cm.qualifier } : {}),
          ...(typeof cm.filePath === 'string' && cm.filePath ? { filePath: cm.filePath } : {}),
          refKind,
          ...(cm.needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
          line,
        })
      }
    } else {
      const profile = commentProfileFor(lang, options.customLanguages)
      const blocks = f.comments.length
        ? commentBlocksFromSerialized(f.doc, f.comments)
        : options.customLang?.comments
          ? extractGenericCodeComments(f.doc.text, options.customLang.comments)
          : []
      for (const block of blocks) {
        if (block.kind === 'doc' && profile.skipDocCommentsForMentions) continue
        for (const ref of extractCommentRefs(block, lang)) {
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
}

export class ExternalAdapterSession {
  readonly entry: ExternalAdapterEntry
  readonly timeoutMs: number
  private child?: ChildProcess
  private rl?: readline.Interface
  private nextId = 1
  private pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  private closed = false
  info?: AdapterInitializeResult

  constructor(
    readonly root: string,
    entry: ExternalAdapterEntry,
  ) {
    this.entry = entry
    this.timeoutMs = entry.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS
  }

  get cacheTag(): string {
    return `${this.info?.name ?? this.entry.name}@${this.info?.version ?? '0'}`
  }

  private rejectAll(err: Error) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }

  private startProcess() {
    if (this.child) return
    const [cmd, ...args] = this.entry.command
    const child = spawn(cmd, args, {
      cwd: this.root,
      shell: false,
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    this.child = child
    child.once('error', (err) => {
      this.closed = true
      this.rejectAll(new Error(`External adapter "${this.entry.name}" failed: ${err.message}`))
    })
    child.once('exit', (code, signal) => {
      this.closed = true
      this.rejectAll(
        new Error(
          `External adapter "${this.entry.name}" exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
        ),
      )
    })
    const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity })
    this.rl = rl
    rl.on('line', (line) => {
      if (!line.trim()) return
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object' || typeof msg.id !== 'number') return
      const waiter = this.pending.get(msg.id)
      if (!waiter) return
      clearTimeout(waiter.timer)
      this.pending.delete(msg.id)
      if (msg.error) {
        waiter.reject(
          Object.assign(
            new Error(`External adapter "${this.entry.name}" error: ${msg.error.message ?? 'unknown error'}`),
            { code: msg.error.data?.reason ?? 'adapterError' },
          ),
        )
      } else {
        waiter.resolve(msg.result)
      }
    })
  }

  private request<T>(method: string, params?: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`External adapter "${this.entry.name}" is closed`))
    }
    this.startProcess()
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }) + '\n'
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`External adapter "${this.entry.name}" timed out after ${timeoutMs}ms on ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.child!.stdin!.write(payload, 'utf8', (err) => {
        if (err) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(err)
        }
      })
    })
  }

  async initialize(): Promise<AdapterInitializeResult> {
    if (this.info) return this.info
    const res = await this.request<AdapterInitializeResult>('initialize', {
      kankei: '0.3',
      adapterProtocol: ADAPTER_PROTOCOL_VERSION,
      root: this.root,
      positionEncoding: 'utf-8',
    })
    if (!res || typeof res !== 'object') {
      fail('adapterError', `External adapter "${this.entry.name}" returned invalid initialize result`)
    }
    if (res.adapterProtocol !== ADAPTER_PROTOCOL_VERSION) {
      fail(
        'adapterError',
        `External adapter "${this.entry.name}" uses unsupported adapterProtocol "${String(res.adapterProtocol)}" (expected "${ADAPTER_PROTOCOL_VERSION}")`,
      )
    }
    if (res.positionEncoding && res.positionEncoding !== 'utf-8') {
      fail(
        'adapterError',
        `External adapter "${this.entry.name}" must use utf-8 positionEncoding (got "${res.positionEncoding}")`,
      )
    }
    this.info = res
    return res
  }

  async extract(
    doc: Document,
    options: { commentMentions: boolean; maxAnchors: number },
  ): Promise<AdapterExtractResult> {
    await this.initialize()
    return this.request<AdapterExtractResult>('adapter/extract', {
      path: doc.path,
      format: doc.info.format,
      revision: doc.info.revision,
      text: doc.text,
      options,
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    if (this.child && this.child.exitCode === null) {
      try {
        await this.request('shutdown', undefined, 1500)
      } catch {
        // Best-effort shutdown.
      }
      try {
        this.child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'exit' }) + '\n')
      } catch {}
    }
    this.closed = true
    this.rejectAll(new Error('Adapter session closed'))
    this.rl?.close()
    this.child?.stdin?.end()
    const child = this.child
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill()
          } catch {}
          resolve()
        }, 400)
        killTimer.unref()
        child.once('exit', () => {
          clearTimeout(killTimer)
          resolve()
        })
      })
    }
  }
}

export class ExternalAdapterPool {
  readonly sessions: ExternalAdapterSession[] = []
  readonly byFormat = new Map<string, ExternalAdapterSession>()
  readonly extraExtensions = new Map<string, string>()

  constructor(
    readonly root: string,
    entries: ExternalAdapterEntry[],
  ) {
    for (const entry of entries) {
      const session = new ExternalAdapterSession(root, entry)
      this.sessions.push(session)
      const formats = entry.formats ?? []
      for (const fmt of formats) {
        if (!this.byFormat.has(fmt)) this.byFormat.set(fmt, session)
      }
      if (entry.extensions?.length && formats.length >= 1) {
        for (const rawExt of entry.extensions) {
          const ext = normalizeExtension(rawExt)
          if (ext && !this.extraExtensions.has(ext)) {
            this.extraExtensions.set(ext, formats[0])
          }
        }
      }
    }
  }

  /**
   * Initialize any adapter whose formats/extensions were not statically declared in config
   * (for example, one-off CLI `kankei index -- node my-adapter.mjs`).
   */
  async discoverDynamicCapabilities(): Promise<void> {
    for (const session of this.sessions) {
      if (!session.entry.formats?.length || !session.entry.extensions?.length) {
        const info = await session.initialize()
        const formats = session.entry.formats?.length ? session.entry.formats : (info.formats ?? [])
        const extensions = session.entry.extensions?.length ? session.entry.extensions : (info.extensions ?? [])
        for (const fmt of formats) {
          if (LANG_ID_RE.test(fmt) && !RESERVED_NON_CODE_FORMATS.has(fmt) && !this.byFormat.has(fmt)) {
            this.byFormat.set(fmt, session)
          }
        }
        if (extensions.length && formats.length >= 1) {
          const primary = formats[0]
          for (const rawExt of extensions) {
            const ext = normalizeExtension(rawExt)
            if (EXT_RE.test(ext) && !this.extraExtensions.has(ext)) {
              this.extraExtensions.set(ext, primary)
            }
          }
        }
      }
    }
  }

  forFormat(format: string): ExternalAdapterSession | undefined {
    return this.byFormat.get(format)
  }

  async close(): Promise<void> {
    await Promise.all(this.sessions.map((s) => s.close()))
  }
}
