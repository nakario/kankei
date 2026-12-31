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
        assert(
          targetDoc.getElementById(id) || targetDoc.getElementById(decodeURIComponent(id)),
          `${p} -> ${url}`,
        )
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
test('live sample: guide, PNG, definition, guided popover walkthrough, reset and tabs', () => {
  const { w, $, click } = start()
  assert.match($('#fileHead').textContent, /guide\.md/)
  assert.equal($('#num').textContent, '2')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert($('#code .token.current.tourTarget'))
  assert.match($('#code .current').textContent, /includes shipping/)
  click('[data-file="pricing.py"]')
  assert.match($('#fileHead').textContent, /pricing\.py/)
  assert.equal($('#num').textContent, '3')
  const defId = $('#location').textContent.split(' ·')[0]
  assert($('#files [data-path="guide.md"].tourTarget'))
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), 'checkout.png')
  click('#links button')
  assert.match($('#code .current').textContent, /includes shipping/)
  // Dismiss and reopen walkthrough tip
  click('#tourClose')
  assert(!$('#guideToggle').hidden)
  click('#guideToggle')
  assert($('#guideToggle').hidden)
  // Steps 1, 2, 3 -> changed, accepted, retired
  for (const name of ['changed', 'accepted', 'retired']) {
    click('#tourAction')
    assert.equal($('#tourPopover').dataset.step, name)
    assert.match($('#code .current').textContent, /separately/)
    assert.equal($('#num').textContent, name === 'retired' ? '1' : '2')
    if (name === 'changed') assert($('#code .token.review.tourTarget'))
    if (name === 'accepted') assert($('#links button[data-rel="explains"].tourTarget'))
    if (name === 'retired') assert($('#files [data-path="pricing.py"].tourTarget'))
  }
  // Step 4 -> renamed (zero false positives, Anchor ID preserved)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.match($('#fileHead').textContent, /pricing\.py/)
  assert.equal($('#code .current').textContent, 'order_amount')
  assert.equal($('#location').textContent.split(' ·')[0], defId)
  assert.equal($('#num').textContent, '2')
  assert($('#reset.tourTarget'))
  // Reset back to Step 1
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.match($('#fileHead').textContent, /guide\.md/)
  assert.match($('#code .current').textContent, /includes shipping/)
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
  assert.equal($('#num').textContent, '2')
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
  assert.equal($('#tourPopover').dataset.step, 'changed')
  assert.equal($('#tourAction').textContent, '位置を承認 →')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'accepted')
  assert.equal($('#tourAction').textContent, '関係を終了 →')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'retired')
  assert.equal($('#tourAction').textContent, 'order_amount にリネーム →')
  assert.match($('#stage strong').textContent, /関係を終了/)
  assert.equal($('#num').textContent, '1')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.equal($('#tourAction').textContent, '最初からやり直す')
  assert.match($('#stage strong').textContent, /ドリフトゼロ/)
  assert.equal($('#num').textContent, '2')
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.match($('#code .current').textContent, /includes shipping/)
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
})
test('each file is interactive in each scenario', () => {
  const { w, $, click } = start()
  for (const expected of ['base', 'changed', 'accepted', 'retired', 'renamed']) {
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
    if (expected !== 'renamed') click('#tourAction')
  }
})
