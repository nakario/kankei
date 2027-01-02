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
  assert.equal(pages.length, 13)
  assert(pages.includes('comments.html'))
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
test('live sample: Drift & Fix (with screenshot update & confirm button), Safe Refactor, Retire Link tabs', () => {
  const { w, $, click } = start()
  // Default tab: fix
  assert.equal($('#tourPopover').dataset.scenario, 'fix')
  assert.match($('#fileHead').textContent, /pricing\.py/)
  assert.equal($('#num').textContent, '3')
  assert.equal($('#statusPill').dataset.state, 'ok')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert($('#code .token.current.tourTarget'))
  const defId = $('#location').textContent.split(' ·')[0]
  click('[data-file="guide.md"]')
  assert.match($('#fileHead').textContent, /guide\.md/)
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), 'checkout.png')
  click('#links button')
  assert.match($('#code .current').textContent, /includes shipping/)
  // Dismiss and reopen walkthrough tip
  click('#tourClose')
  assert(!$('#guideToggle').hidden)
  click('#guideToggle')
  assert($('#guideToggle').hidden)
  // Step 1 -> code_changed
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'code_changed')
  assert.equal($('#statusPill').dataset.state, 'review')
  assert.match($('#statusPill').textContent, /2 pending/)
  assert($('#code .line.changed'))
  assert($('#links button[data-path="guide.md"].tourTarget'))
  // Step 2 -> spec_updated
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'spec_updated')
  assert.match($('#fileHead').textContent, /guide\.md/)
  assert.match($('#code .current').textContent, /separately/)
  assert($('#links button[data-path="checkout.png"].tourTarget'))
  // Step 3 -> image_updated (checkout-updated.png loaded + Confirm button visible)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'image_updated')
  assert.match($('#fileHead').textContent, /checkout\.png/)
  assert.equal($('#code img').getAttribute('src'), 'checkout-updated.png')
  assert(!$('#reviewBar').hidden)
  assert($('#reviewActionBtn.tourTarget'))
  // Step 4 -> click inline Confirm button directly -> confirmed (0 pending, all 8 active)
  click('#reviewActionBtn')
  assert.equal($('#tourPopover').dataset.step, 'confirmed')
  assert.equal($('#statusPill').dataset.state, 'ok')
  assert($('#reviewBar').hidden)
  assert.equal($('#code img').getAttribute('src'), 'checkout-updated.png')
  assert($('#reset.tourTarget'))
  // Direct jump via clickable stepTrack button
  click('#stepTrack [data-goto="code_changed"]')
  assert.equal($('#tourPopover').dataset.step, 'code_changed')
  assert.equal($('#statusPill').dataset.state, 'review')
  // Tab 2: Safe Refactor (rename amount -> order_amount, zero false positives)
  click('#scenarioTabs [data-scenario="refactor"]')
  assert.equal($('#tourPopover').dataset.scenario, 'refactor')
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.equal($('#code .current').textContent, 'amount')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.equal($('#code .current').textContent, 'order_amount')
  assert.equal($('#location').textContent.split(' ·')[0], defId)
  assert.equal($('#statusPill').dataset.state, 'ok')
  assert.equal($('#num').textContent, '3')
  // Tab 3: Retire Link (completed checklist.txt task -> click inline Retire button -> 0 pending)
  click('#scenarioTabs [data-scenario="retire"]')
  assert.equal($('#tourPopover').dataset.scenario, 'retire')
  assert.match($('#fileHead').textContent, /checklist\.txt/)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'retire_task')
  assert(!$('#reviewBar').hidden)
  assert.equal($('#reviewActionBtn').dataset.kind, 'retire')
  click('#reviewActionBtn')
  assert.equal($('#tourPopover').dataset.step, 'retired')
  assert.equal($('#statusPill').dataset.state, 'ok')
  assert.equal($('#num').textContent, '0')
  assert($('#reviewBar').hidden)
  // Reset back to base
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
  assert.equal(w.KANKEI.base.links.length, 8)
})
test('Japanese site: localized UI, relative PNG asset, 3 scenarios, reset and tabs', () => {
  const { w, $, click } = start('ja/index.html')
  assert.equal(w.document.documentElement.lang, 'ja')
  assert.match($('#counts').textContent, /7 ファイル/)
  assert.match($('#statusPill').textContent, /整合性 OK/)
  assert.equal($('#tourPopover').dataset.step, 'base')
  assert.match($('#tourBadge').textContent, /ステップ 1 \/ 4/)
  click('[data-path="checkout.png"]')
  assert.equal($('#code img').getAttribute('src'), '../checkout.png')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'code_changed')
  assert.match($('#statusPill').textContent, /要確認 2 件/)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'spec_updated')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'image_updated')
  assert.equal($('#code img').getAttribute('src'), '../checkout-updated.png')
  assert.match($('#reviewActionBtn').textContent, /整合を確認して完了/)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'confirmed')
  assert.match($('#statusPill').textContent, /整合性 OK/)
  // Safe Refactor tab in JA
  click('#scenarioTabs [data-scenario="refactor"]')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'renamed')
  assert.match($('#stage strong').textContent, /ドリフトゼロ/)
  // Retire Link tab in JA
  click('#scenarioTabs [data-scenario="retire"]')
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'retire_task')
  assert.match($('#reviewActionBtn').textContent, /完了済みリンクを終了/)
  click('#tourAction')
  assert.equal($('#tourPopover').dataset.step, 'retired')
  assert.match($('#statusPill').textContent, /整合性 OK/)
  click('#reset')
  assert.equal($('#tourPopover').dataset.step, 'base')
  for (const tab of ['mcp', 'action', 'vscode', 'data', 'cli']) {
    click('[data-tool="' + tab + '"]')
    assert(!$('#' + tab).hidden)
  }
})
test('each file is interactive in each scenario', () => {
  const { w, $, click } = start()
  for (const expected of ['base', 'code_changed', 'spec_updated', 'image_updated', 'confirmed']) {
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
    if (expected !== 'confirmed') click('#tourAction')
  }
})
test('install CTAs use npm instead of bundle ZIP or CLI tgz downloads', async () => {
  for (const p of listHtml()) {
    const doc = html(p).window.document
    for (const a of doc.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href')
      assert(!/kankei-[\d.]+\.zip$/.test(href), `${p} still links to ZIP bundle: ${href}`)
      assert(!/kankei-cli-[\d.]+\.tgz$/.test(href), `${p} still links to CLI tgz: ${href}`)
    }
  }
  for (const page of ['index.html', 'ja/index.html']) {
    const { w, $, click } = start(page)
    assert.equal($('header .navEnd a.btn').getAttribute('href'), '#start')
    assert.equal($('#npmInstallCmd').textContent.trim(), 'npm install -g kankei')
    let copied = ''
    Object.defineProperty(w.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          copied = text
        },
      },
      configurable: true,
    })
    click('#copyNpmBtn')
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(copied, 'npm install -g kankei')
    assert($('#copyNpmBtn').hasAttribute('data-copied'))
    click('#copyBtn')
    await new Promise((r) => setTimeout(r, 0))
    assert.match(copied, /^npm install -g kankei\nkankei init/)
    assert($('#copyBtn').hasAttribute('data-copied'))
    assert($('#dense'), `${page} missing Dense Mode band`)
    assert($('.covBadge'), `${page} missing doc link coverage badge`)
  }
})
