const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { fixture, api } = require('./helpers.cjs')
test('before/after vectors from the original 0.1 proposal survive conversion to 0.2', async (t) => {
  const scenario = require('../scenario.json')
  const { index, ws, write, link } = fixture(t, scenario.files)
  write(
    'kankei.config.json',
    JSON.stringify({ services: [{ name: 'shop', clients: ['client.ts'], servers: ['server.py'] }] }),
  )
  await index()
  const l = await link('guide.md::合計額には送料を含みます。', 'explains', 'server.py::bytes=4,10')
  const expected = scenario.steps[0]
  write(expected.path, expected.content)
  const after = await index()
  for (const b of Object.values(expected.expectedBindings)) {
    const a = after.anchors.find((e) => e.binding.start === b.start && e.path === 'server.py')
    for (const [k, v] of Object.entries(b)) assert.equal(a.binding[k], v)
  }
  assert.equal(api.related(ws, after, l.target, 'in').length, 2)
  assert.equal(after.links.filter((e) => e.rel === 'calls').length, 1)
  const tokens = []
  for (const step of scenario.steps.slice(1, 3)) {
    write(step.path, step.content)
    const r = api.review(await index())
    assert.equal(r.anchors[0].anchor.id, l.source)
    tokens.push(r.anchors[0].token)
    const c = r.anchors[0].anchor.candidates[0]
    for (const [k, v] of Object.entries(step.proposal)) assert.equal(c.binding[k], v)
  }
  await assert.rejects(
    ws.update((g) => api.accept(ws, g, l.source, tokens[0], 0)),
    { code: scenario.steps[3].expected.error },
  )
  const a = await ws.update((g) => api.accept(ws, g, l.source, tokens[1], 0))
  assert.equal(a.status, scenario.steps[4].expected.status)
  assert.equal(api.findLink(ws.load(), l.id).status, scenario.steps[4].expected.linkStatus)
})
test('check detects extra files and changed scope even when existing files match', async (t) => {
  const { ws, index, write } = fixture(t, { 'n.txt': 'A' })
  const before = await index()
  write('x.md', 'Hello')
  assert.throws(() => api.validateWorkspace(ws, before), { code: 'revisionMismatch' })
  const g = await index()
  write('kankei.config.json', '{"mentions":true}')
  assert.throws(() => api.validateWorkspace(ws, g), { code: 'revisionMismatch' })
  assert(api.validateWorkspace(ws, await index()))
})
test('missing links can be explicitly retired and no longer block the queue', async (t) => {
  const { ws, index, link, root } = fixture(t, { 'a.txt': 'One', 'b.txt': 'Two' })
  await index()
  const l = await link('a.txt', 'explains', 'b.txt')
  fs.unlinkSync(path.join(root, 'b.txt'))
  const q = api.review(await index())
  assert.equal(q.anchors.length, 1)
  await ws.update((g) => api.decide(ws, g, l.id, q.links[0].token, 'retire'))
  const after = await index()
  assert.equal(api.stats(after).pendingAnchors, 0)
  assert.equal(api.review(after).anchors.length, 0)
})
test('an explicit rebind changes the path without changing the anchor ID', async (t) => {
  const { ws, index, link, root, write } = fixture(t, { 'a.txt': 'One', 'b.txt': 'Two' })
  await index()
  const l = await link('a.txt::One', 'explains', 'b.txt::Two')
  fs.unlinkSync(path.join(root, 'b.txt'))
  write('other.txt', 'Text three.')
  const q = api.review(await index())
  await ws.update((g) =>
    api.accept(ws, g, l.target, q.anchors[0].token, api.locate(ws, g, 'other.txt::three')),
  )
  await ws.update((g) => api.decide(ws, g, l.id, api.review(g).links[0].token, 'confirm'))
  const after = await index()
  assert.equal(api.findAnchor(after, l.target).path, 'other.txt')
  assert.equal(api.findLink(after, l.id).status, 'active')
})
test('links hidden by syntax changes are not jump targets', async (t) => {
  const { ws, index, write, link } = fixture(t, { 'a.py': 'def a(): pass', 'b.txt': 'Two' })
  await index()
  const l = await link('b.txt::Two', 'explains', 'a.py::bytes=4,5')
  write('a.py', 'def c(): return 1')
  const after = await index()
  assert.equal(api.related(ws, after, l.source).length, 0)
  assert.equal(api.findLink(after, l.id).status, 'review')
  assert.throws(() => api.related(ws, after, l.target), { code: 'needsReview' })
})

test('changing the surrounding sentence requires relation review even when the selected quote remains', async (t) => {
  const { index, link, write } = fixture(t, { 'n.txt': '送料あり', 'b.txt': 'Two' })
  await index()
  const l = await link('n.txt::送料', 'explains', 'b.txt::Two')
  write('n.txt', '送料なし')
  const after = await index()
  assert.equal(api.findAnchor(after, l.source).status, 'resolved')
  assert.equal(api.findLink(after, l.id).status, 'review')
})
test('a stale quote is rejected before the model adapter is invoked', async (t) => {
  const { ws, index, link, write } = fixture(t, { 'a.md': 'A word', 'b.txt': 'Other' })
  await index()
  const l = await link('a.md::A word', 'explains', 'b.txt::Other')
  write('a.md', 'Another word')
  const queue = api.review(await index())
  let calls = 0
  const request = () =>
    api.suggest(
      ws,
      l.source,
      'example',
      async () => {
        calls++
        return 1
      },
      {
        token: queue.anchors[0].token,
        revision: ws.load().resources.find((f) => f.path === 'a.md').revision,
      },
    )
  write('a.md', 'Different contents')
  await assert.rejects(request(), { code: 'revisionMismatch' })
  assert.equal(calls, 0)
})
test('the resource length, candidate status and selector type are validated independently', async (t) => {
  const { ws, index } = fixture(t, { 'readme.md': 'test' })
  const g = await index()
  const a = structuredClone(g)
  a.resources[0].size += 1
  assert.throws(() => api.validateWorkspace(ws, a), { code: 'invalidGraph' })
  const b = structuredClone(g)
  b.anchors[0].status = 'review'
  assert.throws(() => api.checkGraph(b), { code: 'invalidGraph' })
  const c = structuredClone(g)
  c.anchors[0].kind = 'region'
  assert.throws(() => api.checkGraph(c), { code: 'invalidGraph' })
})
