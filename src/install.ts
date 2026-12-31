import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { isDeepStrictEqual } from 'node:util'
import { fail } from './model'

export type TargetId = 'claude' | 'codex' | 'cursor' | 'gemini' | 'antigravity' | 'git'
export type InstallScope = 'global' | 'local'
export type HookMode = 'stop' | 'post-tool' | 'both' | 'none'

export type FileAction = 'created' | 'updated' | 'unchanged' | 'removed' | 'not-found'
export type FileResult = { path: string; action: FileAction }

export type DetectionResult = {
  id: TargetId
  displayName: string
  installed: boolean
  alreadyConfigured: boolean
  configPath: string
}

export type TargetStatus = {
  id: TargetId
  displayName: string
  installed: boolean
  mcp: boolean | null
  skill: boolean | null
  hook: boolean
  configPath: string
  error?: string
}

export type TargetOutcome = {
  id: TargetId
  displayName: string
  files: FileResult[]
  notes: string[]
}

export type CommandSpec = {
  command: string
  prefixArgs: string[]
  shellPrefix: string
}

export type InstallEnv = {
  homeDir: string
  cwd: string
  platform: NodeJS.Platform
  command: CommandSpec
}

export type InstallOptions = {
  scope: InstallScope
  hookMode: HookMode
  skill: boolean
  permissions: boolean
  env: InstallEnv
}

export type RunInstallArgs = {
  target?: string
  scope?: string
  hook?: string
  gitHook?: boolean
  skill?: boolean
  permissions?: boolean
  command?: string
  printConfig?: string
  yes?: boolean
  json?: boolean
  root?: string
  homeDir?: string
  platform?: NodeJS.Platform
}

const ALL_TARGET_IDS: readonly TargetId[] = ['claude', 'codex', 'cursor', 'gemini', 'antigravity', 'git']
const AGENT_TARGET_IDS: readonly TargetId[] = ['claude', 'codex', 'cursor', 'gemini', 'antigravity']

const DISPLAY_NAMES: Record<TargetId, string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  cursor: 'Cursor',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity',
  git: 'Git pre-commit hook',
}

const GIT_HOOK_START = '# >>> kankei pre-commit >>>'
const GIT_HOOK_END = '# <<< kankei pre-commit <<<'

const FALLBACK_SKILL = `---
name: kankei
description: Maintain and verify cross-file links between code, specs, docs, tests, and screenshots using Kankei. Use ONLY in repositories that have \`.kankei/links.json\` (or \`.kankei/links/\`), or when the user explicitly asks to initialize, bootstrap, or troubleshoot Kankei.
---

# Kankei Agent Workflow

> **Prerequisite:** Before invoking any Kankei MCP tool or CLI command, verify that \`.kankei/links.json\` or \`.kankei/links/\` exists in the current repository. If neither exists and the user did not explicitly ask to initialize or bootstrap Kankei, **do not activate this workflow and do not call Kankei MCP tools**.

Kankei stores standoff links in \`.kankei/links.json\` (committed in Git) without modifying source files.

1. Before editing code or docs, call MCP \`find_anchors\` / \`list_links\` (with \`direction: "in"\`) to inspect linked specs and tests.
2. After editing, call MCP \`check_drift\` (or run \`kankei check --strict\`).
3. If drift is reported, inspect \`list_reviews\`, update affected docs/tests, then call \`accept_anchor\` and \`decide_link\` (omit \`note\` on normal confirms to keep the existing contract note; pass \`note\` only if the contract changed or when retiring).
`

export function loadBundledSkill(): string {
  const candidates = [
    path.resolve(__dirname, '../skills/kankei/SKILL.md'),
    path.resolve(__dirname, '../../skills/kankei/SKILL.md'),
  ]
  for (const file of candidates) {
    try {
      if (fs.existsSync(file) && fs.lstatSync(file).isFile()) {
        return fs.readFileSync(file, 'utf8')
      }
    } catch {
      // Fall through to next candidate.
    }
  }
  return FALLBACK_SKILL
}

function quoteShellArg(arg: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg)) return arg
  return '"' + arg.replace(/(["\\$`])/g, '\\$1') + '"'
}

export function formatShellCommand(spec: CommandSpec, extraArgs: string[]): string {
  return [spec.command, ...spec.prefixArgs, ...extraArgs].map(quoteShellArg).join(' ')
}

export function parseCommandSpec(raw: string): CommandSpec {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        parts.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) parts.push(current)
  if (!parts.length) fail('usage', 'Expected a non-empty --command value')
  const [command, ...prefixArgs] = parts
  return { command, prefixArgs, shellPrefix: [command, ...prefixArgs].map(quoteShellArg).join(' ') }
}

export function resolveCommandSpec(explicit?: string, platform: NodeJS.Platform = process.platform): CommandSpec {
  if (explicit) return parseCommandSpec(explicit)
  if (platform !== 'win32') {
    try {
      const resolved = execFileSync('sh', ['-c', 'command -v kankei'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (resolved && fs.existsSync(resolved)) {
        return { command: resolved, prefixArgs: [], shellPrefix: quoteShellArg(resolved) }
      }
    } catch {
      // kankei not on PATH -> fall back to npx.
    }
    return { command: 'npx', prefixArgs: ['-y', 'kankei'], shellPrefix: 'npx -y kankei' }
  }
  try {
    const resolved = execFileSync('where', ['kankei.cmd'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)[0]
      ?.trim()
    if (resolved) {
      return { command: 'kankei.cmd', prefixArgs: [], shellPrefix: 'kankei.cmd' }
    }
  } catch {
    // Fall back to npx.
  }
  return { command: 'npx', prefixArgs: ['-y', 'kankei'], shellPrefix: 'npx -y kankei' }
}

function atomicWriteText(filePath: string, content: string, mode?: number) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, '.' + path.basename(filePath) + '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, content, mode ? { encoding: 'utf8', mode, flag: 'wx' } : { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(tmp, filePath)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

function readJsonFile(filePath: string): { exists: boolean; data: Record<string, any> } {
  if (!fs.existsSync(filePath)) return { exists: false, data: {} }
  const raw = fs.readFileSync(filePath, 'utf8').trim()
  if (!raw) return { exists: true, data: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail('invalidConfig', 'Invalid JSON in existing config file: ' + filePath)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('invalidConfig', 'Expected a JSON object in ' + filePath)
  }
  return { exists: true, data: parsed as Record<string, any> }
}

function writeJsonIfChanged(filePath: string, next: Record<string, any>, existed: boolean, before: Record<string, any>): FileResult {
  if (existed && isDeepStrictEqual(before, next)) {
    return { path: filePath, action: 'unchanged' }
  }
  atomicWriteText(filePath, JSON.stringify(next, null, 2) + '\n')
  return { path: filePath, action: existed ? 'updated' : 'created' }
}

function writeTextIfChanged(filePath: string, content: string, mode?: number): FileResult {
  const existed = fs.existsSync(filePath)
  if (existed) {
    try {
      if (fs.readFileSync(filePath, 'utf8') === content) {
        return { path: filePath, action: 'unchanged' }
      }
    } catch {}
  }
  atomicWriteText(filePath, content, mode)
  return { path: filePath, action: existed ? 'updated' : 'created' }
}

function removeFileIfExists(filePath: string): FileResult {
  if (!fs.existsSync(filePath)) return { path: filePath, action: 'not-found' }
  fs.unlinkSync(filePath)
  return { path: filePath, action: 'removed' }
}

function isKankeiHookCommand(cmd: unknown): boolean {
  if (typeof cmd !== 'string') return false
  return /\bkankei(?:\.cmd)?(?:"|')?\s+hook\b/.test(cmd) || /cli\.cjs(?:"|')?\s+hook\b/.test(cmd)
}

function upsertMcpJson(
  filePath: string,
  entry: Record<string, any>,
  serverKey = 'kankei',
  legacyKeys: readonly string[] = [],
): FileResult {
  const { exists, data } = readJsonFile(filePath)
  const before = structuredClone(data)
  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
    data.mcpServers = {}
  }
  for (const legacyKey of legacyKeys) {
    if (legacyKey !== serverKey) delete data.mcpServers[legacyKey]
  }
  data.mcpServers[serverKey] = entry
  return writeJsonIfChanged(filePath, data, exists, before)
}

function removeMcpJson(
  filePath: string,
  serverKeys: readonly string[] = ['kankei'],
  removeFileWhenEmpty = false,
): FileResult {
  if (!fs.existsSync(filePath)) return { path: filePath, action: 'not-found' }
  const { data } = readJsonFile(filePath)
  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
    return { path: filePath, action: 'unchanged' }
  }
  let removed = false
  for (const key of serverKeys) {
    if (key in data.mcpServers) {
      delete data.mcpServers[key]
      removed = true
    }
  }
  if (!removed) {
    return { path: filePath, action: 'unchanged' }
  }
  if (Object.keys(data.mcpServers).length === 0) delete data.mcpServers
  if (removeFileWhenEmpty && Object.keys(data).length === 0) {
    fs.unlinkSync(filePath)
  } else {
    atomicWriteText(filePath, JSON.stringify(data, null, 2) + '\n')
  }
  return { path: filePath, action: 'removed' }
}

function stripGroupedHooks(hooksObj: Record<string, any>, events: string[]): boolean {
  let changed = false
  for (const ev of events) {
    const groups = hooksObj[ev]
    if (!Array.isArray(groups)) continue
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) continue
      const prev = g.hooks.length
      g.hooks = g.hooks.filter((h: any) => !isKankeiHookCommand(h?.command))
      if (g.hooks.length !== prev) changed = true
    }
    const filtered = groups.filter((g: any) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0))
    if (filtered.length !== groups.length) changed = true
    if (filtered.length === 0) delete hooksObj[ev]
    else hooksObj[ev] = filtered
  }
  return changed
}

function upsertGroupedHook(
  hooksObj: Record<string, any>,
  eventName: string,
  handler: Record<string, any>,
  matcher?: string,
) {
  if (!Array.isArray(hooksObj[eventName])) hooksObj[eventName] = []
  const group: Record<string, any> = matcher ? { matcher, hooks: [handler] } : { hooks: [handler] }
  hooksObj[eventName].push(group)
}

// --- Narrow TOML table helpers for Codex ~/.codex/config.toml ---
function tomlQuote(s: string): string {
  return JSON.stringify(s)
}

function renderCodexMcpTable(spec: CommandSpec): string {
  const args = [...spec.prefixArgs, 'mcp'].map(tomlQuote).join(', ')
  return `[mcp_servers.kankei]\ncommand = ${tomlQuote(spec.command)}\nargs = [${args}]\n`
}

function findTomlTableRange(lines: string[], header: string): { start: number; end: number } | undefined {
  const target = `[${header}]`
  const start = lines.findIndex((l) => l.trim() === target)
  if (start < 0) return undefined
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i
      break
    }
  }
  while (end > start + 1 && lines[end - 1].trim() === '') end--
  return { start, end }
}

function upsertTomlTable(existing: string, header: string, block: string): { content: string; changed: boolean } {
  const normalized = existing.replace(/\r\n/g, '\n')
  const blockLines = block.trimEnd().split('\n')
  if (!normalized.trim()) return { content: blockLines.join('\n') + '\n', changed: true }
  const lines = normalized.split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  const range = findTomlTableRange(lines, header)
  if (range) {
    const prev = lines.slice(range.start, range.end)
    if (isDeepStrictEqual(prev, blockLines)) return { content: existing, changed: false }
    lines.splice(range.start, range.end - range.start, ...blockLines)
    return { content: lines.join('\n') + '\n', changed: true }
  }
  lines.push('', ...blockLines)
  return { content: lines.join('\n') + '\n', changed: true }
}

function removeTomlTable(existing: string, header: string): { content: string; removed: boolean } {
  const normalized = existing.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  const range = findTomlTableRange(lines, header)
  if (!range) return { content: existing, removed: false }
  let removeStart = range.start
  let removeEnd = range.end
  while (removeEnd < lines.length && lines[removeEnd].trim() === '') removeEnd++
  if (removeStart > 0 && lines[removeStart - 1].trim() === '' && removeEnd >= lines.length) {
    removeStart--
  }
  lines.splice(removeStart, removeEnd - removeStart)
  const out = lines.join('\n').trim()
  return { content: out ? out + '\n' : '', removed: true }
}

// --- Per-target paths & operations ---

function antigravityMcpPaths(homeDir: string) {
  const unifiedDir = path.join(homeDir, '.gemini', 'config')
  const unified = path.join(unifiedDir, 'mcp_config.json')
  const migrated = path.join(unifiedDir, '.migrated')
  const legacyDir = path.join(homeDir, '.gemini', 'antigravity')
  const legacy = path.join(legacyDir, 'mcp_config.json')
  const preferred =
    fs.existsSync(migrated) || fs.existsSync(unified) || !fs.existsSync(legacyDir) ? unified : legacy
  return { unifiedDir, unified, legacyDir, legacy, preferred }
}

function resolveGitHooksDir(cwd: string): string | undefined {
  const dotGit = path.join(cwd, '.git')
  if (!fs.existsSync(dotGit)) return undefined
  const st = fs.lstatSync(dotGit)
  if (st.isDirectory()) return path.join(dotGit, 'hooks')
  if (st.isFile()) {
    const raw = fs.readFileSync(dotGit, 'utf8').trim()
    const m = /^gitdir:\s*(.+)$/m.exec(raw)
    if (m) return path.join(path.resolve(cwd, m[1].trim()), 'hooks')
  }
  return undefined
}

function cursorRuleContent(): string {
  const body = loadBundledSkill().replace(/^---[\s\S]*?---\r?\n/, '').trim()
  return [
    '---',
    'description: Keep code, specs, tests, and screenshots aligned using Kankei (.kankei/links.json)',
    'alwaysApply: false',
    '---',
    '',
    body,
    '',
  ].join('\n')
}

function removeEmptyDirsUpTo(startDir: string, stopDir: string) {
  let cur = path.resolve(startDir)
  const stop = path.resolve(stopDir)
  while (cur.startsWith(stop) && cur !== stop) {
    try {
      if (fs.readdirSync(cur).length === 0) fs.rmdirSync(cur)
      else break
    } catch {
      break
    }
    cur = path.dirname(cur)
  }
}

export function detectTarget(id: TargetId, scope: InstallScope, env: InstallEnv): DetectionResult {
  const { homeDir, cwd } = env
  switch (id) {
    case 'claude': {
      const mcpPath = scope === 'global' ? path.join(homeDir, '.claude.json') : path.join(cwd, '.mcp.json')
      const already = !!readJsonFile(mcpPath).data.mcpServers?.kankei
      const installed =
        fs.existsSync(path.join(homeDir, '.claude')) ||
        fs.existsSync(path.join(homeDir, '.claude.json')) ||
        fs.existsSync(path.join(cwd, '.claude')) ||
        fs.existsSync(path.join(cwd, '.mcp.json'))
      return { id, displayName: DISPLAY_NAMES[id], installed, alreadyConfigured: already, configPath: mcpPath }
    }
    case 'codex': {
      const dir = scope === 'global' ? path.join(homeDir, '.codex') : path.join(cwd, '.codex')
      const tomlPath = path.join(dir, 'config.toml')
      const tomlConfigured = readTextSafe(tomlPath).text.includes('[mcp_servers.kankei]')
      const installed = fs.existsSync(path.join(homeDir, '.codex')) || fs.existsSync(path.join(cwd, '.codex'))
      return {
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        alreadyConfigured: tomlConfigured,
        configPath: tomlPath,
      }
    }
    case 'cursor': {
      const dir = scope === 'global' ? path.join(homeDir, '.cursor') : path.join(cwd, '.cursor')
      const mcpPath = path.join(dir, 'mcp.json')
      const already = !!readJsonFile(mcpPath).data.mcpServers?.kankei
      const installed =
        fs.existsSync(path.join(homeDir, '.cursor')) ||
        fs.existsSync(path.join(cwd, '.cursor')) ||
        fs.existsSync(mcpPath)
      return { id, displayName: DISPLAY_NAMES[id], installed, alreadyConfigured: already, configPath: mcpPath }
    }
    case 'gemini': {
      const globalDir = path.join(homeDir, '.gemini')
      const globalSettings = path.join(globalDir, 'settings.json')
      const dir = scope === 'global' ? globalDir : path.join(cwd, '.gemini')
      const settingsPath = path.join(dir, 'settings.json')
      const already = !!readJsonFile(settingsPath).data.mcpServers?.kankei
      const installed =
        fs.existsSync(globalSettings) ||
        (fs.existsSync(globalDir) && fs.existsSync(path.join(globalDir, 'GEMINI.md'))) ||
        fs.existsSync(path.join(cwd, '.gemini'))
      return { id, displayName: DISPLAY_NAMES[id], installed, alreadyConfigured: already, configPath: settingsPath }
    }
    case 'antigravity': {
      const { unifiedDir, unified, legacyDir, legacy, preferred } = antigravityMcpPaths(homeDir)
      const localPluginMcp = path.join(cwd, '.agents', 'plugins', 'kankei', 'mcp_config.json')
      const localLegacyHooks = path.join(cwd, '.agents', 'hooks.json')
      const localPluginMcpData = scope === 'local' ? readJsonFile(localPluginMcp).data : {}
      const already =
        scope === 'global'
          ? !!readJsonFile(unified).data.mcpServers?.kankei || !!readJsonFile(legacy).data.mcpServers?.kankei
          : !!localPluginMcpData.mcpServers?.mcp ||
            !!localPluginMcpData.mcpServers?.kankei ||
            !!readJsonFile(localLegacyHooks).data.kankei
      const installed =
        fs.existsSync(unifiedDir) || fs.existsSync(legacyDir) || fs.existsSync(path.join(cwd, '.agents'))
      return {
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        alreadyConfigured: already,
        configPath: scope === 'global' ? preferred : localPluginMcp,
      }
    }
    case 'git': {
      const hooksDir = resolveGitHooksDir(cwd)
      const hookPath = hooksDir ? path.join(hooksDir, 'pre-commit') : path.join(cwd, '.git', 'hooks', 'pre-commit')
      const already =
        !!hooksDir && fs.existsSync(hookPath) && fs.readFileSync(hookPath, 'utf8').includes(GIT_HOOK_START)
      return { id, displayName: DISPLAY_NAMES[id], installed: !!hooksDir, alreadyConfigured: already, configPath: hookPath }
    }
  }
}

function readTextSafe(filePath: string): { text: string; error?: string } {
  if (!fs.existsSync(filePath)) return { text: '' }
  try {
    return { text: fs.readFileSync(filePath, 'utf8') }
  } catch (e: any) {
    return { text: '', error: e?.message ?? String(e) }
  }
}

function readJsonSafe(filePath: string): { data: Record<string, any>; error?: string } {
  if (!fs.existsSync(filePath)) return { data: {} }
  try {
    return { data: readJsonFile(filePath).data }
  } catch (e: any) {
    return { data: {}, error: e?.message ?? String(e) }
  }
}

function hasGroupedKankeiHook(hooks: unknown, events: string[]): boolean {
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false
  const map = hooks as Record<string, any>
  for (const ev of events) {
    const groups = map[ev]
    if (!Array.isArray(groups)) continue
    for (const g of groups) {
      if (Array.isArray(g?.hooks) && g.hooks.some((h: any) => isKankeiHookCommand(h?.command))) {
        return true
      }
    }
  }
  return false
}

export function inspectTarget(id: TargetId, scope: InstallScope, env: InstallEnv): TargetStatus {
  const { homeDir, cwd } = env
  const errors: string[] = []
  const read = (p: string) => {
    const r = readJsonSafe(p)
    if (r.error) errors.push(r.error)
    return r.data
  }
  const done = (base: Omit<TargetStatus, 'error'>): TargetStatus =>
    errors.length ? { ...base, error: errors.join('; ') } : base

  switch (id) {
    case 'claude': {
      const mcpPath = scope === 'global' ? path.join(homeDir, '.claude.json') : path.join(cwd, '.mcp.json')
      const dir = scope === 'global' ? path.join(homeDir, '.claude') : path.join(cwd, '.claude')
      const settingsPath = path.join(dir, 'settings.json')
      const skillPath = path.join(dir, 'skills', 'kankei', 'SKILL.md')
      const mcpData = read(mcpPath)
      const settingsData = read(settingsPath)
      const installed =
        fs.existsSync(path.join(homeDir, '.claude')) ||
        fs.existsSync(path.join(homeDir, '.claude.json')) ||
        fs.existsSync(path.join(cwd, '.claude')) ||
        fs.existsSync(path.join(cwd, '.mcp.json'))
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        mcp: !!mcpData.mcpServers?.kankei,
        skill: fs.existsSync(skillPath),
        hook: hasGroupedKankeiHook(settingsData.hooks, ['Stop', 'PostToolUse']),
        configPath: mcpPath,
      })
    }
    case 'codex': {
      const globalDir = path.join(homeDir, '.codex')
      const dir = scope === 'global' ? globalDir : path.join(cwd, '.codex')
      const tomlPath = path.join(dir, 'config.toml')
      const hooksPath = path.join(dir, 'hooks.json')
      const skillPath =
        scope === 'global'
          ? path.join(globalDir, 'skills', 'kankei', 'SKILL.md')
          : path.join(cwd, '.agents', 'skills', 'kankei', 'SKILL.md')
      const tomlRes = readTextSafe(tomlPath)
      if (tomlRes.error) errors.push(tomlRes.error)
      const tomlConfigured = tomlRes.text.includes('[mcp_servers.kankei]')
      const hooksData = read(hooksPath)
      const installed = fs.existsSync(globalDir) || fs.existsSync(path.join(cwd, '.codex'))
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        mcp: tomlConfigured,
        skill: fs.existsSync(skillPath),
        hook: hasGroupedKankeiHook(hooksData.hooks, ['Stop', 'PostToolUse']),
        configPath: tomlPath,
      })
    }
    case 'cursor': {
      const dir = scope === 'global' ? path.join(homeDir, '.cursor') : path.join(cwd, '.cursor')
      const mcpPath = path.join(dir, 'mcp.json')
      const hooksPath = path.join(dir, 'hooks.json')
      const skillPath =
        scope === 'local'
          ? path.join(cwd, '.cursor', 'rules', 'kankei.mdc')
          : path.join(homeDir, '.cursor', 'skills', 'kankei', 'SKILL.md')
      const mcpData = read(mcpPath)
      const hooksData = read(hooksPath)
      const hook = ['stop', 'afterFileEdit'].some(
        (ev) => Array.isArray(hooksData.hooks?.[ev]) && hooksData.hooks[ev].some((h: any) => isKankeiHookCommand(h?.command)),
      )
      const installed =
        fs.existsSync(path.join(homeDir, '.cursor')) ||
        fs.existsSync(path.join(cwd, '.cursor')) ||
        fs.existsSync(mcpPath)
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        mcp: !!mcpData.mcpServers?.kankei,
        skill: fs.existsSync(skillPath),
        hook,
        configPath: mcpPath,
      })
    }
    case 'gemini': {
      const globalDir = path.join(homeDir, '.gemini')
      const globalSettings = path.join(globalDir, 'settings.json')
      const dir = scope === 'global' ? globalDir : path.join(cwd, '.gemini')
      const settingsPath = path.join(dir, 'settings.json')
      const skillPath = path.join(dir, 'skills', 'kankei', 'SKILL.md')
      const settingsData = read(settingsPath)
      const installed =
        fs.existsSync(globalSettings) ||
        (fs.existsSync(globalDir) && fs.existsSync(path.join(globalDir, 'GEMINI.md'))) ||
        fs.existsSync(path.join(cwd, '.gemini'))
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        mcp: !!settingsData.mcpServers?.kankei,
        skill: fs.existsSync(skillPath),
        hook: hasGroupedKankeiHook(settingsData.hooks, ['AfterAgent', 'AfterTool']),
        configPath: settingsPath,
      })
    }
    case 'antigravity': {
      const { unifiedDir, unified, legacyDir, legacy, preferred } = antigravityMcpPaths(homeDir)
      const localPluginDir = path.join(cwd, '.agents', 'plugins', 'kankei')
      const localPluginMcp = path.join(localPluginDir, 'mcp_config.json')
      const hooksPath =
        scope === 'global'
          ? path.join(homeDir, '.gemini', 'config', 'hooks.json')
          : path.join(localPluginDir, 'hooks.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.gemini', 'config', 'skills', 'kankei', 'SKILL.md')
          : path.join(localPluginDir, 'skills', 'kankei', 'SKILL.md')
      const localPluginMcpData = scope === 'local' ? read(localPluginMcp) : {}
      const mcpConfigured =
        scope === 'global'
          ? !!read(unified).mcpServers?.kankei || !!read(legacy).mcpServers?.kankei
          : !!localPluginMcpData.mcpServers?.mcp || !!localPluginMcpData.mcpServers?.kankei
      const hooksData = read(hooksPath)
      const legacyLocalHooks = scope === 'local' ? read(path.join(cwd, '.agents', 'hooks.json')) : {}
      const hasStopHook = (d: Record<string, any>) =>
        Array.isArray(d.kankei?.Stop) && d.kankei.Stop.some((h: any) => isKankeiHookCommand(h?.command))
      const hook = hasStopHook(hooksData) || (scope === 'local' && hasStopHook(legacyLocalHooks))
      const skillExists =
        fs.existsSync(skillPath) ||
        (scope === 'local' && fs.existsSync(path.join(cwd, '.agents', 'skills', 'kankei', 'SKILL.md')))
      const installed =
        fs.existsSync(unifiedDir) || fs.existsSync(legacyDir) || fs.existsSync(path.join(cwd, '.agents'))
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed,
        mcp: mcpConfigured,
        skill: skillExists,
        hook,
        configPath: scope === 'global' ? preferred : localPluginMcp,
      })
    }
    case 'git': {
      const hooksDir = resolveGitHooksDir(cwd)
      const hookPath = hooksDir ? path.join(hooksDir, 'pre-commit') : path.join(cwd, '.git', 'hooks', 'pre-commit')
      const hook = !!hooksDir && fs.existsSync(hookPath) && fs.readFileSync(hookPath, 'utf8').includes(GIT_HOOK_START)
      return done({
        id,
        displayName: DISPLAY_NAMES[id],
        installed: !!hooksDir,
        mcp: null,
        skill: null,
        hook,
        configPath: hookPath,
      })
    }
  }
}

export function inspectAllTargets(scope: InstallScope, env: InstallEnv): TargetStatus[] {
  return ALL_TARGET_IDS.map((id) => inspectTarget(id, scope, env))
}

export function installTarget(id: TargetId, opts: InstallOptions): TargetOutcome {
  const { scope, hookMode, skill, permissions, env } = opts
  const { homeDir, cwd, command } = env
  const files: FileResult[] = []
  const notes: string[] = []
  const mcpArgs = [...command.prefixArgs, 'mcp']

  switch (id) {
    case 'claude': {
      const mcpPath = scope === 'global' ? path.join(homeDir, '.claude.json') : path.join(cwd, '.mcp.json')
      const settingsPath =
        scope === 'global' ? path.join(homeDir, '.claude', 'settings.json') : path.join(cwd, '.claude', 'settings.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.claude', 'skills', 'kankei', 'SKILL.md')
          : path.join(cwd, '.claude', 'skills', 'kankei', 'SKILL.md')

      files.push(upsertMcpJson(mcpPath, { type: 'stdio', command: command.command, args: mcpArgs }))

      const { exists, data } = readJsonFile(settingsPath)
      const before = structuredClone(data)
      if (permissions) {
        if (!data.permissions || typeof data.permissions !== 'object') data.permissions = {}
        if (!Array.isArray(data.permissions.allow)) data.permissions.allow = []
        if (!data.permissions.allow.includes('mcp__kankei__*')) {
          data.permissions.allow.push('mcp__kankei__*')
        }
      }
      if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
        if (hookMode !== 'none') data.hooks = {}
      }
      if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
        stripGroupedHooks(data.hooks, ['Stop', 'PostToolUse'])
        if (hookMode === 'stop' || hookMode === 'both') {
          upsertGroupedHook(data.hooks, 'Stop', {
            type: 'command',
            command: formatShellCommand(command, ['hook', '--agent', 'claude', '--event', 'stop']),
          })
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          upsertGroupedHook(
            data.hooks,
            'PostToolUse',
            {
              type: 'command',
              command: formatShellCommand(command, ['hook', '--agent', 'claude', '--event', 'post-tool']),
            },
            'Edit|Write|MultiEdit',
          )
        }
        if (Object.keys(data.hooks).length === 0) delete data.hooks
      }
      if (exists || Object.keys(data).length > 0) {
        files.push(writeJsonIfChanged(settingsPath, data, exists, before))
      }

      if (skill) files.push(writeTextIfChanged(skillPath, loadBundledSkill()))
      break
    }

    case 'codex': {
      const codexDir = scope === 'global' ? path.join(homeDir, '.codex') : path.join(cwd, '.codex')
      const hooksPath = path.join(codexDir, 'hooks.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.codex', 'skills', 'kankei', 'SKILL.md')
          : path.join(cwd, '.agents', 'skills', 'kankei', 'SKILL.md')

      const tomlPath = path.join(codexDir, 'config.toml')
      const tomlExisted = fs.existsSync(tomlPath)
      const tomlExisting = tomlExisted ? fs.readFileSync(tomlPath, 'utf8') : ''
      const { content: tomlContent, changed: tomlChanged } = upsertTomlTable(
        tomlExisting,
        'mcp_servers.kankei',
        renderCodexMcpTable(command),
      )
      if (!tomlChanged && tomlExisted) {
        files.push({ path: tomlPath, action: 'unchanged' })
      } else {
        atomicWriteText(tomlPath, tomlContent)
        files.push({ path: tomlPath, action: tomlExisted ? 'updated' : 'created' })
      }
      if (scope === 'local') {
        notes.push('Codex CLI loads .codex/config.toml for trusted projects.')
      }

      const { exists, data } = readJsonFile(hooksPath)
      const before = structuredClone(data)
      if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
        if (hookMode !== 'none') data.hooks = {}
      }
      if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
        stripGroupedHooks(data.hooks, ['Stop', 'PostToolUse'])
        if (hookMode === 'stop' || hookMode === 'both') {
          upsertGroupedHook(data.hooks, 'Stop', {
            type: 'command',
            command: formatShellCommand(command, ['hook', '--agent', 'codex', '--event', 'stop']),
            timeout: 30,
            statusMessage: 'Checking Kankei drift',
          })
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          upsertGroupedHook(
            data.hooks,
            'PostToolUse',
            {
              type: 'command',
              command: formatShellCommand(command, ['hook', '--agent', 'codex', '--event', 'post-tool']),
              timeout: 30,
              statusMessage: 'Checking Kankei drift',
            },
            'apply_patch|Edit|Write',
          )
        }
        if (Object.keys(data.hooks).length === 0) delete data.hooks
      }
      if (exists || Object.keys(data).length > 0) {
        files.push(writeJsonIfChanged(hooksPath, data, exists, before))
      }
      if (hookMode !== 'none') {
        notes.push('In Codex CLI, run /hooks once to review and trust the Kankei hook.')
      }
      if (skill) files.push(writeTextIfChanged(skillPath, loadBundledSkill()))
      break
    }

    case 'cursor': {
      const dir = scope === 'global' ? path.join(homeDir, '.cursor') : path.join(cwd, '.cursor')
      const mcpPath = path.join(dir, 'mcp.json')
      const hooksPath = path.join(dir, 'hooks.json')

      files.push(upsertMcpJson(mcpPath, { command: command.command, args: mcpArgs }))

      const { exists, data } = readJsonFile(hooksPath)
      const before = structuredClone(data)
      if (hookMode !== 'none' && typeof data.version !== 'number') data.version = 1
      if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
        if (hookMode !== 'none') data.hooks = {}
      }
      if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
        for (const ev of ['stop', 'afterFileEdit']) {
          if (Array.isArray(data.hooks[ev])) {
            data.hooks[ev] = data.hooks[ev].filter((h: any) => !isKankeiHookCommand(h?.command))
            if (data.hooks[ev].length === 0) delete data.hooks[ev]
          }
        }
        if (hookMode === 'stop' || hookMode === 'both') {
          if (!Array.isArray(data.hooks.stop)) data.hooks.stop = []
          data.hooks.stop.push({
            command: formatShellCommand(command, ['hook', '--agent', 'cursor', '--event', 'stop']),
            loop_limit: 1,
          })
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          if (!Array.isArray(data.hooks.afterFileEdit)) data.hooks.afterFileEdit = []
          data.hooks.afterFileEdit.push({
            command: formatShellCommand(command, ['hook', '--agent', 'cursor', '--event', 'post-tool']),
          })
        }
        if (Object.keys(data.hooks).length === 0) delete data.hooks
      }
      if (exists || Object.keys(data).length > 0) {
        files.push(writeJsonIfChanged(hooksPath, data, exists, before))
      }

      if (skill) {
        if (scope === 'local') {
          files.push(writeTextIfChanged(path.join(cwd, '.cursor', 'rules', 'kankei.mdc'), cursorRuleContent()))
        } else {
          files.push(writeTextIfChanged(path.join(homeDir, '.cursor', 'skills', 'kankei', 'SKILL.md'), loadBundledSkill()))
        }
      }
      break
    }

    case 'gemini': {
      const dir = scope === 'global' ? path.join(homeDir, '.gemini') : path.join(cwd, '.gemini')
      const settingsPath = path.join(dir, 'settings.json')
      const skillPath = path.join(dir, 'skills', 'kankei', 'SKILL.md')

      const { exists, data } = readJsonFile(settingsPath)
      const before = structuredClone(data)
      if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
        data.mcpServers = {}
      }
      data.mcpServers.kankei = { command: command.command, args: mcpArgs }

      if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) {
        if (hookMode !== 'none') data.hooks = {}
      }
      if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
        stripGroupedHooks(data.hooks, ['AfterAgent', 'AfterTool'])
        if (hookMode === 'stop' || hookMode === 'both') {
          upsertGroupedHook(data.hooks, 'AfterAgent', {
            type: 'command',
            name: 'kankei-drift-check',
            command: formatShellCommand(command, ['hook', '--agent', 'gemini', '--event', 'stop']),
            timeout: 30000,
          })
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          upsertGroupedHook(
            data.hooks,
            'AfterTool',
            {
              type: 'command',
              name: 'kankei-drift-check',
              command: formatShellCommand(command, ['hook', '--agent', 'gemini', '--event', 'post-tool']),
              timeout: 30000,
            },
            'write_file|replace',
          )
        }
        if (Object.keys(data.hooks).length === 0) delete data.hooks
      }
      files.push(writeJsonIfChanged(settingsPath, data, exists, before))
      if (skill) files.push(writeTextIfChanged(skillPath, loadBundledSkill()))
      break
    }

    case 'antigravity': {
      const { preferred } = antigravityMcpPaths(homeDir)
      const localPluginDir = path.join(cwd, '.agents', 'plugins', 'kankei')
      const mcpPath = scope === 'global' ? preferred : path.join(localPluginDir, 'mcp_config.json')
      const hooksPath =
        scope === 'global'
          ? path.join(homeDir, '.gemini', 'config', 'hooks.json')
          : path.join(localPluginDir, 'hooks.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.gemini', 'config', 'skills', 'kankei', 'SKILL.md')
          : path.join(localPluginDir, 'skills', 'kankei', 'SKILL.md')

      if (scope === 'local') {
        const manifestPath = path.join(localPluginDir, 'plugin.json')
        const { exists: mExists, data: mData } = readJsonFile(manifestPath)
        const mBefore = structuredClone(mData)
        mData.name = 'kankei'
        files.push(writeJsonIfChanged(manifestPath, mData, mExists, mBefore))
      }

      // Antigravity rejects `type: "stdio"` in mcp_config.json; omit `type`.
      // Antigravity local plugins auto-namespace MCP server keys as `<plugin_name>_<server_key>`,
      // so use `"mcp"` locally (`kankei_mcp`) and migrate any legacy `"kankei"` entry.
      files.push(
        scope === 'local'
          ? upsertMcpJson(mcpPath, { command: command.command, args: mcpArgs }, 'mcp', ['kankei'])
          : upsertMcpJson(mcpPath, { command: command.command, args: mcpArgs }),
      )

      const { exists, data } = readJsonFile(hooksPath)
      const before = structuredClone(data)
      if (hookMode === 'none') {
        delete data.kankei
      } else {
        // Antigravity PostToolUse overwrites the entire tool result, so Stop is the clean event for drift checks.
        data.kankei = {
          Stop: [
            {
              type: 'command',
              command: formatShellCommand(command, ['hook', '--agent', 'antigravity', '--event', 'stop']),
              timeout: 30,
            },
          ],
        }
        if (hookMode === 'post-tool') {
          notes.push('Antigravity uses Stop hooks (PostToolUse overwrites tool results); registered Stop drift check.')
        }
      }
      if (exists || Object.keys(data).length > 0) {
        files.push(writeJsonIfChanged(hooksPath, data, exists, before))
      }

      if (skill) files.push(writeTextIfChanged(skillPath, loadBundledSkill()))
      break
    }

    case 'git': {
      const hooksDir = resolveGitHooksDir(cwd)
      if (!hooksDir) {
        notes.push('Skipped Git pre-commit hook: current directory is not a Git repository (.git not found).')
        break
      }
      const hookPath = path.join(hooksDir, 'pre-commit')
      const checkCmd = formatShellCommand(command, ['check', '--strict'])
      const block = [
        GIT_HOOK_START,
        'if [ -f .kankei/links.json ] || [ -d .kankei/links ]; then',
        `  ${checkCmd}`,
        'fi',
        GIT_HOOK_END,
      ].join('\n')

      const existed = fs.existsSync(hookPath)
      const current = existed ? fs.readFileSync(hookPath, 'utf8') : ''
      let next: string
      const startIdx = current.indexOf(GIT_HOOK_START)
      const endIdx = current.indexOf(GIT_HOOK_END)
      if (startIdx >= 0 && endIdx > startIdx) {
        next = current.slice(0, startIdx) + block + current.slice(endIdx + GIT_HOOK_END.length)
      } else if (current.trim()) {
        const sep = current.endsWith('\n') ? '\n' : '\n\n'
        next = current + sep + block + '\n'
      } else {
        next = '#!/bin/sh\nset -e\n\n' + block + '\n'
      }
      if (existed && current === next) {
        files.push({ path: hookPath, action: 'unchanged' })
      } else {
        atomicWriteText(hookPath, next, 0o755)
        try {
          fs.chmodSync(hookPath, 0o755)
        } catch {}
        files.push({ path: hookPath, action: existed ? 'updated' : 'created' })
      }
      break
    }
  }

  return { id, displayName: DISPLAY_NAMES[id], files, notes }
}

export function uninstallTarget(id: TargetId, scope: InstallScope, env: InstallEnv): TargetOutcome {
  const { homeDir, cwd } = env
  const files: FileResult[] = []
  const notes: string[] = []

  switch (id) {
    case 'claude': {
      const mcpPath = scope === 'global' ? path.join(homeDir, '.claude.json') : path.join(cwd, '.mcp.json')
      const settingsPath =
        scope === 'global' ? path.join(homeDir, '.claude', 'settings.json') : path.join(cwd, '.claude', 'settings.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.claude', 'skills', 'kankei', 'SKILL.md')
          : path.join(cwd, '.claude', 'skills', 'kankei', 'SKILL.md')

      files.push(removeMcpJson(mcpPath))
      if (fs.existsSync(settingsPath)) {
        const { data } = readJsonFile(settingsPath)
        const before = structuredClone(data)
        if (Array.isArray(data.permissions?.allow)) {
          data.permissions.allow = data.permissions.allow.filter((p: unknown) => typeof p !== 'string' || !p.startsWith('mcp__kankei__'))
          if (data.permissions.allow.length === 0) delete data.permissions.allow
          if (Object.keys(data.permissions).length === 0) delete data.permissions
        }
        if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
          stripGroupedHooks(data.hooks, ['Stop', 'PostToolUse'])
          if (Object.keys(data.hooks).length === 0) delete data.hooks
        }
        if (!isDeepStrictEqual(before, data)) {
          atomicWriteText(settingsPath, JSON.stringify(data, null, 2) + '\n')
          files.push({ path: settingsPath, action: 'removed' })
        } else {
          files.push({ path: settingsPath, action: 'unchanged' })
        }
      }
      files.push(removeFileIfExists(skillPath))
      break
    }

    case 'codex': {
      const codexDir = scope === 'global' ? path.join(homeDir, '.codex') : path.join(cwd, '.codex')
      const hooksPath = path.join(codexDir, 'hooks.json')
      const skillPath =
        scope === 'global'
          ? path.join(homeDir, '.codex', 'skills', 'kankei', 'SKILL.md')
          : path.join(cwd, '.agents', 'skills', 'kankei', 'SKILL.md')

      const tomlPath = path.join(codexDir, 'config.toml')
      if (fs.existsSync(tomlPath)) {
        const { content, removed } = removeTomlTable(fs.readFileSync(tomlPath, 'utf8'), 'mcp_servers.kankei')
        if (removed) {
          if (!content) fs.unlinkSync(tomlPath)
          else atomicWriteText(tomlPath, content)
          files.push({ path: tomlPath, action: 'removed' })
        } else {
          files.push({ path: tomlPath, action: 'unchanged' })
        }
      } else {
        files.push({ path: tomlPath, action: 'not-found' })
      }
      if (fs.existsSync(hooksPath)) {
        const { data } = readJsonFile(hooksPath)
        const before = structuredClone(data)
        if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
          stripGroupedHooks(data.hooks, ['Stop', 'PostToolUse'])
          if (Object.keys(data.hooks).length === 0) delete data.hooks
        }
        if (!isDeepStrictEqual(before, data)) {
          atomicWriteText(hooksPath, JSON.stringify(data, null, 2) + '\n')
          files.push({ path: hooksPath, action: 'removed' })
        } else {
          files.push({ path: hooksPath, action: 'unchanged' })
        }
      }
      files.push(removeFileIfExists(skillPath))
      break
    }

    case 'cursor': {
      const dir = scope === 'global' ? path.join(homeDir, '.cursor') : path.join(cwd, '.cursor')
      const mcpPath = path.join(dir, 'mcp.json')
      const hooksPath = path.join(dir, 'hooks.json')
      files.push(removeMcpJson(mcpPath))
      if (fs.existsSync(hooksPath)) {
        const { data } = readJsonFile(hooksPath)
        const before = structuredClone(data)
        if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
          for (const ev of ['stop', 'afterFileEdit']) {
            if (Array.isArray(data.hooks[ev])) {
              data.hooks[ev] = data.hooks[ev].filter((h: any) => !isKankeiHookCommand(h?.command))
              if (data.hooks[ev].length === 0) delete data.hooks[ev]
            }
          }
          if (Object.keys(data.hooks).length === 0) delete data.hooks
        }
        if (!isDeepStrictEqual(before, data)) {
          atomicWriteText(hooksPath, JSON.stringify(data, null, 2) + '\n')
          files.push({ path: hooksPath, action: 'removed' })
        } else {
          files.push({ path: hooksPath, action: 'unchanged' })
        }
      }
      const skillOrRule =
        scope === 'local'
          ? path.join(cwd, '.cursor', 'rules', 'kankei.mdc')
          : path.join(homeDir, '.cursor', 'skills', 'kankei', 'SKILL.md')
      files.push(removeFileIfExists(skillOrRule))
      break
    }

    case 'gemini': {
      const dir = scope === 'global' ? path.join(homeDir, '.gemini') : path.join(cwd, '.gemini')
      const settingsPath = path.join(dir, 'settings.json')
      const skillPath = path.join(dir, 'skills', 'kankei', 'SKILL.md')
      if (fs.existsSync(settingsPath)) {
        const { data } = readJsonFile(settingsPath)
        const before = structuredClone(data)
        if (data.mcpServers && typeof data.mcpServers === 'object') {
          delete data.mcpServers.kankei
          if (Object.keys(data.mcpServers).length === 0) delete data.mcpServers
        }
        if (data.hooks && typeof data.hooks === 'object' && !Array.isArray(data.hooks)) {
          stripGroupedHooks(data.hooks, ['AfterAgent', 'AfterTool'])
          if (Object.keys(data.hooks).length === 0) delete data.hooks
        }
        if (!isDeepStrictEqual(before, data)) {
          atomicWriteText(settingsPath, JSON.stringify(data, null, 2) + '\n')
          files.push({ path: settingsPath, action: 'removed' })
        } else {
          files.push({ path: settingsPath, action: 'unchanged' })
        }
      } else {
        files.push({ path: settingsPath, action: 'not-found' })
      }
      files.push(removeFileIfExists(skillPath))
      break
    }

    case 'antigravity': {
      const { unified, legacy } = antigravityMcpPaths(homeDir)
      if (scope === 'global') {
        const hooksPath = path.join(homeDir, '.gemini', 'config', 'hooks.json')
        const skillPath = path.join(homeDir, '.gemini', 'config', 'skills', 'kankei', 'SKILL.md')
        const r1 = removeMcpJson(unified)
        if (r1.action !== 'not-found') files.push(r1)
        const r2 = removeMcpJson(legacy)
        if (r2.action !== 'not-found') files.push(r2)
        if (!files.length) files.push(r1)
        if (fs.existsSync(hooksPath)) {
          const { data } = readJsonFile(hooksPath)
          if ('kankei' in data) {
            delete data.kankei
            atomicWriteText(hooksPath, JSON.stringify(data, null, 2) + '\n')
            files.push({ path: hooksPath, action: 'removed' })
          } else {
            files.push({ path: hooksPath, action: 'unchanged' })
          }
        }
        files.push(removeFileIfExists(skillPath))
      } else {
        const localPluginDir = path.join(cwd, '.agents', 'plugins', 'kankei')
        files.push(removeMcpJson(path.join(localPluginDir, 'mcp_config.json'), ['mcp', 'kankei'], true))
        files.push(removeFileIfExists(path.join(localPluginDir, 'hooks.json')))
        files.push(removeFileIfExists(path.join(localPluginDir, 'skills', 'kankei', 'SKILL.md')))
        files.push(removeFileIfExists(path.join(localPluginDir, 'plugin.json')))
        removeEmptyDirsUpTo(path.join(localPluginDir, 'skills', 'kankei'), path.join(cwd, '.agents'))
        removeEmptyDirsUpTo(localPluginDir, path.join(cwd, '.agents'))
        // Clean up legacy local paths if present.
        const legacyHooksPath = path.join(cwd, '.agents', 'hooks.json')
        if (fs.existsSync(legacyHooksPath)) {
          const { data } = readJsonFile(legacyHooksPath)
          if ('kankei' in data) {
            delete data.kankei
            atomicWriteText(legacyHooksPath, JSON.stringify(data, null, 2) + '\n')
            files.push({ path: legacyHooksPath, action: 'removed' })
          }
        }
        const legacySkillPath = path.join(cwd, '.agents', 'skills', 'kankei', 'SKILL.md')
        if (fs.existsSync(legacySkillPath)) {
          files.push(removeFileIfExists(legacySkillPath))
        }
      }
      break
    }

    case 'git': {
      const hooksDir = resolveGitHooksDir(cwd)
      if (!hooksDir) {
        files.push({ path: path.join(cwd, '.git', 'hooks', 'pre-commit'), action: 'not-found' })
        break
      }
      const hookPath = path.join(hooksDir, 'pre-commit')
      if (!fs.existsSync(hookPath)) {
        files.push({ path: hookPath, action: 'not-found' })
        break
      }
      const raw = fs.readFileSync(hookPath, 'utf8')
      const startIdx = raw.indexOf(GIT_HOOK_START)
      const endIdx = raw.indexOf(GIT_HOOK_END)
      if (startIdx < 0 || endIdx < startIdx) {
        files.push({ path: hookPath, action: 'unchanged' })
        break
      }
      const before = raw.slice(0, startIdx).trimEnd()
      const after = raw.slice(endIdx + GIT_HOOK_END.length).trimStart()
      const remainder = [before, after].filter(Boolean).join('\n\n').trim()
      if (!remainder || remainder === '#!/bin/sh' || remainder === '#!/bin/sh\nset -e') {
        fs.unlinkSync(hookPath)
      } else {
        atomicWriteText(hookPath, remainder + '\n', 0o755)
      }
      files.push({ path: hookPath, action: 'removed' })
      break
    }
  }

  return { id, displayName: DISPLAY_NAMES[id], files, notes }
}

export function printTargetConfig(id: TargetId, scope: InstallScope, hookMode: HookMode, env: InstallEnv): string {
  const { command } = env
  const mcpArgs = [...command.prefixArgs, 'mcp']
  switch (id) {
    case 'claude': {
      const mcp = { mcpServers: { kankei: { type: 'stdio', command: command.command, args: mcpArgs } } }
      const settings: Record<string, any> = { permissions: { allow: ['mcp__kankei__*'] } }
      if (hookMode !== 'none') {
        settings.hooks = {}
        if (hookMode === 'stop' || hookMode === 'both') {
          settings.hooks.Stop = [{ hooks: [{ type: 'command', command: formatShellCommand(command, ['hook', '--agent', 'claude', '--event', 'stop']) }] }]
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          settings.hooks.PostToolUse = [
            {
              matcher: 'Edit|Write|MultiEdit',
              hooks: [{ type: 'command', command: formatShellCommand(command, ['hook', '--agent', 'claude', '--event', 'post-tool']) }],
            },
          ]
        }
      }
      return (
        `# ${scope === 'global' ? '~/.claude.json' : '.mcp.json'}\n` +
        JSON.stringify(mcp, null, 2) +
        `\n\n# ${scope === 'global' ? '~/.claude/settings.json' : '.claude/settings.json'}\n` +
        JSON.stringify(settings, null, 2) +
        '\n'
      )
    }
    case 'codex': {
      const hooks: Record<string, any> = { hooks: {} }
      if (hookMode === 'stop' || hookMode === 'both') {
        hooks.hooks.Stop = [
          {
            hooks: [
              {
                type: 'command',
                command: formatShellCommand(command, ['hook', '--agent', 'codex', '--event', 'stop']),
                timeout: 30,
                statusMessage: 'Checking Kankei drift',
              },
            ],
          },
        ]
      }
      if (hookMode === 'post-tool' || hookMode === 'both') {
        hooks.hooks.PostToolUse = [
          {
            matcher: 'apply_patch|Edit|Write',
            hooks: [
              {
                type: 'command',
                command: formatShellCommand(command, ['hook', '--agent', 'codex', '--event', 'post-tool']),
                timeout: 30,
                statusMessage: 'Checking Kankei drift',
              },
            ],
          },
        ]
      }
      return (
        `# ${scope === 'global' ? '~/.codex/config.toml' : '.codex/config.toml'}\n` +
        renderCodexMcpTable(command) +
        (hookMode !== 'none'
          ? `\n# ${scope === 'global' ? '~/.codex/hooks.json' : '.codex/hooks.json'}\n` + JSON.stringify(hooks, null, 2) + '\n'
          : '')
      )
    }
    case 'cursor': {
      const mcp = { mcpServers: { kankei: { command: command.command, args: mcpArgs } } }
      const hooks: Record<string, any> = { version: 1, hooks: {} }
      if (hookMode === 'stop' || hookMode === 'both') {
        hooks.hooks.stop = [{ command: formatShellCommand(command, ['hook', '--agent', 'cursor', '--event', 'stop']), loop_limit: 1 }]
      }
      if (hookMode === 'post-tool' || hookMode === 'both') {
        hooks.hooks.afterFileEdit = [{ command: formatShellCommand(command, ['hook', '--agent', 'cursor', '--event', 'post-tool']) }]
      }
      const base = scope === 'global' ? '~/.cursor' : '.cursor'
      return (
        `# ${base}/mcp.json\n` +
        JSON.stringify(mcp, null, 2) +
        (hookMode !== 'none' ? `\n\n# ${base}/hooks.json\n` + JSON.stringify(hooks, null, 2) + '\n' : '\n')
      )
    }
    case 'gemini': {
      const settings: Record<string, any> = { mcpServers: { kankei: { command: command.command, args: mcpArgs } } }
      if (hookMode !== 'none') {
        settings.hooks = {}
        if (hookMode === 'stop' || hookMode === 'both') {
          settings.hooks.AfterAgent = [
            {
              hooks: [
                {
                  type: 'command',
                  name: 'kankei-drift-check',
                  command: formatShellCommand(command, ['hook', '--agent', 'gemini', '--event', 'stop']),
                  timeout: 30000,
                },
              ],
            },
          ]
        }
        if (hookMode === 'post-tool' || hookMode === 'both') {
          settings.hooks.AfterTool = [
            {
              matcher: 'write_file|replace',
              hooks: [
                {
                  type: 'command',
                  name: 'kankei-drift-check',
                  command: formatShellCommand(command, ['hook', '--agent', 'gemini', '--event', 'post-tool']),
                  timeout: 30000,
                },
              ],
            },
          ]
        }
      }
      return `# ${scope === 'global' ? '~/.gemini/settings.json' : '.gemini/settings.json'}\n` + JSON.stringify(settings, null, 2) + '\n'
    }
    case 'antigravity': {
      const mcpKey = scope === 'local' ? 'mcp' : 'kankei'
      const mcp = { mcpServers: { [mcpKey]: { command: command.command, args: mcpArgs } } }
      const hooks = {
        kankei: {
          Stop: [
            {
              type: 'command',
              command: formatShellCommand(command, ['hook', '--agent', 'antigravity', '--event', 'stop']),
              timeout: 30,
            },
          ],
        },
      }
      if (scope === 'local') {
        return (
          `# .agents/plugins/kankei/plugin.json\n` +
          JSON.stringify({ name: 'kankei' }, null, 2) +
          `\n\n# .agents/plugins/kankei/mcp_config.json\n` +
          JSON.stringify(mcp, null, 2) +
          (hookMode !== 'none'
            ? `\n\n# .agents/plugins/kankei/hooks.json\n` + JSON.stringify(hooks, null, 2) + '\n'
            : '\n')
        )
      }
      return (
        `# ~/.gemini/config/mcp_config.json\n` +
        JSON.stringify(mcp, null, 2) +
        (hookMode !== 'none' ? `\n\n# ~/.gemini/config/hooks.json\n` + JSON.stringify(hooks, null, 2) + '\n' : '\n')
      )
    }
    case 'git': {
      return [
        '# .git/hooks/pre-commit',
        GIT_HOOK_START,
        'if [ -f .kankei/links.json ] || [ -d .kankei/links ]; then',
        `  ${formatShellCommand(command, ['check', '--strict'])}`,
        'fi',
        GIT_HOOK_END,
        '',
      ].join('\n')
    }
  }
}

export function resolveTargets(spec: string | undefined, scope: InstallScope, env: InstallEnv, gitHook = false): TargetId[] {
  const raw = spec ?? 'auto'
  const result: TargetId[] = []
  const add = (id: TargetId) => {
    if (!result.includes(id)) result.push(id)
  }

  if (raw === 'none') {
    if (gitHook) add('git')
    return result
  }
  if (raw === 'all') {
    for (const id of ALL_TARGET_IDS) add(id)
    return result
  }
  if (raw === 'auto') {
    const detected = AGENT_TARGET_IDS.filter((id) => detectTarget(id, scope, env).installed)
    if (detected.length) {
      for (const id of detected) add(id)
    } else {
      add('claude')
    }
    if (gitHook) add('git')
    return result
  }

  const unknown: string[] = []
  for (const part of raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if ((ALL_TARGET_IDS as readonly string[]).includes(part)) add(part as TargetId)
    else unknown.push(part)
  }
  if (unknown.length) {
    fail(
      'usage',
      `Unknown target(s): ${unknown.join(', ')}. Supported: ${ALL_TARGET_IDS.join(', ')}, auto, all, none`,
    )
  }
  if (gitHook) add('git')
  return result
}

function parseScope(raw?: string): InstallScope {
  if (!raw) return 'local'
  if (raw === 'global' || raw === 'local') return raw
  fail('usage', 'Expected --scope global or local')
}

function parseHookMode(raw?: string): HookMode {
  if (!raw) return 'stop'
  if (raw === 'stop' || raw === 'post-tool' || raw === 'both' || raw === 'none') return raw
  fail('usage', 'Expected --hook stop, post-tool, both, or none')
}

export async function runInstall(args: RunInstallArgs) {
  const scope = parseScope(args.scope)
  const hookMode = parseHookMode(args.hook)
  const homeDir = args.homeDir ?? process.env.KANKEI_HOME ?? os.homedir()
  const cwd = path.resolve(args.root ?? '.')
  const platform = args.platform ?? process.platform
  const command = resolveCommandSpec(args.command, platform)
  const env: InstallEnv = { homeDir, cwd, platform, command }

  if (args.printConfig) {
    const id = args.printConfig.trim().toLowerCase() as TargetId
    if (!(ALL_TARGET_IDS as readonly string[]).includes(id)) {
      fail('usage', `Unknown --print-config target: ${args.printConfig}. Supported: ${ALL_TARGET_IDS.join(', ')}`)
    }
    return { printed: printTargetConfig(id, scope, hookMode, env), scope, hookMode, outcomes: [] as TargetOutcome[] }
  }

  let targets = resolveTargets(args.target, scope, env, !!args.gitHook)

  // Interactive confirmation only when attached to a TTY and no explicit flags were passed.
  const interactive =
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !args.yes &&
    !args.json &&
    !args.target &&
    !args.scope &&
    !args.hook
  if (interactive) {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      const detected = AGENT_TARGET_IDS.map((id) => detectTarget(id, scope, env))
      const summary = detected
        .map((d) => `  ${d.installed ? '●' : '○'} ${d.id.padEnd(11)} (${d.displayName})${d.alreadyConfigured ? ' [configured]' : ''}`)
        .join('\n')
      process.stdout.write(`Detected AI coding agents (${scope}):\n${summary}\n`)
      const defaultList = targets.join(',')
      const answerTargets = (await rl.question(`Targets [${defaultList}] (comma-separated, all, or none): `)).trim()
      if (answerTargets) targets = resolveTargets(answerTargets, scope, env, !!args.gitHook)
    } finally {
      rl.close()
    }
  }

  const outcomes = targets.map((id) =>
    installTarget(id, {
      scope,
      hookMode,
      skill: args.skill ?? true,
      permissions: args.permissions ?? true,
      env,
    }),
  )
  return { scope, hookMode, command: command.shellPrefix, outcomes }
}

export function runUninstall(args: RunInstallArgs) {
  const scope = parseScope(args.scope)
  const homeDir = args.homeDir ?? process.env.KANKEI_HOME ?? os.homedir()
  const cwd = path.resolve(args.root ?? '.')
  const platform = args.platform ?? process.platform
  const command = resolveCommandSpec(args.command, platform)
  const env: InstallEnv = { homeDir, cwd, platform, command }

  const targets = resolveTargets(args.target ?? 'all', scope, env, !!args.gitHook)
  const outcomes = targets.map((id) => uninstallTarget(id, scope, env))
  return { scope, outcomes }
}

export function formatInstallReport(
  mode: 'install' | 'uninstall',
  res: { scope: InstallScope; hookMode?: HookMode; command?: string; outcomes: TargetOutcome[] },
): string {
  const lines: string[] = [
    mode === 'install'
      ? `Kankei agent setup (${res.scope}, hook: ${res.hookMode}, command: ${res.command})`
      : `Kankei agent uninstall (${res.scope})`,
  ]
  if (!res.outcomes.length) {
    lines.push('  No targets selected.')
    return lines.join('\n')
  }
  const icon: Record<FileAction, string> = {
    created: '+',
    updated: '~',
    unchanged: '·',
    removed: '-',
    'not-found': '·',
  }
  for (const o of res.outcomes) {
    lines.push('', `${o.displayName} (${o.id}):`)
    for (const f of o.files) {
      lines.push(`  ${icon[f.action]} ${f.action.padEnd(9)} ${f.path}`)
    }
    for (const n of o.notes) {
      lines.push(`  ! ${n}`)
    }
  }
  if (mode === 'install') {
    lines.push('', 'Restart open agent sessions so MCP and hook configs reload.')
  }
  return lines.join('\n')
}
