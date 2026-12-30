const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { fixture } = require('./helpers.cjs')

function runCli(root, args, input) {
  const result = spawnSync(process.execPath, [path.resolve('dist/cli.cjs'), ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return result
}

test('kankei init sets up .kankei/links.json and .gitignore without ignoring links.json', (t) => {
  const f = fixture(t, {
    'pricing.py': 'def amount(subtotal, shipping):\n    return subtotal + shipping\n',
    'guide.md': '# Guide\n\nTotal includes shipping.\n',
    '.gitignore': 'node_modules/\n',
  })
  const res = runCli(f.root, ['init', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const out = JSON.parse(res.stdout)
  assert.equal(out.createdLinksFile, true)
  assert.equal(out.gitignoreUpdated, true)
  assert(fs.existsSync(path.join(f.root, '.kankei/links.json')))
  const gitignore = fs.readFileSync(path.join(f.root, '.gitignore'), 'utf8')
  assert(gitignore.includes('.kankei/index.json'))
  assert(!gitignore.split('\n').some((l) => l.trim() === '.kankei/' || l.trim() === '.kankei'))
})

test('Git linkbase round-trip: fresh-clone CI check survives pure rename and catches body/spec drift without dirtying links.json', (t) => {
  const f = fixture(t, {
    'pricing.py': 'def amount(subtotal, shipping):\n    return subtotal + shipping\n',
    'guide.md': '# Guide\n\nTotal includes shipping.\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  const created = runCli(f.root, [
    'link',
    'guide.md::Total includes shipping.',
    'explains',
    'pricing.py::amount',
    '--owner',
    'agent',
    '--note',
    'Guide must match amount() pricing logic',
    '--by',
    'agent',
    '--json',
  ])
  assert.equal(created.status, 0, created.stderr)
  const link = JSON.parse(created.stdout)
  assert.equal(link.owner, 'agent')
  assert.equal(link.note, 'Guide must match amount() pricing logic')

  const linksPath = path.join(f.root, '.kankei/links.json')
  const originalLinksJson = fs.readFileSync(linksPath, 'utf8')
  const parsed = JSON.parse(originalLinksJson)
  assert.equal(parsed.kankei, '0.3')
  assert.equal(parsed.links.length, 1)
  assert.equal(parsed.links[0].note, 'Guide must match amount() pricing logic')

  // Simulate fresh git clone in CI: remove local cache & sync marker.
  fs.rmSync(path.join(f.root, '.kankei/index.json'))
  fs.rmSync(path.join(f.root, '.kankei/.linkbase-sync'))

  // 1. Clean repo passes strict check.
  const clean = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(clean.status, 0, clean.stderr)
  assert.equal(JSON.parse(clean.stdout).drifted, false)
  assert.equal(fs.readFileSync(linksPath, 'utf8'), originalLinksJson)

  // 2. Pure rename auto-relocates with zero false positives.
  f.write('pricing.py', 'def order_amount(subtotal, shipping):\n    return subtotal + shipping\n')
  const renamed = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(renamed.status, 0, renamed.stderr)
  assert.equal(JSON.parse(renamed.stdout).drifted, false)
  assert.equal(fs.readFileSync(linksPath, 'utf8'), originalLinksJson)

  // 3. Body change triggers semantic drift detection + Markdown PR report, without dirtying links.json.
  f.write('pricing.py', 'def order_amount(subtotal, shipping):\n    return subtotal\n')
  const drifted = runCli(f.root, ['check', '--strict', '--format', 'markdown'])
  assert.equal(drifted.status, 2)
  assert(drifted.stdout.includes('<!-- kankei-drift-report -->'))
  assert(drifted.stdout.includes('Review Needed'))
  assert(drifted.stdout.includes('guide.md'))
  assert(drifted.stdout.includes('Guide must match amount() pricing logic'))
  assert.equal(fs.readFileSync(linksPath, 'utf8'), originalLinksJson)
})

test('sharded .kankei/links/*.json files load and reconcile cleanly across fresh clones', (t) => {
  const f = fixture(t, {
    'pricing.py': 'def amount(x): return x\n',
    'auth.py': 'def login(u): return u\n',
    'docs.md': 'Pricing rule.\n\nAuth rule.\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(
    runCli(f.root, ['link', 'docs.md::Pricing rule.', 'explains', 'pricing.py::amount', '--shard', 'billing']).status,
    0,
  )
  assert.equal(
    runCli(f.root, ['link', 'docs.md::Auth rule.', 'explains', 'auth.py::login', '--shard', 'auth']).status,
    0,
  )
  assert(fs.existsSync(path.join(f.root, '.kankei/links/billing.json')))
  assert(fs.existsSync(path.join(f.root, '.kankei/links/auth.json')))

  // Drop local cache and verify fresh check sees both shards.
  fs.rmSync(path.join(f.root, '.kankei/index.json'))
  fs.rmSync(path.join(f.root, '.kankei/.linkbase-sync'))

  const clean = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(clean.status, 0, clean.stderr)
  assert.equal(JSON.parse(clean.stdout).links, 2)

  // Modify auth.py body -> catches drift from auth shard.
  f.write('auth.py', 'def login(u): return bool(u)\n')
  const drifted = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(drifted.status, 2)
  assert.equal(JSON.parse(drifted.stdout).pendingLinks, 1)
})

test('MCP stdio server handles initialize, tools/list, create_link, drift detection, and full review resolution', (t) => {
  const f = fixture(t, {
    'pricing.py': 'def amount(subtotal, shipping):\n    return subtotal + shipping\n',
    'guide.md': '# Payment\n\nTotal includes shipping.\n',
  })
  const rpcMsg = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  const callTool = (id, name, args = {}) => rpcMsg(id, 'tools/call', { name, arguments: args })

  // Session 1: initialize, list tools, index, and create link via agent.
  const s1Input =
    [
      rpcMsg(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      rpcMsg(2, 'ping'),
      rpcMsg(3, 'tools/list'),
      callTool(4, 'index_workspace'),
      callTool(5, 'create_link', {
        from: 'guide.md::Total includes shipping.',
        rel: 'explains',
        to: 'pricing.py::amount',
        note: 'Initial agent link',
      }),
      callTool(6, 'list_links', { locator: 'pricing.py::amount', direction: 'in' }),
    ].join('\n') + '\n'

  const r1 = runCli(f.root, ['mcp'], s1Input)
  assert.equal(r1.status, 0, r1.stderr)
  const msgs1 = r1.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(msgs1.length, 6)
  assert.equal(msgs1[0].result.serverInfo.name, 'kankei')
  assert.equal(msgs1[0].result.protocolVersion, '2025-03-26')
  assert.deepEqual(msgs1[1].result, {})
  assert.equal(msgs1[2].result.tools.length, 10)
  const createdLink = JSON.parse(msgs1[4].result.content[0].text)
  assert.equal(createdLink.owner, 'agent')
  assert.equal(createdLink.note, 'Initial agent link')
  const backlinks = JSON.parse(msgs1[5].result.content[0].text)
  assert.equal(backlinks.length, 1)

  // Verify .kankei/links.json was automatically written.
  assert(fs.existsSync(path.join(f.root, '.kankei/links.json')))

  // Mutate guide.md to cause drift.
  f.write('guide.md', '# Payment\n\nShipping is billed separately.\n')

  // Session 2: check_drift + list_reviews.
  const s2 = runCli(f.root, ['mcp'], callTool(1, 'check_drift') + '\n' + callTool(2, 'list_reviews') + '\n')
  assert.equal(s2.status, 0, s2.stderr)
  const msgs2 = s2.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const driftRes = JSON.parse(msgs2[0].result.content[0].text)
  assert.equal(driftRes.drifted, true)
  const reviews = JSON.parse(msgs2[1].result.content[0].text)
  assert.equal(reviews.anchors.length, 1)
  assert.equal(reviews.links.length, 1)

  // Session 3: accept relocated anchor, fetch fresh token, confirm link with note, verify clean.
  const aItem = reviews.anchors[0]
  const s3a = runCli(
    f.root,
    ['mcp'],
    callTool(1, 'accept_anchor', { id: aItem.anchor.id, token: aItem.token, candidateIndex: 0 }) +
      '\n' +
      callTool(2, 'list_reviews') +
      '\n',
  )
  assert.equal(s3a.status, 0, s3a.stderr)
  const msgs3a = s3a.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const freshReviews = JSON.parse(msgs3a[1].result.content[0].text)
  assert.equal(freshReviews.anchors.length, 0)
  assert.equal(freshReviews.links.length, 1)

  const lItem = freshReviews.links[0]
  const s3b = runCli(
    f.root,
    ['mcp'],
    callTool(1, 'decide_link', {
      id: lItem.link.id,
      token: lItem.token,
      decision: 'confirm',
      note: 'Updated guide.md to match separate shipping rule',
    }) +
      '\n' +
      callTool(2, 'check_drift') +
      '\n',
  )
  assert.equal(s3b.status, 0, s3b.stderr)
  const msgs3b = s3b.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const confirmed = JSON.parse(msgs3b[0].result.content[0].text)
  assert.equal(confirmed.status, 'active')
  assert.equal(confirmed.reviewedBy, 'agent')
  assert.equal(confirmed.note, 'Updated guide.md to match separate shipping rule')
  assert.equal(JSON.parse(msgs3b[1].result.content[0].text).drifted, false)

  // Verify persisted .kankei/links.json contains the confirmed link and review rationale for PR diff review.
  const saved = JSON.parse(fs.readFileSync(path.join(f.root, '.kankei/links.json'), 'utf8'))
  assert.equal(saved.links[0].status, 'active')
  assert.equal(saved.links[0].note, 'Updated guide.md to match separate shipping rule')
  assert.equal(saved.links[0].reviewedBy, 'agent')
})

test('GitHub Action upsertPrComment skips clean PRs, posts on drift, and updates existing comment on fix', async () => {
  const { upsertPrComment } = await import('../scripts/action.mjs')
  const comments = []
  const fakeFetch = async (url, opts = {}) => {
    const method = opts.method || 'GET'
    if (method === 'GET' && url.includes('/comments')) {
      return { ok: true, json: async () => comments, text: async () => '' }
    }
    if (method === 'POST') {
      const body = JSON.parse(opts.body).body
      const item = { id: comments.length + 1, body }
      comments.push(item)
      return { ok: true, json: async () => item, text: async () => '' }
    }
    if (method === 'PATCH') {
      const id = Number(url.split('/').pop())
      const target = comments.find((c) => c.id === id)
      target.body = JSON.parse(opts.body).body
      return { ok: true, json: async () => target, text: async () => '' }
    }
    throw new Error('Unexpected fetch: ' + method + ' ' + url)
  }

  // Clean PR with no prior comment -> skipped (no spam).
  const r1 = await upsertPrComment({
    apiBase: 'https://api.github.com',
    repo: 'o/r',
    prNumber: 1,
    token: 'tok',
    body: '<!-- kankei-drift-report -->\nClean',
    drifted: false,
    fetchImpl: fakeFetch,
  })
  assert.equal(r1.action, 'skipped')
  assert.equal(comments.length, 0)

  // Drift introduced -> creates 1 comment.
  const r2 = await upsertPrComment({
    apiBase: 'https://api.github.com',
    repo: 'o/r',
    prNumber: 1,
    token: 'tok',
    body: '<!-- kankei-drift-report -->\nDrifted',
    drifted: true,
    fetchImpl: fakeFetch,
  })
  assert.equal(r2.action, 'created')
  assert.equal(comments.length, 1)

  // Drift fixed -> updates the same comment to clean.
  const r3 = await upsertPrComment({
    apiBase: 'https://api.github.com',
    repo: 'o/r',
    prNumber: 1,
    token: 'tok',
    body: '<!-- kankei-drift-report -->\nAll Links Verified',
    drifted: false,
    fetchImpl: fakeFetch,
  })
  assert.equal(r3.action, 'updated')
  assert.equal(comments.length, 1)
  assert(comments[0].body.includes('All Links Verified'))
})

test('nested .gitignore and .kankeiignore scope rules to subdirectories and invalidate policy on change', async (t) => {
  const { ws, index, write, api } = (() => {
    const f = fixture(t, {
      'generated.ts': 'export function rootGen() { return 1 }\n',
      'packages/app/.gitignore': 'generated.ts\n',
      'packages/app/generated.ts': 'export function subGen() { return 2 }\n',
      'packages/app/real.ts': 'export function realFn() { return 3 }\n',
      'packages/app/.kankeiignore': 'secret.md\n',
      'packages/app/secret.md': 'private\n',
    })
    return { ...f, api: require('../dist/core.cjs') }
  })()
  const g = await index()
  const paths = g.resources.map((r) => r.path).sort()
  assert.deepEqual(paths, ['generated.ts', 'packages/app/real.ts'])
  // Modifying a nested .gitignore invalidates workspace policy.
  write('packages/app/.gitignore', 'other.ts\n')
  assert.throws(() => api.validateWorkspace(ws, g), { code: 'revisionMismatch' })
  const next = await index()
  assert(next.resources.some((r) => r.path === 'packages/app/generated.ts'))
})

test('incremental parse cache reuses unchanged files and only re-parses modified files', async (t) => {
  const { ws, index, write } = fixture(t, {
    'a.py': 'def alpha(): return 1\n',
    'b.py': 'def beta(): return 2\n',
    'guide.md': '# Guide\n\nHello world.\n',
  })
  const api = require('../dist/core.cjs')
  await index()
  const cachePath = path.join(ws.dir, 'parse-cache.json')
  assert(fs.existsSync(cachePath))

  // Verify loadParseCache hits all 3 files when unchanged.
  const cache1 = api.loadParseCache(ws.dir)
  const scan1 = ws.scan(new Set(), [])
  const d1 = await api.discover(scan1.docs, ws.config(), scan1.includeAsset, cache1)
  assert.equal(d1.cacheStats.cacheHits, 3)
  assert.equal(d1.cacheStats.cacheMisses, 0)

  // Modify 1 file -> 2 hits, 1 miss.
  write('b.py', 'def beta(): return 42\n')
  const scan2 = ws.scan(new Set(), [])
  const d2 = await api.discover(scan2.docs, ws.config(), scan2.includeAsset, cache1)
  assert.equal(d2.cacheStats.cacheHits, 2)
  assert.equal(d2.cacheStats.cacheMisses, 1)
})

test('JS/TS class methods, default exports/imports, this. calls, Python class methods, and test verifies links', async (t) => {
  const { ws, index, link, write } = fixture(t, {
    'src/calc.ts': [
      'export default function calcTotal(a: number, b: number) {',
      '  return a + b',
      '}',
      'export class Cart {',
      '  tax() { return 10 }',
      '  total() { return this.tax() + calcTotal(1, 2) }',
      '}',
      '',
    ].join('\n'),
    'src/app.ts': [
      "import compute from './calc'",
      'export function run() { return compute(3, 4) }',
      '',
    ].join('\n'),
    'tests/calc.test.ts': [
      "import compute from '../src/calc'",
      'export function check() { return compute(5, 6) }',
      '',
    ].join('\n'),
    'billing.py': [
      'class Invoice:',
      '    def tax(self):',
      '        return 10',
      '    def total(self):',
      '        return self.tax()',
      '',
    ].join('\n'),
    'spec.md': 'Cart tax is fixed at 10.\n',
  })
  const api = require('../dist/core.cjs')
  const g = await index()

  // Default import in app.ts -> references calcTotal.
  const appRef = g.links.find(
    (l) => l.rel === 'references' && api.findAnchor(g, l.source).path === 'src/app.ts',
  )
  assert(appRef)
  assert.equal(api.findAnchor(g, appRef.target).label, 'calcTotal')

  // Default import in tests/calc.test.ts -> verifies calcTotal.
  const testVerify = g.links.find(
    (l) => l.rel === 'verifies' && api.findAnchor(g, l.source).path === 'tests/calc.test.ts',
  )
  assert(testVerify)
  assert.equal(api.findAnchor(g, testVerify.target).label, 'calcTotal')

  // JS/TS intra-class this.tax() -> Cart.tax.
  const tsClassRef = g.links.find(
    (l) =>
      api.findAnchor(g, l.source).path === 'src/calc.ts' &&
      api.findAnchor(g, l.source).label === 'tax' &&
      api.findAnchor(g, l.target).label === 'tax',
  )
  assert(tsClassRef)

  // Python intra-class self.tax() -> Invoice.tax.
  const pyClassRef = g.links.find(
    (l) =>
      api.findAnchor(g, l.source).path === 'billing.py' &&
      api.findAnchor(g, l.source).label === 'tax' &&
      api.findAnchor(g, l.target).label === 'tax',
  )
  assert(pyClassRef)

  // Linking spec.md to a class method detects body drift when the method changes.
  const pyTaxDef = g.anchors.find((a) => a.path === 'billing.py' && a.kind === 'definition' && a.label === 'tax')
  assert(pyTaxDef)
  const l = await link('spec.md::Cart tax is fixed at 10.', 'explains', pyTaxDef.id)
  write(
    'billing.py',
    [
      'class Invoice:',
      '    def tax(self):',
      '        return 20',
      '    def total(self):',
      '        return self.tax()',
      '',
    ].join('\n'),
  )
  const after = await index()
  assert.equal(api.findLink(after, l.id).status, 'review')
  assert.equal(api.validateWorkspace(ws, after), true)
})

test('locators support L10, L10-L20 line ranges, #heading slugs, and unique definition disambiguation', async (t) => {
  const { ws, index, link } = fixture(t, {
    'spec.md': '# Pricing Rules\n\n## Shipping Fee\n\nLine five.\nLine six.\n',
    'pricing.ts': 'export function amount(x: number) {\n  // amount helper\n  return x + 1\n}\n',
  })
  const api = require('../dist/core.cjs')
  await index()

  // Link via #heading slug to a function name that also appears in a comment (unique definition disambiguation).
  const l1 = await link('spec.md::#shipping-fee', 'explains', 'pricing.ts::amount')
  // Link via L5-L6 line range to L1-L4 line range.
  const l2 = await link('spec.md::L5-L6', 'specifies', 'pricing.ts::L1-L4')
  const g = ws.load()
  assert.equal(api.findAnchor(g, l1.source).binding.exact, 'Shipping Fee')
  assert.equal(api.findAnchor(g, l1.target).kind, 'definition')
  assert.equal(api.findAnchor(g, l1.target).label, 'amount')
  assert.equal(api.findAnchor(g, l2.source).binding.exact, 'Line five.\nLine six.')
  assert(api.findAnchor(g, l2.target).binding.exact.startsWith('export function amount'))
  assert.equal(api.validateWorkspace(ws, g), true)
})

test('TS/JS types/classes, barrel re-exports, CommonJS require, Go receiver methods, and Rust impl methods', async (t) => {
  const { ws, index, link, write } = fixture(t, {
    'src/math.ts': 'export interface Rate { pct: number }\nexport type Money = number\nexport function addTax(n: Money) { return n * 1.1 }\n',
    'src/index.ts': "export * from './math'\n",
    'src/use.ts': "import { addTax } from './index'\nexport function run() { return addTax(100) }\n",
    'cjs/lib.cjs': 'function discount(n) { return n - 5 }\nmodule.exports = { discount }\n',
    'cjs/app.cjs': "const { discount } = require('./lib.cjs')\nfunction apply() { return discount(50) }\n",
    'svc.go': 'package svc\ntype Cart struct{}\nfunc (c *Cart) Total(n int) int { return n + 1 }\n',
    'lib.rs': 'struct Cart;\nimpl Cart {\n    fn tax(&self) -> i32 { 10 }\n    fn total(&self) -> i32 { self.tax() + 1 }\n}\n',
    'docs.md': 'Rate contract.\n\nGo total rule.\n\nRust tax rule.\n',
  })
  const api = require('../dist/core.cjs')
  const g = await index()

  // Barrel re-export resolves src/use.ts -> src/math.ts::addTax.
  const barrel = g.links.find(
    (l) => api.findAnchor(g, l.source).path === 'src/use.ts' && api.findAnchor(g, l.target).path === 'src/math.ts',
  )
  assert(barrel)
  assert.equal(api.findAnchor(g, barrel.target).label, 'addTax')

  // CommonJS require resolves cjs/app.cjs -> cjs/lib.cjs::discount.
  const cjs = g.links.find(
    (l) => api.findAnchor(g, l.source).path === 'cjs/app.cjs' && api.findAnchor(g, l.target).path === 'cjs/lib.cjs',
  )
  assert(cjs)
  assert.equal(api.findAnchor(g, cjs.target).label, 'discount')

  // TS interface & type definitions extracted.
  assert(g.anchors.some((a) => a.path === 'src/math.ts' && a.kind === 'definition' && a.label === 'Rate'))
  assert(g.anchors.some((a) => a.path === 'src/math.ts' && a.kind === 'definition' && a.label === 'Money'))

  // Go receiver method extracted.
  const goTotal = g.anchors.find((a) => a.path === 'svc.go' && a.kind === 'definition' && a.label === 'Total')
  assert(goTotal)

  // Rust impl methods + self.tax() call extracted.
  const rustTax = g.anchors.find((a) => a.path === 'lib.rs' && a.kind === 'definition' && a.label === 'tax')
  assert(rustTax)
  assert(
    g.links.some(
      (l) => api.findAnchor(g, l.source).path === 'lib.rs' && l.target === rustTax.id,
    ),
  )

  // Drift detection on TS interface, Go method, and Rust impl method.
  const lRate = await link('docs.md::Rate contract.', 'specifies', 'src/math.ts::Rate')
  const lGo = await link('docs.md::Go total rule.', 'explains', goTotal.id)
  const lRust = await link('docs.md::Rust tax rule.', 'explains', rustTax.id)
  write('src/math.ts', 'export interface Rate { pct: number; currency: string }\nexport type Money = number\nexport function addTax(n: Money) { return n * 1.1 }\n')
  write('svc.go', 'package svc\ntype Cart struct{}\nfunc (c *Cart) Total(n int) int { return n + 2 }\n')
  write('lib.rs', 'struct Cart;\nimpl Cart {\n    fn tax(&self) -> i32 { 20 }\n    fn total(&self) -> i32 { self.tax() + 1 }\n}\n')
  const after = await index()
  assert.equal(api.findLink(after, lRate.id).status, 'review')
  assert.equal(api.findLink(after, lGo.id).status, 'review')
  assert.equal(api.findLink(after, lRust.id).status, 'review')
  assert.equal(api.validateWorkspace(ws, after), true)
})

test('GitHub Action downloadReleaseCli fetches and extracts kankei-cli tarball cleanly', async (t) => {
  const { downloadReleaseCli } = await import('../scripts/action.mjs')
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kankei-action-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const fakeFetch = async (url) => {
    if (url.includes('/releases/tags/v0.3.0')) {
      return {
        ok: true,
        json: async () => ({
          assets: [{ name: 'kankei-cli-0.3.0.tgz', url: 'https://api.github.com/assets/99' }],
        }),
      }
    }
    if (url === 'https://api.github.com/assets/99') {
      return { ok: true, arrayBuffer: async () => Buffer.from('fake-tgz') }
    }
    throw new Error('Unexpected url: ' + url)
  }

  const cliPath = await downloadReleaseCli({
    apiBase: 'https://api.github.com',
    repo: 'nakario/kankei',
    tag: 'v0.3.0',
    token: 'tok',
    cacheDir: tmp,
    fetchImpl: fakeFetch,
    extractTar: (_tgz, destDir) => {
      fs.mkdirSync(path.join(destDir, 'package', 'dist'), { recursive: true })
      fs.writeFileSync(path.join(destDir, 'package', 'dist', 'cli.cjs'), '#!/usr/bin/env node\n')
    },
  })
  assert(cliPath.endsWith(path.join('package', 'dist', 'cli.cjs')))
  assert(fs.existsSync(cliPath))
})


