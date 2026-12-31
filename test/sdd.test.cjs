const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')

const api = require('../dist/core.cjs')
const cli = path.resolve(__dirname, '..', 'dist', 'cli.cjs')

function makeTempDir(prefix = 'kankei-sdd-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, 'utf8')
  }
}

function runCli(root, args, envExtra = {}) {
  const stdout = execFileSync(process.execPath, [cli, ...args, '--root', root], {
    encoding: 'utf8',
    env: { ...process.env, ...envExtra },
  })
  return stdout
}

test('classifySddPath and detectSddPresets recognize Spec Kit, Kiro, and OpenSpec layouts', () => {
  const paths = [
    '.specify/specs/001-checkout/spec.md',
    '.specify/specs/001-checkout/plan.md',
    '.specify/specs/001-checkout/tasks.md',
    '.specify/memory/constitution.md',
    'specs/002-billing/spec.md',
    '.kiro/specs/auth/requirements.md',
    '.kiro/specs/auth/design.md',
    '.kiro/steering/product.md',
    'openspec/specs/shipping/spec.md',
    'openspec/changes/add-express/proposal.md',
    'docs/guide.md',
    'README.md',
  ]

  assert.equal(api.classifySddPath('.specify/specs/001-checkout/spec.md')?.isPrimarySpec, true)
  assert.equal(api.classifySddPath('.specify/specs/001-checkout/tasks.md')?.isPrimarySpec, false)
  assert.equal(api.classifySddPath('.kiro/specs/auth/requirements.md')?.framework, 'kiro')
  assert.equal(api.classifySddPath('.kiro/specs/auth/requirements.md')?.isPrimarySpec, true)
  assert.equal(api.classifySddPath('openspec/specs/shipping/spec.md')?.framework, 'openspec')
  assert.equal(api.classifySddPath('openspec/specs/shipping/spec.md')?.isPrimarySpec, true)
  assert.equal(api.classifySddPath('openspec/changes/add-express/proposal.md')?.isPrimarySpec, false)
  assert.equal(api.classifySddPath('docs/guide.md'), undefined)

  const presets = api.detectSddPresets(paths)
  assert.deepEqual(
    presets.map((p) => p.framework),
    ['spec-kit', 'kiro', 'openspec'],
  )
  assert.deepEqual(presets[0].features, ['001-checkout', '002-billing', 'constitution'])
  assert.deepEqual(presets[1].features, ['auth', 'steering'])
  assert.deepEqual(presets[2].features, ['add-express', 'shipping'])
})

test('requirement-ID locators resolve headings, bullets, tables, paragraphs, and detect drift', async (t) => {
  const root = makeTempDir()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  writeFiles(root, {
    'specs/001-checkout/spec.md': [
      '---',
      'title: Checkout Spec',
      '---',
      '',
      '# Checkout Specification',
      '',
      'Summary: FR-002 is verified by checkout tests.',
      '',
      '```markdown',
      '- **FR-001**: Example inside fenced code block must be ignored.',
      '```',
      '',
      '### FR-001: Checkout total includes shipping',
      'The `calculate_total` function MUST include `SHIPPING_FEE` in the final total.',
      '',
      '## Functional Requirements',
      '',
      '- **FR-002**: The `apply_discount` function MUST cap discounts at 50%',
      '  and never return a negative total.',
      '- **BILL-42**: Custom billing IDs are resolved via explicit req= syntax.',
      '',
      '| ID | Description |',
      '| --- | --- |',
      '| REQ-003 | Tax rate MUST use `TAX_RATE` env var. |',
      '',
      '**NFR-001**: Checkout latency MUST stay under 200ms.',
      '',
      '## Duplicate Example',
      '- **REQ-999**: First duplicate definition.',
      '- **REQ-999**: Second duplicate definition.',
      '',
    ].join('\n'),
    'src/pricing.py': [
      'SHIPPING_FEE = 5',
      'TAX_RATE = 0.1',
      '',
      'def calculate_total(subtotal):',
      '    return subtotal + SHIPPING_FEE',
      '',
      'def apply_discount(total, pct):',
      '    capped = min(pct, 50)',
      '    return max(0, total * (1 - capped / 100))',
      '',
    ].join('\n'),
  })

  const ws = new api.Workspace(root)
  api.initLinkbase(ws)
  let g = await api.indexWorkspace(ws)

  // 1. Heading requirement resolves via both req=FR-001 and bare FR-001 to the heading anchor
  const epHeadingExplicit = api.locate(ws, g, 'specs/001-checkout/spec.md::req=FR-001')
  const epHeadingBare = api.locate(ws, g, 'specs/001-checkout/spec.md::FR-001')
  assert.deepEqual(epHeadingExplicit, epHeadingBare)
  const headingAnchorId = api.resolveLocator(ws, g, 'specs/001-checkout/spec.md::req=FR-001')
  const headingAnchor = g.anchors.find((a) => a.id === headingAnchorId)
  assert.equal(headingAnchor.kind, 'heading')

  // 2. Bullet requirement captures full multi-line item even though FR-002 is also mentioned in Summary
  const epBullet = api.locate(ws, g, 'specs/001-checkout/spec.md::FR-002')
  const doc = ws.read('specs/001-checkout/spec.md')
  const bulletBinding = doc.bind(epBullet.selector)
  assert.match(bulletBinding.exact, /apply_discount/)
  assert.match(bulletBinding.exact, /never return a negative total/)

  // 3. Custom requirement ID works via explicit req=BILL-42
  const epCustom = api.locate(ws, g, 'specs/001-checkout/spec.md::req=BILL-42')
  assert.match(doc.bind(epCustom.selector).exact, /Custom billing IDs/)

  // 4. Table row and paragraph prefix requirements resolve cleanly
  const epTable = api.locate(ws, g, 'specs/001-checkout/spec.md::REQ-003')
  assert.match(doc.bind(epTable.selector).exact, /TAX_RATE/)
  const epPara = api.locate(ws, g, 'specs/001-checkout/spec.md::NFR-001')
  assert.match(doc.bind(epPara.selector).exact, /under 200ms/)

  // 5. Error cases: duplicate ID -> ambiguous, missing req= -> notFound, non-prose req= -> badSelector
  assert.throws(() => api.locate(ws, g, 'specs/001-checkout/spec.md::req=REQ-999'), { code: 'ambiguous' })
  assert.throws(() => api.locate(ws, g, 'specs/001-checkout/spec.md::REQ-999'), { code: 'ambiguous' })
  assert.throws(() => api.locate(ws, g, 'specs/001-checkout/spec.md::req=FR-404'), { code: 'notFound' })
  assert.throws(() => api.locate(ws, g, 'src/pricing.py::req=FR-001'), { code: 'badSelector' })

  // 6. Create link via req=FR-002, verify resolveLocator round-trips, and verify edit triggers drift
  await ws.update((cur) =>
    api.createLink(
      ws,
      cur,
      api.locate(ws, cur, 'specs/001-checkout/spec.md::req=FR-002'),
      api.locate(ws, cur, 'src/pricing.py::apply_discount'),
      'specifies',
      'agent',
      { note: 'FR-002: discount cap must stay at 50%' },
    ),
  )
  api.writeLinkbase(ws, ws.load())
  g = ws.load()
  const linkedAnchorId = api.resolveLocator(ws, g, 'specs/001-checkout/spec.md::FR-002')
  assert.ok(linkedAnchorId)

  // Modify the requirement wording -> drift must be detected
  const updatedSpec = fs
    .readFileSync(path.join(root, 'specs/001-checkout/spec.md'), 'utf8')
    .replace('cap discounts at 50%', 'cap discounts at 40%')
  fs.writeFileSync(path.join(root, 'specs/001-checkout/spec.md'), updatedSpec, 'utf8')
  const reconciled = await api.reconcileWorkspace(ws, { fast: true })
  const st = api.stats(reconciled)
  assert.ok(st.pendingAnchors > 0 || st.pendingLinks > 0, 'editing requirement item should trigger drift')
})

test('discover --preset sdd, doctor, and MCP discover_links support Spec Kit, Kiro, and OpenSpec', async (t) => {
  const root = makeTempDir()
  const fakeHome = makeTempDir('kankei-home-')
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(fakeHome, { recursive: true, force: true })
  })

  writeFiles(root, {
    'README.md': [
      '# Demo App',
      '',
      '## Checkout',
      'Set `CHECKOUT_CURRENCY` when calling `compute_checkout_total`.',
      '',
    ].join('\n'),
    '.specify/specs/001-checkout/spec.md': [
      '# Checkout Spec',
      '',
      '## Functional Requirements',
      '',
      '- **FR-001**: `compute_checkout_total` MUST respect `CHECKOUT_CURRENCY` and include shipping.',
      '- **FR-002**: `validate_coupon_code` MUST reject expired codes when `COUPON_STRICT_MODE` is enabled.',
      '',
    ].join('\n'),
    '.kiro/specs/auth/requirements.md': [
      '# Auth Requirements',
      '',
      '### REQ-001: Session Token Validation',
      'The `verify_session_token` function MUST read `SESSION_SIGNING_KEY` and reject expired tokens.',
      '',
    ].join('\n'),
    'openspec/specs/shipping/spec.md': [
      '# Shipping Spec',
      '',
      '- **SPEC-001**: `estimate_shipping_rate` MUST apply `SHIPPING_ZONE_TABLE` for international orders.',
      '',
    ].join('\n'),
    'src/checkout.py': [
      'CHECKOUT_CURRENCY = "USD"',
      'COUPON_STRICT_MODE = True',
      '',
      'def compute_checkout_total(items):',
      '    return (CHECKOUT_CURRENCY, sum(items))',
      '',
      'def validate_coupon_code(code):',
      '    return COUPON_STRICT_MODE and bool(code)',
      '',
    ].join('\n'),
    'src/auth.py': [
      'SESSION_SIGNING_KEY = "secret"',
      '',
      'def verify_session_token(token):',
      '    return bool(token) and bool(SESSION_SIGNING_KEY)',
      '',
    ].join('\n'),
    'src/shipping.py': [
      'SHIPPING_ZONE_TABLE = {"intl": 25}',
      '',
      'def estimate_shipping_rate(zone):',
      '    return SHIPPING_ZONE_TABLE.get(zone, 5)',
      '',
    ].join('\n'),
  })

  const ws = new api.Workspace(root)
  api.initLinkbase(ws)
  await api.indexWorkspace(ws)

  // 1. Doctor detects all 3 SDD frameworks, prioritizes SDD specs, and recommends --preset sdd
  const docReport = await api.runDoctor({ root, scope: 'local', homeDir: fakeHome })
  assert.deepEqual(
    docReport.workspace.sdd.map((p) => p.framework),
    ['spec-kit', 'kiro', 'openspec'],
  )
  assert.ok(docReport.suggestions.unlinkedDocs[0].includes('spec') || docReport.suggestions.unlinkedDocs[0].includes('requirements'))
  assert.ok(docReport.nextSteps.some((s) => s.includes('kankei discover --preset sdd')))
  const formattedDoctor = api.formatDoctorReport(docReport)
  assert.match(formattedDoctor, /SDD:/)
  assert.match(formattedDoctor, /GitHub Spec Kit/)
  assert.match(formattedDoctor, /AWS Kiro/)
  assert.match(formattedDoctor, /OpenSpec/)

  // 2. Discover with preset='sdd' returns requirement-ID candidates with rel='specifies' and excludes README.md
  const sddAll = await api.discoverLinkCandidates(ws, { preset: 'sdd', useGit: false, homeDir: fakeHome })
  assert.equal(sddAll.preset, 'sdd')
  assert.equal(sddAll.sddPresets.length, 3)
  assert.ok(sddAll.candidates.length >= 4, `expected >= 4 SDD candidates, got ${sddAll.candidates.length}`)
  assert.ok(sddAll.candidates.every((c) => c.docPath !== 'README.md'))
  assert.ok(sddAll.candidates.every((c) => c.rel === 'specifies'))
  assert.ok(sddAll.candidates.some((c) => c.from === '.specify/specs/001-checkout/spec.md::req=FR-001' && c.suggestedShard === '001-checkout'))
  assert.ok(sddAll.candidates.some((c) => c.from === '.specify/specs/001-checkout/spec.md::req=FR-002'))
  assert.ok(sddAll.candidates.some((c) => c.from === '.kiro/specs/auth/requirements.md::req=REQ-001' && c.sddFramework === 'kiro'))
  assert.ok(sddAll.candidates.some((c) => c.from === 'openspec/specs/shipping/spec.md::req=SPEC-001' && c.sddFramework === 'openspec'))

  // 3. Tool-specific presets scope strictly to that framework
  const kiroOnly = await api.discoverLinkCandidates(ws, { preset: 'kiro', useGit: false, homeDir: fakeHome })
  assert.ok(kiroOnly.candidates.length >= 1)
  assert.ok(kiroOnly.candidates.every((c) => c.sddFramework === 'kiro'))

  const openspecOnly = await api.discoverLinkCandidates(ws, { preset: 'openspec', useGit: false, homeDir: fakeHome })
  assert.ok(openspecOnly.candidates.length >= 1)
  assert.ok(openspecOnly.candidates.every((c) => c.sddFramework === 'openspec'))

  // 4. CLI discover --preset spec-kit --apply --shard 001-checkout persists links and passes strict check
  const cliOut = runCli(
    root,
    ['discover', '--preset', 'spec-kit', '--no-git', '--apply', '--shard', '001-checkout', '--limit', '1', '--json'],
    { KANKEI_HOME: fakeHome },
  )
  const applied = JSON.parse(cliOut)
  assert.equal(applied.applied, 1)
  assert.ok(fs.existsSync(path.join(root, '.kankei/links/001-checkout.json')))

  // 5. Re-running discover skips the already-linked requirement while surfacing the second requirement in the same spec
  const expand = await api.discoverLinkCandidates(ws, { preset: 'spec-kit', useGit: false, homeDir: fakeHome })
  assert.equal(expand.mode, 'expand')
  assert.equal(expand.candidates.length, 1)
  assert.notEqual(expand.candidates[0].from, applied.candidates[0].from)

  // 6. Strict check is clean
  runCli(root, ['check', '--strict', '--fast'], { KANKEI_HOME: fakeHome })

  // 7. MCP discover_links supports preset parameter
  const mcpResp = await api.handleMcpMessage(
    ws,
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'discover_links', arguments: { preset: 'kiro', useGit: false } },
    }),
  )
  const mcpData = JSON.parse(mcpResp.result.content[0].text)
  assert.equal(mcpData.preset, 'kiro')
  assert.ok(mcpData.candidates.every((c) => c.sddFramework === 'kiro'))
})
