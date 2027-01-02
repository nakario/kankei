import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { Workspace, readGraph } from './storage'
import { DurableOwner, Graph, Anchor, Link, TOOL_VERSION, VERSION, fail, isCaptureOrSyntax, stats } from './model'
import {
  accept,
  createLink,
  decide,
  endpoint,
  locate,
  merge,
  portable,
  related,
  remove,
  resolveLocator,
  review,
  validateWorkspace,
} from './actions'
import { capture, serveLsp } from './lsp'
import { captureScip } from './scip'
import { serve } from './rpc'
import { serveMcp } from './mcp'
import { runHookCommand } from './hook'
import { formatInstallReport, runInstall, runUninstall } from './install'
import { formatDoctorReport, runDoctor } from './doctor'
import { discoverLinkCandidates, formatDiscoverReport } from './discover'
import { SddPreset, isSddPreset } from './sdd'
import { suggest } from './suggest'
import { ensureSyncedIndex, indexWorkspace, reconcileWorkspace } from './relocate'
import { initLinkbase, resolveWorkspaceRoot, writeLinkbase } from './linkbase'
import { renderMarkdownReport } from './report'
import { startWebServer } from './web'
import {
  CoverageGranularity,
  CoverageUnitStatus,
  clearCoverageAnnotations,
  computeCoverage,
  formatCoverageMarkdown,
  formatCoverageText,
  initDenseCoverageStore,
  renderCoverageBadgeJson,
  renderCoverageBadgeSvg,
  upsertCoverageAnnotations,
} from './coverage'

const help = `Kankei ${TOOL_VERSION} (format ${VERSION}) — Keep code, specs, and tests from drifting

Core workflow:
  kankei init [--dense]                Initialize .kankei/ (links.json, .gitignore & index; --dense enables segment coverage mode)
  kankei discover [--limit N] [--min-score S] [--path DIR] [--preset sdd|spec-kit|kiro|openspec] [--no-git] [--apply] [--shard NAME]
                                       Discover high-signal starter (or next expansion) doc↔code link candidates
  kankei coverage [PATH] [--granularity segment|block] [--status all|uncovered|needs-human|exempt|covered]
                  [--format text|json|markdown] [--badge FILE.svg] [--badge-json FILE.json] [--label TEXT] [--min-coverage N] [--limit N] [--audit] [--strict]
                                       Measure segment-level link coverage across docs (Markdown/RST/AsciiDoc/HTML/JSX/TSX) and optionally audit semantic gaps
  kankei exempt LOCATOR --reason TEXT [--owner agent|human]
                                       Mark a non-claim segment as intentionally exempt in .kankei/coverage.json
  kankei escalate LOCATOR --reason TEXT [--hint TEXT] [--owner agent|human]
                                       Mark an unresolved segment as needing a human hint in .kankei/coverage.json
  kankei coverage-clear [ID] [--prune] Remove coverage annotation(s) or prune stale ones after edits
  kankei install [--target LIST] [--scope global|local] [--hook stop|post-tool|both|none] [--git-hook] [--yes]
                                       Configure MCP, skill, and auto-check hooks for AI coding agents
  kankei uninstall [--target LIST] [--scope global|local] [--git-hook]
                                       Remove Kankei MCP, skill, and hook entries from agents
  kankei doctor [--scope global|local] [--json]
                                       Diagnose workspace health, agent setup, and unlinked docs/tests
  kankei check [--strict] [--fast] [--format text|json|markdown] [--no-sync] [--adapters-file FILE] [--no-adapters]
                                       Detect link/spec drift against current files
  kankei sync [--adapters-file FILE] [--no-adapters]
                                       Flush cleanly relocated durable links to .kankei/links.json
  kankei view [--port PORT] [--host 127.0.0.1]
                                       Start local web viewer to browse, traverse, and review links
  kankei mcp                           Start MCP stdio server for AI coding agents
  kankei hook [--agent NAME] [--event stop|post-tool]
                                       Agent lifecycle hook runner (reads event JSON on stdin)
  kankei index [--strict] [--adapters-file FILE] [--no-adapters] [-- ADAPTER_CMD [ARGS...]]
                                       Build or refresh local .kankei/cache/index.json
  kankei status                        Summarize the saved graph

Link & review workflow:
  kankei anchors [query] [--kind K] [--path FILE]
  kankei links [ID|LOCATOR] [--in|--out] [--rel RELATION] [--all]
  kankei link FROM RELATION TO [--owner human|agent] [--note TEXT] [--evidence TEXT] [--by NAME] [--shard NAME]
  kankei unlink LINK_ID                Remove a durable link
  kankei review                        List pending anchors and relations
  kankei accept ID TOKEN NUMBER        Accept candidate 1, 2, ...
  kankei rebind ID TOKEN LOCATOR       Select a replacement span explicitly
  kankei confirm LINK_ID TOKEN [--note TEXT] [--by NAME]
  kankei retire LINK_ID TOKEN [--note TEXT] [--by NAME]

Exchange & integrations:
  kankei export [--all]                Output portable Kankei JSON to stdout
  kankei import FILE                   Import curated Kankei JSON and sync .kankei/links.json
  kankei suggest ID --model NAME       Ask local Ollama for relocation candidates
  kankei lsp                           Read-only LSP over stdio (Content-Length)
  kankei capture FILE LINE:COL [--language-id ID] [--shard NAME] -- SERVER [ARGS...]
  kankei capture --scip INDEX.scip [--file PATH] [--symbol TEXT] [--include-same-file] [--max-links N] [--shard NAME]
  kankei serve                         Kankei JSON-RPC 2.0 over stdio (ndjson)

LOCATOR = anchor ID, path (file content), path::path (file existence), dir/ (directory),
          path::unique quote, path::L10-L20, path::#heading, path::req=FR-001 (or path::FR-001),
          path::bytes=START,END, or image.png::xywh=X,Y,W,H. Quote arguments in your shell.
Options: --root DIR   --json   --help   --version
Install options: --target auto|all|claude,codex,cursor,gemini,antigravity,git
                 --scope global|local   --hook stop|post-tool|both|none
                 --git-hook   --no-skill   --no-permissions   --command CMD
                 --print-config TARGET   --yes
`

const desc = (a: Anchor) =>
  a.path +
  (a.binding.kind === 'text' ? ' [' + a.binding.start + ',' + a.binding.end + ')' : '') +
  ' ' +
  a.label

const renderLink = (link: Link, byId: Map<string, Anchor>) =>
  link.id +
  ' ' +
  desc(byId.get(link.source)!) +
  ' --' +
  link.rel +
  '--> ' +
  desc(byId.get(link.target)!) +
  ' (' +
  link.owner +
  ', ' +
  link.status +
  (link.reviewedBy ? ', by ' + link.reviewedBy : '') +
  ')' +
  (link.note ? ' — ' + link.note : '')

async function main() {
  const {
    values: v,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      kind: { type: 'string' },
      path: { type: 'string' },
      in: { type: 'boolean' },
      out: { type: 'boolean' },
      rel: { type: 'string' },
      strict: { type: 'boolean' },
      fast: { type: 'boolean' },
      all: { type: 'boolean' },
      model: { type: 'string' },
      format: { type: 'string' },
      'no-sync': { type: 'boolean' },
      owner: { type: 'string' },
      note: { type: 'string' },
      evidence: { type: 'string' },
      by: { type: 'string' },
      shard: { type: 'string' },
      target: { type: 'string' },
      scope: { type: 'string' },
      hook: { type: 'string' },
      'git-hook': { type: 'boolean' },
      'no-skill': { type: 'boolean' },
      'no-permissions': { type: 'boolean' },
      command: { type: 'string' },
      'print-config': { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      agent: { type: 'string' },
      event: { type: 'string' },
      limit: { type: 'string' },
      'min-score': { type: 'string' },
      preset: { type: 'string' },
      'no-git': { type: 'boolean' },
      apply: { type: 'boolean' },
      'include-existing': { type: 'boolean' },
      port: { type: 'string' },
      host: { type: 'string' },
      scip: { type: 'string' },
      file: { type: 'string' },
      symbol: { type: 'string' },
      'include-same-file': { type: 'boolean' },
      'max-links': { type: 'string' },
      dense: { type: 'boolean' },
      granularity: { type: 'string' },
      status: { type: 'string' },
      badge: { type: 'string' },
      'badge-json': { type: 'string' },
      label: { type: 'string' },
      'min-coverage': { type: 'string' },
      reason: { type: 'string' },
      hint: { type: 'string' },
      prune: { type: 'boolean' },
      audit: { type: 'boolean' },
      'adapters-file': { type: 'string' },
      'no-adapters': { type: 'boolean' },
      'language-id': { type: 'string' },
    },
  })
  if (v.version) return console.log(TOOL_VERSION)
  if (!cmd || cmd === 'help' || v.help) return console.log(help)
  const show = (data: unknown, plain?: () => string) =>
    console.log(v.json || !plain ? JSON.stringify(data, null, 2) : plain())
  const arity = (n: number, max = n) => {
    if (args.length < n || args.length > max) fail('usage', 'See kankei --help for ' + cmd)
  }

  if (cmd === 'hook') {
    arity(0)
    return runHookCommand({ agent: v.agent, event: v.event, root: v.root })
  }
  if (cmd === 'install') {
    arity(0)
    const res = await runInstall({
      target: v.target,
      scope: v.scope,
      hook: v.hook,
      gitHook: v['git-hook'],
      skill: !v['no-skill'],
      permissions: !v['no-permissions'],
      command: v.command,
      printConfig: v['print-config'],
      yes: v.yes,
      json: v.json,
      root: v.root,
    })
    if ('printed' in res && typeof res.printed === 'string') {
      process.stdout.write(res.printed)
      return
    }
    return show(res, () => formatInstallReport('install', res))
  }
  if (cmd === 'uninstall') {
    arity(0)
    const res = runUninstall({
      target: v.target,
      scope: v.scope,
      gitHook: v['git-hook'],
      command: v.command,
      root: v.root,
    })
    return show(res, () => formatInstallReport('uninstall', res))
  }
  if (cmd === 'doctor') {
    arity(0)
    const res = await runDoctor({ scope: v.scope, root: v.root })
    return show(res, () => formatDoctorReport(res))
  }
  if (cmd === 'mcp') {
    arity(0)
    const hasExplicitRoot = typeof v.root === 'string' && v.root.length > 0
    const root = hasExplicitRoot ? v.root! : resolveWorkspaceRoot(process.cwd())
    return serveMcp(new Workspace(root), { fixedRoot: hasExplicitRoot })
  }

  const ws = new Workspace(v.root ?? '.')
  const [first, second, third] = args
  const summarize = (g: Graph) => {
    const s = stats(g)
    const drifted = !!(s.pendingAnchors || s.pendingLinks)
    if (v.strict && drifted) process.exitCode = 2
    if (v.format === 'markdown') {
      process.stdout.write(renderMarkdownReport(g))
      return
    }
    const asJson = v.json || v.format === 'json'
    const payload = { ...s, drifted, issues: g.diagnostics }
    if (asJson) return console.log(JSON.stringify(payload, null, 2))
    console.log(
      s.files +
        ' files · ' +
        s.anchors +
        ' anchors · ' +
        s.links +
        ' active links · ' +
        s.pendingAnchors +
        ' anchors and ' +
        s.pendingLinks +
        ' relations pending' +
        g.diagnostics.map((d) => '\n! ' + d.path + ' ' + d.message).join(''),
    )
  }

  switch (cmd) {
    case 'init': {
      arity(0)
      const initResult = initLinkbase(ws)
      const denseResult = v.dense ? initDenseCoverageStore(ws) : undefined
      const g = await indexWorkspace(ws)
      const s = stats(g)
      return show({ ...initResult, ...(denseResult ? { dense: denseResult } : {}), ...s }, () =>
        [
          'Initialized Kankei (' + VERSION + ') in ' + ws.root,
          initResult.createdLinksFile
            ? '  + Created .kankei/links.json (commit this file to Git)'
            : '  · Using existing linkbase in .kankei/',
          ...(denseResult
            ? [
                denseResult.created
                  ? '  + Created .kankei/coverage.json (dense mode enabled; commit this file to Git)'
                  : '  · Enabled dense mode in .kankei/coverage.json',
              ]
            : []),
          initResult.gitignoreUpdated
            ? '  + Updated .kankei/.gitignore to ignore local cache (.kankei/cache/)'
            : '  · .kankei/.gitignore unchanged',
          '  · Indexed ' + s.files + ' files, ' + s.anchors + ' anchors, ' + s.links + ' active links',
          '',
          'Next steps:',
          denseResult
            ? '  kankei coverage  # Inspect segment-level doc coverage and uncovered claims (use kankei-dense skill with an AI agent)'
            : '  kankei discover  # Propose a small starter set of high-signal doc↔code links (AI agent review recommended)',
          '  kankei install   # Wire MCP, skill, and auto-check Stop hook into your AI coding agents',
          '  kankei link "docs/spec.md::unique quote" explains "src/app.ts::fnName" --note "why"',
          '  kankei check --strict',
        ].join('\n'),
      )
    }
    case 'coverage': {
      arity(0, 1)
      if (v.format && !['text', 'json', 'markdown'].includes(v.format))
        fail('usage', 'Expected --format text, json, or markdown')
      const granularity = (v.granularity ?? 'segment') as CoverageGranularity
      if (granularity !== 'segment' && granularity !== 'block')
        fail('usage', 'Expected --granularity segment or block')
      const status = (v.status ?? 'all') as CoverageUnitStatus | 'all'
      if (!['all', 'covered', 'uncovered', 'needs-human', 'exempt'].includes(status))
        fail('usage', 'Expected --status all, covered, uncovered, needs-human, or exempt')
      const limit = v.limit !== undefined ? Number(v.limit) : undefined
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
        fail('usage', 'Expected --limit to be a positive integer')
      const minCoverage = v['min-coverage'] !== undefined ? Number(v['min-coverage']) : undefined
      if (minCoverage !== undefined && (!Number.isFinite(minCoverage) || minCoverage < 0 || minCoverage > 100))
        fail('usage', 'Expected --min-coverage to be a number between 0 and 100')

      const g = await ensureSyncedIndex(ws)
      const report = computeCoverage(ws, g, {
        path: first ?? v.path,
        granularity,
        status,
        limit,
        audit: !!v.audit,
      })

      if (v.badge) {
        const outFile = path.resolve(ws.root, v.badge)
        fs.mkdirSync(path.dirname(outFile), { recursive: true })
        fs.writeFileSync(outFile, renderCoverageBadgeSvg(report, v.label))
      }
      if (v['badge-json']) {
        const outFile = path.resolve(ws.root, v['badge-json'])
        fs.mkdirSync(path.dirname(outFile), { recursive: true })
        fs.writeFileSync(outFile, JSON.stringify(renderCoverageBadgeJson(report, v.label), null, 2) + '\n')
      }
      if (
        (minCoverage !== undefined && report.summary.coveragePercent < minCoverage) ||
        (v.strict && v.audit && report.audit && report.audit.summary.warnings > 0)
      ) {
        process.exitCode = 2
      }
      if (v.format === 'markdown') {
        process.stdout.write(formatCoverageMarkdown(report))
        return
      }
      if (v.json || v.format === 'json') {
        return console.log(JSON.stringify(report, null, 2))
      }
      return console.log(formatCoverageText(report))
    }
    case 'exempt':
    case 'escalate': {
      arity(1)
      if (!v.reason || !v.reason.trim()) fail('usage', `Expected --reason TEXT for kankei ${cmd}`)
      const g = await ensureSyncedIndex(ws)
      const resolved = endpoint(ws, g, locate(ws, g, first))
      if (resolved.binding.kind !== 'text') fail('badSelector', 'Coverage annotations require a text span locator')
      const owner = v.owner === 'human' ? 'human' : 'agent'
      const result = upsertCoverageAnnotations(ws, [
        {
          path: resolved.path,
          binding: resolved.binding,
          status: cmd === 'exempt' ? 'exempt' : 'needs-human',
          reason: v.reason,
          hint: v.hint,
          owner,
        },
      ])
      return show(result, () =>
        result.saved
          .map((a) => `${a.id} [${a.status}] ${a.path} [${a.binding.start},${a.binding.end}) — ${a.reason}`)
          .join('\n'),
      )
    }
    case 'coverage-clear': {
      arity(0, 1)
      if (!first && !v.prune) fail('usage', 'Specify an annotation ID or --prune')
      const g = await ensureSyncedIndex(ws)
      const result = clearCoverageAnnotations(ws, g, {
        ids: first ? [first] : [],
        pruneStale: !!v.prune,
      })
      return show(result, () => `Removed ${result.removed.length} coverage annotation(s); ${result.remaining} remaining.`)
    }
    case 'discover': {
      arity(0)
      const limit = v.limit !== undefined ? Number(v.limit) : undefined
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50))
        fail('usage', 'Expected --limit to be an integer between 1 and 50')
      const minScore = v['min-score'] !== undefined ? Number(v['min-score']) : undefined
      if (minScore !== undefined && (!Number.isFinite(minScore) || minScore < 0))
        fail('usage', 'Expected --min-score to be a non-negative number')
      let preset: SddPreset | undefined
      if (v.preset !== undefined) {
        if (!isSddPreset(v.preset))
          fail('usage', 'Expected --preset to be one of: sdd, spec-kit, kiro, openspec')
        preset = v.preset
      }
      const report = await discoverLinkCandidates(ws, {
        limit,
        minScore,
        pathPrefix: v.path,
        preset,
        useGit: !v['no-git'],
        includeExisting: !!v['include-existing'],
      })
      if (v.apply) {
        initLinkbase(ws)
        const owner: DurableOwner = (v.owner as DurableOwner) ?? 'human'
        const created: Link[] = []
        for (const c of report.candidates) {
          const l = await ws.update((g) =>
            createLink(ws, g, locate(ws, g, c.from), locate(ws, g, c.to), c.rel, owner, {
              note: c.suggestedNote,
              evidence: c.reasons.join('; '),
              reviewedBy: v.by,
            }),
          )
          writeLinkbase(ws, ws.load(), { shard: v.shard, linkId: l.id })
          created.push(l)
        }
        return show({ ...report, applied: created.length, links: created }, () =>
          formatDiscoverReport(report, { applied: created.length }),
        )
      }
      return show(report, () => formatDiscoverReport(report))
    }
    case 'view':
    case 'ui': {
      arity(0)
      const port = v.port !== undefined ? Number(v.port) : undefined
      if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535))
        fail('usage', 'Expected --port to be an integer between 0 and 65535')
      const running = await startWebServer(ws, { host: v.host, port })
      console.log(`Kankei viewer running at ${running.url} (Ctrl+C to stop)`)
      await new Promise<void>((resolve) => {
        const shutdown = () => {
          running.close().finally(resolve)
        }
        process.once('SIGINT', shutdown)
        process.once('SIGTERM', shutdown)
      })
      return
    }
    case 'sync':
      arity(0)
      return summarize(
        await indexWorkspace(ws, {
          syncLinkbase: true,
          adaptersFile: v['adapters-file'],
          noAdapters: !!v['no-adapters'],
        }),
      )
    case 'lsp':
      arity(0)
      return serveLsp(ws)
    case 'capture': {
      if (v.scip !== undefined) {
        arity(0)
        const maxLinks = v['max-links'] !== undefined ? Number(v['max-links']) : undefined
        if (maxLinks !== undefined && (!Number.isInteger(maxLinks) || maxLinks < 1))
          fail('usage', 'Expected --max-links to be a positive integer')
        const captured = await captureScip(ws, v.scip, {
          file: v.file,
          symbol: v.symbol,
          includeSameFile: !!v['include-same-file'],
          maxLinks,
        })
        writeLinkbase(ws, ws.load(), { shard: v.shard, linkIds: captured.links.map((l) => l.id) })
        return show(captured)
      }
      const delimiter = process.argv.indexOf('--')
      if (delimiter < 0 || args.length < 3 || process.argv.length - delimiter - 1 !== args.length - 2)
        fail('usage', 'Specify --scip FILE or a trusted executable after --')
      const captured = await capture(ws, first, second, args.slice(2), {
        languageId: v['language-id'],
      })
      writeLinkbase(ws, ws.load(), { shard: v.shard, linkIds: captured.links.map((l) => l.id) })
      return show(captured)
    }
    case 'serve':
      arity(0)
      return serve(ws)
    case 'index': {
      const delimiter = process.argv.indexOf('--')
      let cliAdapters: { name: string; command: string[] }[] | undefined
      if (delimiter >= 0) {
        const trailing = process.argv.slice(delimiter + 1)
        if (!trailing.length || trailing.length !== args.length)
          fail('usage', 'index [--strict] [--adapters-file FILE] [--no-adapters] [-- ADAPTER_CMD [ARGS...]]')
        cliAdapters = [{ name: 'cli', command: trailing }]
      } else {
        arity(0)
      }
      return summarize(
        await indexWorkspace(ws, {
          adaptersFile: v['adapters-file'],
          noAdapters: !!v['no-adapters'],
          ...(cliAdapters ? { adapters: cliAdapters } : {}),
        }),
      )
    }
    case 'check': {
      arity(0)
      if (v.format && !['text', 'json', 'markdown'].includes(v.format))
        fail('usage', 'Expected --format text, json, or markdown')
      if (v['no-sync']) {
        const g = ws.load()
        validateWorkspace(ws, g)
        return summarize(g)
      }
      const g = await reconcileWorkspace(ws, {
        fast: !!v.fast,
        adaptersFile: v['adapters-file'],
        noAdapters: !!v['no-adapters'],
      })
      return summarize(g)
    }
    case 'status': {
      arity(0)
      return summarize(ws.hasIndex() ? await ensureSyncedIndex(ws) : ws.load())
    }
    case 'anchors': {
      arity(0, 1)
      const g = ws.hasIndex() ? await ensureSyncedIndex(ws) : ws.load()
      const list = g.anchors.filter(
        (a) =>
          (!first || a.label.toLowerCase().includes(first.toLowerCase())) &&
          (!v.kind || a.kind === v.kind) &&
          (!v.path || a.path === v.path),
      )
      return show(list, () => list.map((a) => [a.id, a.status, a.kind, desc(a)].join(' ')).join('\n'))
    }
    case 'links': {
      arity(0, 1)
      if ((v.in && v.out) || (!first && (v.in || v.out))) fail('usage', '--in or --out requires one anchor')
      const g = ws.hasIndex() ? await ensureSyncedIndex(ws) : ws.load(),
        byId = new Map(g.anchors.map((a) => [a.id, a]))
      const keep = (l: Link) => !!v.all || !isCaptureOrSyntax(l)
      if (first) {
        const list = related(ws, g, resolveLocator(ws, g, first), v.in ? 'in' : v.out ? 'out' : 'both', v.rel).filter(
          (x) => keep(x.link),
        )
        return show(list, () => list.map((x) => renderLink(x.link, byId)).join('\n'))
      }
      const list = g.links.filter((l) => keep(l) && (!v.rel || l.rel === v.rel))
      return show(list, () => list.map((l) => renderLink(l, byId)).join('\n'))
    }
    case 'link': {
      arity(3)
      await ensureSyncedIndex(ws)
      const owner: DurableOwner = (v.owner as DurableOwner) ?? 'human'
      const l = await ws.update((g) =>
        createLink(ws, g, locate(ws, g, first), locate(ws, g, third), second, owner, {
          note: v.note,
          evidence: v.evidence,
          reviewedBy: v.by,
        }),
      )
      writeLinkbase(ws, ws.load(), { shard: v.shard, linkId: l.id })
      return show(l, () => l.id + ' ' + l.rel + ' ' + l.source + ' ' + l.target)
    }
    case 'unlink': {
      arity(1)
      if (ws.hasIndex()) await ensureSyncedIndex(ws)
      const removed = await ws.update((g) => remove(g, first))
      writeLinkbase(ws, ws.load())
      return show(removed)
    }
    case 'review': {
      arity(0)
      const g = ws.hasIndex() ? await ensureSyncedIndex(ws) : ws.load(),
        r = review(g),
        map = new Map(g.anchors.map((a) => [a.id, a]))
      return show(
        r,
        () =>
          [
            ...r.anchors.map(
              ({ anchor: a, token }) =>
                a.id +
                ' ' +
                token +
                '  ' +
                desc(a) +
                '  ' +
                a.issue +
                (a.candidates ?? [])
                  .map(
                    (c, i) =>
                      '\n  ' +
                      (i + 1) +
                      ' ' +
                      (c.binding.kind === 'text'
                        ? c.binding.exact
                        : c.path
                          ? c.path + (c.binding.kind === 'directory' ? '/' : '')
                          : JSON.stringify(c.binding)) +
                      ' (' +
                      c.reason +
                      ')',
                  )
                  .join(''),
            ),
            ...r.links.map(({ link, token, siblings }) =>
              [
                renderLink(link, map) + '  token ' + token,
                ...siblings.map(
                  (s) =>
                    '  ↳ Also linked to ' +
                    s.shared.path +
                    ' (' +
                    s.shared.label +
                    '): ' +
                    s.peer.path +
                    ' (' +
                    s.peer.label +
                    ') [' +
                    s.link.rel +
                    ']',
                ),
              ].join('\n'),
            ),
          ].join('\n') || 'No pending reviews.',
      )
    }
    case 'accept':
    case 'rebind': {
      arity(3)
      if (ws.hasIndex()) await ensureSyncedIndex(ws)
      const updated = await ws.update((g) => {
        const to = cmd === 'accept' ? Number(third) - 1 : locate(ws, g, third)
        if (typeof to === 'string') fail('usage', 'Use a file locator for rebind')
        return accept(ws, g, first, second, to)
      })
      writeLinkbase(ws, ws.load())
      return show(updated)
    }
    case 'confirm':
    case 'retire': {
      arity(2)
      if (ws.hasIndex()) await ensureSyncedIndex(ws)
      const updated = await ws.update((g) =>
        decide(ws, g, first, second, cmd, { note: v.note, reviewedBy: v.by }),
      )
      writeLinkbase(ws, ws.load())
      return show(updated)
    }
    case 'suggest':
      arity(1)
      return show(await suggest(ws, first, v.model ?? ''))
    case 'export': {
      arity(0)
      const g = ws.hasIndex() ? await ensureSyncedIndex(ws) : ws.load()
      return show(v.all ? g : portable(g))
    }
    case 'import': {
      arity(1)
      await ensureSyncedIndex(ws)
      const result = await ws.update((g) => merge(ws, g, readGraph(first)))
      writeLinkbase(ws, ws.load())
      return show(result)
    }
    default:
      fail('usage', 'Unknown command. See kankei --help.')
  }
}

main().catch((e) => {
  const error = { code: e.code ?? 'error', message: e.message }
  console.error(process.argv.includes('--json') ? JSON.stringify(error) : error.code + ': ' + error.message)
  process.exitCode = 1
})
