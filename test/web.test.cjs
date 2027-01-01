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
    assert(appJs.includes("l.owner === 'syntax' || l.owner === 'capture'"))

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
    const expectedNonCode = graph.links.filter((l) => l.owner !== 'syntax' && l.owner !== 'capture').length
    const expectedCode = graph.links.filter((l) => l.owner === 'syntax' || l.owner === 'capture').length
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

test('web viewer syncs navigation with browser History API, deep links, and keyboard shortcuts', async () => {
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

    const mountViewer = async (initialUrl, platform = 'MacIntel') => {
      const dom = new JSDOM(html.replace('<script src="/app.js"></script>', ''), {
        url: initialUrl,
        runScripts: 'dangerously',
      })
      Object.defineProperty(dom.window.navigator, 'platform', { value: platform, configurable: true })
      const pendingFetches = []
      dom.window.fetch = (input, init) => {
        const p = fetch(new URL(String(input), running.url), init)
        pendingFetches.push(p)
        return p
      }
      dom.window.TextDecoder = TextDecoder
      dom.window.HTMLElement.prototype.scrollIntoView = () => {}
      dom.window.eval(appJs)
      for (let i = 0; i < 40; i++) {
        if (dom.window.document.querySelectorAll('#leftList .item-btn').length > 0 && dom.window.location.search) break
        await new Promise((r) => setTimeout(r, 25))
      }
      return { dom, pendingFetches }
    }

    const waitForAnchor = async (win, expectedAnchor) => {
      for (let i = 0; i < 40; i++) {
        if (new URLSearchParams(win.location.search).get('anchor') === expectedAnchor) return
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.equal(new URLSearchParams(win.location.search).get('anchor'), expectedAnchor)
    }

    // 1. macOS: initial replaceState, pushState on navigation, browser back/forward, Cmd+[ / Cmd+], breadcrumbs
    const mac = await mountViewer(running.url + '/', 'MacIntel')
    const win = mac.dom.window
    const doc = win.document

    const firstAnchor = new URLSearchParams(win.location.search).get('anchor')
    assert(firstAnchor)
    assert.equal(win.history.length, 1)
    assert.equal(doc.querySelector('#btnBack').disabled, true)
    assert.equal(doc.querySelector('#btnFwd').disabled, true)

    // Click another link in the left list that targets a different source anchor
    const items = [...doc.querySelectorAll('#leftList .item-btn')]
    assert(items.length >= 2)
    let secondAnchor = null
    for (const btn of items) {
      btn.click()
      const cur = new URLSearchParams(win.location.search).get('anchor')
      if (cur && cur !== firstAnchor) {
        secondAnchor = cur
        break
      }
    }
    assert(secondAnchor && secondAnchor !== firstAnchor)
    assert.equal(win.history.length, 2)
    assert.equal(doc.querySelector('#btnBack').disabled, false)
    assert.equal(doc.querySelector('#btnFwd').disabled, true)
    assert(doc.title.includes('Kankei'))

    // Browser history.back() triggers popstate and restores firstAnchor
    win.history.back()
    await waitForAnchor(win, firstAnchor)
    assert.equal(doc.querySelector('#btnBack').disabled, true)
    assert.equal(doc.querySelector('#btnFwd').disabled, false)

    // Browser history.forward() triggers popstate and restores secondAnchor
    win.history.forward()
    await waitForAnchor(win, secondAnchor)
    assert.equal(doc.querySelector('#btnBack').disabled, false)
    assert.equal(doc.querySelector('#btnFwd').disabled, true)

    // macOS Cmd+[ goes back, Cmd+] goes forward
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: '[', metaKey: true, cancelable: true }))
    await waitForAnchor(win, firstAnchor)
    assert.equal(doc.querySelector('#btnBack').disabled, true)
    assert.equal(doc.querySelector('#btnFwd').disabled, false)

    // Ignored when target is an input element
    const searchInput = doc.querySelector('#searchInput')
    searchInput.dispatchEvent(new win.KeyboardEvent('keydown', { key: ']', metaKey: true, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(new URLSearchParams(win.location.search).get('anchor'), firstAnchor)

    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: ']', metaKey: true, cancelable: true }))
    await waitForAnchor(win, secondAnchor)

    // Breadcrumb click uses history.go(delta)
    const crumbs = [...doc.querySelectorAll('#breadcrumbs .crumb')]
    assert.equal(crumbs.length, 2)
    crumbs[0].click()
    await waitForAnchor(win, firstAnchor)

    await Promise.allSettled(mac.pendingFetches)
    await new Promise((r) => setTimeout(r, 50))
    mac.dom.window.close()

    // 2. Windows/Linux: deep link + Alt+ArrowLeft / Alt+ArrowRight
    const targetAnchor = graph.anchors.find((a) => a.id !== firstAnchor)?.id
    assert(targetAnchor)
    const winEnv = await mountViewer(running.url + '/?anchor=' + encodeURIComponent(targetAnchor), 'Win32')
    const wWin = winEnv.dom.window
    const wDoc = wWin.document
    assert.equal(new URLSearchParams(wWin.location.search).get('anchor'), targetAnchor)
    assert.equal(wWin.history.length, 1)

    // Navigate to another anchor
    let nextAnchor = null
    for (const btn of [...wDoc.querySelectorAll('#leftList .item-btn')]) {
      btn.click()
      const cur = new URLSearchParams(wWin.location.search).get('anchor')
      if (cur && cur !== targetAnchor) {
        nextAnchor = cur
        break
      }
    }
    assert(nextAnchor)

    wWin.dispatchEvent(new wWin.KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true }))
    await waitForAnchor(wWin, targetAnchor)

    wWin.dispatchEvent(new wWin.KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, cancelable: true }))
    await waitForAnchor(wWin, nextAnchor)

    await Promise.allSettled(winEnv.pendingFetches)
    await new Promise((r) => setTimeout(r, 50))
    winEnv.dom.window.close()
  } finally {
    if (running) await running.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('web viewer serves coverage API, Coverage tab, segment overlays, and inline annotation mark/clear', async () => {
  const { JSDOM } = require('jsdom')
  const dir = setupShop()
  let running
  try {
    const ws = new api.Workspace(dir)
    await api.indexWorkspace(ws)
    await ws.update((g) => api.merge(ws, g, api.readGraph(path.join(dir, 'shop.kankei'))))
    api.writeLinkbase(ws, ws.load())

    running = await api.startWebServer(ws, { port: 0 })

    // 1. /api/graph includes coverage summary; /api/coverage?path=... includes segments
    const graphRes = await fetch(running.url + '/api/graph')
    assert.equal(graphRes.status, 200)
    const graph = await graphRes.json()
    assert(graph.coverage)
    assert(graph.coverage.summary.files >= 1)

    const covRes = await fetch(running.url + '/api/coverage?path=guide.md')
    assert.equal(covRes.status, 200)
    const cov = await covRes.json()
    assert.equal(cov.files.length, 1)
    assert.equal(cov.files[0].path, 'guide.md')
    assert(Array.isArray(cov.files[0].segments))
    const uncoveredSeg = cov.files[0].segments.find((s) => s.status === 'uncovered')
    assert(uncoveredSeg, 'Expected at least one uncovered segment in guide.md')

    // 2. CSRF protection on /api/coverage/mark & /api/coverage/clear
    const unauthMark = await fetch(running.url + '/api/coverage/mark', { method: 'POST', body: '{}' })
    assert.equal(unauthMark.status, 403)
    const unauthClear = await fetch(running.url + '/api/coverage/clear', { method: 'POST', body: '{}' })
    assert.equal(unauthClear.status, 403)

    // 3. Mark segment as needs-human via API, then clear it
    const markRes = await fetch(running.url + '/api/coverage/mark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': running.token },
      body: JSON.stringify({
        path: 'guide.md',
        startByte: uncoveredSeg.startByte,
        endByte: uncoveredSeg.endByte,
        status: 'needs-human',
        reason: 'Confirm which module implements this sentence',
        hint: 'Check pricing.py',
      }),
    })
    assert.equal(markRes.status, 200)
    const marked = await markRes.json()
    const markedSeg = marked.fileCoverage.segments.find((s) => s.id === uncoveredSeg.id)
    assert.equal(markedSeg.status, 'needs-human')
    assert(markedSeg.annotationId)

    // 4. Mount JSDOM UI, switch to Coverage tab, open guide.md, verify segment overlay & inspector
    const html = await (await fetch(running.url + '/')).text()
    const appJs = await (await fetch(running.url + '/app.js')).text()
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
    for (let i = 0; i < 40; i++) {
      if (dom.window.document.querySelector('#btnCovPill')) break
      await new Promise((r) => setTimeout(r, 25))
    }

    const doc = dom.window.document
    assert(doc.querySelector('#btnCovPill'), 'Expected topbar coverage pill')
    doc.querySelector('#tabCoverage').click()
    assert.equal(doc.querySelector('#tabCoverage').getAttribute('aria-selected'), 'true')
    assert(doc.querySelector('.cov-summary'), 'Expected coverage summary card')
    const guideBtn = [...doc.querySelectorAll('#leftList .item-btn')].find((b) =>
      b.textContent.includes('guide.md'),
    )
    assert(guideBtn, 'Expected guide.md in Coverage tab')
    guideBtn.click()
    for (let i = 0; i < 40; i++) {
      if (doc.querySelector('.seg-span.needs-human')) break
      await new Promise((r) => setTimeout(r, 25))
    }
    assert(doc.querySelector('.seg-span.needs-human'), 'Expected needs-human segment highlight in center viewer')
    assert.equal(doc.querySelector('#btnCovOverlay').getAttribute('aria-pressed'), 'true')
    assert(doc.querySelector('#inspector').textContent.includes('guide.md'))

    // Clear annotation via API and confirm status reverts to uncovered
    const clearRes = await fetch(running.url + '/api/coverage/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': running.token },
      body: JSON.stringify({ ids: [markedSeg.annotationId], path: 'guide.md' }),
    })
    assert.equal(clearRes.status, 200)
    const cleared = await clearRes.json()
    assert.equal(cleared.fileCoverage.segments.find((s) => s.id === uncoveredSeg.id).status, 'uncovered')

    await Promise.allSettled(pendingFetches)
    await new Promise((r) => setTimeout(r, 50))
    dom.window.close()
  } finally {
    if (running) await running.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


