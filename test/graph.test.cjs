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
test('JPEG and WebP region bounds (including EXIF orientation, VP8/VP8L/VP8X) and resize drift detection', async (t) => {
  const exifTiff = (orientation, littleEndian = true) => {
    const b = Buffer.alloc(26)
    b.write(littleEndian ? 'II' : 'MM', 0, 'ascii')
    const w16 = (v, o) => (littleEndian ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o))
    const w32 = (v, o) => (littleEndian ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o))
    w16(42, 2)
    w32(8, 4)
    w16(1, 8)
    w16(0x0112, 10)
    w16(3, 12)
    w32(1, 14)
    w16(orientation, 18)
    w32(0, 20)
    return b
  }
  const makeJpeg = (width, height, { sof = 0xc0, orientation, littleEndian = true } = {}) => {
    const parts = [Buffer.from([0xff, 0xd8])]
    if (orientation !== undefined) {
      const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), exifTiff(orientation, littleEndian)])
      const hdr = Buffer.alloc(4)
      hdr[0] = 0xff
      hdr[1] = 0xe1
      hdr.writeUInt16BE(payload.length + 2, 2)
      parts.push(hdr, payload)
    }
    const sofSeg = Buffer.alloc(13)
    sofSeg[0] = 0xff
    sofSeg[1] = sof
    sofSeg.writeUInt16BE(11, 2)
    sofSeg[4] = 8
    sofSeg.writeUInt16BE(height, 5)
    sofSeg.writeUInt16BE(width, 7)
    sofSeg[9] = 1
    parts.push(sofSeg, Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9]))
    return Buffer.concat(parts)
  }
  const makeRiff = (chunks) => {
    const body = Buffer.concat(
      chunks.map(([fourcc, data]) => {
        const hdr = Buffer.alloc(8)
        hdr.write(fourcc, 0, 'ascii')
        hdr.writeUInt32LE(data.length, 4)
        return data.length % 2 ? Buffer.concat([hdr, data, Buffer.from([0])]) : Buffer.concat([hdr, data])
      }),
    )
    const riff = Buffer.alloc(12)
    riff.write('RIFF', 0, 'ascii')
    riff.writeUInt32LE(4 + body.length, 4)
    riff.write('WEBP', 8, 'ascii')
    return Buffer.concat([riff, body])
  }
  const makeWebpVp8 = (width, height) => {
    const payload = Buffer.alloc(10)
    payload[3] = 0x9d
    payload[4] = 0x01
    payload[5] = 0x2a
    payload.writeUInt16LE(width & 0x3fff, 6)
    payload.writeUInt16LE(height & 0x3fff, 8)
    return makeRiff([['VP8 ', payload]])
  }
  const makeWebpVp8l = (width, height) => {
    const payload = Buffer.alloc(5)
    payload[0] = 0x2f
    const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
    payload.writeUInt32LE(bits >>> 0, 1)
    return makeRiff([['VP8L', payload]])
  }
  const makeWebpVp8x = (width, height, orientation) => {
    const vp8x = Buffer.alloc(10)
    if (orientation !== undefined) vp8x[0] = 0x08
    const w = width - 1,
      h = height - 1
    vp8x[4] = w & 0xff
    vp8x[5] = (w >> 8) & 0xff
    vp8x[6] = (w >> 16) & 0xff
    vp8x[7] = h & 0xff
    vp8x[8] = (h >> 8) & 0xff
    vp8x[9] = (h >> 16) & 0xff
    const chunks = [['VP8X', vp8x]]
    if (orientation !== undefined) chunks.push(['EXIF', exifTiff(orientation, false)])
    return makeRiff(chunks)
  }

  const jpg = makeJpeg(320, 180)
  const progJpg = makeJpeg(200, 100, { sof: 0xc2, orientation: 6, littleEndian: true })
  const webpLossy = makeWebpVp8(240, 160)
  const webpLossless = makeWebpVp8l(150, 90)
  const webpExtended = makeWebpVp8x(300, 120, 8)

  assert.deepEqual(api.inspectImage(jpg), { format: 'jpeg', mime: 'image/jpeg', width: 320, height: 180 })
  assert.deepEqual(api.inspectImage(progJpg), { format: 'jpeg', mime: 'image/jpeg', width: 100, height: 200 })
  assert.deepEqual(api.inspectImage(webpLossy), { format: 'webp', mime: 'image/webp', width: 240, height: 160 })
  assert.deepEqual(api.inspectImage(webpLossless), { format: 'webp', mime: 'image/webp', width: 150, height: 90 })
  assert.deepEqual(api.inspectImage(webpExtended), { format: 'webp', mime: 'image/webp', width: 120, height: 300 })
  assert.equal(api.inspectImage(Buffer.from('GIF89a\x01\x00\x01\x00')), undefined)

  const { ws, index, write, link } = fixture(t, {
    'spec.md': '# Checkout\n\nTotal includes shipping.\n',
    'photo.jpg': jpg,
    'rotated.jpeg': progJpg,
    'lossy.webp': webpLossy,
    'lossless.webp': webpLossless,
    'rotated.webp': webpExtended,
    'broken.jpg': Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  })
  const base = await index()
  assert.equal(base.resources.find((r) => r.path === 'photo.jpg').format, 'jpeg')
  assert.equal(base.resources.find((r) => r.path === 'rotated.jpeg').format, 'jpeg')
  assert.equal(base.resources.find((r) => r.path === 'lossy.webp').format, 'webp')

  await assert.rejects(link('broken.jpg::xywh=0,0,10,10', 'illustrates', 'spec.md::Total includes shipping.'), {
    code: 'badSelector',
  })
  await assert.rejects(link('photo.jpg::xywh=300,0,30,10', 'illustrates', 'spec.md::Total includes shipping.'), {
    code: 'badRange',
  })
  // Rotated JPEG (raw 200x100, EXIF orientation 6 -> 100x200)
  await assert.rejects(link('rotated.jpeg::xywh=110,10,20,20', 'illustrates', 'spec.md::Total includes shipping.'), {
    code: 'badRange',
  })
  const lJpg = await link('photo.jpg::xywh=10,20,300,150', 'illustrates', 'spec.md::Total includes shipping.')
  const lRotJpg = await link('rotated.jpeg::xywh=10,120,80,70', 'illustrates', 'spec.md::Total includes shipping.')
  const lWebp = await link('lossy.webp::xywh=0,0,240,160', 'illustrates', 'spec.md::Total includes shipping.')
  await link('lossless.webp::xywh=10,10,100,70', 'illustrates', 'spec.md::Total includes shipping.')
  await link('rotated.webp::xywh=10,200,100,90', 'illustrates', 'spec.md::Total includes shipping.')

  assert(api.validateWorkspace(ws, await index()))

  // Changing bytes within same dimensions -> review with previous coordinates candidate
  write('photo.jpg', makeJpeg(320, 180, { sof: 0xc2 }))
  // Shrinking image so existing rect no longer fits -> unresolved
  write('lossy.webp', makeWebpVp8(100, 100))
  const after = await index()
  assert.equal(api.findAnchor(after, lJpg.source).status, 'review')
  assert.equal(api.findAnchor(after, lJpg.source).candidates.length, 1)
  assert.equal(api.findAnchor(after, lRotJpg.source).status, 'resolved')
  assert.equal(api.findAnchor(after, lWebp.source).status, 'unresolved')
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

test('path (file existence) and directory anchors ignore content edits and review renames, moves, and deletions', async (t) => {
  const { root, ws, write, index } = fixture(t, {
    'docs/arch.md': '# Architecture\n\nAuth code lives in `src/auth/` and `src/auth/login.ts`.\n',
    'src/auth/login.ts': 'export function login() { return true }\n',
    'src/auth/session.ts': 'export function session() { return 1 }\n',
    'src/other/keep.ts': 'export const ok = 1\n',
  })

  await index()

  // Create a file-path link (existence only), a traditional whole-file link (content-bound), and a directory link.
  const { pathLink, fileLink, dirLink } = await ws.update((g) => {
    const heading = api.locate(ws, g, 'docs/arch.md::#architecture')
    const pLink = api.createLink(ws, g, heading, api.locate(ws, g, 'src/auth/login.ts::path'), 'explains', 'agent', {
      note: 'Doc references login.ts path',
    })
    const fLink = api.createLink(ws, g, heading, api.locate(ws, g, 'src/auth/login.ts'), 'references', 'agent', {
      note: 'Doc tracks login.ts contents',
    })
    const dLink = api.createLink(ws, g, heading, api.locate(ws, g, 'src/auth/'), 'explains', 'agent', {
      note: 'Doc references src/auth directory',
    })
    return { pathLink: pLink, fileLink: fLink, dirLink: dLink }
  })
  api.writeLinkbase(ws, ws.load())

  let g = await index()
  assert.equal(api.validateWorkspace(ws, g), true)
  const pathAnchor = api.findAnchor(g, pathLink.target)
  const dirAnchor = api.findAnchor(g, dirLink.target)
  assert.equal(pathAnchor.kind, 'path')
  assert.deepEqual(pathAnchor.binding, { kind: 'path' })
  assert.equal(dirAnchor.kind, 'directory')
  assert.equal(dirAnchor.path, 'src/auth')
  assert.equal(dirAnchor.label, 'src/auth/')
  assert.deepEqual(dirAnchor.binding, { kind: 'directory' })

  // Directory locator variants resolve to the same anchor; invalid combos are rejected.
  assert.equal(api.resolveLocator(ws, g, 'src/auth'), dirAnchor.id)
  assert.equal(api.resolveLocator(ws, g, 'src/auth/'), dirAnchor.id)
  assert.equal(api.resolveLocator(ws, g, 'src/auth::dir'), dirAnchor.id)
  assert.equal(api.resolveLocator(ws, g, 'src/auth/login.ts::path'), pathAnchor.id)
  assert.throws(() => api.locate(ws, g, 'src/auth/login.ts::dir'), { code: 'badSelector' })
  assert.throws(() => api.locate(ws, g, 'src/auth::L1'), { code: 'badSelector' })
  assert.throws(() => api.locate(ws, g, 'src/auth::path'), { code: 'badSelector' })

  // Editing file contents and adding/removing files inside the directory must NOT drift path or directory links,
  // while the traditional content-bound `file` link DOES drift.
  write('src/auth/login.ts', 'export function login() { return "updated" }\n')
  write('src/auth/extra.ts', 'export const extra = 2\n')

  const fastAfterEdit = await api.reconcileWorkspace(ws, { fast: true })
  assert.equal(api.findLink(fastAfterEdit, pathLink.id).status, 'active')
  assert.equal(api.findLink(fastAfterEdit, dirLink.id).status, 'active')
  assert.equal(api.findLink(fastAfterEdit, fileLink.id).status, 'review')

  g = await index()
  assert.equal(api.findAnchor(g, pathAnchor.id).status, 'resolved')
  assert.equal(api.findLink(g, pathLink.id).status, 'active')
  assert.equal(api.findAnchor(g, dirAnchor.id).status, 'resolved')
  assert.equal(api.findLink(g, dirLink.id).status, 'active')
  assert.equal(api.findLink(g, fileLink.id).status, 'review')

  // Remove the content-bound fileLink so remaining checks focus purely on existence links.
  await ws.update((gr) => api.remove(gr, fileLink.id))
  api.writeLinkbase(ws, ws.load())
  g = await index()
  assert.equal(api.stats(g).pendingAnchors, 0)
  assert.equal(api.stats(g).pendingLinks, 0)

  // Fast-path check stays clean after another edit to login.ts.
  write('src/auth/login.ts', 'export function login() { return "v3" }\n')
  const fastClean = await api.reconcileWorkspace(ws, { fast: true })
  assert.equal(api.stats(fastClean).pendingAnchors, 0)
  assert.equal(api.stats(fastClean).pendingLinks, 0)
  g = await index()
  api.writeLinkbase(ws, g)

  // Renaming login.ts (identical content) puts the path anchor in review with the moved path as a candidate.
  fs.renameSync(path.join(root, 'src/auth/login.ts'), path.join(root, 'src/auth/signin.ts'))
  const fastRenamed = await api.reconcileWorkspace(ws, { fast: true })
  assert.equal(api.findAnchor(fastRenamed, pathAnchor.id).status, 'review')
  assert.equal(api.findLink(fastRenamed, pathLink.id).status, 'review')

  g = await index()
  const movedPathAnchor = api.findAnchor(g, pathAnchor.id)
  assert.equal(movedPathAnchor.status, 'review')
  assert.equal(movedPathAnchor.path, 'src/auth/login.ts')
  assert.equal(movedPathAnchor.issue, 'File moved or renamed')
  assert.deepEqual(movedPathAnchor.candidates, [
    { path: 'src/auth/signin.ts', binding: { kind: 'path' }, reason: 'moved file (identical content)' },
  ])
  assert.equal(api.findLink(g, pathLink.id).status, 'review')
  assert.match(api.renderMarkdownReport(g), /src\/auth\/signin\.ts/)

  // Accept candidate #0 and confirm the relation.
  let q = api.review(g)
  const pathReview = q.anchors.find((x) => x.anchor.id === pathAnchor.id)
  await ws.update((gr) => api.accept(ws, gr, pathAnchor.id, pathReview.token, 0))
  q = api.review(ws.load())
  const pathLinkReview = q.links.find((x) => x.link.id === pathLink.id)
  await ws.update((gr) => api.decide(ws, gr, pathLink.id, pathLinkReview.token, 'confirm', { note: 'Updated doc path' }))
  api.writeLinkbase(ws, ws.load())

  g = await index()
  assert.equal(api.findAnchor(g, pathAnchor.id).path, 'src/auth/signin.ts')
  assert.equal(api.findLink(g, pathLink.id).status, 'active')
  assert.equal(api.stats(g).pendingLinks, 0)

  // Renaming the directory src/auth -> src/identity puts the directory anchor in review with candidate src/identity.
  fs.renameSync(path.join(root, 'src/auth'), path.join(root, 'src/identity'))
  g = await index()
  const movedDirAnchor = api.findAnchor(g, dirAnchor.id)
  assert.equal(movedDirAnchor.status, 'review')
  assert.equal(movedDirAnchor.path, 'src/auth')
  assert.equal(movedDirAnchor.issue, 'Directory moved or renamed')
  assert.deepEqual(movedDirAnchor.candidates, [
    { path: 'src/identity', binding: { kind: 'directory' }, reason: 'moved directory (matching files)' },
  ])
  assert.equal(api.findLink(g, dirLink.id).status, 'review')
  assert.match(api.renderMarkdownReport(g), /src\/identity\//)

  // Accept the moved directory candidate and confirm the link.
  q = api.review(g)
  const dirReview = q.anchors.find((x) => x.anchor.id === dirAnchor.id)
  await ws.update((gr) => api.accept(ws, gr, dirAnchor.id, dirReview.token, 0))
  q = api.review(ws.load())
  const dirLinkReview = q.links.find((x) => x.link.id === dirLink.id)
  await ws.update((gr) => api.decide(ws, gr, dirLink.id, dirLinkReview.token, 'confirm', { note: 'Updated dir path' }))
  api.writeLinkbase(ws, ws.load())

  g = await index()
  assert.equal(api.findAnchor(g, dirAnchor.id).path, 'src/identity')
  assert.equal(api.findAnchor(g, dirAnchor.id).label, 'src/identity/')
  assert.equal(api.findLink(g, dirLink.id).status, 'active')
  assert.equal(api.related(ws, g, dirAnchor.id, 'in').length, 1)

  // Deleting the directory makes the anchor unresolved and the link review; explicit rebind recovers it.
  fs.rmSync(path.join(root, 'src/identity'), { recursive: true, force: true })
  g = await index()
  assert.equal(api.findAnchor(g, dirAnchor.id).status, 'unresolved')
  assert.equal(api.findLink(g, dirLink.id).status, 'review')

  q = api.review(g)
  const missingDirReview = q.anchors.find((x) => x.anchor.id === dirAnchor.id)
  await ws.update((gr) => api.accept(ws, gr, dirAnchor.id, missingDirReview.token, api.locate(ws, gr, 'src/other/')))
  q = api.review(ws.load())
  const reboundLinkReview = q.links.find((x) => x.link.id === dirLink.id)
  await ws.update((gr) => api.decide(ws, gr, dirLink.id, reboundLinkReview.token, 'confirm'))
  api.writeLinkbase(ws, ws.load())

  g = await index()
  assert.equal(api.findAnchor(g, dirAnchor.id).path, 'src/other')
  assert.equal(api.findLink(g, dirLink.id).status, 'active')

  // Portable export / linkbase round-trip preserves path and directory anchors cleanly.
  const exported = api.portable(g)
  api.checkGraph(exported)
  assert.ok(exported.anchors.some((a) => a.kind === 'directory' && a.path === 'src/other'))
})

