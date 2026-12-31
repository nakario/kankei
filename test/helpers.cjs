const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const api = require('../dist/core.cjs')
function fixture(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-test-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (p, contents) => {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true })
    fs.writeFileSync(path.join(root, p), contents)
  }
  if (typeof files === 'string')
    fs.cpSync(path.resolve(__dirname, '../examples', files), root, {
      recursive: true,
      filter: (p) => path.basename(p) !== '.kankei',
    })
  else for (const [p, s] of Object.entries(files)) write(p, s)
  const ws = new api.Workspace(root)
  return {
    ws,
    root,
    write,
    read: (p) => fs.readFileSync(path.join(root, p), 'utf8'),
    index: () => api.indexWorkspace(ws),
    link: (from, rel, to) =>
      ws.update((g) => api.createLink(ws, g, api.locate(ws, g, from), api.locate(ws, g, to), rel)),
    importShop: () => ws.update((g) => api.merge(ws, g, api.readGraph(path.join(root, 'shop.kankei')))),
  }
}
module.exports = { fixture, api }
