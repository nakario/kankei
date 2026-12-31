import path from 'node:path'
import { Document } from './document'
import { Facts } from './facts'
import { TextBinding } from './model'
import { parseProse } from './prose'

export type SddFramework = 'spec-kit' | 'kiro' | 'openspec'
export type SddPreset = 'sdd' | SddFramework
export type SddDocRole = 'spec' | 'plan' | 'design' | 'tasks' | 'other'

export type SddSpecFile = {
  path: string
  framework: SddFramework
  feature: string
  role: SddDocRole
  isPrimarySpec: boolean
}

export type SddPresetSummary = {
  framework: SddFramework
  displayName: string
  specDir: string
  features: string[]
  primarySpecs: string[]
}

export type RequirementDef = {
  id: string
  kind: 'heading' | 'item'
  start: number
  end: number
  startByte: number
  endByte: number
  startLine: number // 1-based
  endLine: number // 1-based
  label: string
  text: string
}

export type RequirementLookupResult =
  | { status: 'found'; def: RequirementDef }
  | { status: 'ambiguous'; count: number }
  | { status: 'notFound' }

export const SDD_FRAMEWORK_NAMES: Record<SddFramework, string> = {
  'spec-kit': 'GitHub Spec Kit',
  kiro: 'AWS Kiro',
  openspec: 'OpenSpec',
}

// Well-known requirement ID prefixes recognized as bare locators (e.g. `spec.md::FR-001`).
export const KNOWN_REQ_ID_RE = /^(?:FR|NFR|REQ|US|AC|SC|UC|DR|AR|BR|SR|TR|PR|SPEC)-\d+(?:\.\d+)*$/i
// General ID pattern accepted by explicit `path::req=<ID>`.
export const EXPLICIT_REQ_ID_RE = /^[A-Za-z][A-Za-z0-9._-]{1,31}$/

const DOC_MD_RE = /\.(?:md|markdown|mdx)$/i
const MAX_REQ_BYTES = 16384

export function isSddPreset(value: string): value is SddPreset {
  return value === 'sdd' || value === 'spec-kit' || value === 'kiro' || value === 'openspec'
}

export function isProseDoc(doc: Document): boolean {
  return doc.info.format === 'markdown' || doc.info.format === 'text' || /\.(?:rst|adoc|asciidoc)$/i.test(doc.path)
}

function roleFromName(baseLower: string, framework: SddFramework): { role: SddDocRole; isPrimarySpec: boolean } {
  if (framework === 'kiro') {
    if (baseLower === 'requirements.md' || baseLower === 'requirements.markdown') {
      return { role: 'spec', isPrimarySpec: true }
    }
    if (baseLower === 'design.md') return { role: 'design', isPrimarySpec: false }
    if (baseLower === 'tasks.md') return { role: 'tasks', isPrimarySpec: false }
    return { role: 'other', isPrimarySpec: false }
  }
  if (framework === 'openspec') {
    if (baseLower === 'spec.md' || baseLower === 'spec.markdown') return { role: 'spec', isPrimarySpec: true }
    if (baseLower === 'design.md' || baseLower === 'proposal.md') return { role: 'design', isPrimarySpec: false }
    if (baseLower === 'tasks.md') return { role: 'tasks', isPrimarySpec: false }
    return { role: 'other', isPrimarySpec: false }
  }
  // spec-kit
  if (baseLower === 'spec.md' || baseLower === 'spec.markdown' || baseLower === 'constitution.md') {
    return { role: 'spec', isPrimarySpec: true }
  }
  if (baseLower === 'plan.md') return { role: 'plan', isPrimarySpec: false }
  if (baseLower === 'tasks.md') return { role: 'tasks', isPrimarySpec: false }
  if (baseLower === 'data-model.md' || baseLower === 'research.md' || baseLower === 'quickstart.md') {
    return { role: 'design', isPrimarySpec: false }
  }
  return { role: 'other', isPrimarySpec: false }
}

/**
 * Classifies workspace-relative paths belonging to known SDD tool layouts:
 * - GitHub Spec Kit: `.specify/specs/<feature>/*.md`, `.specify/memory/constitution.md`,
 *   or `specs/<feature>/(spec|plan|tasks|data-model|research|quickstart).md`
 * - AWS Kiro: `.kiro/specs/<feature>/*.md`, `.kiro/steering/*.md`
 * - OpenSpec: `openspec/specs/<feature>/*.md`, `openspec/changes/<change>/*.md`
 */
export function classifySddPath(rel: string): SddSpecFile | undefined {
  const norm = rel.replace(/\\/g, '/')
  if (!DOC_MD_RE.test(norm)) return undefined
  const baseLower = path.posix.basename(norm).toLowerCase()

  // GitHub Spec Kit under `.specify/`
  let m = /^\.specify\/specs\/([^/]+)\/.+$/i.exec(norm)
  if (m) {
    const r = roleFromName(baseLower, 'spec-kit')
    return { path: norm, framework: 'spec-kit', feature: m[1], ...r }
  }
  if (/^\.specify\/memory\/constitution\.md$/i.test(norm)) {
    return { path: norm, framework: 'spec-kit', feature: 'constitution', role: 'spec', isPrimarySpec: true }
  }

  // AWS Kiro under `.kiro/`
  m = /^\.kiro\/specs\/([^/]+)\/.+$/i.exec(norm)
  if (m) {
    const r = roleFromName(baseLower, 'kiro')
    return { path: norm, framework: 'kiro', feature: m[1], ...r }
  }
  m = /^\.kiro\/steering\/([^/]+)\.(?:md|markdown|mdx)$/i.exec(norm)
  if (m) {
    return { path: norm, framework: 'kiro', feature: 'steering', role: 'spec', isPrimarySpec: true }
  }

  // OpenSpec under `openspec/`
  m = /^openspec\/specs\/([^/]+)\/.+$/i.exec(norm)
  if (m) {
    const r = roleFromName(baseLower, 'openspec')
    // Files directly under openspec/specs/<feature>/ are canonical specs even if named <feature>.md.
    const isDirect = norm.split('/').length === 4
    return {
      path: norm,
      framework: 'openspec',
      feature: m[1],
      role: r.role === 'other' && isDirect ? 'spec' : r.role,
      isPrimarySpec: r.isPrimarySpec || isDirect,
    }
  }
  m = /^openspec\/changes\/([^/]+)\/.+$/i.exec(norm)
  if (m) {
    const r = roleFromName(baseLower, 'openspec')
    return { path: norm, framework: 'openspec', feature: m[1], role: r.role, isPrimarySpec: false }
  }

  // Root `specs/<feature>/<standard-speckit-file>.md` (common GitHub Spec Kit layout)
  m = /^specs\/([^/]+)\/(spec|plan|tasks|data-model|research|quickstart)\.md$/i.exec(norm)
  if (m) {
    const r = roleFromName(baseLower, 'spec-kit')
    return { path: norm, framework: 'spec-kit', feature: m[1], ...r }
  }

  return undefined
}

export function detectSddPresets(paths: string[]): SddPresetSummary[] {
  const byFramework = new Map<
    SddFramework,
    { specDirs: Set<string>; features: Set<string>; primarySpecs: Set<string> }
  >()
  for (const p of paths) {
    const info = classifySddPath(p)
    if (!info) continue
    let entry = byFramework.get(info.framework)
    if (!entry) {
      entry = { specDirs: new Set(), features: new Set(), primarySpecs: new Set() }
      byFramework.set(info.framework, entry)
    }
    const dirPrefix = info.path.startsWith('.specify/')
      ? '.specify/specs'
      : info.path.startsWith('.kiro/')
        ? '.kiro/specs'
        : info.path.startsWith('openspec/')
          ? 'openspec/specs'
          : 'specs'
    entry.specDirs.add(dirPrefix)
    entry.features.add(info.feature)
    if (info.isPrimarySpec) entry.primarySpecs.add(info.path)
  }

  const order: SddFramework[] = ['spec-kit', 'kiro', 'openspec']
  const out: SddPresetSummary[] = []
  for (const fw of order) {
    const entry = byFramework.get(fw)
    if (!entry) continue
    const specDirs = [...entry.specDirs].sort()
    out.push({
      framework: fw,
      displayName: SDD_FRAMEWORK_NAMES[fw],
      specDir: specDirs[0],
      features: [...entry.features].sort(),
      primarySpecs: [...entry.primarySpecs].sort(),
    })
  }
  return out
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function canonicalReqId(raw: string): string {
  return raw.trim().toUpperCase()
}

function lineIndexForChar(lines: number[], charOffset: number): number {
  let lo = 0
  let hi = lines.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid] <= charOffset) lo = mid + 1
    else hi = mid - 1
  }
  return Math.max(0, hi)
}

function byteToCharOffset(doc: Document, byteOffset: number): number {
  const buf = doc.data
  if (byteOffset <= 0) return 0
  if (byteOffset >= buf.length) return doc.text.length
  return buf.subarray(0, byteOffset).toString('utf8').length
}

function collectHeadingAnchorsByLine(doc: Document): Map<number, { startByte: number; endByte: number; label: string }> {
  const map = new Map<number, { startByte: number; endByte: number; label: string }>()
  const facts = new Facts(doc)
  parseProse(facts, false)
  for (const a of facts.headings.values()) {
    if (a.binding.kind !== 'text') continue
    const b = a.binding as TextBinding
    const startChar = byteToCharOffset(doc, b.start)
    const lineIdx = lineIndexForChar(doc.lines, startChar)
    if (!map.has(lineIdx)) {
      map.set(lineIdx, { startByte: b.start, endByte: b.end, label: a.label })
    }
  }
  return map
}

function detectFrontmatterEndLine(doc: Document): number {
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

function buildRequirementMatchers(targetId?: string) {
  const idPart = targetId ? escapeRegExp(targetId) : '(?:FR|NFR|REQ|US|AC|SC|UC|DR|AR|BR|SR|TR|PR|SPEC)-\\d+(?:\\.\\d+)*'
  const headingRe = new RegExp(
    `^(?:#{1,6}|={1,6})\\s+(?:\\[|\\*\\*|__|\`)?(${idPart})(?:\\]|\\*\\*|__|\`)?(?=\\s*[:\\u2014\\u2013\\-.)]|\\s|$)`,
    'i',
  )
  const listItemRe = new RegExp(
    `^(\\s*)(?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX]\\]\\s+)?(?:\\*\\*|__|\`|\\[)?(${idPart})(?:\\*\\*|__|\`|\\])?(?=\\s*[:\\u2014\\u2013\\-|.]|\\s|$)`,
    'i',
  )
  const tableRowRe = new RegExp(
    `^\\s*\\|\\s*(?:\\*\\*|__|\`|\\[)?(${idPart})(?:\\*\\*|__|\`|\\])?\\s*\\|`,
    'i',
  )
  const paraRe = new RegExp(
    `^\\s*(?:\\*\\*|__|\`|\\[)?(${idPart})(?:\\*\\*|__|\`|\\])?\\s*[:\\u2014\\u2013\\-]\\s+`,
    'i',
  )
  return { headingRe, listItemRe, tableRowRe, paraRe }
}

const HEADING_LINE_RE = /^(?:#{1,6}|={1,6})\s+/
const LIST_START_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+/
const FENCE_RE = /^\s*(```|~~~)/

/**
 * Extracts requirement definitions (e.g. `FR-001`, `REQ-012`) from a prose document.
 * - Heading definitions resolve to the exact heading anchor span (preserving section-body fingerprinting).
 * - Bullet/paragraph/table definitions resolve to the full trimmed requirement block span.
 */
export function extractRequirements(doc: Document, targetId?: string): RequirementDef[] {
  if (!isProseDoc(doc)) return []
  const { headingRe, listItemRe, tableRowRe, paraRe } = buildRequirementMatchers(targetId)
  const lineCount = doc.lines.length
  const frontmatterEnd = detectFrontmatterEndLine(doc)
  let headingAnchors: Map<number, { startByte: number; endByte: number; label: string }> | undefined
  const getHeadingAnchors = () => {
    if (!headingAnchors) headingAnchors = collectHeadingAnchorsByLine(doc)
    return headingAnchors
  }

  const defs: RequirementDef[] = []
  let inFence: string | null = null

  for (let i = frontmatterEnd + 1; i < lineCount; i++) {
    const r = doc.lineRange(i)
    const raw = doc.text.slice(r.start, r.end)
    const fence = FENCE_RE.exec(raw)
    if (fence) {
      if (!inFence) inFence = fence[1]
      else if (raw.trim().startsWith(inFence)) inFence = null
      continue
    }
    if (inFence) continue

    const hm = headingRe.exec(raw)
    if (hm) {
      const id = targetId ? targetId.trim() : canonicalReqId(hm[1])
      const anchorInfo = getHeadingAnchors().get(i)
      // Compute section text (until next heading of same or higher level) for discovery scoring.
      const level = raw.startsWith('#') ? /^#+/.exec(raw)![0].length : /^=+/.exec(raw)![0].length
      let endLineIdx = i
      for (let j = i + 1; j < lineCount; j++) {
        const nr = doc.lineRange(j)
        const nraw = doc.text.slice(nr.start, nr.end)
        if (HEADING_LINE_RE.test(nraw)) {
          const nLevel = nraw.startsWith('#') ? /^#+/.exec(nraw)![0].length : /^=+/.exec(nraw)![0].length
          if (nLevel <= level) break
        }
        endLineIdx = j
      }
      const sectionEndChar = doc.lineRange(endLineIdx).end
      const startByte = anchorInfo ? anchorInfo.startByte : doc.byte(r.start)
      const endByte = anchorInfo ? anchorInfo.endByte : doc.byte(r.end)
      const startChar = anchorInfo ? byteToCharOffset(doc, startByte) : r.start
      const endChar = anchorInfo ? byteToCharOffset(doc, endByte) : r.end
      defs.push({
        id,
        kind: 'heading',
        start: startChar,
        end: endChar,
        startByte,
        endByte,
        startLine: i + 1,
        endLine: endLineIdx + 1,
        label: anchorInfo?.label ?? raw.replace(/^(?:#{1,6}|={1,6})\s+/, '').trim(),
        text: doc.text.slice(r.start, sectionEndChar).trim(),
      })
      continue
    }

    const lm = listItemRe.exec(raw)
    if (lm) {
      const id = targetId ? targetId.trim() : canonicalReqId(lm[2])
      const baseIndent = lm[1].length
      let endLineIdx = i
      for (let j = i + 1; j < lineCount; j++) {
        const nr = doc.lineRange(j)
        const nraw = doc.text.slice(nr.start, nr.end)
        if (!nraw.trim()) break
        if (HEADING_LINE_RE.test(nraw) || FENCE_RE.test(nraw)) break
        const nextList = LIST_START_RE.exec(nraw)
        if (nextList && nextList[1].length <= baseIndent) break
        const indent = /^(\s*)/.exec(nraw)![1].length
        if (indent <= baseIndent && !nextList) break
        endLineIdx = j
      }
      const span = trimmedRange(doc, r.start, doc.lineRange(endLineIdx).end)
      if (span) {
        defs.push({
          id,
          kind: 'item',
          start: span.start,
          end: span.end,
          startByte: span.startByte,
          endByte: span.endByte,
          startLine: i + 1,
          endLine: endLineIdx + 1,
          label: id,
          text: span.text,
        })
      }
      i = endLineIdx
      continue
    }

    const tm = tableRowRe.exec(raw)
    if (tm) {
      const id = targetId ? targetId.trim() : canonicalReqId(tm[1])
      const span = trimmedRange(doc, r.start, r.end)
      if (span) {
        defs.push({
          id,
          kind: 'item',
          start: span.start,
          end: span.end,
          startByte: span.startByte,
          endByte: span.endByte,
          startLine: i + 1,
          endLine: i + 1,
          label: id,
          text: span.text,
        })
      }
      continue
    }

    const pm = paraRe.exec(raw)
    if (pm) {
      const id = targetId ? targetId.trim() : canonicalReqId(pm[1])
      let endLineIdx = i
      for (let j = i + 1; j < lineCount; j++) {
        const nr = doc.lineRange(j)
        const nraw = doc.text.slice(nr.start, nr.end)
        if (!nraw.trim() || HEADING_LINE_RE.test(nraw) || LIST_START_RE.test(nraw) || FENCE_RE.test(nraw)) break
        if (paraRe.test(nraw)) break
        endLineIdx = j
      }
      const span = trimmedRange(doc, r.start, doc.lineRange(endLineIdx).end)
      if (span) {
        defs.push({
          id,
          kind: 'item',
          start: span.start,
          end: span.end,
          startByte: span.startByte,
          endByte: span.endByte,
          startLine: i + 1,
          endLine: endLineIdx + 1,
          label: id,
          text: span.text,
        })
      }
      i = endLineIdx
    }
  }

  return defs
}

function trimmedRange(doc: Document, rawStart: number, rawEnd: number) {
  let s = doc.text.slice(rawStart, rawEnd)
  const lead = s.length - s.trimStart().length
  const start = rawStart + lead
  s = s.trim()
  if (!s) return undefined
  const end = start + s.length
  const startByte = doc.byte(start)
  const endByte = doc.byte(end)
  if (endByte <= startByte || endByte - startByte > MAX_REQ_BYTES) return undefined
  return { start, end, startByte, endByte, text: s }
}

export function findRequirementSpan(doc: Document, rawId: string): RequirementLookupResult {
  const trimmed = rawId.trim()
  if (!EXPLICIT_REQ_ID_RE.test(trimmed)) return { status: 'notFound' }
  const matches = extractRequirements(doc, trimmed)
  if (matches.length === 0) return { status: 'notFound' }
  if (matches.length === 1) return { status: 'found', def: matches[0] }
  // Prefer a single heading definition when the ID is also listed in a summary table/bullet.
  const headings = matches.filter((m) => m.kind === 'heading')
  if (headings.length === 1) return { status: 'found', def: headings[0] }
  return { status: 'ambiguous', count: matches.length }
}
