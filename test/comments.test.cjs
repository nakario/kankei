const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-jsonrpc/node')
const { fixture, api } = require('./helpers.cjs')
const cli = path.resolve('dist/cli.cjs')

const mentionLinks = (g) =>
  g.links
    .filter((l) => l.owner === 'mentions')
    .map((l) => {
      const s = api.findAnchor(g, l.source)
      const t = api.findAnchor(g, l.target)
      return {
        fromPath: s.path,
        fromText: s.binding.kind === 'text' ? s.binding.exact : s.label,
        toPath: t.path,
        toLabel: t.label,
        evidence: l.evidence,
      }
    })

test('commentMentions links Python docstrings, Sphinx roles, qualified methods, and file refs while filtering local/generic noise', async (t) => {
  const { index, ws, write } = fixture(t, {
    'pricing.py': [
      'class TaxEngine:',
      '    def apply_vat(self, amount):',
      '        return amount * 1.1',
      '',
      'def calculate_shipping(weight):',
      '    return weight * 2',
      '',
      'def duplicate_helper():',
      '    return 1',
    ].join('\n'),
    'other.py': [
      'def duplicate_helper():',
      '    return 2',
    ].join('\n'),
    'docs/rules.md': '# Rules\n\nRounding rules.\n',
    'checkout.py': [
      'def compute_order(subtotal, config):',
      '    """Compute order total for `compute_order`.',
      '',
      '    Uses :func:`pricing.calculate_shipping`, `TaxEngine.apply_vat`, and `docs/rules.md`.',
      '    Parameters `subtotal` and `config` and generic `result` must not link.',
      '    Ambiguous `duplicate_helper` must not emit diagnostics.',
      '',
      '    ```python',
      '    calculate_shipping(10)',
      '    ```',
      '    """',
      '    local_fee = 0',
      '    # 😀 Note: `local_fee` is local, `calculate_shipping()` is cross-file.',
      '    return subtotal + local_fee',
    ].join('\n'),
  })

  // Disabled by default (opt-in)
  const gOff = await index()
  assert.equal(mentionLinks(gOff).length, 0)

  // Enable commentMentions
  write('kankei.config.json', JSON.stringify({ commentMentions: true }))
  const g = await index()
  assert(api.validateWorkspace(ws, g))
  assert.deepEqual(g.diagnostics, [])

  const links = mentionLinks(g)
  assert.equal(links.length, 4)
  assert.deepEqual(
    links.map((x) => [x.fromText, x.toPath, x.toLabel, x.evidence]).sort(),
    [
      ['TaxEngine.apply_vat', 'pricing.py', 'apply_vat', 'comment qualified symbol'],
      ['calculate_shipping', 'pricing.py', 'calculate_shipping', 'comment backtick symbol'],
      ['docs/rules.md', 'docs/rules.md', 'docs/rules.md', 'comment file reference'],
      ['pricing.calculate_shipping', 'pricing.py', 'calculate_shipping', 'comment sphinx role'],
    ].sort(),
  )

  // Re-indexing uses parse cache cleanly and preserves comment mentions
  const gCached = await index()
  assert.equal(mentionLinks(gCached).length, 4)

  // Toggling commentMentions off cleanly invalidates cached mentions
  write('kankei.config.json', JSON.stringify({ commentMentions: false }))
  const gDisabled = await index()
  assert.equal(mentionLinks(gDisabled).length, 0)
})

test('commentMentions defers Tier 1 LSP doc comments (Rust/Go/Java) while linking normal comments and TS unimported/backtick refs', async (t) => {
  const { index, ws } = fixture(t, {
    'kankei.config.json': JSON.stringify({ commentMentions: true }),
    // Rust: /// doc comment deferred to rust-analyzer; // normal comment linked
    'lib.rs': [
      'pub fn compute_discount() -> i32 { 5 }',
      '/// Rustdoc comment referencing [`compute_discount`] and `compute_discount`.',
      'pub fn apply_rust() -> i32 {',
      '    // Normal comment referencing `compute_discount` in Rust.',
      '    0',
      '}',
    ].join('\n'),
    // Go: leading doc comment deferred to gopls; in-function normal comment linked
    'billing.go': [
      'package billing',
      'func ComputeGoFee() int { return 3 }',
      '// ApplyGoFee doc comment mentions `ComputeGoFee` and [ComputeGoFee].',
      'func ApplyGoFee() int {',
      '    // Normal comment inside function mentions `ComputeGoFee`.',
      '    return 0',
      '}',
    ].join('\n'),
    // Java: /** Javadoc */ deferred to jdtls; // normal comment linked
    'Billing.java': [
      'class Billing {',
      '    static int computeJavaFee() { return 4; }',
      '    /** Javadoc mentions {@link computeJavaFee} and `computeJavaFee`. */',
      '    int applyJavaFee() {',
      '        // Normal comment mentions `computeJavaFee`.',
      '        return 0;',
      '    }',
      '}',
    ].join('\n'),
    // TypeScript: imported {@link} skipped (TS LSP handles it), unimported {@link} & backticks linked
    'shared.ts': 'export function importedHelper() { return 1 }\n',
    'remote.ts': 'export function remoteValidator() { return true }\n',
    'app.ts': [
      'import { importedHelper } from "./shared"',
      'function localHelper() { return 2 }',
      '/**',
      ' * Uses {@link importedHelper}, {@link localHelper}, {@link remoteValidator}, and `remoteValidator`.',
      ' */',
      'export function runApp() {',
      '  // Must stay compatible with `remoteValidator`',
      '  return importedHelper() + localHelper()',
      '}',
    ].join('\n'),
  })

  const g = await index()
  assert(api.validateWorkspace(ws, g))
  const links = mentionLinks(g)

  // Rust: only normal comment links (not /// doc comment)
  const rustLinks = links.filter((l) => l.fromPath === 'lib.rs')
  assert.equal(rustLinks.length, 1)
  assert.equal(rustLinks[0].toLabel, 'compute_discount')

  // Go: only normal in-function comment links (not leading doc comment)
  const goLinks = links.filter((l) => l.fromPath === 'billing.go')
  assert.equal(goLinks.length, 1)
  assert.equal(goLinks[0].toLabel, 'ComputeGoFee')

  // Java: only normal comment links (not /** Javadoc */)
  const javaLinks = links.filter((l) => l.fromPath === 'Billing.java')
  assert.equal(javaLinks.length, 1)
  assert.equal(javaLinks[0].toLabel, 'computeJavaFee')

  // TypeScript: unimported {@link remoteValidator} + JSDoc `remoteValidator` + normal `remoteValidator`
  // (importedHelper and localHelper {@link} are skipped because TS LSP handles them)
  const tsLinks = links.filter((l) => l.fromPath === 'app.ts')
  assert.equal(tsLinks.length, 3)
  assert(tsLinks.every((l) => l.toPath === 'remote.ts' && l.toLabel === 'remoteValidator'))
  assert(tsLinks.some((l) => l.evidence === 'comment unimported jsdoc link'))
  assert.equal(
    tsLinks.filter((l) => l.evidence === 'comment backtick symbol').length,
    2,
  )
})

test(
  'kankei lsp navigates Go to Definition and Find References for commentMentions',
  { timeout: 12000 },
  async (t) => {
    const callerSrc = [
      'def run_job():',
      '    # See `calculate_shipping` for rounding rules.',
      '    return 1',
    ].join('\n')
    const targetSrc = 'def calculate_shipping():\n    return 42\n'
    const { root, index } = fixture(t, {
      'kankei.config.json': JSON.stringify({ commentMentions: true }),
      'caller.py': callerSrc,
      'pricing.py': targetSrc,
    })
    await index()

    const child = spawn(process.execPath, [cli, 'lsp'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
    t.after(() => {
      if (child.exitCode === null) child.kill()
    })
    const rpc = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    )
    rpc.listen()
    await rpc.sendRequest('initialize', { rootUri: pathToFileURL(root).href, capabilities: {} })
    await rpc.sendNotification('initialized', {})

    const callerUri = pathToFileURL(path.join(root, 'caller.py')).href
    const targetUri = pathToFileURL(path.join(root, 'pricing.py')).href
    const line1 = callerSrc.split('\n')[1]
    const col = line1.indexOf('calculate_shipping') + 3

    const defs = await rpc.sendRequest('textDocument/definition', {
      textDocument: { uri: callerUri },
      position: { line: 1, character: col },
    })
    assert.deepEqual(defs, [
      { uri: targetUri, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 22 } } },
    ])

    const refs = await rpc.sendRequest('textDocument/references', {
      textDocument: { uri: targetUri },
      position: { line: 0, character: 6 },
      context: { includeDeclaration: false },
    })
    assert.equal(refs.length, 1)
    assert.equal(refs[0].uri, callerUri)
    assert.equal(refs[0].range.start.line, 1)
    assert.equal(refs[0].range.start.character, line1.indexOf('calculate_shipping'))

    await rpc.sendRequest('shutdown')
    const exit = once(child, 'exit')
    await rpc.sendNotification('exit')
    assert.equal((await exit)[0], 0)
    rpc.dispose()
  },
)

test('discover surfaces cross-file contract commentReferences, Tier 1 strong-invariant docs, and ambiguous targets for AI review', async (t) => {
  const { ws, index } = fixture(t, {
    'docs/guide.md': '# Guide\n\nOverview.\n',
    'src/sku.py': 'def normalize_sku(raw):\n    return raw.strip().upper()\ndef sample_helper():\n    return 0\n',
    'src/checkout.py': [
      'def build_cart(item_code):',
      '    # Plain natural language comment explaining nearby line.',
      '    # Assumes `normalize_sku` already uppercased `item_code` before hashing.',
      '    return item_code',
      '',
      'def format_note():',
      '    # For example, e.g. `sample_helper` style formatting.',
      '    return ""',
    ].join('\n'),
    'src/a.ts': 'export function formatPayload(x: string) { return x }\n',
    'src/b.ts': 'export function formatPayload(x: string) { return x.trim() }\n',
    'src/consumer.ts': [
      'export function sendEnvelope(body: string) {',
      '  // Must match `formatPayload` wire format exactly.',
      '  return body',
      '}',
    ].join('\n'),
    'src/engine.rs': 'pub fn rust_core_invariant() -> i32 { 7 }\n',
    'src/worker.rs': [
      '/// Routine doc comment mentioning `rust_core_invariant`.',
      'pub fn routine_worker() -> i32 { 1 }',
      '',
      '/// Must stay in sync with `rust_core_invariant` serialization layout.',
      'pub fn contract_worker() -> i32 { 2 }',
    ].join('\n'),
  })
  await index()

  const report = await api.discoverLinkCandidates(ws, { useGit: false })
  const refs = report.commentReferences

  // 1. Python cross-file contract comment -> src/sku.py::normalize_sku (and `item_code` param & e.g. comment excluded)
  const pyRef = refs.find((r) => r.sourcePath === 'src/checkout.py' && r.refText === 'normalize_sku')
  assert(pyRef, 'Expected Python contract comment reference')
  assert.equal(pyRef.to, 'src/sku.py::normalize_sku')
  assert.equal(pyRef.hasContractCue, true)
  assert.equal(pyRef.confidence, 'high')
  assert.equal(pyRef.lspDocSupport, 'none')
  assert(!refs.some((r) => r.refText === 'item_code'), 'Local parameter should never be surfaced')
  assert(!refs.some((r) => r.refText === 'sample_helper'), 'Illustrative e.g. comment should not be surfaced')

  // 2. Ambiguous contract comment -> candidateTargets for AI disambiguation
  const ambigRef = refs.find((r) => r.sourcePath === 'src/consumer.ts' && r.refText === 'formatPayload')
  assert(ambigRef, 'Expected ambiguous contract comment reference for AI disambiguation')
  assert.equal(ambigRef.to, undefined)
  assert.deepEqual(ambigRef.candidateTargets.sort(), ['src/a.ts::formatPayload', 'src/b.ts::formatPayload'])
  assert.equal(ambigRef.hasContractCue, true)

  // 3. Rust Tier 1: routine doc comment skipped, strong-contract doc comment surfaced for semantic drift
  const rustRefs = refs.filter((r) => r.sourcePath === 'src/worker.rs')
  assert.equal(rustRefs.length, 1)
  assert.equal(rustRefs[0].line, 4)
  assert.equal(rustRefs[0].to, 'src/engine.rs::rust_core_invariant')
  assert.equal(rustRefs[0].hasContractCue, true)

  // 4. Formatted report mentions code comment references cleanly
  const text = api.formatDiscoverReport(report)
  assert.match(text, /Code comment references detected/)
  assert.match(text, /normalize_sku/)
  assert.match(text, /commentMentions/)
})

test('kankei.config.json validates commentMentions as boolean', async (t) => {
  const { index } = fixture(t, {
    'kankei.config.json': '{"commentMentions":"yes"}',
    'a.py': 'def f(): pass\n',
  })
  await assert.rejects(() => index(), /Invalid kankei\.config\.json/)
})
