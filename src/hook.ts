import fs from 'node:fs'
import path from 'node:path'
import { Graph, stats } from './model'
import { Workspace } from './storage'
import { review } from './actions'
import { reconcileWorkspace } from './relocate'
import { listLinkbaseFiles } from './linkbase'

export type HookAgent = 'claude' | 'codex' | 'cursor' | 'gemini' | 'antigravity'
export type HookEvent = 'stop' | 'post-tool'

const VALID_AGENTS = new Set<string>(['claude', 'codex', 'cursor', 'gemini', 'antigravity'])
const VALID_EVENTS = new Set<string>(['stop', 'post-tool'])

export function findKankeiRoot(startDir: string): string | undefined {
  let dir: string
  try {
    dir = fs.realpathSync(startDir)
  } catch {
    return undefined
  }
  while (true) {
    const kankeiDir = path.join(dir, '.kankei')
    try {
      if (fs.existsSync(kankeiDir) && fs.lstatSync(kankeiDir).isDirectory()) {
        const ws = new Workspace(dir)
        if (listLinkbaseFiles(ws).length > 0) return dir
      }
    } catch {
      // Ignore unreadable directories while walking upward.
    }
    // Stop at repository root boundary so unrelated parent folders are never picked up.
    if (fs.existsSync(path.join(dir, '.git'))) return undefined
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export function detectHookContext(
  payload: Record<string, any>,
  explicitAgent?: string,
  explicitEvent?: string,
): { agent: HookAgent; event: HookEvent } {
  let agent: HookAgent
  if (explicitAgent && explicitAgent !== 'auto' && VALID_AGENTS.has(explicitAgent)) {
    agent = explicitAgent as HookAgent
  } else if (
    typeof payload.hookEventName === 'string' ||
    typeof payload.conversationId === 'string' ||
    Array.isArray(payload.workspacePaths) ||
    typeof payload.continuationActive === 'boolean'
  ) {
    agent = 'antigravity'
  } else if (
    Array.isArray(payload.workspace_roots) ||
    payload.hook_event_name === 'stop' ||
    payload.hook_event_name === 'afterFileEdit' ||
    (!payload.hook_event_name && ['completed', 'aborted', 'error'].includes(payload.status))
  ) {
    agent = 'cursor'
  } else if (payload.hook_event_name === 'AfterAgent' || payload.hook_event_name === 'AfterTool') {
    agent = 'gemini'
  } else if (typeof payload.turn_id === 'string') {
    agent = 'codex'
  } else {
    agent = 'claude'
  }

  let event: HookEvent
  if (explicitEvent && explicitEvent !== 'auto' && VALID_EVENTS.has(explicitEvent)) {
    event = explicitEvent as HookEvent
  } else {
    const rawEvent = String(payload.hook_event_name ?? payload.hookEventName ?? '')
    if (rawEvent === 'PostToolUse' || rawEvent === 'AfterTool' || rawEvent === 'afterFileEdit') {
      event = 'post-tool'
    } else {
      event = 'stop'
    }
  }
  return { agent, event }
}

function editedFilePath(payload: Record<string, any>): string | undefined {
  const input = payload.tool_input ?? payload.toolCall?.args
  const candidates = [
    input?.file_path,
    input?.path,
    input?.TargetFile,
    payload.file_path,
    payload.path,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c
  }
  return undefined
}

export function shouldSkipHook(agent: HookAgent, event: HookEvent, payload: Record<string, any>): string | undefined {
  if (event === 'stop') {
    if (payload.stop_hook_active === true) return 'stop_hook_active'
    if (agent === 'antigravity') {
      if (payload.continuationActive === true) return 'continuationActive'
      if (typeof payload.executionNum === 'number' && payload.executionNum > 0) return 'executionNum>0'
      if (
        typeof payload.terminationReason === 'string' &&
        payload.terminationReason.length > 0 &&
        payload.terminationReason !== 'NO_TOOL_CALL'
      ) {
        return 'terminationReason:' + payload.terminationReason
      }
    }
    if (agent === 'cursor') {
      if (payload.status === 'aborted' || payload.status === 'error') return 'status:' + payload.status
      if (typeof payload.loop_count === 'number' && payload.loop_count > 0) return 'loop_count>0'
    }
  } else {
    const edited = editedFilePath(payload)
    if (edited) {
      const normalized = edited.replace(/\\/g, '/')
      if (normalized === '.kankei' || normalized.startsWith('.kankei/') || normalized.includes('/.kankei/')) {
        return 'kankei-internal-edit'
      }
    }
  }
  return undefined
}

function emptyOutput(agent: HookAgent): string {
  return agent === 'cursor' || agent === 'antigravity' ? '{}\n' : ''
}

export function formatDriftReason(g: Graph): string {
  const s = stats(g)
  const q = review(g)
  const lines: string[] = [
    `Kankei detected unreviewed link/spec drift (${s.pendingAnchors} pending anchors, ${s.pendingLinks} pending relations, ${s.diagnostics} diagnostics):`,
  ]
  const maxItems = 6
  for (const { anchor } of q.anchors.slice(0, maxItems)) {
    const top = anchor.candidates?.[0]
    const cand =
      top && top.binding.kind === 'text'
        ? ` -> candidate "${top.binding.exact}" (${top.reason})`
        : top && top.path
          ? ` -> candidate \`${top.path}${top.binding.kind === 'directory' ? '/' : ''}\` (${top.reason})`
          : top
            ? ` -> candidate (${top.reason})`
            : ' -> rebind manually'
    lines.push(`- Pending anchor: \`${anchor.path}\` (${anchor.label}) [${anchor.issue ?? anchor.status}]${cand}`)
  }
  if (q.anchors.length > maxItems) {
    lines.push(`- ...and ${q.anchors.length - maxItems} more pending anchors`)
  }
  const seenSibs = new Set<string>()
  let sibCount = 0
  for (const { link, source, target, siblings } of q.links.slice(0, maxItems)) {
    const note = link.note ? ` [note: ${link.note}]` : ''
    lines.push(
      `- Affected relation: \`${source.path}\` (${source.label}) --${link.rel}--> \`${target.path}\` (${target.label})${note}`,
    )
    for (const s of siblings) {
      if (seenSibs.has(s.link.id) || sibCount >= 6) continue
      seenSibs.add(s.link.id)
      sibCount++
      lines.push(
        `  - Also linked to \`${s.shared.path}\` (${s.shared.label}): \`${s.peer.path}\` (${s.peer.label}) [${s.link.rel}] — check if it also needs an update`,
      )
    }
  }
  if (q.links.length > maxItems) {
    lines.push(`- ...and ${q.links.length - maxItems} more affected relations`)
  }
  for (const d of g.diagnostics.slice(0, 3)) {
    lines.push(`- Diagnostic: \`${d.path}\`: ${d.message}`)
  }
  lines.push(
    'Resolve before finishing: call Kankei MCP `list_reviews` (or run `kankei review`), update affected docs/tests if needed, then confirm or retire via `accept_anchor` / `decide_link` (or `kankei accept` / `kankei confirm`).',
  )
  return lines.join('\n')
}

export type HookEvalResult = {
  exitCode: number
  stdout: string
  stderr?: string
  drifted: boolean
  skipped?: string
}

export async function evaluateHook(
  payload: Record<string, any>,
  opts?: { agent?: string; event?: string; root?: string; cwd?: string },
): Promise<HookEvalResult> {
  const { agent, event } = detectHookContext(payload, opts?.agent, opts?.event)
  const skipReason = shouldSkipHook(agent, event, payload)
  if (skipReason) {
    return { exitCode: 0, stdout: emptyOutput(agent), drifted: false, skipped: skipReason }
  }

  const candidateDir =
    opts?.root ??
    (typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : undefined) ??
    (Array.isArray(payload.workspace_roots) && typeof payload.workspace_roots[0] === 'string'
      ? payload.workspace_roots[0]
      : undefined) ??
    (Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
      ? payload.workspacePaths[0]
      : undefined) ??
    opts?.cwd ??
    process.cwd()

  const root = opts?.root ? path.resolve(opts.root) : findKankeiRoot(candidateDir)
  if (!root) {
    return { exitCode: 0, stdout: emptyOutput(agent), drifted: false, skipped: 'no-linkbase' }
  }

  const ws = new Workspace(root)
  if (!listLinkbaseFiles(ws).length) {
    return { exitCode: 0, stdout: emptyOutput(agent), drifted: false, skipped: 'no-linkbase' }
  }

  const g = await reconcileWorkspace(ws, { fast: true })
  const s = stats(g)
  const drifted = s.pendingAnchors > 0 || s.pendingLinks > 0
  if (!drifted) {
    return { exitCode: 0, stdout: emptyOutput(agent), drifted: false }
  }

  const reason = formatDriftReason(g)
  if (event === 'stop') {
    switch (agent) {
      case 'claude':
      case 'codex':
        return { exitCode: 0, stdout: JSON.stringify({ decision: 'block', reason }) + '\n', drifted: true }
      case 'gemini':
        return { exitCode: 0, stdout: JSON.stringify({ decision: 'deny', reason }) + '\n', drifted: true }
      case 'cursor':
        return { exitCode: 0, stdout: JSON.stringify({ followup_message: reason }) + '\n', drifted: true }
      case 'antigravity':
        return { exitCode: 0, stdout: JSON.stringify({ decision: 'continue', reason }) + '\n', drifted: true }
    }
  } else {
    switch (agent) {
      case 'claude':
      case 'codex':
        return {
          exitCode: 0,
          stdout:
            JSON.stringify({
              hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason },
            }) + '\n',
          drifted: true,
        }
      case 'gemini':
        return {
          exitCode: 0,
          stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: reason } }) + '\n',
          drifted: true,
        }
      case 'cursor':
      case 'antigravity':
        return { exitCode: 0, stdout: '{}\n', stderr: reason + '\n', drifted: true }
    }
  }
}

async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

export async function runHookCommand(opts?: { agent?: string; event?: string; root?: string }) {
  let payload: Record<string, any> = {}
  try {
    const raw = await readStdinText()
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed
    }
  } catch {
    // Malformed stdin payload -> fail open below.
  }

  const { agent } = detectHookContext(payload, opts?.agent, opts?.event)
  try {
    const res = await evaluateHook(payload, opts)
    if (res.stdout) process.stdout.write(res.stdout)
    if (res.stderr) process.stderr.write(res.stderr)
    if (res.exitCode) process.exitCode = res.exitCode
  } catch (err: any) {
    // Hooks fail open so a transient lock or error never breaks the user's coding session.
    const out = emptyOutput(agent)
    if (out) process.stdout.write(out)
    process.stderr.write(`kankei hook warning: ${err?.message ?? String(err)}\n`)
  }
}
