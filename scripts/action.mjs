import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const MARKER = '<!-- stayline-drift-report -->'
const actionRoot = fileURLToPath(new URL('..', import.meta.url))
const bundledCli = path.join(actionRoot, 'dist', 'cli.cjs')

function runCli(args) {
  const useBundled = fs.existsSync(bundledCli)
  const cmd = useBundled ? process.execPath : 'npx'
  const fullArgs = useBundled ? [bundledCli, ...args] : ['--yes', 'stayline', ...args]
  const res = spawnSync(cmd, fullArgs, { encoding: 'utf8' })
  if (res.error) throw res.error
  if (res.status !== 0 && res.status !== 2) {
    throw new Error((res.stderr || res.stdout || 'stayline check failed').trim())
  }
  return res
}

function appendOutput(file, lines) {
  if (!file) return
  fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8')
}

export async function upsertPrComment({ apiBase, repo, prNumber, token, body, drifted, fetchImpl = fetch }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'User-Agent': 'stayline-action',
    'X-GitHub-Api-Version': '2022-11-28',
  }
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

  const jsonRes = runCli(['check', '--root', root, '--format', 'json'])
  const summary = JSON.parse(jsonRes.stdout)
  const mdRes = runCli(['check', '--root', root, '--format', 'markdown'])
  const markdown = mdRes.stdout

  appendOutput(process.env.GITHUB_OUTPUT, [
    `drifted=${summary.drifted ? 'true' : 'false'}`,
    `pending-anchors=${summary.pendingAnchors ?? 0}`,
    `pending-links=${summary.pendingLinks ?? 0}`,
    `diagnostics=${summary.diagnostics ?? 0}`,
  ])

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
          drifted: !!summary.drifted,
        })
        console.error(`Stayline PR comment ${res.action}.`)
      } catch (err) {
        console.error(`Warning: could not update PR comment: ${err.message}`)
      }
    }
  }

  if (failOnDrift && summary.drifted) {
    process.exitCode = 2
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Stayline action error:', err.message)
    process.exitCode = 1
  })
}
