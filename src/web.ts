import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  Anchor,
  Graph,
  TextBinding,
  fail,
  pendingAnchors,
  stats,
} from './model'
import { inspectImage } from './document'
import { Workspace, assertPath, excluded } from './storage'
import { accept, decide, review } from './actions'
import { ensureSyncedIndex, indexWorkspace } from './relocate'
import { writeLinkbase } from './linkbase'
import {
  CoverageGranularity,
  CoverageUnitStatus,
  clearCoverageAnnotations,
  computeCoverage,
  upsertCoverageAnnotations,
} from './coverage'

export type WebServerOptions = {
  host?: string
  port?: number
}

export type RunningWebServer = {
  server: http.Server
  url: string
  host: string
  port: number
  token: string
  close: () => Promise<void>
}

const MAX_BODY = 64 * 1024

function buildPayload(ws: Workspace, g: Graph) {
  const rev = review(g)
  const usedAnchorIds = new Set<string>()
  for (const l of g.links) {
    usedAnchorIds.add(l.source)
    usedAnchorIds.add(l.target)
  }
  for (const a of pendingAnchors(g)) usedAnchorIds.add(a.id)
  const anchors: Anchor[] = g.anchors.filter((a) => usedAnchorIds.has(a.id))
  const usedPaths = new Set(anchors.map((a) => a.path))
  const resources = g.resources.filter((r) => usedPaths.has(r.path))
  const s = stats(g)
  const coverage = computeCoverage(ws, g, { includeSegments: false })
  return {
    workspaceName: path.basename(ws.root),
    stats: s,
    resources,
    anchors,
    links: g.links,
    review: rev,
    diagnostics: g.diagnostics,
    coverage,
  }
}

async function loadGraph(ws: Workspace) {
  return ws.hasIndex() ? await ensureSyncedIndex(ws) : await indexWorkspace(ws)
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const data = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  })
  res.end(data)
}

function sendText(res: http.ServerResponse, status: number, contentType: string, body: string, extra?: Record<string, string>) {
  const data = Buffer.from(body, 'utf8')
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extra,
  })
  res.end(data)
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_BODY) fail('tooLarge', 'Request body too large')
    chunks.push(buf)
  }
  if (!chunks.length) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('badParams', 'Expected JSON object')
    return parsed as Record<string, unknown>
  } catch (e) {
    if ((e as { code?: string }).code) throw e
    fail('badParams', 'Invalid JSON body')
  }
}

function decodeRawPath(pathname: string): string {
  const rest = pathname.slice('/raw/'.length)
  if (!rest) fail('unsafePath', 'Missing file path')
  const parts = rest.split('/').map((seg) => {
    try {
      return decodeURIComponent(seg)
    } catch {
      fail('unsafePath', 'Malformed URI segment')
    }
  })
  const rel = parts.join('/')
  assertPath(rel)
  return rel
}

const APP_CSS = `
:root {
  color-scheme: light dark;
  --bg-light: #f8fafc;
  --bg-dark: #0f172a;
  --surface-light: #ffffff;
  --surface-dark: #1e293b;
  --surface-2-light: #f1f5f9;
  --surface-2-dark: #0b1220;
  --border-light: #e2e8f0;
  --border-dark: #334155;
  --text-light: #0f172a;
  --text-dark: #f1f5f9;
  --muted-light: #475569;
  --muted-dark: #94a3b8;
  --accent-light: #2563eb;
  --accent-dark: #60a5fa;
  --accent-bg-light: #eff6ff;
  --accent-bg-dark: #1e3a5f;
  --warn-light: #d97706;
  --warn-dark: #fbbf24;
  --warn-bg-light: #fffbeb;
  --warn-bg-dark: #451a03;
  --ok-light: #059669;
  --ok-dark: #34d399;
  --danger-light: #dc2626;
  --danger-dark: #f87171;
  --span-bg-light: #dbeafe;
  --span-bg-dark: #1d4ed855;
  --span-active-light: #bfdbfe;
  --span-active-dark: #2563eb99;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --surface-2: var(--surface-2-light);
  --border: var(--border-light);
  --text: var(--text-light);
  --muted: var(--muted-light);
  --accent: var(--accent-light);
  --accent-bg: var(--accent-bg-light);
  --warn: var(--warn-light);
  --warn-bg: var(--warn-bg-light);
  --ok: var(--ok-light);
  --danger: var(--danger-light);
  --span-bg: var(--span-bg-light);
  --span-active: var(--span-active-light);
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --surface-2: var(--surface-2-dark);
    --border: var(--border-dark);
    --text: var(--text-dark);
    --muted: var(--muted-dark);
    --accent: var(--accent-dark);
    --accent-bg: var(--accent-bg-dark);
    --warn: var(--warn-dark);
    --warn-bg: var(--warn-bg-dark);
    --ok: var(--ok-dark);
    --danger: var(--danger-dark);
    --span-bg: var(--span-bg-dark);
    --span-active: var(--span-active-dark);
  }
}

@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(var(--bg-light), var(--bg-dark));
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --surface-2: light-dark(var(--surface-2-light), var(--surface-2-dark));
    --border: light-dark(var(--border-light), var(--border-dark));
    --text: light-dark(var(--text-light), var(--text-dark));
    --muted: light-dark(var(--muted-light), var(--muted-dark));
    --accent: light-dark(var(--accent-light), var(--accent-dark));
    --accent-bg: light-dark(var(--accent-bg-light), var(--accent-bg-dark));
    --warn: light-dark(var(--warn-light), var(--warn-dark));
    --warn-bg: light-dark(var(--warn-bg-light), var(--warn-bg-dark));
    --ok: light-dark(var(--ok-light), var(--ok-dark));
    --danger: light-dark(var(--danger-light), var(--danger-dark));
    --span-bg: light-dark(var(--span-bg-light), var(--span-bg-dark));
    --span-active: light-dark(var(--span-active-light), var(--span-active-dark));
  }
}

* { box-sizing: border-box; }
html, body {
  margin: 0;
  height: 100%;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.45;
  accent-color: var(--accent);
}

.app {
  display: grid;
  grid-template-rows: 52px 1fr;
  height: 100dvh;
  overflow: hidden;
}

.topbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  min-width: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 15px;
  white-space: nowrap;
}

.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent);
  display: inline-block;
}

.ws-name {
  color: var(--muted);
  font-weight: 500;
  font-size: 13px;
}

.stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  overflow: hidden;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--muted);
  white-space: nowrap;
}

.pill.warn {
  border-color: var(--warn);
  background: var(--warn-bg);
  color: var(--warn);
  font-weight: 600;
  cursor: pointer;
}
.pill.cov {
  cursor: pointer;
  font-weight: 600;
}
.pill.cov.ok {
  border-color: color-mix(in srgb, var(--ok) 45%, transparent);
  background: color-mix(in srgb, var(--ok) 12%, transparent);
  color: var(--ok);
}
.pill.cov.warn {
  border-color: var(--warn);
  background: var(--warn-bg);
  color: var(--warn);
}

.nav-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.btn:hover:not(:disabled) { background: var(--surface-2); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
.btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
.btn.danger { color: var(--danger); border-color: var(--danger); }
.btn.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 12%, transparent); }
.btn.active-toggle {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent);
}

.panes {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr) 340px;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 1080px) {
  .panes {
    grid-template-columns: 280px minmax(0, 1fr);
    grid-template-rows: 1fr 280px;
  }
  .right-pane {
    grid-column: 1 / -1;
    border-left: none;
    border-top: 1px solid var(--border);
  }
}

.pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--surface);
}
.left-pane { border-right: 1px solid var(--border); }
.center-pane { background: var(--surface-2); }
.right-pane { border-left: 1px solid var(--border); }

.tabs {
  display: flex;
  overflow-x: auto;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  scrollbar-width: none;
}
.tabs::-webkit-scrollbar { display: none; }
.tab {
  position: relative;
  flex: 1 0 auto;
  padding: 9px 7px;
  border: none;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.tab[aria-selected="true"] {
  color: var(--accent);
}
.tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 2px solid var(--accent);
}
.tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.filters {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-bottom: 1px solid var(--border);
}
.filter-row {
  display: flex;
  gap: 6px;
}
.input, .select {
  width: 100%;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-size: 12px;
}
.input:focus, .select:focus, .btn:focus-visible, .item-btn:focus-visible, .anchor-span:focus-visible, .seg-span:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.scroll {
  flex: 1;
  overflow: auto;
  min-height: 0;
}

.list {
  display: flex;
  flex-direction: column;
  padding: 6px;
  gap: 4px;
}

.item-btn {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.item-btn:hover { background: var(--surface-2); }
.item-btn.selected {
  background: var(--accent-bg);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
}
.item-btn.review-item {
  border-color: color-mix(in srgb, var(--warn) 45%, transparent);
  background: var(--warn-bg);
}

.item-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.item-title {
  font-weight: 600;
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.item-sub {
  font-size: 11.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-note {
  font-size: 11.5px;
  color: var(--text);
  opacity: 0.85;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--surface-2);
  border: 1px solid var(--border);
  color: var(--muted);
  white-space: nowrap;
}
.badge.rel { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 35%, transparent); background: var(--accent-bg); }
.badge.review { color: var(--warn); border-color: var(--warn); background: var(--warn-bg); }
.badge.retired { opacity: 0.6; text-decoration: line-through; }
.badge.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); background: color-mix(in srgb, var(--ok) 12%, transparent); }
.badge.uncovered { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 50%, transparent); background: color-mix(in srgb, var(--danger) 12%, transparent); }
.badge.needs-human { color: var(--warn); border-color: var(--warn); background: var(--warn-bg); }
.badge.exempt { color: var(--muted); border-color: var(--border); background: var(--surface-2); }

.cov-summary {
  margin: 4px 4px 8px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.cov-summary-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.cov-pct {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.1;
}
.cov-pct.ok { color: var(--ok); }
.cov-pct.warn { color: var(--warn); }
.cov-pct.danger { color: var(--danger); }
.cov-progress {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  appearance: none;
  border: none;
  background: var(--border);
}
.cov-progress::-webkit-progress-bar { background: var(--border); border-radius: 999px; }
.cov-progress::-webkit-progress-value { background: var(--ok); border-radius: 999px; }
.cov-progress.warn::-webkit-progress-value { background: var(--warn); }
.cov-progress.danger::-webkit-progress-value { background: var(--danger); }
.cov-progress::-moz-progress-bar { background: var(--ok); border-radius: 999px; }
.cov-progress.warn::-moz-progress-bar { background: var(--warn); }
.cov-progress.danger::-moz-progress-bar { background: var(--danger); }
.cov-mini-bar {
  width: 100%;
  height: 4px;
  margin-top: 2px;
}
.cov-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.viewer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
}
.viewer-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.viewer-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.viewer-meta {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
}

.code-view {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  padding: 10px 0;
  margin: 0;
}
.code-line {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  padding: 0 12px 0 0;
}
.code-line.active-line {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.ln {
  text-align: right;
  padding-right: 12px;
  color: var(--muted);
  user-select: none;
  font-size: 11.5px;
}
.line-text {
  white-space: pre-wrap;
  word-break: break-word;
}
.anchor-span {
  display: inline;
  font: inherit;
  color: inherit;
  background: var(--span-bg);
  border: none;
  border-bottom: 2px solid var(--accent);
  border-radius: 3px;
  padding: 0 2px;
  margin: 0;
  cursor: pointer;
}
.anchor-span:hover { filter: brightness(0.95); }
.anchor-span.current {
  background: var(--span-active);
  outline: 2px solid var(--accent);
}
.anchor-span.review {
  background: var(--warn-bg);
  border-bottom-color: var(--warn);
}
.seg-span {
  display: inline;
  font: inherit;
  color: inherit;
  border: none;
  border-radius: 3px;
  padding: 0 2px;
  margin: 0;
  cursor: pointer;
}
.seg-span.uncovered {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  border-bottom: 2px dashed var(--danger);
}
.seg-span.needs-human {
  background: var(--warn-bg);
  border-bottom: 2px dotted var(--warn);
}
.seg-span.exempt {
  background: color-mix(in srgb, var(--muted) 12%, transparent);
  border-bottom: 1px dashed var(--muted);
}
.seg-span.current {
  outline: 2px solid var(--accent);
}

.image-stage {
  padding: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.image-frame {
  position: relative;
  display: inline-block;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface);
}
.image-frame img {
  display: block;
  max-width: 100%;
  height: auto;
}
.rect-box {
  position: absolute;
  border: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  cursor: pointer;
  padding: 0;
}
.rect-box.current {
  border-color: var(--warn);
  border-width: 3px;
  background: color-mix(in srgb, var(--warn) 22%, transparent);
}

.inspector {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.section-title {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  margin: 0 0 6px 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.card {
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.card.warn {
  border-color: var(--warn);
  background: var(--warn-bg);
}
.snippet {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  white-space: pre-wrap;
  word-break: break-word;
}
.link-card {
  padding: 9px 10px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.link-card.clickable { cursor: pointer; }
.link-card.clickable:hover { border-color: var(--accent); background: var(--accent-bg); }
.link-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.empty {
  padding: 24px 16px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}
.toast {
  position: fixed;
  bottom: 16px;
  right: 16px;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--text);
  color: var(--surface);
  font-size: 12.5px;
  box-shadow: 0 6px 20px rgba(0,0,0,0.2);
  z-index: 50;
}
.toast.hidden { display: none; }
.breadcrumbs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  font-size: 11.5px;
}
.crumb {
  border: none;
  background: var(--surface-2);
  color: var(--muted);
  padding: 2px 7px;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  font-size: 11.5px;
}
.crumb.active { color: var(--accent); font-weight: 600; background: var(--accent-bg); }
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
`

const APP_JS = `
'use strict'
const token = document.querySelector('meta[name="kankei-token"]')?.content || ''
const isJaDefault = (navigator.language || '').toLowerCase().startsWith('ja')
let lang = isJaDefault ? 'ja' : 'en'

const T = {
  ja: {
    links: 'リンク',
    files: 'ファイル',
    review: '要確認',
    searchPlaceholder: 'パス・シンボル・メモで検索…',
    allRelations: 'すべての関係',
    focusOwners: 'ドキュメント等 (LSP/構文除外)',
    curatedOwners: '手動・エージェント (human/agent)',
    codeOwners: 'コード間 (LSP/tree-sitter)',
    allOwners: 'すべて (LSP/構文を含む)',
    allStatuses: 'すべての状態',
    back: '← 戻る',
    forward: '進む →',
    reindex: '索引を更新',
    reindexing: '更新中…',
    outgoing: 'リンク先 (Outgoing)',
    incoming: 'リンク元 (Incoming)',
    noLinks: '該当するリンクはありません。',
    selectPrompt: '左の一覧からリンクまたはファイルを選択してください。',
    pendingAnchor: '位置の再確認が必要',
    pendingLink: '関係の再確認が必要',
    acceptCandidate: 'この位置を採用',
    confirmLink: '関係を確認 (Confirm)',
    retireLink: '終了 (Retire)',
    notePlaceholder: '契約メモ（変更時のみ更新）',
    resolveAnchorFirst: '先にアンカーの位置を確定してください。',
    siblings: '同じ対象にリンクしている他ファイル',
    fileAnchor: 'ファイル全体へのリンク',
    loadError: 'ファイルの読み込みに失敗しました',
    reindexed: '索引を更新しました',
    accepted: '位置を確定しました（関係の確認が残っています）',
    confirmed: 'リンクを承認しました',
    retired: 'リンクを終了しました',
    jumpSource: 'リンク元へ',
    jumpTarget: 'リンク先へ',
    pendingCount: (n) => '要確認 ' + n + ' 件',
    fileCount: (n) => n + ' ファイル',
    linkCount: (n) => n + ' リンク',
    historyLabel: '履歴:',
    coverage: 'カバレッジ',
    covPill: (pct) => 'カバレッジ ' + pct + '%',
    covOverlay: 'カバレッジ表示',
    covAll: 'すべてのファイル',
    covUncovered: '未リンクあり',
    covNeedsHuman: '人間確認待ち',
    covExempt: '対象外あり',
    covCovered: '100% カバー済み',
    covNoDocs: 'カバレッジ対象のドキュメントはありません。',
    covLinkable: (c, l) => c + ' / ' + l + ' セグメント',
    covUncoveredTag: '未リンク',
    covNeedsHumanTag: '人間確認待ち',
    covExemptTag: '対象外',
    covCoveredTag: 'カバー済み',
    covStale: (n) => '古い注釈 ' + n + ' 件',
    covPrune: '古い注釈を削除',
    covPruned: '古い注釈を削除しました',
    covSegmentsTitle: 'ファイル内セグメント',
    covAllCoveredMsg: 'このファイルのリンク対象セグメントはすべてカバーされています。',
    covBlockOnly: '複数セグメントにまたがるブロックリンクのみ存在します',
    covReasonPlaceholder: '理由を入力（例: 見出し導入文、仕様の参照先を確認したい）',
    covHintPlaceholder: '人間向けの補足ヒント（任意）',
    covMarkExempt: '対象外 (Exempt)',
    covMarkNeedsHuman: '確認依頼 (Needs Human)',
    covClearAnnotation: '注釈を解除',
    covSaved: 'カバレッジ注釈を保存しました',
    covCleared: 'カバレッジ注釈を解除しました',
    covReasonRequired: '理由を入力してください',
    covViewFile: 'カバレッジ詳細',
  },
  en: {
    links: 'Links',
    files: 'Files',
    review: 'Review',
    searchPlaceholder: 'Search path, label, note…',
    allRelations: 'All relations',
    focusOwners: 'Docs & curated (no LSP/syntax)',
    curatedOwners: 'Curated (human/agent)',
    codeOwners: 'Code-to-code (LSP/syntax)',
    allOwners: 'All owners (incl. LSP/syntax)',
    allStatuses: 'All statuses',
    back: '← Back',
    forward: 'Forward →',
    reindex: 'Re-index',
    reindexing: 'Indexing…',
    outgoing: 'Outgoing Links',
    incoming: 'Incoming Links',
    noLinks: 'No matching links.',
    selectPrompt: 'Select a link or file from the left pane.',
    pendingAnchor: 'Anchor location needs review',
    pendingLink: 'Link relation needs review',
    acceptCandidate: 'Accept location',
    confirmLink: 'Confirm',
    retireLink: 'Retire',
    notePlaceholder: 'Contract note (edit only if contract changed)',
    resolveAnchorFirst: 'Accept anchor location(s) before confirming this link.',
    siblings: 'Co-linked peers',
    fileAnchor: 'File-level anchor',
    loadError: 'Failed to load file',
    reindexed: 'Index refreshed',
    accepted: 'Location accepted (review relation separately)',
    confirmed: 'Link confirmed',
    retired: 'Link retired',
    jumpSource: 'Go to source',
    jumpTarget: 'Go to target',
    pendingCount: (n) => n + ' pending',
    fileCount: (n) => n + ' files',
    linkCount: (n) => n + ' links',
    historyLabel: 'History:',
    coverage: 'Coverage',
    covPill: (pct) => 'Coverage ' + pct + '%',
    covOverlay: 'Coverage overlay',
    covAll: 'All documents',
    covUncovered: 'Has uncovered',
    covNeedsHuman: 'Needs human',
    covExempt: 'Has exempt',
    covCovered: '100% covered',
    covNoDocs: 'No coverage documents found.',
    covLinkable: (c, l) => c + ' / ' + l + ' segments',
    covUncoveredTag: 'uncovered',
    covNeedsHumanTag: 'needs-human',
    covExemptTag: 'exempt',
    covCoveredTag: 'covered',
    covStale: (n) => n + ' stale annotations',
    covPrune: 'Prune stale',
    covPruned: 'Pruned stale coverage annotations',
    covSegmentsTitle: 'Document segments',
    covAllCoveredMsg: 'All linkable segments in this document are covered.',
    covBlockOnly: 'Only covered by a multi-segment block link',
    covReasonPlaceholder: 'Reason (e.g. decorative intro, or question for human)',
    covHintPlaceholder: 'Optional hint for human reviewer',
    covMarkExempt: 'Mark Exempt',
    covMarkNeedsHuman: 'Mark Needs Human',
    covClearAnnotation: 'Clear Annotation',
    covSaved: 'Coverage annotation saved',
    covCleared: 'Coverage annotation cleared',
    covReasonRequired: 'Please enter a reason',
    covViewFile: 'Coverage details',
  },
}
const tr = (k, ...args) => {
  const v = T[lang][k]
  return typeof v === 'function' ? v(...args) : v
}

const state = {
  data: null,
  tab: 'links',
  query: '',
  rel: '',
  owner: 'focus',
  status: 'non-retired',
  covFilter: 'all',
  covOverlay: false,
  selectedAnchorId: null,
  selectedSegmentId: null,
  selectedFile: null,
  history: [],
  historyIdx: -1,
  fileCache: new Map(), // key: path + '@' + revision -> { kind, bytes?, text?, width?, height?, url? }
  fileCovCache: new Map(), // key: path -> FileCoverageSummary with segments
  busy: false,
}

const $ = (s) => document.querySelector(s)
const el = (tag, cls = '', text = '') => {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== '') n.textContent = text
  return n
}

let toastTimer = null
function showToast(msg) {
  const t = $('#toast')
  t.textContent = msg
  t.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2800)
}

function isCodeAuto(l) {
  return l.owner === 'syntax' || l.owner === 'capture'
}

function isCurated(l) {
  return l.owner === 'human' || l.owner === 'agent'
}

function matchesOwnerScope(l) {
  if (state.owner === 'focus') return !isCodeAuto(l)
  if (state.owner === 'curated') return isCurated(l)
  if (state.owner === 'code') return isCodeAuto(l)
  return true
}

function scopedLinks() {
  return (state.data?.links ?? []).filter((l) => matchesOwnerScope(l))
}

function scopedActiveLinks() {
  return scopedLinks().filter((l) => l.status !== 'retired')
}

function visibleAnchorIds() {
  const d = state.data
  const ids = new Set()
  if (!d) return ids
  const links = state.status === 'all' ? scopedLinks() : scopedActiveLinks()
  for (const l of links) {
    ids.add(l.source)
    ids.add(l.target)
  }
  for (const item of d.review.anchors) ids.add(item.anchor.id)
  if (state.selectedAnchorId) ids.add(state.selectedAnchorId)
  return ids
}

function scopedResources() {
  const d = state.data
  if (!d) return []
  const byId = anchorMap()
  const paths = new Set()
  for (const l of scopedActiveLinks()) {
    const s = byId.get(l.source)
    const t = byId.get(l.target)
    if (s) paths.add(s.path)
    if (t) paths.add(t.path)
  }
  for (const item of d.review.anchors) paths.add(item.anchor.path)
  return d.resources.filter((r) => paths.has(r.path))
}

function anchorMap() {
  const m = new Map()
  for (const a of state.data?.anchors ?? []) m.set(a.id, a)
  return m
}

function encodeRelPath(p) {
  return '/raw/' + p.split('/').map(encodeURIComponent).join('/')
}

async function apiGet(url) {
  const res = await fetch(url, { cache: 'no-store' })
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || 'HTTP ' + res.status)
  return data
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Kankei-Token': token },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || 'HTTP ' + res.status)
  return data
}

async function loadRawFile(filePath) {
  const r = (state.data?.resources ?? []).find((x) => x.path === filePath)
  const key = filePath + '@' + (r?.revision || 'live')
  if (state.fileCache.has(key)) return state.fileCache.get(key)
  const url = encodeRelPath(filePath)
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(tr('loadError') + ': ' + filePath)
  const ct = res.headers.get('content-type') || ''
  let entry
  if (ct.startsWith('image/')) {
    const w = Number(res.headers.get('x-image-width') || 0)
    const h = Number(res.headers.get('x-image-height') || 0)
    entry = { kind: 'image', url: url + '?v=' + encodeURIComponent(r?.revision || Date.now()), width: w, height: h }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer())
    entry = { kind: 'text', bytes: buf }
  }
  state.fileCache.set(key, entry)
  return entry
}

async function loadFileCoverage(filePath, force = false) {
  if (!force && state.fileCovCache.has(filePath)) return state.fileCovCache.get(filePath)
  const report = await apiGet('/api/coverage?path=' + encodeURIComponent(filePath))
  const fileEntry = (report.files ?? []).find((f) => f.path === filePath) ?? null
  state.fileCovCache.set(filePath, fileEntry)
  return fileEntry
}

function covSummaryFor(filePath) {
  return (state.data?.coverage?.files ?? []).find((f) => f.path === filePath) ?? null
}

function covTone(pct) {
  if (pct >= 90) return 'ok'
  if (pct >= 50) return 'warn'
  return 'danger'
}

const isMac = /mac|iphone|ipad|ipod/i.test(
  (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || '',
)
const navSessionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)

function buildHistoryUrl(entry) {
  const url = new URL(window.location.href)
  url.searchParams.delete('anchor')
  url.searchParams.delete('file')
  if (entry?.anchorId) url.searchParams.set('anchor', entry.anchorId)
  else if (entry?.file) url.searchParams.set('file', entry.file)
  return url.pathname + url.search + url.hash
}

function updateDocumentTitle(entry) {
  const base = state.data?.workspaceName ? 'Kankei — ' + state.data.workspaceName : 'Kankei — Link Explorer'
  if (entry?.anchorId) {
    const a = anchorMap().get(entry.anchorId)
    if (a) {
      document.title = a.path.split('/').pop() + ' · ' + a.label + ' — ' + base
      return
    }
  }
  if (entry?.file) {
    document.title = entry.file.split('/').pop() + ' — ' + base
    return
  }
  document.title = base
}

function applyNavigation(entry, historyMode = 'push') {
  state.selectedAnchorId = entry.anchorId
  state.selectedFile = entry.file
  state.selectedSegmentId = entry.segmentId ?? null
  if (historyMode === 'replace') {
    state.history = [entry]
    state.historyIdx = 0
    window.history.replaceState(
      { kankeiNav: true, sessionId: navSessionId, idx: 0, anchorId: entry.anchorId, file: entry.file },
      '',
      buildHistoryUrl(entry),
    )
  } else if (historyMode === 'push') {
    const cur = state.history[state.historyIdx]
    if (!cur || cur.anchorId !== entry.anchorId || cur.file !== entry.file) {
      state.history = state.history.slice(0, state.historyIdx + 1)
      state.history.push(entry)
      state.historyIdx = state.history.length - 1
      window.history.pushState(
        { kankeiNav: true, sessionId: navSessionId, idx: state.historyIdx, anchorId: entry.anchorId, file: entry.file },
        '',
        buildHistoryUrl(entry),
      )
    }
  }
  updateDocumentTitle(entry)
  renderAll()
}

function navigateToAnchor(anchorId, historyMode = 'push') {
  const a = anchorMap().get(anchorId)
  if (!a) return
  const mode = historyMode === true ? 'push' : historyMode === false ? 'none' : historyMode
  applyNavigation({ anchorId: a.id, file: a.path }, mode)
}

function navigateToFile(filePath, historyMode = 'push') {
  const visible = visibleAnchorIds()
  const anchorsInFile = (state.data?.anchors ?? []).filter((a) => a.path === filePath)
  const preferred = anchorsInFile.find((a) => visible.has(a.id)) || anchorsInFile[0]
  if (preferred) {
    navigateToAnchor(preferred.id, historyMode)
  } else {
    const mode = historyMode === true ? 'push' : historyMode === false ? 'none' : historyMode
    applyNavigation({ anchorId: null, file: filePath }, mode)
  }
}

function navigateToCoverageFile(filePath, segmentId = null) {
  state.covOverlay = true
  applyNavigation({ anchorId: null, file: filePath, segmentId }, 'push')
}

function filteredLinks() {
  const d = state.data
  if (!d) return []
  const byId = anchorMap()
  const q = state.query.trim().toLowerCase()
  return d.links.filter((l) => {
    if (state.status === 'non-retired' && l.status === 'retired') return false
    if (state.status !== 'all' && state.status !== 'non-retired' && l.status !== state.status) return false
    if (state.rel && l.rel !== state.rel) return false
    if (!matchesOwnerScope(l)) return false
    if (!q) return true
    const s = byId.get(l.source)
    const t = byId.get(l.target)
    const hay = [l.rel, l.owner, l.note || '', l.evidence || '', s?.path || '', s?.label || '', t?.path || '', t?.label || ''].join(' ').toLowerCase()
    return hay.includes(q)
  })
}

function renderTopbar() {
  const d = state.data
  $('#wsName').textContent = d ? d.workspaceName : ''
  const statsBox = $('#statsBox')
  statsBox.replaceChildren()
  if (d) {
    const visibleFiles = scopedResources().length
    const visibleActiveLinks = scopedLinks().filter((l) => l.status === 'active').length
    statsBox.append(
      el('span', 'pill', tr('fileCount', visibleFiles)),
      el('span', 'pill', tr('linkCount', visibleActiveLinks)),
    )
    const covSum = d.coverage?.summary
    if (covSum && covSum.files > 0) {
      const cp = el('button', 'pill cov ' + (covSum.coveragePercent >= 90 ? 'ok' : 'warn'), tr('covPill', covSum.coveragePercent))
      cp.type = 'button'
      cp.id = 'btnCovPill'
      cp.addEventListener('click', () => {
        state.tab = 'coverage'
        renderLeft()
        renderTopbar()
      })
      statsBox.append(cp)
    }
    const pending = d.review.anchors.length + d.review.links.length
    if (pending > 0) {
      const p = el('button', 'pill warn', tr('pendingCount', pending))
      p.type = 'button'
      p.addEventListener('click', () => {
        state.tab = 'review'
        renderLeft()
        renderTopbar()
      })
      statsBox.append(p)
    }
  }
  $('#btnBack').textContent = tr('back')
  $('#btnBack').title = tr('back') + (isMac ? ' (⌘[)' : ' (Alt+←)')
  $('#btnBack').disabled = state.historyIdx <= 0
  $('#btnFwd').textContent = tr('forward')
  $('#btnFwd').title = tr('forward') + (isMac ? ' (⌘])' : ' (Alt+→)')
  $('#btnFwd').disabled = state.historyIdx < 0 || state.historyIdx >= state.history.length - 1
  $('#btnReindex').textContent = state.busy ? tr('reindexing') : tr('reindex')
  $('#btnReindex').disabled = state.busy
  $('#btnLang').textContent = lang === 'ja' ? 'EN' : '日本語'
}

function renderBreadcrumbs() {
  const bar = $('#breadcrumbs')
  bar.replaceChildren()
  if (!state.history.length) {
    bar.style.display = 'none'
    return
  }
  bar.style.display = 'flex'
  bar.append(el('span', '', tr('historyLabel')))
  const byId = anchorMap()
  const maxCrumbs = 8
  const end = Math.min(state.history.length, Math.max(maxCrumbs, state.historyIdx + 4))
  const start = Math.max(0, end - maxCrumbs)
  for (let i = start; i < end; i++) {
    const entry = state.history[i]
    const a = entry?.anchorId ? byId.get(entry.anchorId) : null
    const label = a
      ? a.path.split('/').pop() + ' · ' + a.label.slice(0, 24)
      : entry?.file
        ? entry.file.split('/').pop()
        : null
    if (!label) continue
    if (i > start) bar.append(el('span', '', '›'))
    const b = el('button', 'crumb' + (i === state.historyIdx ? ' active' : ''), label)
    b.type = 'button'
    b.title = a ? a.path + ' · ' + a.label : entry.file || ''
    b.addEventListener('click', () => {
      const delta = i - state.historyIdx
      if (delta !== 0) window.history.go(delta)
    })
    bar.append(b)
  }
}

function renderLeft() {
  const d = state.data
  if (!d) return
  const activeScoped = scopedActiveLinks()
  const visibleResources = scopedResources()
  const pendingCount = d.review.anchors.length + d.review.links.length
  const covSum = d.coverage?.summary
  $('#tabLinks').textContent = tr('links') + ' (' + activeScoped.length + ')'
  $('#tabFiles').textContent = tr('files') + ' (' + visibleResources.length + ')'
  $('#tabReview').textContent = tr('review') + (pendingCount ? ' (' + pendingCount + ')' : '')
  $('#tabCoverage').textContent = tr('coverage') + (covSum && covSum.files > 0 ? ' (' + covSum.coveragePercent + '%)' : '')
  $('#tabLinks').setAttribute('aria-selected', String(state.tab === 'links'))
  $('#tabFiles').setAttribute('aria-selected', String(state.tab === 'files'))
  $('#tabReview').setAttribute('aria-selected', String(state.tab === 'review'))
  $('#tabCoverage').setAttribute('aria-selected', String(state.tab === 'coverage'))
  $('#searchInput').placeholder = tr('searchPlaceholder')

  const isCovTab = state.tab === 'coverage'
  $('#linkFilterRow').style.display = isCovTab ? 'none' : 'flex'
  $('#covFilterRow').style.display = isCovTab ? 'flex' : 'none'

  // Populate relation filter options from links in the active owner scope
  const relSel = $('#relFilter')
  const rels = Array.from(new Set(scopedLinks().map((l) => l.rel))).sort()
  if (state.rel && !rels.includes(state.rel)) state.rel = ''
  relSel.replaceChildren(new Option(tr('allRelations'), ''))
  for (const r of rels) relSel.append(new Option(r, r))
  relSel.value = state.rel

  const ownerSel = $('#ownerFilter')
  ownerSel.options[0].text = tr('focusOwners')
  ownerSel.options[1].text = tr('curatedOwners')
  ownerSel.options[2].text = tr('codeOwners')
  ownerSel.options[3].text = tr('allOwners')
  ownerSel.value = state.owner

  const statusSel = $('#statusFilter')
  statusSel.options[0].text = lang === 'ja' ? '有効・要確認' : 'Active + Review'
  statusSel.options[1].text = tr('allStatuses')

  const covSel = $('#covFilter')
  covSel.options[0].text = tr('covAll')
  covSel.options[1].text = tr('covUncovered')
  covSel.options[2].text = tr('covNeedsHuman')
  covSel.options[3].text = tr('covExempt')
  covSel.options[4].text = tr('covCovered')
  covSel.value = state.covFilter

  const list = $('#leftList')
  list.replaceChildren()
  const byId = anchorMap()

  if (state.tab === 'links') {
    const links = filteredLinks()
    if (!links.length) {
      list.append(el('div', 'empty', tr('noLinks')))
      return
    }
    for (const l of links) {
      const s = byId.get(l.source)
      const t = byId.get(l.target)
      if (!s || !t) continue
      const selected = state.selectedAnchorId === s.id || state.selectedAnchorId === t.id
      const item = el('button', 'item-btn' + (selected ? ' selected' : '') + (l.status === 'review' ? ' review-item' : ''))
      item.type = 'button'
      const top = el('div', 'item-top')
      top.append(
        el('span', 'badge rel', l.rel),
        el('span', 'item-title', s.path.split('/').pop() + ' → ' + t.path.split('/').pop()),
      )
      if (l.status === 'review') top.append(el('span', 'badge review', 'review'))
      if (l.status === 'retired') top.append(el('span', 'badge retired', 'retired'))
      item.append(top)
      item.append(el('div', 'item-sub', s.path + ' · ' + s.label))
      item.append(el('div', 'item-sub', '↳ ' + t.path + ' · ' + t.label))
      if (l.note) item.append(el('div', 'item-note', l.note))
      item.addEventListener('click', () => navigateToAnchor(s.id, true))
      list.append(item)
    }
  } else if (state.tab === 'files') {
    const q = state.query.trim().toLowerCase()
    const counts = new Map()
    const pendingByFile = new Map()
    for (const l of activeScoped) {
      const s = byId.get(l.source), t = byId.get(l.target)
      for (const a of [s, t]) {
        if (!a) continue
        counts.set(a.path, (counts.get(a.path) || 0) + 1)
        if (l.status === 'review' || a.status !== 'resolved') {
          pendingByFile.set(a.path, (pendingByFile.get(a.path) || 0) + 1)
        }
      }
    }
    const files = visibleResources
      .filter((r) => !q || r.path.toLowerCase().includes(q))
      .sort((a, b) => (pendingByFile.get(b.path) || 0) - (pendingByFile.get(a.path) || 0) || a.path.localeCompare(b.path))
    if (!files.length) {
      list.append(el('div', 'empty', tr('noLinks')))
      return
    }
    for (const r of files) {
      const item = el('button', 'item-btn' + (state.selectedFile === r.path ? ' selected' : ''))
      item.type = 'button'
      const top = el('div', 'item-top')
      top.append(el('span', 'item-title', r.path))
      const pCount = pendingByFile.get(r.path) || 0
      if (pCount) top.append(el('span', 'badge review', String(pCount)))
      const covF = covSummaryFor(r.path)
      if (covF) top.append(el('span', 'badge ' + (covF.coveragePercent >= 90 ? 'ok' : covF.uncovered ? 'uncovered' : 'needs-human'), covF.coveragePercent + '%'))
      top.append(el('span', 'badge', String(counts.get(r.path) || 0)))
      item.append(top)
      item.append(el('div', 'item-sub', r.format + ' · ' + r.size + ' B'))
      item.addEventListener('click', () => navigateToFile(r.path))
      list.append(item)
    }
  } else if (state.tab === 'coverage') {
    const cov = d.coverage
    if (!cov || !cov.files.length) {
      list.append(el('div', 'empty', tr('covNoDocs')))
      return
    }
    const s = cov.summary
    const tone = covTone(s.coveragePercent)
    const sumCard = el('div', 'cov-summary')
    const sumHead = el('div', 'cov-summary-head')
    sumHead.append(
      el('span', 'cov-pct ' + tone, s.coveragePercent + '%'),
      el('span', 'badge', cov.mode + ' · ' + cov.granularity),
    )
    const bar = document.createElement('progress')
    bar.className = 'cov-progress ' + tone
    bar.max = 100
    bar.value = s.coveragePercent
    bar.setAttribute('aria-label', tr('covPill', s.coveragePercent))
    const chips = el('div', 'cov-chips')
    chips.append(el('span', 'badge ok', tr('covLinkable', s.covered, s.linkable)))
    if (s.uncovered) chips.append(el('span', 'badge uncovered', tr('covUncoveredTag') + ': ' + s.uncovered))
    if (s.needsHuman) chips.append(el('span', 'badge needs-human', tr('covNeedsHumanTag') + ': ' + s.needsHuman))
    if (s.exempt) chips.append(el('span', 'badge exempt', tr('covExemptTag') + ': ' + s.exempt))
    sumCard.append(sumHead, bar, chips)
    if (s.staleAnnotations > 0) {
      const staleRow = el('div', 'item-top')
      staleRow.append(el('span', 'badge review', tr('covStale', s.staleAnnotations)))
      const pruneBtn = el('button', 'btn', tr('covPrune'))
      pruneBtn.type = 'button'
      pruneBtn.disabled = state.busy
      pruneBtn.addEventListener('click', () => handleCovPrune())
      staleRow.append(pruneBtn)
      sumCard.append(staleRow)
    }
    list.append(sumCard)

    const q = state.query.trim().toLowerCase()
    const files = cov.files
      .filter((f) => {
        if (q && !f.path.toLowerCase().includes(q)) return false
        if (state.covFilter === 'uncovered') return f.uncovered > 0
        if (state.covFilter === 'needs-human') return f.needsHuman > 0
        if (state.covFilter === 'exempt') return f.exempt > 0
        if (state.covFilter === 'covered') return f.uncovered === 0 && f.needsHuman === 0
        return true
      })
      .sort(
        (a, b) =>
          b.uncovered + b.needsHuman - (a.uncovered + a.needsHuman) ||
          a.coveragePercent - b.coveragePercent ||
          a.path.localeCompare(b.path),
      )

    if (!files.length) {
      list.append(el('div', 'empty', tr('covNoDocs')))
      return
    }
    for (const f of files) {
      const fTone = covTone(f.coveragePercent)
      const item = el('button', 'item-btn' + (state.selectedFile === f.path ? ' selected' : ''))
      item.type = 'button'
      const top = el('div', 'item-top')
      top.append(
        el('span', 'item-title', f.path),
        el('span', 'badge ' + (fTone === 'ok' ? 'ok' : fTone === 'warn' ? 'needs-human' : 'uncovered'), f.coveragePercent + '%'),
      )
      item.append(top)
      const subParts = [tr('covLinkable', f.covered, f.linkable)]
      if (f.uncovered) subParts.push(tr('covUncoveredTag') + ' ' + f.uncovered)
      if (f.needsHuman) subParts.push(tr('covNeedsHumanTag') + ' ' + f.needsHuman)
      if (f.exempt) subParts.push(tr('covExemptTag') + ' ' + f.exempt)
      item.append(el('div', 'item-sub', subParts.join(' · ')))
      const fBar = document.createElement('progress')
      fBar.className = 'cov-progress cov-mini-bar ' + fTone
      fBar.max = 100
      fBar.value = f.coveragePercent
      fBar.setAttribute('aria-hidden', 'true')
      item.append(fBar)
      item.addEventListener('click', () => navigateToCoverageFile(f.path))
      list.append(item)
    }
  } else {
    // Review tab
    if (!d.review.anchors.length && !d.review.links.length) {
      list.append(el('div', 'empty', lang === 'ja' ? '要確認の項目はありません。' : 'No pending review items.'))
      return
    }
    for (const item of d.review.anchors) {
      const a = item.anchor
      const b = el('button', 'item-btn review-item' + (state.selectedAnchorId === a.id ? ' selected' : ''))
      b.type = 'button'
      const top = el('div', 'item-top')
      top.append(el('span', 'badge review', lang === 'ja' ? '位置' : 'anchor'), el('span', 'item-title', a.path + ' · ' + a.label))
      b.append(top)
      if (a.issue) b.append(el('div', 'item-sub', a.issue))
      b.addEventListener('click', () => navigateToAnchor(a.id, true))
      list.append(b)
    }
    for (const item of d.review.links) {
      const { link, source, target } = item
      const b = el('button', 'item-btn review-item' + (state.selectedAnchorId === source.id ? ' selected' : ''))
      b.type = 'button'
      const top = el('div', 'item-top')
      top.append(el('span', 'badge review', link.rel), el('span', 'item-title', source.path.split('/').pop() + ' → ' + target.path.split('/').pop()))
      b.append(top)
      b.append(el('div', 'item-sub', source.label + ' → ' + target.label))
      if (link.note) b.append(el('div', 'item-note', link.note))
      b.addEventListener('click', () => navigateToAnchor(source.id, true))
      list.append(b)
    }
  }
}

function bindingOf(a) {
  if (a.status === 'review' && a.candidates?.length) return a.candidates[0].binding
  return a.binding
}

const decoder = new TextDecoder('utf-8')

async function renderCenter() {
  const headPath = $('#viewerPath')
  const headMeta = $('#viewerMeta')
  const covBtn = $('#btnCovOverlay')
  const body = $('#viewerBody')
  const d = state.data
  if (!d || !state.selectedFile) {
    headPath.textContent = ''
    headMeta.textContent = ''
    covBtn.hidden = true
    body.replaceChildren(el('div', 'empty', tr('selectPrompt')))
    return
  }
  const filePath = state.selectedFile
  const covSummary = covSummaryFor(filePath)
  const activeAnchor = state.selectedAnchorId ? anchorMap().get(state.selectedAnchorId) : null
  headPath.textContent = filePath
  if (covSummary) {
    covBtn.hidden = false
    covBtn.textContent = tr('covOverlay') + ' (' + covSummary.coveragePercent + '%)'
    covBtn.setAttribute('aria-pressed', String(state.covOverlay))
    covBtn.classList.toggle('active-toggle', state.covOverlay)
  } else {
    covBtn.hidden = true
  }

  let raw
  let fileCov = null
  try {
    const needCov = Boolean(covSummary && (state.covOverlay || !state.selectedAnchorId || state.selectedSegmentId))
    const [rawRes, covRes] = await Promise.all([
      loadRawFile(filePath),
      needCov ? loadFileCoverage(filePath) : Promise.resolve(null),
    ])
    raw = rawRes
    fileCov = covRes
  } catch (e) {
    body.replaceChildren(el('div', 'empty', String(e.message || e)))
    return
  }
  // Guard against stale async completion
  if (state.selectedFile !== filePath) return

  const activeSeg =
    state.selectedSegmentId && fileCov?.segments
      ? fileCov.segments.find((s) => s.id === state.selectedSegmentId) ?? null
      : null
  if (activeAnchor) {
    const b = bindingOf(activeAnchor)
    headMeta.textContent =
      b.kind === 'text'
        ? 'UTF-8 [' + b.start + ', ' + b.end + ')'
        : b.kind === 'rect'
          ? 'xywh=' + [b.x, b.y, b.width, b.height].join(',')
          : b.kind
  } else if (activeSeg) {
    headMeta.textContent = 'L' + activeSeg.startLine + ' · ' + activeSeg.status
  } else if (covSummary) {
    headMeta.textContent = tr('covLinkable', covSummary.covered, covSummary.linkable)
  } else {
    headMeta.textContent = ''
  }

  body.replaceChildren()
  const visibleIds = visibleAnchorIds()
  const fileAnchors = d.anchors.filter((a) => a.path === filePath && visibleIds.has(a.id))

  if (raw.kind === 'image') {
    const stage = el('div', 'image-stage')
    const frame = el('div', 'image-frame')
    const img = document.createElement('img')
    img.src = raw.url
    img.alt = filePath
    frame.append(img)
    const rectAnchors = fileAnchors.filter((a) => bindingOf(a).kind === 'rect')
    if (raw.width > 0 && raw.height > 0) {
      for (const a of rectAnchors) {
        const b = bindingOf(a)
        const box = el('button', 'rect-box' + (a.id === state.selectedAnchorId ? ' current' : ''))
        box.type = 'button'
        box.title = a.label + ' (xywh=' + [b.x, b.y, b.width, b.height].join(',') + ')'
        box.style.left = (b.x * 100) / raw.width + '%'
        box.style.top = (b.y * 100) / raw.height + '%'
        box.style.width = (b.width * 100) / raw.width + '%'
        box.style.height = (b.height * 100) / raw.height + '%'
        box.addEventListener('click', () => navigateToAnchor(a.id, true))
        frame.append(box)
      }
    }
    stage.append(frame)
    body.append(stage)
    return
  }

  // Render UTF-8 text lines using exact byte offsets
  const bytes = raw.bytes
  const textAnchors = fileAnchors
    .filter((a) => bindingOf(a).kind === 'text')
    .map((a) => ({ kind: 'anchor', a, start: bindingOf(a).start, end: bindingOf(a).end }))
  const covSegments =
    state.covOverlay && fileCov?.segments
      ? fileCov.segments
          .filter((seg) => seg.status !== 'covered')
          .map((seg) => ({ kind: 'segment', seg, start: seg.startByte, end: seg.endByte }))
      : []
  const allHighlights = [...textAnchors, ...covSegments].sort((x, y) => x.start - y.start || x.end - y.end)

  if (activeAnchor && ['file', 'path', 'directory'].includes(bindingOf(activeAnchor).kind)) {
    const k = bindingOf(activeAnchor).kind
    const banner = el('div', 'card', (k === 'directory' ? 'directory' : tr('fileAnchor')) + ': ' + filePath + (k === 'directory' ? '/' : ''))
    banner.style.margin = '10px 14px 0'
    body.append(banner)
  }

  const pre = el('div', 'code-view')
  let lineStart = 0
  let lineNum = 1
  let activeEl = null

  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] !== 0x0a) continue
    let lineEnd = i
    if (lineEnd > lineStart && bytes[lineEnd - 1] === 0x0d) lineEnd--
    const row = el('div', 'code-line')
    row.append(el('span', 'ln', String(lineNum)))
    const cell = el('span', 'line-text')

    // Collect highlights overlapping [lineStart, lineEnd)
    const overlapping = allHighlights.filter((x) => x.end > lineStart && x.start < lineEnd)
    if (!overlapping.length) {
      cell.textContent = decoder.decode(bytes.subarray(lineStart, lineEnd))
    } else {
      // Non-overlapping greedy render preferring the selected anchor or segment first
      const itemPriority = (x) => {
        if (x.kind === 'anchor' && x.a.id === state.selectedAnchorId) return 0
        if (x.kind === 'segment' && x.seg.id === state.selectedSegmentId) return 0
        if (x.kind === 'segment') return 1
        return 2
      }
      const prioritized = [...overlapping].sort((x, y) => itemPriority(x) - itemPriority(y) || x.start - y.start)
      const chosen = []
      for (const item of prioritized) {
        const s = Math.max(lineStart, item.start)
        const e = Math.min(lineEnd, item.end)
        if (s >= e) continue
        if (chosen.some((c) => s < c.e && e > c.s)) continue
        chosen.push({ s, e, item })
      }
      chosen.sort((x, y) => x.s - y.s)
      let cursor = lineStart
      for (const span of chosen) {
        if (span.s > cursor) cell.append(decoder.decode(bytes.subarray(cursor, span.s)))
        if (span.item.kind === 'anchor') {
          const a = span.item.a
          const btn = el(
            'button',
            'anchor-span' + (a.id === state.selectedAnchorId ? ' current' : '') + (a.status !== 'resolved' ? ' review' : ''),
            decoder.decode(bytes.subarray(span.s, span.e)),
          )
          btn.type = 'button'
          btn.title = a.label
          btn.addEventListener('click', () => navigateToAnchor(a.id, true))
          if (a.id === state.selectedAnchorId) {
            row.classList.add('active-line')
            if (!activeEl) activeEl = row
          }
          cell.append(btn)
        } else {
          const seg = span.item.seg
          const isCur = seg.id === state.selectedSegmentId
          const btn = el(
            'button',
            'seg-span ' + seg.status + (isCur ? ' current' : ''),
            decoder.decode(bytes.subarray(span.s, span.e)),
          )
          btn.type = 'button'
          btn.title = '[' + seg.status + '] ' + (seg.reason || seg.text)
          btn.addEventListener('click', () => {
            state.selectedAnchorId = null
            state.selectedSegmentId = seg.id
            renderCenter()
            renderInspector()
          })
          if (isCur) {
            row.classList.add('active-line')
            if (!activeEl) activeEl = row
          }
          cell.append(btn)
        }
        cursor = span.e
      }
      if (cursor < lineEnd) cell.append(decoder.decode(bytes.subarray(cursor, lineEnd)))
    }

    row.append(cell)
    pre.append(row)
    lineStart = i + 1
    lineNum++
  }

  body.append(pre)
  if (activeEl) {
    activeEl.scrollIntoView({ block: 'center', behavior: 'auto' })
  }
  if (fileCov) renderInspector()
}

async function handleAccept(anchorId, reviewToken, choiceIdx) {
  state.busy = true
  renderTopbar()
  try {
    state.data = await apiPost('/api/accept', { id: anchorId, token: reviewToken, choice: choiceIdx })
    state.fileCovCache.clear()
    showToast(tr('accepted'))
    renderAll()
  } catch (e) {
    showToast(String(e.message || e))
  } finally {
    state.busy = false
    renderTopbar()
  }
}

async function handleDecide(linkId, reviewToken, decision, note) {
  state.busy = true
  renderTopbar()
  try {
    state.data = await apiPost('/api/decide', {
      id: linkId,
      token: reviewToken,
      decision,
      note: note || undefined,
      reviewedBy: 'human',
    })
    state.fileCovCache.clear()
    showToast(decision === 'confirm' ? tr('confirmed') : tr('retired'))
    renderAll()
  } catch (e) {
    showToast(String(e.message || e))
  } finally {
    state.busy = false
    renderTopbar()
  }
}

async function handleCovMark(filePath, seg, status, reason, hint) {
  const cleanReason = (reason || '').trim()
  if (!cleanReason) {
    showToast(tr('covReasonRequired'))
    return
  }
  state.busy = true
  renderTopbar()
  try {
    const res = await apiPost('/api/coverage/mark', {
      path: filePath,
      startByte: seg.startByte,
      endByte: seg.endByte,
      status,
      reason: cleanReason,
      hint: (hint || '').trim() || undefined,
      owner: 'human',
    })
    state.data = res.graph
    state.fileCovCache.clear()
    if (res.fileCoverage) state.fileCovCache.set(filePath, res.fileCoverage)
    showToast(tr('covSaved'))
    renderAll()
  } catch (e) {
    showToast(String(e.message || e))
  } finally {
    state.busy = false
    renderTopbar()
  }
}

async function handleCovClear(filePath, annotationId) {
  state.busy = true
  renderTopbar()
  try {
    const res = await apiPost('/api/coverage/clear', { ids: [annotationId], path: filePath })
    state.data = res.graph
    state.fileCovCache.clear()
    if (res.fileCoverage) state.fileCovCache.set(filePath, res.fileCoverage)
    showToast(tr('covCleared'))
    renderAll()
  } catch (e) {
    showToast(String(e.message || e))
  } finally {
    state.busy = false
    renderTopbar()
  }
}

async function handleCovPrune() {
  state.busy = true
  renderTopbar()
  try {
    const res = await apiPost('/api/coverage/clear', { pruneStale: true, path: state.selectedFile || undefined })
    state.data = res.graph
    state.fileCovCache.clear()
    if (state.selectedFile && res.fileCoverage) state.fileCovCache.set(state.selectedFile, res.fileCoverage)
    showToast(tr('covPruned'))
    renderAll()
  } catch (e) {
    showToast(String(e.message || e))
  } finally {
    state.busy = false
    renderTopbar()
  }
}

function renderCoverageInspector(box, filePath) {
  const fileCov = state.fileCovCache.get(filePath)
  const summary = fileCov || covSummaryFor(filePath)
  if (!summary) {
    box.append(el('div', 'empty', tr('selectPrompt')))
    return
  }

  const tone = covTone(summary.coveragePercent)
  const head = el('div', 'card')
  const top = el('div', 'item-top')
  top.append(
    el('span', 'badge ' + (tone === 'ok' ? 'ok' : tone === 'warn' ? 'needs-human' : 'uncovered'), summary.coveragePercent + '%'),
    el('span', 'item-title', filePath),
  )
  head.append(top)
  const bar = document.createElement('progress')
  bar.className = 'cov-progress ' + tone
  bar.max = 100
  bar.value = summary.coveragePercent
  bar.setAttribute('aria-label', tr('covPill', summary.coveragePercent))
  const chips = el('div', 'cov-chips')
  chips.append(el('span', 'badge ok', tr('covLinkable', summary.covered, summary.linkable)))
  if (summary.uncovered) chips.append(el('span', 'badge uncovered', tr('covUncoveredTag') + ': ' + summary.uncovered))
  if (summary.needsHuman) chips.append(el('span', 'badge needs-human', tr('covNeedsHumanTag') + ': ' + summary.needsHuman))
  if (summary.exempt) chips.append(el('span', 'badge exempt', tr('covExemptTag') + ': ' + summary.exempt))
  head.append(bar, chips)
  box.append(head)

  const segments = fileCov?.segments ?? []
  const selectedSeg = state.selectedSegmentId ? segments.find((s) => s.id === state.selectedSegmentId) : null
  if (selectedSeg) {
    const segCard = el('div', 'card' + (selectedSeg.status === 'needs-human' ? ' warn' : ''))
    const segTop = el('div', 'item-top')
    segTop.append(
      el('span', 'badge ' + (selectedSeg.status === 'covered' ? 'ok' : selectedSeg.status), selectedSeg.status),
      el('span', 'item-title', 'L' + selectedSeg.startLine + ' · ' + selectedSeg.kind),
    )
    segCard.append(segTop, el('div', 'snippet', selectedSeg.exact))
    if (selectedSeg.blockOnlyLinkIds?.length) {
      segCard.append(el('div', 'item-sub', tr('covBlockOnly')))
    }
    if (selectedSeg.reason) {
      segCard.append(el('div', 'item-note', selectedSeg.reason))
    }
    if (selectedSeg.hint) {
      segCard.append(el('div', 'item-sub', 'hint: ' + selectedSeg.hint))
    }
    if (selectedSeg.status !== 'covered') {
      const reasonInput = el('input', 'input')
      reasonInput.type = 'text'
      reasonInput.value = selectedSeg.reason || ''
      reasonInput.placeholder = tr('covReasonPlaceholder')
      reasonInput.setAttribute('aria-label', tr('covReasonPlaceholder'))

      const hintInput = el('input', 'input')
      hintInput.type = 'text'
      hintInput.value = selectedSeg.hint || ''
      hintInput.placeholder = tr('covHintPlaceholder')
      hintInput.setAttribute('aria-label', tr('covHintPlaceholder'))

      const exemptBtn = el('button', 'btn', tr('covMarkExempt'))
      exemptBtn.type = 'button'
      exemptBtn.disabled = state.busy
      exemptBtn.addEventListener('click', () => handleCovMark(filePath, selectedSeg, 'exempt', reasonInput.value, hintInput.value))

      const nhBtn = el('button', 'btn primary', tr('covMarkNeedsHuman'))
      nhBtn.type = 'button'
      nhBtn.disabled = state.busy
      nhBtn.addEventListener('click', () => handleCovMark(filePath, selectedSeg, 'needs-human', reasonInput.value, hintInput.value))

      segCard.append(reasonInput, hintInput)
      const actions = el('div', 'link-actions')
      actions.append(nhBtn, exemptBtn)
      if (selectedSeg.annotationId) {
        const clearBtn = el('button', 'btn danger', tr('covClearAnnotation'))
        clearBtn.type = 'button'
        clearBtn.disabled = state.busy
        clearBtn.addEventListener('click', () => handleCovClear(filePath, selectedSeg.annotationId))
        actions.append(clearBtn)
      }
      segCard.append(actions)
    }
    box.append(segCard)
  }

  const nonCovered = segments.filter((s) => s.status !== 'covered')
  const sec = el('section')
  sec.append(el('h3', 'section-title', tr('covSegmentsTitle') + ' (' + nonCovered.length + '/' + segments.length + ')'))
  if (!segments.length) {
    sec.append(el('div', 'item-sub', '…'))
  } else if (!nonCovered.length) {
    sec.append(el('div', 'item-sub', tr('covAllCoveredMsg')))
  } else {
    for (const seg of nonCovered) {
      const card = el('button', 'item-btn' + (seg.id === state.selectedSegmentId ? ' selected' : ''))
      card.type = 'button'
      const row = el('div', 'item-top')
      row.append(
        el('span', 'badge ' + seg.status, seg.status),
        el('span', 'item-title', 'L' + seg.startLine + ' · ' + seg.text),
      )
      card.append(row)
      if (seg.reason) card.append(el('div', 'item-sub', seg.reason))
      card.addEventListener('click', () => {
        state.covOverlay = true
        state.selectedAnchorId = null
        state.selectedSegmentId = seg.id
        renderCenter()
        renderInspector()
      })
      sec.append(card)
    }
  }
  box.append(sec)
}

function renderInspector() {
  const box = $('#inspector')
  box.replaceChildren()
  const d = state.data
  if (!d) {
    box.append(el('div', 'empty', tr('selectPrompt')))
    return
  }
  if (!state.selectedAnchorId) {
    if (state.selectedFile && covSummaryFor(state.selectedFile)) {
      renderCoverageInspector(box, state.selectedFile)
      return
    }
    box.append(el('div', 'empty', tr('selectPrompt')))
    return
  }
  const byId = anchorMap()
  const a = byId.get(state.selectedAnchorId)
  if (!a) {
    box.append(el('div', 'empty', tr('selectPrompt')))
    return
  }

  // Anchor header card
  const head = el('div', 'card')
  const top = el('div', 'item-top')
  top.append(el('span', 'badge', a.kind), el('span', 'item-title', a.label))
  if (a.status !== 'resolved') top.append(el('span', 'badge review', a.status))
  head.append(top, el('div', 'item-sub', a.path))
  const b = bindingOf(a)
  if (b.kind === 'text') {
    head.append(el('div', 'snippet', b.exact))
  } else if (b.kind === 'rect') {
    head.append(el('div', 'snippet', 'xywh=' + [b.x, b.y, b.width, b.height].join(', ')))
  }
  const anchorCov = covSummaryFor(a.path)
  if (anchorCov) {
    const covAction = el('button', 'btn', tr('covViewFile') + ' (' + anchorCov.coveragePercent + '%)')
    covAction.type = 'button'
    covAction.addEventListener('click', () => navigateToCoverageFile(a.path))
    head.append(covAction)
  }
  box.append(head)

  // Pending anchor location review
  const revAnchor = d.review.anchors.find((x) => x.anchor.id === a.id)
  if (revAnchor) {
    const card = el('div', 'card warn')
    card.append(el('div', 'item-title', tr('pendingAnchor')))
    if (a.issue) card.append(el('div', 'item-sub', a.issue))
    for (const [idx, c] of (a.candidates || []).entries()) {
      const cand = el(
        'div',
        'snippet',
        c.binding.kind === 'text'
          ? c.binding.prefix + '【' + c.binding.exact + '】' + c.binding.suffix
          : c.path
            ? c.path + (c.binding.kind === 'directory' ? '/' : '')
            : JSON.stringify(c.binding),
      )
      const btn = el('button', 'btn primary', tr('acceptCandidate') + ' #' + (idx + 1) + ' (' + c.reason + ')')
      btn.type = 'button'
      btn.disabled = state.busy
      btn.addEventListener('click', () => handleAccept(a.id, revAnchor.token, idx))
      card.append(cand, btn)
    }
    box.append(card)
  }

  // Related links (respecting active owner scope while always showing pending reviews)
  const outgoing = d.links.filter(
    (l) => l.status !== 'retired' && l.source === a.id && (l.status === 'review' || matchesOwnerScope(l)),
  )
  const incoming = d.links.filter(
    (l) => l.status !== 'retired' && l.target === a.id && (l.status === 'review' || matchesOwnerScope(l)),
  )

  const renderLinkSection = (heading, links, dir) => {
    const sec = el('section')
    sec.append(el('h3', 'section-title', heading + ' (' + links.length + ')'))
    if (!links.length) {
      sec.append(el('div', 'item-sub', '—'))
      box.append(sec)
      return
    }
    for (const l of links) {
      const other = byId.get(dir === 'out' ? l.target : l.source)
      if (!other) continue
      const revLink = d.review.links.find((x) => x.link.id === l.id)
      const card = el('div', 'link-card' + (revLink ? '' : ' clickable'))
      const row = el('div', 'item-top')
      row.append(el('span', 'badge rel', l.rel), el('span', 'item-title', other.path + ' · ' + other.label))
      if (l.status === 'review') row.append(el('span', 'badge review', 'review'))
      card.append(row)
      card.append(el('div', 'item-sub', 'owner: ' + l.owner + (l.reviewedBy ? ' · reviewedBy: ' + l.reviewedBy : '')))
      if (l.note) card.append(el('div', 'item-note', l.note))
      if (l.evidence) card.append(el('div', 'item-sub', 'evidence: ' + l.evidence))

      if (!revLink) {
        card.tabIndex = 0
        card.setAttribute('role', 'button')
        card.addEventListener('click', () => navigateToAnchor(other.id, true))
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            navigateToAnchor(other.id, true)
          }
        })
      } else {
        // Review controls for pending durable link
        const jumpBtn = el('button', 'btn', dir === 'out' ? tr('jumpTarget') : tr('jumpSource'))
        jumpBtn.type = 'button'
        jumpBtn.addEventListener('click', () => navigateToAnchor(other.id, true))

        const noteInput = el('input', 'input')
        noteInput.type = 'text'
        noteInput.value = l.note || ''
        noteInput.placeholder = tr('notePlaceholder')
        noteInput.setAttribute('aria-label', tr('notePlaceholder'))

        const canConfirm = revLink.source.status === 'resolved' && revLink.target.status === 'resolved'
        const confirmBtn = el('button', 'btn primary', tr('confirmLink'))
        confirmBtn.type = 'button'
        confirmBtn.disabled = state.busy || !canConfirm
        confirmBtn.addEventListener('click', () => handleDecide(l.id, revLink.token, 'confirm', noteInput.value.trim()))

        const retireBtn = el('button', 'btn danger', tr('retireLink'))
        retireBtn.type = 'button'
        retireBtn.disabled = state.busy
        retireBtn.addEventListener('click', () => handleDecide(l.id, revLink.token, 'retire', noteInput.value.trim()))

        noteInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (e.isComposing || e.keyCode === 229) return
            if (canConfirm && !state.busy) handleDecide(l.id, revLink.token, 'confirm', noteInput.value.trim())
          }
        })

        if (!canConfirm) card.append(el('div', 'item-sub', tr('resolveAnchorFirst')))
        card.append(noteInput)
        const actions = el('div', 'link-actions')
        actions.append(confirmBtn, retireBtn, jumpBtn)
        card.append(actions)

        if (revLink.siblings?.length) {
          const sibTitle = el('div', 'item-sub', tr('siblings') + ':')
          card.append(sibTitle)
          for (const sib of revLink.siblings) {
            const sb = el('button', 'btn', sib.peer.path + ' · ' + sib.peer.label + ' [' + sib.link.rel + ']')
            sb.type = 'button'
            sb.addEventListener('click', () => navigateToAnchor(sib.peer.id, true))
            card.append(sb)
          }
        }
      }
      sec.append(card)
    }
    box.append(sec)
  }

  renderLinkSection(tr('outgoing'), outgoing, 'out')
  renderLinkSection(tr('incoming'), incoming, 'in')
}

function renderAll() {
  renderTopbar()
  renderBreadcrumbs()
  renderLeft()
  renderCenter()
  renderInspector()
}

async function init() {
  const tabDefs = [
    ['#tabLinks', 'links'],
    ['#tabFiles', 'files'],
    ['#tabReview', 'review'],
    ['#tabCoverage', 'coverage'],
  ]
  const selectTab = (name) => {
    state.tab = name
    renderLeft()
  }
  for (const [sel, name] of tabDefs) {
    $(sel).addEventListener('click', () => selectTab(name))
  }
  const tablist = $('.tabs')
  if (tablist) {
    tablist.addEventListener('keydown', (e) => {
      const tabs = tabDefs.map(([sel]) => $(sel))
      const curIdx = tabs.indexOf(document.activeElement)
      if (curIdx < 0) return
      let nextIdx = -1
      if (e.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length
      else if (e.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length
      else if (e.key === 'Home') nextIdx = 0
      else if (e.key === 'End') nextIdx = tabs.length - 1
      if (nextIdx >= 0) {
        e.preventDefault()
        tabs[nextIdx].focus()
        selectTab(tabDefs[nextIdx][1])
      }
    })
  }
  $('#btnCovOverlay').addEventListener('click', () => {
    state.covOverlay = !state.covOverlay
    renderCenter()
  })
  $('#searchInput').addEventListener('input', (e) => { state.query = e.target.value; renderLeft() })
  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.isComposing || e.keyCode === 229) return
      const first = $('#leftList .item-btn')
      if (first) first.click()
    }
  })
  $('#relFilter').addEventListener('change', (e) => { state.rel = e.target.value; renderLeft() })
  $('#ownerFilter').addEventListener('change', (e) => { state.owner = e.target.value; renderAll() })
  $('#statusFilter').addEventListener('change', (e) => { state.status = e.target.value; renderAll() })
  $('#covFilter').addEventListener('change', (e) => { state.covFilter = e.target.value; renderLeft() })

  const goBack = () => {
    if (state.historyIdx > 0) window.history.back()
  }
  const goForward = () => {
    if (state.historyIdx >= 0 && state.historyIdx < state.history.length - 1) window.history.forward()
  }

  $('#btnBack').addEventListener('click', goBack)
  $('#btnFwd').addEventListener('click', goForward)

  window.addEventListener('popstate', (e) => {
    if (!state.data) return
    const st = e.state
    if (st && st.kankeiNav && st.sessionId === navSessionId) {
      if (typeof st.idx === 'number' && st.idx >= 0 && st.idx < state.history.length) {
        state.historyIdx = st.idx
      }
      if (st.anchorId && anchorMap().has(st.anchorId)) {
        navigateToAnchor(st.anchorId, 'none')
        return
      }
      if (st.file) {
        applyNavigation({ anchorId: null, file: st.file }, 'none')
        return
      }
    }
    const params = new URLSearchParams(window.location.search)
    const anchorParam = st?.kankeiNav ? st.anchorId : params.get('anchor')
    const fileParam = st?.kankeiNav ? st.file : params.get('file')
    if (anchorParam && anchorMap().has(anchorParam)) {
      navigateToAnchor(anchorParam, 'none')
    } else if (fileParam) {
      navigateToFile(fileParam, 'none')
    } else {
      applyNavigation({ anchorId: null, file: null }, 'none')
    }
  })

  const isEditableTarget = (target) => {
    if (!target || typeof target.tagName !== 'string') return false
    if (target.isContentEditable) return true
    return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'
  }

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || isEditableTarget(e.target)) return
    const wantBack =
      (isMac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === '[') ||
      (!isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowLeft')
    if (wantBack) {
      if (state.historyIdx > 0) {
        e.preventDefault()
        goBack()
      }
      return
    }
    const wantFwd =
      (isMac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ']') ||
      (!isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowRight')
    if (wantFwd) {
      if (state.historyIdx >= 0 && state.historyIdx < state.history.length - 1) {
        e.preventDefault()
        goForward()
      }
    }
  })

  $('#btnLang').addEventListener('click', () => {
    lang = lang === 'ja' ? 'en' : 'ja'
    renderAll()
  })
  $('#btnReindex').addEventListener('click', async () => {
    state.busy = true
    renderTopbar()
    try {
      state.data = await apiPost('/api/index', {})
      state.fileCache.clear()
      state.fileCovCache.clear()
      showToast(tr('reindexed'))
      renderAll()
    } catch (e) {
      showToast(String(e.message || e))
    } finally {
      state.busy = false
      renderTopbar()
    }
  })

  try {
    state.data = await apiGet('/api/graph')
    const params = new URLSearchParams(window.location.search)
    const initialAnchor = params.get('anchor')
    const initialFile = params.get('file')
    if (initialAnchor && anchorMap().has(initialAnchor)) {
      navigateToAnchor(initialAnchor, 'replace')
    } else if (initialFile && (state.data.resources ?? []).some((r) => r.path === initialFile)) {
      navigateToFile(initialFile, 'replace')
    } else if (state.data.review.anchors.length || state.data.review.links.length) {
      const first = state.data.review.anchors[0]?.anchor.id || state.data.review.links[0]?.source.id
      if (first) navigateToAnchor(first, 'replace')
      else renderAll()
    } else {
      const firstLink = filteredLinks()[0] || state.data.links[0]
      if (firstLink) navigateToAnchor(firstLink.source, 'replace')
      else renderAll()
    }
  } catch (e) {
    showToast(String(e.message || e))
  }
}

init()
`

function renderIndexHtml(token: string) {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="kankei-token" content="${token}">
  <title>Kankei — Link Explorer</title>
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="brand-dot" aria-hidden="true"></span>
        <span>Kankei</span>
        <span class="ws-name" id="wsName"></span>
      </div>
      <div class="stats" id="statsBox"></div>
      <div class="nav-controls">
        <button type="button" class="btn" id="btnBack" disabled>← Back</button>
        <button type="button" class="btn" id="btnFwd" disabled>Forward →</button>
        <button type="button" class="btn" id="btnReindex">Re-index</button>
        <button type="button" class="btn" id="btnLang">EN</button>
      </div>
    </header>
    <div class="panes">
      <aside class="pane left-pane" aria-label="Links and Files">
        <div class="tabs" role="tablist" aria-label="Explorer views">
          <button type="button" class="tab" id="tabLinks" role="tab" aria-selected="true">Links</button>
          <button type="button" class="tab" id="tabFiles" role="tab" aria-selected="false">Files</button>
          <button type="button" class="tab" id="tabReview" role="tab" aria-selected="false">Review</button>
          <button type="button" class="tab" id="tabCoverage" role="tab" aria-selected="false">Coverage</button>
        </div>
        <div class="filters">
          <label for="searchInput" class="visually-hidden">Search</label>
          <input id="searchInput" class="input" type="search" autocomplete="off">
          <div class="filter-row" id="linkFilterRow">
            <select id="relFilter" class="select" aria-label="Relation filter"><option value="">All relations</option></select>
            <select id="ownerFilter" class="select" aria-label="Owner filter">
              <option value="focus" selected>Docs &amp; curated (no LSP/syntax)</option>
              <option value="curated">Curated (human/agent)</option>
              <option value="code">Code-to-code (LSP/syntax)</option>
              <option value="all">All owners (incl. LSP/syntax)</option>
            </select>
            <select id="statusFilter" class="select" aria-label="Status filter">
              <option value="non-retired">Active + Review</option>
              <option value="all">All statuses</option>
            </select>
          </div>
          <div class="filter-row" id="covFilterRow" style="display:none">
            <select id="covFilter" class="select" aria-label="Coverage filter">
              <option value="all" selected>All documents</option>
              <option value="uncovered">Has uncovered</option>
              <option value="needs-human">Needs human</option>
              <option value="exempt">Has exempt</option>
              <option value="covered">100% covered</option>
            </select>
          </div>
        </div>
        <div class="scroll"><div class="list" id="leftList"></div></div>
      </aside>
      <main class="pane center-pane">
        <div class="breadcrumbs" id="breadcrumbs" style="display:none"></div>
        <div class="viewer-header">
          <span class="viewer-path" id="viewerPath"></span>
          <div class="viewer-tools">
            <button type="button" class="btn" id="btnCovOverlay" aria-pressed="false" hidden>Coverage overlay</button>
            <span class="viewer-meta" id="viewerMeta"></span>
          </div>
        </div>
        <div class="scroll" id="viewerBody"></div>
      </main>
      <aside class="pane right-pane" aria-label="Inspector">
        <div class="scroll"><div class="inspector" id="inspector"></div></div>
      </aside>
    </div>
  </div>
  <div class="toast hidden" id="toast" role="status" aria-live="polite"></div>
  <script src="/app.js"></script>
</body>
</html>
`
}

export async function startWebServer(ws: Workspace, options: WebServerOptions = {}): Promise<RunningWebServer> {
  const host = options.host ?? '127.0.0.1'
  const requestedPort = options.port ?? 4321
  const token = randomBytes(24).toString('hex')
  const indexHtml = renderIndexHtml(token)

  // Ensure initial index exists
  await loadGraph(ws)

  const requireToken = (req: http.IncomingMessage) => {
    const sent = req.headers['x-kankei-token']
    if (typeof sent !== 'string' || sent !== token) fail('forbidden', 'Missing or invalid session token')
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET'
      const parsed = new URL(req.url ?? '/', `http://${host}`)
      const pathname = parsed.pathname

      if (method === 'GET' && pathname === '/') {
        return sendText(res, 200, 'text/html; charset=utf-8', indexHtml, {
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'",
        })
      }
      if (method === 'GET' && pathname === '/app.css') {
        return sendText(res, 200, 'text/css; charset=utf-8', APP_CSS)
      }
      if (method === 'GET' && pathname === '/app.js') {
        return sendText(res, 200, 'application/javascript; charset=utf-8', APP_JS)
      }
      if (method === 'GET' && pathname === '/api/graph') {
        const g = await loadGraph(ws)
        return sendJson(res, 200, buildPayload(ws, g))
      }
      if (method === 'GET' && pathname === '/api/coverage') {
        const g = await loadGraph(ws)
        const rel = parsed.searchParams.get('path') ?? undefined
        if (rel) assertPath(rel)
        const granParam = parsed.searchParams.get('granularity')
        const granularity: CoverageGranularity = granParam === 'block' ? 'block' : 'segment'
        const statusParam = parsed.searchParams.get('status')
        const status: CoverageUnitStatus | 'all' =
          statusParam === 'covered' ||
          statusParam === 'uncovered' ||
          statusParam === 'needs-human' ||
          statusParam === 'exempt'
            ? statusParam
            : 'all'
        const report = computeCoverage(ws, g, {
          path: rel,
          granularity,
          status,
          includeSegments: Boolean(rel) || parsed.searchParams.get('segments') === 'true',
        })
        return sendJson(res, 200, report)
      }
      if (method === 'GET' && pathname.startsWith('/raw/')) {
        const rel = decodeRawPath(pathname)
        if (ws.statKind(rel) === 'directory') {
          const dirFull = ws.absolute(rel)
          const entries = fs
            .readdirSync(dirFull, { withFileTypes: true })
            .filter((e) => !excluded.has(e.name) && !e.isSymbolicLink())
            .sort((a, b) => (a.name < b.name ? -1 : 1))
            .map((e) => e.name + (e.isDirectory() ? '/' : ''))
          const listing = Buffer.from(entries.length ? entries.join('\n') + '\n' : '(empty directory)\n', 'utf8')
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': String(listing.length),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'X-Frame-Options': 'DENY',
          })
          res.end(listing)
          return
        }
        const doc = ws.read(rel)
        const img = inspectImage(doc.data)
        if (img) {
          res.writeHead(200, {
            'Content-Type': img.mime,
            'Content-Length': String(doc.data.length),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Image-Width': String(img.width),
            'X-Image-Height': String(img.height),
            'Referrer-Policy': 'no-referrer',
            'X-Frame-Options': 'DENY',
          })
          res.end(doc.data)
          return
        }
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': String(doc.data.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'X-Frame-Options': 'DENY',
        })
        res.end(doc.data)
        return
      }
      if (method === 'POST' && pathname === '/api/index') {
        requireToken(req)
        const g = await indexWorkspace(ws)
        return sendJson(res, 200, buildPayload(ws, g))
      }
      if (method === 'POST' && pathname === '/api/coverage/mark') {
        requireToken(req)
        const body = await readJsonBody(req)
        const rel = typeof body.path === 'string' ? body.path : fail('badParams', 'Expected path')
        assertPath(rel)
        const startByte = typeof body.startByte === 'number' ? body.startByte : fail('badParams', 'Expected startByte')
        const endByte = typeof body.endByte === 'number' ? body.endByte : fail('badParams', 'Expected endByte')
        const status =
          body.status === 'exempt' || body.status === 'needs-human'
            ? body.status
            : fail('badChoice', 'Expected exempt or needs-human')
        const reason = typeof body.reason === 'string' ? body.reason : fail('badParams', 'Expected reason')
        const hint = typeof body.hint === 'string' ? body.hint : undefined
        const owner = body.owner === 'agent' ? 'agent' : 'human'
        const doc = ws.read(rel)
        if (!Number.isInteger(startByte) || !Number.isInteger(endByte) || startByte < 0 || endByte <= startByte || endByte > doc.data.length) {
          fail('badParams', 'Invalid UTF-8 byte span')
        }
        const binding = doc.bind({ kind: 'text', start: startByte, end: endByte }) as TextBinding
        upsertCoverageAnnotations(ws, [{ path: rel, binding, status, reason, hint, owner }])
        const g = await loadGraph(ws)
        const fileCoverage = computeCoverage(ws, g, { path: rel, includeSegments: true }).files[0] ?? null
        return sendJson(res, 200, { graph: buildPayload(ws, g), fileCoverage })
      }
      if (method === 'POST' && pathname === '/api/coverage/clear') {
        requireToken(req)
        const body = await readJsonBody(req)
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === 'string') : undefined
        const pruneStale = Boolean(body.pruneStale)
        const rel = typeof body.path === 'string' && body.path ? body.path : undefined
        if (rel) assertPath(rel)
        const g = await loadGraph(ws)
        clearCoverageAnnotations(ws, g, { ids, pruneStale })
        const fileCoverage = rel ? computeCoverage(ws, g, { path: rel, includeSegments: true }).files[0] ?? null : null
        return sendJson(res, 200, { graph: buildPayload(ws, g), fileCoverage })
      }
      if (method === 'POST' && pathname === '/api/accept') {
        requireToken(req)
        const body = await readJsonBody(req)
        const id = typeof body.id === 'string' ? body.id : fail('badParams', 'Expected anchor id')
        const revToken = typeof body.token === 'string' ? body.token : fail('badParams', 'Expected review token')
        const choice = typeof body.choice === 'number' ? body.choice : fail('badParams', 'Expected candidate index')
        await ws.update((g) => accept(ws, g, id, revToken, choice))
        const updated = ws.load()
        writeLinkbase(ws, updated)
        return sendJson(res, 200, buildPayload(ws, updated))
      }
      if (method === 'POST' && pathname === '/api/decide') {
        requireToken(req)
        const body = await readJsonBody(req)
        const id = typeof body.id === 'string' ? body.id : fail('badParams', 'Expected link id')
        const revToken = typeof body.token === 'string' ? body.token : fail('badParams', 'Expected review token')
        const decision =
          body.decision === 'confirm' || body.decision === 'retire'
            ? body.decision
            : fail('badChoice', 'Expected confirm or retire')
        const note = typeof body.note === 'string' ? body.note : undefined
        const reviewedBy = typeof body.reviewedBy === 'string' ? body.reviewedBy : 'human'
        await ws.update((g) => decide(ws, g, id, revToken, decision, { note, reviewedBy }))
        const updated = ws.load()
        writeLinkbase(ws, updated)
        return sendJson(res, 200, buildPayload(ws, updated))
      }

      return sendJson(res, 404, { code: 'notFound', message: 'Not found' })
    } catch (e) {
      const err = e as { code?: string; message?: string }
      const status =
        err.code === 'forbidden'
          ? 403
          : err.code === 'notFound' || err.code === 'ENOENT'
            ? 404
            : err.code === 'unsafePath' || err.code === 'badParams' || err.code === 'badChoice' || err.code === 'badState'
              ? 400
              : err.code === 'revisionMismatch' || err.code === 'busy'
                ? 409
                : 500
      return sendJson(res, status, { code: err.code ?? 'error', message: err.message ?? String(e) })
    }
  })

  const listenOn = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListen)
        reject(err)
      }
      const onListen = () => {
        server.off('error', onError)
        const addr = server.address()
        resolve(typeof addr === 'object' && addr ? addr.port : port)
      }
      server.once('error', onError)
      server.once('listening', onListen)
      server.listen(port, host)
    })

  let actualPort: number
  try {
    actualPort = await listenOn(requestedPort)
  } catch (e) {
    if (options.port === undefined && (e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      actualPort = await listenOn(0)
    } else {
      throw e
    }
  }

  const url = `http://${host}:${actualPort}`
  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })

  return { server, url, host, port: actualPort, token, close }
}
