const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMessageConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-jsonrpc/node')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')
const path = require('node:path'),
  fs = require('node:fs')
const { fixture, api } = require('./helpers.cjs')
const cli = path.resolve('dist/cli.cjs')

test(
  'LSP reader round trip: UTF-16, bidirectional navigation, unsaved changes and shutdown',
  { timeout: 12000 },
  async (t) => {
    const txt = '😀 支払いは合計額です。'
    const { root, index, link, write } = fixture(t, { '名前.txt': txt, 'fee.py': 'def total(): return 1' })
    await index()
    await link('名前.txt::合計額', 'explains', 'fee.py::total')
    const child = spawn(process.execPath, [cli, 'lsp'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
    t.after(() => {
      if (child.exitCode === null) child.kill()
    })
    const rpc = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    )
    rpc.listen()
    const init = await rpc.sendRequest('initialize', { rootUri: pathToFileURL(root).href, capabilities: {} })
    assert.equal(init.capabilities.positionEncoding, 'utf-16')
    await rpc.sendNotification('initialized', {})
    const uri = pathToFileURL(path.join(root, '名前.txt')).href,
      codeUri = pathToFileURL(path.join(root, 'fee.py')).href
    const open = { uri, text: txt, languageId: 'plaintext', version: 1 }
    await rpc.sendNotification('textDocument/didOpen', { textDocument: open })
    const def = () =>
      rpc.sendRequest('textDocument/definition', {
        textDocument: { uri },
        position: { line: 0, character: txt.indexOf('合') },
      })
    const refs = () =>
      rpc.sendRequest('textDocument/references', {
        textDocument: { uri: codeUri },
        position: { line: 0, character: 5 },
        context: { includeDeclaration: false },
      })
    const defs = await def()
    assert.deepEqual(defs, [
      { uri: codeUri, range: { start: { line: 0, character: 4 }, end: { line: 0, character: 9 } } },
    ])
    assert.equal((await refs())[0].range.start.character, txt.indexOf('合'))
    await rpc.sendNotification('textDocument/didChange', {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: 'edited' }],
    })
    assert.deepEqual(await def(), [])
    assert.deepEqual(await refs(), [])
    await rpc.sendNotification('textDocument/didClose', { textDocument: { uri } })
    assert.equal((await refs()).length, 1)
    write('fee.py', 'def change():return 2')
    assert.deepEqual(await def(), [])
    await rpc.sendRequest('shutdown')
    const exit = once(child, 'exit')
    await rpc.sendNotification('exit')
    assert.equal((await exit)[0], 0)
    rpc.dispose()
  },
)
test(
  'capture imports a method reference from the real TypeScript language server',
  { timeout: 45000 },
  async (t) => {
    fs.mkdirSync('.vscode-test', { recursive: true })
    const root = fs.mkdtempSync(path.resolve('.vscode-test/ts-lsp-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const filename = path.join(root, 'cart.ts')
    fs.writeFileSync(
      filename,
      'class Cart { total() { return 42 } }\nconst cart = new Cart();\ncart.total();\n',
    )
    fs.writeFileSync(
      path.join(root, 'tsconfig.json'),
      '{"compilerOptions":{"target":"es2022"},"files":["cart.ts"]}',
    )
    const ws = new api.Workspace(root)
    assert.equal((await api.indexWorkspace(ws)).links.length, 0)
    const server = path.resolve('node_modules/typescript-language-server/lib/cli.mjs')
    const r = spawnSync(
      process.execPath,
      [cli, 'capture', 'cart.ts', '3:7', '--json', '--', process.execPath, server, '--stdio'],
      { cwd: root, encoding: 'utf8', timeout: 38000 },
    )
    if (r.error) throw r.error
    assert.equal(r.status, 0, r.stderr)
    assert.equal(JSON.parse(r.stdout).captured, 1)
    const g = ws.load(),
      l = g.links[0]
    assert.equal(l.owner, 'capture')
    assert.equal(l.evidence, 'lsp')
    assert.equal(api.findAnchor(g, l.source).binding.exact, 'total')
    assert.equal(api.findAnchor(g, l.target).binding.start, 13)
    fs.appendFileSync(filename, '// saved edit\n')
    assert.equal(api.findLink(await api.indexWorkspace(ws), l.id).status, 'review')
  },
)
