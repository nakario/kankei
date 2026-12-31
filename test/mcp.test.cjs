const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')
const { pathToFileURL } = require('node:url')
const { fixture, api } = require('./helpers.cjs')

const CLI = path.resolve(__dirname, '../dist/cli.cjs')

function runCli(cwd, args, input) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    input,
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return result
}

function rpcMsg(id, method, params) {
  return JSON.stringify(params !== undefined ? { jsonrpc: '2.0', id, method, params } : { jsonrpc: '2.0', id, method })
}

function callTool(id, name, args = {}) {
  return rpcMsg(id, 'tools/call', { name, arguments: args })
}

function createMcpClient(cwd, extraArgs = []) {
  const child = spawn(process.execPath, [CLI, 'mcp', ...extraArgs], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8')
  })

  const queue = []
  const waiters = []
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    const msg = JSON.parse(line)
    if (waiters.length > 0) {
      waiters.shift()(msg)
    } else {
      queue.push(msg)
    }
  })

  const nextMessage = (timeoutMs = 5000) => {
    if (queue.length > 0) return Promise.resolve(queue.shift())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onMsg)
        if (idx >= 0) waiters.splice(idx, 1)
        reject(new Error(`Timed out waiting for MCP message. stderr:\n${stderr}`))
      }, timeoutMs)
      const onMsg = (msg) => {
        clearTimeout(timer)
        resolve(msg)
      }
      waiters.push(onMsg)
    })
  }

  const send = (obj) => {
    child.stdin.write(JSON.stringify(obj) + '\n')
  }

  const close = async () => {
    child.stdin.end()
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    rl.close()
    return { code, stderr }
  }

  return { child, send, nextMessage, close }
}

function initRepoWithLink(t, label) {
  const f = fixture(t, {
    'pricing.py': `def ${label}(x):\n    return x + 1\n`,
    'guide.md': `# Guide ${label}\n\nRule for ${label}.\n`,
  })
  fs.mkdirSync(path.join(f.root, '.git'), { recursive: true })
  assert.equal(runCli(f.root, ['init']).status, 0)
  const linkRes = runCli(f.root, [
    'link',
    `guide.md::Rule for ${label}.`,
    'explains',
    `pricing.py::${label}`,
    '--note',
    `note-${label}`,
  ])
  assert.equal(linkRes.status, 0, linkRes.stderr)
  return f
}

test('kankei mcp started in a subdirectory (e.g. .agents/plugins/kankei) resolves repo root .kankei/links.json', (t) => {
  const f = initRepoWithLink(t, 'alpha')
  const pluginDir = path.join(f.root, '.agents', 'plugins', 'kankei')
  fs.mkdirSync(pluginDir, { recursive: true })

  const input =
    [
      rpcMsg(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      callTool(2, 'list_links'),
      callTool(3, 'check_drift'),
    ].join('\n') + '\n'

  const res = runCli(pluginDir, ['mcp'], input)
  assert.equal(res.status, 0, res.stderr)
  const msgs = res.stdout
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(msgs.length, 3)

  const links = JSON.parse(msgs[1].result.content[0].text)
  assert.equal(links.length, 1)
  assert.equal(links[0].link.note, 'note-alpha')

  const drift = JSON.parse(msgs[2].result.content[0].text)
  assert.equal(drift.drifted, false)
  assert.equal(drift.summary.links, 1)
})

test('resolveWorkspaceRoot respects .git boundary and falls back to .git root then cwd', (t) => {
  const outer = initRepoWithLink(t, 'outer')
  // Nested uninitialized git repo inside outer should NOT escape past its own .git boundary.
  const innerRepo = path.join(outer.root, 'nested-repo')
  const innerSub = path.join(innerRepo, 'packages', 'app')
  fs.mkdirSync(path.join(innerRepo, '.git'), { recursive: true })
  fs.mkdirSync(innerSub, { recursive: true })

  assert.equal(api.findKankeiRoot(innerSub), undefined)
  assert.equal(api.resolveWorkspaceRoot(innerSub), fs.realpathSync(innerRepo))

  // Standalone directory with neither .kankei nor .git falls back to cwd itself.
  const standalone = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-nogit-')))
  t.after(() => fs.rmSync(standalone, { recursive: true, force: true }))
  const sub = path.join(standalone, 'sub')
  fs.mkdirSync(sub, { recursive: true })
  assert.equal(api.resolveWorkspaceRoot(sub), fs.realpathSync(sub))
})

test('kankei mcp resolves and switches workspaces via roots/list and notifications/roots/list_changed', async (t) => {
  const repoA = initRepoWithLink(t, 'alpha')
  const repoB = initRepoWithLink(t, 'beta')
  const emptyRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-empty-')))
  const startDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-global-cwd-')))
  t.after(() => {
    fs.rmSync(emptyRoot, { recursive: true, force: true })
    fs.rmSync(startDir, { recursive: true, force: true })
  })

  const client = createMcpClient(startDir)

  // 1. Initialize advertising roots capability.
  client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: { roots: { listChanged: true } },
      clientInfo: { name: 'test-client', version: '1.0' },
    },
  })
  const initResp = await client.nextMessage()
  assert.equal(initResp.id, 1)
  assert.equal(initResp.result.serverInfo.name, 'kankei')

  // 2. Send notifications/initialized -> server should request roots/list.
  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const rootsReq1 = await client.nextMessage()
  assert.equal(rootsReq1.method, 'roots/list')
  assert.notEqual(rootsReq1.id, undefined)

  // Provide multiple roots: first has no .kankei/, second (repoA) has .kankei/ -> repoA must win.
  client.send({
    jsonrpc: '2.0',
    id: rootsReq1.id,
    result: {
      roots: [
        { uri: pathToFileURL(emptyRoot).href, name: 'empty' },
        { uri: pathToFileURL(repoA.root).href, name: 'alpha' },
      ],
    },
  })

  // 3. Call list_links -> should read from repoA.
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_links', arguments: {} } })
  const linksResp1 = await client.nextMessage()
  assert.equal(linksResp1.id, 2)
  const links1 = JSON.parse(linksResp1.result.content[0].text)
  assert.equal(links1.length, 1)
  assert.equal(links1[0].link.note, 'note-alpha')

  // 4. Send notifications/roots/list_changed -> server should re-query roots/list.
  client.send({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' })
  const rootsReq2 = await client.nextMessage()
  assert.equal(rootsReq2.method, 'roots/list')
  assert.notEqual(rootsReq2.id, undefined)
  assert.notEqual(rootsReq2.id, rootsReq1.id)

  // Switch workspace to repoB.
  client.send({
    jsonrpc: '2.0',
    id: rootsReq2.id,
    result: {
      roots: [{ uri: pathToFileURL(repoB.root).href, name: 'beta' }],
    },
  })

  // 5. Call list_links -> should now read from repoB.
  client.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_links', arguments: {} } })
  const linksResp2 = await client.nextMessage()
  assert.equal(linksResp2.id, 3)
  const links2 = JSON.parse(linksResp2.result.content[0].text)
  assert.equal(links2.length, 1)
  assert.equal(links2[0].link.note, 'note-beta')

  const { code, stderr } = await client.close()
  assert.equal(code, 0, stderr)
})

test('kankei mcp queries roots/list before first tools/call if notifications/initialized was skipped', async (t) => {
  const repoA = initRepoWithLink(t, 'alpha')
  const startDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-skip-init-notif-')))
  t.after(() => fs.rmSync(startDir, { recursive: true, force: true }))

  const client = createMcpClient(startDir)
  client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: { roots: {} }, clientInfo: { name: 'test', version: '1' } },
  })
  const initResp = await client.nextMessage()
  assert.equal(initResp.id, 1)

  // Immediately invoke tools/call without sending notifications/initialized.
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_links', arguments: {} } })
  const rootsReq = await client.nextMessage()
  assert.equal(rootsReq.method, 'roots/list')

  client.send({
    jsonrpc: '2.0',
    id: rootsReq.id,
    result: { roots: [{ uri: pathToFileURL(repoA.root).href }] },
  })

  const linksResp = await client.nextMessage()
  assert.equal(linksResp.id, 2)
  const links = JSON.parse(linksResp.result.content[0].text)
  assert.equal(links.length, 1)
  assert.equal(links[0].link.note, 'note-alpha')

  const { code, stderr } = await client.close()
  assert.equal(code, 0, stderr)
})

test('kankei mcp supports initialize rootUri, rootPath, and workspaceFolders fallbacks', (t) => {
  const repoA = initRepoWithLink(t, 'alpha')
  const emptyRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-empty-init-')))
  const startDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kankei-init-cwd-')))
  t.after(() => {
    fs.rmSync(emptyRoot, { recursive: true, force: true })
    fs.rmSync(startDir, { recursive: true, force: true })
  })

  const cases = [
    { label: 'rootUri', extra: { rootUri: pathToFileURL(repoA.root).href } },
    { label: 'rootPath', extra: { rootPath: repoA.root } },
    {
      label: 'workspaceFolders',
      extra: {
        workspaceFolders: [
          { uri: pathToFileURL(emptyRoot).href, name: 'empty' },
          { uri: pathToFileURL(repoA.root).href, name: 'alpha' },
        ],
      },
    },
  ]

  for (const tc of cases) {
    const input =
      [
        rpcMsg(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, ...tc.extra }),
        callTool(2, 'list_links'),
      ].join('\n') + '\n'
    const res = runCli(startDir, ['mcp'], input)
    assert.equal(res.status, 0, `${tc.label}: ${res.stderr}`)
    const msgs = res.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    const links = JSON.parse(msgs[1].result.content[0].text)
    assert.equal(links.length, 1, tc.label)
    assert.equal(links[0].link.note, 'note-alpha', tc.label)
  }
})

test('explicit --root takes precedence over roots/list and initialize root hints', async (t) => {
  const repoA = initRepoWithLink(t, 'alpha')
  const repoB = initRepoWithLink(t, 'beta')

  // Start in repoB's directory, advertise roots pointing to repoB, but pass --root repoA.
  const client = createMcpClient(repoB.root, ['--root', repoA.root])

  client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: { roots: { listChanged: true } },
      rootUri: pathToFileURL(repoB.root).href,
      rootPath: repoB.root,
      workspaceFolders: [{ uri: pathToFileURL(repoB.root).href }],
    },
  })
  const initResp = await client.nextMessage()
  assert.equal(initResp.id, 1)

  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  client.send({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' })

  // Next response must be our tools/call response directly (no roots/list server request emitted).
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_links', arguments: {} } })
  const linksResp = await client.nextMessage()
  assert.equal(linksResp.id, 2)
  const links = JSON.parse(linksResp.result.content[0].text)
  assert.equal(links.length, 1)
  assert.equal(links[0].link.note, 'note-alpha')

  const { code, stderr } = await client.close()
  assert.equal(code, 0, stderr)
})
