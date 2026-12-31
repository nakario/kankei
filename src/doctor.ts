import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Workspace, excluded } from './storage'
import { TOOL_VERSION, durable, fail, stats } from './model'
import { hydrateGraph, listLinkbaseFiles } from './linkbase'
import { reconcileWorkspace } from './relocate'
import {
  InstallEnv,
  InstallScope,
  TargetStatus,
  inspectAllTargets,
  resolveCommandSpec,
} from './install'
import { empty } from './model'
import { SddPresetSummary, classifySddPath, detectSddPresets } from './sdd'

export type GitignoreStatus = 'ok' | 'ignores-linkbase' | 'missing-index-ignore' | 'missing'

export type DoctorReport = {
  version: string
  scope: InstallScope
  workspace: {
    root: string
    initialized: boolean
    linkbaseFiles: string[]
    hasIndex: boolean
    hasConfig: boolean
    hasKankeiIgnore: boolean
    gitignoreStatus: GitignoreStatus
    sdd: SddPresetSummary[]
    links: {
      total: number
      active: number
      review: number
      retired: number
      byOwner: { human: number; agent: number; capture: number }
    }
    drift: {
      checked: boolean
      clean: boolean
      pendingAnchors: number
      pendingLinks: number
      diagnostics: number
      error?: string
    }
  }
  targets: TargetStatus[]
  suggestions: {
    unlinkedDocs: string[]
    unlinkedTests: string[]
  }
  issues: string[]
  nextSteps: string[]
}

export type RunDoctorArgs = {
  scope?: string
  root?: string
  homeDir?: string
  platform?: NodeJS.Platform
}

const SKIP_DIRS = new Set([...excluded, 'artifacts'])

function readIgnoreLines(file: string): string[] | null {
  if (!fs.existsSync(file)) return null
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return null
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
  } catch {
    return null
  }
}

function checkGitignore(root: string): GitignoreStatus {
  const rootLines = readIgnoreLines(path.join(root, '.gitignore'))
  const localLines = readIgnoreLines(path.join(root, '.kankei', '.gitignore'))

  if (rootLines) {
    const ignoresDir = rootLines.some(
      (l) => l === '.kankei' || l === '.kankei/' || l === '/.kankei' || l === '/.kankei/',
    )
    const unignoresLinks = rootLines.some((l) => l === '!.kankei/links.json' || l === '!/.kankei/links.json')
    if (ignoresDir && !unignoresLinks) return 'ignores-linkbase'
  }

  if (localLines) {
    const ignoresAll = localLines.some((l) => l === '*' || l === '/*')
    const unignoresLinks = localLines.some((l) => l === '!links.json' || l === '!/links.json')
    if (ignoresAll && !unignoresLinks) return 'ignores-linkbase'
    const ignoresCache = localLines.some(
      (l) => l === 'cache' || l === 'cache/' || l === '/cache' || l === '/cache/',
    )
    if (ignoresCache || (ignoresAll && unignoresLinks)) return 'ok'
  }

  if (rootLines) {
    const ignoresCache = rootLines.some(
      (l) =>
        l === '.kankei/cache' ||
        l === '.kankei/cache/' ||
        l === '/.kankei/cache' ||
        l === '/.kankei/cache/' ||
        l === '.kankei/cache/*',
    )
    const ignoresWildcard = rootLines.some((l) => l === '.kankei/*' || l === '/.kankei/*')
    const unignoresLinks = rootLines.some((l) => l === '!.kankei/links.json' || l === '!/.kankei/links.json')
    if (ignoresCache || (ignoresWildcard && unignoresLinks)) return 'ok'
    return 'missing-index-ignore'
  }

  return localLines ? 'missing-index-ignore' : 'missing'
}

function isDocCandidate(rel: string): boolean {
  const lower = rel.toLowerCase()
  if (!/\.(md|markdown|mdx|txt|rst|adoc)$/.test(lower)) return false
  if (lower.startsWith('licenses/') || lower.endsWith('license.txt') || lower.endsWith('third-party-notices.txt')) {
    return false
  }
  if (lower.includes('changelog') || lower.includes('node_modules/')) return false
  return true
}

function docPriority(rel: string): number {
  const sdd = classifySddPath(rel)
  if (sdd?.isPrimarySpec) return 0
  const lower = rel.toLowerCase()
  if (lower.startsWith('docs/')) return 1
  if (sdd || lower.includes('spec') || lower.includes('arch') || lower.includes('design')) return 2
  if (lower === 'readme.md') return 3
  if (lower.endsWith('skill.md')) return 4
  return 5
}

function isTestCandidate(rel: string): boolean {
  const lower = rel.toLowerCase()
  const base = path.posix.basename(lower)
  if (!/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java)$/.test(lower)) return false
  return (
    /(^|\/)(test|tests|__tests__)\//.test(lower) ||
    /\.(test|spec)\.[^./]+$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /_test\.(py|go|rs)$/.test(base) ||
    /test\.java$/.test(base)
  )
}

function findUnlinkedCandidates(root: string, linkedPaths: Set<string>, limit = 8) {
  const docs: string[] = []
  const tests: string[] = []
  const allDocPaths: string[] = []
  let visited = 0
  const maxEntries = 3000

  function walk(absDir: string, relDir: string) {
    if (visited >= maxEntries) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      if (visited >= maxEntries) return
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue
        visited++
        walk(path.join(absDir, ent.name), relDir ? `${relDir}/${ent.name}` : ent.name)
      } else if (ent.isFile()) {
        if (SKIP_DIRS.has(ent.name)) continue
        visited++
        const rel = relDir ? `${relDir}/${ent.name}` : ent.name
        if (isDocCandidate(rel)) {
          allDocPaths.push(rel)
          if (!linkedPaths.has(rel)) docs.push(rel)
        } else if (!linkedPaths.has(rel) && isTestCandidate(rel)) {
          tests.push(rel)
        }
      }
    }
  }

  walk(root, '')
  docs.sort((a, b) => docPriority(a) - docPriority(b) || a.localeCompare(b))
  tests.sort((a, b) => a.localeCompare(b))
  return {
    unlinkedDocs: docs.slice(0, limit),
    unlinkedTests: tests.slice(0, limit),
    sdd: detectSddPresets(allDocPaths),
  }
}

export async function runDoctor(args: RunDoctorArgs = {}): Promise<DoctorReport> {
  const scopeRaw = args.scope ?? 'local'
  if (scopeRaw !== 'global' && scopeRaw !== 'local') fail('usage', 'Expected --scope global or local')
  const scope: InstallScope = scopeRaw
  const root = path.resolve(args.root ?? '.')
  const homeDir = args.homeDir ?? process.env.KANKEI_HOME ?? os.homedir()
  const platform = args.platform ?? process.platform
  const env: InstallEnv = {
    homeDir,
    cwd: root,
    platform,
    command: resolveCommandSpec(undefined, platform),
  }

  const ws = new Workspace(root)
  const linkbaseFiles = listLinkbaseFiles(ws).map((p) => path.relative(root, p).split(path.sep).join('/'))
  const initialized = linkbaseFiles.length > 0
  const hasIndex = ws.hasIndex()
  const hasConfig = fs.existsSync(path.join(root, 'kankei.config.json'))
  const hasKankeiIgnore = fs.existsSync(path.join(root, '.kankeiignore'))
  const gitignoreStatus = checkGitignore(root)

  const issues: string[] = []
  const nextSteps: string[] = []
  const linkedPaths = new Set<string>()
  const linksSummary = {
    total: 0,
    active: 0,
    review: 0,
    retired: 0,
    byOwner: { human: 0, agent: 0, capture: 0 },
  }
  const drift: DoctorReport['workspace']['drift'] = {
    checked: false,
    clean: true,
    pendingAnchors: 0,
    pendingLinks: 0,
    diagnostics: 0,
  }

  if (hasConfig) {
    try {
      ws.config()
    } catch (e: any) {
      issues.push('Invalid kankei.config.json: ' + (e?.message ?? String(e)))
    }
  }

  if (initialized) {
    try {
      const hydrated = hydrateGraph(ws, empty(), true)
      const durableLinks = hydrated.links.filter(durable)
      const pinned = new Set(durableLinks.flatMap((l) => [l.source, l.target]))
      for (const a of hydrated.anchors) {
        if (pinned.has(a.id)) linkedPaths.add(a.path)
      }
      linksSummary.total = durableLinks.length
      for (const l of durableLinks) {
        if (l.status === 'active') linksSummary.active++
        else if (l.status === 'review') linksSummary.review++
        else if (l.status === 'retired') linksSummary.retired++
        if (l.owner === 'human' || l.owner === 'agent' || l.owner === 'capture') {
          linksSummary.byOwner[l.owner]++
        }
      }
      const g = await reconcileWorkspace(ws, { fast: true })
      const s = stats(g)
      drift.checked = true
      drift.pendingAnchors = s.pendingAnchors
      drift.pendingLinks = s.pendingLinks
      drift.diagnostics = s.diagnostics
      drift.clean = s.pendingAnchors === 0 && s.pendingLinks === 0
      if (!drift.clean) {
        issues.push(
          `Workspace has pending drift (${s.pendingAnchors} anchor(s), ${s.pendingLinks} relation(s), ${s.diagnostics} diagnostic(s)).`,
        )
        nextSteps.push('kankei index && kankei review   # Inspect and resolve pending drift')
      }
    } catch (e: any) {
      drift.checked = true
      drift.clean = false
      drift.error = e?.message ?? String(e)
      issues.push('Failed to reconcile linkbase: ' + drift.error)
    }
  } else {
    nextSteps.push('kankei init                     # Create .kankei/links.json and .kankei/.gitignore')
  }

  if (gitignoreStatus === 'ignores-linkbase') {
    issues.push('.gitignore ignores .kankei/ — committed .kankei/links.json will not be tracked in Git.')
    nextSteps.push('Remove .kankei/ from root .gitignore and run `kankei init` (local cache is ignored via .kankei/.gitignore)')
  } else if (initialized && (gitignoreStatus === 'missing-index-ignore' || gitignoreStatus === 'missing')) {
    nextSteps.push('Run `kankei init` to create .kankei/.gitignore (ignoring .kankei/cache/)')
  }

  const targets = inspectAllTargets(scope, env)
  for (const t of targets) {
    if (t.error) issues.push(`${t.displayName}: ${t.error}`)
  }

  const unconfiguredInstalledAgents = targets.filter(
    (t) => t.id !== 'git' && t.installed && (!t.hook || (t.mcp !== null && !t.mcp)),
  )
  if (unconfiguredInstalledAgents.length) {
    nextSteps.push(
      `kankei install --target ${unconfiguredInstalledAgents.map((t) => t.id).join(',')} --scope ${scope}   # Wire MCP, skill, and auto-check hook`,
    )
  }

  const scanned = findUnlinkedCandidates(root, linkedPaths)
  const suggestions = {
    unlinkedDocs: scanned.unlinkedDocs,
    unlinkedTests: scanned.unlinkedTests,
  }
  const sdd = scanned.sdd
  if (initialized && linksSummary.total === 0 && (suggestions.unlinkedDocs.length || suggestions.unlinkedTests.length)) {
    if (sdd.length) {
      nextSteps.push(
        'kankei discover --preset sdd    # Propose requirement-ID links for detected SDD specs (or ask your AI agent to run kankei-bootstrap)',
      )
    } else {
      nextSteps.push(
        'kankei discover                 # Propose a small starter set of high-signal links (or ask your AI agent to run kankei-bootstrap)',
      )
    }
  }

  return {
    version: TOOL_VERSION,
    scope,
    workspace: {
      root,
      initialized,
      linkbaseFiles,
      hasIndex,
      hasConfig,
      hasKankeiIgnore,
      gitignoreStatus,
      sdd,
      links: linksSummary,
      drift,
    },
    targets,
    suggestions,
    issues,
    nextSteps,
  }
}

export function formatDoctorReport(r: DoctorReport): string {
  const lines: string[] = [`Kankei Doctor (v${r.version}, scope: ${r.scope})`, '']
  const w = r.workspace

  lines.push('Workspace:')
  lines.push(`  Root:       ${w.root}`)
  lines.push(
    `  Linkbase:   ${w.initialized ? `${w.linkbaseFiles.join(', ')} (${w.links.total} durable: ${w.links.byOwner.human} human, ${w.links.byOwner.agent} agent, ${w.links.byOwner.capture} capture)` : 'not initialized (no .kankei/links.json)'}`,
  )
  if (w.initialized) {
    const status = w.drift.error
      ? `error (${w.drift.error})`
      : w.drift.clean
        ? 'clean (0 pending)'
        : `${w.drift.pendingAnchors} anchor(s), ${w.drift.pendingLinks} relation(s), ${w.drift.diagnostics} diagnostic(s) pending`
    lines.push(`  Drift:      ${status}`)
  }
  lines.push(
    `  Files:      .gitignore=${w.gitignoreStatus}, index=${w.hasIndex ? 'present' : 'absent'}, config=${w.hasConfig ? 'present' : 'none'}, .kankeiignore=${w.hasKankeiIgnore ? 'present' : 'none'}`,
  )
  if (w.sdd.length) {
    const summary = w.sdd
      .map((p) => `${p.displayName} (${p.specDir}: ${p.features.join(', ')})`)
      .join('; ')
    lines.push(`  SDD:        ${summary}`)
  }

  lines.push('', `Agents & Hooks (${r.scope}):`)
  const flag = (v: boolean | null) => (v === null ? 'n/a' : v ? 'yes' : 'no ')
  for (const t of r.targets) {
    const mark = t.installed ? '●' : '○'
    const err = t.error ? `  ! ${t.error}` : ''
    lines.push(
      `  ${mark} ${t.id.padEnd(11)} mcp=${flag(t.mcp)}  skill=${flag(t.skill)}  hook=${flag(t.hook)}${err}`,
    )
  }

  if (r.suggestions.unlinkedDocs.length || r.suggestions.unlinkedTests.length) {
    lines.push('', 'Unlinked High-Signal Candidates:')
    if (r.suggestions.unlinkedDocs.length) {
      lines.push(`  Docs (${r.suggestions.unlinkedDocs.length}):  ${r.suggestions.unlinkedDocs.join(', ')}`)
    }
    if (r.suggestions.unlinkedTests.length) {
      lines.push(`  Tests (${r.suggestions.unlinkedTests.length}): ${r.suggestions.unlinkedTests.join(', ')}`)
    }
  }

  if (r.issues.length) {
    lines.push('', 'Issues:')
    for (const issue of r.issues) lines.push(`  ! ${issue}`)
  }

  if (r.nextSteps.length) {
    lines.push('', 'Next Steps:')
    for (const step of r.nextSteps) lines.push(`  - ${step}`)
  }

  return lines.join('\n')
}
