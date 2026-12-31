const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const api = require('../dist/core.cjs')

function setupShop() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-web-'))
  fs.cpSync(path.join(__dirname, '..', 'examples', 'shop'), dir, {
    recursive: true,
    filter: (f) => path.basename(f) !== '.kankei',
  })
  return dir
}

test('web server serves UI, graph, on-demand raw files, enforces security, and supports drift review', async () => {
  const dir = setupShop()
  let running
  try {
    const ws = new api.Workspace(dir)
    await api.indexWorkspace(ws)
    await ws.update((g) => api.merge(ws, g, api.readGraph(path.join(dir, 'shop.kankei'))))
    api.writeLinkbase(ws, ws.load())

    running = await api.startWebServer(ws, { port: 0 })
    assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/)

    // 1. HTML shell + security headers + no embedded workspace code
    const htmlRes = await fetch(running.url + '/')
    assert.equal(htmlRes.status, 200)
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff')
    assert.match(htmlRes.headers.get('content-security-policy') || '', /script-src 'self'/)
    const html = await htmlRes.text()
    assert(html.includes(running.token))
    assert(!html.includes('The total includes shipping.'))
    assert.match(html, /<option value="focus" selected>/)

    const appJsRes = await fetch(running.url + '/app.js')
    assert.equal(appJsRes.status, 200)
    const appJs = await appJsRes.text()
    assert(appJs.includes("owner: 'focus'"))
    assert(appJs.includes("l.owner === 'syntax' || l.owner === 'lsp'"))

    // 2. Graph API
    const graphRes = await fetch(running.url + '/api/graph')
    assert.equal(graphRes.status, 200)
    const graph = await graphRes.json()
    assert.equal(graph.links.length, 8)
    assert(graph.links.some((l) => l.owner === 'syntax'))
    assert(graph.resources.some((r) => r.path === 'pricing.py'))
    assert(graph.resources.some((r) => r.path === 'checkout.png'))
    assert.equal(graph.review.anchors.length, 0)
    assert.equal(graph.review.links.length, 0)

    // 3. On-demand relative-path raw text file
    const pyRes = await fetch(running.url + '/raw/pricing.py')
    assert.equal(pyRes.status, 200)
    assert.equal(pyRes.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(pyRes.headers.get('x-content-type-options'), 'nosniff')
    const pyBytes = Buffer.from(await pyRes.arrayBuffer())
    assert.deepEqual(pyBytes, fs.readFileSync(path.join(dir, 'pricing.py')))

    // 4. On-demand relative-path raw image with dimensions
    const pngRes = await fetch(running.url + '/raw/checkout.png')
    assert.equal(pngRes.status, 200)
    assert.equal(pngRes.headers.get('content-type'), 'image/png')
    assert.equal(Number(pngRes.headers.get('x-image-width')), 720)
    assert.equal(Number(pngRes.headers.get('x-image-height')), 424)

    // 5. Traversal & reserved path rejection
    for (const bad of ['/raw/..%2Fpackage.json', '/raw/.git/config', '/raw/.kankei/links.json']) {
      const r = await fetch(running.url + bad)
      assert.equal(r.status, 400, 'Expected 400 for ' + bad)
    }

    // 6. CSRF token check on POST
    const noToken = await fetch(running.url + '/api/index', { method: 'POST' })
    assert.equal(noToken.status, 403)

    // 7. End-to-end drift review (edit -> re-index -> accept anchor -> confirm link)
    const guidePath = path.join(dir, 'guide.md')
    fs.writeFileSync(
      guidePath,
      fs.readFileSync(guidePath, 'utf8').replace('The total includes shipping.', 'Shipping is billed separately.'),
    )

    const reindexRes = await fetch(running.url + '/api/index', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': running.token },
      body: '{}',
    })
    assert.equal(reindexRes.status, 200)
    const drifted = await reindexRes.json()
    assert.equal(drifted.review.anchors.length, 1)
    assert(drifted.review.links.length >= 1)

    const pendingAnchor = drifted.review.anchors[0]
    const acceptRes = await fetch(running.url + '/api/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': running.token },
      body: JSON.stringify({ id: pendingAnchor.anchor.id, token: pendingAnchor.token, choice: 0 }),
    })
    assert.equal(acceptRes.status, 200)
    const afterAccept = await acceptRes.json()
    assert.equal(afterAccept.review.anchors.length, 0)
    const explainsReview = afterAccept.review.links.find((x) => x.link.rel === 'explains')
    assert(explainsReview)

    const decideRes = await fetch(running.url + '/api/decide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': running.token },
      body: JSON.stringify({
        id: explainsReview.link.id,
        token: explainsReview.token,
        decision: 'confirm',
        note: 'Verified in local web UI',
        reviewedBy: 'human',
      }),
    })
    assert.equal(decideRes.status, 200)
    const afterDecide = await decideRes.json()
    const confirmed = afterDecide.links.find((l) => l.id === explainsReview.link.id)
    assert.equal(confirmed.status, 'active')
    assert.equal(confirmed.note, 'Verified in local web UI')
    assert.equal(confirmed.reviewedBy, 'human')
  } finally {
    if (running) await running.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('web viewer UI defaults to excluding syntax/lsp links and updates when owner filter changes', async () => {
  const { JSDOM } = require('jsdom')
  const dir = setupShop()
  let running
  try {
    const ws = new api.Workspace(dir)
    await api.indexWorkspace(ws)
    await ws.update((g) => api.merge(ws, g, api.readGraph(path.join(dir, 'shop.kankei'))))
    api.writeLinkbase(ws, ws.load())

    running = await api.startWebServer(ws, { port: 0 })
    const html = await (await fetch(running.url + '/')).text()
    const appJs = await (await fetch(running.url + '/app.js')).text()
    const graph = await (await fetch(running.url + '/api/graph')).json()
    const expectedNonCode = graph.links.filter((l) => l.owner !== 'syntax' && l.owner !== 'lsp').length
    const expectedCode = graph.links.filter((l) => l.owner === 'syntax' || l.owner === 'lsp').length
    assert(expectedCode > 0 && expectedNonCode > 0)

    const dom = new JSDOM(html.replace('<script src="/app.js"></script>', ''), {
      url: running.url + '/',
      runScripts: 'dangerously',
    })
    const pendingFetches = []
    dom.window.fetch = (input, init) => {
      const p = fetch(new URL(String(input), running.url), init)
      pendingFetches.push(p)
      return p
    }
    dom.window.TextDecoder = TextDecoder
    dom.window.HTMLElement.prototype.scrollIntoView = () => {}

    dom.window.eval(appJs)
    // Wait for async init() fetch + render
    for (let i = 0; i < 40; i++) {
      if (dom.window.document.querySelectorAll('#leftList .item-btn').length > 0) break
      await new Promise((r) => setTimeout(r, 25))
    }

    const doc = dom.window.document
    const ownerSel = doc.querySelector('#ownerFilter')
    assert.equal(ownerSel.value, 'focus')
    assert.equal(doc.querySelectorAll('#leftList .item-btn').length, expectedNonCode)

    // Switch to code-to-code (LSP/syntax)
    ownerSel.value = 'code'
    ownerSel.dispatchEvent(new dom.window.Event('change'))
    assert.equal(doc.querySelectorAll('#leftList .item-btn').length, expectedCode)

    // Switch to all
    ownerSel.value = 'all'
    ownerSel.dispatchEvent(new dom.window.Event('change'))
    assert.equal(doc.querySelectorAll('#leftList .item-btn').length, graph.links.length)

    await Promise.allSettled(pendingFetches)
    await new Promise((r) => setTimeout(r, 50))
    dom.window.close()
  } finally {
    if (running) await running.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
