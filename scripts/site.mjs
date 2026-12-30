import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { strict as assert } from 'node:assert'
import MarkdownIt from 'markdown-it'

const api = createRequire(import.meta.url)('../dist/core.cjs')
const out = 'artifacts/site'
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
for (const file of fs.readdirSync('site'))
  if (!file.endsWith('.tpl')) fs.copyFileSync('site/' + file, out + '/' + file)
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
for (const file of [
  `kankei-${version}.vsix`,
  `kankei-${version}.zip`,
  `kankei-cli-${version}.tgz`,
  'SHA256SUMS',
])
  fs.copyFileSync('artifacts/' + file, out + '/' + file)
for (const file of [
  'assets/mark.svg',
  'examples/shop/checkout.png',
  'examples/shop/shop.kankei',
  'schema/kankei.schema.json',
])
  fs.copyFileSync(file, path.join(out, path.basename(file)))

const temp = fs.mkdtempSync('artifacts/work-')
try {
  fs.cpSync('examples/shop', temp, { recursive: true, filter: (f) => path.basename(f) !== '.kankei' })
  const ws = new api.Workspace(temp)
  await api.indexWorkspace(ws)
  await ws.update((g) => api.merge(ws, g, api.readGraph(temp + '/shop.kankei')))
  const scenarios = {}
  function snapshot(key) {
    const graph = ws.load()
    api.validateWorkspace(ws, graph)
    const files = Object.fromEntries(
      graph.resources.map((r) => [
        r.path,
        r.format === 'png' ? null : fs.readFileSync(temp + '/' + r.path, 'utf8'),
      ]),
    )
    const manual = graph.links.find((l) => l.rel === 'explains')
    const anchors = Object.fromEntries(graph.anchors.map((a) => [a.id, a]))
    scenarios[key] = { files, anchors, links: graph.links, definition: manual.target, rule: manual.source }
    return graph
  }
  const base = snapshot('base')
  assert.equal(base.links.length, 8)
  for (const file of ['pricing.py', 'server.py']) {
    const p = temp + '/' + file
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('amount', 'order_amount'))
  }
  await api.indexWorkspace(ws)
  const renamed = snapshot('renamed')
  assert.equal(scenarios.renamed.definition, scenarios.base.definition)
  assert.deepEqual(renamed.links.map((l) => l.id).sort(), base.links.map((l) => l.id).sort())
  fs.writeFileSync(
    temp + '/guide.md',
    fs
      .readFileSync(temp + '/guide.md', 'utf8')
      .replace('The total includes shipping.', 'Shipping is billed separately.'),
  )
  await api.indexWorkspace(ws)
  const changed = snapshot('changed')
  const r = api.review(changed).anchors[0]
  assert.equal(r.anchor.candidates[0].binding.exact, 'Shipping is billed separately.')
  await ws.update((g) => api.accept(ws, g, r.anchor.id, r.token, 0))
  const accepted = snapshot('accepted')
  const decision = api.review(accepted).links.find((x) => x.link.rel === 'explains')
  assert(decision)
  await ws.update((g) => api.decide(ws, g, decision.link.id, decision.token, 'retire'))
  snapshot('retired')
  fs.writeFileSync(out + '/snapshots.js', 'window.KANKEI=' + JSON.stringify(scenarios) + ';\n')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

const md = new MarkdownIt({ html: false, linkify: false })
const pages = [
  ['comparison', 'Comparison & SDD'],
  ['skill', 'MCP Agent Skill'],
  ['spec', 'Kankei v0.3 Spec'],
  ['protocol', 'JSON-RPC'],
  ['adapters', 'Adapters'],
  ['lsp', 'LSP Bridge'],
  ['plan', 'Roadmap & Plan'],
  ['verification', 'Verification'],
  ['security', 'Security'],
]
for (const [page, name] of pages) {
  const src =
    page === 'security' ? 'SECURITY.md' : page === 'skill' ? 'skills/kankei/SKILL.md' : 'docs/' + page + '.md'
  let raw = fs.readFileSync(src, 'utf8')
  if (page === 'skill') raw = raw.replace(/^---[\s\S]*?---\r?\n/, '')
  const html = md
    .render(raw)
    .replaceAll('<table>', '<div class="overflow"><table>')
    .replaceAll('</table>', '</table></div>')
    .replace(
      /href="(comparison|spec|protocol|adapters|lsp|plan|verification)\.md(#[^"]*)?"/g,
      'href="$1.html$2"',
    )
    .replace(/href="\.\.\/schema\/kankei\.schema\.json"/g, 'href="kankei.schema.json"')
  const nav = pages
    .map(([p, n]) => `<a href="${p}.html" ${p === page ? 'aria-current="page"' : ''}>${n}</a>`)
    .join('')
  const tpl = fs.readFileSync('site/docs.tpl', 'utf8')
  fs.writeFileSync(
    out + '/' + page + '.html',
    tpl
      .replace('@@TITLE@@', name)
      .replace('@@NAV@@', nav)
      .replace('@@BODY@@', () => html),
  )
}
console.log('Built 5 indexed demo states and ' + pages.length + ' reference pages.')
