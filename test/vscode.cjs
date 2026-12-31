const fs = require('node:fs')
const assert = require('node:assert/strict')
const v = require('vscode')
const cmd = (name, ...args) => v.commands.executeCommand(name, ...args)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

exports.run = async () => {
  const folder = v.workspace.workspaceFolders[0].uri
  const uri = (p) => v.Uri.joinPath(folder, p)
  assert(fs.existsSync(extPath('shop/client.ts')))
  function extPath(p) {
    return require('node:path').join(v.extensions.getExtension('kankei-lab.kankei').extensionPath, p)
  }
  const graph = () => JSON.parse(fs.readFileSync(uri('.kankei/cache/index.json').fsPath, 'utf8'))
  async function select(file, quote) {
    const text = await v.workspace.openTextDocument(uri(file))
    const e = await v.window.showTextDocument(text, { preview: false })
    const start = text.getText().indexOf(quote)
    assert(start >= 0)
    e.selection = new v.Selection(text.positionAt(start), text.positionAt(start + quote.length))
    return e
  }
  const ext = v.extensions.getExtension('kankei-lab.kankei')
  assert(ext)
  await ext.activate()
  console.log('Kankei activated', v.version)
  const result = await cmd('kankei.index')
  assert.equal(result?.links, 5, 'index worker')
  const source = await select('guide.md', 'The total includes shipping.')
  const from = await cmd('kankei.source')
  assert.equal(from.path, 'guide.md')
  const target = await select('pricing.py', 'amount')
  const link = await cmd('kankei.target', 'explains')
  assert.equal(link.rel, 'explains')
  assert.equal(graph().links.length, 6)
  const defs = await cmd('vscode.executeDefinitionProvider', source.document.uri, source.selection.start)
  assert(
    defs.some((l) => (l.uri ?? l.targetUri).fsPath === target.document.uri.fsPath),
    'definition from prose',
  )
  const refs = await cmd('vscode.executeReferenceProvider', target.document.uri, target.selection.start)
  assert(
    refs.some((l) => l.uri.fsPath === source.document.uri.fsPath),
    'reference to prose',
  )
  const lenses = await cmd('vscode.executeCodeLensProvider', source.document.uri)
  assert(
    lenses.some((l) => l.command?.command === 'kankei.open' || l.command?.command === 'kankei.linksAtAnchor'),
    'codeLens on linked prose',
  )
  const ts = await select('client.ts', 'fetch("/total")')
  const http = await cmd('vscode.executeDefinitionProvider', ts.document.uri, ts.selection.start)
  assert(
    http.some((l) => (l.uri ?? l.targetUri).fsPath === uri('server.py').fsPath),
    'cross-language HTTP route',
  )
  await cmd('kankei.open', link.source)
  assert.equal(
    v.window.activeTextEditor.document.getText(v.window.activeTextEditor.selection),
    'The total includes shipping.',
  )
  const provider = v.languages.registerDefinitionProvider(
    { scheme: 'file', language: 'plaintext' },
    {
      provideDefinition: () => new v.Location(target.document.uri, target.selection),
    },
  )
  const plain = await select('checklist.txt', 'Verify the order total')
  assert.equal(await cmd('kankei.capture'), 1)
  provider.dispose()
  assert(graph().links.some((l) => l.owner === 'capture'))
  const usages = v.languages.registerReferenceProvider(
    { scheme: 'file', language: 'python' },
    {
      provideReferences: () => [new v.Location(plain.document.uri, plain.selection)],
    },
  )
  await select('pricing.py', 'amount')
  assert.equal(await cmd('kankei.usages'), 1)
  usages.dispose()
  const edited = await select('guide.md', 'The total includes shipping.')
  await edited.edit((b) => b.replace(edited.selection, 'Shipping is billed separately.'))
  await edited.document.save()
  for (let i = 0; i < 60; i++) {
    if (graph().links.find((l) => l.id === link.id)?.status === 'review') break
    await wait(250)
  }
  assert.equal(graph().links.find((l) => l.id === link.id).status, 'review', 'auto index on save')
  console.log(
    'KANKEI PASS · index · create · definitions · references · HTTP · open · provider capture · auto review',
  )
}
