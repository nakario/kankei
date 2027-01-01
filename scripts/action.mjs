import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const MARKER = '<!-- kankei-drift-report -->'
const actionRoot = fileURLToPath(new URL('..', import.meta.url))
const bundledCli = path.join(actionRoot, 'dist', 'cli.cjs')

function githubHeaders(token, accept = 'application/vnd.github+json') {
  const headers = {
    Accept: accept,
    'User-Agent': 'kankei-action',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (token) headers.Authorization = 'Bearer ' + token
  return headers
}

export async function downloadReleaseCli({
  apiBase,
  repo,
  tag,
  token,
  cacheDir,
  fetchImpl = fetch,
  extractTar = (tgzPath, destDir) => execFileSync('tar', ['-xzf', tgzPath, '-C', destDir]),
}) {
  const targetDir = path.join(cacheDir, 'kankei-' + tag.replace(/[^a-zA-Z0-9._-]/g, '_'))
  const cliPath = path.join(targetDir, 'package', 'dist', 'cli.cjs')
  if (fs.existsSync(cliPath)) return cliPath

  const relRes = await fetchImpl(`${apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, {
    headers: githubHeaders(token),
  })
  if (!relRes.ok) {
    throw new Error(`Release ${repo}@${tag} not found (${relRes.status})`)
  }
  const release = await relRes.json()
  const asset = (release.assets ?? []).find((a) => /^kankei-cli-.*\.tgz$/.test(a.name ?? ''))
  if (!asset) throw new Error(`No kankei-cli-*.tgz asset attached to ${repo}@${tag}`)

  const assetRes = await fetchImpl(asset.url, {
    headers: githubHeaders(token, 'application/octet-stream'),
  })
  if (!assetRes.ok) {
    throw new Error(`Failed to download ${asset.name} (${assetRes.status})`)
  }
  fs.mkdirSync(targetDir, { recursive: true })
  const tgzPath = path.join(targetDir, asset.name)
  fs.writeFileSync(tgzPath, Buffer.from(await assetRes.arrayBuffer()))
  extractTar(tgzPath, targetDir)
  if (!fs.existsSync(cliPath)) throw new Error('Extracted tarball did not contain package/dist/cli.cjs')
  return cliPath
}

export async function resolveCliInvocation({
  cliPath = bundledCli,
  repoRoot = actionRoot,
  apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
  actionRepo = process.env.GITHUB_ACTION_REPOSITORY || '',
  actionRef = process.env.INPUT_VERSION || process.env.GITHUB_ACTION_REF || '',
  token = process.env.GITHUB_TOKEN || '',
  cacheDir = process.env.RUNNER_TEMP || os.tmpdir(),
  fetchImpl = fetch,
} = {}) {
  // 1. Pre-built CLI inside the action directory (e.g. local repo checkout after npm run build).
  if (fs.existsSync(cliPath)) {
    return { cmd: process.execPath, prefixArgs: [cliPath] }
  }

  // 2. Tagged GitHub Action release -> fetch verified kankei-cli-*.tgz from GitHub Releases.
  if (actionRepo && /^v\d+\.\d+\.\d+/.test(actionRef)) {
    try {
      const downloaded = await downloadReleaseCli({
        apiBase,
        repo: actionRepo,
        tag: actionRef,
        token,
        cacheDir,
        fetchImpl,
      })
      return { cmd: process.execPath, prefixArgs: [downloaded] }
    } catch (err) {
      console.error(`Note: could not fetch release CLI (${err.message}); falling back.`)
    }
  }

  // 3. Local source checkout (uses: ./) without dist/ built yet -> build once in place.
  if (fs.existsSync(path.join(repoRoot, 'scripts', 'build.mjs')) && fs.existsSync(path.join(repoRoot, 'package.json'))) {
    const install = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: repoRoot, stdio: 'inherit' })
    if (install.status === 0) {
      const built = spawnSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' })
      if (built.status === 0 && fs.existsSync(cliPath)) {
        return { cmd: process.execPath, prefixArgs: [cliPath] }
      }
    }
  }

  // 4. Published npm fallback.
  return { cmd: 'npx', prefixArgs: ['--yes', 'kankei'] }
}

function runCli(invocation, args) {
  const res = spawnSync(invocation.cmd, [...invocation.prefixArgs, ...args], { encoding: 'utf8' })
  if (res.error) throw res.error
  if (res.status !== 0 && res.status !== 2) {
    throw new Error((res.stderr || res.stdout || 'kankei check failed').trim())
  }
  return res
}

function appendOutput(file, lines) {
  if (!file) return
  fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8')
}

export async function upsertPrComment({ apiBase, repo, prNumber, token, body, drifted, fetchImpl = fetch }) {
  const headers = githubHeaders(token)
  const listUrl = `${apiBase}/repos/${repo}/issues/${prNumber}/comments?per_page=100`
  const listRes = await fetchImpl(listUrl, { headers })
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments (${listRes.status}): ${await listRes.text()}`)
  }
  const comments = await listRes.json()
  const existing = Array.isArray(comments)
    ? comments.find((c) => typeof c.body === 'string' && c.body.includes(MARKER))
    : undefined

  if (existing) {
    const patchRes = await fetchImpl(`${apiBase}/repos/${repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    })
    if (!patchRes.ok) {
      throw new Error(`Failed to update PR comment (${patchRes.status}): ${await patchRes.text()}`)
    }
    return { action: 'updated', id: existing.id }
  }

  if (!drifted) return { action: 'skipped' }

  const postRes = await fetchImpl(`${apiBase}/repos/${repo}/issues/${prNumber}/comments`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  })
  if (!postRes.ok) {
    throw new Error(`Failed to create PR comment (${postRes.status}): ${await postRes.text()}`)
  }
  const created = await postRes.json()
  return { action: 'created', id: created.id }
}

async function main() {
  const root = process.env.INPUT_ROOT || '.'
  const failOnDrift = (process.env.INPUT_FAIL_ON_DRIFT || 'false').toLowerCase() === 'true'
  const shouldComment = (process.env.INPUT_COMMENT || 'true').toLowerCase() === 'true'
  const fast = (process.env.INPUT_FAST || 'true').toLowerCase() !== 'false'
  const minCoverage = (process.env.INPUT_MIN_COVERAGE || '').trim()
  const coverageBadge = (process.env.INPUT_COVERAGE_BADGE || '').trim()
  const coverageBadgeJson = (process.env.INPUT_COVERAGE_BADGE_JSON || '').trim()
  const coverageGranularity = (process.env.INPUT_COVERAGE_GRANULARITY || 'segment').trim() || 'segment'
  const runCoverage =
    (process.env.INPUT_COVERAGE || 'false').toLowerCase() === 'true' ||
    Boolean(minCoverage || coverageBadge || coverageBadgeJson)

  const invocation = await resolveCliInvocation()
  const baseArgs = ['check', '--root', root, ...(fast ? ['--fast'] : [])]

  const jsonRes = runCli(invocation, [...baseArgs, '--format', 'json'])
  const summary = JSON.parse(jsonRes.stdout)
  const mdRes = runCli(invocation, [...baseArgs, '--format', 'markdown'])
  let markdown = mdRes.stdout

  const outputs = [
    `drifted=${summary.drifted ? 'true' : 'false'}`,
    `pending-anchors=${summary.pendingAnchors ?? 0}`,
    `pending-links=${summary.pendingLinks ?? 0}`,
    `diagnostics=${summary.diagnostics ?? 0}`,
  ]

  let coverageFailed = false
  if (runCoverage) {
    const covBase = ['coverage', '--root', root, '--granularity', coverageGranularity]
    const covJsonArgs = [
      ...covBase,
      '--format',
      'json',
      ...(coverageBadge ? ['--badge', coverageBadge] : []),
      ...(coverageBadgeJson ? ['--badge-json', coverageBadgeJson] : []),
      ...(minCoverage ? ['--min-coverage', minCoverage] : []),
    ]
    const covJsonRes = runCli(invocation, covJsonArgs)
    if (covJsonRes.status === 2) coverageFailed = true
    const covReport = JSON.parse(covJsonRes.stdout)
    const covMdRes = runCli(invocation, [...covBase, '--format', 'markdown'])
    markdown = `${markdown.trimEnd()}\n\n---\n\n${covMdRes.stdout}`
    outputs.push(
      `coverage-percent=${covReport.summary?.coveragePercent ?? 0}`,
      `uncovered-segments=${covReport.summary?.uncovered ?? 0}`,
      `needs-human-segments=${covReport.summary?.needsHuman ?? 0}`,
    )
  }

  appendOutput(process.env.GITHUB_OUTPUT, outputs)

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n', 'utf8')
  }

  process.stdout.write(markdown)

  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (shouldComment && token && repo && eventPath && fs.existsSync(eventPath)) {
    const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'))
    const prNumber = event.pull_request?.number
    if (prNumber) {
      const apiBase = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '')
      try {
        const res = await upsertPrComment({
          apiBase,
          repo,
          prNumber,
          token,
          body: markdown,
          drifted: Boolean(summary.drifted || coverageFailed),
        })
        console.error(`Kankei PR comment ${res.action}.`)
      } catch (err) {
        console.error(`Warning: could not update PR comment: ${err.message}`)
      }
    }
  }

  if ((failOnDrift && summary.drifted) || coverageFailed) {
    process.exitCode = 2
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Kankei action error:', err.message)
    process.exitCode = 1
  })
}
