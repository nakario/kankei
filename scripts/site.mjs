import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { strict as assert } from 'node:assert'
import MarkdownIt from 'markdown-it'

const api = createRequire(import.meta.url)('../dist/core.cjs')
const out = 'artifacts/site'
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.cpSync('site', out, { recursive: true, filter: (src) => !src.endsWith('.tpl') })
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version
for (const file of [
  `kankei-${version}.vsix`,
  `kankei-${version}.zip`,
  `kankei-cli-${version}.tgz`,
  'SHA256SUMS',
])
  fs.copyFileSync('artifacts/' + file, out + '/' + file)
for (const file of [
  'assets/mark.svg',
  'examples/shop/checkout.png',
  'assets/checkout-updated.png',
  'examples/shop/shop.kankei',
  'schema/kankei.schema.json',
])
  fs.copyFileSync(file, path.join(out, path.basename(file)))

const scenarios = {}
const baseTemp = fs.mkdtempSync('artifacts/work-base-')
try {
  fs.cpSync('examples/shop', baseTemp, { recursive: true, filter: (f) => path.basename(f) !== '.kankei' })
  const baseWs = new api.Workspace(baseTemp)
  await api.indexWorkspace(baseWs)
  await baseWs.update((g) => api.merge(baseWs, g, api.readGraph(baseTemp + '/shop.kankei')))

  function makeSnapshotter(dir, ws) {
    return function snapshot(key, imageSrc = 'checkout.png') {
      const graph = ws.load()
      api.validateWorkspace(ws, graph)
      const files = Object.fromEntries(
        graph.resources.map((r) => [
          r.path,
          r.format === 'png' ? null : fs.readFileSync(dir + '/' + r.path, 'utf8'),
        ]),
      )
      const manual = graph.links.find((l) => l.rel === 'explains')
      const illus = graph.links.find((l) => l.rel === 'illustrates')
      const check = graph.links.find((l) => l.rel === 'verifies')
      const anchors = Object.fromEntries(graph.anchors.map((a) => [a.id, a]))
      scenarios[key] = {
        files,
        anchors,
        links: graph.links,
        definition: manual.target,
        rule: manual.source,
        screenshot: illus.source,
        checklist: check.source,
        imageSrc,
      }
      return graph
    }
  }

  const base = makeSnapshotter(baseTemp, baseWs)('base')
  assert.equal(base.links.length, 8)

  async function withClonedWorkspace(fn) {
    const temp = fs.mkdtempSync('artifacts/work-')
    try {
      fs.cpSync(baseTemp, temp, { recursive: true })
      const ws = new api.Workspace(temp)
      await fn(temp, ws, makeSnapshotter(temp, ws))
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }

  // Scenario 1: Drift & Fix (code -> spec -> screenshot drag & drop -> confirm)
  await withClonedWorkspace(async (temp, ws, snapshot) => {
    fs.writeFileSync(
      temp + '/pricing.py',
      fs.readFileSync(temp + '/pricing.py', 'utf8').replace('subtotal + shipping', 'subtotal'),
    )
    await api.indexWorkspace(ws)
    const codeChanged = snapshot('code_changed')
    assert.equal(codeChanged.links.filter((l) => l.status === 'review').length, 2)

    fs.writeFileSync(
      temp + '/guide.md',
      fs
        .readFileSync(temp + '/guide.md', 'utf8')
        .replace('The total includes shipping.', 'Shipping is billed separately.'),
    )
    await api.indexWorkspace(ws)
    const specUpdated = snapshot('spec_updated')
    assert.equal(
      api.review(specUpdated).anchors[0].anchor.candidates[0].binding.exact,
      'Shipping is billed separately.',
    )

    fs.copyFileSync('assets/checkout-updated.png', temp + '/checkout.png')
    await api.indexWorkspace(ws)
    const imageUpdated = snapshot('image_updated', 'checkout-updated.png')
    assert(api.review(imageUpdated).anchors.length >= 1)

    for (const r of api.review(ws.load()).anchors) {
      await ws.update((g) => api.accept(ws, g, r.anchor.id, r.token, 0))
    }
    for (const item of api.review(ws.load()).links) {
      await ws.update((g) =>
        api.decide(ws, g, item.link.id, item.token, 'confirm', {
          note: 'Pricing, guide, and checkout screenshot updated for separate shipping',
        }),
      )
    }
    const confirmed = snapshot('confirmed', 'checkout-updated.png')
    assert.equal(confirmed.links.filter((l) => l.status === 'review').length, 0)
  })

  // Scenario 2: Safe Refactor (rename amount -> order_amount with zero false positives)
  await withClonedWorkspace(async (temp, ws, snapshot) => {
    for (const file of ['pricing.py', 'server.py']) {
      const p = temp + '/' + file
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('amount', 'order_amount'))
    }
    await api.indexWorkspace(ws)
    const renamed = snapshot('renamed')
    assert.equal(scenarios.renamed.definition, scenarios.base.definition)
    assert.equal(renamed.links.filter((l) => l.status === 'review').length, 0)
    assert.deepEqual(renamed.links.map((l) => l.id).sort(), scenarios.base.links.map((l) => l.id).sort())
  })

  // Scenario 3: Retire Completed Task Link (checklist item finished -> retire one-off verifies link)
  await withClonedWorkspace(async (temp, ws, snapshot) => {
    fs.writeFileSync(
      temp + '/checklist.txt',
      fs
        .readFileSync(temp + '/checklist.txt', 'utf8')
        .replace(
          'Verify the order total matches the cart line items.',
          '[Done] Order total verified for release.',
        ),
    )
    await api.indexWorkspace(ws)
    const retireTask = snapshot('retire_task')
    const reloc = api.review(retireTask).anchors[0]
    assert.equal(reloc.anchor.candidates[0].binding.exact, '[Done] Order total verified for release.')
    await ws.update((g) => api.accept(ws, g, reloc.anchor.id, reloc.token, 0))
    const decision = api.review(ws.load()).links.find((x) => x.link.rel === 'verifies')
    assert(decision)
    await ws.update((g) =>
      api.decide(ws, g, decision.link.id, decision.token, 'retire', {
        note: 'Pre-release verification completed; retired one-off checklist link',
      }),
    )
    const retired = snapshot('retired')
    assert.equal(retired.links.filter((l) => l.status === 'review').length, 0)
  })

  fs.writeFileSync(out + '/snapshots.js', 'window.KANKEI=' + JSON.stringify(scenarios) + ';\n')
} finally {
  fs.rmSync(baseTemp, { recursive: true, force: true })
}

function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}
function renderMarkdown(raw) {
  const md = new MarkdownIt({ html: false, linkify: false })
  const seen = new Map()
  const defaultOpen =
    md.renderer.rules.heading_open ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const inline = tokens[idx + 1]
    const text = inline?.children ? inline.children.map((c) => c.content).join('') : inline?.content || ''
    const base = slugify(text)
    if (base) {
      const count = seen.get(base) || 0
      seen.set(base, count + 1)
      tokens[idx].attrSet('id', count ? `${base}-${count}` : base)
    }
    return defaultOpen(tokens, idx, options, env, self)
  }
  return md
    .render(raw)
    .replaceAll('<table>', '<div class="overflow"><table>')
    .replaceAll('</table>', '</table></div>')
}

const tpl = fs.readFileSync('site/docs.tpl', 'utf8')
function fillTemplate(vars) {
  let html = tpl
  for (const [k, v] of Object.entries(vars)) html = html.replaceAll(`@@${k}@@`, () => v)
  return html
}

const pages = [
  ['comparison', 'Comparison & SDD'],
  ['skill', 'MCP Agent Skill'],
  ['spec', 'Format Spec'],
  ['protocol', 'JSON-RPC'],
  ['adapters', 'Adapters'],
  ['comments', 'Code Comments'],
  ['lsp', 'LSP Bridge'],
  ['plan', 'Roadmap & Plan'],
  ['verification', 'Verification'],
  ['security', 'Security'],
]
for (const [page, name] of pages) {
  const src =
    page === 'security' ? 'SECURITY.md' : page === 'skill' ? 'skills/kankei/SKILL.md' : 'docs/' + page + '.md'
  let raw = fs.readFileSync(src, 'utf8')
  if (page === 'skill') raw = raw.replace(/^---[\s\S]*?---\r?\n/, '')
  const html = renderMarkdown(raw)
    .replace(
      /href="(comparison|spec|protocol|adapters|comments|lsp|plan|verification)\.md(#[^"]*)?"/g,
      'href="$1.html$2"',
    )
    .replace(/href="\.\.\/schema\/kankei\.schema\.json"/g, 'href="kankei.schema.json"')
  const nav =
    pages
      .map(([p, n]) => `<a href="${p}.html" ${p === page ? 'aria-current="page"' : ''}>${n}</a>`)
      .join('') + '<a href="ja/guide.html" lang="ja">日本語ガイド</a>'
  fs.writeFileSync(
    out + '/' + page + '.html',
    fillTemplate({
      LANG: 'en',
      TITLE: name,
      BASE: '',
      HOME: 'index.html',
      PRIMARY_ARIA: 'Primary',
      DEMO_LABEL: 'Demo',
      START_LABEL: 'Get Started',
      THIRD_HREF: 'skill.html',
      THIRD_LABEL: 'MCP Skill',
      SPEC_LABEL: 'Spec',
      LANG_SWITCH:
        '<div class="langSwitch" role="group" aria-label="Language"><a href="index.html" lang="en" aria-current="page">EN</a><a href="ja/guide.html" lang="ja">日本語</a></div>',
      INSTALL_LABEL: 'Install via npm',
      SIDEBAR_OVERLINE: 'KANKEI DOCS',
      NAV_ARIA: 'Reference',
      NAV: nav,
      BODY: html,
      FOOTER_TAGLINE: 'Kankei (<span lang="ja">関係</span>, “relationship”) · MIT License',
      BACK_DEMO: 'Back to Demo',
    }),
  )
}

const jaGuideRaw = fs.readFileSync('README.ja.md', 'utf8')
const jaGuideHtml = renderMarkdown(jaGuideRaw)
  .replace(/href="README\.md(#[^"]*)?"/g, 'href="../index.html$1"')
  .replace(
    /href="docs\/(comparison|spec|protocol|adapters|comments|lsp|plan|verification)\.md(#[^"]*)?"/g,
    'href="../$1.html$2"',
  )
  .replace(/href="skills\/kankei\/SKILL\.md(#[^"]*)?"/g, 'href="../skill.html$1"')
  .replace(/href="SECURITY\.md(#[^"]*)?"/g, 'href="../security.html$1"')
  .replace(/href="schema\/kankei\.schema\.json"/g, 'href="../kankei.schema.json"')
  .replace(
    /href="(skills\/kankei-bootstrap\/SKILL\.md|skills\/kankei-dense\/SKILL\.md|extension\/README\.md|tools\/kankei_sqlite\.py|KANKEI\.md|CONTRIBUTING\.md|CHANGELOG\.md|LICENSE\.txt)(#[^"]*)?"/g,
    'href="https://github.com/nakario/kankei/blob/main/$1$2"',
  )
  .replace(/src="badges\/doc-coverage\.svg"/g, 'src="../badges/doc-coverage.svg"')
if (fs.existsSync('badges/doc-coverage.svg')) {
  fs.mkdirSync(out + '/badges', { recursive: true })
  fs.copyFileSync('badges/doc-coverage.svg', out + '/badges/doc-coverage.svg')
}
const jaNav =
  '<a href="guide.html" aria-current="page">日本語ガイド</a>' +
  pages.map(([p, n]) => `<a href="../${p}.html" lang="en">${n}</a>`).join('')
fs.mkdirSync(out + '/ja', { recursive: true })
fs.writeFileSync(
  out + '/ja/guide.html',
  fillTemplate({
    LANG: 'ja',
    TITLE: '日本語ガイド',
    BASE: '../',
    HOME: 'index.html',
    PRIMARY_ARIA: 'メインナビゲーション',
    DEMO_LABEL: 'デモ',
    START_LABEL: 'はじめに',
    THIRD_HREF: 'guide.html',
    THIRD_LABEL: '日本語ガイド',
    SPEC_LABEL: '仕様',
    LANG_SWITCH:
      '<div class="langSwitch" role="group" aria-label="言語切替"><a href="../index.html" lang="en">EN</a><a href="guide.html" lang="ja" aria-current="page">日本語</a></div>',
    INSTALL_LABEL: 'npm で導入',
    SIDEBAR_OVERLINE: 'KANKEI ドキュメント',
    NAV_ARIA: 'リファレンス',
    NAV: jaNav,
    BODY: jaGuideHtml,
    FOOTER_TAGLINE: 'Kankei（関係） · MIT ライセンス',
    BACK_DEMO: 'デモに戻る',
  }),
)
console.log('Built 5 indexed demo states, ' + pages.length + ' English reference pages, and Japanese guide.')
