import { Anchor, Graph, stats } from './model'
import { review } from './actions'

export const PR_COMMENT_MARKER = '<!-- kankei-drift-report -->'

function escapeMd(s: string) {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function quoteOf(a: Anchor) {
  if (a.binding.kind === 'text') return a.binding.exact
  if (a.binding.kind === 'rect')
    return `rect(${a.binding.x},${a.binding.y},${a.binding.width}x${a.binding.height})`
  if (a.binding.kind === 'file') return '(whole file)'
  if (a.binding.kind === 'path') return '(file path)'
  if (a.binding.kind === 'directory') return a.binding.revision ? '(directory entries)' : '(directory)'
  return `${String(a.binding.kind)}: ${a.label}`
}

export function renderMarkdownReport(g: Graph): string {
  const s = stats(g)
  const q = review(g)
  const drifted = s.pendingAnchors > 0 || s.pendingLinks > 0
  const lines: string[] = [
    PR_COMMENT_MARKER,
    drifted
      ? '## Kankei Drift Report — Review Needed'
      : '## Kankei Drift Report — All Links Verified',
    '',
    `| Metric | Count |`,
    `| --- | ---: |`,
    `| Indexed files | ${s.files} |`,
    `| Active links | ${s.links} |`,
    `| Pending anchors | ${s.pendingAnchors} |`,
    `| Pending relations | ${s.pendingLinks} |`,
    `| Diagnostics | ${s.diagnostics} |`,
    '',
  ]

  if (!drifted) {
    lines.push('No link or specification drift detected against `.kankei/links.json`.')
    return lines.join('\n') + '\n'
  }

  if (q.anchors.length) {
    lines.push('### Pending Anchors (Location Changed)', '')
    lines.push('| File | Previous Span | Issue | Top Candidate |')
    lines.push('| --- | --- | --- | --- |')
    for (const { anchor } of q.anchors) {
      const top = anchor.candidates?.[0]
      const cand = top
        ? top.binding.kind === 'text'
          ? `\`${escapeMd(top.binding.exact)}\` (${escapeMd(top.reason)})`
          : top.path
            ? `\`${escapeMd(top.path + (top.binding.kind === 'directory' ? '/' : ''))}\` (${escapeMd(top.reason)})`
            : `\`${escapeMd(JSON.stringify(top.binding))}\` (${escapeMd(top.reason)})`
        : '_No automatic candidate — rebind manually_'
      lines.push(
        `| \`${escapeMd(anchor.path)}\` | \`${escapeMd(quoteOf(anchor))}\` | ${escapeMd(anchor.issue ?? anchor.status)} | ${cand} |`,
      )
    }
    lines.push('')
  }

  if (q.links.length) {
    lines.push('### Affected Relations (Meaning Review Needed)', '')
    lines.push('| Source | Relation | Target | Owner | Note |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const { link, source, target } of q.links) {
      const src = `\`${escapeMd(source.path)}\`: ${escapeMd(source.label)}`
      const dst = `\`${escapeMd(target.path)}\`: ${escapeMd(target.label)}`
      const note = link.note ? escapeMd(link.note) : '—'
      lines.push(`| ${src} | \`${escapeMd(link.rel)}\` | ${dst} | \`${escapeMd(link.owner)}\` | ${note} |`)
    }
    lines.push('')

    const seenSibs = new Set<string>()
    const sibRows: string[] = []
    for (const item of q.links) {
      for (const s of item.siblings) {
        if (seenSibs.has(s.link.id)) continue
        seenSibs.add(s.link.id)
        const sharedCol = `\`${escapeMd(s.shared.path)}\`: ${escapeMd(s.shared.label)}`
        const peerCol = `\`${escapeMd(s.peer.path)}\`: ${escapeMd(s.peer.label)}`
        const noteCol = s.link.note ? escapeMd(s.link.note) : '—'
        sibRows.push(`| ${sharedCol} | ${peerCol} | \`${escapeMd(s.link.rel)}\` | ${noteCol} |`)
      }
    }
    if (sibRows.length) {
      lines.push(
        '### Potentially Related (Co-Linked Endpoints)',
        '',
        'These active links share an endpoint with a pending relation above—check whether they also need updates (e.g. translations, sibling docs, or tests):',
        '',
        '| Shared Anchor | Co-Linked Peer | Relation | Note |',
        '| --- | --- | --- | --- |',
        ...sibRows,
        '',
      )
    }
  }

  if (g.diagnostics.length) {
    lines.push('### Diagnostics', '')
    for (const d of g.diagnostics) {
      lines.push(`- \`${escapeMd(d.path)}\`: ${escapeMd(d.message)}`)
    }
    lines.push('')
  }

  lines.push(
    '<details>',
    '<summary>How to resolve drift (CLI or AI agent via MCP)</summary>',
    '',
    '```sh',
    'npx kankei review',
    '# Accept moved anchor location (if any):',
    'npx kankei accept <ANCHOR_ID> <ANCHOR_TOKEN> 1',
    '# Confirm relation is still accurate (or retire it):',
    'npx kankei confirm <LINK_ID> <LINK_TOKEN>',
    '```',
    '',
    'Or ask your coding agent (connected to `kankei mcp`) to inspect `list_reviews`, update affected docs/tests, and call `accept_anchor` / `decide_link`.',
    '</details>',
  )

  return lines.join('\n') + '\n'
}
