import fs from 'node:fs'
import path from 'node:path'

const notices = ['Third-party notices for Stayline 0.3.0 (IFLP 0.3)\n']
const packages = [
  '@vscode/tree-sitter-wasm',
  'vscode-jsonrpc',
  'ignore',
  'ajv',
  'markdown-it',
  'entities',
  'linkify-it',
  'mdurl',
  'punycode.js',
  'uc.micro',
]
for (const pkg of packages) {
  const dir = path.join('node_modules', pkg)
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')))
  const name = fs.readdirSync(dir).find((x) => x.toLowerCase().startsWith('licen'))
  notices.push(pkg + ' ' + version + '\n\n' + fs.readFileSync(path.join(dir, name), 'utf8').trim())
}
for (const file of fs.readdirSync('licenses').sort()) {
  notices.push('Tree-sitter notices · ' + file + '\n\n' + fs.readFileSync('licenses/' + file, 'utf8').trim())
}
fs.writeFileSync(
  'THIRD-PARTY-NOTICES.txt',
  notices.join('\n\n--------------------------------------\n\n') + '\n',
)
for (const name of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt']) fs.copyFileSync(name, 'extension/' + name)
