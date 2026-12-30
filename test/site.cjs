const { JSDOM } = require('jsdom')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const base = 'artifacts/site/'
const read = (file) => fs.readFileSync(base + file, 'utf8')
const html = (file) =>
  new JSDOM(read(file), { runScripts: 'outside-only', url: 'https://example.test/' + file })
test('all local navigation, assets, fragments and downloads resolve', () => {
  const pages = fs.readdirSync(base).filter((p) => p.endsWith('.html'))
  assert.equal(pages.length, 10)
  for (const p of pages) {
    const doc = html(p).window.document
    assert(doc.querySelector('h1'))
    assert(!doc.body.textContent.includes('@@'))
    for (const e of doc.querySelectorAll('[href],[src]')) {
      const url = e.getAttribute('href') ?? e.getAttribute('src')
      if (url.startsWith('https://')) continue
      const [file, id] = url.split('#')
      assert(fs.existsSync(base + (file || p)), url)
      if (id) assert((file ? html(file).window.document : doc).getElementById(id), url)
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
function start() {
  const { window: w } = html('index.html')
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
test('live sample: definition, guide, PNG, rename, rewrite, separate review, reset and tabs', () => {
  const { w, $, click } = start()
  assert.equal($('#num').textContent, '3')
  const id = $('#location').textContent.split(' ·')[0]
  click('[data-file="guide.md"]')
  assert.match($('#fileHead').textContent, /guide\.md/)
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), 'checkout.png')
  click('#links button')
  assert.match($('#code .current').textContent, /includes shipping/)
  click('[data-mode="renamed"]')
  assert.equal($('#code .current').textContent, 'order_amount')
  assert.equal($('#location').textContent.split(' ·')[0], id)
  for (const name of ['changed', 'accepted', 'retired']) {
    click(name === 'changed' ? '[data-mode="changed"]' : '#stage button')
    assert.match($('#code .current').textContent, /separately/)
    assert.equal($('#num').textContent, name === 'retired' ? '1' : '2')
  }
  click('#reset')
  assert.equal($('#code .current').textContent, 'amount')
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
  assert.equal(w.KANKEI.base.links.length, 8)
})
test('each file is interactive in each scenario', () => {
  const { w, $, click } = start()
  for (const mode of ['base', 'renamed', 'changed']) {
    click('[data-mode="' + mode + '"]')
    for (const file of Object.keys(w.KANKEI.base.files)) {
      click('[data-path="' + file + '"]')
      assert($('#fileHead').textContent.includes(file))
      assert($('#links button'))
      for (const token of w.document.querySelectorAll('#code .token')) {
        token.click()
        assert($('#links button'))
      }
    }
  }
})
