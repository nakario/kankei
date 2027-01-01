const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture, api } = require('./helpers.cjs')
const { spawnSync } = require('node:child_process')
const path = require('node:path'),
  fs = require('node:fs')
function invoke(f, args, input) {
  const result = spawnSync(process.execPath, [path.resolve('dist/cli.cjs'), ...args], {
    cwd: f.root,
    input,
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return result
}
test('JSON-RPC process handles notifications and errors while preserving request ordering', (t) => {
  const f = fixture(t, { 'a.md': 'Hello', 'b.txt': 'World' })
  const msg = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  const input =
    [
      '{',
      msg(1, 'initialize'),
      msg(undefined, 'workspace/index'),
      msg(2, 'anchor/list', { path: 'a.md', byte: 2 }),
      msg(3, 'bad'),
      msg(4, 'workspace/check'),
      msg(5, 'anchor/list', []),
    ].join('\n') + '\n'
  const r = invoke(f, ['serve'], input)
  assert.equal(r.status, 0, r.stderr)
  const results = r.stdout
    .trim()
    .split('\n')
    .map((v) => JSON.parse(v))
  assert.equal(results.length, 6)
  assert.equal(results[0].error.code, -32700)
  assert.equal(results[1].result.positionEncoding, 'utf-8')
  assert.equal(results[2].result[0].label, 'Hello')
  assert.equal(results[3].error.code, -32601)
  assert.equal(results[4].result.files, 2)
  assert.equal(results[5].error.code, -32602)
})
test('RPC provides adapter batch import with all-or-nothing revision checks', async (t) => {
  const { ws, index } = fixture(t, { 'n.txt': '日本語', 'a.py': 'def price(): pass' })
  const g = await index()
  const to = g.anchors.find((a) => a.label === 'price').id
  const from = g.anchors.find((a) => a.path === 'n.txt')
  const source = {
    path: from.path,
    selector: { kind: 'text', start: 0, end: 3 },
    revision: from.binding.revision,
  }
  const batch = (refs) => api.dispatch(ws, 'adapter/references', { references: refs })
  const ref = { source, target: to }
  await assert.rejects(batch([ref, { source: { ...source, revision: 'old' }, target: to }]), {
    code: 'revisionMismatch',
  })
  assert.deepEqual(ws.load(), g)
  const [link] = await batch([ref])
  assert.equal(link.owner, 'capture')
  const links = await api.dispatch(ws, 'link/list', { id: to, direction: 'in' })
  assert.equal(links[0].other.binding.exact, '日')
  assert.equal((await api.dispatch(ws, 'link/remove', { id: link.id })).id, link.id)
  assert.equal(ws.load().links.length, 0)
})
test('CLI handles portable JSON, stale revisions, strict review status and version', (t) => {
  const f = fixture(t, 'shop')
  const cli = (...args) => invoke(f, [...args, '--json'])
  assert.equal(cli('--version').stdout.trim(), '0.6.0')
  assert.equal(JSON.parse(cli('index').stdout).files, 7)
  assert.equal(JSON.parse(cli('import', 'shop.kankei').stdout).added, 3)
  assert.equal(JSON.parse(cli('links', 'pricing.py::amount', '--in').stdout).length, 2)
  assert.equal(JSON.parse(cli('links', 'pricing.py::amount', '--in', '--all').stdout).length, 3)
  assert.equal(JSON.parse(cli('export').stdout).links.length, 3)
  f.write('guide.md', '書き換え')
  const stale = cli('check', '--no-sync')
  assert.equal(stale.status, 1)
  assert.equal(JSON.parse(stale.stderr).code, 'revisionMismatch')
  const autoCheck = cli('check', '--strict')
  assert.equal(autoCheck.status, 2)
  assert.equal(JSON.parse(autoCheck.stdout).drifted, true)
  assert.equal(cli('index', '--strict').status, 2)
  assert(JSON.parse(cli('review').stdout).anchors.length)
})
test('invalid snapshots, path traversal, symlinks and concurrent writers fail closed', async (t) => {
  const { ws, index, link, root, write } = fixture(t, { 'n.txt': 'One', 'b.txt': 'Two' })
  await index()
  for (const name of [
    '../outside',
    'a/../../a',
    '/abs',
    'C:\\secret',
    'x/.kankei/index.json',
    'x//y',
    'x/.git/something',
    'con',
    'dir/.. ',
  ])
    assert.throws(() => ws.read(name), { code: 'unsafePath' })
  if (process.platform !== 'win32') {
    fs.symlinkSync('n.txt', path.join(root, 's.txt'))
    assert.throws(() => ws.read('s.txt'), { code: 'unsafePath' })
  }
  const l = await link('n.txt::One', 'explains', 'b.txt::Two')
  assert.equal((await link('n.txt::One', 'explains', 'b.txt::Two')).id, l.id)
  const g = ws.load()
  for (const change of [
    (o) => (o.anchors[0].path = '../other'),
    (o) => (o.links[0].target = 'missing'),
    (o) => o.anchors.push(o.anchors[0]),
    (o) => (o.anchors[0].binding.end = 16),
    (o) => (o.anchors[0].status = 'review'),
    (o) => (o.kankei = '1.0'),
  ]) {
    const invalid = structuredClone(g)
    change(invalid)
    assert.throws(() => api.checkGraph(invalid), { code: 'invalidGraph' })
  }
  write('.kankei/cache/write.lock', '9999')
  await assert.rejects(index(), { code: 'busy' })
  fs.unlinkSync(path.join(root, '.kankei/cache/write.lock'))
  assert.deepEqual(ws.load(), g)
  await assert.rejects(
    ws.update((o) => {
      o.anchors = []
    }),
    { code: 'invalidGraph' },
  )
  assert.deepEqual(ws.load(), g)
})
test('both ignore files, excluded directories, and malformed inputs produce controlled results', async (t) => {
  const { index, write, ws } = fixture(t, {
    'a.txt': 'Visible',
    'b.txt': 'Ignored',
    'c.txt': 'Ignored',
    '.github/guide.md': '# CI Guide\n\nSee [ci](workflows/ci.yml).\n',
    '.github/workflows/ci.yml': 'name: CI\n',
    '.venv/e.txt': 'virtualenv',
    '.cache/f.txt': 'cache',
    '.env': 'SECRET=1\n',
    'node_modules/d.txt': 'vendor',
    '.gitignore': 'b.txt\n',
    '.kankeiignore': 'c.txt\n',
    'bad.txt': Buffer.from([255, 0]),
  })
  const g = await index()
  assert.deepEqual(
    g.resources.map((r) => r.path).sort(),
    ['.github/guide.md', '.github/workflows/ci.yml', 'a.txt'],
  )
  assert.equal(g.diagnostics.length, 1)
  write('kankei.config.json', '{"services":[{"name":"x"}]}')
  await assert.rejects(index(), { code: 'badConfig' })
  assert.deepEqual(ws.load(), g)
})
