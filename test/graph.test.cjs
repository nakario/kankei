const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture, api } = require('./helpers.cjs')
const fs = require('node:fs'),
  path = require('node:path')

test('UTF-8 bytes and UTF-16 positions round trip even across BOM, CRLF, combining marks and astral characters', () => {
  const s = '\ufeff😀x\r\nか\u3099€\nZ',
    d = new api.Document('p.txt', Buffer.from(s))
  let offset = 0
  for (const char of s) {
    assert.equal(d.byte(offset), Buffer.byteLength(s.slice(0, offset)))
    assert.equal(d.utf16(d.byte(offset)), offset)
    offset += char.length
  }
  assert.deepEqual(d.position(7), { line: 0, character: 2 })
  assert.deepEqual(d.position(10), { line: 1, character: 0 })
  assert.throws(() => d.byte(2), { code: 'badRange' })
  assert.throws(() => d.utf16(4), { code: 'badRange' })
  assert.throws(() => d.bind({ kind: 'text', start: 3, end: 4 }), { code: 'badRange' })
  assert.equal(d.range(3, 4).exact, 'x')
})
test('shop: transportable links merge into freshly generated IDs, idempotent indexing and reverse navigation', async (t) => {
  const { ws, index, importShop, read } = fixture(t, 'shop')
  const g = await index()
  assert.equal(g.links.length, 5)
  assert.deepEqual(await importShop(), { added: 3 })
  assert.deepEqual(await importShop(), { added: 0 })
  const a = ws.load()
  assert.equal(a.links.length, 8)
  const next = await index()
  assert.equal(api.validateWorkspace(ws, next), true)
  assert.deepEqual(next.links.map((l) => l.id).sort(), a.links.map((l) => l.id).sort())
  const id = api.resolveLocator(ws, next, 'pricing.py::amount')
  assert.deepEqual(
    api
      .related(ws, next, id, 'in')
      .map((x) => x.link.rel)
      .sort(),
    ['explains', 'references', 'verifies'],
  )
  assert.equal(api.related(ws, next, id, 'out').length, 0)
  assert(next.links.some((l) => l.owner === 'http' && l.evidence === 'shop GET /total'))
  assert(next.links.some((l) => l.owner === 'markdown' && api.findAnchor(next, l.target).label === 'Shipping Fee'))
  assert.equal(api.portable(next).links.length, 3)
  assert.equal(read('guide.md'), fs.readFileSync('examples/shop/guide.md', 'utf8'))
})
test('rename the definition and use, preserving the directed edge IDs and all backlinks', async (t) => {
  const { ws, index, importShop, write, read } = fixture(t, 'shop')
  await index()
  await importShop()
  const g = ws.load(),
    id = api.resolveLocator(ws, g, 'pricing.py::amount')
  for (const file of ['pricing.py', 'server.py']) write(file, read(file).replaceAll('amount', 'order_amount'))
  assert.throws(() => api.related(ws, g, id), { code: 'revisionMismatch' })
  const next = await index()
  assert.equal(api.resolveLocator(ws, next, 'pricing.py::order_amount'), id)
  assert.deepEqual(
    api
      .related(ws, next, id)
      .map((x) => x.link.id)
      .sort(),
    g.links
      .filter((l) => l.target === id)
      .map((l) => l.id)
      .sort(),
  )
  assert.equal(api.findAnchor(next, id).binding.end, 16)
})
test('content changes require separate location and meaning approval, with stale answers rejected', async (t) => {
  const { ws, index, importShop, write, read } = fixture(t, 'shop')
  await index()
  await importShop()
  const before = ws.load(),
    link = before.links.find((l) => l.rel === 'explains')
  const old = read('guide.md')
  write('guide.md', old.replace('The total includes shipping.', 'Displayed total includes shipping.'))
  const pending = api.review(await index())
  const item = pending.anchors.find((x) => x.anchor.id === link.source)
  assert.equal(item.anchor.status, 'review')
  assert.equal(item.anchor.candidates[0].binding.exact, 'Displayed total includes shipping.')
  write('guide.md', old.replace('The total includes shipping.', 'Displayed total excludes shipping.'))
  await assert.rejects(
    ws.update((g) => api.accept(ws, g, link.source, item.token, 0)),
    { code: 'revisionMismatch' },
  )
  const current = api.review(await index())
  const changed = current.anchors.find((x) => x.anchor.id === link.source)
  assert.notEqual(changed.token, item.token)
  assert.equal(changed.anchor.candidates[0].binding.exact, 'Displayed total excludes shipping.')
  await assert.rejects(
    ws.update((g) => api.accept(ws, g, link.source, item.token, 0)),
    { code: 'revisionMismatch' },
  )
  const token = current.links.find((x) => x.link.id === link.id).token
  await assert.rejects(
    ws.update((g) => api.decide(ws, g, link.id, token, 'confirm')),
    { code: 'needsReview' },
  )
  await ws.update((g) => api.accept(ws, g, link.source, changed.token, 0))
  assert.equal(api.findLink(ws.load(), link.id).status, 'review')
  await assert.rejects(
    ws.update((g) => api.decide(ws, g, link.id, token, 'confirm')),
    { code: 'revisionMismatch' },
  )
  await ws.update((g) =>
    api.decide(ws, g, link.id, api.review(g).links.find((x) => x.link.id === link.id).token, 'retire'),
  )
  assert.equal(api.findLink(await index(), link.id).status, 'retired')
})
test('unchanged file moves retain IDs, missing or recreated definitions must not silently acquire a manual link', async (t) => {
  const { ws, index, write, link, root } = fixture(t, {
    'a.py': 'def sum_x(x): return x',
    'guide.md': 'Documented',
  })
  await index()
  const l = await link('guide.md::Documented', 'explains', 'a.py::sum_x')
  fs.renameSync(path.join(root, 'a.py'), path.join(root, 'b.py'))
  assert.equal(api.findAnchor(await index(), l.target).path, 'b.py')
  fs.unlinkSync(path.join(root, 'b.py'))
  assert.equal(api.findAnchor(await index(), l.target).status, 'unresolved')
  write('b.py', 'def sum_x(x): return x')
  const g = await index()
  assert.equal(api.findLink(g, l.id).status, 'review')
  assert.notEqual(api.findAnchor(g, l.target).status, 'resolved')
})
test('non-unique quotes never pick the first result by default', async (t) => {
  const { ws, index, write, link } = fixture(t, { 'a.txt': 'tea', 'b.txt': 'A clue.' })
  await index()
  const l = await link('a.txt::tea', 'explains', 'b.txt::clue')
  write('b.txt', 'clue or clue')
  const g = await index()
  assert.throws(() => api.locate(ws, g, 'b.txt::clue'), { code: 'ambiguous' })
  assert.equal(api.findAnchor(g, l.target).candidates.length, 2)
  assert.equal(api.findLink(g, l.id).status, 'review')
})
test('shift a manual UTF-8 selection, preserve user ID; reject stale body changes for explained code', async (t) => {
  const { index, write, link } = fixture(t, { 'a.txt': 'abc 送料。', 'b.py': 'def tax(x): return x' })
  await index()
  const l = await link('a.txt::送料', 'explains', 'b.py::tax')
  write('a.txt', '😀\nabc 送料。')
  assert.equal(api.findAnchor(await index(), l.source).binding.start, 9)
  write('b.py', 'def tax(x): return 2*x')
  const g = await index()
  assert.equal(api.findAnchor(g, l.target).status, 'resolved')
  assert.equal(api.findLink(g, l.id).status, 'review')
})
test('manual PNG region bounds and whole binary file, then a changed image needs approval', async (t) => {
  const { ws, index, write, link, root } = fixture(t, 'shop')
  write('record.bin', Buffer.from([0, 255, 0]))
  await index()
  await assert.rejects(link('checkout.png::xywh=100,100,800,20', 'describes', 'record.bin'), {
    code: 'badRange',
  })
  const l = await link('checkout.png::xywh=32,32,40,40', 'describes', 'record.bin')
  const g = await index()
  assert(api.validateWorkspace(ws, g))
  fs.appendFileSync(path.join(root, 'checkout.png'), 'new')
  assert.equal(api.findAnchor(await index(), l.source).status, 'review')
})
test('local Ollama adapter accepts only an existing line, keeps it pending, refuses stale inference', async (t) => {
  const { ws, index, write, link } = fixture(t, { 'old.txt': 'original', 'code.py': 'def code(): pass' })
  await index()
  const l = await link('old.txt::original', 'explains', 'code.py::code')
  write('old.txt', 'new\nanother line')
  await index()
  await assert.rejects(
    api.suggest(ws, l.source, 'demo', async () => 99),
    { code: 'badResponse' },
  )
  const x = await api.suggest(ws, l.source, 'demo', async (_, prompt) => {
    assert(prompt.includes('original'))
    return 2
  })
  assert.equal(x.anchor.candidates[0].binding.exact, 'another line')
  assert.equal(x.anchor.status, 'review')
  await assert.rejects(
    api.suggest(ws, l.source, 'demo', async () => {
      write('old.txt', 'stale')
      return 1
    }),
    { code: 'revisionMismatch' },
  )
})
test('unknown extension binding kinds preserve fields across moves, reject invalid pairings, and require review on edits', async (t) => {
  const { ws, index, write, root } = fixture(t, {
    'spec.pdf': Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'),
    'transcript.txt': '00:01:00 Pricing rules overview\n',
    'code.py': 'def price(): return 100\n',
  })
  const base = await index()
  const pdf = ws.read('spec.pdf').info
  const transcript = base.resources.find((r) => r.path === 'transcript.txt')
  const code = base.resources.find((r) => r.path === 'code.py')
  const defAnchor = base.anchors.find((a) => a.path === 'code.py' && a.kind === 'definition')
  const pdfBinding = {
    kind: 'pdf-rect',
    revision: pdf.revision,
    page: 2,
    x: 12,
    y: 34,
    width: 240,
    height: 48,
  }
  const timeBinding = {
    kind: 'time-range',
    revision: transcript.revision,
    startMs: 60000,
    endMs: 95000,
  }
  const incoming = {
    kankei: '0.3',
    resources: [pdf, transcript, code],
    anchors: [
      {
        id: 'a_pdf_region',
        path: 'spec.pdf',
        kind: 'region',
        label: 'p2 pricing table',
        status: 'resolved',
        binding: pdfBinding,
      },
      {
        id: 'a_time_sel',
        path: 'transcript.txt',
        kind: 'selection',
        label: '01:00-01:35 pricing overview',
        status: 'resolved',
        binding: timeBinding,
      },
      defAnchor,
    ],
    links: [
      {
        id: 'l_pdf_spec',
        source: 'a_pdf_region',
        target: defAnchor.id,
        rel: 'specifies',
        owner: 'human',
        status: 'active',
      },
      {
        id: 'l_time_explains',
        source: 'a_time_sel',
        target: defAnchor.id,
        rel: 'explains',
        owner: 'human',
        status: 'active',
      },
    ],
    diagnostics: [],
  }

  // Extension bindings are rejected on incompatible anchor kinds or invalid binding kind names.
  assert.throws(
    () =>
      api.checkGraph({
        ...incoming,
        anchors: [{ ...incoming.anchors[0], kind: 'file' }, incoming.anchors[1], defAnchor],
      }),
    { code: 'invalidGraph' },
  )
  assert.throws(
    () =>
      api.checkGraph({
        ...incoming,
        anchors: [{ ...incoming.anchors[0], binding: { ...pdfBinding, kind: 'PDF_RECT' } }, incoming.anchors[1], defAnchor],
      }),
    { code: 'invalidGraph' },
  )

  // Lossless import, validation, navigation, re-index, and portable export.
  await ws.update((g) => api.merge(ws, g, incoming))
  const afterMerge = await index()
  assert.equal(api.validateWorkspace(ws, afterMerge), true)
  assert.deepEqual(api.findAnchor(afterMerge, 'a_pdf_region').binding, pdfBinding)
  assert.deepEqual(api.findAnchor(afterMerge, 'a_time_sel').binding, timeBinding)
  assert.equal(api.related(ws, afterMerge, 'a_pdf_region', 'out').length, 1)
  assert.deepEqual(api.portable(afterMerge).anchors.find((a) => a.id === 'a_pdf_region').binding, pdfBinding)

  // Unchanged file move preserves extension binding and resolved status.
  fs.renameSync(path.join(root, 'transcript.txt'), path.join(root, 'notes-transcript.txt'))
  const moved = await index()
  const movedAnchor = api.findAnchor(moved, 'a_time_sel')
  assert.equal(movedAnchor.path, 'notes-transcript.txt')
  assert.equal(movedAnchor.status, 'resolved')
  assert.deepEqual(movedAnchor.binding, timeBinding)
  assert.equal(api.findLink(moved, 'l_time_explains').status, 'active')

  // File content change does not carry over unknown coordinates: anchor becomes unresolved and link goes to review.
  write('spec.pdf', Buffer.from('%PDF-1.7\n1 0 obj\n<< /Pages 2 0 R >>\nendobj\n'))
  const edited = await index()
  const drifted = api.findAnchor(edited, 'a_pdf_region')
  assert.equal(drifted.status, 'unresolved')
  assert.deepEqual(drifted.binding, pdfBinding)
  assert.match(drifted.issue, /pdf-rect/)
  assert.equal(api.findLink(edited, 'l_pdf_spec').status, 'review')
  const md = api.renderMarkdownReport(edited)
  assert.match(md, /pdf-rect: p2 pricing table/)
})
