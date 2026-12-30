const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture, api } = require('./helpers.cjs')
const byOwner = (g, name) =>
  g.links
    .filter((l) => l.owner === name)
    .map((l) => [api.findAnchor(g, l.source).label, api.findAnchor(g, l.target).label])
test('polyglot example covers imported JS aliases, Rust, Java, cross-file Go and mentions', async (t) => {
  const { index } = fixture(t, 'polyglot')
  const g = await index()
  assert.deepEqual(
    byOwner(g, 'syntax').sort(),
    [
      ['points', 'points'],
      ['shipping', 'shipping'],
      ['tax', 'tax'],
      ['yen', 'currency'],
    ].sort(),
  )
  assert.equal(byOwner(g, 'mentions').length, 4)
})
test('never conflates duplicate calls in one file, skipping comments and string contents', async (t) => {
  const { index } = fixture(t, { 'x.py': '# あ😀x()\r\ndef x(): pass\r\nx(); x()\r\nprint("x()")' })
  const g = await index(),
    calls = g.links.map((l) => api.findAnchor(g, l.source))
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0].id, calls[1].id)
  assert.equal(calls[1].binding.start - calls[0].binding.start, 5)
  assert.equal(calls[0].binding.exact, 'x')
})
test('multiple HTTP methods are distinguished, and never auto-connected without opt-in', async (t) => {
  const { index, write } = fixture(t, {
    'main.py': '@app.get("/pay")\ndef read(): pass\n@app.post("/pay")\ndef create(): pass',
    'web.ts':
      'fetch("/pay"); fetch("/pay", {method: "POST"}); fetch("/pay",opts); fetch("/pay", {...opts}); fetch(url);',
  })
  assert.equal((await index()).links.length, 0)
  const svc = { name: 'shop', clients: ['web.ts'], servers: ['main.py'] }
  const config = (services) => write('kankei.config.json', JSON.stringify({ services }))
  config([svc])
  assert.deepEqual(byOwner(await index(), 'http'), [
    ['GET /pay', 'read'],
    ['POST /pay', 'create'],
  ])
  config([svc, { ...svc, name: 'other' }])
  const g = await index()
  assert.equal(g.links.length, 0)
  assert.equal(g.diagnostics.length, 2)
})
test('ambiguity, shadowed parameters and member calls do not cross-bind', async (t) => {
  const { index } = fixture(t, {
    'x.ts': 'function tax(){} function inline(tax: any){tax()} obj.tax()',
    'y.py': 'def tax(): pass\nx.tax()',
    'readme.txt': 'See `tax`',
    'kankei.config.json': '{"mentions":true}',
  })
  const g = await index()
  assert.equal(g.links.length, 0)
  assert.equal(g.diagnostics.length, 1)
})
test('TSX and UTF-8 symbols, Markdown anchors, file links, and code fences', async (t) => {
  const { index, ws } = fixture(t, {
    'm.tsx': 'function price(){return 3} export const Render = () => <i>{price()}</i>',
    'a b.md': 'Title\n=====\n## 価格一覧\n',
    'guide.md':
      '# 🛍️ Shop\r\n\r\n[一覧](a%20b.md#価格一覧) and [full](a%20b.md) `price`\r\n\r\n```md\r\n[fake](bad) `price`\r\n```',
    'kankei.config.json': '{"mentions":true}',
  })
  const g = await index()
  assert(api.validateWorkspace(ws, g))
  assert.equal(byOwner(g, 'syntax').length, 1)
  assert.deepEqual(
    byOwner(g, 'markdown').map((v) => v[1]),
    ['価格一覧', 'a b.md'],
  )
  assert.equal(byOwner(g, 'mentions').length, 1)
  assert.deepEqual(g.diagnostics, [])
})
test('syntax failure suspends generated edges and preserves manual links for review', async (t) => {
  const { index, link, write } = fixture(t, { 'a.py': 'def main(): pass\nmain()', 'n.txt': 'Manual' })
  await index()
  const l = await link('n.txt::Manual', 'explains', 'a.py::bytes=4,8')
  write('a.py', 'def main(\nmain()')
  const g = await index()
  assert(g.diagnostics.length)
  assert.equal(api.findLink(g, l.id).status, 'review')
  assert(g.links.every((l) => l.status === 'review'))
  write('a.py', 'def main(): pass\nmain()')
  const repaired = await index()
  assert.equal(byOwner(repaired, 'syntax').length, 1)
  assert.equal(api.findLink(repaired, l.id).status, 'review')
})
test('a label can be linked without changing either file, even without a syntax plugin', async (t) => {
  const { index, link, ws, read } = fixture(t, { 'a.sql': 'select 1;\n', 'notes.txt': 'query' })
  await index()
  const l = await link('notes.txt::query', 'documents', 'a.sql::select 1')
  const g = await index()
  assert.equal(api.findLink(g, l.id).status, 'active')
  assert.equal(read('a.sql'), 'select 1;\n')
  assert(api.validateWorkspace(ws, g))
})
test('local Markdown file links can target arbitrary formats but never bypass ignore rules', async (t) => {
  const { ws, index, write } = fixture(t, {
    'docs/a.md':
      '[Schema](../schema.json) [Data](../data.bin) [Ignored](../secret.csv) [External](https://example.org)',
    'schema.json': '{}',
    'data.bin': Buffer.from([0, 255]),
    'secret.csv': 'secret',
    '.kankeiignore': 'secret.csv\n',
  })
  const g = await index()
  assert.deepEqual(g.resources.map((r) => r.path).sort(), ['data.bin', 'docs/a.md', 'schema.json'])
  assert.equal(g.links.length, 2)
  assert.equal(g.diagnostics.length, 1)
  assert(api.validateWorkspace(ws, g))
  write('docs/a.md', 'No more links.')
  assert.deepEqual(
    (await index()).resources.map((r) => r.path),
    ['docs/a.md'],
  )
})
