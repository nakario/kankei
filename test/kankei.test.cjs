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

test('kankei init sets up .kankei/links.json and .kankei/.gitignore without touching root .gitignore', (t) => {
  const f = fixture(t, {
    'pricing.py': 'def amount(subtotal, shipping):\n    return subtotal + shipping\n',
    'guide.md': '# Guide\n\nTotal includes shipping.\n',
    '.gitignore': 'node_modules/\n',
  })
  // Seed legacy root-level cache files to verify clean migration into .kankei/cache/.
  fs.mkdirSync(path.join(f.root, '.kankei'), { recursive: true })
  fs.writeFileSync(path.join(f.root, '.kankei/index.json'), '{}')
  fs.writeFileSync(path.join(f.root, '.kankei/parse-cache.json'), '{}')
  fs.writeFileSync(path.join(f.root, '.kankei/.linkbase-sync'), 'legacy\n')

  const res = runCli(f.root, ['init', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const out = JSON.parse(res.stdout)
  assert.equal(out.createdLinksFile, true)
  assert.equal(out.gitignoreUpdated, true)
  assert(fs.existsSync(path.join(f.root, '.kankei/links.json')))
  assert(fs.existsSync(path.join(f.root, '.kankei/cache/index.json')))
  assert(!fs.existsSync(path.join(f.root, '.kankei/index.json')))
  assert(!fs.existsSync(path.join(f.root, '.kankei/parse-cache.json')))
  assert(!fs.existsSync(path.join(f.root, '.kankei/.linkbase-sync')))

  const localGitignore = fs.readFileSync(path.join(f.root, '.kankei/.gitignore'), 'utf8')
  assert(localGitignore.split(/\r?\n/).some((l) => l.trim() === 'cache/'))
  // Root .gitignore stays completely untouched.
  assert.equal(fs.readFileSync(path.join(f.root, '.gitignore'), 'utf8'), 'node_modules/\n')

  // Re-running init is idempotent.
  const second = JSON.parse(runCli(f.root, ['init', '--json']).stdout)
  assert.equal(second.createdLinksFile, false)
  assert.equal(second.gitignoreUpdated, false)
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

  // Simulate fresh git clone in CI: remove local cache directory.
  fs.rmSync(path.join(f.root, '.kankei/cache'), { recursive: true, force: true })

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
  fs.rmSync(path.join(f.root, '.kankei/cache'), { recursive: true, force: true })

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

  // Initialize the workspace before running MCP tools.
  assert.equal(runCli(f.root, ['init']).status, 0)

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
  assert.equal(msgs1[2].result.tools.length, 16)
  assert(msgs1[2].result.tools.some((t) => t.name === 'discover_links'))
  assert(msgs1[2].result.tools.some((t) => t.name === 'inspect_coverage'))
  assert(msgs1[2].result.tools.some((t) => t.name === 'batch_create_links'))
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

test('MCP decide_link preserves existing durable contract note when note is omitted', async (t) => {
  const { callMcpTool } = require('../dist/core.cjs')
  const f = fixture(t, {
    'docs/guide.md': '# Guide\n\nTotal includes shipping.\n',
    'src/calc.py': 'def total(items):\n    return sum(items)\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  await callMcpTool(f.ws, 'index_workspace', {})
  const created = await callMcpTool(f.ws, 'create_link', {
    from: 'docs/guide.md::Total includes shipping.',
    rel: 'explains',
    to: 'src/calc.py::total',
    note: 'Billing guide wording must stay aligned with total()',
  })
  assert.equal(created.note, 'Billing guide wording must stay aligned with total()')

  // Trigger drift by editing the linked implementation.
  f.write('src/calc.py', 'def total(items):\n    return sum(items) + 100\n')
  const reviews = await callMcpTool(f.ws, 'list_reviews', {})
  assert.equal(reviews.links.length, 1)

  // Confirm without passing note -> existing contract note must be preserved.
  const confirmed = await callMcpTool(f.ws, 'decide_link', {
    id: reviews.links[0].link.id,
    token: reviews.links[0].token,
    decision: 'confirm',
  })
  assert.equal(confirmed.status, 'active')
  assert.equal(confirmed.note, 'Billing guide wording must stay aligned with total()')

  const saved = JSON.parse(fs.readFileSync(path.join(f.root, '.kankei/links.json'), 'utf8'))
  assert.equal(saved.links[0].note, 'Billing guide wording must stay aligned with total()')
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

test('dot-prefixed directories like .github/workflows are scanned while built-in caches and local secrets stay excluded', async (t) => {
  const { ws, index, write, api } = (() => {
    const f = fixture(t, {
      'README.md': '# Repo\n\nCI runs via [workflow](.github/workflows/ci.yml).\n',
      '.github/workflows/ci.yml': 'name: CI\non: [push]\n',
      '.github/PULL_REQUEST_TEMPLATE.md': '# Checklist\n\nRun tests.\n',
      '.github/.kankeiignore': 'ignored.md\n',
      '.github/ignored.md': '# Ignored\n',
      '.claude/rules.md': '# Agent Rules\n',
      '.venv/lib.py': 'def ignored(): pass\n',
      '.next/chunk.js': 'export const x = 1\n',
      '.pytest_cache/README.md': '# Cache\n',
      '.env': 'API_KEY=secret\n',
      '.env.local': 'LOCAL_KEY=secret\n',
      '.env.example': 'API_KEY=example\n',
    })
    return { ...f, api: require('../dist/core.cjs') }
  })()
  const g = await index()
  const paths = g.resources.map((r) => r.path).sort()
  assert.deepEqual(paths, [
    '.claude/rules.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/workflows/ci.yml',
    'README.md',
  ])
  // Directory anchors and explicit asset links under dot-prefixed dirs work end-to-end.
  const linked = await api.dispatch(ws, 'link/create', {
    source: api.locate(ws, g, 'README.md::#repo'),
    target: api.locate(ws, g, '.github/workflows'),
    rel: 'explains',
    owner: 'agent',
  })
  assert.equal(linked.status, 'active')
  assert(ws.load().resources.some((r) => r.path === '.github/workflows' && r.format === 'directory'))
  const envLinked = await api.dispatch(ws, 'link/create', {
    source: api.locate(ws, ws.load(), 'README.md::#repo'),
    target: api.locate(ws, ws.load(), '.env.example'),
    rel: 'explains',
    owner: 'agent',
  })
  assert.equal(envLinked.status, 'active')
  // Modifying .kankeiignore inside a dot-prefixed directory invalidates policy.
  write('.github/.kankeiignore', '')
  assert.throws(() => api.validateWorkspace(ws, ws.load()), { code: 'revisionMismatch' })
  const next = await index()
  assert(next.resources.some((r) => r.path === '.github/ignored.md'))
})

test('incremental parse cache reuses unchanged files and only re-parses modified files', async (t) => {
  const { ws, index, write } = fixture(t, {
    'a.py': 'def alpha(): return 1\n',
    'b.py': 'def beta(): return 2\n',
    'guide.md': '# Guide\n\nHello world.\n',
  })
  const api = require('../dist/core.cjs')
  await index()
  const cachePath = path.join(ws.cacheDir, 'parse-cache.json')
  assert(fs.existsSync(cachePath))

  // Verify loadParseCache hits all 3 files when unchanged.
  const cache1 = api.loadParseCache(ws.cacheDir)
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
    if (url.includes('/releases/tags/v0.4.0')) {
      return {
        ok: true,
        json: async () => ({
          assets: [{ name: 'kankei-cli-0.4.0.tgz', url: 'https://api.github.com/assets/99' }],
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
    tag: 'v0.4.0',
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

function runCliWithEnv(root, args, envExtra = {}, input) {
  const result = spawnSync(process.execPath, [path.resolve('dist/cli.cjs'), ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    env: { ...process.env, ...envExtra },
  })
  if (result.error) throw result.error
  return result
}

test('kankei install / uninstall manages MCP, skills, permissions, and Stop/PostToolUse hooks idempotently while preserving sibling configs', (t) => {
  const os = require('node:os')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-home-'))
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-repo-'))
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  })

  // Seed pre-existing sibling MCP servers, hooks, permissions, and Codex TOML entries.
  fs.writeFileSync(
    path.join(home, '.claude.json'),
    JSON.stringify({ mcpServers: { other: { command: 'other-mcp', args: [] } } }, null, 2) + '\n',
  )
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify(
      {
        permissions: { allow: ['Bash(git status)'] },
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo sibling-stop' }] }] },
      },
      null,
      2,
    ) + '\n',
  )
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.codex', 'config.toml'),
    'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other"\nargs = []\n',
  )
  fs.mkdirSync(path.join(home, '.cursor'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.cursor', 'hooks.json'),
    JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo cursor-sibling' }] } }, null, 2) + '\n',
  )
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true })
  fs.writeFileSync(
    path.join(home, '.gemini', 'config', 'hooks.json'),
    JSON.stringify({ otherHook: { Stop: [{ type: 'command', command: 'echo agy-sibling' }] } }, null, 2) + '\n',
  )

  const env = { KANKEI_HOME: home }

  // 1. Auto-detect should discover installed agents (claude, codex, cursor, antigravity) without touching git.
  const first = runCliWithEnv(
    repo,
    ['install', '--scope', 'global', '--target', 'auto', '--command', 'kankei', '--yes', '--json'],
    env,
  )
  assert.equal(first.status, 0, first.stderr)
  const firstOut = JSON.parse(first.stdout)
  assert.equal(firstOut.scope, 'global')
  assert.equal(firstOut.hookMode, 'stop')
  const installedIds = firstOut.outcomes.map((o) => o.id).sort()
  assert.deepEqual(installedIds, ['antigravity', 'claude', 'codex', 'cursor'])

  // Also install gemini explicitly.
  const gem = runCliWithEnv(
    repo,
    ['install', '--scope', 'global', '--target', 'gemini', '--command', 'kankei', '--yes', '--json'],
    env,
  )
  assert.equal(gem.status, 0, gem.stderr)

  // Verify Claude Code config + sibling preservation.
  const claudeJson = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'))
  assert.deepEqual(claudeJson.mcpServers.other, { command: 'other-mcp', args: [] })
  assert.deepEqual(claudeJson.mcpServers.kankei, { type: 'stdio', command: 'kankei', args: ['mcp'] })
  const claudeSettings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))
  assert(claudeSettings.permissions.allow.includes('Bash(git status)'))
  assert(claudeSettings.permissions.allow.includes('mcp__kankei__*'))
  assert.equal(claudeSettings.hooks.Stop.length, 2)
  assert(fs.existsSync(path.join(home, '.claude', 'skills', 'kankei', 'SKILL.md')))

  // Verify Codex TOML + hooks.json.
  const codexToml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
  assert(codexToml.includes('[mcp_servers.other]'))
  assert(codexToml.includes('[mcp_servers.kankei]'))
  const codexHooks = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'))
  assert.equal(codexHooks.hooks.Stop.length, 1)

  // Verify Cursor MCP + hooks.json + sibling preservation.
  const cursorHooks = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'hooks.json'), 'utf8'))
  assert.equal(cursorHooks.hooks.stop.length, 2)
  assert.equal(cursorHooks.hooks.stop[1].loop_limit, 1)

  // Verify Gemini settings.json (MCP + AfterAgent hook).
  const geminiSettings = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'))
  assert.deepEqual(geminiSettings.mcpServers.kankei, { command: 'kankei', args: ['mcp'] })
  assert.equal(geminiSettings.hooks.AfterAgent.length, 1)

  // Verify Antigravity MCP (no `type` field!) + hooks.json + sibling preservation.
  const agyMcp = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'))
  assert.deepEqual(agyMcp.mcpServers.kankei, { command: 'kankei', args: ['mcp'] })
  assert(!('type' in agyMcp.mcpServers.kankei))
  const agyHooks = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'))
  assert(agyHooks.otherHook)
  assert.equal(agyHooks.kankei.Stop.length, 1)

  // 2. Idempotent re-run reports every file as unchanged.
  const second = runCliWithEnv(
    repo,
    ['install', '--scope', 'global', '--target', 'claude,codex,cursor,gemini,antigravity', '--command', 'kankei', '--yes', '--json'],
    env,
  )
  assert.equal(second.status, 0, second.stderr)
  for (const o of JSON.parse(second.stdout).outcomes) {
    for (const f of o.files) {
      assert.equal(f.action, 'unchanged', `Expected unchanged for ${o.id}:${f.path}, got ${f.action}`)
    }
  }

  // 3. Switching hook mode to `both` then `none` cleans up Kankei hooks while preserving sibling hooks.
  assert.equal(
    runCliWithEnv(repo, ['install', '--scope', 'global', '--target', 'claude', '--hook', 'both', '--command', 'kankei', '--yes'], env).status,
    0,
  )
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks.PostToolUse.length,
    1,
  )
  assert.equal(
    runCliWithEnv(repo, ['install', '--scope', 'global', '--target', 'claude', '--hook', 'none', '--command', 'kankei', '--yes'], env).status,
    0,
  )
  const claudeAfterNone = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))
  assert.equal(claudeAfterNone.hooks.PostToolUse, undefined)
  assert.equal(claudeAfterNone.hooks.Stop.length, 1)
  assert.equal(claudeAfterNone.hooks.Stop[0].hooks[0].command, 'echo sibling-stop')

  // 4. Uninstall strips only Kankei entries and preserves all sibling configs.
  const un = runCliWithEnv(repo, ['uninstall', '--target', 'all', '--scope', 'global', '--json'], env)
  assert.equal(un.status, 0, un.stderr)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers, {
    other: { command: 'other-mcp', args: [] },
  })
  const claudeAfterUn = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))
  assert.deepEqual(claudeAfterUn.permissions.allow, ['Bash(git status)'])
  assert.equal(claudeAfterUn.hooks.Stop.length, 1)
  assert(!fs.existsSync(path.join(home, '.claude', 'skills', 'kankei', 'SKILL.md')))
  const codexTomlAfter = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
  assert(codexTomlAfter.includes('[mcp_servers.other]'))
  assert(!codexTomlAfter.includes('[mcp_servers.kankei]'))
  const agyHooksAfter = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8'))
  assert(agyHooksAfter.otherHook)
  assert.equal(agyHooksAfter.kankei, undefined)
})

test('kankei install --scope local --git-hook and --print-config work cleanly without clobbering existing pre-commit hooks', (t) => {
  const os = require('node:os')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-home-local-'))
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-repo-local-'))
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  })

  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
  const preCommit = path.join(repo, '.git', 'hooks', 'pre-commit')
  fs.writeFileSync(preCommit, '#!/bin/sh\necho existing-check\n', { mode: 0o755 })

  const env = { KANKEI_HOME: home }

  // --print-config must not touch the filesystem.
  const printed = runCliWithEnv(repo, ['install', '--print-config', 'claude', '--scope', 'local', '--command', 'kankei'], env)
  assert.equal(printed.status, 0, printed.stderr)
  assert(printed.stdout.includes('.mcp.json'))
  assert(!fs.existsSync(path.join(repo, '.mcp.json')))

  const printedAgyLocal = runCliWithEnv(repo, ['install', '--print-config', 'antigravity', '--scope', 'local', '--command', 'kankei'], env)
  assert.equal(printedAgyLocal.status, 0, printedAgyLocal.stderr)
  assert(printedAgyLocal.stdout.includes('# .agents/plugins/kankei/mcp_config.json'))
  assert(printedAgyLocal.stdout.includes('"mcp": {'))
  const printedAgyGlobal = runCliWithEnv(repo, ['install', '--print-config', 'antigravity', '--scope', 'global', '--command', 'kankei'], env)
  assert.equal(printedAgyGlobal.status, 0, printedAgyGlobal.stderr)
  assert(printedAgyGlobal.stdout.includes('# ~/.gemini/config/mcp_config.json'))
  assert(printedAgyGlobal.stdout.includes('"kankei": {'))

  // Local install is the default scope (no --scope flag needed), supports Codex & Antigravity local MCP, and preserves existing pre-commit hooks.
  const res = runCliWithEnv(
    repo,
    ['install', '--target', 'claude,codex,cursor,antigravity', '--git-hook', '--command', 'kankei', '--yes', '--json'],
    env,
  )
  assert.equal(res.status, 0, res.stderr)
  const parsedRes = JSON.parse(res.stdout)
  assert.equal(parsedRes.scope, 'local')
  assert(fs.existsSync(path.join(repo, '.mcp.json')))
  assert(fs.existsSync(path.join(repo, '.codex', 'config.toml')))
  assert(fs.readFileSync(path.join(repo, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.kankei]'))
  assert(fs.existsSync(path.join(repo, '.codex', 'hooks.json')))
  assert(fs.existsSync(path.join(repo, '.cursor', 'rules', 'kankei.mdc')))
  assert(fs.existsSync(path.join(repo, '.agents', 'plugins', 'kankei', 'plugin.json')))
  const agyLocalMcpPath = path.join(repo, '.agents', 'plugins', 'kankei', 'mcp_config.json')
  assert(fs.existsSync(agyLocalMcpPath))
  const agyLocalMcp = JSON.parse(fs.readFileSync(agyLocalMcpPath, 'utf8'))
  assert.deepEqual(agyLocalMcp.mcpServers.mcp, { command: 'kankei', args: ['mcp'] })
  assert.equal(agyLocalMcp.mcpServers.kankei, undefined)
  assert(!('type' in agyLocalMcp.mcpServers.mcp))
  assert(fs.existsSync(path.join(repo, '.agents', 'plugins', 'kankei', 'hooks.json')))
  assert(fs.existsSync(path.join(repo, '.agents', 'plugins', 'kankei', 'skills', 'kankei', 'SKILL.md')))
  const hookBody = fs.readFileSync(preCommit, 'utf8')
  assert(hookBody.includes('echo existing-check'))
  assert(hookBody.includes('kankei check --strict'))

  const doctorAfterInstall = JSON.parse(runCliWithEnv(repo, ['doctor', '--scope', 'local', '--json'], env).stdout)
  const agyStatus = doctorAfterInstall.targets.find((x) => x.id === 'antigravity')
  assert.equal(agyStatus.mcp, true)
  assert.equal(agyStatus.skill, true)
  assert.equal(agyStatus.hook, true)

  // Uninstall removes Kankei block and local configs cleanly while keeping existing pre-commit hook intact.
  const un = runCliWithEnv(repo, ['uninstall', '--target', 'claude,codex,cursor,antigravity,git', '--json'], env)
  assert.equal(un.status, 0, un.stderr)
  const hookAfter = fs.readFileSync(preCommit, 'utf8')
  assert(hookAfter.includes('echo existing-check'))
  assert(!hookAfter.includes('kankei check --strict'))
  assert(!fs.existsSync(path.join(repo, '.codex', 'config.toml')))
  assert(!fs.existsSync(path.join(repo, '.cursor', 'rules', 'kankei.mdc')))
  assert(!fs.existsSync(agyLocalMcpPath))
  const doctorAfterUninstall = JSON.parse(runCliWithEnv(repo, ['doctor', '--scope', 'local', '--json'], env).stdout)
  const agyStatusAfter = doctorAfterUninstall.targets.find((x) => x.id === 'antigravity')
  assert.equal(agyStatusAfter.mcp, false)
  assert.equal(agyStatusAfter.skill, false)
  assert.equal(agyStatusAfter.hook, false)
})

test('Antigravity local plugin migrates legacy mcpServers.kankei to mcpServers.mcp and uninstalls both keys cleanly', (t) => {
  const os = require('node:os')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-home-agy-mig-'))
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-repo-agy-mig-'))
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(repo, { recursive: true, force: true })
  })
  const env = { KANKEI_HOME: home }
  const pluginDir = path.join(repo, '.agents', 'plugins', 'kankei')
  const mcpPath = path.join(pluginDir, 'mcp_config.json')
  fs.mkdirSync(pluginDir, { recursive: true })

  // 1. Legacy mcpServers.kankei + sibling server -> doctor detects MCP, install migrates to mcpServers.mcp and removes kankei.
  fs.writeFileSync(
    mcpPath,
    JSON.stringify(
      {
        mcpServers: {
          kankei: { command: 'kankei', args: ['mcp'] },
          other: { command: 'other-mcp', args: [] },
        },
      },
      null,
      2,
    ) + '\n',
  )
  const docLegacy = JSON.parse(runCliWithEnv(repo, ['doctor', '--scope', 'local', '--json'], env).stdout)
  assert.equal(docLegacy.targets.find((x) => x.id === 'antigravity').mcp, true)

  const migrated = runCliWithEnv(
    repo,
    ['install', '--scope', 'local', '--target', 'antigravity', '--command', 'kankei', '--yes', '--json'],
    env,
  )
  assert.equal(migrated.status, 0, migrated.stderr)
  const migratedOut = JSON.parse(migrated.stdout)
  const mcpFileRes = migratedOut.outcomes[0].files.find((f) => f.path === mcpPath)
  assert.equal(mcpFileRes.action, 'updated')

  const afterMigrate = JSON.parse(fs.readFileSync(mcpPath, 'utf8'))
  assert.deepEqual(afterMigrate.mcpServers.mcp, { command: 'kankei', args: ['mcp'] })
  assert.equal(afterMigrate.mcpServers.kankei, undefined)
  assert.deepEqual(afterMigrate.mcpServers.other, { command: 'other-mcp', args: [] })

  // Idempotent re-run reports unchanged.
  const rerun = JSON.parse(
    runCliWithEnv(
      repo,
      ['install', '--scope', 'local', '--target', 'antigravity', '--command', 'kankei', '--yes', '--json'],
      env,
    ).stdout,
  )
  for (const f of rerun.outcomes[0].files) {
    assert.equal(f.action, 'unchanged', `Expected unchanged for ${f.path}, got ${f.action}`)
  }

  // Uninstall removes mcpServers.mcp while preserving sibling server.
  const unWithSibling = runCliWithEnv(repo, ['uninstall', '--scope', 'local', '--target', 'antigravity', '--json'], env)
  assert.equal(unWithSibling.status, 0, unWithSibling.stderr)
  assert(fs.existsSync(mcpPath))
  assert.deepEqual(JSON.parse(fs.readFileSync(mcpPath, 'utf8')), {
    mcpServers: { other: { command: 'other-mcp', args: [] } },
  })
  const docAfterSiblingUn = JSON.parse(runCliWithEnv(repo, ['doctor', '--scope', 'local', '--json'], env).stdout)
  assert.equal(docAfterSiblingUn.targets.find((x) => x.id === 'antigravity').mcp, false)

  // 2. Uninstall removes legacy mcpServers.kankei alone and deletes empty mcp_config.json.
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { kankei: { command: 'kankei', args: ['mcp'] } } }, null, 2) + '\n')
  const unLegacy = runCliWithEnv(repo, ['uninstall', '--scope', 'local', '--target', 'antigravity', '--json'], env)
  assert.equal(unLegacy.status, 0, unLegacy.stderr)
  assert(!fs.existsSync(mcpPath))

  // 3. Uninstall removes both mcpServers.mcp and legacy mcpServers.kankei when both exist.
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(
    mcpPath,
    JSON.stringify(
      {
        mcpServers: {
          mcp: { command: 'kankei', args: ['mcp'] },
          kankei: { command: 'kankei', args: ['mcp'] },
        },
      },
      null,
      2,
    ) + '\n',
  )
  const unBoth = runCliWithEnv(repo, ['uninstall', '--scope', 'local', '--target', 'antigravity', '--json'], env)
  assert.equal(unBoth.status, 0, unBoth.stderr)
  assert(!fs.existsSync(mcpPath))
})

test('MCP tools stay dormant without creating .kankei/ in uninitialized workspaces', async (t) => {
  const { callMcpTool } = require('../dist/core.cjs')
  const f = fixture(t, {
    'docs/guide.md': '# Guide\n\nTotal sums all item prices.\n',
    'src/calc.py': 'def total(items):\n    return sum(items)\n',
  })

  // Read-only MCP tools return initialized: false without side effects.
  const drift = await callMcpTool(f.ws, 'check_drift', {})
  assert.equal(drift.initialized, false)
  assert.equal(drift.drifted, false)
  const driftMd = await callMcpTool(f.ws, 'check_drift', { format: 'markdown' })
  assert.equal(driftMd.initialized, false)
  assert.equal(driftMd.drifted, false)
  assert(typeof driftMd.markdown === 'string')
  const anchors = await callMcpTool(f.ws, 'find_anchors', { query: 'total' })
  assert.equal(anchors.initialized, false)
  assert.deepEqual(anchors.anchors, [])
  const links = await callMcpTool(f.ws, 'list_links', {})
  assert.equal(links.initialized, false)
  assert.deepEqual(links.links, [])
  const reviews = await callMcpTool(f.ws, 'list_reviews', {})
  assert.equal(reviews.initialized, false)
  assert.deepEqual(reviews.anchors, [])
  assert.deepEqual(reviews.links, [])
  const discovered = await callMcpTool(f.ws, 'discover_links', {})
  assert.equal(discovered.initialized, false)
  assert.deepEqual(discovered.candidates, [])

  // Mutating MCP tools fail with notInitialized.
  for (const [tool, args] of [
    ['index_workspace', {}],
    ['sync_links', {}],
    ['create_link', { from: 'docs/guide.md', rel: 'explains', to: 'src/calc.py' }],
    ['remove_link', { id: 'l_none' }],
    ['accept_anchor', { id: 'a_none', token: 't', candidateIndex: 0 }],
    ['decide_link', { id: 'l_none', token: 't', decision: 'confirm' }],
  ]) {
    await assert.rejects(
      () => callMcpTool(f.ws, tool, args),
      (err) => err && err.code === 'notInitialized',
      `Expected notInitialized error for ${tool}`,
    )
  }

  // Crucially, none of the calls above should have created .kankei/ in the uninitialized workspace.
  assert.equal(fs.existsSync(path.join(f.root, '.kankei')), false)
})

test('kankei hook stays silent outside Kankei repos, reports drift in each agent JSON contract, and enforces loop guards', (t) => {
  const os = require('node:os')
  // 1. Non-Kankei git repo -> silent exit 0.
  const plainRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-plain-'))
  t.after(() => fs.rmSync(plainRepo, { recursive: true, force: true }))
  fs.mkdirSync(path.join(plainRepo, '.git'), { recursive: true })
  const silentClaude = runCli(
    plainRepo,
    ['hook', '--agent', 'claude', '--event', 'stop'],
    JSON.stringify({ cwd: plainRepo, hook_event_name: 'Stop' }),
  )
  assert.equal(silentClaude.status, 0, silentClaude.stderr)
  assert.equal(silentClaude.stdout, '')
  const silentAgy = runCli(
    plainRepo,
    ['hook', '--agent', 'antigravity', '--event', 'stop'],
    JSON.stringify({ cwd: plainRepo, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }),
  )
  assert.equal(silentAgy.status, 0, silentAgy.stderr)
  assert.deepEqual(JSON.parse(silentAgy.stdout), {})

  // 2. Kankei repo: clean -> silent; drifted -> per-agent contract; loop guards -> silent.
  const f = fixture(t, {
    'src/pricing.py': 'def amount(subtotal, shipping):\n    return subtotal + shipping\n',
    'docs/guide.md': '# Payment\n\nTotal includes shipping.\n',
  })
  fs.mkdirSync(path.join(f.root, '.git'), { recursive: true })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(
    runCli(f.root, ['link', 'docs/guide.md::Total includes shipping.', 'explains', 'src/pricing.py::amount', '--note', 'Keep pricing aligned']).status,
    0,
  )

  // Clean state -> no block.
  const clean = runCli(
    f.root,
    ['hook', '--agent', 'claude', '--event', 'stop'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'Stop' }),
  )
  assert.equal(clean.status, 0, clean.stderr)
  assert.equal(clean.stdout, '')

  // Introduce behavioral drift in src/pricing.py, and test invocation from subdirectory `src/`.
  f.write('src/pricing.py', 'def amount(subtotal, shipping):\n    return subtotal\n')
  const subDir = path.join(f.root, 'src')

  // Claude Code Stop -> { decision: 'block', reason }
  const claudeStop = runCli(
    subDir,
    ['hook', '--agent', 'claude', '--event', 'stop'],
    JSON.stringify({ cwd: subDir, hook_event_name: 'Stop', stop_hook_active: false }),
  )
  assert.equal(claudeStop.status, 0, claudeStop.stderr)
  const claudeOut = JSON.parse(claudeStop.stdout)
  assert.equal(claudeOut.decision, 'block')
  assert(claudeOut.reason.includes('docs/guide.md'))
  assert(claudeOut.reason.includes('Keep pricing aligned'))

  // Claude Code stop_hook_active: true -> loop guard prevents infinite retries.
  const claudeGuarded = runCli(
    subDir,
    ['hook', '--agent', 'claude', '--event', 'stop'],
    JSON.stringify({ cwd: subDir, hook_event_name: 'Stop', stop_hook_active: true }),
  )
  assert.equal(claudeGuarded.status, 0)
  assert.equal(claudeGuarded.stdout, '')

  // Claude Code PostToolUse -> hookSpecificOutput.additionalContext, and skips .kankei/ edits.
  const claudePost = runCli(
    f.root,
    ['hook', '--agent', 'claude', '--event', 'post-tool'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'PostToolUse', tool_input: { file_path: 'src/pricing.py' } }),
  )
  assert.equal(claudePost.status, 0)
  assert(JSON.parse(claudePost.stdout).hookSpecificOutput.additionalContext.includes('docs/guide.md'))
  const claudePostSkip = runCli(
    f.root,
    ['hook', '--agent', 'claude', '--event', 'post-tool'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'PostToolUse', tool_input: { file_path: '.kankei/links.json' } }),
  )
  assert.equal(claudePostSkip.stdout, '')

  // Codex Stop -> { decision: 'block', reason }
  const codexStop = runCli(
    f.root,
    ['hook', '--agent', 'codex', '--event', 'stop'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'Stop', turn_id: 't1', stop_hook_active: false }),
  )
  assert.equal(JSON.parse(codexStop.stdout).decision, 'block')

  // Cursor stop -> { followup_message }, and skips aborted / loop_count > 0.
  const cursorStop = runCli(
    f.root,
    ['hook', '--agent', 'cursor', '--event', 'stop'],
    JSON.stringify({ workspace_roots: [f.root], status: 'completed', loop_count: 0 }),
  )
  assert(JSON.parse(cursorStop.stdout).followup_message.includes('docs/guide.md'))
  const cursorAborted = runCli(
    f.root,
    ['hook', '--agent', 'cursor', '--event', 'stop'],
    JSON.stringify({ workspace_roots: [f.root], status: 'aborted' }),
  )
  assert.deepEqual(JSON.parse(cursorAborted.stdout), {})

  // Gemini AfterAgent -> { decision: 'deny', reason }, AfterTool -> hookSpecificOutput.additionalContext.
  const geminiStop = runCli(
    f.root,
    ['hook', '--agent', 'gemini', '--event', 'stop'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'AfterAgent', stop_hook_active: false }),
  )
  assert.equal(JSON.parse(geminiStop.stdout).decision, 'deny')
  const geminiPost = runCli(
    f.root,
    ['hook', '--agent', 'gemini', '--event', 'post-tool'],
    JSON.stringify({ cwd: f.root, hook_event_name: 'AfterTool', tool_input: { file_path: 'src/pricing.py' } }),
  )
  assert(JSON.parse(geminiPost.stdout).hookSpecificOutput.additionalContext.includes('docs/guide.md'))

  // Antigravity Stop -> { decision: 'continue', reason }, and guards continuationActive / USER_CANCELED.
  const agyStop = runCli(
    f.root,
    ['hook', '--agent', 'antigravity', '--event', 'stop'],
    JSON.stringify({
      workspacePaths: [f.root],
      hookEventName: 'Stop',
      executionNum: 0,
      continuationActive: false,
      terminationReason: 'NO_TOOL_CALL',
    }),
  )
  assert.equal(JSON.parse(agyStop.stdout).decision, 'continue')
  const agyGuarded = runCli(
    f.root,
    ['hook', '--agent', 'antigravity', '--event', 'stop'],
    JSON.stringify({
      workspacePaths: [f.root],
      hookEventName: 'Stop',
      executionNum: 1,
      continuationActive: true,
      terminationReason: 'NO_TOOL_CALL',
    }),
  )
  assert.deepEqual(JSON.parse(agyGuarded.stdout), {})
})

test('fast-path check (--fast and MCP check_drift) detects drift, auto-relocates renames, and falls back on file moves', async (t) => {
  const { callMcpTool } = require('../dist/core.cjs')
  const f = fixture(t, {
    'src/calc.py': 'def total(items):\n    return sum(items)\n',
    'docs/spec.md': '# Pricing\n\nTotal sums all item prices.\n',
    'src/extra.ts': 'export function helper() { return 42 }\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(
    runCli(f.root, [
      'link',
      'docs/spec.md::Total sums all item prices.',
      'explains',
      'src/calc.py::total',
      '--owner',
      'agent',
      '--note',
      'Keep total spec aligned',
    ]).status,
    0,
  )

  // 1. Fresh-clone zero-parse fast exit (no local cache directory)
  fs.rmSync(path.join(f.root, '.kankei', 'cache'), { recursive: true, force: true })
  const cleanFast = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(cleanFast.status, 0, cleanFast.stderr)
  const cleanJson = JSON.parse(cleanFast.stdout)
  assert.equal(cleanJson.pendingAnchors, 0)
  assert.equal(cleanJson.pendingLinks, 0)

  // 2. Pure rename auto-relocates cleanly under --fast
  f.write('src/calc.py', 'def order_total(items):\n    return sum(items)\n')
  const renameFast = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(renameFast.status, 0, renameFast.stderr)
  assert.equal(JSON.parse(renameFast.stdout).pendingLinks, 0)

  // 3. Behavior change triggers drift under --fast (CLI and MCP)
  f.write('src/calc.py', 'def order_total(items):\n    return sum(items) + 10\n')
  const driftFast = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(driftFast.status, 2)
  assert.equal(JSON.parse(driftFast.stdout).pendingLinks, 1)

  const mcpDrift = await callMcpTool(f.ws, 'check_drift', { fast: true, format: 'json' })
  assert.equal(mcpDrift.drifted, true)
  assert.equal(mcpDrift.review.links.length, 1)

  // Restore original body, then test unchanged file move -> automatic fallback to full scan
  f.write('src/calc.py', 'def total(items):\n    return sum(items)\n')
  await f.index()
  fs.renameSync(path.join(f.root, 'src/calc.py'), path.join(f.root, 'src/calc_moved.py'))
  const movedFast = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(movedFast.status, 0, movedFast.stderr)
  assert.equal(JSON.parse(movedFast.stdout).pendingAnchors, 0)
  assert.equal(JSON.parse(movedFast.stdout).pendingLinks, 0)
})

test('kankei.config.json limits validates bounds and enforces custom maxFiles / maxAnchors', async (t) => {
  const f = fixture(t, {
    'a.ts': 'export function fa() { return 1 }\n',
    'b.ts': 'export function fb() { return 2 }\n',
    'c.ts': 'export function fc() { return 3 }\n',
    'kankei.config.json': JSON.stringify({ limits: { maxFiles: 2 } }),
  })
  await assert.rejects(() => f.index(), /Index limit \(2 files/)

  // Raise maxFiles and verify indexing succeeds, then enforce tight maxAnchors
  f.write('kankei.config.json', JSON.stringify({ limits: { maxFiles: 10 } }))
  const g = await f.index()
  assert.equal(g.resources.length, 3)

  f.write('kankei.config.json', JSON.stringify({ limits: { maxFiles: 10, maxAnchors: 2 } }))
  await assert.rejects(() => f.index(), /More than 2 anchors/)

  // Invalid / out-of-range limits fail closed with badConfig
  f.write('kankei.config.json', JSON.stringify({ limits: { maxFiles: 0 } }))
  assert.throws(() => f.ws.config(), /limits\.maxFiles/)
  f.write('kankei.config.json', JSON.stringify({ limits: { maxFiles: 999999 } }))
  assert.throws(() => f.ws.config(), /limits\.maxFiles/)
  f.write('kankei.config.json', JSON.stringify({ limits: { unknownKey: 10 } }))
  assert.throws(() => f.ws.config(), /Invalid limits\.unknownKey/)
})

test('kankei doctor diagnoses workspace health, agent setup, drift, and unlinked high-signal docs/tests', (t) => {
  const f = fixture(t, {
    '.gitignore': '.kankei/\n',
    'src/calc.py': 'def total(items):\n    return sum(items)\n',
    'docs/pricing.md': '# Pricing\n\nTotal sums all item prices.\n',
    'docs/auth.md': '# Auth\n\nTokens expire in 1 hour.\n',
    'test/calc.test.js': 'function testTotal() { return true }\n',
  })
  const fakeHome = path.join(f.root, '.fake-home')
  fs.mkdirSync(fakeHome, { recursive: true })
  const runWithHome = (args) =>
    spawnSync(process.execPath, [path.resolve('dist/cli.cjs'), ...args], {
      cwd: f.root,
      env: { ...process.env, KANKEI_HOME: fakeHome },
      encoding: 'utf8',
    })

  // 1. Before init: catches .gitignore ignoring .kankei/ and lists unlinked docs & tests
  const before = runWithHome(['doctor', '--scope', 'local', '--json'])
  assert.equal(before.status, 0, before.stderr)
  const b = JSON.parse(before.stdout)
  assert.equal(b.workspace.initialized, false)
  assert.equal(b.workspace.gitignoreStatus, 'ignores-linkbase')
  assert(b.issues.some((i) => i.includes('.gitignore')))
  assert(b.suggestions.unlinkedDocs.includes('docs/pricing.md'))
  assert(b.suggestions.unlinkedDocs.includes('docs/auth.md'))
  assert(b.suggestions.unlinkedTests.includes('test/calc.test.js'))

  // 2. Fix .gitignore, init, create a link, and install claude + cursor locally
  f.write('.gitignore', 'node_modules/\n')
  assert.equal(runWithHome(['init']).status, 0)
  assert.equal(fs.readFileSync(path.join(f.root, '.gitignore'), 'utf8'), 'node_modules/\n')
  assert(fs.existsSync(path.join(f.root, '.kankei/.gitignore')))
  assert.equal(
    runWithHome([
      'link',
      'docs/pricing.md::Total sums all item prices.',
      'explains',
      'src/calc.py::total',
      '--owner',
      'agent',
      '--note',
      'Keep pricing spec synced',
    ]).status,
    0,
  )
  assert.equal(runWithHome(['install', '--target', 'claude,cursor', '--scope', 'local', '--yes']).status, 0)

  const after = runWithHome(['doctor', '--scope', 'local', '--json'])
  assert.equal(after.status, 0, after.stderr)
  const a = JSON.parse(after.stdout)
  assert.equal(a.workspace.initialized, true)
  assert.equal(a.workspace.gitignoreStatus, 'ok')
  assert.equal(a.workspace.links.total, 1)
  assert.equal(a.workspace.links.byOwner.agent, 1)
  assert.equal(a.workspace.drift.clean, true)
  assert(!a.suggestions.unlinkedDocs.includes('docs/pricing.md'))
  assert(a.suggestions.unlinkedDocs.includes('docs/auth.md'))
  const claude = a.targets.find((x) => x.id === 'claude')
  const cursor = a.targets.find((x) => x.id === 'cursor')
  assert.equal(claude.mcp, true)
  assert.equal(claude.skill, true)
  assert.equal(claude.hook, true)
  assert.equal(cursor.mcp, true)
  assert.equal(cursor.skill, true)
  assert.equal(cursor.hook, true)

  // 3. Introduce drift -> doctor flags pendingLinks and recommends kankei review
  f.write('src/calc.py', 'def total(items):\n    return sum(items) + 5\n')
  const drifted = runWithHome(['doctor', '--scope', 'local', '--json'])
  assert.equal(drifted.status, 0, drifted.stderr)
  const d = JSON.parse(drifted.stdout)
  assert.equal(d.workspace.drift.clean, false)
  assert.equal(d.workspace.drift.pendingLinks, 1)
  assert(d.nextSteps.some((s) => s.includes('kankei review')))

  // 4. Verify gitignore diagnostics for .kankei/.gitignore and root .gitignore edge cases
  f.write('.kankei/.gitignore', '*\n')
  assert.equal(JSON.parse(runWithHome(['doctor', '--scope', 'local', '--json']).stdout).workspace.gitignoreStatus, 'ignores-linkbase')
  fs.rmSync(path.join(f.root, '.kankei/.gitignore'))
  f.write('.gitignore', 'node_modules/\n.kankei/index.json\n')
  assert.equal(JSON.parse(runWithHome(['doctor', '--scope', 'local', '--json']).stdout).workspace.gitignoreStatus, 'missing-index-ignore')
  f.write('.gitignore', 'node_modules/\n.kankei/cache/\n')
  assert.equal(JSON.parse(runWithHome(['doctor', '--scope', 'local', '--json']).stdout).workspace.gitignoreStatus, 'ok')

  // Plain text output renders cleanly
  const plain = runWithHome(['doctor', '--scope', 'local'])
  assert.equal(plain.status, 0, plain.stderr)
  assert(plain.stdout.includes('Kankei Doctor'))
  assert(plain.stdout.includes('Agents & Hooks (local):'))
})

test('multi-agent plugin bundle manifests are valid, consistent, and synced with skills/', () => {
  const root = path.resolve(__dirname, '..')
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))

  const pluginJson = readJson('plugin/plugin.json')
  const mcpJson = readJson('plugin/mcp.json')
  const mcpConfig = readJson('plugin/mcp_config.json')
  const geminiExt = readJson('plugin/gemini-extension.json')
  const hooksJson = readJson('plugin/hooks/hooks.json')
  const claudeMkt = readJson('.claude-plugin/marketplace.json')
  const agentsMkt = readJson('.agents/plugins/marketplace.json')

  assert.equal(pluginJson.name, 'kankei')
  assert.equal(pluginJson.version, pkgVersion)
  assert.equal(geminiExt.version, pkgVersion)
  assert.equal(claudeMkt.metadata.version, pkgVersion)
  assert.equal(claudeMkt.plugins[0].version, pkgVersion)
  assert.equal(agentsMkt.plugins[0].version, pkgVersion)

  assert.equal(mcpJson.mcpServers.kankei.type, 'stdio')
  assert.equal(mcpConfig.mcpServers.kankei.type, undefined)
  assert(hooksJson.hooks.Stop[0].hooks[0].command.includes('kankei hook'))

  assert.equal(
    fs.readFileSync(path.join(root, 'plugin/skills/kankei/SKILL.md'), 'utf8'),
    fs.readFileSync(path.join(root, 'skills/kankei/SKILL.md'), 'utf8'),
  )
  assert.equal(
    fs.readFileSync(path.join(root, 'plugin/skills/kankei-bootstrap/SKILL.md'), 'utf8'),
    fs.readFileSync(path.join(root, 'skills/kankei-bootstrap/SKILL.md'), 'utf8'),
  )
})

test('strict check and markdown report ignore unrelated advisory diagnostics while still gating link drift', async (t) => {
  const f = fixture(t, {
    'docs.md': '# API\n\nReturns total.\n',
    'other.md': 'Broken [ref](does-not-exist.md).\n',
    'app.ts': 'export function total(x: number) { return x + 1 }\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(runCli(f.root, ['link', 'docs.md::Returns total.', 'explains', 'app.ts::total']).status, 0)

  // Full scan sees unrelated diagnostic in other.md, yet strict check exits 0 and drifted=false.
  const fullClean = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(fullClean.status, 0, fullClean.stderr)
  const fullJson = JSON.parse(fullClean.stdout)
  assert.equal(fullJson.drifted, false)
  assert.equal(fullJson.diagnostics, 1)

  const mdClean = runCli(f.root, ['check', '--format', 'markdown'])
  assert.equal(mdClean.status, 0)
  assert(mdClean.stdout.includes('All Links Verified'))

  // Editing linked code still fails strict check with exit 2.
  f.write('app.ts', 'export function total(x: number) { return x + 2 }\n')
  const drifted = runCli(f.root, ['check', '--strict', '--json'])
  assert.equal(drifted.status, 2)
  assert.equal(JSON.parse(drifted.stdout).drifted, true)
  assert.equal(JSON.parse(drifted.stdout).pendingLinks, 1)
})

test('Markdown #heading fingerprints detect section body changes without false positives on sibling sections', async (t) => {
  const f = fixture(t, {
    'guide.md': '# Guide\n\n## Auth\n\nUses Bearer tokens.\n\n- Scope A\n- Scope B\n\n## Billing\n\nBilled monthly.\n',
    'auth.ts': 'export function verify() { return true }\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(runCli(f.root, ['link', 'guide.md::#auth', 'explains', 'auth.ts::verify']).status, 0)

  // Editing sibling section ## Billing must NOT trigger drift on ## Auth.
  f.write('guide.md', '# Guide\n\n## Auth\n\nUses Bearer tokens.\n\n- Scope A\n- Scope B\n\n## Billing\n\nBilled annually.\n')
  const sibling = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(sibling.status, 0, sibling.stdout)
  assert.equal(JSON.parse(sibling.stdout).pendingLinks, 0)

  // Editing body inside ## Auth (heading text unchanged) MUST trigger drift.
  f.write('guide.md', '# Guide\n\n## Auth\n\nUses OAuth2 tokens.\n\n- Scope A\n- Scope B\n\n## Billing\n\nBilled annually.\n')
  const bodyEdit = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(bodyEdit.status, 2)
  const bodyJson = JSON.parse(bodyEdit.stdout)
  assert.equal(bodyJson.pendingAnchors, 0)
  assert.equal(bodyJson.pendingLinks, 1)

  // Confirming the relation updates the heading fingerprint so subsequent checks pass.
  assert.equal(runCli(f.root, ['index']).status, 0)
  const rev = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(rev.links.length, 1)
  assert.equal(runCli(f.root, ['confirm', rev.links[0].link.id, rev.links[0].token]).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Inserting a new bullet under ## Auth MUST trigger drift again.
  f.write('guide.md', '# Guide\n\n## Auth\n\nUses OAuth2 tokens.\n\n- Scope C\n- Scope A\n- Scope B\n\n## Billing\n\nBilled annually.\n')
  const listInsert = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(listInsert.status, 2)
  assert.equal(JSON.parse(listInsert.stdout).pendingLinks, 1)
})

test('adjacent list insertions trigger drift on prose selections without false positives on separated paragraphs', async (t) => {
  const f = fixture(t, {
    'README.md': '#### Minimum API\n\n- v2: API 21\n- v1: API 19\n\nUnrelated note.\n',
    'app.ts': 'export function minApi() { return 21 }\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.md::L3-L4', 'explains', 'app.ts::minApi']).status, 0)

  // Editing unrelated paragraph separated by a blank line must stay clean.
  f.write('README.md', '#### Minimum API\n\n- v2: API 21\n- v1: API 19\n\nUpdated unrelated note.\n')
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Prepending a new bullet directly above the linked list block MUST trigger drift.
  f.write('README.md', '#### Minimum API\n\n- v3: API 24\n- v2: API 21\n- v1: API 19\n\nUpdated unrelated note.\n')
  const prepended = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(prepended.status, 2)
  assert.equal(JSON.parse(prepended.stdout).pendingLinks, 1)
})

test('RST and AsciiDoc parse multi-line paragraphs and section headings with #heading locators', async (t) => {
  const f = fixture(t, {
    'docs.rst': 'Teardown\n--------\n\nLine one of a wrapped\nparagraph that ends here.\n\nOther\n-----\n\nUntouched.\n',
    'spec.adoc': '== Config\n\nFirst line of adoc\nsecond line.\n\n== Other\n\nKeep.\n',
    'app.py': 'def teardown():\n    return 1\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)

  // RST wrapped paragraph is extracted as a single paragraph anchor.
  const rstAnchors = JSON.parse(runCli(f.root, ['anchors', '--path', 'docs.rst', '--kind', 'paragraph', '--json']).stdout)
  const wrapped = rstAnchors.find((a) => a.binding.exact.includes('Line one'))
  assert(wrapped)
  assert(wrapped.binding.exact.includes('paragraph that ends here.'))

  // Both #heading locators and full paragraph anchors work for .rst and .adoc.
  assert.equal(runCli(f.root, ['link', 'docs.rst::#teardown', 'explains', 'app.py::teardown']).status, 0)
  assert.equal(runCli(f.root, ['link', 'spec.adoc::#config', 'explains', 'app.py::teardown']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Editing the second line of the RST paragraph under Teardown triggers drift.
  f.write('docs.rst', 'Teardown\n--------\n\nLine one of a wrapped\nparagraph that changed.\n\nOther\n-----\n\nUntouched.\n')
  const rstDrift = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(rstDrift.status, 2)
  assert.equal(JSON.parse(rstDrift.stdout).pendingLinks, 1)

  // Editing the second line under AsciiDoc == Config triggers drift.
  f.write('docs.rst', 'Teardown\n--------\n\nLine one of a wrapped\nparagraph that ends here.\n\nOther\n-----\n\nUntouched.\n')
  f.write('spec.adoc', '== Config\n\nFirst line of adoc\nsecond line edited.\n\n== Other\n\nKeep.\n')
  const adocDrift = runCli(f.root, ['check', '--fast', '--strict', '--json'])
  assert.equal(adocDrift.status, 2)
  assert.equal(JSON.parse(adocDrift.stdout).pendingLinks, 1)
})

test('non-function top-level declarations across Go, TS, Rust, Python, and Java are extracted and detect drift', async (t) => {
  const { ws, index, link, write } = fixture(t, {
    'events.go': 'package ev\nvar EventTypes = []string{"review"}\nconst MaxEvents = 5\ntype Event struct { Name string }\n',
    'snippets.ts': 'export const INLINE = "v1"\nexport enum Mode { Fast, Safe }\n',
    'cfg.rs': 'pub const DEFAULT_PORT: u16 = 8080;\npub struct Config { pub port: u16 }\npub enum Kind { A, B }\n',
    'app.py': 'DEFAULT_TIMEOUT = 30\nclass Service:\n    def run(self):\n        return 1\n',
    'ListWrapper.java': 'public class ListWrapper {\n  public static final int MIN_API = 21;\n  public int size() { return 0; }\n}\n',
    'docs.md': 'Go events.\n\nTS inline.\n\nRust port.\n\nPy timeout.\n\nJava list.\n\nJava min api.\n',
  })
  const api = require('../dist/core.cjs')
  await index()

  const lGo = await link('docs.md::Go events.', 'explains', 'events.go::EventTypes')
  const lTs = await link('docs.md::TS inline.', 'explains', 'snippets.ts::INLINE')
  const lRs = await link('docs.md::Rust port.', 'explains', 'cfg.rs::DEFAULT_PORT')
  const lPy = await link('docs.md::Py timeout.', 'explains', 'app.py::DEFAULT_TIMEOUT')
  const lJavaCls = await link('docs.md::Java list.', 'explains', 'ListWrapper.java::ListWrapper')
  const lJavaConst = await link('docs.md::Java min api.', 'explains', 'ListWrapper.java::MIN_API')

  // Modify each non-function declaration (including adding a new method to Java class).
  write('events.go', 'package ev\nvar EventTypes = []string{"review", "comment"}\nconst MaxEvents = 5\ntype Event struct { Name string }\n')
  write('snippets.ts', 'export const INLINE = "v2"\nexport enum Mode { Fast, Safe }\n')
  write('cfg.rs', 'pub const DEFAULT_PORT: u16 = 9090;\npub struct Config { pub port: u16 }\npub enum Kind { A, B }\n')
  write('app.py', 'DEFAULT_TIMEOUT = 60\nclass Service:\n    def run(self):\n        return 1\n')
  write('ListWrapper.java', 'public class ListWrapper {\n  public static final int MIN_API = 24;\n  public int size() { return 0; }\n  public void sort() {}\n}\n')

  const after = await index()
  for (const l of [lGo, lTs, lRs, lPy, lJavaCls, lJavaConst]) {
    assert.equal(api.findLink(after, l.id).status, 'review', `Expected review for ${l.id}`)
  }
  assert.equal(api.validateWorkspace(ws, after), true)
})

test('kankei discover proposes a concise high-signal starter set (Layers 1-3), supports progressive expansion, agent hints, and MCP discover_links', async (t) => {
  const os = require('node:os')
  const { execFileSync } = require('node:child_process')
  const f = fixture(t, {
    'docs/config.md':
      '# Config\n\n## Cache Directory\n\nOverride the default cache location using `MYAPP_CACHE_DIR`.\n\n## Events\n\nEmits `com.myapp.order.created.v1` and `com.myapp.order.cancelled.v1` when orders change.\n',
    'docs/auth.md': '# Auth\n\nCall `AuthClient.verifyToken` before accepting requests.\n',
    'docs/teardown.rst': 'Teardown\n--------\n\nRegisters :meth:`.App.teardown_hook` callbacks.\n',
    'docs/rules.md': '# Rules\n\nShipping fee is flat.\n',
    'CHANGELOG.md': '# Changelog\n\nMentioned `MYAPP_CACHE_DIR` and `AuthClient.verifyToken`.\n',
    'docs/ja-JP/config.md': '# Config\n\n## Cache Directory\n\nOverride with `MYAPP_CACHE_DIR`.\n',
    'src/cache.ts': 'export function resolveCacheDir() { return process.env.MYAPP_CACHE_DIR || "/tmp" }\n',
    'src/events.go': 'package events\nvar SupportedEvents = []string{"com.myapp.order.created.v1", "com.myapp.order.cancelled.v1"}\n',
    'src/auth.ts': 'export class AuthClient {\n  verifyToken(t: string) { return t.length > 0 }\n}\n',
    'src/app.py': 'class App:\n    def teardown_hook(self, fn): return fn\n    def do_teardown_hook(self): return True\n',
    'src/rules.ts': 'export function shippingFee() { return 500 }\n',
    'tests/cache.test.ts': 'export function testCache() { return process.env.MYAPP_CACHE_DIR }\n',
  })

  // Create real git co-change history (2 commits touching docs/rules.md + src/rules.ts together).
  const git = (args) =>
    execFileSync('git', args, {
      cwd: f.root,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
      stdio: 'ignore',
    })
  git(['init', '-q'])
  git(['add', '.'])
  git(['commit', '-q', '-m', 'initial'])
  f.write('docs/rules.md', '# Rules\n\nShipping fee is flat $5.\n')
  f.write('src/rules.ts', 'export function shippingFee() { return 500 }\n')
  git(['add', 'docs/rules.md', 'src/rules.ts'])
  git(['commit', '-q', '-m', 'update shipping rule 1'])
  f.write('docs/rules.md', '# Rules\n\nShipping fee is flat $6.\n')
  f.write('src/rules.ts', 'export function shippingFee() { return 600 }\n')
  git(['add', 'docs/rules.md', 'src/rules.ts'])
  git(['commit', '-q', '-m', 'update shipping rule 2'])

  assert.equal(runCli(f.root, ['init']).status, 0)

  // 1. Starter mode respects small --limit cap and filters out CHANGELOG, locale copies, and test files.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-discover-home-'))
  t.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }))
  fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true })
  const env = { ...process.env, HOME: fakeHome, KANKEI_HOME: fakeHome }

  const starterRes = runCliWithEnv(f.root, ['discover', '--limit', '2', '--json'], env)
  assert.equal(starterRes.status, 0, starterRes.stderr)
  const starter = JSON.parse(starterRes.stdout)
  assert.equal(starter.mode, 'starter')
  assert.equal(starter.candidates.length, 2)
  assert(starter.totalCandidates >= 4, `Expected >=4 total candidates, got ${starter.totalCandidates}`)
  assert(starter.gitCommitsScanned >= 3)
  assert(starter.detectedAgents.some((a) => a.id === 'claude'))
  for (const c of starter.candidates) {
    assert(!c.docPath.includes('CHANGELOG'))
    assert(!c.docPath.includes('ja-JP'))
    assert(!c.codePath.includes('tests/'))
  }

  // Human-readable output recommends detected AI agent for review before applying.
  const plainRes = runCliWithEnv(f.root, ['discover', '--limit', '2'], env)
  assert.equal(plainRes.status, 0, plainRes.stderr)
  assert(plainRes.stdout.includes('Claude Code'))
  assert(plainRes.stdout.includes('kankei-bootstrap'))

  // 2. Apply starter batch (2 links) -> links.json valid & clean.
  const appliedRes = runCliWithEnv(f.root, ['discover', '--limit', '2', '--apply', '--json'], env)
  assert.equal(appliedRes.status, 0, appliedRes.stderr)
  const applied = JSON.parse(appliedRes.stdout)
  assert.equal(applied.applied, 2)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // 3. Running discover again enters expand mode and skips already-linked file pairs.
  const expandRes = runCliWithEnv(f.root, ['discover', '--limit', '6', '--json'], env)
  assert.equal(expandRes.status, 0, expandRes.stderr)
  const expanded = JSON.parse(expandRes.stdout)
  assert.equal(expanded.mode, 'expand')
  assert.equal(expanded.existingDurableLinks, 2)
  const appliedPairs = new Set(starter.candidates.map((c) => `${c.docPath}\0${c.codePath}`))
  for (const c of expanded.candidates) {
    assert(!appliedPairs.has(`${c.docPath}\0${c.codePath}`), 'Expand mode must skip already-linked pairs')
  }
  // Verify Layer 3 git co-change candidate surfaces for docs/rules.md <-> src/rules.ts.
  const allFound = [...starter.candidates, ...expanded.candidates]
  assert(allFound.some((c) => c.docPath === 'docs/rules.md' && c.codePath === 'src/rules.ts' && c.layers.includes('git-cochange')))
  assert(allFound.some((c) => c.docPath === 'docs/config.md' && c.codePath === 'src/events.go'))

  // 4. MCP discover_links returns structured candidates cleanly.
  const api = require('../dist/core.cjs')
  const mcpOut = await api.callMcpTool(f.ws, 'discover_links', { limit: 3 })
  assert.equal(mcpOut.mode, 'expand')
  assert(mcpOut.candidates.length >= 1 && mcpOut.candidates.length <= 3)
})

test('prose parser supports .asciidoc, masks YAML/TOML frontmatter, and resolves MkDocs/VitePress {#id} and HTML heading anchors', async (t) => {
  const f = fixture(t, {
    'docs/guide.md': [
      '---',
      'title: Context Managers',
      'sidebar_position: 2',
      '---',
      '',
      '## Context Managers { #context-managers }',
      '',
      'Use lifespan context managers to manage startup and shutdown.',
      '',
      '## <a id="legacy-api"></a>Legacy API',
      '',
      'Older hooks remain supported.',
      '',
    ].join('\n'),
    'docs/toml.md': [
      '+++',
      'title = "Hugo Doc"',
      'weight = 1',
      '+++',
      '',
      '## Overview {#custom-overview}',
      '',
      'Hugo summary body.',
      '',
    ].join('\n'),
    'docs/manual.asciidoc': [
      '= Reference Manual',
      '',
      '== Custom Mapping',
      '',
      'Mapping rules are validated at compile time.',
      '',
    ].join('\n'),
    'src/app.py': 'def run_lifespan():\n    return True\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)
  const g = f.ws.load()
  // Frontmatter must NOT be parsed as a Setext H2 heading.
  const guideHeadings = g.anchors.filter((a) => a.path === 'docs/guide.md' && a.kind === 'heading')
  assert.deepEqual(
    guideHeadings.map((a) => a.label),
    ['Context Managers', 'Legacy API'],
  )
  const tomlHeadings = g.anchors.filter((a) => a.path === 'docs/toml.md' && a.kind === 'heading')
  assert.deepEqual(
    tomlHeadings.map((a) => a.label),
    ['Overview'],
  )
  // .asciidoc is indexed as text with heading anchors (not binary asset).
  assert.equal(g.resources.find((r) => r.path === 'docs/manual.asciidoc')?.format, 'text')
  assert(g.anchors.some((a) => a.path === 'docs/manual.asciidoc' && a.kind === 'heading' && a.label === 'Custom Mapping'))

  // Explicit {#id}, HTML <a id>, and .asciidoc #heading locators all resolve cleanly.
  assert.equal(runCli(f.root, ['link', 'docs/guide.md::#context-managers', 'explains', 'src/app.py::run_lifespan']).status, 0)
  assert.equal(runCli(f.root, ['link', 'docs/guide.md::#legacy-api', 'explains', 'src/app.py::run_lifespan']).status, 0)
  assert.equal(runCli(f.root, ['link', 'docs/toml.md::#custom-overview', 'explains', 'src/app.py::run_lifespan']).status, 0)
  assert.equal(runCli(f.root, ['link', 'docs/manual.asciidoc::#custom-mapping', 'explains', 'src/app.py::run_lifespan']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Editing .asciidoc section body triggers drift.
  f.write(
    'docs/manual.asciidoc',
    '= Reference Manual\n\n== Custom Mapping\n\nMapping rules are validated at compile time and runtime.\n',
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
})

test('code parser handles .d.ts ambient namespaces, TS variance/generic signatures, Go 1.26 new(expr), and Rust struct+impl fingerprints', async (t) => {
  const f = fixture(t, {
    'types/util.d.ts': [
      'export declare namespace util {',
      '  export function getStringWidth(text: string): number;',
      '  export const DEFAULT_WIDTH: number;',
      '}',
      '',
    ].join('\n'),
    'src/variance.ts': [
      'export interface Producer<out T> {',
      '  get(): T',
      '}',
      'export function makeProducer<T>(v: T): Producer<T> { return { get: () => v } }',
      '',
    ].join('\n'),
    'src/random.ts': [
      'export interface RandomDraw {',
      '  <T>(a: T): T',
      '  <T>(b: T): T',
      '}',
      'export function createRandom() { return 42 }',
      '',
    ].join('\n'),
    'src/ptr.go': [
      'package ptr',
      'func MakeInt() *int { return new(42) }',
      '',
    ].join('\n'),
    'src/glob.rs': [
      'struct Glob;',
      'impl Flag for Glob {',
      '    fn name(&self) -> &str { "glob" }',
      '}',
      '',
    ].join('\n'),
    'docs/spec.md': '# Spec\n\n## API\n\nDocuments types, Go ptr, and Rust Glob flag.\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)
  const g = f.ws.load()
  // TS <out T> and Go 1.26 new(42) parse cleanly with zero syntax errors.
  assert(!g.diagnostics.some((d) => d.path === 'src/variance.ts' || d.path === 'src/ptr.go'))
  // .d.ts ambient namespace functions & consts get fingerprinted definition anchors.
  const dtsDef = g.anchors.find((a) => a.path === 'types/util.d.ts' && a.kind === 'definition' && a.label === 'getStringWidth')
  assert(dtsDef && dtsDef.fingerprint, 'Expected fingerprinted definition for .d.ts ambient function')
  assert(g.anchors.some((a) => a.path === 'types/util.d.ts' && a.kind === 'definition' && a.label === 'DEFAULT_WIDTH'))
  // Even when TS interface has a syntax-error call signature, valid definitions in the file are still extracted.
  assert(g.anchors.some((a) => a.path === 'src/random.ts' && a.kind === 'definition' && a.label === 'RandomDraw'))
  assert(g.anchors.some((a) => a.path === 'src/random.ts' && a.kind === 'definition' && a.label === 'createRandom'))

  // Link .d.ts ambient function and Rust unit struct Glob.
  assert.equal(runCli(f.root, ['link', 'docs/spec.md::#api', 'explains', 'types/util.d.ts::getStringWidth']).status, 0)
  assert.equal(runCli(f.root, ['link', 'docs/spec.md::#api', 'explains', 'src/glob.rs::Glob']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Modifying the Rust impl block for unit struct Glob triggers drift on `src/glob.rs::Glob`.
  f.write('src/glob.rs', 'struct Glob;\nimpl Flag for Glob {\n    fn name(&self) -> &str { "iglob" }\n}\n')
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)

  // Restore Rust file, then modify .d.ts ambient signature -> triggers drift.
  f.write('src/glob.rs', 'struct Glob;\nimpl Flag for Glob {\n    fn name(&self) -> &str { "glob" }\n}\n')
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)
  f.write(
    'types/util.d.ts',
    'export declare namespace util {\n  export function getStringWidth(text: string, tabWidth?: number): number;\n  export const DEFAULT_WIDTH: number;\n}\n',
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
})

test('per-file anchor cap warns gracefully on huge prose files and linkbase edits are never resurrected by stale cache', async (t) => {
  const manyLines = Array.from({ length: 160 }, (_, i) => `snapshot_line_${i}`).join('\n') + '\n'
  const f = fixture(t, {
    'kankei.config.json': JSON.stringify({ limits: { maxAnchorsPerFile: 100 } }),
    'snapshots/huge.txt': manyLines,
    'docs/a.md': '# Guide\n\nExplains `alpha`.\n',
    'src/a.ts': 'export function alpha() { return 1 }\nexport function beta() { return 2 }\n',
  })

  // 1. Huge .txt file exceeding maxAnchorsPerFile warns gracefully instead of crashing init.
  const initRes = runCli(f.root, ['init'])
  assert.equal(initRes.status, 0, initRes.stderr)
  const g = f.ws.load()
  assert(g.diagnostics.some((d) => d.path === 'snapshots/huge.txt' && d.message.includes('Per-file anchor limit')))

  // 2. Link alpha, then manually clear .kankei/links.json without deleting .kankei/cache/index.json.
  assert.equal(runCli(f.root, ['link', 'docs/a.md::#guide', 'explains', 'src/a.ts::alpha']).status, 0)
  const lbPath = path.join(f.root, '.kankei', 'links.json')
  assert.equal(JSON.parse(fs.readFileSync(lbPath, 'utf8')).links.length, 1)

  fs.writeFileSync(
    lbPath,
    JSON.stringify({ kankei: '0.3', resources: [], anchors: [], links: [], diagnostics: [] }, null, 2) + '\n',
  )

  // Adding a new link to beta must NOT resurrect the cleared alpha link from stale cache!
  assert.equal(runCli(f.root, ['link', 'docs/a.md::#guide', 'explains', 'src/a.ts::beta']).status, 0)
  const afterLb = JSON.parse(fs.readFileSync(lbPath, 'utf8'))
  assert.equal(afterLb.links.length, 1, 'Expected cleared link not to be resurrected from cache')
  assert(afterLb.anchors.some((a) => a.label === 'beta'))
  assert(!afterLb.anchors.some((a) => a.label === 'alpha'))
})

test('kankei discover preserves docs/en, ranks translations and templates by priority, filters stdlib/pom noise, supports RST/AsciiDoc refs, skips Rust #[test], and emits readable Symbol@L locators', async (t) => {
  const f = fixture(t, {
    'docs/en/guide.md': [
      '# Engine Guide',
      '',
      '## Custom Engine',
      '',
      'Configure `gin.Engine` and set `CUSTOM_ENGINE_MODE` for routing.',
      'Never use `fmt.Errorf`, `describe.todo`, `Locale.getDefault`, or `uv.exe`.',
      '',
    ].join('\n'),
    'docs/ja/guide.md': [
      '# エンジンガイド',
      '',
      '## カスタムエンジン',
      '',
      '`CUSTOM_ENGINE_MODE` を設定してルーティングを制御します。',
      '',
    ].join('\n'),
    'README-ja.md': '# 日本語README\n\n## 設定\n\n`CUSTOM_ENGINE_MODE` を使用します。\n',
    'changelogs/0.1.md': '# 0.1\n\nChanged `CUSTOM_ENGINE_MODE`.\n',
    'docs/rst_ref.rst': 'Double Backticks\n================\n\nCalls ``custom_rst_helper`` directly.\n',
    'docs/antora.asciidoc': '= JUnit\n\n== Lifecycle\n\nAnnotate with {CustomLifecycleMode} to share state.\n',
    'packages/create-demo/template-ts/README.md':
      '# Starter\n\n## ESLint\n\nUses `tseslint.configs.recommended` and `import.meta.dirname` and `TEMPLATE_TOKEN_KEY`.\n',
    'packages/create-demo/src/scaffold.ts': 'export function scaffold() { return process.env.TEMPLATE_TOKEN_KEY }\n',
    'eslint.config.js': 'export const cfg = "tseslint.configs.recommended"; export const dir = "import.meta.dirname";\n',
    'pom.xml': '<project><groupId>io.example.metrics</groupId><artifactId>core</artifactId></project>\n',
    'docs/metrics.md': '# Metrics\n\n## Maven\n\nArtifact `io.example.metrics` is provided.\n',
    'gin.go': 'package gin\ntype Engine struct { Mode string }\nfunc initMode() string { return "CUSTOM_ENGINE_MODE" }\n',
    'binding/validator.go': 'package binding\ntype Engine struct{}\nfunc Errorf() {}\nfunc todo() {}\nfunc getDefault() {}\nfunc exe() {}\n',
    'src/helpers.py': 'def custom_rst_helper():\n    return 1\n',
    'src/Lifecycle.java': 'public class CustomLifecycleMode {}\n',
    'src/lib.rs': [
      'pub struct DupItem;',
      'impl DupItem {',
      '    pub fn run(&self) { let _ = "DUP_RUN_ENV_VAR"; }',
      '}',
      'pub struct OtherItem;',
      'impl OtherItem {',
      '    pub fn run(&self) { let _ = "OTHER_ENV"; }',
      '}',
      '#[test]',
      'fn test_secret_env() { let _ = "RUST_TEST_ONLY_ENV"; }',
      '',
    ].join('\n'),
    'docs/rust.md': '# Rust\n\n## Runner\n\nSet `DUP_RUN_ENV_VAR` and `RUST_TEST_ONLY_ENV`.\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)

  // 1. Starter mode: docs/en/guide.md is preserved, gin.Engine resolves to gin.go (not binding/validator.go),
  //    stdlib/test-DSL/pom.xml/changelogs/Rust #[test] noise is eliminated, RST ``...`` & AsciiDoc {...} work,
  //    and non-unique Rust `run` emits readable `src/lib.rs::run@L...` instead of opaque `a_...` UUID.
  const starterRes = runCli(f.root, ['discover', '--limit', '10', '--no-git', '--json'])
  assert.equal(starterRes.status, 0, starterRes.stderr)
  const starter = JSON.parse(starterRes.stdout)
  const pairs = starter.candidates.map((c) => `${c.docPath} -> ${c.to}`)

  assert(starter.candidates.some((c) => c.docPath === 'docs/en/guide.md' && c.codePath === 'gin.go'), `Expected docs/en/guide.md -> gin.go, got: ${pairs.join(', ')}`)
  assert(!starter.candidates.some((c) => c.codePath === 'binding/validator.go'), `Unexpected stdlib/wrong-receiver match to binding/validator.go: ${pairs.join(', ')}`)
  assert(!starter.candidates.some((c) => c.docPath.startsWith('changelogs/')), `Unexpected changelog match: ${pairs.join(', ')}`)
  assert(!starter.candidates.some((c) => c.codePath === 'pom.xml'), `Unexpected pom.xml groupId noise: ${pairs.join(', ')}`)
  assert(!starter.candidates.some((c) => c.codePath === 'eslint.config.js'), `Unexpected tseslint/import.meta noise: ${pairs.join(', ')}`)
  assert(!starter.candidates.some((c) => c.codeLabel === 'test_secret_env'), `Unexpected Rust #[test] match: ${pairs.join(', ')}`)
  assert(starter.candidates.some((c) => c.docPath === 'docs/rst_ref.rst' && c.codePath === 'src/helpers.py'), `Expected RST double-backtick hit: ${pairs.join(', ')}`)
  assert(starter.candidates.some((c) => c.docPath === 'docs/antora.asciidoc' && c.codePath === 'src/Lifecycle.java'), `Expected AsciiDoc {Symbol} hit: ${pairs.join(', ')}`)
  const rustHit = starter.candidates.find((c) => c.docPath === 'docs/rust.md' && c.codePath === 'src/lib.rs')
  assert(rustHit, `Expected Rust DUP_RUN_ENV_VAR hit: ${pairs.join(', ')}`)
  assert(!rustHit.to.startsWith('a_'), `Expected readable Symbol@L locator instead of UUID, got ${rustHit.to}`)
  assert(/^src\/lib\.rs::run@L\d+$/.test(rustHit.to), `Expected Symbol@L<line> locator, got ${rustHit.to}`)

  // Templates with real same-package code are NOT banned and still surface cleanly.
  assert(
    starter.candidates.some(
      (c) => c.docPath === 'packages/create-demo/template-ts/README.md' && c.codePath === 'packages/create-demo/src/scaffold.ts',
    ),
    `Expected same-package template match to remain discoverable: ${pairs.join(', ')}`,
  )

  // 2. Priority ranking for translations: docs/en/guide.md outranks docs/ja/guide.md & README-ja.md in starter mode.
  const enIdx = starter.candidates.findIndex((c) => c.docPath === 'docs/en/guide.md')
  const jaIdx = starter.candidates.findIndex((c) => c.docPath === 'docs/ja/guide.md' || c.docPath === 'README-ja.md')
  assert(enIdx >= 0 && (jaIdx === -1 || enIdx < jaIdx), 'Primary English doc must outrank translations in starter mode')

  // 3. After linking the primary English doc to gin.go, expand mode surfaces Japanese translations for gin.go!
  assert.equal(runCli(f.root, ['link', 'docs/en/guide.md::#custom-engine', 'explains', 'gin.go::initMode']).status, 0)
  const expandRes = runCli(f.root, ['discover', '--limit', '10', '--no-git', '--json'])
  assert.equal(expandRes.status, 0, expandRes.stderr)
  const expanded = JSON.parse(expandRes.stdout)
  assert(
    expanded.candidates.some((c) => (c.docPath === 'docs/ja/guide.md' || c.docPath === 'README-ja.md') && c.codePath === 'gin.go'),
    `Expected translation doc to surface in expand mode once primary doc is linked: ${expanded.candidates.map((c) => `${c.docPath}->${c.codePath}`).join(', ')}`,
  )
  // Verify Symbol@L locator works end-to-end with `kankei link` and preserves AST fingerprint drift detection.
  assert.equal(runCli(f.root, ['link', rustHit.from, 'explains', rustHit.to]).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)
  f.write(
    'src/lib.rs',
    f.read('src/lib.rs').replace('"DUP_RUN_ENV_VAR"', '"DUP_RUN_ENV_VAR_V2"'),
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
})

test('co-linked sibling peers (e.g. primary doc + translation doc on same code) surface in review, markdown report, hooks, and MCP', async (t) => {
  const f = fixture(t, {
    'README.md': '# Guide\n\n## Install\n\nRun `installApp()` to configure hooks.\n',
    'README.ja.md': '# ガイド\n\n## インストール\n\n`installApp()` を実行してフックを設定します。\n',
    'src/install.ts': 'export function installApp() { return "hooks-v1" }\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.md::#install', 'explains', 'src/install.ts::installApp', '--note', 'English install guide']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.ja.md::#インストール', 'explains', 'src/install.ts::installApp', '--note', 'Japanese install guide']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Edit ONLY the English README; code and Japanese README remain untouched.
  f.write('README.md', '# Guide\n\n## Install\n\nRun `installApp()` to configure hooks and skills.\n')

  // 1. Fast Markdown PR report surfaces README.ja.md as a co-linked peer on src/install.ts::installApp.
  const mdRes = runCli(f.root, ['check', '--fast', '--strict', '--format', 'markdown'])
  assert.equal(mdRes.status, 2)
  assert(mdRes.stdout.includes('### Potentially Related (Co-Linked Endpoints)'))
  assert(mdRes.stdout.includes('`README.ja.md`: インストール'))
  assert(mdRes.stdout.includes('`src/install.ts`: installApp'))

  // 2. CLI `kankei review` (after index) surfaces the sibling arrow line.
  assert.equal(runCli(f.root, ['index']).status, 0)
  const revRes = runCli(f.root, ['review'])
  assert.equal(revRes.status, 0)
  assert(revRes.stdout.includes('Also linked to src/install.ts (installApp): README.ja.md (インストール)'))

  // 3. Hook drift message and MCP check_drift both surface the co-linked peer.
  const api = require('../dist/core.cjs')
  const hookRes = await api.evaluateHook({ hook_event_name: 'Stop', cwd: f.root }, { agent: 'claude', event: 'stop', root: f.root })
  assert.equal(hookRes.drifted, true)
  assert(hookRes.stdout.includes('README.ja.md'))
  assert(hookRes.stdout.includes('Also linked to `src/install.ts`'))

  const mcpDrift = await api.callMcpTool(f.ws, 'check_drift', { fast: true })
  assert.equal(mcpDrift.drifted, true)
  assert.equal(mcpDrift.review.links.length, 1)
  assert.equal(mcpDrift.review.links[0].siblings.length, 1)
  assert.equal(mcpDrift.review.links[0].siblings[0].peer.path, 'README.ja.md')
})

test('P2 improvements: fenced code block API refs, comment-only token down-weighting, extensionless Markdown links, and tooLarge top-dir hints', async (t) => {
  const f = fixture(t, {
    'README.md': [
      '# Chi Router',
      '',
      '## Quickstart',
      '',
      'See [features](./docs/features) and [nested](./docs/guide/).',
      '',
      '```go',
      'r := chi.NewRouter()',
      '```',
      '',
    ].join('\n'),
    'docs/features.md': '# Features\n\n## Flags\n\nPass `--custom-timeout` to configure timeout.\n',
    'docs/guide/index.md': '# Guide\n\nNested index page.\n',
    'chi.go': 'package chi\nfunc NewRouter() int { return 1 }\n',
    'src/flags.ts': [
      'export function commentedOnly() {',
      '  // mentions --custom-timeout in a comment only',
      '  return 0',
      '}',
      'export function realFlagHandler() {',
      '  return "--custom-timeout"',
      '}',
      '',
    ].join('\n'),
  })

  assert.equal(runCli(f.root, ['init']).status, 0)
  const g = f.ws.load()

  // 1. Extensionless relative Markdown links resolve cleanly with 0 missing-doc diagnostics.
  const missingDocDiags = g.diagnostics.filter((d) => d.message.startsWith('Missing document or heading'))
  assert.deepEqual(missingDocDiags, [], `Expected 0 missing-doc diagnostics, got: ${JSON.stringify(missingDocDiags)}`)

  // 2. Fenced code block `chi.NewRouter()` discovers README.md -> chi.go::NewRouter.
  const discRes = runCli(f.root, ['discover', '--no-git', '--limit', '8', '--json'])
  assert.equal(discRes.status, 0, discRes.stderr)
  const disc = JSON.parse(discRes.stdout)
  assert(
    disc.candidates.some((c) => c.docPath === 'README.md' && c.to === 'chi.go::NewRouter'),
    `Expected fenced code block discovery to find chi.go::NewRouter, got: ${JSON.stringify(disc.candidates)}`,
  )

  // 3. Real code token handler outranks comment-only handler for `--custom-timeout`.
  const flagHit = disc.candidates.find((c) => c.docPath === 'docs/features.md' && c.codePath === 'src/flags.ts')
  assert(flagHit && flagHit.codeLabel === 'realFlagHandler', `Expected realFlagHandler to beat commentedOnly, got: ${JSON.stringify(flagHit)}`)

  // 4. tooLarge error includes actionable `Top dirs:` guidance.
  f.write('kankei.config.json', JSON.stringify({ limits: { maxFiles: 2 } }))
  const failRes = runCli(f.root, ['index'])
  assert.notEqual(failRes.status, 0)
  assert(failRes.stderr.includes('Top dirs:'), `Expected Top dirs hint in tooLarge error, got: ${failRes.stderr}`)
})

test('CLI links and MCP list_links exclude syntax and lsp code-to-code links by default and include them on opt-in', async (t) => {
  const api = require('../dist/core.cjs')
  const f = fixture(t, {
    'docs/guide.md': '# Guide\n\n`compute` calculates totals.\n',
    'src/math.ts': 'export function compute(x: number) { return x * 2 }\n',
    'src/app.ts': 'import { compute } from "./math"\nexport function run() { return compute(3) }\n',
  })
  assert.equal(runCli(f.root, ['init']).status, 0)
  assert.equal(
    runCli(f.root, ['link', 'docs/guide.md::calculates totals.', 'explains', 'src/math.ts::compute']).status,
    0,
  )
  // Also add a capture-owned code-to-code link to verify both syntax and capture are filtered by default.
  await f.ws.update((g) =>
    api.createLink(f.ws, g, api.locate(f.ws, g, 'src/app.ts::run'), api.locate(f.ws, g, 'src/math.ts::compute'), 'references', 'capture'),
  )
  api.writeLinkbase(f.ws, f.ws.load())

  // Default CLI `kankei links` excludes syntax and capture links.
  const cliDefault = JSON.parse(runCli(f.root, ['links', '--json']).stdout)
  assert.equal(cliDefault.length, 1)
  assert.equal(cliDefault[0].owner, 'human')
  assert(!cliDefault.some((l) => l.owner === 'syntax' || l.owner === 'capture'))

  // `kankei links --all` includes syntax and capture links.
  const cliAll = JSON.parse(runCli(f.root, ['links', '--all', '--json']).stdout)
  assert(cliAll.some((l) => l.owner === 'human'))
  assert(cliAll.some((l) => l.owner === 'syntax'))
  assert(cliAll.some((l) => l.owner === 'capture'))

  // Default MCP `list_links` excludes syntax and capture links (both workspace-wide and per-locator).
  const mcpDefault = await api.callMcpTool(f.ws, 'list_links', {})
  assert.equal(mcpDefault.length, 1)
  assert.equal(mcpDefault[0].link.owner, 'human')

  const mcpLocatorDefault = await api.callMcpTool(f.ws, 'list_links', { locator: 'src/math.ts::compute', direction: 'in' })
  assert.equal(mcpLocatorDefault.length, 1)
  assert.equal(mcpLocatorDefault[0].link.owner, 'human')

  // Opt-in `includeCodeLinks: true` includes syntax and capture links.
  const mcpAll = await api.callMcpTool(f.ws, 'list_links', { includeCodeLinks: true })
  assert(mcpAll.some((x) => x.link.owner === 'syntax'))
  assert(mcpAll.some((x) => x.link.owner === 'capture'))

  const mcpLocatorAll = await api.callMcpTool(f.ws, 'list_links', {
    locator: 'src/math.ts::compute',
    direction: 'in',
    includeCodeLinks: true,
  })
  assert(mcpLocatorAll.some((x) => x.link.owner === 'syntax'))
  assert(mcpLocatorAll.some((x) => x.link.owner === 'capture'))
})

test('structured manifest sections (JSON/YAML/TOML) bind whole blocks, detect edits, and propose updated section candidates', async (t) => {
  const api = require('../dist/core.cjs')
  const f = fixture(t, {
    'README.md':
      '# App\n\n## Development\n\n```sh\nnpm test\nnpm run lint\nnpm run format:check\nnpm run build\n```\n\n## Action\n\nPass `fail-on-drift` to the workflow.\n\n## Crate\n\nUses `serde`.\n',
    'package.json': JSON.stringify(
      {
        name: 'demo',
        version: '1.0.0',
        scripts: {
          dev: 'vite',
          test: 'vitest run',
          lint: 'eslint .',
          'format:check': 'prettier --check .',
          build: 'vite build',
        },
        dependencies: { react: '19.0.0' },
      },
      null,
      2,
    ),
    'action.yml': 'name: Demo\ninputs:\n  fail-on-drift:\n    default: "false"\nruns:\n  using: node20\n',
    'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\nserde = "1.0"\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)

  // Link to JSON, YAML, and TOML sections using bare section names and #section syntax.
  assert.equal(runCli(f.root, ['link', 'README.md::#development', 'specifies', 'package.json::scripts']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.md::#action', 'explains', 'action.yml::#inputs']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.md::#crate', 'explains', 'Cargo.toml::dependencies']).status, 0)
  assert.equal(runCli(f.root, ['check', '--strict']).status, 0)

  // MCP find_anchors surfaces structured section locators for package.json.
  const sections = await api.callMcpTool(f.ws, 'find_anchors', { path: 'package.json' })
  assert(sections.some((s) => s.locator === 'package.json::scripts'))

  // Editing an unrelated section in package.json (dependencies) produces zero drift.
  f.write(
    'package.json',
    JSON.stringify(
      {
        name: 'demo',
        version: '1.0.0',
        scripts: {
          dev: 'vite',
          test: 'vitest run',
          lint: 'eslint .',
          'format:check': 'prettier --check .',
          build: 'vite build',
        },
        dependencies: { react: '19.1.0' },
      },
      null,
      2,
    ),
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Adding a script inside package.json::scripts triggers drift and proposes the updated scripts block as candidate 1.
  f.write(
    'package.json',
    JSON.stringify(
      {
        name: 'demo',
        version: '1.0.0',
        scripts: {
          dev: 'vite',
          test: 'vitest run',
          lint: 'eslint .',
          'format:check': 'prettier --check .',
          build: 'vite build',
          typecheck: 'tsc --noEmit',
        },
        dependencies: { react: '19.1.0' },
      },
      null,
      2,
    ),
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
  assert.equal(runCli(f.root, ['index']).status, 0)
  const q1 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(q1.anchors.length, 1)
  assert(q1.anchors[0].anchor.candidates[0].reason.includes('updated structured section "scripts"'))
  assert(q1.anchors[0].anchor.candidates[0].binding.exact.includes('"typecheck"'))

  // Accept candidate 1 and confirm the link -> back to zero drift.
  assert.equal(runCli(f.root, ['accept', q1.anchors[0].anchor.id, q1.anchors[0].token, '1']).status, 0)
  const q2 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(runCli(f.root, ['confirm', q2.links[0].link.id, q2.links[0].token, '--note', 'Updated scripts']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)
})

test('directory entry-list anchors (dir::entries / dir/*) drift on added/removed files while dir/ remains existence-only', async (t) => {
  const f = fixture(t, {
    'README.md': '# Demo\n\n## Examples\n\nSee `examples/` for sample programs.\n\n## Layout\n\nDirectory `examples/` holds samples.\n',
    'examples/01-hello.ope': '1 ! 72\n',
    'examples/02-echo.ope': '0 ? 1\n',
  })

  assert.equal(runCli(f.root, ['init']).status, 0)
  // Coexistence: `examples/*` (entry-list) and `examples/` (existence-only) can both exist in the same graph.
  assert.equal(runCli(f.root, ['link', 'README.md::#examples', 'explains', 'examples/*']).status, 0)
  assert.equal(runCli(f.root, ['link', 'README.md::#layout', 'explains', 'examples/']).status, 0)
  assert.equal(runCli(f.root, ['check', '--strict']).status, 0)

  // Editing file contents inside examples/ must NOT drift either examples/* or examples/.
  f.write('examples/01-hello.ope', '1 ! 72, 105\n')
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Adding a file inside examples/ MUST drift examples/* (both --fast and full) while leaving examples/ resolved.
  f.write('examples/03-new.ope', '42\n')
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
  assert.equal(runCli(f.root, ['index']).status, 0)
  const q1 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(q1.anchors.length, 1)
  assert.equal(q1.anchors[0].anchor.path, 'examples')
  assert.equal(q1.anchors[0].anchor.issue, 'Directory entries changed')
  assert.equal(q1.links.length, 1)
  assert.equal(q1.links[0].source.label, 'Examples')

  // Accept updated entries and confirm -> zero drift.
  assert.equal(runCli(f.root, ['accept', q1.anchors[0].anchor.id, q1.anchors[0].token, '1']).status, 0)
  const q2 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(runCli(f.root, ['confirm', q2.links[0].link.id, q2.links[0].token, '--note', 'Added 03-new.ope']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // Deleting a file also triggers drift.
  fs.unlinkSync(path.join(f.root, 'examples/02-echo.ope'))
  assert.equal(runCli(f.root, ['check', '--strict']).status, 2)
})

test('kankei discover matches npm scripts to package.json::scripts and doc file catalogs to dir::entries and custom-extension files', async (t) => {
  const f = fixture(t, {
    'README.md': [
      '# Opelang',
      '',
      '## Example programs',
      '',
      'The `examples` directory includes commented programs:',
      '',
      '| # | File |',
      '| - | ---- |',
      '| 1 | `01-variables.ope` |',
      '| 2 | `02-swap.ope` |',
      '| 3 | `echo.ope` |',
      '',
      '```sh',
      'npm run ope -- examples/01-variables.ope',
      '```',
      '',
      '## Development',
      '',
      '```sh',
      'npm run dev',
      'npm test',
      'npm run lint',
      'npm run format:check',
      'npm run build',
      '```',
      '',
    ].join('\n'),
    'package.json': JSON.stringify(
      {
        name: 'opelang',
        scripts: {
          dev: 'vite',
          build: 'vite build',
          ope: 'node dist/cli.js',
          test: 'vitest run',
          lint: 'eslint .',
          'format:check': 'prettier --check .',
        },
      },
      null,
      2,
    ),
    'examples/01-variables.ope': 'x = 1\n',
    'examples/02-swap.ope': 'a = 1\n',
    'examples/echo.ope': '0 ? 1\n',
  })

  const os = require('node:os')
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-discover-home2-'))
  t.after(() => fs.rmSync(fakeHome, { recursive: true, force: true }))
  const env = { ...process.env, HOME: fakeHome, KANKEI_HOME: fakeHome }

  assert.equal(runCli(f.root, ['init']).status, 0)

  const res = runCliWithEnv(f.root, ['discover', '--no-git', '--limit', '8', '--json'], env)
  assert.equal(res.status, 0, res.stderr)
  const report = JSON.parse(res.stdout)

  const scriptsCand = report.candidates.find((c) => c.to === 'package.json::scripts')
  assert(scriptsCand, `Expected package.json::scripts candidate, got: ${JSON.stringify(report.candidates)}`)
  assert.equal(scriptsCand.from, 'README.md::#development')
  assert(scriptsCand.reasons.some((r) => r.includes('format:check') && r.includes('lint')))

  const dirCand = report.candidates.find((c) => c.to === 'examples::entries')
  assert(dirCand, `Expected examples::entries candidate, got: ${JSON.stringify(report.candidates)}`)
  assert.equal(dirCand.from, 'README.md::#example-programs')

  // Scoped --path examples surfaces individual custom-extension .ope files as well.
  const scoped = JSON.parse(runCliWithEnv(f.root, ['discover', '--no-git', '--path', 'examples', '--limit', '8', '--json'], env).stdout)
  assert(scoped.candidates.some((c) => c.to === 'examples/01-variables.ope'))
  assert(scoped.candidates.some((c) => c.to === 'examples/02-swap.ope'))
  assert(scoped.candidates.some((c) => c.to === 'examples/echo.ope'))
})

test('web page / UI component sections (HTML/TSX/JSX) support #section locators, disambiguation, relocation, MCP find_anchors, and discover hints', async (t) => {
  const os = require('node:os')
  const api = require('../dist/core.cjs')
  const f = fixture(t, {
    'src/pricing.ts': 'export function calculateTotal(items: number[], shipping: number) { return items.reduce((a, b) => a + b, 0) + shipping }\n',
    'src/CheckoutPage.tsx': [
      'export function CheckoutPage() {',
      '  return (',
      '    <main>',
      '      <section id="shipping-note">',
      '        <p>Total includes shipping.</p>',
      '      </section>',
      '      <section id="promo-banner">',
      '        <p>Free returns within 30 days.</p>',
      '      </section>',
      '    </main>',
      '  )',
      '}',
      '',
    ].join('\n'),
    'src/DocsPage.tsx': [
      'const lessons = [',
      '  {',
      '    id: "arithmetic",',
      '    summary: "Arithmetic operators follow IEEE 754.",',
      '  },',
      ']',
      'export function LessonBody({ id }: { id: string }) {',
      '  switch (id) {',
      '    case "arithmetic":',
      '      return <section><p>Division by zero returns Infinity.</p></section>',
      '    default:',
      '      return null',
      '  }',
      '}',
      '',
    ].join('\n'),
    'public/checkout.html': [
      '<!doctype html>',
      '<html><body>',
      '  <section id="shipping-summary"><p>Total includes shipping.</p></section>',
      '  <h2>Refund Policy</h2>',
      '  <p>Full refund within 14 days.</p>',
      '</body></html>',
      '',
    ].join('\n'),
  })

  assert.equal(runCli(f.root, ['init']).status, 0)

  // 1. Link HTML element #id, HTML heading slug, TSX <section id="...">, and line-disambiguated TSX #id@L<line>.
  assert.equal(
    runCli(f.root, ['link', 'src/CheckoutPage.tsx::#shipping-note', 'explains', 'src/pricing.ts::calculateTotal']).status,
    0,
  )
  assert.equal(
    runCli(f.root, ['link', 'public/checkout.html::#shipping-summary', 'explains', 'src/pricing.ts::calculateTotal']).status,
    0,
  )
  assert.equal(
    runCli(f.root, ['link', 'public/checkout.html::#refund-policy', 'explains', 'src/pricing.ts::calculateTotal']).status,
    0,
  )
  // Duplicate `#arithmetic` in DocsPage.tsx requires disambiguation and resolves cleanly with `@L<line>`.
  const ambig = runCli(f.root, ['link', 'src/DocsPage.tsx::#arithmetic', 'explains', 'src/pricing.ts::calculateTotal'])
  assert.notEqual(ambig.status, 0)
  assert(ambig.stderr.includes('@L'))
  assert.equal(
    runCli(f.root, ['link', 'src/DocsPage.tsx::#arithmetic@L9', 'explains', 'src/pricing.ts::calculateTotal']).status,
    0,
  )
  assert.equal(runCli(f.root, ['check', '--strict']).status, 0)

  // 2. MCP find_anchors surfaces web section locators for both TSX and HTML.
  const tsxAnchors = await api.callMcpTool(f.ws, 'find_anchors', { path: 'src/DocsPage.tsx' })
  assert(tsxAnchors.some((a) => a.locator === 'src/DocsPage.tsx::#arithmetic@L2'))
  assert(tsxAnchors.some((a) => a.locator === 'src/DocsPage.tsx::#arithmetic@L9'))
  const htmlAnchors = await api.callMcpTool(f.ws, 'find_anchors', { path: 'public/checkout.html' })
  assert(htmlAnchors.some((a) => a.locator === 'public/checkout.html::#shipping-summary'))
  assert(htmlAnchors.some((a) => a.locator === 'public/checkout.html::#refund-policy'))

  // 3. Editing an unrelated section in CheckoutPage.tsx causes ZERO drift on #shipping-note.
  f.write(
    'src/CheckoutPage.tsx',
    [
      'export function CheckoutPage() {',
      '  return (',
      '    <main>',
      '      <section id="shipping-note">',
      '        <p>Total includes shipping.</p>',
      '      </section>',
      '      <section id="promo-banner">',
      '        <p>Free returns within 60 days.</p>',
      '      </section>',
      '    </main>',
      '  )',
      '}',
      '',
    ].join('\n'),
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // 4. Editing inside #shipping-note triggers drift and proposes the updated web section as candidate 1.
  f.write(
    'src/CheckoutPage.tsx',
    [
      'export function CheckoutPage() {',
      '  return (',
      '    <main>',
      '      <section id="shipping-note">',
      '        <p>Total excludes shipping.</p>',
      '      </section>',
      '      <section id="promo-banner">',
      '        <p>Free returns within 60 days.</p>',
      '      </section>',
      '    </main>',
      '  )',
      '}',
      '',
    ].join('\n'),
  )
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 2)
  assert.equal(runCli(f.root, ['index']).status, 0)
  const q1 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(q1.anchors.length, 1)
  assert(q1.anchors[0].anchor.candidates[0].reason.includes('updated web section "#shipping-note"'))
  assert(q1.anchors[0].anchor.candidates[0].binding.exact.includes('Total excludes shipping.'))
  assert.equal(runCli(f.root, ['accept', q1.anchors[0].anchor.id, q1.anchors[0].token, '1']).status, 0)
  const q2 = JSON.parse(runCli(f.root, ['review', '--json']).stdout)
  assert.equal(runCli(f.root, ['confirm', q2.links[0].link.id, q2.links[0].token, '--note', 'Updated shipping note']).status, 0)
  assert.equal(runCli(f.root, ['check', '--fast', '--strict']).status, 0)

  // 5. Discover detects webPages without generating speculative links:
  //    - Without configured AI agent: prints 1 representative CLI section-link command hint.
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-web-noagent-'))
  t.after(() => fs.rmSync(emptyHome, { recursive: true, force: true }))
  const noAgentEnv = { ...process.env, HOME: emptyHome, KANKEI_HOME: emptyHome }
  const discNoAgentJson = JSON.parse(runCliWithEnv(f.root, ['discover', '--no-git', '--json'], noAgentEnv).stdout)
  assert(discNoAgentJson.webPages.some((w) => w.path === 'src/CheckoutPage.tsx'))
  assert(discNoAgentJson.webPages.some((w) => w.path === 'public/checkout.html'))
  const discNoAgentText = runCliWithEnv(f.root, ['discover', '--no-git'], noAgentEnv).stdout
  assert(discNoAgentText.includes('Web pages / UI components detected'))
  assert(discNoAgentText.includes("kankei link '"))

  //    - With a configured AI agent: points to the agent instead of the manual CLI command.
  const agentHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-web-agent-'))
  t.after(() => fs.rmSync(agentHome, { recursive: true, force: true }))
  const agentEnv = { ...process.env, HOME: agentHome, KANKEI_HOME: agentHome }
  assert.equal(runCliWithEnv(f.root, ['install', '--target', 'claude', '--scope', 'local', '--yes'], agentEnv).status, 0)
  fs.mkdirSync(path.join(agentHome, '.claude'), { recursive: true })
  const discAgentText = runCliWithEnv(f.root, ['discover', '--no-git'], agentEnv).stdout
  assert(discAgentText.includes('Web pages / UI components detected'))
  assert(discAgentText.includes('Ask your AI agent'))
  assert(!discAgentText.includes("kankei link '"))
})






