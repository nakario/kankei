const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync, spawnSync } = require('node:child_process')

const api = require('../dist/core.cjs')
const cli = path.resolve(__dirname, '..', 'dist', 'cli.cjs')

function makeTempDir(prefix = 'kankei-cov-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }
}

function runCli(root, args) {
  return execFileSync(process.execPath, [cli, ...args, '--root', root], {
    encoding: 'utf8',
  })
}

test('extractSegments handles multilingual Markdown, inline code, abbreviations, lists, tables, HTML, and JSX/TSX', () => {
  const root = makeTempDir()
  try {
    writeFiles(root, {
      'docs/guide.md': [
        '---',
        'title: Guide',
        '---',
        '# Pricing Guide',
        '',
        'Orders over $50 ship free. Tax is calculated using `calc.tax(v0.5.0)` (e.g. 10% in JP).',
        '配送料は5000円以上で無料になります。消費税は10%です。',
        '',
        '```ts',
        'const ignored = "Not a sentence.";',
        '```',
        '',
        '- Express delivery arrives next day. Weekend orders ship Monday.',
        '',
        '| Tier | Discount |',
        '| --- | --- |',
        '| Gold | 15% off |',
        '',
      ].join('\n'),
      'site/checkout.html': [
        '<!doctype html>',
        '<html><head><title>Ignored Title</title><style>.a { color: red; }</style></head>',
        '<body>',
        '<h1>Checkout Heading</h1>',
        '<p>Total includes <a href="/shipping">standard shipping</a>. Returns are accepted within 30 days.</p>',
        '<script>const x = "ignored script sentence.";</script>',
        '</body></html>',
      ].join('\n'),
      'src/CheckoutBanner.tsx': [
        'import React from "react";',
        '// Comment sentence should be ignored.',
        'export function CheckoutBanner({ total }: { total: number }) {',
        '  const ok = total > 0 && total < 9999;',
        '  return (',
        '    <section id="shipping-notice">',
        '      <p>Free shipping applies automatically. Express upgrades cost $12.</p>',
        '      <span>{ok ? total : 0}</span>',
        '    </section>',
        '  );',
        '}',
      ].join('\n'),
    })

    const ws = new api.Workspace(root)

    const mdUnits = api.extractSegments(ws.read('docs/guide.md'))
    assert.equal(mdUnits.length, 7, 'Expected 7 Markdown units: ' + JSON.stringify(mdUnits.map((u) => u.text)))
    assert.equal(mdUnits[0].text, 'Orders over $50 ship free.')
    assert.equal(mdUnits[1].text, 'Tax is calculated using `calc.tax(v0.5.0)` (e.g. 10% in JP).')
    assert.equal(mdUnits[2].text, '配送料は5000円以上で無料になります。')
    assert.equal(mdUnits[3].text, '消費税は10%です。')
    assert.equal(mdUnits[4].kind, 'list-item')
    assert.equal(mdUnits[4].text, 'Express delivery arrives next day.')
    assert.equal(mdUnits[5].text, 'Weekend orders ship Monday.')
    assert.equal(mdUnits[6].kind, 'table-row')
    assert.match(mdUnits[6].text, /Gold/)

    const htmlUnits = api.extractSegments(ws.read('site/checkout.html'))
    assert.equal(htmlUnits.length, 2, 'Expected 2 HTML sentences: ' + JSON.stringify(htmlUnits.map((u) => u.text)))
    assert.equal(htmlUnits[0].text, 'Total includes standard shipping.')
    assert.equal(htmlUnits[1].text, 'Returns are accepted within 30 days.')

    const tsxUnits = api.extractSegments(ws.read('src/CheckoutBanner.tsx'))
    assert.equal(tsxUnits.length, 2, 'Expected 2 TSX sentences: ' + JSON.stringify(tsxUnits.map((u) => u.text)))
    assert.equal(tsxUnits[0].text, 'Free shipping applies automatically.')
    assert.equal(tsxUnits[1].text, 'Express upgrades cost $12.')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('sentence granularity ignores heading and multi-sentence block links while covering single-sentence links', async () => {
  const root = makeTempDir()
  try {
    writeFiles(root, {
      'docs/spec.md': [
        '# Checkout',
        '',
        'Orders over $50 ship free. Tax rate is 10%.',
        '',
        'Refunds are processed within 5 business days.',
        '',
      ].join('\n'),
      'src/pricing.ts': [
        'export function shippingFee(subtotal: number) { return subtotal >= 50 ? 0 : 8 }',
        'export function taxRate() { return 0.1 }',
        'export function refundDays() { return 5 }',
      ].join('\n'),
    })

    const ws = new api.Workspace(root)
    api.initLinkbase(ws)
    api.initDenseCoverageStore(ws)
    await api.indexWorkspace(ws)

    // Link heading + multi-sentence paragraph + single-sentence paragraph
    await api.callMcpTool(ws, 'batch_create_links', {
      links: [
        {
          from: 'docs/spec.md::#checkout',
          rel: 'explains',
          to: 'src/pricing.ts::shippingFee',
          note: 'Heading link should not count as covering body sentences',
        },
        {
          from: 'docs/spec.md::L3-L3',
          rel: 'explains',
          to: 'src/pricing.ts::shippingFee',
          note: 'Two-sentence paragraph link should not cover individual sentences in sentence granularity',
        },
        {
          from: 'docs/spec.md::Refunds are processed within 5 business days.',
          rel: 'explains',
          to: 'src/pricing.ts::refundDays',
          note: 'Single sentence link',
        },
      ],
    })

    const segmentReport = await api.callMcpTool(ws, 'inspect_coverage', {
      path: 'docs/spec.md',
      granularity: 'segment',
      status: 'all',
    })
    assert.equal(segmentReport.summary.total, 3)
    assert.equal(segmentReport.summary.covered, 1)
    assert.equal(segmentReport.summary.uncovered, 2)
    const segments = segmentReport.files[0].segments
    assert.equal(segments[0].status, 'uncovered')
    assert.equal(segments[0].blockOnlyLinkIds.length, 1)
    assert.equal(segments[1].status, 'uncovered')
    assert.equal(segments[1].blockOnlyLinkIds.length, 1)
    assert.equal(segments[2].status, 'covered')

    // In block granularity, the multi-segment paragraph link covers both segments
    const blockReport = await api.callMcpTool(ws, 'inspect_coverage', {
      path: 'docs/spec.md',
      granularity: 'block',
      status: 'all',
    })
    assert.equal(blockReport.summary.covered, 3)
    assert.equal(blockReport.summary.coveragePercent, 100)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('persistent .kankei/coverage.json tracks exempt/needs-human, survives line shifts, and turns stale on edits', async () => {
  const root = makeTempDir()
  try {
    writeFiles(root, {
      'docs/policy.md': [
        '# Policy',
        '',
        'Welcome to our policy guide. Orders ship within 24 hours. VIP members get priority phone support.',
        '',
      ].join('\n'),
      'src/shipping.ts': 'export const SHIP_HOURS = 24\n',
    })

    const ws = new api.Workspace(root)
    api.initLinkbase(ws)
    api.initDenseCoverageStore(ws)
    await api.indexWorkspace(ws)

    const initial = await api.callMcpTool(ws, 'inspect_coverage', { path: 'docs/policy.md', status: 'uncovered' })
    const units = initial.files[0].segments
    assert.equal(units.length, 3)

    // Link sentence 2, mark sentence 1 exempt, mark sentence 3 needs-human
    await api.callMcpTool(ws, 'batch_create_links', {
      links: [
        {
          from: units[1].locator,
          rel: 'explains',
          to: 'src/shipping.ts::SHIP_HOURS',
          note: 'Shipping SLA matches SHIP_HOURS',
        },
      ],
    })
    const marked = await api.callMcpTool(ws, 'mark_coverage', {
      items: [
        { locator: units[0].locator, status: 'exempt', reason: 'Introductory greeting' },
        {
          locator: units[2].locator,
          status: 'needs-human',
          reason: 'Could not find VIP phone support routing in repo; is this external ops?',
        },
      ],
    })
    assert.equal(marked.saved.length, 2)
    assert.equal(marked.errors.length, 0)
    assert.equal(fs.existsSync(path.join(root, '.kankei/coverage.json')), true)

    const afterMark = await api.callMcpTool(ws, 'inspect_coverage', { path: 'docs/policy.md', status: 'all' })
    // 3 total, 1 exempt -> 2 linkable, 1 covered, 1 needs-human -> 50%
    assert.equal(afterMark.summary.total, 3)
    assert.equal(afterMark.summary.exempt, 1)
    assert.equal(afterMark.summary.linkable, 2)
    assert.equal(afterMark.summary.covered, 1)
    assert.equal(afterMark.summary.needsHuman, 1)
    assert.equal(afterMark.summary.uncovered, 0)
    assert.equal(afterMark.summary.coveragePercent, 50)

    // Shift lines by prepending a heading/blank line without changing sentence text -> annotations still match
    writeFiles(root, {
      'docs/policy.md': [
        '# Policy',
        '',
        '## Overview',
        '',
        'Welcome to our policy guide. Orders ship within 24 hours. VIP members get priority phone support.',
        '',
      ].join('\n'),
    })
    await api.indexWorkspace(ws)
    const afterShift = await api.callMcpTool(ws, 'inspect_coverage', { path: 'docs/policy.md', status: 'all' })
    assert.equal(afterShift.summary.exempt, 1)
    assert.equal(afterShift.summary.needsHuman, 1)
    assert.equal(afterShift.summary.staleAnnotations, 0)

    // Edit the exempt sentence -> becomes stale and returns to uncovered!
    writeFiles(root, {
      'docs/policy.md': [
        '# Policy',
        '',
        '## Overview',
        '',
        'All users must accept our terms before checkout. Orders ship within 24 hours. VIP members get priority phone support.',
        '',
      ].join('\n'),
    })
    await api.indexWorkspace(ws)
    const afterEdit = await api.callMcpTool(ws, 'inspect_coverage', { path: 'docs/policy.md', status: 'all' })
    assert.equal(afterEdit.summary.exempt, 0)
    assert.equal(afterEdit.summary.uncovered, 1)
    assert.equal(afterEdit.summary.staleAnnotations, 1)

    const cleared = await api.callMcpTool(ws, 'clear_coverage', { pruneStale: true })
    assert.equal(cleared.removed.length, 1)
    assert.equal(cleared.remaining, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('MCP batch_resolve_reviews resolves drifted anchors and refreshes link tokens in one call', async () => {
  const root = makeTempDir()
  try {
    writeFiles(root, {
      'docs/app.md': 'Retry limit is 3 attempts. Timeout is 5000ms.\n',
      'src/config.ts': 'export const RETRY_LIMIT = 3\nexport const TIMEOUT_MS = 5000\n',
    })

    const ws = new api.Workspace(root)
    api.initLinkbase(ws)
    await api.indexWorkspace(ws)

    const created = await api.callMcpTool(ws, 'batch_create_links', {
      links: [
        {
          from: 'docs/app.md::Retry limit is 3 attempts.',
          rel: 'explains',
          to: 'src/config.ts::RETRY_LIMIT',
          note: 'Retry count must match RETRY_LIMIT',
        },
        {
          from: 'docs/app.md::Timeout is 5000ms.',
          rel: 'explains',
          to: 'src/config.ts::TIMEOUT_MS',
          note: 'Timeout must match TIMEOUT_MS',
        },
      ],
    })
    assert.equal(created.created.length, 2)
    assert.equal(created.errors.length, 0)

    // Modify both sentences and code values -> causes anchor + link drift
    writeFiles(root, {
      'docs/app.md': 'Retry limit is 5 attempts. Timeout is 10000ms.\n',
      'src/config.ts': 'export const RETRY_LIMIT = 5\nexport const TIMEOUT_MS = 10000\n',
    })

    const reviews = await api.callMcpTool(ws, 'list_reviews', {})
    assert.equal(reviews.anchors.length, 2)
    assert.equal(reviews.links.length, 2)

    const retryAnchor = reviews.anchors.find((a) => a.anchor.binding.exact.includes('Retry'))
    const timeoutAnchor = reviews.anchors.find((a) => a.anchor.binding.exact.includes('Timeout'))

    const resolved = await api.callMcpTool(ws, 'batch_resolve_reviews', {
      anchors: [
        { id: retryAnchor.anchor.id, locator: 'docs/app.md::Retry limit is 5 attempts.' },
        { id: timeoutAnchor.anchor.id, locator: 'docs/app.md::Timeout is 10000ms.' },
      ],
      links: reviews.links.map((item) => ({
        id: item.link.id,
        decision: 'confirm',
      })),
    })
    assert.equal(resolved.errors.length, 0)
    assert.equal(resolved.anchors.length, 2)
    assert.equal(resolved.links.length, 2)

    const drift = await api.callMcpTool(ws, 'check_drift', {})
    assert.equal(drift.drifted, false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('CLI coverage, init --dense, exempt, escalate, badges, and min-coverage gate work end-to-end', () => {
  const root = makeTempDir()
  try {
    writeFiles(root, {
      'docs/readme.md': 'Welcome aboard. Default port is 8080. Metrics export to Datadog.\n',
      'src/server.ts': 'export const DEFAULT_PORT = 8080\n',
    })

    const initOut = runCli(root, ['init', '--dense'])
    assert.match(initOut, /dense mode enabled/)
    assert.equal(fs.existsSync(path.join(root, '.kankei/coverage.json')), true)

    runCli(root, [
      'link',
      'docs/readme.md::Default port is 8080.',
      'explains',
      'src/server.ts::DEFAULT_PORT',
      '--note',
      'Default port matches server constant',
    ])
    runCli(root, ['exempt', 'docs/readme.md::Welcome aboard.', '--reason', 'Greeting'])
    runCli(root, [
      'escalate',
      'docs/readme.md::Metrics export to Datadog.',
      '--reason',
      'No Datadog client found in repo',
    ])

    const mdOut = runCli(root, [
      'coverage',
      '--format',
      'markdown',
      '--badge',
      'badges/cov.svg',
      '--badge-json',
      'badges/cov.json',
    ])
    assert.match(mdOut, /Kankei Document Coverage — 50%/)
    assert.match(mdOut, /Needs Human Hint/)
    assert.match(mdOut, /Metrics export to Datadog/)

    const svg = fs.readFileSync(path.join(root, 'badges/cov.svg'), 'utf8')
    assert.match(svg, /<svg/)
    assert.match(svg, /50%/)
    const badgeJson = JSON.parse(fs.readFileSync(path.join(root, 'badges/cov.json'), 'utf8'))
    assert.equal(badgeJson.schemaVersion, 1)
    assert.equal(badgeJson.message, '50%')
    assert.equal(badgeJson.color, 'yellow')

    // Gate fails with exit code 2 when below --min-coverage
    const gate = spawnSync(process.execPath, [cli, 'coverage', '--min-coverage', '80', '--root', root], {
      encoding: 'utf8',
    })
    assert.equal(gate.status, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('skills/kankei-dense/SKILL.md and plugin/skills/kankei-dense/SKILL.md stay in sync', () => {
  const repoRoot = path.resolve(__dirname, '..')
  assert.equal(
    fs.readFileSync(path.join(repoRoot, 'plugin/skills/kankei-dense/SKILL.md'), 'utf8'),
    fs.readFileSync(path.join(repoRoot, 'skills/kankei-dense/SKILL.md'), 'utf8'),
  )
})

test('GitHub Action script supports coverage reporting, badge output, step outputs, and min-coverage gate', () => {
  const root = makeTempDir('kankei-action-cov-')
  try {
    writeFiles(root, {
      'docs/spec.md': 'Default port is 8080. Retries happen twice.\n',
      'src/app.ts': 'export const PORT = 8080\n',
    })
    runCli(root, ['init', '--dense'])
    runCli(root, ['link', 'docs/spec.md::Default port is 8080.', 'explains', 'src/app.ts::PORT'])

    const outputFile = path.join(root, 'gh-output.txt')
    const summaryFile = path.join(root, 'gh-summary.md')
    fs.writeFileSync(outputFile, '')
    fs.writeFileSync(summaryFile, '')

    const actionScript = path.resolve(__dirname, '..', 'scripts', 'action.mjs')
    const res = spawnSync(process.execPath, [actionScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        INPUT_ROOT: root,
        INPUT_COMMENT: 'false',
        INPUT_COVERAGE: 'true',
        INPUT_MIN_COVERAGE: '80',
        INPUT_COVERAGE_BADGE: 'badges/action-cov.svg',
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    })
    assert.equal(res.status, 2, res.stderr)
    const ghOut = fs.readFileSync(outputFile, 'utf8')
    assert.match(ghOut, /coverage-percent=50/)
    assert.match(ghOut, /uncovered-segments=1/)
    assert.match(ghOut, /needs-human-segments=0/)
    const ghSummary = fs.readFileSync(summaryFile, 'utf8')
    assert.match(ghSummary, /Kankei Document Coverage — 50%/)
    assert.equal(fs.existsSync(path.join(root, 'badges/action-cov.svg')), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('coverage respects .kankeiignore and .gitignore for HTML files', () => {
  const root = makeTempDir('kankei-cov-ignore-')
  try {
    writeFiles(root, {
      '.kankeiignore': 'site/\n',
      'docs/spec.md': 'Default port is 8080.\n',
      'site/index.html': '<!doctype html><html><body><p>Ignored static site sentence.</p></body></html>\n',
      'pages/app.html': '<!doctype html><html><body><p>Tracked HTML sentence.</p></body></html>\n',
    })
    runCli(root, ['init', '--dense'])
    const report = JSON.parse(runCli(root, ['coverage', '--format', 'json']))
    const paths = report.files.map((f) => f.path)
    assert.ok(paths.includes('docs/spec.md'))
    assert.ok(paths.includes('pages/app.html'))
    assert.ok(!paths.includes('site/index.html'), 'Ignored HTML file should not appear in coverage: ' + paths.join(', '))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('coverage --audit and MCP inspect_coverage(audit) detect explicit ref gaps, partial-span masking, multi-claim links, normative exempts, and unlinked files', async () => {
  const root = makeTempDir('kankei-cov-audit-')
  try {
    writeFiles(root, {
      '.kankeiignore': 'ignored/\n',
      'ignored/skip.md': 'Ignored doc should not appear anywhere.\n',
      'tsconfig.json': '{"compilerOptions":{"strict":true}}\n',
      'schema/data.json': '{"type":"object"}\n',
      'src/app.ts': 'export function run() { return 1 }\nexport function helper() { return 2 }\n',
      'src/orphan.ts': 'export function orphan() { return 3 }\n',
      'test/app.test.js': 'console.log("ok")\n',
      'docs/history/old.md': 'Legacy rule MUST NOT trigger normative exempt warning.\n',
      'docs/guide.md': [
        '# Guide',
        '',
        '- See [Schema](schema/data.json) and `src/app.ts` for data types.',
        '',
        'The command `kankei run` performs deterministic validation, reconciles all workspace anchors, checks byte ranges, and updates lockfiles safely across repositories.',
        '',
        'Advanced mode combines `alphaFlag`, `betaLimit`, `gammaCache`, `deltaHook`, `epsilonAudit`, and `zetaSync` into one unified pipeline across modules with deterministic verification and reporting behavior.',
        '',
        'Tools encountering unknown fields MUST follow these rules:',
        '',
        'Consumers MUST NOT execute received paths as shell commands.',
        '',
      ].join('\n'),
    })

    runCli(root, ['init', '--dense'])
    // Link only src/app.ts on line 3 (missing schema/data.json)
    runCli(root, [
      'link',
      'docs/guide.md::See [Schema](schema/data.json) and `src/app.ts` for data types.',
      'explains',
      'src/app.ts::run',
    ])
    // Link only a short sub-span ("kankei run") on line 5 -> partial-span-only masking
    runCli(root, ['link', 'docs/guide.md::kankei run', 'explains', 'src/app.ts::run'])
    // Link long multi-claim sentence to only 1 target -> multi-claim-single-target info
    runCli(root, [
      'link',
      'docs/guide.md::Advanced mode combines `alphaFlag`, `betaLimit`, `gammaCache`, `deltaHook`, `epsilonAudit`, and `zetaSync` into one unified pipeline across modules with deterministic verification and reporting behavior.',
      'explains',
      'src/app.ts::run',
    ])
    // Exempt lead-in (should NOT trigger), normative MUST NOT (SHOULD trigger), and history archive (should NOT trigger)
    runCli(root, [
      'exempt',
      'docs/guide.md::Tools encountering unknown fields MUST follow these rules:',
      '--reason',
      'Lead-in line',
    ])
    runCli(root, [
      'exempt',
      'docs/guide.md::Consumers MUST NOT execute received paths as shell commands.',
      '--reason',
      'External consumer warning',
    ])
    runCli(root, [
      'exempt',
      'docs/history/old.md::Legacy rule MUST NOT trigger normative exempt warning.',
      '--reason',
      'Archived design doc',
    ])

    // Standard coverage is 100%, yet audit catches all semantic gaps
    const std = JSON.parse(runCli(root, ['coverage', '--format', 'json']))
    assert.equal(std.summary.coveragePercent, 100)
    assert.equal(std.audit, undefined)

    const audited = JSON.parse(runCli(root, ['coverage', '--audit', '--format', 'json']))
    assert.ok(audited.audit)
    assert.equal(audited.audit.summary.missingExplicitRefs, 1)
    assert.equal(audited.audit.summary.partialSpanOnly, 1)
    assert.equal(audited.audit.summary.multiClaimSingleTarget, 1)
    assert.equal(audited.audit.summary.normativeExempt, 1)
    assert.equal(audited.audit.summary.warnings, 3)
    assert.equal(audited.audit.summary.infos, 1)

    const missingRef = audited.audit.findings.find((f) => f.kind === 'missing-explicit-ref')
    assert.deepEqual(missingRef.missingRefs, ['schema/data.json'])
    const partial = audited.audit.findings.find((f) => f.kind === 'partial-span-only')
    assert.equal(partial.severity, 'warning')
    const multi = audited.audit.findings.find((f) => f.kind === 'multi-claim-single-target')
    assert.equal(multi.severity, 'info')
    const normative = audited.audit.findings.find((f) => f.kind === 'normative-exempt')
    assert.equal(normative.path, 'docs/guide.md')

    // Unlinked files include exempt-only doc, test, configs, and orphan source, while respecting .kankeiignore
    assert.deepEqual(audited.audit.unlinkedFiles.docs, ['docs/history/old.md'])
    assert.ok(!audited.audit.unlinkedFiles.docs.includes('docs/guide.md'))
    assert.ok(audited.audit.unlinkedFiles.tests.includes('test/app.test.js'))
    assert.ok(audited.audit.unlinkedFiles.configs.includes('tsconfig.json'))
    assert.ok(audited.audit.unlinkedFiles.configs.includes('schema/data.json'))
    assert.ok(audited.audit.unlinkedFiles.sources.includes('src/orphan.ts'))
    assert.ok(!audited.audit.unlinkedFiles.docs.includes('ignored/skip.md'))

    // --audit --strict exits with code 2 when warning findings exist
    const strictFail = spawnSync(process.execPath, [cli, 'coverage', '--audit', '--strict', '--root', root], {
      encoding: 'utf8',
    })
    assert.equal(strictFail.status, 2)
    assert.match(strictFail.stdout, /Coverage Quality Audit:/)

    // Markdown output includes audit table
    const md = runCli(root, ['coverage', '--audit', '--format', 'markdown'])
    assert.match(md, /### Coverage Quality Audit/)
    assert.match(md, /missing-explicit-ref/)

    // MCP inspect_coverage({ audit: true }) returns the same audit object
    const ws = new api.Workspace(root)
    const mcpRes = await api.callMcpTool(ws, 'inspect_coverage', { includeSegments: false, audit: true })
    assert.equal(mcpRes.audit.summary.warnings, 3)
    assert.equal(mcpRes.audit.summary.infos, 1)

    // Doctor respects .kankeiignore and reports unlinkedConfigs
    const docReport = await api.runDoctor({ root, scope: 'local', homeDir: root })
    assert.ok(!docReport.suggestions.unlinkedDocs.includes('ignored/skip.md'))
    assert.ok(docReport.suggestions.unlinkedTests.includes('test/app.test.js'))
    assert.ok(docReport.suggestions.unlinkedConfigs.includes('tsconfig.json'))
    const formattedDoctor = api.formatDoctorReport(docReport)
    assert.match(formattedDoctor, /Configs \(\d+\):/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


