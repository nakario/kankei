import { parseArgs } from 'node:util'
import { Workspace, readGraph } from './storage'
import { DurableOwner, Graph, Anchor, Link, TOOL_VERSION, VERSION, fail, stats } from './model'
import {
  accept,
  createLink,
  decide,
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
import { serve } from './rpc'
import { serveMcp } from './mcp'
import { suggest } from './suggest'
import { indexWorkspace, reconcileWorkspace } from './relocate'
import { initLinkbase, writeLinkbase } from './linkbase'
import { renderMarkdownReport } from './report'

const help = `Stayline ${TOOL_VERSION} (IFLP ${VERSION}) — Keep code, specs, and tests from drifting

Core workflow:
  stayline init                          Initialize .iflp/links.json, .gitignore & index
  stayline check [--strict] [--format text|json|markdown] [--no-sync]
                                         Detect link/spec drift against current files
  stayline sync                          Flush cleanly relocated durable links to .iflp/links.json
  stayline mcp                           Start MCP stdio server for AI coding agents
  stayline index [--strict]              Build or refresh local .iflp/index.json cache
  stayline status                        Summarize the saved graph

Link & review workflow:
  stayline anchors [query] [--kind K] [--path FILE]
  stayline links [ID|LOCATOR] [--in|--out] [--rel RELATION]
  stayline link FROM RELATION TO [--owner human|agent] [--note TEXT] [--evidence TEXT] [--by NAME] [--shard NAME]
  stayline unlink LINK_ID                Remove a durable link
  stayline review                        List pending anchors and relations
  stayline accept ID TOKEN NUMBER        Accept candidate 1, 2, ...
  stayline rebind ID TOKEN LOCATOR       Select a replacement span explicitly
  stayline confirm LINK_ID TOKEN [--note TEXT] [--by NAME]
  stayline retire LINK_ID TOKEN [--note TEXT] [--by NAME]

Exchange & integrations:
  stayline export [--all]                Output portable IFLP JSON to stdout
  stayline import FILE                   Import curated IFLP JSON and sync .iflp/links.json
  stayline suggest ID --model NAME       Ask local Ollama for relocation candidates
  stayline lsp                           Read-only LSP over stdio (Content-Length)
  stayline capture FILE LINE:COL -- SERVER [ARGS...]
  stayline serve                         IFLP JSON-RPC 2.0 over stdio (ndjson)

LOCATOR = anchor ID, path, path::unique quote, path::L10-L20, path::#heading,
          path::bytes=START,END, or image.png::xywh=X,Y,W,H. Quote arguments in your shell.
Options: --root DIR   --json   --help   --version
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
      all: { type: 'boolean' },
      model: { type: 'string' },
      format: { type: 'string' },
      'no-sync': { type: 'boolean' },
      owner: { type: 'string' },
      note: { type: 'string' },
      evidence: { type: 'string' },
      by: { type: 'string' },
      shard: { type: 'string' },
    },
  })
  if (v.version) return console.log(TOOL_VERSION)
  if (!cmd || cmd === 'help' || v.help) return console.log(help)
  const ws = new Workspace(v.root ?? '.')
  const show = (data: unknown, plain?: () => string) =>
    console.log(v.json || !plain ? JSON.stringify(data, null, 2) : plain())
  const arity = (n: number, max = n) => {
    if (args.length < n || args.length > max) fail('usage', 'See stayline --help for ' + cmd)
  }
  const [first, second, third] = args
  const summarize = (g: Graph) => {
    const s = stats(g)
    if (v.strict && (s.pendingAnchors || s.pendingLinks || s.diagnostics)) process.exitCode = 2
    if (v.format === 'markdown') {
      process.stdout.write(renderMarkdownReport(g))
      return
    }
    const asJson = v.json || v.format === 'json'
    const payload = { ...s, drifted: !!(s.pendingAnchors || s.pendingLinks || s.diagnostics), issues: g.diagnostics }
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
      const g = await indexWorkspace(ws)
      const s = stats(g)
      return show({ ...initResult, ...s }, () =>
        [
          'Initialized Stayline (IFLP ' + VERSION + ') in ' + ws.root,
          initResult.createdLinksFile
            ? '  + Created .iflp/links.json (commit this file to Git)'
            : '  · Using existing linkbase in .iflp/',
          initResult.gitignoreUpdated
            ? '  + Updated .gitignore to ignore local cache (.iflp/index.json)'
            : '  · .gitignore unchanged',
          '  · Indexed ' + s.files + ' files, ' + s.anchors + ' anchors, ' + s.links + ' active links',
          '',
          'Next steps:',
          '  stayline link "docs/spec.md::unique quote" explains "src/app.ts::fnName" --note "why"',
          '  stayline check --strict',
          '  stayline mcp   # Connect to Claude Code, Cursor, Codex, or Antigravity via MCP',
        ].join('\n'),
      )
    }
    case 'mcp':
      arity(0)
      return serveMcp(ws)
    case 'sync':
      arity(0)
      return summarize(await indexWorkspace(ws, { syncLinkbase: true }))
    case 'lsp':
      arity(0)
      return serveLsp(ws)
    case 'capture': {
      const delimiter = process.argv.indexOf('--')
      if (delimiter < 0 || args.length < 3 || process.argv.length - delimiter - 1 !== args.length - 2)
        fail('usage', 'Specify a trusted executable after --')
      const captured = await capture(ws, first, second, args.slice(2))
      writeLinkbase(ws, ws.load())
      return show(captured)
    }
    case 'serve':
      arity(0)
      return serve(ws)
    case 'index':
      arity(0)
      return summarize(await indexWorkspace(ws))
    case 'check': {
      arity(0)
      if (v.format && !['text', 'json', 'markdown'].includes(v.format))
        fail('usage', 'Expected --format text, json, or markdown')
      if (v['no-sync']) {
        const g = ws.load()
        validateWorkspace(ws, g)
        return summarize(g)
      }
      const g = await reconcileWorkspace(ws)
      return summarize(g)
    }
    case 'status': {
      arity(0)
      return summarize(ws.load())
    }
    case 'anchors': {
      arity(0, 1)
      const list = ws
        .load()
        .anchors.filter(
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
      const g = ws.load(),
        byId = new Map(g.anchors.map((a) => [a.id, a]))
      if (first) {
        const list = related(ws, g, resolveLocator(ws, g, first), v.in ? 'in' : v.out ? 'out' : 'both', v.rel)
        return show(list, () => list.map((x) => renderLink(x.link, byId)).join('\n'))
      }
      const list = g.links.filter((l) => !v.rel || l.rel === v.rel)
      return show(list, () => list.map((l) => renderLink(l, byId)).join('\n'))
    }
    case 'link': {
      arity(3)
      if (!ws.hasIndex()) await indexWorkspace(ws)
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
      const removed = await ws.update((g) => remove(g, first))
      writeLinkbase(ws, ws.load())
      return show(removed)
    }
    case 'review': {
      arity(0)
      const g = ws.load(),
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
                      (c.binding.kind === 'text' ? c.binding.exact : JSON.stringify(c.binding)) +
                      ' (' +
                      c.reason +
                      ')',
                  )
                  .join(''),
            ),
            ...r.links.map(({ link, token }) => renderLink(link, map) + '  token ' + token),
          ].join('\n') || 'No pending reviews.',
      )
    }
    case 'accept':
    case 'rebind': {
      arity(3)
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
      const g = ws.load()
      return show(v.all ? g : portable(g))
    }
    case 'import': {
      arity(1)
      if (!ws.hasIndex()) await indexWorkspace(ws)
      const result = await ws.update((g) => merge(ws, g, readGraph(first)))
      writeLinkbase(ws, ws.load())
      return show(result)
    }
    default:
      fail('usage', 'Unknown command. See stayline --help.')
  }
}

main().catch((e) => {
  const error = { code: e.code ?? 'error', message: e.message }
  console.error(process.argv.includes('--json') ? JSON.stringify(error) : error.code + ': ' + error.message)
  process.exitCode = 1
})
