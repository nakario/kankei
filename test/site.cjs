const { JSDOM } = require('jsdom')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const base = 'artifacts/site/'
const read = (file) => fs.readFileSync(base + file, 'utf8')
const html = (file) =>
  new JSDOM(read(file), { runScripts: 'outside-only', url: 'https://example.test/' + file })
function listHtml(dir = '') {
  const out = []
  for (const entry of fs.readdirSync(base + dir, { withFileTypes: true })) {
    const rel = dir ? dir + '/' + entry.name : entry.name
    if (entry.isDirectory()) out.push(...listHtml(rel))
    else if (entry.name.endsWith('.html')) out.push(rel)
  }
  return out.sort()
}
test('all local navigation, assets, fragments and downloads resolve', () => {
  const pages = listHtml()
  assert.equal(pages.length, 12)
  assert(pages.includes('index.html'))
  assert(pages.includes('ja/index.html'))
  assert(pages.includes('ja/guide.html'))
  for (const p of pages) {
    const doc = html(p).window.document
    assert(doc.querySelector('h1'), p)
    assert(!doc.body.textContent.includes('@@'), p)
    const dir = path.posix.dirname(p)
    for (const e of doc.querySelectorAll('[href],[src]')) {
      const url = e.getAttribute('href') ?? e.getAttribute('src')
      if (url.startsWith('https://')) continue
      const [file, id] = url.split('#')
      const resolved = file ? path.posix.normalize(dir === '.' ? file : dir + '/' + file) : p
      assert(fs.existsSync(base + resolved), `${p} -> ${url} (${resolved})`)
      if (id) {
        const targetDoc = file ? html(resolved).window.document : doc
        assert(targetDoc.getElementById(id) || targetDoc.getElementById(decodeURIComponent(id)), `${p} -> ${url}`)
      }
    }
  }
  for (const entry of read('SHA256SUMS').trim().split('\n')) {
    const [digest, file] = entry.split('  ')
    assert.equal(
      createHash('sha256')
        .update(fs.readFileSync(base + file))
        .digest('hex'),
      digest,
    )
  }
})
function start(page = 'index.html') {
  const { window: w } = html(page)
  const errors = []
  w.addEventListener('error', (e) => errors.push(e.message))
  w.TextEncoder = TextEncoder
  w.TextDecoder = TextDecoder
  w.matchMedia = () => ({ matches: false })
  w.HTMLElement.prototype.scrollIntoView = () => {}
  w.eval(read('snapshots.js'))
  w.eval(read('app.js'))
  const $ = (q) => w.document.querySelector(q)
  const click = (q) => {
    assert($(q), q)
    $(q).click()
    assert.deepEqual(errors, [])
  }
  return { w, $, click }
}
test('live sample: definition, guide, PNG, guided popover walkthrough, reset and tabs', () => {
  const { w, $, click } = start()
  assert.equal($('#num').textContent, '3')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert($('#code .token.current.tourTarget'))
  const id = $('#location').textContent.split(' ·')[0]
  click('[data-file="guide.md"]')
  assert.match($('#fileHead').textContent, /guide\.md/)
  assert($('#files [data-path="pricing.py"].tourTarget'))
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), 'checkout.png')
  click('#links button')
  assert.match($('#code .current').textContent, /includes shipping/)
  // Dismiss and reopen walkthrough tip
  click('#tourClose')
  assert(!$('#guideToggle').hidden)
  click('#guideToggle')
  assert($('#guideToggle').hidden)
  // Step 1 -> renamed
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.equal($('#code .current').textContent, 'order_amount')
  assert.equal($('#location').textContent.split(' ·')[0], id)
  assert($('#files [data-path="guide.md"].tourTarget'))
  // Steps 2, 3, 4 -> changed, accepted, retired
  for (const name of ['changed', 'accepted', 'retired']) {
    click('#tourAction')
    assert.equal($('#tourPopover').dataset.step, name)
    assert.match($('#code .current').textContent, /separately/)
    assert.equal($('#num').textContent, name === 'retired' ? '1' : '2')
    if (name === 'changed') assert($('#code .token.review.tourTarget'))
    if (name === 'accepted') assert($('#links button[data-rel="explains"].tourTarget'))
    if (name === 'retired') assert($('#reset.tourTarget'))
  }
  // Reset back to Step 1
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.equal($('#code .current').textContent, 'amount')
  assert($('#code .token.current.tourTarget'))
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
  assert.equal(w.KANKEI.base.links.length, 8)
})
test('Japanese site: localized UI, relative PNG asset, walkthrough flow, reset and tabs', () => {
  const { w, $, click } = start('ja/index.html')
  assert.equal(w.document.documentElement.lang, 'ja')
  assert.match($('#counts').textContent, /7 ファイル/)
  assert.equal($('#num').textContent, '3')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.match($('#tourBadge').textContent, /ステップ 1 \/ 4/)
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), '../checkout.png')
  click('#tourClose')
  assert(!$('#guideToggle').hidden)
  assert.match($('#guideToggle').textContent, /ステップ 1\/4/)
  click('#guideToggle')
  assert($('#guideToggle').hidden)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.match($('#stage strong').textContent, /ドリフトゼロ/)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'changed')
  assert.equal($('#tourAction').textContent, '位置を承認 →')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'accepted')
  assert.equal($('#tourAction').textContent, '関係を終了 →')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'retired')
  assert.equal($('#tourAction').textContent, '最初からやり直す')
  assert.match($('#stage strong').textContent, /関係を終了/)
  assert.equal($('#num').textContent, '1')
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.equal($('#code .current').textContent, 'amount')
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
})
test('each file is interactive in each scenario', () => {
  const { w, $, click } = start()
  for (const expected of ['base', 'renamed', 'changed']) {
    assert.equal($('#tourPopover').dataset.step, expected)
    for (const file of Object.keys(w.KANKEI.base.files)) {
      click('[data-path="' + file + '"]')
      assert($('#fileHead').textContent.includes(file))
      assert($('#links button'))
      for (const token of w.document.querySelectorAll('#code .token')) {
        token.click()
        assert($('#links button'))
      }
    }
    if (expected !== 'changed') click('#tourAction')
  }
})
