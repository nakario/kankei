import { runTests } from '@vscode/test-electron'
import path from 'node:path'
import fs from 'node:fs'

fs.mkdirSync('.vscode-test', { recursive: true })
const dir = fs.mkdtempSync(path.resolve('.vscode-test/run-'))
const sample = path.join(dir, 'shop')
fs.cpSync('examples/shop', sample, { recursive: true, filter: (f) => path.basename(f) !== '.kankei' })
const extensionDevelopmentPath = path.resolve(process.env.KANKEI_EXTENSION ?? 'extension')
await runTests({
  version: '1.151.1',
  vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH,
  extensionDevelopmentPath,
  extensionTestsPath: path.resolve('test/vscode.cjs'),
  launchArgs: [
    sample,
    '--user-data-dir=' + path.join(dir, 'profile'),
    '--extensions-dir=' + path.join(dir, 'extensions'),
    '--disable-telemetry',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-dev-shm-usage',
    '--disable-crash-reporter',
    '--locale=ja',
  ],
})
