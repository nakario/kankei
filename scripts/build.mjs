import fs from 'node:fs'
import { build } from 'esbuild'
import Ajv from 'ajv'
import standalone from 'ajv/dist/standalone/index.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const schema = JSON.parse(fs.readFileSync('schema/kankei.schema.json'))
const ajv = new Ajv({ code: { source: true } })
const validation = standalone(ajv, ajv.compile(schema))
const grammars = ['python', 'typescript', 'tsx', 'javascript', 'rust', 'go', 'java']
const bundle = async (entry, out, cli = false) => {
  const dir = path.dirname(out)
  fs.mkdirSync(dir + '/wasm', { recursive: true })
  for (const file of [
    'tree-sitter.js',
    'tree-sitter.wasm',
    ...grammars.map((g) => 'tree-sitter-' + g + '.wasm'),
  ])
    fs.copyFileSync('node_modules/@vscode/tree-sitter-wasm/wasm/' + file, dir + '/wasm/' + file)
  const opts = {
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    logLevel: 'warning',
    legalComments: 'inline',
  }
  await build({
    ...opts,
    stdin: { contents: validation, resolveDir: process.cwd() },
    outfile: dir + '/validate.cjs',
  })
  await build({
    ...opts,
    external: ['vscode', './wasm/tree-sitter.js', './validate.cjs'],
    entryPoints: [entry],
    outfile: out,
    ...(cli ? { banner: { js: '#!/usr/bin/env node' } } : {}),
  })
  if (cli) fs.chmodSync(out, 0o755)
}
await bundle('src/cli.ts', 'dist/cli.cjs', true)
await bundle('src/index.ts', 'dist/core.cjs')
if (fs.existsSync('extension/main.ts')) await bundle('extension/main.ts', 'extension/dist/main.cjs')

await bundle('extension/worker.ts', 'extension/dist/worker.cjs')
fs.rmSync('extension/shop', { recursive: true, force: true })
fs.mkdirSync('extension/shop', { recursive: true })
for (const name of fs.readdirSync('examples/shop'))
  if (!name.startsWith('.') && fs.statSync('examples/shop/' + name).isFile())
    fs.copyFileSync('examples/shop/' + name, 'extension/shop/' + name)
import './notices.mjs'
