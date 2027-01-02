const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { fixture, api } = require('./helpers.cjs')
const cli = path.resolve('dist/cli.cjs')

// Minimal SCIP protobuf encoder for custom-language SCIP capture tests.
function encodeVarint(n) {
  let v = BigInt.asUintN(64, BigInt(n))
  const out = []
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return Buffer.from(out)
}
const tag = (field, wire) => encodeVarint((field << 3) | wire)
const bytesField = (field, buf) => Buffer.concat([tag(field, 2), encodeVarint(buf.length), buf])
const strField = (field, s) => bytesField(field, Buffer.from(s, 'utf8'))
const varintField = (field, n) => Buffer.concat([tag(field, 0), encodeVarint(n)])

function encodeScipIndex(documents) {
  const parts = []
  for (const doc of documents) {
    const docParts = [strField(1, doc.relativePath)]
    for (const occ of doc.occurrences) {
      const occParts = [
        bytesField(1, Buffer.concat(occ.range.map(encodeVarint))),
        strField(2, occ.symbol),
      ]
      if (occ.symbolRoles) occParts.push(varintField(3, occ.symbolRoles))
      docParts.push(bytesField(2, Buffer.concat(occParts)))
    }
    if (doc.language) docParts.push(strField(4, doc.language))
    if (doc.positionEncoding) docParts.push(varintField(6, doc.positionEncoding))
    parts.push(bytesField(2, Buffer.concat(docParts)))
  }
  return Buffer.concat(parts)
}

function writeFakeRubyAdapter(dir, version = '1.0.0') {
  const scriptPath = path.join(dir, 'ruby-adapter.cjs')
  const code = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const VERSION = ${JSON.stringify(version)}

function byteOffset(text, charIdx) {
  return Buffer.byteLength(text.slice(0, charIdx), 'utf8')
}

function extractRuby(params) {
  const text = params.text || ''
  const definitions = []
  const uses = []
  const imports = []
  const comments = []

  // Simple require_relative './foo'
  for (const m of text.matchAll(/^\\s*require_relative\\s+['"]([^'"]+)['"]/gm)) {
    const target = m[1].replace(/^\\.\\//, '').replace(/\\.rb$/, '') + '.rb'
    const dir = params.path.includes('/') ? params.path.slice(0, params.path.lastIndexOf('/') + 1) : ''
    const resolved = m[1].startsWith('../')
      ? m[1].replace(/^\\.\\.\\//, '') + '.rb'
      : dir + target
    // Extract imported symbol hint comment or default known symbols
    for (const name of ['apply_tax', 'compute_tax']) {
      imports.push({ name, local: name, module: m[1], paths: [resolved] })
    }
  }

  // Extract def name(params) ... end with body-only signature (omits def name for rename tracking)
  const defRe = /^([ \\t]*)def\\s+([a-zA-Z_][a-zA-Z0-9_]*)(\\([^\\n]*\\))?\\n([\\s\\S]*?)^\\1end\\b/gm
  for (const m of text.matchAll(defRe)) {
    const fullStart = m.index
    const defName = m[2]
    const nameIdx = text.indexOf(defName, fullStart + m[1].length + 3)
    const start = byteOffset(text, nameIdx)
    const end = byteOffset(text, nameIdx + defName.length)
    const paramsPart = m[3] || ''
    const bodyPart = m[4] || ''
    definitions.push({
      start,
      end,
      label: defName,
      scope: '',
      exported: true,
      signature: 'ruby:def\\n' + paramsPart + '\\n' + bodyPart,
    })
  }

  // Extract simple calls like apply_tax(100) or compute_tax(100)
  for (const m of text.matchAll(/\\b(apply_tax|compute_tax)\\s*\\(/g)) {
    const before = text.slice(Math.max(0, m.index - 8), m.index)
    if (/\\bdef\\s+$/.test(before)) continue
    const start = byteOffset(text, m.index)
    const end = byteOffset(text, m.index + m[1].length)
    uses.push({ start, end, label: m[1], scope: '' })
  }

  // Extract line comments starting with #
  const lines = text.split('\\n')
  let offset = 0
  for (const line of lines) {
    const hashIdx = line.indexOf('#')
    if (hashIdx >= 0 && !line.slice(0, hashIdx).includes('"')) {
      const cStart = offset + hashIdx
      const cEnd = offset + line.length
      comments.push({
        kind: 'normal',
        start: byteOffset(text, cStart),
        end: byteOffset(text, cEnd),
        localExcluded: ['local_tmp'],
      })
    }
    offset += line.length + 1
  }

  return { definitions, uses, imports, comments }
}

rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'exit') process.exit(0)
  let result
  if (msg.method === 'initialize') {
    result = {
      name: 'fake-ruby-adapter',
      version: VERSION,
      adapterProtocol: '0.1',
      formats: ['ruby'],
      extensions: ['.rb'],
      positionEncoding: 'utf-8',
      capabilities: { definitions: true, uses: true, imports: true, comments: true },
    }
  } else if (msg.method === 'adapter/extract') {
    result = extractRuby(msg.params)
  } else if (msg.method === 'shutdown') {
    result = null
  }
  if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  }
})
`
  fs.writeFileSync(scriptPath, code, 'utf8')
  return scriptPath
}

test('declarative languages in kankei.config.json power indexing, commentMentions, discover, dense audit, and doctor', async (t) => {
  const { root, ws, index, link, write } = fixture(t, {
    'kankei.config.json': JSON.stringify({
      commentMentions: true,
      languages: [
        {
          id: 'ruby',
          extensions: ['.rb'],
          lspLanguageId: 'ruby',
          testPatterns: ['_spec.rb', 'spec/**'],
          manifestFiles: ['Gemfile'],
          comments: {
            line: ['#'],
            block: [['=begin', '=end']],
            lspDocSupport: 'none',
          },
        },
        {
          id: 'csharp',
          extensions: ['cs'],
          lspLanguageId: 'csharp',
          testPatterns: ['Tests.cs'],
          comments: {
            line: ['//'],
            block: [['/*', '*/']],
            docLine: ['///'],
            lspDocSupport: 'full',
          },
        },
      ],
    }),
    'Gemfile': 'source "https://rubygems.org"\ngem "rspec"\n',
    'docs/billing.md': [
      '# Billing Guide',
      '',
      'Set `BILLING_TAX_RATE` to control the Ruby checkout calculator.',
      'Shipping is always rounded up.',
    ].join('\n'),
    'lib/pricing.rb': [
      '# Must stay in sync with `docs/billing.md` and `shared_rate`.',
      'URL = "https://example.com/#not-comment `docs/billing.md`"',
      "SINGLE = '# also not a `shared_rate` comment'",
      'def calculate_ruby_total(amount)',
      '  rate = ENV["BILLING_TAX_RATE"]',
      '  amount * rate.to_f',
      'end',
    ].join('\n'),
    'spec/pricing_spec.rb': 'RSpec.describe "pricing" do\nend\n',
    'src/Billing.cs': [
      '/// Must stay aligned with `shared_rate` contract.',
      'public class Billing {',
      '  // Normal comment referencing `shared_rate`.',
      '  public int Compute() { return 1; }',
      '}',
    ].join('\n'),
    'src/BillingTests.cs': 'public class BillingTests {}\n',
    'shared.py': 'def shared_rate():\n    return 1.1\n',
  })

  const g = await index()
  assert(api.validateWorkspace(ws, g))

  // Custom formats are indexed as first-class resources (not lazy 'asset')
  const rbRes = g.resources.find((r) => r.path === 'lib/pricing.rb')
  const csRes = g.resources.find((r) => r.path === 'src/Billing.cs')
  assert.equal(rbRes?.format, 'ruby')
  assert.equal(csRes?.format, 'csharp')

  // commentMentions works for custom languages:
  // - Ruby (lspDocSupport: none): links both `docs/billing.md` and `shared_rate`, ignores string literal!
  // - C# (lspDocSupport: full): defers `///` doc comment, links normal `//` comment!
  const mentions = g.links
    .filter((l) => l.owner === 'mentions')
    .map((l) => {
      const s = api.findAnchor(g, l.source)
      const dst = api.findAnchor(g, l.target)
      return { fromPath: s.path, fromText: s.binding.exact, toPath: dst.path, toLabel: dst.label }
    })
  const rbMentions = mentions.filter((m) => m.fromPath === 'lib/pricing.rb')
  assert.equal(rbMentions.length, 2)
  assert.deepEqual(
    rbMentions.map((m) => [m.fromText, m.toPath]).sort(),
    [
      ['docs/billing.md', 'docs/billing.md'],
      ['shared_rate', 'shared.py'],
    ],
  )
  const csMentions = mentions.filter((m) => m.fromPath === 'src/Billing.cs')
  assert.equal(csMentions.length, 1)
  assert.equal(csMentions[0].toLabel, 'shared_rate')

  // discover_links discovers both doc<->custom-code contract tokens AND custom-language commentReferences
  const disc = await api.discoverLinkCandidates(ws, { useGit: false })
  assert(
    disc.candidates.some((c) => c.docPath === 'docs/billing.md' && c.codePath === 'lib/pricing.rb'),
    'expected discover candidate between docs/billing.md and lib/pricing.rb via BILLING_TAX_RATE',
  )
  assert(
    disc.commentReferences.some((c) => c.sourcePath === 'lib/pricing.rb' && c.targetPath === 'docs/billing.md'),
    'expected commentReferences from lib/pricing.rb -> docs/billing.md',
  )
  // C# strong contract cue in /// doc comment IS surfaced in discover commentReferences (semantic drift protection)
  assert(
    disc.commentReferences.some(
      (c) => c.sourcePath === 'src/Billing.cs' && c.commentKind === 'doc' && c.hasContractCue,
    ),
    'expected strong contract cue in C# /// doc comment to surface in commentReferences',
  )

  // Dense coverage --audit detects custom sources, custom tests, and custom manifests
  const covBefore = api.computeCoverage(ws, g, { audit: true })
  assert(covBefore.audit.unlinkedFiles.sources.includes('lib/pricing.rb'))
  assert(covBefore.audit.unlinkedFiles.sources.includes('src/Billing.cs'))
  assert(covBefore.audit.unlinkedFiles.tests.includes('spec/pricing_spec.rb'))
  assert(covBefore.audit.unlinkedFiles.tests.includes('src/BillingTests.cs'))
  assert(covBefore.audit.unlinkedFiles.configs.includes('Gemfile'))

  // Doctor also surfaces custom unlinked tests and configs
  const docReport = await api.runDoctor({ root, homeDir: root })
  assert(docReport.suggestions.unlinkedTests.includes('spec/pricing_spec.rb'))
  assert(docReport.suggestions.unlinkedTests.includes('src/BillingTests.cs'))
  assert(docReport.suggestions.unlinkedConfigs.includes('Gemfile'))

  // Linking doc segment to custom language span covers the segment & removes file from unlinkedFiles.sources
  await link('docs/billing.md::Set `BILLING_TAX_RATE` to control the Ruby checkout calculator.', 'explains', 'lib/pricing.rb::L4-L7')
  const covAfter = api.computeCoverage(ws, ws.load(), { audit: true })
  assert(!covAfter.audit.unlinkedFiles.sources.includes('lib/pricing.rb'))
  assert.equal(covAfter.summary.covered, 1)

  // Invalid languages config fails closed with badConfig
  write('kankei.config.json', JSON.stringify({ languages: [{ id: 'python', extensions: ['.py2'] }] }))
  await assert.rejects(() => index(), { code: 'badConfig' })
  write('kankei.config.json', JSON.stringify({ languages: [{ id: 'myts', extensions: ['.ts'] }] }))
  await assert.rejects(() => index(), { code: 'badConfig' })
})

test('External Fact Adapter Protocol 0.1 supports definitions, fingerprints/renames, cross-file uses, verifies, comments, and caching', async (t) => {
  const { root, ws, write } = fixture(t, {
    'kankei.config.json': JSON.stringify({
      commentMentions: true,
      languages: [
        {
          id: 'ruby',
          extensions: ['.rb'],
          testPatterns: ['_spec.rb', 'spec/**'],
        },
      ],
    }),
    'docs/tax.md': '# Tax\n\nTax is 10 percent.\n',
    'lib/tax.rb': [
      'def apply_tax(amount)',
      '  amount * 1.1',
      'end',
    ].join('\n'),
    'lib/checkout.rb': [
      "require_relative './tax'",
      '# Must keep in sync with `apply_tax` and skip `local_tmp`.',
      'def run_checkout(x)',
      '  apply_tax(x)',
      'end',
    ].join('\n'),
    'spec/tax_spec.rb': [
      "require_relative '../lib/tax'",
      'def test_tax',
      '  apply_tax(100)',
      'end',
    ].join('\n'),
  })

  // Write trusted external adapter outside the workspace root
  const adapterDir = fs.mkdtempSync(path.join(path.dirname(root), 'kankei-adapter-'))
  t.after(() => fs.rmSync(adapterDir, { recursive: true, force: true }))
  const adapterScript = writeFakeRubyAdapter(adapterDir, '1.0.0')
  const adaptersFile = path.join(adapterDir, 'adapters.json')
  fs.writeFileSync(
    adaptersFile,
    JSON.stringify({
      kankeiAdapters: '0.1',
      adapters: [
        {
          name: 'ruby',
          formats: ['ruby'],
          extensions: ['.rb'],
          command: [process.execPath, adapterScript],
        },
      ],
    }),
  )

  // Run CLI index with --adapters-file
  const res = spawnSync(
    process.execPath,
    [cli, 'index', '--adapters-file', adaptersFile, '--json', '--root', root],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  const g = ws.load()
  assert(api.validateWorkspace(ws, g))

  // Definitions extracted with sha256 fingerprints
  const taxDef = g.anchors.find((a) => a.path === 'lib/tax.rb' && a.kind === 'definition' && a.label === 'apply_tax')
  assert(taxDef, 'expected apply_tax definition anchor')
  assert(taxDef.fingerprint?.startsWith('sha256:'), 'expected signature to be hashed into sha256 fingerprint')

  // Cross-file references (checkout.rb -> tax.rb) and test verifies (tax_spec.rb -> tax.rb)
  const syntaxLinks = g.links.filter((l) => l.owner === 'syntax')
  assert(
    syntaxLinks.some((l) => l.rel === 'references' && api.findAnchor(g, l.source).path === 'lib/checkout.rb' && l.target === taxDef.id),
    'expected cross-file references link from lib/checkout.rb to apply_tax',
  )
  assert(
    syntaxLinks.some((l) => l.rel === 'verifies' && api.findAnchor(g, l.source).path === 'spec/tax_spec.rb' && l.target === taxDef.id),
    'expected test verifies link from spec/tax_spec.rb to apply_tax',
  )

  // Comment mention from adapter-extracted comments (links `apply_tax`, filters `local_tmp`)
  const mentionLinks = g.links.filter((l) => l.owner === 'mentions')
  assert.equal(mentionLinks.length, 1)
  assert.equal(api.findAnchor(g, mentionLinks[0].source).binding.exact, 'apply_tax')
  assert.equal(mentionLinks[0].target, taxDef.id)

  // Discover uses external adapter definitions + cached comments
  const disc = await api.discoverLinkCandidates(ws, { useGit: false })
  assert(
    disc.commentReferences.some((c) => c.sourcePath === 'lib/checkout.rb' && c.to === 'lib/tax.rb::apply_tax'),
    'expected discover commentReferences to resolve to adapter-extracted symbol locator',
  )

  // Durable link to lib/tax.rb::apply_tax auto-relocates on pure rename (same signature, new name)!
  const durableLink = await ws.update((gr) =>
    api.createLink(ws, gr, api.locate(ws, gr, 'docs/tax.md::Tax is 10 percent.'), api.locate(ws, gr, 'lib/tax.rb::apply_tax'), 'explains', 'human'),
  )
  api.writeLinkbase(ws, ws.load())

  write(
    'lib/tax.rb',
    ['def compute_tax(amount)', '  amount * 1.1', 'end'].join('\n'),
  )
  const afterRename = await api.indexWorkspace(ws, { adaptersFile })
  assert.equal(api.findLink(afterRename, durableLink.id).status, 'active', 'pure rename with identical fingerprint should stay active')
  assert.equal(api.findAnchor(afterRename, durableLink.target).label, 'compute_tax')

  // Body change changes signature -> transitions durable link to review
  write(
    'lib/tax.rb',
    ['def compute_tax(amount)', '  amount * 1.2', 'end'].join('\n'),
  )
  const afterBodyChange = await api.indexWorkspace(ws, { adaptersFile })
  assert.equal(api.findLink(afterBodyChange, durableLink.id).status, 'review')

  // CLI one-off `kankei index -- CMD` works without adapters.json
  const oneOff = spawnSync(
    process.execPath,
    [cli, 'index', '--no-adapters', '--json', '--root', root],
    { encoding: 'utf8' },
  )
  assert.equal(oneOff.status, 0, oneOff.stderr)
  const gNoAdapters = ws.load()
  assert.equal(
    gNoAdapters.anchors.filter((a) => a.path === 'lib/checkout.rb' && a.kind === 'definition').length,
    0,
    '--no-adapters should skip external adapter execution',
  )

  const cliExec = spawnSync(
    process.execPath,
    [cli, 'index', '--json', '--root', root, '--', process.execPath, adapterScript],
    { encoding: 'utf8' },
  )
  assert.equal(cliExec.status, 0, cliExec.stderr)
  assert(
    ws.load().anchors.some((a) => a.path === 'lib/checkout.rb' && a.kind === 'definition' && a.label === 'run_checkout'),
    'kankei index -- CMD should discover dynamic adapter capabilities and extract definitions',
  )
})

test('JSON-RPC adapter/facts pushes validated facts, reindexes cleanly, and invalidates when file changes', async (t) => {
  const { ws, write } = fixture(t, {
    'kankei.config.json': JSON.stringify({ commentMentions: true }),
    'lib/math.rb': 'def double_val(n)\n  n * 2\nend\n',
    'lib/app.rb': '# Uses `double_val`\n',
  })

  const mathDoc = ws.read('lib/math.rb')
  const appDoc = ws.read('lib/app.rb')
  const defStart = Buffer.byteLength('def ', 'utf8')
  const defEnd = defStart + Buffer.byteLength('double_val', 'utf8')

  // Initialize advertises adapterProtocol and adapter/facts
  const initRes = await api.dispatch(ws, 'initialize', {})
  assert.equal(initRes.adapterProtocol, '0.1')
  assert(initRes.methods.includes('adapter/facts'))

  // Bad revision fails closed without storing anything
  await assert.rejects(
    () =>
      api.dispatch(ws, 'adapter/facts', {
        files: [
          {
            path: 'lib/math.rb',
            revision: 'sha256:' + '0'.repeat(64),
            format: 'ruby',
            facts: { definitions: [{ start: defStart, end: defEnd, label: 'double_val' }] },
          },
        ],
      }),
    { code: 'revisionMismatch' },
  )

  // Valid push with reindex: true stores and indexes custom definitions + comment mentions
  const pushRes = await api.dispatch(ws, 'adapter/facts', {
    adapter: { name: 'ruby-push', version: '0.2.0' },
    reindex: true,
    files: [
      {
        path: 'lib/math.rb',
        revision: mathDoc.info.revision,
        format: 'ruby',
        facts: {
          definitions: [{ start: defStart, end: defEnd, label: 'double_val', signature: 'n * 2' }],
        },
      },
      {
        path: 'lib/app.rb',
        revision: appDoc.info.revision,
        format: 'ruby',
        facts: {
          comments: [{ kind: 'normal', start: 0, end: Buffer.byteLength('# Uses `double_val`', 'utf8') }],
        },
      },
    ],
  })
  assert.equal(pushRes.stored, 2)
  assert.equal(pushRes.files[0].definitions, 1)

  const g = ws.load()
  assert(g.anchors.some((a) => a.path === 'lib/math.rb' && a.kind === 'definition' && a.label === 'double_val'))
  assert(g.links.some((l) => l.owner === 'mentions' && api.findAnchor(g, l.target).label === 'double_val'))

  // Modifying lib/math.rb invalidates the pushed facts revision cleanly (no stale spans applied)
  write('lib/math.rb', 'def triple_val(n)\n  n * 3\nend\n')
  const afterEdit = await api.indexWorkspace(ws)
  assert(!afterEdit.anchors.some((a) => a.path === 'lib/math.rb' && a.kind === 'definition' && a.label === 'double_val'))
})

test('LSP capture and SCIP capture work on unconfigured custom-language files with proper languageId resolution', async (t) => {
  // No kankei.config.json languages configured! Both .rb files start as unindexed 'asset' files.
  const { root, ws, index } = fixture(t, {
    'lib/tax.rb': 'def apply_tax(x)\n  x * 1.1\nend\n',
    'lib/order.rb': 'def checkout\n  apply_tax(10)\nend\n',
  })
  await index()
  // Confirm neither .rb file is in initial resources
  assert.equal(ws.load().resources.length, 0)

  // 1. Mock LSP server that records languageId from textDocument/didOpen and returns def/refs across .rb files
  const serverDir = fs.mkdtempSync(path.join(path.dirname(root), 'kankei-mock-lsp-'))
  t.after(() => fs.rmSync(serverDir, { recursive: true, force: true }))
  const langLog = path.join(serverDir, 'lang.txt')
  const mockLsp = path.join(serverDir, 'mock-lsp.cjs')
  fs.writeFileSync(
    mockLsp,
    `
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require(${JSON.stringify(require.resolve('vscode-jsonrpc/node'))})
const rpc = createMessageConnection(new StreamMessageReader(process.stdin), new StreamMessageWriter(process.stdout))
const root = process.cwd()
const taxUri = pathToFileURL(path.join(root, 'lib/tax.rb')).href
const orderUri = pathToFileURL(path.join(root, 'lib/order.rb')).href
rpc.onRequest('initialize', () => ({ capabilities: { positionEncoding: 'utf-16', definitionProvider: true, referencesProvider: true } }))
rpc.onNotification('textDocument/didOpen', (p) => {
  fs.writeFileSync(${JSON.stringify(langLog)}, p.textDocument.languageId, 'utf8')
})
rpc.onRequest('textDocument/definition', () => [{ uri: taxUri, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 13 } } }])
rpc.onRequest('textDocument/references', () => [{ uri: orderUri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 11 } } }])
rpc.onRequest('shutdown', () => null)
rpc.onNotification('exit', () => process.exit(0))
rpc.listen()
`,
  )

  const lspRes = spawnSync(
    process.execPath,
    [cli, 'capture', 'lib/order.rb', '2:3', '--json', '--root', root, '--', process.execPath, mockLsp],
    { encoding: 'utf8' },
  )
  assert.equal(lspRes.status, 0, lspRes.stderr)
  assert.equal(JSON.parse(lspRes.stdout).captured, 1)
  assert.equal(fs.readFileSync(langLog, 'utf8'), 'ruby')

  // Verify --language-id override works
  const lspOverride = spawnSync(
    process.execPath,
    [cli, 'capture', 'lib/order.rb', '2:3', '--language-id', 'ruby-custom', '--json', '--root', root, '--', process.execPath, mockLsp],
    { encoding: 'utf8' },
  )
  assert.equal(lspOverride.status, 0, lspOverride.stderr)
  assert.equal(fs.readFileSync(langLog, 'utf8'), 'ruby-custom')

  // 2. SCIP capture on unconfigured .rb files (fresh fixture)
  const f2 = fixture(t, {
    'lib/tax.rb': 'def apply_tax(x)\n  x * 1.1\nend\n',
    'lib/order.rb': 'def checkout\n  apply_tax(10)\nend\n',
  })
  await f2.index()
  const scipFile = path.join(f2.root, 'ruby.scip')
  const sym = 'scip-ruby gem demo 1.0 lib/`tax.rb`/apply_tax().'
  fs.writeFileSync(
    scipFile,
    encodeScipIndex([
      {
        relativePath: 'lib/tax.rb',
        language: 'ruby',
        positionEncoding: 1,
        occurrences: [{ range: [0, 4, 13], symbol: sym, symbolRoles: 1 }],
      },
      {
        relativePath: 'lib/order.rb',
        language: 'ruby',
        positionEncoding: 1,
        occurrences: [{ range: [1, 2, 11], symbol: sym, symbolRoles: 0 }],
      },
      {
        relativePath: 'lib/missing.rb',
        language: 'ruby',
        positionEncoding: 1,
        occurrences: [{ range: [0, 0, 3], symbol: sym, symbolRoles: 0 }],
      },
    ]),
  )
  const scipRes = await api.captureScip(f2.ws, scipFile)
  assert.equal(scipRes.captured, 1)
  assert.equal(scipRes.stats.skippedDocuments, 1)
  const g2 = f2.ws.load()
  assert.equal(api.findAnchor(g2, scipRes.links[0].source).binding.exact, 'apply_tax')
  assert.equal(api.findAnchor(g2, scipRes.links[0].target).path, 'lib/tax.rb')
})
