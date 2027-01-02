import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  Anchor,
  Graph,
  TextBinding,
  durable,
  fail,
  hash,
  shortLabel,
} from './model'
import { Document } from './document'
import { Workspace, assertPath, normalizePath } from './storage'
import { isHtmlFile, isJsxFile, isWebPageFile } from './webpage'
import {
  CustomLanguageConfig,
  isCodeExtension,
  isCustomManifestFile,
  isTestPath,
} from './languages'

export const COVERAGE_FILE = 'coverage.json'
export const COVERAGE_VERSION = '0.1'

export type CoverageMode = 'dense' | 'standard'
export type CoverageGranularity = 'segment' | 'block'
export type CoverageUnitStatus = 'covered' | 'uncovered' | 'needs-human' | 'exempt'
export type CoverageAnnotationStatus = 'exempt' | 'needs-human'

export type CoverageAnnotation = {
  id: string
  path: string
  status: CoverageAnnotationStatus
  reason: string
  hint?: string
  owner: 'agent' | 'human'
  binding: TextBinding
  updatedAt?: string
}

export type CoverageStore = {
  kankeiCoverage: typeof COVERAGE_VERSION
  mode?: CoverageMode
  annotations: CoverageAnnotation[]
}

export type SegmentKind = 'sentence' | 'list-item' | 'table-row' | 'web-text'

export type CoverageSegment = {
  id: string
  path: string
  index: number
  kind: SegmentKind
  start: number
  end: number
  startByte: number
  endByte: number
  startLine: number
  endLine: number
  exact: string
  text: string
  locator: string
  textHash: string
}

export type EvaluatedSegment = CoverageSegment & {
  status: CoverageUnitStatus
  linkIds: string[]
  blockOnlyLinkIds?: string[]
  annotationId?: string
  reason?: string
  hint?: string
}

export type StaleAnnotation = {
  id: string
  path: string
  status: CoverageAnnotationStatus
  reason: string
  exact: string
  issue: string
}

export type FileCoverageSummary = {
  path: string
  total: number
  linkable: number
  covered: number
  uncovered: number
  needsHuman: number
  exempt: number
  coveragePercent: number
  segments?: EvaluatedSegment[]
}

export type CoverageAuditKind =
  | 'missing-explicit-ref'
  | 'partial-span-only'
  | 'multi-claim-single-target'
  | 'normative-exempt'

export type CoverageAuditSeverity = 'warning' | 'info'

export type CoverageAuditFinding = {
  kind: CoverageAuditKind
  severity: CoverageAuditSeverity
  path: string
  startLine: number
  endLine: number
  locator: string
  text: string
  message: string
  missingRefs?: string[]
  linkIds?: string[]
  annotationId?: string
  reason?: string
}

export type CoverageAuditUnlinkedFiles = {
  docs: string[]
  tests: string[]
  configs: string[]
  sources: string[]
}

export type CoverageAuditReport = {
  summary: {
    totalFindings: number
    warnings: number
    infos: number
    missingExplicitRefs: number
    partialSpanOnly: number
    multiClaimSingleTarget: number
    normativeExempt: number
    unlinkedFiles: number
  }
  findings: CoverageAuditFinding[]
  unlinkedFiles: CoverageAuditUnlinkedFiles
}

export type CoverageReport = {
  mode: CoverageMode
  granularity: CoverageGranularity
  summary: {
    files: number
    total: number
    linkable: number
    covered: number
    uncovered: number
    needsHuman: number
    exempt: number
    coveragePercent: number
    staleAnnotations: number
  }
  files: FileCoverageSummary[]
  staleAnnotations: StaleAnnotation[]
  audit?: CoverageAuditReport
}

const PROSE_EXT_RE = /\.(?:md|markdown|mdx|rst|adoc|asciidoc|txt)$/i
const TEST_FILE_RE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[^./]+$/i
const TEST_HELPER_RE = /(?:^|\/)(?:test|tests|__tests__)\/(?:helpers?|utils?|fixtures?|mocks?|setup)\.[^./]+$/i
const EXCLUDED_DOC_RE =
  /(?:^|\/)(?:licenses\/|license(?:\.[^./]+)?$|third-party-notices(?:\.[^./]+)?$|changelog(?:\.[^./]+)?$)/i
const ARCHIVE_DOC_RE = /(?:^|\/)(?:history|archive|archived)\//i

export function isCoverageDocument(rel: string, explicit = false): boolean {
  const norm = normalizePath(rel).replace(/\\/g, '/')
  const isProse = PROSE_EXT_RE.test(norm)
  const isWeb = isWebPageFile(norm)
  if (!isProse && !isWeb) return false
  if (explicit) return true
  if (EXCLUDED_DOC_RE.test(norm)) return false
  if (isWeb && TEST_FILE_RE.test(norm)) return false
  return true
}

export function isTestCandidateFile(rel: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const norm = normalizePath(rel).replace(/\\/g, '/')
  const lower = norm.toLowerCase()
  if (!isCodeExtension(norm, customLanguages) || lower.endsWith('.d.ts')) return false
  if (TEST_HELPER_RE.test(lower)) return false
  return isTestPath(norm, customLanguages)
}

export function isHighSignalConfigFile(rel: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const norm = normalizePath(rel).replace(/\\/g, '/')
  const lower = norm.toLowerCase()
  const base = path.posix.basename(lower)
  if (
    base === 'package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base === '.gitignore' ||
    base === '.prettierrc' ||
    base === '.gitattributes' ||
    base === '.editorconfig' ||
    base === '.npmrc' ||
    lower.startsWith('badges/')
  ) {
    return false
  }
  if (isCustomManifestFile(norm, customLanguages)) return true
  if (
    base === '.kankeiignore' ||
    base === 'kankei.config.json' ||
    base === 'action.yml' ||
    base === 'action.yaml' ||
    base === 'package.json' ||
    base === 'cargo.toml' ||
    base === 'pyproject.toml' ||
    base === 'go.mod' ||
    base === '.vscodeignore' ||
    /^tsconfig(?:\.[^./]+)?\.json$/.test(base) ||
    /^package\.nls(?:\.[^./]+)?\.json$/.test(base)
  ) {
    return true
  }
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(lower)) return true
  if (/^(?:schema|schemas)\/[^/]+\.json$/.test(lower)) return true
  if (
    /^(?:plugin|\.claude-plugin|\.agents\/plugins)\/(?:.+\/)?(?:plugin|marketplace|gemini-extension|hooks|mcp|mcp_config)\.json$/.test(
      lower,
    )
  ) {
    return true
  }
  return false
}

export function isHighSignalSourceFile(rel: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const norm = normalizePath(rel).replace(/\\/g, '/')
  const lower = norm.toLowerCase()
  if (!isCodeExtension(norm, customLanguages) || lower.endsWith('.d.ts')) return false
  if (isTestCandidateFile(norm, customLanguages) || TEST_HELPER_RE.test(lower)) return false
  return true
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function annotationSortKey(a: CoverageAnnotation) {
  return [a.path, String(a.binding.start).padStart(12, '0'), a.id].join('\0')
}

export function emptyCoverageStore(mode?: CoverageMode): CoverageStore {
  return {
    kankeiCoverage: COVERAGE_VERSION,
    ...(mode ? { mode } : {}),
    annotations: [],
  }
}

export function coverageFilePath(ws: Workspace): string {
  return path.join(ws.dir, COVERAGE_FILE)
}

export function loadCoverageStore(ws: Workspace): CoverageStore {
  const file = coverageFilePath(ws)
  if (!fs.existsSync(file)) return emptyCoverageStore()
  const st = fs.lstatSync(file)
  if (st.isSymbolicLink() || !st.isFile()) fail('unsafePath', '.kankei/coverage.json must be a regular file')
  let parsed: any
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e: any) {
    fail('invalidGraph', 'Invalid .kankei/coverage.json: ' + (e?.message ?? 'parse error'))
  }
  if (!parsed || typeof parsed !== 'object' || parsed.kankeiCoverage !== COVERAGE_VERSION) {
    fail('invalidGraph', 'Unsupported .kankei/coverage.json format')
  }
  const mode: CoverageMode | undefined =
    parsed.mode === 'dense' || parsed.mode === 'standard' ? parsed.mode : undefined
  const annotations: CoverageAnnotation[] = []
  if (Array.isArray(parsed.annotations)) {
    for (const raw of parsed.annotations) {
      if (!raw || typeof raw !== 'object') continue
      if (typeof raw.id !== 'string' || typeof raw.path !== 'string') continue
      if (raw.status !== 'exempt' && raw.status !== 'needs-human') continue
      if (typeof raw.reason !== 'string' || !raw.binding || raw.binding.kind !== 'text') continue
      assertPath(raw.path)
      annotations.push({
        id: raw.id,
        path: normalizePath(raw.path),
        status: raw.status,
        reason: raw.reason,
        ...(typeof raw.hint === 'string' && raw.hint.trim() ? { hint: raw.hint.trim() } : {}),
        owner: raw.owner === 'human' ? 'human' : 'agent',
        binding: raw.binding as TextBinding,
        ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
      })
    }
  }
  return {
    kankeiCoverage: COVERAGE_VERSION,
    ...(mode ? { mode } : {}),
    annotations,
  }
}

export function writeCoverageStore(ws: Workspace, store: CoverageStore): void {
  const file = coverageFilePath(ws)
  const sorted: CoverageStore = {
    kankeiCoverage: COVERAGE_VERSION,
    ...(store.mode ? { mode: store.mode } : {}),
    annotations: [...store.annotations].sort((a, b) => compareText(annotationSortKey(a), annotationSortKey(b))),
  }
  fs.mkdirSync(ws.dir, { recursive: true })
  const tmpDir = ws.ensureCacheDir()
  const tmp = path.join(tmpDir, '.' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2) + '\n', { mode: 0o644, flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {}
  }
}

export function initDenseCoverageStore(ws: Workspace): { created: boolean; file: string; mode: CoverageMode } {
  const file = coverageFilePath(ws)
  const existed = fs.existsSync(file)
  const store = existed ? loadCoverageStore(ws) : emptyCoverageStore('dense')
  store.mode = 'dense'
  writeCoverageStore(ws, store)
  return { created: !existed, file, mode: 'dense' }
}

// ---------------------------------------------------------------------------
// Sentence extraction
// ---------------------------------------------------------------------------

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' })

function maskSameLength(raw: string): string {
  // Replace spans that contain periods/punctuation that should NOT split sentences
  // with 'a' characters of identical UTF-16 length so segment offsets map 1:1.
  let masked = raw
  const maskMatch = (m: string) => 'a'.repeat(m.length)
  // Inline code spans (`...`)
  masked = masked.replace(/`[^`\n]+`/g, maskMatch)
  // Markdown link destinations: [text](url) -> keep text visible, mask (url)
  masked = masked.replace(/\]\(([^)\n]+)\)/g, (_m, inner: string) => '](' + 'a'.repeat(inner.length) + ')')
  // Bare URLs
  masked = masked.replace(/https?:\/\/[^\s)<>]+/g, maskMatch)
  // Version numbers and decimals (e.g. 0.5.0, v1.2, 3.14)
  masked = masked.replace(/\bv?\d+(?:\.\d+)+/gi, maskMatch)
  // Common abbreviations with periods
  masked = masked.replace(/\b(?:e\.g|i\.e|etc|vs|cf|fig|no|dr|mr|mrs|ms|st|jr|sr|prof|inc|ltd)\./gi, maskMatch)
  // File extensions and dotted identifiers (e.g. links.json, src/foo.ts, package.json)
  masked = masked.replace(/\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g, maskMatch)
  return masked
}

function normalizeSentenceText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:)\]}])/g, '$1')
    .trim()
}

function hasMeaningfulProse(text: string): boolean {
  const cleaned = text.replace(/[`*_~#>|[\](){}<>.,:;!?'"/\\\-–—=+@$%^&0-9\s]/g, '')
  return cleaned.length >= 2
}

function buildLocator(doc: Document, startByte: number, endByte: number, exact: string): string {
  if (!exact.includes('\n') && exact.length <= 120) {
    const first = doc.text.indexOf(exact)
    if (first >= 0 && doc.text.indexOf(exact, first + 1) < 0) {
      return `${doc.path}::${exact}`
    }
  }
  return `${doc.path}::bytes=${startByte},${endByte}`
}

function pushUnit(
  doc: Document,
  units: CoverageSegment[],
  kind: SegmentKind,
  rawStart: number,
  rawEnd: number,
) {
  let s = doc.text.slice(rawStart, rawEnd)
  const lead = s.length - s.trimStart().length
  const start = rawStart + lead
  s = s.trim()
  if (!s) return
  const end = start + s.length
  const plain = normalizeSentenceText(s)
  if (!hasMeaningfulProse(plain)) return
  const startByte = doc.byte(start)
  const endByte = doc.byte(end)
  if (endByte <= startByte || endByte - startByte > 16384) return
  const index = units.length
  const id = 's_' + hash(`${doc.path}\0${startByte}\0${endByte}`).slice(7, 19)
  units.push({
    id,
    path: doc.path,
    index,
    kind,
    start,
    end,
    startByte,
    endByte,
    startLine: doc.lineAt(start) + 1,
    endLine: doc.lineAt(Math.max(start, end - 1)) + 1,
    exact: s,
    text: shortLabel(plain),
    locator: buildLocator(doc, startByte, endByte, s),
    textHash: hash(s.replace(/\r\n/g, '\n').trim()),
  })
}

function splitAndPushSentences(
  doc: Document,
  units: CoverageSegment[],
  kind: SegmentKind,
  blockStart: number,
  blockEnd: number,
) {
  const raw = doc.text.slice(blockStart, blockEnd)
  if (!raw.trim()) return
  const masked = maskSameLength(raw)
  for (const seg of sentenceSegmenter.segment(masked)) {
    const segStart = blockStart + seg.index
    const segEnd = segStart + seg.segment.length
    pushUnit(doc, units, kind, segStart, segEnd)
  }
}

function detectFrontmatterEnd(doc: Document): number {
  if (doc.lines.length < 2) return -1
  const first = doc.text.slice(doc.lineRange(0).start, doc.lineRange(0).end).trim()
  if (first !== '---' && first !== '+++') return -1
  const maxScan = Math.min(doc.lines.length - 1, 200)
  for (let i = 1; i <= maxScan; i++) {
    const line = doc.text.slice(doc.lineRange(i).start, doc.lineRange(i).end).trim()
    if ((first === '---' && (line === '---' || line === '...')) || (first === '+++' && line === '+++')) {
      return i
    }
  }
  return -1
}

const MD_HEADING_RE = /^\s*#{1,6}\s+/
const MD_HR_RE = /^\s*(?:[-*_]\s*){3,}$/
const MD_FENCE_RE = /^\s*(```|~~~)/
const MD_LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/
const MD_TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/
const MD_TABLE_ROW_RE = /^\s*\|.+\|\s*$/
const MD_ALERT_RE = /^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i
const MD_IMAGE_ONLY_RE = /^\s*(?:\[?!\[[^\]]*\]\([^)]*\)\]?(?:\([^)]*\))?\s*)+$/
const ADOC_HEADING_RE = /^={1,6}\s+/
const RST_ADORNMENT_RE = /^([=\-~^"'#*+`:.!$&(),/;<>?@[\\\]_{|}])\1{2,}\s*$/

function extractMarkdownSentences(doc: Document): CoverageSegment[] {
  const units: CoverageSegment[] = []
  const lineCount = doc.lines.length
  const frontmatterEnd = detectFrontmatterEnd(doc)
  let inFence: string | null = null
  let inHtmlComment = false
  let pStart = -1
  let pEnd = -1

  const flushPara = () => {
    if (pStart >= 0 && pEnd > pStart) {
      splitAndPushSentences(doc, units, 'sentence', pStart, pEnd)
    }
    pStart = -1
    pEnd = -1
  }

  for (let i = frontmatterEnd + 1; i < lineCount; i++) {
    const r = doc.lineRange(i)
    const raw = doc.text.slice(r.start, r.end)
    const trimmed = raw.trim()

    if (inHtmlComment) {
      if (trimmed.includes('-->')) inHtmlComment = false
      continue
    }
    if (trimmed.startsWith('<!--')) {
      flushPara()
      if (!trimmed.includes('-->')) inHtmlComment = true
      continue
    }

    const fence = MD_FENCE_RE.exec(raw)
    if (fence) {
      flushPara()
      if (!inFence) inFence = fence[1]
      else if (trimmed.startsWith(inFence)) inFence = null
      continue
    }
    if (inFence) continue

    if (!trimmed || MD_HEADING_RE.test(raw) || MD_HR_RE.test(raw) || MD_ALERT_RE.test(raw) || MD_IMAGE_ONLY_RE.test(raw)) {
      flushPara()
      continue
    }

    // Setext heading (next line is === or ---)
    if (i + 1 < lineCount) {
      const nextR = doc.lineRange(i + 1)
      const nextTrim = doc.text.slice(nextR.start, nextR.end).trim()
      if (/^(?:={3,}|-{3,})$/.test(nextTrim) && !MD_TABLE_ROW_RE.test(raw)) {
        flushPara()
        i++
        continue
      }
    }

    // Markdown table: skip header + separator, emit each data row as a unit
    if (MD_TABLE_ROW_RE.test(raw) && i + 1 < lineCount) {
      const nextR = doc.lineRange(i + 1)
      const nextRaw = doc.text.slice(nextR.start, nextR.end)
      if (MD_TABLE_SEP_RE.test(nextRaw)) {
        flushPara()
        i += 2
        while (i < lineCount) {
          const rowR = doc.lineRange(i)
          const rowRaw = doc.text.slice(rowR.start, rowR.end)
          if (!MD_TABLE_ROW_RE.test(rowRaw)) {
            i--
            break
          }
          pushUnit(doc, units, 'table-row', rowR.start, rowR.end)
          i++
        }
        continue
      }
    }
    if (MD_TABLE_SEP_RE.test(raw)) {
      flushPara()
      continue
    }

    // List item
    const lm = MD_LIST_RE.exec(raw)
    if (lm) {
      flushPara()
      const baseIndent = lm[1].length
      const contentStart = r.start + lm[0].length
      let endChar = r.end
      let j = i + 1
      while (j < lineCount) {
        const nr = doc.lineRange(j)
        const nraw = doc.text.slice(nr.start, nr.end)
        const ntrim = nraw.trim()
        if (!ntrim || MD_HEADING_RE.test(nraw) || MD_FENCE_RE.test(nraw) || MD_HR_RE.test(nraw)) break
        const nextList = MD_LIST_RE.exec(nraw)
        if (nextList) break
        const indent = /^(\s*)/.exec(nraw)![1].length
        if (indent <= baseIndent) break
        endChar = nr.end
        j++
      }
      splitAndPushSentences(doc, units, 'list-item', contentStart, endChar)
      i = j - 1
      continue
    }

    // Blockquote line
    const bq = /^\s*>\s?/.exec(raw)
    if (bq) {
      flushPara()
      const contentStart = r.start + bq[0].length
      splitAndPushSentences(doc, units, 'sentence', contentStart, r.end)
      continue
    }

    // Normal paragraph line
    if (pStart < 0) pStart = r.start
    pEnd = r.end
  }
  flushPara()
  return units
}

function extractPlainProseSentences(doc: Document): CoverageSegment[] {
  const units: CoverageSegment[] = []
  const isRst = /\.rst$/i.test(doc.path)
  const isAdoc = /\.(?:adoc|asciidoc)$/i.test(doc.path)
  const lineCount = doc.lines.length
  let pStart = -1
  let pEnd = -1

  const flushPara = () => {
    if (pStart >= 0 && pEnd > pStart) {
      splitAndPushSentences(doc, units, 'sentence', pStart, pEnd)
    }
    pStart = -1
    pEnd = -1
  }

  for (let i = 0; i < lineCount; i++) {
    const r = doc.lineRange(i)
    const raw = doc.text.slice(r.start, r.end)
    const trimmed = raw.trim()
    if (!trimmed) {
      flushPara()
      continue
    }
    if (isAdoc && ADOC_HEADING_RE.test(raw)) {
      flushPara()
      continue
    }
    if (isRst) {
      if (RST_ADORNMENT_RE.test(trimmed)) {
        flushPara()
        continue
      }
      if (i + 1 < lineCount) {
        const nextR = doc.lineRange(i + 1)
        const nextTrim = doc.text.slice(nextR.start, nextR.end).trim()
        if (RST_ADORNMENT_RE.test(nextTrim) && nextTrim.length >= trimmed.length) {
          flushPara()
          i++
          continue
        }
      }
      if (trimmed.startsWith('.. ')) {
        flushPara()
        continue
      }
    }
    const lm = MD_LIST_RE.exec(raw)
    if (lm) {
      flushPara()
      splitAndPushSentences(doc, units, 'list-item', r.start + lm[0].length, r.end)
      continue
    }
    if (pStart < 0) pStart = r.start
    pEnd = r.end
  }
  flushPara()
  return units
}

const HTML_SKIP_BLOCK_RE =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<head\b[^>]*>[\s\S]*?<\/head>|<svg\b[^>]*>[\s\S]*?<\/svg>|<pre\b[^>]*>[\s\S]*?<\/pre>|<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi

const HTML_BLOCK_TAG_RE =
  /<\/?(?:p|div|li|ul|ol|dl|dt|dd|tr|td|th|table|thead|tbody|tfoot|section|article|aside|header|footer|main|nav|blockquote|figcaption|figure|details|summary|label|button|form|br|hr|h[1-6])\b[^>]*>/gi

function extractHtmlSentences(doc: Document): CoverageSegment[] {
  const units: CoverageSegment[] = []
  const text = doc.text
  if (!text) return units
  const masked = text.replace(HTML_SKIP_BLOCK_RE, (m) => m.replace(/[^\r\n]/g, ' '))
  // Split at block-level HTML tags so inline tags (<a>, <code>, <strong>) stay inside sentences.
  let lastIdx = 0
  let m: RegExpExecArray | null
  HTML_BLOCK_TAG_RE.lastIndex = 0
  const processChunk = (chunkStart: number, chunkEnd: number) => {
    if (chunkEnd <= chunkStart) return
    const chunk = masked.slice(chunkStart, chunkEnd)
    // Mask inline tags with spaces of same length before sentence segmentation
    const tagMasked = chunk.replace(/<[^>]+>/g, (t) => ' '.repeat(t.length))
    if (!hasMeaningfulProse(tagMasked)) return
    const segMasked = maskSameLength(tagMasked)
    for (const seg of sentenceSegmenter.segment(segMasked)) {
      const sStart = chunkStart + seg.index
      const sEnd = sStart + seg.segment.length
      // Trim leading/trailing inline tags and whitespace from source span
      let slice = text.slice(sStart, sEnd)
      const leadMatch = /^[\s]+/.exec(slice)
      const adjStart = sStart + (leadMatch ? leadMatch[0].length : 0)
      slice = text.slice(adjStart, sEnd)
      const trailMatch = /[\s]+$/.exec(slice)
      const adjEnd = sEnd - (trailMatch ? trailMatch[0].length : 0)
      if (adjEnd > adjStart) {
        pushUnit(doc, units, 'web-text', adjStart, adjEnd)
      }
    }
  }
  while ((m = HTML_BLOCK_TAG_RE.exec(masked)) !== null) {
    processChunk(lastIdx, m.index)
    lastIdx = m.index + m[0].length
  }
  processChunk(lastIdx, masked.length)
  return units
}

function isLikelyUiProse(text: string): boolean {
  const cleaned = text.replace(/\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length < 4) return false
  // Reject code-like fragments
  if (/[;{}()=]{2,}|=>|&&|\|\||return\s|import\s|export\s|const\s|let\s|function\s/.test(cleaned)) return false
  // CJK text of >= 3 chars or Latin text with at least 2 words
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/u.test(cleaned)) return true
  const words = cleaned.match(/[A-Za-z][A-Za-z0-9'-]*/g)
  return !!words && words.length >= 2
}

const JSX_PROSE_TAG_RE =
  /<(p|li|dd|dt|td|th|figcaption|summary|label|blockquote|span|div|button|small|strong|em)\b(?![^>]*\/>)[^>]*>([\s\S]*?)<\/\1>/gi

function extractJsxSentences(doc: Document): CoverageSegment[] {
  const units: CoverageSegment[] = []
  const text = doc.text
  if (!text) return units
  // Mask JS/TS comments to preserve offsets
  const masked = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\r\n]/g, ' '))
  const seen = new Set<string>()
  let m: RegExpExecArray | null
  JSX_PROSE_TAG_RE.lastIndex = 0
  while ((m = JSX_PROSE_TAG_RE.exec(masked)) !== null) {
    const openEnd = m.index + m[0].indexOf('>') + 1
    const inner = m[2]
    // Skip container divs/spans that wrap nested block elements (let inner elements be extracted instead)
    if (/<(?:div|section|article|main|ul|ol|table|form|header|footer|nav|p|li)\b/i.test(inner)) continue
    // Replace inline tags and simple JSX expressions with spaces of equal length for segmentation
    const visible = inner
      .replace(/<[^>]+>/g, (t) => ' '.repeat(t.length))
      .replace(/\{[^{}]*\}/g, (t) => ' '.repeat(t.length))
    if (!isLikelyUiProse(visible)) continue
    const segMasked = maskSameLength(visible)
    for (const seg of sentenceSegmenter.segment(segMasked)) {
      const sStart = openEnd + seg.index
      const sEnd = sStart + seg.segment.length
      const segText = text.slice(sStart, sEnd).trim()
      if (!isLikelyUiProse(normalizeSentenceText(segText))) continue
      const key = `${sStart}:${sEnd}`
      if (seen.has(key)) continue
      seen.add(key)
      pushUnit(doc, units, 'web-text', sStart, sEnd)
    }
  }
  return units.sort((a, b) => a.start - b.start || a.end - b.end).map((u, idx) => ({ ...u, index: idx }))
}

export function extractSegments(doc: Document): CoverageSegment[] {
  if (isHtmlFile(doc.path)) return extractHtmlSentences(doc)
  if (isJsxFile(doc.path)) return extractJsxSentences(doc)
  if (doc.info.format === 'markdown') return extractMarkdownSentences(doc)
  return extractPlainProseSentences(doc)
}

// ---------------------------------------------------------------------------
// Coverage computation
// ---------------------------------------------------------------------------

function contextScore(a: TextBinding, b: TextBinding): number {
  let prefix = 0
  let suffix = 0
  while (
    prefix < Math.min(a.prefix.length, b.prefix.length) &&
    a.prefix.at(-1 - prefix) === b.prefix.at(-1 - prefix)
  )
    prefix++
  while (suffix < Math.min(a.suffix.length, b.suffix.length) && a.suffix[suffix] === b.suffix[suffix])
    suffix++
  return prefix + suffix
}

function matchAnnotationToUnit(
  doc: Document,
  ann: CoverageAnnotation,
  units: CoverageSegment[],
): CoverageSegment | undefined {
  const exactNorm = ann.binding.exact.replace(/\r\n/g, '\n').trim()
  const candidates = units.filter(
    (u) => u.exact.replace(/\r\n/g, '\n').trim() === exactNorm,
  )
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) {
    // Disambiguate by byte proximity / surrounding context
    const scored = candidates
      .map((u) => {
        const b = doc.range(u.start, u.end)
        return {
          u,
          ctx: contextScore(ann.binding, b),
          dist: Math.abs(u.startByte - ann.binding.start),
        }
      })
      .sort((a, b) => b.ctx - a.ctx || a.dist - b.dist)
    return scored[0].u
  }
  return undefined
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd
}

export type ComputeCoverageOptions = {
  path?: string
  granularity?: CoverageGranularity
  status?: CoverageUnitStatus | 'all'
  includeSegments?: boolean
  limit?: number
  offset?: number
  audit?: boolean
}

function listCandidateDocuments(ws: Workspace, g: Graph, trackedFiles?: string[]): string[] {
  const found = new Set<string>()
  for (const r of g.resources) {
    if (r.format !== 'directory' && isCoverageDocument(r.path, false)) {
      found.add(r.path)
    }
  }
  const files = trackedFiles ?? ws.listFiles()
  for (const p of files) {
    if (isCoverageDocument(p, false)) found.add(p)
  }
  return [...found].sort(compareText)
}

const GENERIC_BACKTICK_NAMES = new Set([
  '.gitignore',
  '.kankeiignore',
  'package.json',
  'readme.md',
  'readme.ja.md',
  'docs',
  'src',
  'test',
  'tests',
  'scripts',
  'dist',
  'build',
])

function isInsideExampleParen(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 160), index)
  const openIdx = before.lastIndexOf('(')
  const openJaIdx = before.lastIndexOf('（')
  const start = Math.max(openIdx, openJaIdx)
  if (start < 0) return false
  const between = before.slice(start)
  if (between.includes(')') || between.includes('）')) return false
  return /(?:e\.g\.|for example|such as|like\s|例[:：]|など)/i.test(between)
}

function resolveCandidateRef(
  raw: string,
  docPath: string,
  trackedFiles: Set<string>,
  trackedDirs: Set<string>,
  fromMarkdownLink: boolean,
): string | null {
  let token = raw.trim()
  if (!token) return null
  if (/^(?:https?:|mailto:|tel:|data:|#)/i.test(token)) return null
  // Backtick locator examples like `package.json::scripts` or `src/pricing.py::amount` are syntax examples, not file refs.
  if (!fromMarkdownLink && token.includes('::')) return null
  token = token.split('#')[0].split('?')[0].trim()
  if (!token || token.startsWith('/') || token.includes('*') || /\s/.test(token)) return null

  const isExplicitDir = token.endsWith('/')
  const cleaned = token.replace(/^\.\//, '').replace(/\/+$/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return null
  if (cleaned === '.kankei' || cleaned.startsWith('.kankei/') || cleaned.startsWith('badges/')) return null
  if (!fromMarkdownLink && GENERIC_BACKTICK_NAMES.has(cleaned.toLowerCase())) return null

  const docDir = path.posix.dirname(docPath)
  const candidates: string[] = []
  if (!cleaned.startsWith('../')) {
    candidates.push(path.posix.normalize(cleaned))
  }
  if (docDir && docDir !== '.') {
    const relJoined = path.posix.normalize(path.posix.join(docDir, cleaned))
    if (!relJoined.startsWith('../') && !candidates.includes(relJoined)) {
      candidates.push(relJoined)
    }
  }

  for (const cand of candidates) {
    if (cand === docPath || cand === '.kankei' || cand.startsWith('.kankei/') || cand.startsWith('badges/')) {
      continue
    }
    if (!isExplicitDir && trackedFiles.has(cand)) return cand
    if (trackedDirs.has(cand)) return cand + '/'
  }
  return null
}

function extractExplicitLocalRefs(
  exact: string,
  docPath: string,
  trackedFiles: Set<string>,
  trackedDirs: Set<string>,
): string[] {
  const refs = new Set<string>()
  // Markdown inline links [text](target)
  const mdLinkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let m: RegExpExecArray | null
  while ((m = mdLinkRe.exec(exact)) !== null) {
    const resolved = resolveCandidateRef(m[1], docPath, trackedFiles, trackedDirs, true)
    if (resolved) refs.add(resolved)
  }
  // Backtick code spans `path/to/file` or `dir/`
  const codeRe = /`([^`\n]{2,200})`/g
  while ((m = codeRe.exec(exact)) !== null) {
    if (isInsideExampleParen(exact, m.index)) continue
    const inner = m[1].trim()
    // Only treat tokens that look like paths (contain `/` or a dot/extension)
    if (!inner.includes('/') && !inner.includes('.')) continue
    const resolved = resolveCandidateRef(inner, docPath, trackedFiles, trackedDirs, false)
    if (resolved) refs.add(resolved)
  }
  return [...refs].sort(compareText)
}

function isRefSatisfied(ref: string, linkedTargetPaths: Set<string>, linkedDirPaths: Set<string>): boolean {
  if (ref.endsWith('/')) {
    const dir = ref.slice(0, -1)
    if (linkedTargetPaths.has(dir) || linkedDirPaths.has(dir)) return true
    for (const p of linkedTargetPaths) {
      if (p.startsWith(ref)) return true
    }
    return false
  }
  if (linkedTargetPaths.has(ref)) return true
  for (const dir of linkedDirPaths) {
    if (ref.startsWith(dir + '/')) return true
  }
  return false
}

function mergedOverlapBytes(ranges: [number, number][], segStart: number, segEnd: number): number {
  const clipped: [number, number][] = []
  for (const [s, e] of ranges) {
    const cs = Math.max(s, segStart)
    const ce = Math.min(e, segEnd)
    if (ce > cs) clipped.push([cs, ce])
  }
  if (!clipped.length) return 0
  clipped.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let total = 0
  let curS = clipped[0][0]
  let curE = clipped[0][1]
  for (let i = 1; i < clipped.length; i++) {
    const [s, e] = clipped[i]
    if (s <= curE) {
      if (e > curE) curE = e
    } else {
      total += curE - curS
      curS = s
      curE = e
    }
  }
  total += curE - curS
  return total
}

function countDistinctBacktickTokens(exact: string): number {
  const tokens = new Set<string>()
  const re = /`([^`\n]{2,120})`/g
  let m: RegExpExecArray | null
  while ((m = re.exec(exact)) !== null) {
    const t = m[1].trim()
    if (!t || /^--?[a-z0-9-]+$/i.test(t)) continue
    tokens.add(t)
  }
  return tokens.size
}

function detectNormativeExempt(exact: string, docPath: string): string | null {
  if (ARCHIVE_DOC_RE.test(docPath)) return null
  const trimmed = exact.trim()
  if (!trimmed) return null
  // Lead-in lines introducing a list of normative items below are valid structural glue.
  if (trimmed.endsWith(':') || trimmed.endsWith('：')) return null
  // RFC 2119 terminology definition preamble.
  if (/\bkeywords\b/i.test(trimmed) && /\bMUST\b/.test(trimmed)) return null

  const rfcMatch = trimmed.match(/\b(MUST NOT|MUST|SHALL NOT|SHALL|REQUIRED)\b/)
  if (rfcMatch) {
    return `Exempt segment contains normative keyword "${rfcMatch[1]}" — verify whether it should be linked to code/tests or escalated`
  }
  const jaMatch = trimmed.match(/(してはならない|しなければならない|禁止です|必須です)/)
  if (jaMatch) {
    return `Exempt segment contains normative requirement "${jaMatch[1]}" — verify whether it should be linked to code/tests or escalated`
  }
  const limitMatch = trimmed.match(/((?:<=|>=)\s*\d+|\b\d+(?:,\d+)*\s*(?:MiB|KiB|GiB|bytes)\b)/i)
  if (limitMatch) {
    return `Exempt segment states a concrete limit "${limitMatch[1]}" — verify whether it should be linked to enforcing code/config`
  }
  return null
}

export function computeCoverage(
  ws: Workspace,
  g: Graph,
  options?: ComputeCoverageOptions,
): CoverageReport {
  const store = loadCoverageStore(ws)
  const mode: CoverageMode = store.mode ?? 'dense'
  const granularity: CoverageGranularity = options?.granularity ?? 'segment'
  const statusFilter = options?.status ?? 'all'
  const includeSegments = options?.includeSegments ?? true
  const auditEnabled = !!options?.audit
  const pathFilter = options?.path ? normalizePath(options.path).replace(/\\/g, '/') : undefined

  const trackedFileList = ws.listFiles()

  // Gather candidate document paths
  let docPaths: string[]
  if (pathFilter) {
    let isSingleFile = false
    try {
      isSingleFile = ws.statKind(pathFilter) === 'file'
    } catch {
      isSingleFile = false
    }
    if (isSingleFile) {
      docPaths = [pathFilter]
    } else {
      const prefix = pathFilter.endsWith('/') ? pathFilter : pathFilter + '/'
      docPaths = listCandidateDocuments(ws, g, trackedFileList).filter((p) => p.startsWith(prefix))
    }
  } else {
    docPaths = listCandidateDocuments(ws, g, trackedFileList)
  }
  docPaths.sort(compareText)

  const anchorById = new Map<string, Anchor>()
  for (const a of g.anchors) anchorById.set(a.id, a)

  // Index non-retired durable links (active or awaiting drift review) by resolved text anchor per file
  const activeLinkIdsByAnchor = new Map<string, string[]>()
  const durableLinksById = new Map<string, { source: string; target: string }>()
  const linkedFilePaths = new Set<string>()
  for (const l of g.links) {
    if (l.status === 'retired' || !durable(l)) continue
    durableLinksById.set(l.id, { source: l.source, target: l.target })
    for (const aid of [l.source, l.target]) {
      const arr = activeLinkIdsByAnchor.get(aid)
      if (arr) arr.push(l.id)
      else activeLinkIdsByAnchor.set(aid, [l.id])
      const a = anchorById.get(aid)
      if (a) linkedFilePaths.add(a.path)
    }
  }

  const anchorsByPath = new Map<string, Anchor[]>()
  for (const a of g.anchors) {
    if (a.status !== 'resolved' || a.binding.kind !== 'text') continue
    if (a.kind === 'heading') continue // Headings alone never cover body segments
    if (!activeLinkIdsByAnchor.has(a.id)) continue
    const arr = anchorsByPath.get(a.path)
    if (arr) arr.push(a)
    else anchorsByPath.set(a.path, [a])
  }

  const annotationsByPath = new Map<string, CoverageAnnotation[]>()
  for (const ann of store.annotations) {
    const arr = annotationsByPath.get(ann.path)
    if (arr) arr.push(ann)
    else annotationsByPath.set(ann.path, [ann])
  }

  const trackedFiles = new Set<string>(trackedFileList)
  for (const r of g.resources) {
    if (r.format !== 'directory') trackedFiles.add(r.path)
  }
  const trackedDirs = new Set<string>()
  if (auditEnabled) {
    for (const f of trackedFiles) {
      let dir = path.posix.dirname(f)
      while (dir && dir !== '.') {
        trackedDirs.add(dir)
        dir = path.posix.dirname(dir)
      }
    }
    for (const r of g.resources) {
      if (r.format === 'directory') trackedDirs.add(r.path)
    }
  }

  const fileReports: FileCoverageSummary[] = []
  const staleAnnotations: StaleAnnotation[] = []
  const matchedAnnotationIds = new Set<string>()
  const auditFindings: CoverageAuditFinding[] = []

  let totalAll = 0
  let linkableAll = 0
  let coveredAll = 0
  let uncoveredAll = 0
  let needsHumanAll = 0
  let exemptAll = 0

  let remainingOffset = options?.offset ?? 0
  let remainingLimit = options?.limit ?? Infinity

  for (const rel of docPaths) {
    let doc: Document
    try {
      doc = ws.read(rel)
    } catch {
      continue
    }
    const units = extractSegments(doc)
    if (!units.length && !annotationsByPath.has(rel)) continue

    // Map each active text anchor to the segment indices it overlaps
    const fileAnchors = anchorsByPath.get(rel) ?? []
    const segmentLinkIds: Map<number, Set<string>> = new Map()
    const segmentBlockOnlyLinkIds: Map<number, Set<string>> = new Map()
    const segmentAnchorRanges: Map<number, [number, number][]> = new Map()
    const segmentPeerKeys: Map<number, Set<string>> = new Map()
    const segmentPeerPaths: Map<number, Set<string>> = new Map()
    const segmentPeerDirPaths: Map<number, Set<string>> = new Map()

    for (const a of fileAnchors) {
      if (a.binding.kind !== 'text') continue
      const overlapped: number[] = []
      for (const u of units) {
        if (overlaps(a.binding.start, a.binding.end, u.startByte, u.endByte)) {
          overlapped.push(u.index)
        }
      }
      if (!overlapped.length) continue
      const linkIds = activeLinkIdsByAnchor.get(a.id) ?? []
      const isMultiSegmentBlock = overlapped.length > 1
      for (const idx of overlapped) {
        if (granularity === 'segment' && isMultiSegmentBlock) {
          let set = segmentBlockOnlyLinkIds.get(idx)
          if (!set) {
            set = new Set()
            segmentBlockOnlyLinkIds.set(idx, set)
          }
          for (const lid of linkIds) set.add(lid)
        } else {
          let set = segmentLinkIds.get(idx)
          if (!set) {
            set = new Set()
            segmentLinkIds.set(idx, set)
          }
          for (const lid of linkIds) set.add(lid)
          if (auditEnabled) {
            let ranges = segmentAnchorRanges.get(idx)
            if (!ranges) {
              ranges = []
              segmentAnchorRanges.set(idx, ranges)
            }
            ranges.push([a.binding.start, a.binding.end])

            let peerKeys = segmentPeerKeys.get(idx)
            if (!peerKeys) {
              peerKeys = new Set()
              segmentPeerKeys.set(idx, peerKeys)
            }
            let peerPaths = segmentPeerPaths.get(idx)
            if (!peerPaths) {
              peerPaths = new Set()
              segmentPeerPaths.set(idx, peerPaths)
            }
            let peerDirs = segmentPeerDirPaths.get(idx)
            if (!peerDirs) {
              peerDirs = new Set()
              segmentPeerDirPaths.set(idx, peerDirs)
            }
            for (const lid of linkIds) {
              const link = durableLinksById.get(lid)
              if (!link) continue
              const peerId = link.source === a.id ? link.target : link.source
              const peer = anchorById.get(peerId)
              if (peer) {
                peerPaths.add(peer.path)
                if (peer.binding.kind === 'directory') peerDirs.add(peer.path)
                peerKeys.add(`${peer.path}\0${peer.kind}\0${peer.label}`)
              }
            }
          }
        }
      }
    }

    // Match annotations for this file
    const annByUnitIndex = new Map<number, CoverageAnnotation>()
    for (const ann of annotationsByPath.get(rel) ?? []) {
      const matched = matchAnnotationToUnit(doc, ann, units)
      if (matched) {
        matchedAnnotationIds.add(ann.id)
        if (!annByUnitIndex.has(matched.index)) {
          annByUnitIndex.set(matched.index, ann)
        }
      } else {
        staleAnnotations.push({
          id: ann.id,
          path: ann.path,
          status: ann.status,
          reason: ann.reason,
          exact: ann.binding.exact,
          issue: 'Segment text changed or removed',
        })
      }
    }

    let covered = 0
    let uncovered = 0
    let needsHuman = 0
    let exempt = 0
    const evaluated: EvaluatedSegment[] = []

    for (const u of units) {
      const linkIds = [...(segmentLinkIds.get(u.index) ?? [])]
      const blockOnly = [...(segmentBlockOnlyLinkIds.get(u.index) ?? [])]
      const ann = annByUnitIndex.get(u.index)

      let status: CoverageUnitStatus
      if (linkIds.length > 0) {
        status = 'covered'
        covered++
      } else if (ann) {
        status = ann.status
        if (ann.status === 'exempt') exempt++
        else needsHuman++
      } else {
        status = 'uncovered'
        uncovered++
      }

      if (auditEnabled) {
        if (status === 'covered') {
          const peerPaths = segmentPeerPaths.get(u.index) ?? new Set<string>()
          const peerDirs = segmentPeerDirPaths.get(u.index) ?? new Set<string>()
          const peerKeys = segmentPeerKeys.get(u.index) ?? new Set<string>()
          const explicitRefs = extractExplicitLocalRefs(u.exact, rel, trackedFiles, trackedDirs)
          const missingRefs = explicitRefs.filter((r) => !isRefSatisfied(r, peerPaths, peerDirs))
          if (missingRefs.length) {
            auditFindings.push({
              kind: 'missing-explicit-ref',
              severity: 'warning',
              path: rel,
              startLine: u.startLine,
              endLine: u.endLine,
              locator: u.locator,
              text: u.text,
              message: `Segment explicitly references ${missingRefs.join(', ')} without a durable link to ${missingRefs.length === 1 ? 'it' : 'them'}`,
              missingRefs,
              linkIds,
            })
          }

          const segBytes = u.endByte - u.startByte
          const ranges = segmentAnchorRanges.get(u.index) ?? []
          if (granularity === 'segment' && segBytes >= 80) {
            const coveredBytes = mergedOverlapBytes(ranges, u.startByte, u.endByte)
            const ratio = coveredBytes / segBytes
            if (ratio < 0.5) {
              auditFindings.push({
                kind: 'partial-span-only',
                severity: 'warning',
                path: rel,
                startLine: u.startLine,
                endLine: u.endLine,
                locator: u.locator,
                text: u.text,
                message: `Segment is marked covered only via short sub-span link(s) (${Math.round(ratio * 100)}% of segment bytes); verify the full claim is backed`,
                linkIds,
              })
            }
          }

          if (peerKeys.size === 1 && !missingRefs.length) {
            const backtickCount = countDistinctBacktickTokens(u.exact)
            if (u.exact.length >= 200 && backtickCount >= 5) {
              auditFindings.push({
                kind: 'multi-claim-single-target',
                severity: 'info',
                path: rel,
                startLine: u.startLine,
                endLine: u.endLine,
                locator: u.locator,
                text: u.text,
                message: `Long multi-item segment (${u.exact.length} chars, ${backtickCount} code tokens) is linked to only 1 target; verify all listed behaviors are backed`,
                linkIds,
              })
            }
          }
        } else if (status === 'exempt' && ann) {
          const normativeMsg = detectNormativeExempt(u.exact, rel)
          if (normativeMsg) {
            auditFindings.push({
              kind: 'normative-exempt',
              severity: 'warning',
              path: rel,
              startLine: u.startLine,
              endLine: u.endLine,
              locator: u.locator,
              text: u.text,
              message: normativeMsg,
              annotationId: ann.id,
              reason: ann.reason,
            })
          }
        }
      }

      if (includeSegments && (statusFilter === 'all' || statusFilter === status)) {
        if (remainingOffset > 0) {
          remainingOffset--
        } else if (remainingLimit > 0) {
          remainingLimit--
          evaluated.push({
            ...u,
            status,
            linkIds,
            ...(blockOnly.length ? { blockOnlyLinkIds: blockOnly } : {}),
            ...(ann && status !== 'covered'
              ? {
                  annotationId: ann.id,
                  reason: ann.reason,
                  ...(ann.hint ? { hint: ann.hint } : {}),
                }
              : {}),
          })
        }
      }
    }

    const total = units.length
    const linkable = total - exempt
    const coveragePercent = linkable === 0 ? 100 : Math.round((covered / linkable) * 1000) / 10

    totalAll += total
    linkableAll += linkable
    coveredAll += covered
    uncoveredAll += uncovered
    needsHumanAll += needsHuman
    exemptAll += exempt

    fileReports.push({
      path: rel,
      total,
      linkable,
      covered,
      uncovered,
      needsHuman,
      exempt,
      coveragePercent,
      ...(includeSegments ? { segments: evaluated } : {}),
    })
  }

  // Detect stale annotations for files that no longer exist (when not path-filtered)
  if (!pathFilter) {
    const visitedSet = new Set(docPaths)
    for (const ann of store.annotations) {
      if (matchedAnnotationIds.has(ann.id)) continue
      if (!visitedSet.has(ann.path)) {
        staleAnnotations.push({
          id: ann.id,
          path: ann.path,
          status: ann.status,
          reason: ann.reason,
          exact: ann.binding.exact,
          issue: 'File missing or excluded',
        })
      }
    }
  }

  const coveragePercentAll = linkableAll === 0 ? 100 : Math.round((coveredAll / linkableAll) * 1000) / 10

  let audit: CoverageAuditReport | undefined
  if (auditEnabled) {
    let customLanguages: CustomLanguageConfig[] | undefined
    try {
      customLanguages = ws.config().languages
    } catch {
      customLanguages = undefined
    }
    const unlinkedDocs: string[] = []
    const unlinkedTests: string[] = []
    const unlinkedConfigs: string[] = []
    const unlinkedSources: string[] = []

    const scopePrefix = pathFilter
      ? pathFilter.endsWith('/')
        ? pathFilter
        : pathFilter + '/'
      : undefined

    for (const rel of trackedFileList) {
      if (pathFilter && rel !== pathFilter && !rel.startsWith(scopePrefix!)) continue
      if (linkedFilePaths.has(rel)) continue
      if (isCoverageDocument(rel, false)) {
        unlinkedDocs.push(rel)
      } else if (isTestCandidateFile(rel, customLanguages)) {
        unlinkedTests.push(rel)
      } else if (isHighSignalConfigFile(rel, customLanguages)) {
        unlinkedConfigs.push(rel)
      } else if (isHighSignalSourceFile(rel, customLanguages)) {
        unlinkedSources.push(rel)
      }
    }

    let warnings = 0
    let infos = 0
    let missingExplicitRefs = 0
    let partialSpanOnly = 0
    let multiClaimSingleTarget = 0
    let normativeExempt = 0
    for (const f of auditFindings) {
      if (f.severity === 'warning') warnings++
      else infos++
      if (f.kind === 'missing-explicit-ref') missingExplicitRefs++
      else if (f.kind === 'partial-span-only') partialSpanOnly++
      else if (f.kind === 'multi-claim-single-target') multiClaimSingleTarget++
      else if (f.kind === 'normative-exempt') normativeExempt++
    }

    const unlinkedCount =
      unlinkedDocs.length + unlinkedTests.length + unlinkedConfigs.length + unlinkedSources.length

    audit = {
      summary: {
        totalFindings: auditFindings.length,
        warnings,
        infos,
        missingExplicitRefs,
        partialSpanOnly,
        multiClaimSingleTarget,
        normativeExempt,
        unlinkedFiles: unlinkedCount,
      },
      findings: auditFindings,
      unlinkedFiles: {
        docs: unlinkedDocs,
        tests: unlinkedTests,
        configs: unlinkedConfigs,
        sources: unlinkedSources,
      },
    }
  }

  return {
    mode,
    granularity,
    summary: {
      files: fileReports.length,
      total: totalAll,
      linkable: linkableAll,
      covered: coveredAll,
      uncovered: uncoveredAll,
      needsHuman: needsHumanAll,
      exempt: exemptAll,
      coveragePercent: coveragePercentAll,
      staleAnnotations: staleAnnotations.length,
    },
    files: fileReports,
    staleAnnotations,
    ...(audit ? { audit } : {}),
  }
}

// ---------------------------------------------------------------------------
// Marking & clearing coverage annotations
// ---------------------------------------------------------------------------

export type MarkCoverageItem = {
  path: string
  binding: TextBinding
  status: CoverageAnnotationStatus
  reason: string
  hint?: string
  owner?: 'agent' | 'human'
}

export function upsertCoverageAnnotations(
  ws: Workspace,
  items: MarkCoverageItem[],
  mode?: CoverageMode,
): { saved: CoverageAnnotation[]; total: number } {
  const store = loadCoverageStore(ws)
  if (mode) store.mode = mode
  else if (!store.mode) store.mode = 'dense'

  const saved: CoverageAnnotation[] = []
  const now = new Date().toISOString()

  for (const item of items) {
    const reason = item.reason.trim()
    if (!reason) fail('badParams', 'reason must be a non-empty string')
    if (reason.length > 2000) fail('badParams', 'reason exceeds 2000 characters')
    const hint = item.hint?.trim()
    if (hint && hint.length > 2000) fail('badParams', 'hint exceeds 2000 characters')
    const rel = normalizePath(item.path)
    assertPath(rel)

    const exactNorm = item.binding.exact.replace(/\r\n/g, '\n').trim()
    const existingIdx = store.annotations.findIndex(
      (a) =>
        a.path === rel &&
        (a.binding.start === item.binding.start && a.binding.end === item.binding.end ||
          a.binding.exact.replace(/\r\n/g, '\n').trim() === exactNorm),
    )

    const ann: CoverageAnnotation = {
      id: existingIdx >= 0 ? store.annotations[existingIdx].id : 'c_' + randomUUID(),
      path: rel,
      status: item.status,
      reason,
      ...(hint ? { hint } : {}),
      owner: item.owner === 'human' ? 'human' : 'agent',
      binding: item.binding,
      updatedAt: now,
    }

    if (existingIdx >= 0) store.annotations[existingIdx] = ann
    else store.annotations.push(ann)
    saved.push(ann)
  }

  writeCoverageStore(ws, store)
  return { saved, total: store.annotations.length }
}

export function clearCoverageAnnotations(
  ws: Workspace,
  g: Graph,
  options: { ids?: string[]; pruneStale?: boolean },
): { removed: string[]; remaining: number } {
  const store = loadCoverageStore(ws)
  const toRemove = new Set(options.ids ?? [])
  if (options.pruneStale) {
    const report = computeCoverage(ws, g, { includeSegments: false })
    for (const stale of report.staleAnnotations) toRemove.add(stale.id)
  }
  const before = store.annotations.length
  const removed: string[] = []
  store.annotations = store.annotations.filter((a) => {
    if (toRemove.has(a.id)) {
      removed.push(a.id)
      return false
    }
    return true
  })
  if (store.annotations.length !== before) {
    writeCoverageStore(ws, store)
  }
  return { removed, remaining: store.annotations.length }
}

// ---------------------------------------------------------------------------
// Formatting & Badges
// ---------------------------------------------------------------------------

function escapeMd(s: string) {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function escapeXml(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function coverageBadgeColor(percent: number): { hex: string; shields: string } {
  if (percent >= 90) return { hex: '#4c1', shields: 'brightgreen' }
  if (percent >= 75) return { hex: '#97ca00', shields: 'green' }
  if (percent >= 50) return { hex: '#dfb317', shields: 'yellow' }
  if (percent >= 25) return { hex: '#fe7d37', shields: 'orange' }
  return { hex: '#e05d44', shields: 'red' }
}

export function renderCoverageBadgeJson(report: CoverageReport, label = 'doc link coverage') {
  const pct = report.summary.coveragePercent
  const color = coverageBadgeColor(pct)
  return {
    schemaVersion: 1,
    label,
    message: `${pct}%`,
    color: color.shields,
  }
}

export function renderCoverageBadgeSvg(report: CoverageReport, label = 'doc link coverage'): string {
  const pct = report.summary.coveragePercent
  const value = `${pct}%`
  const color = coverageBadgeColor(pct).hex
  const leftWidth = Math.max(48, Math.round(label.length * 6.4) + 14)
  const rightWidth = Math.max(40, Math.round(value.length * 7.2) + 14)
  const totalWidth = leftWidth + rightWidth
  const leftX = Math.round((leftWidth / 2) * 10)
  const rightX = Math.round((leftWidth + rightWidth / 2) * 10)
  const leftTextLen = Math.max(10, (leftWidth - 10) * 10)
  const rightTextLen = Math.max(10, (rightWidth - 10) * 10)
  const title = `${label}: ${value}`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${escapeXml(title)}">` +
    `<title>${escapeXml(title)}</title>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${totalWidth}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)">` +
    `<rect width="${leftWidth}" height="20" fill="#555"/>` +
    `<rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${color}"/>` +
    `<rect width="${totalWidth}" height="20" fill="url(#s)"/>` +
    `</g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">` +
    `<text aria-hidden="true" x="${leftX}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${leftTextLen}">${escapeXml(label)}</text>` +
    `<text x="${leftX}" y="140" transform="scale(.1)" fill="#fff" textLength="${leftTextLen}">${escapeXml(label)}</text>` +
    `<text aria-hidden="true" x="${rightX}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${rightTextLen}">${escapeXml(value)}</text>` +
    `<text x="${rightX}" y="140" transform="scale(.1)" fill="#fff" textLength="${rightTextLen}">${escapeXml(value)}</text>` +
    `</g>` +
    `</svg>\n`
  )
}

export function formatCoverageText(report: CoverageReport): string {
  const s = report.summary
  const lines: string[] = [
    `Kankei Document Coverage (${report.mode} mode, ${report.granularity} granularity)`,
    `Overall: ${s.coveragePercent}% (${s.covered}/${s.linkable} linkable segments; ${s.uncovered} uncovered, ${s.needsHuman} needs-human, ${s.exempt} exempt across ${s.files} files)`,
  ]
  if (s.staleAnnotations > 0) {
    lines.push(`Stale coverage annotations: ${s.staleAnnotations} (run 'kankei coverage-clear --prune' to clean up)`)
  }
  lines.push('')
  for (const f of report.files) {
    lines.push(
      `  ${f.coveragePercent.toFixed(1).padStart(5)}%  ${f.path}  (${f.covered}/${f.linkable}, uncovered=${f.uncovered}, needs-human=${f.needsHuman}, exempt=${f.exempt})`,
    )
    for (const u of f.segments ?? []) {
      if (u.status === 'covered') continue
      const tag = u.status === 'needs-human' ? '[NEEDS-HUMAN]' : u.status === 'exempt' ? '[EXEMPT]' : '[UNCOVERED]'
      const blockHint = u.blockOnlyLinkIds?.length ? ' (only covered by multi-segment block link)' : ''
      const reason = u.reason ? ` — ${u.reason}` : ''
      lines.push(`          L${u.startLine} ${tag} ${u.text}${blockHint}${reason}`)
    }
  }
  if (report.audit) {
    const a = report.audit
    lines.push(
      '',
      `Coverage Quality Audit: ${a.summary.totalFindings} finding(s), ${a.summary.unlinkedFiles} unlinked high-signal file(s)` +
        ` (missing-explicit-ref=${a.summary.missingExplicitRefs}, partial-span-only=${a.summary.partialSpanOnly}, multi-claim=${a.summary.multiClaimSingleTarget}, normative-exempt=${a.summary.normativeExempt})`,
    )
    for (const item of a.findings) {
      lines.push(`  [${item.kind}] ${item.path}:L${item.startLine} — ${item.message}`)
    }
    const { docs, tests, configs, sources } = a.unlinkedFiles
    if (docs.length) lines.push(`  Unlinked docs (${docs.length}): ${docs.join(', ')}`)
    if (tests.length) lines.push(`  Unlinked tests (${tests.length}): ${tests.join(', ')}`)
    if (configs.length) lines.push(`  Unlinked configs (${configs.length}): ${configs.join(', ')}`)
    if (sources.length) lines.push(`  Unlinked sources (${sources.length}): ${sources.join(', ')}`)
  }
  return lines.join('\n')
}

export function formatCoverageMarkdown(report: CoverageReport): string {
  const s = report.summary
  const lines: string[] = [
    `## Kankei Document Coverage — ${s.coveragePercent}%`,
    '',
    `- Mode: \`${report.mode}\` (\`${report.granularity}\` granularity)`,
    `- Linkable segments: **${s.covered} / ${s.linkable}** (${s.total} total, ${s.exempt} exempt)`,
    `- Uncovered: **${s.uncovered}** | Needs human hint: **${s.needsHuman}**` +
      (s.staleAnnotations ? ` | Stale annotations: **${s.staleAnnotations}**` : ''),
    '',
    '| File | Coverage | Covered / Linkable | Uncovered | Needs Human | Exempt |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const f of report.files) {
    lines.push(
      `| \`${escapeMd(f.path)}\` | ${f.coveragePercent}% | ${f.covered}/${f.linkable} | ${f.uncovered} | ${f.needsHuman} | ${f.exempt} |`,
    )
  }

  const needsHumanRows: string[] = []
  for (const f of report.files) {
    for (const u of f.segments ?? []) {
      if (u.status !== 'needs-human') continue
      needsHumanRows.push(
        `| \`${escapeMd(f.path)}:L${u.startLine}\` | ${escapeMd(u.text)} | ${escapeMd(u.reason ?? '')} |`,
      )
    }
  }
  if (needsHumanRows.length) {
    lines.push(
      '',
      '### Needs Human Hint',
      '',
      '| Location | Segment | Question / Reason |',
      '| --- | --- | --- |',
      ...needsHumanRows,
    )
  }

  if (report.audit) {
    const a = report.audit
    lines.push(
      '',
      `### Coverage Quality Audit (${a.summary.totalFindings} finding(s), ${a.summary.unlinkedFiles} unlinked file(s))`,
      '',
      `- Missing explicit refs: **${a.summary.missingExplicitRefs}** | Partial-span only: **${a.summary.partialSpanOnly}** | Multi-claim single-target: **${a.summary.multiClaimSingleTarget}** | Normative exempt: **${a.summary.normativeExempt}**`,
    )
    if (a.findings.length) {
      lines.push(
        '',
        '| Check | Location | Detail |',
        '| --- | --- | --- |',
        ...a.findings.map(
          (item) =>
            `| \`${item.kind}\` | \`${escapeMd(item.path)}:L${item.startLine}\` | ${escapeMd(item.message)} |`,
        ),
      )
    }
    const { docs, tests, configs, sources } = a.unlinkedFiles
    if (docs.length || tests.length || configs.length || sources.length) {
      lines.push('')
      if (docs.length) lines.push(`- **Unlinked docs (${docs.length})**: ${docs.map((p) => `\`${p}\``).join(', ')}`)
      if (tests.length) lines.push(`- **Unlinked tests (${tests.length})**: ${tests.map((p) => `\`${p}\``).join(', ')}`)
      if (configs.length) lines.push(`- **Unlinked configs (${configs.length})**: ${configs.map((p) => `\`${p}\``).join(', ')}`)
      if (sources.length) lines.push(`- **Unlinked sources (${sources.length})**: ${sources.map((p) => `\`${p}\``).join(', ')}`)
    }
  }

  return lines.join('\n') + '\n'
}
