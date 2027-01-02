import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Anchor, Graph, TextBinding, durable } from './model'
import { Document } from './document'
import { Workspace } from './storage'
import { findCachedFacts, isTestFile, loadParseCache } from './adapters'
import { slug } from './prose'
import { locate } from './actions'
import { ensureSyncedIndex } from './relocate'
import { inspectAllTargets, resolveCommandSpec } from './install'
import { isStructuredFile, parseStructuredSections } from './structured'
import {
  SddFramework,
  SddPreset,
  SddPresetSummary,
  SddSpecFile,
  classifySddPath,
  detectSddPresets,
  extractRequirements,
} from './sdd'
import { formatWebSectionLocators, hasRenderedWebCopy, isWebPageFile } from './webpage'
import { parseCodeComments } from './code'
import {
  CommentKind,
  CommentRefKind,
  ExtractedCommentBlock,
  LspDocSupport,
  commentBlocksFromSerialized,
  commentProfileFor,
  detectContractCues,
  extractCommentRefs,
  extractGenericCodeComments,
} from './comments'
import {
  CustomLanguageConfig,
  findCustomLanguageById,
  isBuiltinCodeFormat,
  isCodeFormat,
  isCustomManifestFile,
} from './languages'

export type DiscoveryLayer = 'tokens' | 'references' | 'git-cochange'

export type DiscoverOptions = {
  limit?: number
  minScore?: number
  pathPrefix?: string
  preset?: SddPreset
  useGit?: boolean
  gitCommits?: number
  includeExisting?: boolean
  homeDir?: string
  platform?: NodeJS.Platform
}

export type DiscoverCandidate = {
  from: string
  rel: 'explains' | 'specifies'
  to: string
  docPath: string
  codePath: string
  docLabel: string
  codeLabel: string
  docExcerpt: string
  codeExcerpt: string
  score: number
  confidence: 'high' | 'medium'
  layers: DiscoveryLayer[]
  reasons: string[]
  suggestedNote: string
  reqId?: string
  sddFramework?: SddFramework
  suggestedShard?: string
}

export type DetectedAgentSummary = {
  id: string
  displayName: string
  configured: boolean
}

export type WebPageSummary = {
  path: string
  totalSections: number
  sampleLocator: string
  sampleSections: string[]
}

export type CommentRefCandidate = {
  from: string
  to?: string
  candidateTargets?: string[]
  rel: 'references' | 'explains'
  sourcePath: string
  sourceLang: string
  commentKind: CommentKind
  lspDocSupport: LspDocSupport
  refKind: CommentRefKind
  refText: string
  line: number
  commentExcerpt: string
  targetPath?: string
  targetLabel?: string
  targetExcerpt?: string
  hasContractCue: boolean
  contractCues: string[]
  score: number
  confidence: 'high' | 'medium'
  reasons: string[]
  suggestedNote: string
}

export type DiscoverReport = {
  mode: 'starter' | 'expand'
  preset?: SddPreset
  existingDurableLinks: number
  scannedDocs: number
  scannedCode: number
  gitCommitsScanned: number
  totalCandidates: number
  sddPresets: SddPresetSummary[]
  candidates: DiscoverCandidate[]
  detectedAgents: DetectedAgentSummary[]
  webPages: WebPageSummary[]
  commentReferences: CommentRefCandidate[]
}

const DOC_EXT_RE = /\.(md|markdown|mdx|rst|adoc|asciidoc)$/i
const MANIFEST_NAMES = new Set(['pom.xml', 'pyproject.toml', 'package.json', 'cargo.toml', 'go.mod', 'action.yml'])

// Minimal hard exclusions: release-history snapshots, legal/meta files, and test fixtures/snapshots.
// Translations, templates, and legacy versioned docs are NOT hard-excluded; they are ranked via priority weights.
const EXCLUDED_DOC_DIR_RE = /(^|\/)(?:changelogs?|changelog_unreleased|release[-_]?notes|\.(?:agents|claude|codex|cursor|gemini))\//i
const EXCLUDED_DOC_FILE_RE =
  /(^|\/)(?:[^/]*changelog[^/]*|changes|history|releases|release[-_]?notes|news|license|copying|third[-_]?party[-_]?notices|notice|authors|code_of_conduct|contributing|pull_request_template|issue_template)(\.[^/]*)?$/i
const EXCLUDED_FIXTURE_RE =
  /(^|\/)(?:__fixtures__|fixtures|testdata|mdtest|snapshots?|benchmarks?|bench|playground|evals?|blog|__tests__)\//i
const EXCLUDED_TEST_DOC_RE = /(^|\/)tests?\/[^/]+\//i
const EXCLUDED_CODE_RE =
  /(^|\/)(?:benchmarks?|bench|fixtures|__fixtures__|testdata|playground|mocks?|__mocks__|evals?)\//i

// Explicit non-English locale codes so docs/en/, docs/api/, docs/go/, docs/ui/, etc. are never misclassified.
const NON_EN_LOCALE_CODES = new Set([
  'af',
  'ar',
  'az',
  'bg',
  'bn',
  'ca',
  'cs',
  'cy',
  'da',
  'de',
  'el',
  'em',
  'es',
  'et',
  'eu',
  'fa',
  'fi',
  'fr',
  'ga',
  'gl',
  'he',
  'hi',
  'hr',
  'hu',
  'hy',
  'id',
  'is',
  'it',
  'ja',
  'ka',
  'ko',
  'lt',
  'lv',
  'mk',
  'mn',
  'ms',
  'nb',
  'ne',
  'nl',
  'no',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sq',
  'sr',
  'sv',
  'ta',
  'te',
  'th',
  'tr',
  'uk',
  'ur',
  'vi',
  'yo',
  'zh',
])

function isNonEnLocaleToken(raw: string): boolean {
  const normalized = raw.replace('_', '-')
  const parts = normalized.split('-')
  const primary = parts[0].toLowerCase()
  if (primary === 'en') return false
  if (NON_EN_LOCALE_CODES.has(primary)) return true
  // Also recognize ISO-639-3 language + uppercase region tags such as `ckb-IR` or `fil-PH`.
  if (parts.length === 2 && /^[a-z]{3}$/.test(primary) && /^[A-Z]{2}$/.test(parts[1])) return true
  return false
}

export function isTranslationDoc(rel: string): boolean {
  // Directory-based locale under docs/, doc/, i18n/, l10n/: e.g. docs/ja/..., docs/zh-hant/..., docs/ckb-IR/...
  const dirMatch = /(^|\/)(?:docs?|i18n|l10n)\/([a-z]{2,3}(?:[-_][a-zA-Z0-9]{2,4})?)\//i.exec(rel)
  if (dirMatch && isNonEnLocaleToken(dirMatch[2])) return true
  // Filename-suffix locale: e.g. README.ja.md, doc/README-ja.md, README_ZH.md, README_zh-CN.md
  const base = path.posix.basename(rel)
  const suffixMatch = /[._-]([a-z]{2,3}(?:[-_][a-zA-Z0-9]{2,4})?)\.(?:md|markdown|mdx|rst|adoc|asciidoc)$/i.exec(base)
  if (suffixMatch && isNonEnLocaleToken(suffixMatch[1])) return true
  return false
}

const TEMPLATE_OR_EXAMPLE_RE = /(^|\/)(?:templates?|template-[^/]+|examples?|demos?)\//i
const VERSIONED_DOC_RE = /(^|\/)(?:versioned_docs|docs-v\d+)\//i

function monorepoPackageRoot(rel: string): string | undefined {
  const m = /^((?:packages|crates|apps|modules|libs|services|plugins)\/[^/]+)\//i.exec(rel)
  return m?.[1].toLowerCase()
}

function versionedDirOf(rel: string): { prefix: string; num: number } | undefined {
  const m = /^(.*\/)?v(\d+)\//i.exec(rel)
  if (!m) return undefined
  return { prefix: (m[1] ?? '').toLowerCase(), num: Number(m[2]) }
}

function detectLegacyVersionDirs(docPaths: string[]): Set<string> {
  const maxByPrefix = new Map<string, number>()
  for (const p of docPaths) {
    const v = versionedDirOf(p)
    if (!v) continue
    const prev = maxByPrefix.get(v.prefix) ?? -1
    if (v.num > prev) maxByPrefix.set(v.prefix, v.num)
  }
  const legacy = new Set<string>()
  for (const p of docPaths) {
    const v = versionedDirOf(p)
    if (!v) continue
    const max = maxByPrefix.get(v.prefix)
    if (max !== undefined && v.num < max) legacy.add(`${v.prefix}v${v.num}/`)
  }
  return legacy
}

function isLegacyVersionedDoc(rel: string, legacyDirs: Set<string>): boolean {
  if (VERSIONED_DOC_RE.test(rel)) return true
  const v = versionedDirOf(rel)
  if (v && legacyDirs.has(`${v.prefix}v${v.num}/`)) return true
  return false
}

function pathAffinityMultiplier(docPath: string, codePath: string): number {
  const dPkg = monorepoPackageRoot(docPath)
  const cPkg = monorepoPackageRoot(codePath)
  if (dPkg && cPkg) {
    return dPkg === cPkg ? 1.18 : 0.72
  }
  if (TEMPLATE_OR_EXAMPLE_RE.test(docPath) && !TEMPLATE_OR_EXAMPLE_RE.test(codePath)) {
    return 0.65
  }
  const dDir = path.posix.dirname(docPath)
  const cDir = path.posix.dirname(codePath)
  if (dDir !== '.' && cDir !== '.') {
    const dTop = dDir.split('/')[0]
    const cTop = cDir.split('/')[0]
    if (dTop === cTop) return 1.08
  }
  return 1.0
}

const GENERIC_ENV_TOKENS = new Set([
  'UTF_8',
  'UTF_16',
  'ISO_8859',
  'HTTP_OK',
  'NODE_ENV',
  'NODE_OPTIONS',
  'CI_COMMIT',
  'GITHUB_TOKEN',
  'GITHUB_ACTIONS',
  'GITHUB_REF',
  'GITHUB_SHA',
  'GITHUB_WORKSPACE',
  'GITHUB_OUTPUT',
  'GITHUB_EVENT_PATH',
  'GITHUB_STEP_SUMMARY',
  'GITHUB_REPOSITORY',
  'GITHUB_API_URL',
  'RUNNER_TEMP',
  'HOME_DIR',
  'MAX_VALUE',
  'MIN_VALUE',
  'PULL_REQUEST',
  'OPEN_SOURCE',
  'MIT_LICENSE',
  'APACHE_LICENSE',
  'README_MD',
  'TODO_FIX',
  'EXIT_CODE',
  'STATUS_CODE',
  'ERROR_CODE',
  'CONTENT_TYPE',
  'USER_AGENT',
  'LOCAL_HOST',
  'TRUE_FALSE',
  'KEY_VALUE',
  'LINE_NUMBER',
  'FILE_PATH',
  'API_KEY',
  'SECRET_KEY',
  'ACCESS_TOKEN',
])

const GENERIC_FLAGS = new Set([
  '--help',
  '--version',
  '--verbose',
  '--quiet',
  '--debug',
  '--output',
  '--input',
  '--force',
  '--json',
  '--format',
  '--config',
  '--file',
  '--all',
  '--yes',
  '--no-color',
  '--color',
  '--dry-run',
  '--watch',
  '--port',
  '--host',
  '--root',
  '--cwd',
  '--dir',
  '--path',
  '--name',
  '--type',
  '--mode',
  '--target',
  '--check',
  '--fix',
  '--init',
  '--list',
  '--info',
  '--warn',
  '--error',
  '--silent',
  '--stdin',
  '--stdout',
  '--stderr',
  '--save',
  '--save-dev',
  '--global',
  '--local',
  '--prod',
  '--dev',
  '--test',
  '--only',
  '--ignore',
  '--include',
  '--exclude',
  '--filter',
  '--limit',
  '--offset',
  '--sort',
  '--reverse',
])

const DOTTED_BAD_EXT = /\.(?:md|markdown|mdx|rst|adoc|asciidoc|txt|json|ya?ml|toml|xml|html?|css|scss|svg|png|jpe?g|webp|gif|pdf|ts|tsx|js|jsx|mjs|cjs|py|pyi|go|rs|java|kt|c|cc|cpp|h|hpp|sh|bash|zsh|ps1|bat|cmd|lock|log|gz|tgz|zip|tar|vsix|jar|whl|exe|dll|so|dylib|com|org|net|io|dev|rs|app|edu|gov|gg|ai|co|me|info)$/i

function isDiscoverDoc(rel: string): boolean {
  if (!DOC_EXT_RE.test(rel)) return false
  if (EXCLUDED_DOC_DIR_RE.test(rel)) return false
  if (EXCLUDED_DOC_FILE_RE.test(rel)) return false
  if (EXCLUDED_FIXTURE_RE.test(rel)) return false
  if (EXCLUDED_TEST_DOC_RE.test(rel)) return false
  return true
}

function isDiscoverCode(
  rel: string,
  format: string,
  customLanguages?: CustomLanguageConfig[],
  extraFormats?: Set<string>,
): boolean {
  if (!isCodeFormat(format, customLanguages, extraFormats)) return false
  if (isTestFile(rel, customLanguages)) return false
  if (EXCLUDED_CODE_RE.test(rel)) return false
  return true
}

function isManifestFile(rel: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const depth = rel.split('/').length
  if (depth > 2) return false
  return (
    MANIFEST_NAMES.has(path.posix.basename(rel).toLowerCase()) ||
    isCustomManifestFile(rel, customLanguages)
  )
}

function normalizePathPrefix(prefix?: string): string | undefined {
  if (!prefix) return undefined
  const clean = prefix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  return clean || undefined
}

function matchesPrefix(rel: string, prefix?: string): boolean {
  if (!prefix) return true
  return rel === prefix || rel.startsWith(prefix + '/')
}

type DocUnit = {
  key: string
  path: string
  anchor?: Anchor
  locator: string
  label: string
  startLine: number
  endLine: number
  text: string
  excerpt: string
  isHeading: boolean
  isTranslation: boolean
  reqId?: string
  sdd?: SddSpecFile
}

type CodeUnit = {
  key: string
  path: string
  anchor?: Anchor
  locator: string
  label: string
  startLine: number
  endLine: number
  text: string
  excerpt: string
  isManifest: boolean
}

type TokenHit = {
  token: string
  kind: 'env' | 'dotted' | 'flag' | 'manifest'
  weight: number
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

function excerptOf(text: string, maxLen = 140): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length <= maxLen ? oneLine : oneLine.slice(0, maxLen - 1) + '…'
}

function lineRangeLocator(rel: string, startLine1: number, endLine1: number): string {
  return startLine1 === endLine1 ? `${rel}::L${startLine1}` : `${rel}::L${startLine1}-L${endLine1}`
}

function buildDocUnits(ws: Workspace, g: Graph, docPaths: string[]): Map<string, DocUnit[]> {
  const anchorsByPath = new Map<string, Anchor[]>()
  for (const a of g.anchors) {
    if (a.status !== 'resolved' || a.binding.kind !== 'text') continue
    if (a.kind !== 'heading' && a.kind !== 'paragraph') continue
    const list = anchorsByPath.get(a.path)
    if (list) list.push(a)
    else anchorsByPath.set(a.path, [a])
  }

  const unitsByPath = new Map<string, DocUnit[]>()
  for (const p of docPaths) {
    let doc: Document
    try {
      doc = ws.read(p)
    } catch {
      continue
    }
    const isTranslation = isTranslationDoc(p)
    const sdd = classifySddPath(p)
    const items = (anchorsByPath.get(p) ?? []).slice().sort((a, b) => {
      const as = (a.binding as TextBinding).start
      const bs = (b.binding as TextBinding).start
      return as - bs
    })
    const headings = items.filter((a) => a.kind === 'heading')
    const paragraphs = items.filter((a) => a.kind === 'paragraph')

    // Compute heading section spans (from heading line until next heading line).
    const headingInfos = headings.map((h, idx) => {
      const b = h.binding as TextBinding
      const startChar = byteToCharOffset(doc, b.start)
      const startLine = lineIndexForChar(doc.lines, startChar)
      const nextH = headings[idx + 1]
      const endChar = nextH ? byteToCharOffset(doc, (nextH.binding as TextBinding).start) : doc.text.length
      const endLine = Math.max(startLine, lineIndexForChar(doc.lines, Math.max(startChar, endChar - 1)))
      const sectionText = doc.text.slice(startChar, endChar)
      const sectionLines = endLine - startLine + 1
      return { h, startChar, endChar, startLine, endLine, sectionText, sectionLines }
    })

    // Build slug uniqueness map for #heading locators.
    const slugCounts = new Map<string, number>()
    for (const hi of headingInfos) {
      const s = slug(hi.h.label)
      slugCounts.set(s, (slugCounts.get(s) ?? 0) + 1)
    }

    const units: DocUnit[] = []
    const coveredRanges: [number, number][] = []
    const reqHeadingStarts = new Set<number>()

    // Extract fine-grained requirement definitions (FR-###, REQ-###, etc.) first.
    const reqs = extractRequirements(doc)
    const reqCounts = new Map<string, number>()
    const reqHeadingCounts = new Map<string, number>()
    for (const req of reqs) {
      reqCounts.set(req.id, (reqCounts.get(req.id) ?? 0) + 1)
      if (req.kind === 'heading') reqHeadingCounts.set(req.id, (reqHeadingCounts.get(req.id) ?? 0) + 1)
    }
    const itemReqs = reqs.filter((r) => r.kind === 'item')

    for (const req of reqs) {
      const total = reqCounts.get(req.id) ?? 0
      const headingCount = reqHeadingCounts.get(req.id) ?? 0
      const uniqueReqLocator = total === 1 || (req.kind === 'heading' && headingCount === 1)
      const matchedHeading =
        req.kind === 'heading'
          ? headingInfos.find((hi) => (hi.h.binding as TextBinding).start === req.startByte)
          : undefined
      if (req.kind === 'heading' && matchedHeading) {
        reqHeadingStarts.add(matchedHeading.startChar)
        coveredRanges.push([matchedHeading.startChar, matchedHeading.endChar])
      } else {
        coveredRanges.push([req.start, req.end])
      }
      const locator = uniqueReqLocator
        ? `${p}::req=${req.id}`
        : lineRangeLocator(p, req.startLine, req.kind === 'heading' ? req.startLine : req.endLine)
      units.push({
        key: `${p}\0req:${req.id}@${req.startByte}`,
        path: p,
        anchor: matchedHeading?.h,
        locator,
        label: req.label,
        startLine: req.startLine,
        endLine: req.endLine,
        text: req.text,
        excerpt: excerptOf(req.text),
        isHeading: req.kind === 'heading',
        isTranslation,
        reqId: req.id,
        sdd,
      })
    }

    // Prefer focused section headings (not whole-file top titles, <= 50 lines) as units.
    for (let idx = 0; idx < headingInfos.length; idx++) {
      const hi = headingInfos[idx]
      if (reqHeadingStarts.has(hi.startChar)) continue
      // Skip parent container headings (e.g. "## Functional Requirements") that hold multiple requirement items.
      const containedReqs = itemReqs.filter((r) => r.start >= hi.startChar && r.end <= hi.endChar)
      if (containedReqs.length >= 2) continue
      const isFileTopTitle = idx === 0 && hi.startLine <= 2 && hi.sectionLines > 20 && headingInfos.length > 1
      if (isFileTopTitle || hi.sectionLines > 50 || hi.sectionText.length > 4000) continue
      const sl = slug(hi.h.label)
      const canUseHash = sl.length > 0 && (slugCounts.get(sl) ?? 0) === 1
      const locator = canUseHash ? `${p}::#${sl}` : lineRangeLocator(p, hi.startLine + 1, hi.startLine + 1)
      units.push({
        key: `${p}\0h:${hi.h.id}`,
        path: p,
        anchor: hi.h,
        locator,
        label: hi.h.label,
        startLine: hi.startLine + 1,
        endLine: hi.endLine + 1,
        text: hi.sectionText,
        excerpt: excerptOf(hi.sectionText),
        isHeading: true,
        isTranslation,
        sdd,
      })
      coveredRanges.push([hi.startChar, hi.endChar])
    }

    // Add paragraph units for content not inside a focused heading section (e.g. intro paragraphs or long sections).
    for (const para of paragraphs) {
      const b = para.binding as TextBinding
      const startChar = byteToCharOffset(doc, b.start)
      const endChar = byteToCharOffset(doc, b.end)
      if (coveredRanges.some(([cs, ce]) => startChar >= cs && endChar <= ce)) continue
      if (b.exact.trim().length < 20) continue
      const startLine = lineIndexForChar(doc.lines, startChar)
      const endLine = lineIndexForChar(doc.lines, Math.max(startChar, endChar - 1))
      units.push({
        key: `${p}\0p:${para.id}`,
        path: p,
        anchor: para,
        locator: lineRangeLocator(p, startLine + 1, endLine + 1),
        label: para.label,
        startLine: startLine + 1,
        endLine: endLine + 1,
        text: b.exact,
        excerpt: excerptOf(b.exact),
        isHeading: false,
        isTranslation,
        sdd,
      })
    }

    if (units.length) unitsByPath.set(p, units)
  }

  return unitsByPath
}

function isRustTestDefinition(doc: Document, startLine: number): boolean {
  const minLine = Math.max(0, startLine - 6)
  for (let ln = startLine - 1; ln >= minLine; ln--) {
    const r = doc.lineRange(ln)
    const trimmed = doc.text.slice(r.start, r.end).trim()
    if (!trimmed || trimmed.startsWith('//')) continue
    if (/^#\[(?:[\w:]*::)?test(?:\s*\(|])/.test(trimmed) || /^#\[cfg\s*\(\s*test\s*\)\]/.test(trimmed)) {
      return true
    }
    if (!trimmed.startsWith('#[')) break
  }
  return false
}

function buildCodeUnits(ws: Workspace, g: Graph, codePaths: string[], manifestPaths: string[]): Map<string, CodeUnit[]> {
  const defsByPath = new Map<string, Anchor[]>()
  for (const a of g.anchors) {
    if (a.status !== 'resolved' || a.kind !== 'definition' || a.binding.kind !== 'text') continue
    const list = defsByPath.get(a.path)
    if (list) list.push(a)
    else defsByPath.set(a.path, [a])
  }

  const unitsByPath = new Map<string, CodeUnit[]>()

  for (const p of codePaths) {
    let doc: Document
    try {
      doc = ws.read(p)
    } catch {
      continue
    }
    const defs = (defsByPath.get(p) ?? []).slice().sort((a, b) => {
      return (a.binding as TextBinding).start - (b.binding as TextBinding).start
    })
    if (!defs.length) {
      if (!isBuiltinCodeFormat(doc.info.format) && doc.text && doc.data.length <= 256 * 1024) {
        const units: CodeUnit[] = []
        const windowSize = doc.lines.length <= 60 ? doc.lines.length : 40
        for (let start = 0; start < doc.lines.length; start += windowSize) {
          const end = Math.min(doc.lines.length - 1, start + windowSize - 1)
          const sOff = doc.lineRange(start).start
          const eOff = doc.lineRange(end).end
          const slice = doc.text.slice(sOff, eOff)
          if (!slice.trim()) continue
          units.push({
            key: `${p}\0w:${start + 1}-${end + 1}`,
            path: p,
            locator: lineRangeLocator(p, start + 1, end + 1),
            label: `${path.posix.basename(p)} (L${start + 1}-L${end + 1})`,
            startLine: start + 1,
            endLine: end + 1,
            text: slice,
            excerpt: excerptOf(slice),
            isManifest: false,
          })
        }
        if (units.length) unitsByPath.set(p, units)
      }
      continue
    }

    const isRust = doc.info.format === 'rust'
    const labelCounts = new Map<string, number>()
    for (const d of defs) labelCounts.set(d.label, (labelCounts.get(d.label) ?? 0) + 1)

    const units: CodeUnit[] = []
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i]
      const b = d.binding as TextBinding
      const startChar = byteToCharOffset(doc, b.start)
      const startLine = lineIndexForChar(doc.lines, startChar)
      if (isRust && isRustTestDefinition(doc, startLine)) continue
      const lineStartChar = doc.lines[startLine] ?? startChar
      const nextDef = defs[i + 1]
      const rawEndChar = nextDef ? byteToCharOffset(doc, (nextDef.binding as TextBinding).start) : doc.text.length
      // Cap each definition's text slice to avoid huge trailing gaps.
      const maxEndLine = Math.min(doc.lines.length - 1, startLine + 160)
      const cappedEndChar = Math.min(rawEndChar, doc.lineRange(maxEndLine).end)
      const endChar = Math.max(byteToCharOffset(doc, b.end), cappedEndChar)
      const endLine = lineIndexForChar(doc.lines, Math.max(lineStartChar, endChar - 1))
      const slice = doc.text.slice(lineStartChar, endChar)
      const uniqueLabel = (labelCounts.get(d.label) ?? 0) === 1
      const locator = uniqueLabel ? `${p}::${d.label}` : `${p}::${d.label}@L${startLine + 1}`
      const firstLine = doc.text.slice(doc.lineRange(startLine).start, doc.lineRange(startLine).end)
      units.push({
        key: `${p}\0d:${d.id}`,
        path: p,
        anchor: d,
        locator,
        label: d.label,
        startLine: startLine + 1,
        endLine: endLine + 1,
        text: slice,
        excerpt: excerptOf(firstLine),
        isManifest: false,
      })
    }
    if (units.length) unitsByPath.set(p, units)
  }

  for (const p of manifestPaths) {
    let doc: Document
    try {
      doc = ws.read(p)
    } catch {
      continue
    }
    if (doc.data.length > 256 * 1024) continue
    const units: CodeUnit[] = []
    if (isStructuredFile(p)) {
      const sections = parseStructuredSections(doc).filter((s) => s.depth === 0 && Buffer.byteLength(s.exact) <= 16384)
      for (const s of sections) {
        units.push({
          key: `${p}\0s:${s.key}`,
          path: p,
          locator: `${p}::${s.key}`,
          label: `${path.posix.basename(p)}::${s.key}`,
          startLine: s.startLine,
          endLine: s.endLine,
          text: s.exact,
          excerpt: excerptOf(s.exact),
          isManifest: true,
        })
      }
    }
    if (!units.length) {
      // Split non-structured manifests into focused ~25-line windows or keep whole if small.
      const windowSize = 25
      for (let start = 0; start < doc.lines.length; start += windowSize) {
        const end = Math.min(doc.lines.length - 1, start + windowSize - 1)
        const sOff = doc.lineRange(start).start
        const eOff = doc.lineRange(end).end
        const slice = doc.text.slice(sOff, eOff)
        if (!slice.trim()) continue
        units.push({
          key: `${p}\0m:${start + 1}-${end + 1}`,
          path: p,
          locator: lineRangeLocator(p, start + 1, end + 1),
          label: `${path.posix.basename(p)} (L${start + 1}-L${end + 1})`,
          startLine: start + 1,
          endLine: end + 1,
          text: slice,
          excerpt: excerptOf(slice),
          isManifest: true,
        })
      }
    }
    if (units.length) unitsByPath.set(p, units)
  }

  return unitsByPath
}

const DOTTED_IGNORED_PREFIX_RE =
  /^(?:www|http|https|docs|api|github|gitlab|npmjs|pypi|crates|maven|org\.apache|org\.junit|org\.slf4j|org\.xml|org\.w3c|java\.lang|java\.util|java\.io|java\.nio|java\.net|java\.time|javax\.|jakarta\.|std\.|node\.|self\.|this\.|import\.meta\.|process\.env\.|tseslint\.|eslint\.|globalthis\.|object\.|array\.|string\.|number\.|math\.|json\.|promise\.|reflect\.|symbol\.|console\.|window\.|document\.|with\.|steps\.|jobs\.|runner\.|matrix\.|secrets\.|needs\.|inputs\.|outputs\.|env\.|vars\.)/i

function isCommentLineAt(text: string, idx: number): boolean {
  const lineStart = text.lastIndexOf('\n', idx) + 1
  const trimmed = text.slice(lineStart, idx).trimStart()
  // Exclude `///` Rust doc comments (used by clap #[arg] definitions) while catching `// `, `/*`, `*`, `# `.
  if (trimmed.startsWith('///')) return false
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#')
}

function extractContractTokens(text: string, isManifest: boolean, isCode = false): (TokenHit & { commentOnly?: boolean })[] {
  const seen = new Map<string, TokenHit & { commentOnly?: boolean }>()
  const add = (token: string, kind: TokenHit['kind'], weight: number, inComment = false) => {
    const prev = seen.get(token)
    if (!prev) {
      seen.set(token, { token, kind, weight, ...(inComment ? { commentOnly: true } : {}) })
    } else {
      if (prev.weight < weight) prev.weight = weight
      if (!inComment) prev.commentOnly = false
    }
  }

  // 1. Environment variables & UPPER_SNAKE constants
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]{1,}(?:_[A-Z0-9]+)+)\b/g)) {
    const tok = m[1]
    if (tok.length < 6 || tok.length > 64) continue
    if (GENERIC_ENV_TOKENS.has(tok)) continue
    if (/^[A-Z]_[A-Z]$/.test(tok)) continue
    const idx = m.index ?? 0
    const ctx = text.slice(Math.max(0, idx - 32), idx + tok.length + 16)
    const envBoost = /\b(?:env|environ|getenv|var_os|process\.env|config\[)/i.test(ctx) ? 1.0 : 0
    add(tok, 'env', 4.5 + envBoost, isCode && !isManifest && isCommentLineAt(text, idx))
  }

  // 2. Namespaced / dotted domain identifiers (event types, config keys, error codes).
  // Skip dotted tokens on build manifests (e.g. Maven groupId in pom.xml) to avoid dependency-coordinate noise.
  if (!isManifest) {
    for (const m of text.matchAll(/(?<![/@\w-])([a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*){2,})\b/g)) {
      const tok = m[1]
      if (tok.length < 10 || tok.length > 96) continue
      if (DOTTED_BAD_EXT.test(tok)) continue
      if (DOTTED_IGNORED_PREFIX_RE.test(tok)) continue
      add(tok, 'dotted', 5.0, isCode && isCommentLineAt(text, m.index ?? 0))
    }
  }

  // 3. CLI flags (--some-flag)
  for (const m of text.matchAll(/(?<![a-zA-Z0-9_-])(--[a-z][a-z0-9-]{2,})\b/g)) {
    const tok = m[1]
    if (tok.length < 5 || tok.length > 48) continue
    if (GENERIC_FLAGS.has(tok)) continue
    add(tok, 'flag', 3.4, isCode && !isManifest && isCommentLineAt(text, m.index ?? 0))
  }

  // 4. Build / platform compatibility markers (e.g. Android API level, requires-python, rust-version)
  if (/android[\s_-]*api[\s_-]*level/i.test(text)) {
    add('compat:android-api-level', 'manifest', isManifest ? 4.5 : 4.2)
  }
  if (/(?:requires[-_ ]python|minimum python|python\s*>=\s*3\.\d+)/i.test(text)) {
    add('compat:requires-python', 'manifest', isManifest ? 3.8 : 3.5)
  }
  if (/(?:rust-version|msrv|minimum supported rust)/i.test(text)) {
    add('compat:rust-msrv', 'manifest', isManifest ? 4.0 : 3.8)
  }

  return [...seen.values()]
}

type DocRef = {
  symbol: string
  qualifier?: string
  weight: number
  kind: string
}

const GENERIC_IDENT_WORDS = new Set([
  'config',
  'default',
  'options',
  'params',
  'result',
  'status',
  'output',
  'input',
  'client',
  'server',
  'request',
  'response',
  'handler',
  'context',
  'logger',
  'format',
  'parser',
  'render',
  'create',
  'update',
  'delete',
  'remove',
  'insert',
  'select',
  'search',
  'filter',
  'export',
  'import',
  'module',
  'plugin',
  'target',
  'source',
  'object',
  'string',
  'number',
  'boolean',
  'method',
  'return',
  'errors',
  'readme',
])

const QUALIFIED_IGNORE_QUAL = new Set([
  'import',
  'self',
  'this',
  'super',
  'cls',
  'window',
  'document',
  'process',
  'console',
  'math',
  'object',
  'array',
  'string',
  'number',
  'promise',
  'json',
  'reflect',
  'symbol',
  'globalthis',
  'date',
  'regexp',
  'error',
  'map',
  'set',
  'buffer',
  'url',
  'http',
  'https',
  'fs',
  'path',
  'os',
  'io',
  'sys',
  're',
  'fmt',
  'net',
  'time',
  'sync',
  'strings',
  'bytes',
  'bufio',
  'strconv',
  'errors',
  'context',
  'testing',
  'log',
  'sql',
  'encoding',
  'filepath',
  'flag',
  'runtime',
  'sort',
  'slices',
  'maps',
  'typing',
  'collections',
  'itertools',
  'functools',
  'pathlib',
  'subprocess',
  'argparse',
  'unittest',
  'pytest',
  'asyncio',
  'dataclasses',
  'enum',
  'abc',
  'inspect',
  'logging',
  'shutil',
  'tempfile',
  'urllib',
  'locale',
  'timezone',
  'system',
  'arrays',
  'files',
  'paths',
  'thread',
  'optional',
  'stream',
  'integer',
  'long',
  'double',
  'boolean',
  'character',
  'class',
  'objects',
  'collectors',
  'duration',
  'instant',
  'localdate',
  'localdatetime',
  'pattern',
  'matcher',
  'describe',
  'it',
  'test',
  'expect',
  'vi',
  'jest',
  'assert',
  'page',
  'browser',
  'locator',
  'screen',
  'user',
  'fireevent',
  'with',
  'lint',
  'std',
  'core',
  'alloc',
  'vec',
  'option',
  'result',
  'box',
  'rc',
  'arc',
  'cell',
  'str',
  'env',
  'db',
  'req',
  'res',
  'ctx',
  'err',
  'cfg',
  'opt',
  'opts',
  'args',
  'tseslint',
  'eslint',
])

const QUALIFIED_IGNORE_SYM = new Set([
  'json',
  'yaml',
  'yml',
  'toml',
  'xml',
  'html',
  'css',
  'scss',
  'md',
  'mdx',
  'rst',
  'adoc',
  'asciidoc',
  'txt',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'pyi',
  'go',
  'rs',
  'java',
  'sh',
  'lock',
  'log',
  'csv',
  'sql',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'svg',
  'exe',
  'dll',
  'so',
  'dylib',
  'jar',
  'war',
  'ear',
  'whl',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'pdf',
  'bin',
  'out',
  'dmg',
  'msi',
  'deb',
  'rpm',
  'wasm',
  'meta',
  'env',
  'todo',
  'skip',
  'only',
  'each',
  'concurrent',
  'sequential',
  'fails',
  'extend',
  'mark',
  'url',
  'version',
  'args',
  'kwargs',
])

function extractDocReferences(text: string, docPath: string): DocRef[] {
  const refs: DocRef[] = []
  const seen = new Set<string>()
  const push = (symbol: string, qualifier: string | undefined, weight: number, kind: string) => {
    const key = `${qualifier ?? ''}\0${symbol}`
    if (seen.has(key)) return
    seen.add(key)
    refs.push({ symbol, qualifier, weight, kind })
  }

  // Sphinx / RST roles: :meth:`.Flask.teardown_appcontext`, :func:`~pkg.fn`, :class:`.App`, :data:`FOO`
  for (const m of text.matchAll(/:(?:meth|func|class|data|attr|exc|obj):`~?\.?([A-Za-z_][A-Za-z0-9_.]*)`/g)) {
    const parts = m[1].split('.')
    const sym = parts.at(-1)!
    const qual = parts.length >= 2 ? parts.at(-2) : undefined
    if (sym.length >= 3) push(sym, qual, 4.4, 'rst-role')
  }

  // Javadoc {@link Class#method}
  for (const m of text.matchAll(/\{@link\s+([A-Za-z_][A-Za-z0-9_.]*)(?:#([A-Za-z_][A-Za-z0-9_]*))?/g)) {
    if (m[2]) push(m[2], m[1].split('.').at(-1), 4.4, 'javadoc-link')
    else if (m[1]) push(m[1].split('.').at(-1)!, undefined, 3.8, 'javadoc-link')
  }

  // Qualified backtick references (single `...` and RST double ``...``): `Class.method`, `Struct::method`, `Class#method`
  for (const m of text.matchAll(/(?<![`\\])(`{1,2})([A-Za-z_][A-Za-z0-9_]*)(?:\.|::|#)([A-Za-z_][A-Za-z0-9_]+)(?:\(\))?\1(?!`)/g)) {
    const qual = m[2]
    const sym = m[3]
    if (sym.length < 3) continue
    if (qual.length === 1 && qual === qual.toLowerCase()) continue
    if (GENERIC_IDENT_WORDS.has(sym.toLowerCase())) continue
    if (QUALIFIED_IGNORE_QUAL.has(qual.toLowerCase()) || QUALIFIED_IGNORE_SYM.has(sym.toLowerCase())) continue
    push(sym, qual, 4.1, 'qualified-ref')
  }

  // High-signal standalone backtick identifiers (single `...` and RST double ``...``; must contain `_` or camelCase transition, len >= 6)
  for (const m of text.matchAll(/(?<![`\\])(`{1,2})([A-Za-z_][A-Za-z0-9_]{5,})(?:\(\))?\1(?!`)/g)) {
    const sym = m[2]
    if (GENERIC_IDENT_WORDS.has(sym.toLowerCase())) continue
    const hasStructure = sym.includes('_') || /[a-z][A-Z]/.test(sym)
    if (!hasStructure) continue
    // Skip ALL_CAPS (already handled as Layer 1 env/constant tokens)
    if (/^[A-Z0-9_]+$/.test(sym)) continue
    push(sym, undefined, 3.3, 'symbol-mention')
  }

  // AsciiDoc / Antora attribute references like `{TestInstance}` or `{ParameterizedTest}`
  if (/\.(?:adoc|asciidoc)$/i.test(docPath)) {
    for (const m of text.matchAll(/\{([A-Z][A-Za-z0-9_]{4,})\}/g)) {
      const sym = m[1]
      if (!/[a-z][A-Z]/.test(sym)) continue
      if (GENERIC_IDENT_WORDS.has(sym.toLowerCase())) continue
      push(sym, undefined, 3.3, 'adoc-attr-ref')
    }
  }

  // Auxiliary qualified API calls inside Markdown fenced code blocks (e.g. `chi.NewRouter()`, `middleware.Logger`).
  // Strict receiver verification in Layer 2 ensures only real in-repo package/type targets match.
  if (/\.(?:md|markdown|mdx)$/i.test(docPath) && text.includes('```')) {
    for (const fence of text.matchAll(/```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)```/g)) {
      const body = fence[1]
      if (!body || body.length > 3000) continue
      for (const m of body.matchAll(/\b([A-Za-z_][A-Za-z0-9_]+)(?:\.|::)([A-Z][A-Za-z0-9_]{2,}|[a-z_][a-z0-9_]{4,})\b/g)) {
        const qual = m[1]
        const sym = m[2]
        if (GENERIC_IDENT_WORDS.has(sym.toLowerCase())) continue
        if (QUALIFIED_IGNORE_QUAL.has(qual.toLowerCase()) || QUALIFIED_IGNORE_SYM.has(sym.toLowerCase())) continue
        push(sym, qual, 3.4, 'codeblock-ref')
      }
    }
  }

  return refs
}

type CochangeStat = {
  count: number
  weight: number
  latestCommit: string
}

function mineGitCochange(
  root: string,
  docSet: Set<string>,
  codeSet: Set<string>,
  maxCommits: number,
): { commitsScanned: number; pairs: Map<string, CochangeStat> } {
  const pairs = new Map<string, CochangeStat>()
  let raw: string
  try {
    raw = execFileSync(
      'git',
      ['log', '-n', String(maxCommits), '--no-merges', '--name-only', '--format=COMMIT:%H'],
      { cwd: root, encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    )
  } catch {
    return { commitsScanned: 0, pairs }
  }

  const chunks = raw.split(/^COMMIT:/m).slice(1)
  if (chunks.length < 2) return { commitsScanned: chunks.length, pairs }

  for (const chunk of chunks) {
    const lines = chunk.split(/\r?\n/)
    const sha = lines[0]?.trim()
    if (!sha) continue
    const files = lines.slice(1).map((l) => l.trim()).filter(Boolean)
    if (files.length < 2 || files.length > 15) continue
    const docs = files.filter((f) => docSet.has(f))
    const codes = files.filter((f) => codeSet.has(f))
    const primaryDocs = docs.filter((f) => !isTranslationDoc(f))
    const effectiveDocCount = primaryDocs.length > 0 ? primaryDocs.length : docs.length
    if (!docs.length || !codes.length || effectiveDocCount > 4 || codes.length > 6) continue
    const w = 1 / (effectiveDocCount * codes.length)
    for (const d of docs) {
      for (const c of codes) {
        const key = `${d}\0${c}`
        const prev = pairs.get(key)
        if (prev) {
          prev.count++
          prev.weight += w
        } else {
          pairs.set(key, { count: 1, weight: w, latestCommit: sha })
        }
      }
    }
  }
  return { commitsScanned: chunks.length, pairs }
}

function parseHunkNewLines(root: string, sha: string, relPath: string): number[] {
  try {
    const out = execFileSync('git', ['show', '--unified=0', '--format=', sha, '--', relPath], {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const nums: number[] = []
    for (const m of out.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1])
      const count = m[2] === undefined ? 1 : Number(m[2])
      if (start > 0) nums.push(start, start + Math.max(0, count - 1))
    }
    return nums
  } catch {
    return []
  }
}

function collectManifestPaths(ws: Workspace, customLanguages?: CustomLanguageConfig[]): string[] {
  const found: string[] = []
  const scanDir = (relDir: string, depth: number) => {
    if (depth > 1) return
    const abs = relDir ? path.join(ws.root, relDir) : ws.root
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink() || ent.name.startsWith('.')) continue
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name
      if (ent.isFile() && isManifestFile(rel, customLanguages)) {
        found.push(rel)
      } else if (ent.isDirectory() && depth === 0 && !['node_modules', 'dist', 'build', 'target', 'vendor'].includes(ent.name)) {
        scanDir(rel, depth + 1)
      }
    }
  }
  scanDir('', 0)
  return found.sort()
}

const NPM_NON_SCRIPTS = new Set([
  'install',
  'i',
  'ci',
  'add',
  'remove',
  'rm',
  'uninstall',
  'update',
  'up',
  'link',
  'unlink',
  'init',
  'create',
  'exec',
  'dlx',
  'x',
  'run',
  'publish',
  'login',
  'logout',
  'whoami',
  'version',
  'audit',
  'fund',
  'outdated',
  'ls',
  'list',
  'view',
  'info',
  'config',
  'cache',
  'pack',
  'prune',
  'dedupe',
  'help',
  'why',
  'set',
  'get',
])

function extractPackageJsonScriptNames(sectionText: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  // Match `"scriptName": "..."` entries inside the `"scripts": { ... }` object.
  const braceIdx = sectionText.indexOf('{')
  if (braceIdx < 0) return names
  const body = sectionText.slice(braceIdx + 1)
  for (const m of body.matchAll(/"([A-Za-z0-9][A-Za-z0-9:_./-]*)"\s*:/g)) {
    const name = m[1]
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

function extractDocNpmScripts(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const add = (name: string) => {
    if (!name || NPM_NON_SCRIPTS.has(name) || seen.has(name)) return
    seen.add(name)
    found.push(name)
  }
  // `npm run <script>`, `pnpm run <script>`, `yarn run <script>`, `bun run <script>`
  for (const m of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+run\s+([A-Za-z0-9][A-Za-z0-9:_.-]*)\b/g)) {
    add(m[1])
  }
  // Shorthand `npm test`, `npm start`, `pnpm test`, `yarn <script>`, `bun test`
  for (const m of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(test|start|stop|restart)\b/g)) {
    add(m[1])
  }
  return found
}

const PATH_REF_IGNORED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
  'go.sum',
  'poetry.lock',
  'composer.lock',
])

const ROOT_NAMED_FILES = new Set([
  'Dockerfile',
  'Makefile',
  'Justfile',
  'Taskfile.yml',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
])

function collectWorkspaceFileSet(ws: Workspace, g: Graph): { files: Set<string>; dirs: Set<string> } {
  const files = new Set<string>()
  const dirs = new Set<string>()
  for (const r of g.resources) {
    if (r.format === 'directory') dirs.add(r.path)
    else files.add(r.path)
  }
  // Also include non-ignored asset/custom-extension files (e.g. .ope, Dockerfile, .conf, .yml)
  // that Workspace.scan treats as lazy assets unless linked.
  const scan = ws.scan(new Set(), [])
  for (const p of scan.docs.keys()) files.add(p)
  for (const d of scan.allDirs) dirs.add(d)
  for (const dir of ['', ...scan.allDirs]) {
    const abs = dir ? path.join(ws.root, dir) : ws.root
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      if (!ent.isFile() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue
      const rel = dir ? `${dir}/${ent.name}` : ent.name
      if (PATH_REF_IGNORED_FILES.has(ent.name.toLowerCase())) continue
      files.add(rel)
    }
  }
  return { files, dirs }
}

function extractDocFilePathRefs(text: string, docPath: string, files: Set<string>, dirs: Set<string>): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const addFile = (raw: string) => {
    const clean = raw.replace(/^\.\//, '').replace(/[),.:;'"`]+$/, '')
    if (!clean || clean === docPath || seen.has(clean)) return
    if (!files.has(clean)) return
    if (isDiscoverDoc(clean) || EXCLUDED_DOC_FILE_RE.test(clean) || isTestFile(clean)) return
    if (PATH_REF_IGNORED_FILES.has(path.posix.basename(clean).toLowerCase())) return
    seen.add(clean)
    found.push(clean)
  }

  // 1. Explicit relative paths containing `/` (e.g. `examples/hello.ope`, `docker/nginx.conf`, `src/parser.ts`)
  for (const m of text.matchAll(/(?<![A-Za-z0-9_:@/-])(?:\.\/)?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)(?![A-Za-z0-9_/-])/g)) {
    addFile(m[1])
  }

  // 2. Well-known standalone root config filenames (e.g. `Dockerfile`, `Makefile`, `compose.yml`)
  for (const name of ROOT_NAMED_FILES) {
    if (files.has(name) && new RegExp(`\\b${name.replace(/\./g, '\\.')}\\b`).test(text)) {
      addFile(name)
    }
  }

  // 3. Backtick filenames (e.g. `01-variables.ope` in a table) when a containing directory is also named in the section
  const mentionedDirs = new Set<string>()
  for (const d of dirs) {
    const base = path.posix.basename(d)
    if (base.length >= 3 && new RegExp(`(?:\\b|\`)${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\/|\\b|\`)`).test(text)) {
      mentionedDirs.add(d)
    }
  }
  if (mentionedDirs.size > 0) {
    for (const m of text.matchAll(/`([A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12})`/g)) {
      const fname = m[1]
      if (fname.includes('/')) continue
      for (const d of mentionedDirs) {
        addFile(`${d}/${fname}`)
      }
    }
  }

  return found
}

function buildSuggestedNote(doc: DocUnit, code: CodeUnit, reasons: string[]): string {
  const lead = reasons[0] ?? 'shared contract'
  if (doc.reqId) {
    return `${doc.reqId}: keep ${path.posix.basename(doc.path)} aligned with ${code.label} (${lead})`
  }
  const shortDoc = doc.label.length > 52 ? doc.label.slice(0, 51) + '…' : doc.label
  return `Keep ${path.posix.basename(doc.path)} (${shortDoc}) aligned with ${code.label} (${lead})`
}

function verifyLocator(ws: Workspace, g: Graph, locator: string, fallback?: string): string | undefined {
  try {
    locate(ws, g, locator)
    return locator
  } catch {
    if (fallback) {
      try {
        locate(ws, g, fallback)
        return fallback
      } catch {
        return undefined
      }
    }
    return undefined
  }
}

export async function discoverLinkCandidates(
  ws: Workspace,
  options: DiscoverOptions = {},
): Promise<DiscoverReport> {
  const limit = Math.max(1, Math.min(50, options.limit ?? 8))
  const minScore = options.minScore ?? 3.0
  const prefix = normalizePathPrefix(options.pathPrefix)
  const preset = options.preset
  const useGit = options.useGit ?? true
  const gitCommits = Math.max(10, Math.min(1000, options.gitCommits ?? 200))

  const g: Graph = await ensureSyncedIndex(ws)

  const durableLinks = g.links.filter((l) => durable(l) && l.status !== 'retired')
  const byId = new Map(g.anchors.map((a) => [a.id, a]))
  const existingFilePairs = new Set<string>()
  const existingAnchorPairs = new Set<string>()
  const existingLineCodePairs = new Set<string>()
  const primaryLinkedCodePaths = new Set<string>()
  for (const l of durableLinks) {
    const s = byId.get(l.source)
    const t = byId.get(l.target)
    if (!s || !t) continue
    existingFilePairs.add(`${s.path}\0${t.path}`)
    existingFilePairs.add(`${t.path}\0${s.path}`)
    existingAnchorPairs.add(`${s.id}\0${t.id}`)
    existingAnchorPairs.add(`${t.id}\0${s.id}`)
    if (s.binding.kind === 'text') existingLineCodePairs.add(`${s.path}\0${s.binding.exact}\0${t.path}`)
    if (t.binding.kind === 'text') existingLineCodePairs.add(`${t.path}\0${t.binding.exact}\0${s.path}`)
    if (isDiscoverDoc(s.path) && !isTranslationDoc(s.path)) primaryLinkedCodePaths.add(t.path)
    if (isDiscoverDoc(t.path) && !isTranslationDoc(t.path)) primaryLinkedCodePaths.add(s.path)
  }

  let customLanguages: CustomLanguageConfig[] | undefined
  try {
    customLanguages = ws.config().languages
  } catch {
    customLanguages = undefined
  }
  const definedPaths = new Set(
    g.anchors.filter((a) => a.status === 'resolved' && a.kind === 'definition').map((a) => a.path),
  )
  const extraDefinedFormats = new Set(
    g.resources.filter((r) => definedPaths.has(r.path)).map((r) => r.format),
  )

  const allDocPaths = g.resources.map((r) => r.path).filter(isDiscoverDoc)
  const allCodePaths = g.resources
    .filter((r) => isDiscoverCode(r.path, r.format, customLanguages, extraDefinedFormats))
    .map((r) => r.path)
  const manifestPaths = collectManifestPaths(ws, customLanguages)
  const repoLayout = collectWorkspaceFileSet(ws, g)
  const legacyVersionDirs = detectLegacyVersionDirs(allDocPaths)
  const sddPresets = detectSddPresets(allDocPaths)

  const presetFilteredDocs = preset
    ? allDocPaths.filter((p) => {
        const info = classifySddPath(p)
        return !!info && (preset === 'sdd' || info.framework === preset)
      })
    : allDocPaths

  const prefixHasTargets =
    !!prefix &&
    (allCodePaths.some((c) => matchesPrefix(c, prefix)) ||
      manifestPaths.some((m) => matchesPrefix(m, prefix)) ||
      [...repoLayout.files].some((f) => matchesPrefix(f, prefix)) ||
      [...repoLayout.dirs].some((d) => matchesPrefix(d, prefix)))
  const docPaths = prefix
    ? presetFilteredDocs.filter((p) => matchesPrefix(p, prefix) || prefixHasTargets)
    : presetFilteredDocs
  const codePaths = allCodePaths

  const docUnitsByPath = buildDocUnits(ws, g, docPaths)
  const codeUnitsByPath = buildCodeUnits(ws, g, codePaths, manifestPaths)

  const docUnits: DocUnit[] = [...docUnitsByPath.values()].flat()
  const codeUnits: CodeUnit[] = [...codeUnitsByPath.values()].flat()

  // Candidate accumulator keyed by `${docUnit.key}\0${codeUnit.key}`
  type Acc = {
    doc: DocUnit
    code: CodeUnit
    score: number
    layers: Set<DiscoveryLayer>
    reasons: string[]
    tokenWeights: number[]
    isExplicitRef?: boolean
  }
  const accMap = new Map<string, Acc>()
  const getAcc = (doc: DocUnit, code: CodeUnit): Acc => {
    const k = `${doc.key}\0${code.key}`
    let acc = accMap.get(k)
    if (!acc) {
      acc = { doc, code, score: 0, layers: new Set(), reasons: [], tokenWeights: [] }
      accMap.set(k, acc)
    }
    return acc
  }

  // ---- Layer 1: Shared high-entropy contract tokens ----
  const docTokenIndex = new Map<string, { unit: DocUnit; hit: TokenHit }[]>()
  for (const du of docUnits) {
    for (const hit of extractContractTokens(du.text, false)) {
      const bucket = docTokenIndex.get(hit.token)
      if (bucket) bucket.push({ unit: du, hit })
      else docTokenIndex.set(hit.token, [{ unit: du, hit }])
    }
  }
  const codeTokenIndex = new Map<string, { unit: CodeUnit; hit: TokenHit & { commentOnly?: boolean } }[]>()
  for (const cu of codeUnits) {
    for (const hit of extractContractTokens(cu.text, cu.isManifest, true)) {
      const bucket = codeTokenIndex.get(hit.token)
      if (bucket) bucket.push({ unit: cu, hit })
      else codeTokenIndex.set(hit.token, [{ unit: cu, hit }])
    }
  }

  for (const [token, dHits] of docTokenIndex) {
    const cHits = codeTokenIndex.get(token)
    if (!cHits || !cHits.length) continue
    // Compute doc-side frequency from primary (non-translation) docs so multi-language copies
    // never dilute IDF or cause valid contract tokens to exceed the DF cap.
    const primaryHits = dHits.filter((d) => !d.unit.isTranslation)
    const effectiveDocDf = primaryHits.length > 0 ? primaryHits.length : dHits.length
    const liveCodeHits = cHits.filter((c) => !c.hit.commentOnly)
    const effectiveCodeDf = liveCodeHits.length > 0 ? liveCodeHits.length : cHits.length
    if (effectiveDocDf > 10 || effectiveCodeDf > 8) continue
    const idfDenom = Math.sqrt(effectiveDocDf * effectiveCodeDf)
    for (const d of dHits) {
      for (const c of cHits) {
        if (prefix && !matchesPrefix(d.unit.path, prefix) && !matchesPrefix(c.unit.path, prefix)) continue
        const commentFactor = c.hit.commentOnly ? 0.72 : 1.0
        const w = (Math.max(d.hit.weight, c.hit.weight) * commentFactor) / idfDenom
        const acc = getAcc(d.unit, c.unit)
        acc.layers.add('tokens')
        acc.tokenWeights.push(w)
        const label =
          d.hit.kind === 'env'
            ? `shared env/const ${token}`
            : d.hit.kind === 'dotted'
              ? `shared identifier ${token}`
              : d.hit.kind === 'flag'
                ? `shared CLI flag ${token}`
                : `shared build constraint ${token.replace(/^compat:/, '')}`
        if (acc.reasons.length < 4 && !acc.reasons.includes(label)) acc.reasons.push(label)
      }
    }
  }

  for (const acc of accMap.values()) {
    if (!acc.tokenWeights.length) continue
    acc.tokenWeights.sort((a, b) => b - a)
    const primary = acc.tokenWeights[0]
    const extra = acc.tokenWeights.slice(1, 5).reduce((s, v) => s + v * 0.45, 0)
    acc.score += primary + extra
  }

  // ---- Layer 2: Format-aware cross-references + 1-hop internal resolution ----
  const codeUnitsByName = new Map<string, CodeUnit[]>()
  const fileDefNames = new Map<string, Set<string>>()
  for (const cu of codeUnits) {
    if (cu.isManifest) continue
    const bucket = codeUnitsByName.get(cu.label)
    if (bucket) bucket.push(cu)
    else codeUnitsByName.set(cu.label, [cu])
    let names = fileDefNames.get(cu.path)
    if (!names) {
      names = new Set()
      fileDefNames.set(cu.path, names)
    }
    names.add(cu.label.toLowerCase())
  }

  const receiverMatchTier = (cu: CodeUnit, qualifier: string): number => {
    const qualLower = qualifier.toLowerCase()
    const baseNoExt = path.posix.basename(cu.path).replace(/\.[^.]+$/, '').toLowerCase()
    if (baseNoExt === qualLower || fileDefNames.get(cu.path)?.has(qualLower)) return 3
    const dirSegs = path.posix.dirname(cu.path).toLowerCase().split('/')
    if (dirSegs.includes(qualLower)) return 2
    if (baseNoExt.includes('_') && baseNoExt.split('_').includes(qualLower)) return 2
    return 0
  }

  for (const du of docUnits) {
    for (const ref of extractDocReferences(du.text, du.path)) {
      const matches = codeUnitsByName.get(ref.symbol) ?? []
      let resolved: CodeUnit[] = []
      if (ref.qualifier) {
        let bestTier = 0
        const tiered: { cu: CodeUnit; tier: number }[] = []
        for (const cu of matches) {
          const tier = receiverMatchTier(cu, ref.qualifier)
          if (tier > 0) {
            if (tier > bestTier) bestTier = tier
            tiered.push({ cu, tier })
          }
        }
        const best = tiered.filter((x) => x.tier === bestTier).map((x) => x.cu)
        if (best.length >= 1 && best.length <= 2) resolved = best
      } else if (matches.length === 1) {
        resolved = matches
      }

      // 1-hop internal helper discovery (e.g. Flask.teardown_appcontext -> do_teardown_appcontext)
      const expanded: { unit: CodeUnit; factor: number; note: string }[] = resolved.map((unit) => ({
        unit,
        factor: 1.0,
        note: `${ref.kind} \`${ref.qualifier ? ref.qualifier + '.' : ''}${ref.symbol}\``,
      }))
      for (const direct of resolved) {
        for (const candidateName of [`do_${ref.symbol}`, `_${ref.symbol}`, `${ref.symbol}_impl`]) {
          for (const sibling of codeUnitsByName.get(candidateName) ?? []) {
            if (sibling.path === direct.path || path.posix.dirname(sibling.path) === path.posix.dirname(direct.path)) {
              expanded.push({
                unit: sibling,
                factor: 0.9,
                note: `1-hop implementation of \`${ref.symbol}\` → \`${sibling.label}\``,
              })
            }
          }
        }
      }
      // If no direct definition was found (e.g. decorator registered in another mixin), still check `do_<symbol>`.
      if (!resolved.length && (!ref.qualifier || ref.kind === 'rst-role' || ref.kind === 'javadoc-link')) {
        const implMatches = codeUnitsByName.get(`do_${ref.symbol}`) ?? []
        if (implMatches.length === 1) {
          const single = implMatches[0]
          if (!ref.qualifier || receiverMatchTier(single, ref.qualifier) >= 2) {
            expanded.push({
              unit: single,
              factor: 0.95,
              note: `${ref.kind} \`${ref.symbol}\` → \`${single.label}\``,
            })
          }
        }
      }

      for (const item of expanded) {
        if (prefix && !matchesPrefix(du.path, prefix) && !matchesPrefix(item.unit.path, prefix)) continue
        const acc = getAcc(du, item.unit)
        acc.layers.add('references')
        acc.score += ref.weight * item.factor
        if (acc.reasons.length < 4 && !acc.reasons.includes(item.note)) acc.reasons.push(item.note)
      }
    }
  }

  // ---- Layer 2B: Package manifest scripts (npm/pnpm/yarn/bun run <script> -> package.json::scripts) ----
  const scriptManifestUnits = codeUnits
    .filter((cu) => cu.isManifest && path.posix.basename(cu.path).toLowerCase() === 'package.json' && cu.locator.endsWith('::scripts'))
    .map((cu) => ({ cu, scripts: new Set(extractPackageJsonScriptNames(cu.text)) }))
    .filter((x) => x.scripts.size > 0)

  if (scriptManifestUnits.length > 0) {
    for (const du of docUnits) {
      const mentioned = extractDocNpmScripts(du.text)
      if (!mentioned.length) continue
      for (const { cu, scripts } of scriptManifestUnits) {
        if (prefix && !matchesPrefix(du.path, prefix) && !matchesPrefix(cu.path, prefix)) continue
        const matched = mentioned.filter((s) => scripts.has(s))
        if (!matched.length) continue
        const hasNamespaced = matched.some((s) => s.includes(':'))
        const score = matched.length >= 2 ? 3.4 + Math.min(2.4, (matched.length - 1) * 0.65) : hasNamespaced ? 3.2 : 2.6
        const acc = getAcc(du, cu)
        acc.layers.add('references')
        acc.score += score
        const preview = matched.slice(0, 5).join(', ') + (matched.length > 5 ? ', …' : '')
        const reason = `shared npm scripts (${preview})`
        if (acc.reasons.length < 4 && !acc.reasons.includes(reason)) acc.reasons.push(reason)
      }
    }
  }

  // ---- Layer 2C: Explicit in-repo file path & directory catalog references (format-agnostic) ----
  const fileUnitCache = new Map<string, CodeUnit>()
  const dirEntriesUnitCache = new Map<string, CodeUnit>()

  const getFileCodeUnit = (rel: string): CodeUnit => {
    let cu = fileUnitCache.get(rel)
    if (!cu) {
      cu = {
        key: `${rel}\0file`,
        path: rel,
        locator: rel,
        label: rel,
        startLine: 1,
        endLine: 1,
        text: '',
        excerpt: rel,
        isManifest: false,
      }
      fileUnitCache.set(rel, cu)
    }
    return cu
  }

  const getDirEntriesCodeUnit = (dir: string): CodeUnit => {
    let cu = dirEntriesUnitCache.get(dir)
    if (!cu) {
      cu = {
        key: `${dir}\0entries`,
        path: dir,
        locator: `${dir}::entries`,
        label: `${dir}/*`,
        startLine: 1,
        endLine: 1,
        text: '',
        excerpt: `${dir}/ (directory entry list)`,
        isManifest: false,
      }
      dirEntriesUnitCache.set(dir, cu)
    }
    return cu
  }

  for (const du of docUnits) {
    const referencedFiles = extractDocFilePathRefs(du.text, du.path, repoLayout.files, repoLayout.dirs)
    if (!referencedFiles.length) continue

    const byDir = new Map<string, string[]>()
    for (const f of referencedFiles) {
      const dir = path.posix.dirname(f)
      if (dir !== '.') {
        const list = byDir.get(dir)
        if (list) list.push(f)
        else byDir.set(dir, [f])
      }
    }

    // When a doc section enumerates >= 3 files in the same directory (e.g. an examples table),
    // propose the directory entry-list anchor (`dir::entries`) as the primary catalog link,
    // while also keeping individual files discoverable (especially with `--path <dir>`).
    const catalogDirs = new Set<string>()
    for (const [dir, list] of byDir) {
      if (list.length >= 3 && repoLayout.dirs.has(dir)) {
        catalogDirs.add(dir)
        if (!prefix || matchesPrefix(du.path, prefix) || matchesPrefix(dir, prefix)) {
          const cu = getDirEntriesCodeUnit(dir)
          const acc = getAcc(du, cu)
          acc.layers.add('references')
          acc.isExplicitRef = true
          acc.score += 4.3 + Math.min(2.0, (list.length - 2) * 0.25)
          const reason = `lists ${list.length} files in ${dir}/`
          if (acc.reasons.length < 4 && !acc.reasons.includes(reason)) acc.reasons.push(reason)
        }
      }
    }

    for (const rel of referencedFiles) {
      if (prefix && !matchesPrefix(du.path, prefix) && !matchesPrefix(rel, prefix)) continue
      // Skip whole-file ref if a more specific code/manifest unit already covers this (doc, file) pair.
      const existingSpecific = [...accMap.values()].some(
        (a) => a.doc.path === du.path && a.code.path === rel && a.code.key !== `${rel}\0file`,
      )
      if (existingSpecific) continue
      const dir = path.posix.dirname(rel)
      const inCatalog = dir !== '.' && catalogDirs.has(dir)
      const cu = getFileCodeUnit(rel)
      const acc = getAcc(du, cu)
      acc.layers.add('references')
      acc.isExplicitRef = true
      acc.score += inCatalog ? 3.5 : 3.9
      const reason = `explicit file reference \`${rel}\``
      if (acc.reasons.length < 4 && !acc.reasons.includes(reason)) acc.reasons.push(reason)
    }
  }

  // ---- Layer 3: Git co-change mining ----
  let gitCommitsScanned = 0
  if (useGit) {
    const docSet = new Set(allDocPaths)
    const codeSet = new Set([...allCodePaths, ...manifestPaths])
    const git = mineGitCochange(ws.root, docSet, codeSet, gitCommits)
    gitCommitsScanned = git.commitsScanned

    // 3A. Corroboration boost for Layer 1/2 candidates whose files co-changed in git history.
    const coveredFilePairs = new Set<string>()
    for (const acc of accMap.values()) {
      const pairKey = `${acc.doc.path}\0${acc.code.path}`
      coveredFilePairs.add(pairKey)
      const stat = git.pairs.get(pairKey)
      if (stat) {
        acc.layers.add('git-cochange')
        acc.score += Math.min(2.5, 1.0 + 0.6 * stat.weight)
        acc.reasons.push(`git co-change (${stat.count} commit${stat.count > 1 ? 's' : ''})`)
      }
    }

    // 3B. Standalone high-signal co-change pairs (>= 2 clean co-change commits, not yet covered by L1/L2).
    const topStandalone = [...git.pairs.entries()]
      .filter(([k, st]) => !coveredFilePairs.has(k) && st.count >= 2 && st.weight >= 0.4)
      .sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count)
      .slice(0, 6)

    for (const [pairKey, stat] of topStandalone) {
      const [dPath, cPath] = pairKey.split('\0')
      if (prefix && !matchesPrefix(dPath, prefix) && !matchesPrefix(cPath, prefix)) continue
      const dUnits = docUnitsByPath.get(dPath)
      const cUnits = codeUnitsByPath.get(cPath)
      if (!dUnits?.length || !cUnits?.length) continue

      const dLines = parseHunkNewLines(ws.root, stat.latestCommit, dPath)
      const cLines = parseHunkNewLines(ws.root, stat.latestCommit, cPath)
      if (!dLines.length || !cLines.length) continue

      const pickUnit = <T extends { startLine: number; endLine: number }>(units: T[], changedLines: number[]) => {
        for (const ln of changedLines) {
          const hit = units.find((u) => ln >= u.startLine && ln <= u.endLine)
          if (hit) return hit
        }
        return undefined
      }
      const du = pickUnit(dUnits, dLines)
      const cu = pickUnit(cUnits, cLines)
      if (!du || !cu) continue
      const acc = getAcc(du, cu)
      acc.layers.add('git-cochange')
      acc.score += Math.min(4.5, 2.4 + 0.8 * stat.weight)
      acc.reasons.push(`git co-change (${stat.count} commits, latest ${stat.latestCommit.slice(0, 7)})`)
    }
  }

  // ---- Priority-based weighting (path affinity, SDD specs, translations, templates, legacy versioned docs) ----
  // Instead of mechanically banning translations, templates, or versioned docs, adjust their priority
  // so primary/current/same-package links win the small starter batch first while secondary docs remain
  // discoverable during expansion or when scoped with --path.
  for (const acc of accMap.values()) {
    const docTargeted = !!prefix && matchesPrefix(acc.doc.path, prefix)
    const codeTargeted = !!prefix && matchesPrefix(acc.code.path, prefix)
    let mult = pathAffinityMultiplier(acc.doc.path, acc.code.path)
    if (acc.doc.sdd?.isPrimarySpec) {
      mult *= 1.25
    } else if (acc.doc.sdd && (acc.doc.sdd.role === 'tasks' || acc.doc.sdd.path.startsWith('openspec/changes/'))) {
      mult *= 0.8
    }
    if (acc.doc.reqId) {
      mult *= 1.1
    }
    if (acc.doc.isTranslation && !docTargeted) {
      mult *= primaryLinkedCodePaths.has(acc.code.path) ? 1.05 : 0.58
    }
    if (!docTargeted && isLegacyVersionedDoc(acc.doc.path, legacyVersionDirs)) {
      mult *= 0.62
    }
    if (!codeTargeted && !acc.isExplicitRef && TEMPLATE_OR_EXAMPLE_RE.test(acc.code.path)) {
      const samePkg =
        monorepoPackageRoot(acc.doc.path) &&
        monorepoPackageRoot(acc.doc.path) === monorepoPackageRoot(acc.code.path)
      if (!samePkg) mult *= 0.72
    }
    acc.score *= mult
  }

  // ---- Precision filtering, deduplication, and diversity capping ----
  const ranked = [...accMap.values()]
    .filter((acc) => {
      if (acc.score < minScore) return false
      if (!options.includeExisting) {
        if (!acc.doc.reqId && existingFilePairs.has(`${acc.doc.path}\0${acc.code.path}`)) return false
        if (acc.doc.anchor && acc.code.anchor && existingAnchorPairs.has(`${acc.doc.anchor.id}\0${acc.code.anchor.id}`))
          return false
        if (existingLineCodePairs.has(`${acc.doc.path}\0${acc.doc.text}\0${acc.code.path}`)) return false
      }
      return true
    })
    .sort((a, b) => {
      // Multi-layer corroborated candidates win ties first, then highest score, then deterministic path order.
      if (Math.abs(b.score - a.score) > 0.05) return b.score - a.score
      if (b.layers.size !== a.layers.size) return b.layers.size - a.layers.size
      return a.doc.path.localeCompare(b.doc.path) || a.code.path.localeCompare(b.code.path)
    })

  // Deduplicate to at most 1 best candidate per (docPath, reqId?, codePath) to prevent noisy spam.
  const deduped: Acc[] = []
  const seenFilePair = new Set<string>()
  for (const acc of ranked) {
    const pairKey = `${acc.doc.path}\0${acc.doc.reqId ?? ''}\0${acc.code.path}`
    if (seenFilePair.has(pairKey)) continue
    seenFilePair.add(pairKey)
    deduped.push(acc)
  }

  // Diversity cap: keep starter batches varied across files while allowing small-doc repos,
  // SDD presets, and explicit --path scopes to surface all relevant contracts cleanly.
  const baseMaxPerFile = prefix
    ? Math.max(4, Math.min(limit, 20))
    : preset || allDocPaths.length <= 4
      ? 4
      : 2
  const docCount = new Map<string, number>()
  const codeCount = new Map<string, number>()
  const selected: DiscoverCandidate[] = []

  for (const acc of deduped) {
    if (selected.length >= limit) break
    const dc = docCount.get(acc.doc.path) ?? 0
    const cc = codeCount.get(acc.code.path) ?? 0
    const docCap = acc.doc.sdd?.isPrimarySpec ? Math.max(4, baseMaxPerFile) : baseMaxPerFile
    if (dc >= docCap || cc >= baseMaxPerFile) continue

    const fromFallback = lineRangeLocator(acc.doc.path, acc.doc.startLine, acc.doc.startLine)
    const fromLoc = verifyLocator(ws, g, acc.doc.locator, fromFallback)
    const toFallback = lineRangeLocator(acc.code.path, acc.code.startLine, acc.code.startLine)
    const toLoc = verifyLocator(ws, g, acc.code.locator, toFallback)
    if (!fromLoc || !toLoc) continue

    docCount.set(acc.doc.path, dc + 1)
    codeCount.set(acc.code.path, cc + 1)
    const rounded = Math.round(acc.score * 100) / 100
    const candidate: DiscoverCandidate = {
      from: fromLoc,
      rel: acc.code.isManifest || acc.doc.sdd?.isPrimarySpec || acc.doc.reqId ? 'specifies' : 'explains',
      to: toLoc,
      docPath: acc.doc.path,
      codePath: acc.code.path,
      docLabel: acc.doc.label,
      codeLabel: acc.code.label,
      docExcerpt: acc.doc.excerpt,
      codeExcerpt: acc.code.excerpt,
      score: rounded,
      confidence: rounded >= 4.2 || acc.layers.size >= 2 ? 'high' : 'medium',
      layers: [...acc.layers],
      reasons: acc.reasons,
      suggestedNote: buildSuggestedNote(acc.doc, acc.code, acc.reasons),
    }
    if (acc.doc.reqId) candidate.reqId = acc.doc.reqId
    if (acc.doc.sdd) {
      candidate.sddFramework = acc.doc.sdd.framework
      candidate.suggestedShard = acc.doc.sdd.feature
    }
    selected.push(candidate)
  }

  // Detect installed AI coding agents so the CLI can encourage agent-assisted review & expansion.
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? process.env.KANKEI_HOME ?? os.homedir()
  const installEnv = {
    homeDir,
    cwd: ws.root,
    platform,
    command: resolveCommandSpec(undefined, platform),
  }
  const localTargets = inspectAllTargets('local', installEnv)
  const globalTargets = new Map(inspectAllTargets('global', installEnv).map((t) => [t.id, t]))
  const detectedAgents: DetectedAgentSummary[] = localTargets
    .filter((t) => t.id !== 'git' && t.installed)
    .map((t) => {
      const g = globalTargets.get(t.id)
      return {
        id: t.id,
        displayName: t.displayName,
        configured: !!(t.mcp && t.skill) || !!(g?.mcp && g?.skill),
      }
    })

  // Detect web pages and UI components (.tsx/.jsx/.html/.htm) with rendered copy.
  // Discover intentionally does not guess semantic links for UI copy; instead it surfaces
  // a summary so configured AI agents can link them semantically or humans get a CLI section-link hint.
  const webPages: WebPageSummary[] = []
  for (const rel of [...repoLayout.files].sort()) {
    if (!isWebPageFile(rel)) continue
    if (isTestFile(rel) || EXCLUDED_CODE_RE.test(rel) || EXCLUDED_FIXTURE_RE.test(rel)) continue
    if (prefix && !matchesPrefix(rel, prefix)) continue
    let doc: Document
    try {
      doc = ws.read(rel)
    } catch {
      continue
    }
    if (!hasRenderedWebCopy(doc)) continue
    const locators = formatWebSectionLocators(doc)
    const sampleSections = locators.slice(0, 5).map((x) => x.locator)
    const fallbackEnd = Math.min(doc.lines.length, 25)
    const sampleLocator =
      sampleSections[0] ?? (fallbackEnd > 1 ? `${rel}::L1-L${fallbackEnd}` : rel)
    webPages.push({
      path: rel,
      totalSections: locators.length,
      sampleLocator,
      sampleSections,
    })
  }
  webPages.sort((a, b) => b.totalSections - a.totalSections || a.path.localeCompare(b.path))

  const commentReferences = await discoverCommentReferences({
    ws,
    g,
    allCodePaths,
    codeUnitsByPath,
    repoFiles: repoLayout.files,
    existingFilePairs,
    customLanguages,
    prefix,
    includeExisting: !!options.includeExisting,
    maxItems: Math.min(12, Math.max(limit, 8)),
  })

  return {
    mode: durableLinks.length === 0 ? 'starter' : 'expand',
    ...(preset ? { preset } : {}),
    existingDurableLinks: durableLinks.length,
    scannedDocs: docPaths.length,
    scannedCode: allCodePaths.length + manifestPaths.length,
    gitCommitsScanned,
    totalCandidates: deduped.length,
    sddPresets,
    candidates: selected,
    detectedAgents,
    webPages,
    commentReferences,
  }
}

async function discoverCommentReferences(ctx: {
  ws: Workspace
  g: Graph
  allCodePaths: string[]
  codeUnitsByPath: Map<string, CodeUnit[]>
  repoFiles: Set<string>
  existingFilePairs: Set<string>
  customLanguages?: CustomLanguageConfig[]
  prefix?: string
  includeExisting: boolean
  maxItems: number
}): Promise<CommentRefCandidate[]> {
  const {
    ws,
    g,
    allCodePaths,
    codeUnitsByPath,
    repoFiles,
    existingFilePairs,
    customLanguages,
    prefix,
    includeExisting,
    maxItems,
  } = ctx

  const unitsBySymbol = new Map<string, CodeUnit[]>()
  const unitsByQualified = new Map<string, CodeUnit[]>()
  const pushUnique = (map: Map<string, CodeUnit[]>, k: string, unit: CodeUnit) => {
    let list = map.get(k)
    if (!list) {
      list = [unit]
      map.set(k, list)
      return
    }
    if (!list.includes(unit)) list.push(unit)
  }

  for (const [p, units] of codeUnitsByPath) {
    const fileStem = path.posix.basename(p, path.posix.extname(p))
    let currentType: string | undefined
    for (const cu of units) {
      if (cu.isManifest || !cu.anchor) continue
      pushUnique(unitsBySymbol, cu.label, cu)
      const firstLine = cu.text.slice(0, cu.text.indexOf('\n') < 0 ? cu.text.length : cu.text.indexOf('\n'))
      const indented = /^[ \t]+/.test(firstLine)
      const goRecv = /^func\s*\([^)]*\*?([A-Za-z_][A-Za-z0-9_]*)\)/.exec(firstLine.trim())
      if (goRecv) {
        pushUnique(unitsByQualified, `${goRecv[1]}\0${cu.label}`, cu)
      }
      const typeDecl =
        /^(?:export\s+)?(?:default\s+)?(?:abstract\s+|pub(?:\([^)]*\))?\s+|public\s+|private\s+|protected\s+)?(?:class|interface|struct|enum|trait|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          firstLine.trim(),
        )
      if (typeDecl && !indented) {
        currentType = typeDecl[1]
        if (fileStem) pushUnique(unitsByQualified, `${fileStem}\0${cu.label}`, cu)
      } else if (indented && currentType) {
        pushUnique(unitsByQualified, `${currentType}\0${cu.label}`, cu)
      } else {
        if (!indented) currentType = undefined
        if (fileStem) pushUnique(unitsByQualified, `${fileStem}\0${cu.label}`, cu)
      }
    }
  }

  const parseCache = loadParseCache(ws.cacheDir)
  const rawCandidates: CommentRefCandidate[] = []
  const scannedCodeFiles = allCodePaths.slice(0, 500)

  for (const p of scannedCodeFiles) {
    let doc: Document
    try {
      doc = ws.read(p, customLanguages)
    } catch {
      continue
    }
    if (doc.data.length > 256 * 1024) continue
    const lang = doc.info.format
    const profile = commentProfileFor(lang, customLanguages)
    let blocks: ExtractedCommentBlock[]
    try {
      if (isBuiltinCodeFormat(lang)) {
        blocks = await parseCodeComments(doc)
      } else {
        const cached = findCachedFacts(parseCache, p, doc.info.revision)
        if (cached?.comments?.length) {
          blocks = commentBlocksFromSerialized(doc, cached.comments)
        } else {
          const customLang = findCustomLanguageById(lang, customLanguages)
          blocks = customLang?.comments ? extractGenericCodeComments(doc.text, customLang.comments) : []
        }
      }
    } catch {
      continue
    }
    if (!blocks.length) continue

    for (const block of blocks) {
      const cueInfo = detectContractCues(block.text)
      // Skip purely illustrative example comments (e.g. `foo`) unless they also carry a contract cue.
      if (!cueInfo.hasContractCue && /(?:\be\.g\.|\b(?:for\s+example|such\s+as)\b|例えば|例:)/i.test(block.text)) {
        continue
      }
      // For Tier 1 languages whose LSP natively handles doc-comment links (Rust/Go/Java),
      // skip routine doc comments and surface only strong contract/invariant doc comments
      // (which guard against semantic drift) plus all normal comments.
      if (block.kind === 'doc' && profile.skipDocCommentsForMentions && cueInfo.strength !== 'strong') {
        continue
      }
      const refs = extractCommentRefs(block, lang)
      if (!refs.length) continue

      for (const ref of refs) {
        const refLine = lineIndexForChar(doc.lines, ref.start) + 1
        const fromStartLine = block.endLine - block.startLine > 4 ? refLine : block.startLine
        const fromEndLine = block.endLine - block.startLine > 4 ? refLine : block.endLine
        const rawFrom = lineRangeLocator(p, fromStartLine, fromEndLine)

        // 1. File path reference inside a comment (e.g. `docs/spec.md`, `src/pricing.py`)
        if (ref.filePath) {
          const relFromDir = path.posix.join(path.posix.dirname(p), ref.filePath)
          const resolvedPath = repoFiles.has(ref.filePath)
            ? ref.filePath
            : repoFiles.has(relFromDir)
              ? relFromDir
              : undefined
          if (!resolvedPath || resolvedPath === p) continue
          if (prefix && !matchesPrefix(p, prefix) && !matchesPrefix(resolvedPath, prefix)) continue
          if (!includeExisting && existingFilePairs.has(`${p}\0${resolvedPath}`)) continue

          let score = 3.2 + 1.2 + 0.6 // unique + cross-file + explicit file path
          const reasons: string[] = [`comment references file \`${ref.rawText}\``]
          if (block.kind === 'normal') {
            score += 0.8
            reasons.push('normal comment (not covered by native LSP)')
          } else if (profile.lspDocSupport !== 'full') {
            score += profile.lspDocSupport === 'none' ? 0.9 : 0.5
          }
          if (cueInfo.strength === 'strong') {
            score += 2.0
            reasons.push(`contract cue (${cueInfo.cues.slice(0, 2).join(', ')})`)
          } else if (cueInfo.strength === 'medium') {
            score += 0.9
            reasons.push(`cue (${cueInfo.cues.slice(0, 2).join(', ')})`)
          }

          const fromLoc = verifyLocator(ws, g, rawFrom, lineRangeLocator(p, refLine, refLine))
          const toLoc = verifyLocator(ws, g, resolvedPath, resolvedPath)
          if (!fromLoc || !toLoc) continue
          const rounded = Math.round(score * 100) / 100
          rawCandidates.push({
            from: fromLoc,
            to: toLoc,
            rel: 'references',
            sourcePath: p,
            sourceLang: lang,
            commentKind: block.kind,
            lspDocSupport: profile.lspDocSupport,
            refKind: ref.refKind,
            refText: ref.rawText,
            line: refLine,
            commentExcerpt: excerptOf(block.text),
            targetPath: resolvedPath,
            targetLabel: path.posix.basename(resolvedPath),
            hasContractCue: cueInfo.hasContractCue,
            contractCues: cueInfo.cues,
            score: rounded,
            confidence: rounded >= 5.2 || cueInfo.strength === 'strong' ? 'high' : 'medium',
            reasons,
            suggestedNote: cueInfo.hasContractCue
              ? `Keep comment assumption at ${p}:L${refLine} aligned with ${resolvedPath}`
              : `Comment at ${p}:L${refLine} references ${resolvedPath}`,
          })
          continue
        }

        // 2. Symbol reference (qualified, Sphinx role, JSDoc link, or bare backtick)
        const rawMatches = ref.qualifier
          ? (unitsByQualified.get(`${ref.qualifier}\0${ref.symbol}`) ?? [])
          : (unitsBySymbol.get(ref.symbol) ?? [])
        if (!rawMatches.length) continue

        // Exclude targets immediately adjacent in the same file (nearby-code explanation).
        const matches = rawMatches.filter(
          (cu) => cu.path !== p || Math.abs(cu.startLine - refLine) > 30,
        )
        if (!matches.length) continue

        const isUnique = matches.length === 1
        const hasCrossFile = matches.some((cu) => cu.path !== p)
        // Only surface ambiguous symbols (2..5 targets) when there is a contract cue + cross-file target
        // so an AI agent can disambiguate them from comment context without noise.
        if (!isUnique && (!cueInfo.hasContractCue || !hasCrossFile || matches.length > 5)) continue

        const calledLocally = block.calledInScope.has(ref.symbol)
        if (isUnique && matches[0].path === p && calledLocally && !cueInfo.hasContractCue) continue

        if (prefix) {
          const matchesAnyTarget = matches.some((cu) => matchesPrefix(cu.path, prefix))
          if (!matchesPrefix(p, prefix) && !matchesAnyTarget) continue
        }

        if (isUnique) {
          const target = matches[0]
          if (!includeExisting && existingFilePairs.has(`${p}\0${target.path}`)) continue

          const crossFile = target.path !== p
          let score = 2.6
          const reasons: string[] = []
          if (ref.refKind === 'sphinx-role') {
            score += 0.6
            reasons.push(`Sphinx role \`${ref.rawText}\` -> ${target.locator}`)
          } else if (ref.refKind === 'qualified') {
            score += 0.6
            reasons.push(`qualified comment ref \`${ref.rawText}\` -> ${target.locator}`)
          } else if (ref.refKind === 'jsdoc-link') {
            score += 0.4
            reasons.push(`JSDoc link \`${ref.rawText}\` -> ${target.locator}`)
          } else {
            reasons.push(`backtick comment ref \`${ref.rawText}\` -> ${target.locator}`)
          }

          if (crossFile) {
            score += 1.2
            reasons.push('cross-file target')
          }
          if (!calledLocally) {
            score += 0.8
            reasons.push('comment-only coupling (not directly called in scope)')
          }
          if (block.kind === 'normal') {
            score += 0.8
            reasons.push('normal comment (not covered by native LSP)')
          } else if (profile.lspDocSupport === 'none') {
            score += 0.9
            reasons.push(`${lang} docstrings lack native LSP cross-ref linking`)
          } else if (profile.lspDocSupport === 'partial') {
            score += 0.5
            reasons.push(`${lang} LSP does not link backtick/unimported comment refs`)
          }
          if (cueInfo.strength === 'strong') {
            score += 2.0
            reasons.push(`contract cue (${cueInfo.cues.slice(0, 2).join(', ')})`)
          } else if (cueInfo.strength === 'medium') {
            score += 0.9
            reasons.push(`cue (${cueInfo.cues.slice(0, 2).join(', ')})`)
          }

          if (score < 3.6) continue

          const fromLoc = verifyLocator(ws, g, rawFrom, lineRangeLocator(p, refLine, refLine))
          const toFallback = lineRangeLocator(target.path, target.startLine, target.startLine)
          const toLoc = verifyLocator(ws, g, target.locator, toFallback)
          if (!fromLoc || !toLoc) continue

          const rounded = Math.round(score * 100) / 100
          rawCandidates.push({
            from: fromLoc,
            to: toLoc,
            rel: cueInfo.hasContractCue ? 'explains' : 'references',
            sourcePath: p,
            sourceLang: lang,
            commentKind: block.kind,
            lspDocSupport: profile.lspDocSupport,
            refKind: ref.refKind,
            refText: ref.rawText,
            line: refLine,
            commentExcerpt: excerptOf(block.text),
            targetPath: target.path,
            targetLabel: target.label,
            targetExcerpt: target.excerpt,
            hasContractCue: cueInfo.hasContractCue,
            contractCues: cueInfo.cues,
            score: rounded,
            confidence: rounded >= 5.2 || cueInfo.strength === 'strong' ? 'high' : 'medium',
            reasons,
            suggestedNote: cueInfo.hasContractCue
              ? `Keep comment contract at ${p}:L${refLine} aligned with ${target.locator}`
              : `Comment at ${p}:L${refLine} references ${target.locator}`,
          })
        } else {
          // Ambiguous contract-bearing comment reference: surface candidateTargets for AI disambiguation.
          const candidateLocators: string[] = []
          for (const cu of matches) {
            if (!includeExisting && existingFilePairs.has(`${p}\0${cu.path}`)) continue
            const loc = verifyLocator(ws, g, cu.locator, lineRangeLocator(cu.path, cu.startLine, cu.startLine))
            if (loc) candidateLocators.push(loc)
          }
          if (candidateLocators.length < 2) continue

          let score = 2.2 + 1.2 // ambiguous contract base + cross-file
          if (cueInfo.strength === 'strong') score += 2.0
          else if (cueInfo.strength === 'medium') score += 0.9
          if (block.kind === 'normal') score += 0.8
          else if (profile.lspDocSupport === 'none') score += 0.9
          if (!calledLocally) score += 0.5
          if (score < 4.2) continue

          const fromLoc = verifyLocator(ws, g, rawFrom, lineRangeLocator(p, refLine, refLine))
          if (!fromLoc) continue
          const rounded = Math.round(score * 100) / 100
          rawCandidates.push({
            from: fromLoc,
            candidateTargets: candidateLocators,
            rel: 'explains',
            sourcePath: p,
            sourceLang: lang,
            commentKind: block.kind,
            lspDocSupport: profile.lspDocSupport,
            refKind: ref.refKind,
            refText: ref.rawText,
            line: refLine,
            commentExcerpt: excerptOf(block.text),
            hasContractCue: cueInfo.hasContractCue,
            contractCues: cueInfo.cues,
            score: rounded,
            confidence: 'medium',
            reasons: [
              `ambiguous comment ref \`${ref.rawText}\` (${candidateLocators.length} candidate targets — AI disambiguation recommended)`,
              `contract cue (${cueInfo.cues.slice(0, 2).join(', ')})`,
            ],
            suggestedNote: `Disambiguate \`${ref.rawText}\` at ${p}:L${refLine} and link if behaviorally coupled`,
          })
        }
      }
    }
  }

  rawCandidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.sourcePath.localeCompare(b.sourcePath) ||
      a.line - b.line ||
      a.refText.localeCompare(b.refText),
  )

  const deduped: CommentRefCandidate[] = []
  const seen = new Set<string>()
  for (const c of rawCandidates) {
    const k = `${c.sourcePath}\0${c.targetPath ?? c.refText}`
    if (seen.has(k)) continue
    seen.add(k)
    deduped.push(c)
    if (deduped.length >= maxItems) break
  }
  return deduped
}

function appendWebPageHint(lines: string[], report: DiscoverReport) {
  if (!report.webPages.length) return
  const rep = report.webPages[0]
  const hasConfiguredAgent = report.detectedAgents.some((a) => a.configured)
  lines.push('')
  if (hasConfiguredAgent) {
    lines.push(
      `Web pages / UI components detected (${report.webPages.length} file(s), e.g. ${rep.path}):`,
    )
    lines.push(
      `  • Ask your AI agent to link rendered UI/page copy to implementation using section locators (e.g. \`find_anchors\` on \`${rep.path}\` -> \`${rep.sampleLocator}\`).`,
    )
  } else {
    lines.push(
      `Web pages / UI components detected (${report.webPages.length} file(s), e.g. ${rep.path}) — link a page or section directly:`,
    )
    lines.push(
      `  kankei link '${rep.sampleLocator}' explains '<target-file>::<symbol>' --note 'Keep UI copy aligned with implementation'`,
    )
  }
}

function appendCommentRefHint(lines: string[], report: DiscoverReport) {
  if (!report.commentReferences.length) return
  const shown = report.commentReferences.slice(0, 5)
  lines.push('')
  lines.push(
    `Code comment references detected (${report.commentReferences.length} candidate(s) — review for contract/invariant drift before linking):`,
  )
  for (const c of shown) {
    const targetDisplay = c.to ?? `(${c.candidateTargets?.length ?? 0} candidates: ${(c.candidateTargets ?? []).slice(0, 2).join(', ')})`
    const tag = c.hasContractCue ? `${c.commentKind}, contract` : c.commentKind
    lines.push(`  • [${tag}] ${c.from} --${c.rel}--> ${targetDisplay} (\`${c.refText}\`)`)
  }
  lines.push(
    `  • Tip: Enable \`"commentMentions": true\` in kankei.config.json for zero-noise cache-layer LSP navigation, or link invariant-bearing comments durably after AI/human review.`,
  )
}

export function formatDiscoverReport(report: DiscoverReport, options?: { applied?: number }): string {
  const lines: string[] = []
  const presetTag = report.preset ? ` [preset: ${report.preset}]` : ''
  const heading =
    report.mode === 'starter'
      ? `Kankei Discover — Starter Set${presetTag} (${report.candidates.length} of ${report.totalCandidates} high-signal candidates)`
      : `Kankei Discover — Next Expansion Batch${presetTag} (${report.candidates.length} of ${report.totalCandidates} remaining candidates; ${report.existingDurableLinks} links active)`
  lines.push(heading)
  lines.push(
    `Scanned ${report.scannedDocs} docs, ${report.scannedCode} code/config files` +
      (report.gitCommitsScanned ? `, ${report.gitCommitsScanned} git commits` : ''),
  )
  if (report.sddPresets.length) {
    const summary = report.sddPresets
      .map((p) => `${p.displayName} (${p.specDir}, ${p.features.length} feature${p.features.length === 1 ? '' : 's'})`)
      .join('; ')
    lines.push(`SDD detected: ${summary}`)
  }
  lines.push('')

  if (!report.candidates.length) {
    lines.push('No additional high-confidence candidates matched the current filters.')
    lines.push('Tip: lower --min-score, scope with --path <dir>, or ask your AI coding agent to propose semantic links via `kankei-bootstrap`.')
    appendWebPageHint(lines, report)
    appendCommentRefHint(lines, report)
    return lines.join('\n')
  }

  report.candidates.forEach((c, idx) => {
    const toDisplay = c.to.startsWith('a_') ? `${c.codePath}::${c.codeLabel} [${c.to}]` : c.to
    lines.push(
      `${idx + 1}. [${c.confidence}, score ${c.score}] ${c.from} --${c.rel}--> ${toDisplay}`,
    )
    lines.push(`   Why: ${c.reasons.join(' · ')}`)
    lines.push(`   Note: ${c.suggestedNote}`)
  })

  lines.push('')
  const batchLabel = report.mode === 'starter' ? 'starter set' : 'expansion batch'
  if (options?.applied !== undefined) {
    lines.push(`Added ${options.applied} link(s) to .kankei/links.json.`)
    lines.push('Verify with `kankei check --fast --strict`. Once these prove useful in PRs, run `kankei discover` again to expand coverage incrementally.')
  } else {
    if (report.detectedAgents.length) {
      const names = report.detectedAgents.map((a) => a.displayName).join(', ')
      const unconfigured = report.detectedAgents.filter((a) => !a.configured)
      lines.push(`AI coding agent(s) detected (${names}) — recommended for review & refinement:`)
      if (unconfigured.length) {
        lines.push(`  1. Wire MCP & skill once: kankei install`)
      }
      lines.push(
        `  • Ask your agent: "Run the kankei-bootstrap skill (discover_links) to review this ${batchLabel}, drop any noise, and link the best ones."`,
      )
      lines.push(`  • Or apply directly without review: kankei discover --apply --limit ${report.candidates.length}`)
    } else {
      lines.push(`Next steps:`)
      lines.push(`  • Apply this ${batchLabel} directly: kankei discover --apply --limit ${report.candidates.length}`)
      lines.push(`  • Or create individual links with: kankei link "<from>" explains "<to>" --note "..."`)
    }
    if (report.totalCandidates > report.candidates.length) {
      lines.push(
        `  • ${report.totalCandidates - report.candidates.length} more candidate(s) available later — start small and run \`kankei discover\` again once these prove useful.`,
      )
    }
    appendWebPageHint(lines, report)
    appendCommentRefHint(lines, report)
  }

  return lines.join('\n')
}
