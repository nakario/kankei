import { Document } from './document'
import { slug } from './prose'

export type WebSection = {
  id: string
  label: string
  kind: 'element' | 'heading' | 'case' | 'entry'
  start: number
  end: number
  startLine: number
  endLine: number
  exact: string
}

const WEB_PAGE_EXT_RE = /\.(tsx|jsx|html?)$/i
const HTML_EXT_RE = /\.html?$/i
const JSX_EXT_RE = /\.(tsx|jsx)$/i

const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

export function isWebPageFile(rel: string): boolean {
  return WEB_PAGE_EXT_RE.test(rel)
}

export function isHtmlFile(rel: string): boolean {
  return HTML_EXT_RE.test(rel)
}

export function isJsxFile(rel: string): boolean {
  return JSX_EXT_RE.test(rel)
}

function findMatchingTagEnd(text: string, tagName: string, openTagEnd: number): number {
  const lowerTag = tagName.toLowerCase()
  const re = new RegExp(`<(/?)(${tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=[\\s/>])[^>]*>`, 'gi')
  re.lastIndex = openTagEnd
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const full = m[0]
    const isClose = m[1] === '/'
    const isSelfClosing = full.endsWith('/>')
    if (isClose) {
      depth--
      if (depth === 0) return m.index + full.length
    } else if (!isSelfClosing && !HTML_VOID_TAGS.has(lowerTag)) {
      depth++
    }
  }
  return openTagEnd
}

function stripTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function parseHtmlSections(doc: Document): WebSection[] {
  const text = doc.text
  if (!text) return []
  // Mask HTML comments, <script>, and <style> blocks with spaces to preserve offsets.
  const masked = text.replace(
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi,
    (m) => m.replace(/[^\r\n]/g, ' '),
  )

  const sections: WebSection[] = []
  const seenSpans = new Set<string>()
  const push = (id: string, label: string, kind: WebSection['kind'], start: number, end: number) => {
    if (!id || end <= start) return
    const key = `${id}\0${start}\0${end}`
    if (seenSpans.has(key)) return
    seenSpans.add(key)
    sections.push({
      id,
      label: label || id,
      kind,
      start,
      end,
      startLine: doc.lineAt(start) + 1,
      endLine: doc.lineAt(Math.max(start, end - 1)) + 1,
      exact: text.slice(start, end),
    })
  }

  // 1. Elements with explicit id="..." or data-section="..."
  const elemRe = /<([A-Za-z][A-Za-z0-9-]*)\b([^>]*)>/g
  let m: RegExpExecArray | null
  while ((m = elemRe.exec(masked)) !== null) {
    const tag = m[1]
    const attrs = m[2]
    const idMatch = /\b(?:id|data-section)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs)
    if (!idMatch) continue
    const id = (idMatch[1] ?? idMatch[2] ?? '').trim()
    if (!id) continue
    const openEnd = m.index + m[0].length
    const isSelfClosing = m[0].endsWith('/>') || HTML_VOID_TAGS.has(tag.toLowerCase())
    const end = isSelfClosing ? openEnd : findMatchingTagEnd(masked, tag, openEnd)
    const innerLabel = stripTags(text.slice(openEnd, Math.min(end, openEnd + 200))).slice(0, 80)
    push(id, innerLabel || id, 'element', m.index, end)
  }

  // 2. HTML headings <h1>..<h6> (slug-addressable even without an explicit id attribute)
  const headingRe = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/gi
  const headings: { level: number; start: number; end: number; title: string; slugId: string }[] = []
  while ((m = headingRe.exec(masked)) !== null) {
    const title = stripTags(text.slice(m.index + m[0].indexOf('>') + 1, m.index + m[0].lastIndexOf('<')))
    const slugId = slug(title)
    if (!slugId) continue
    headings.push({ level: Number(m[1]), start: m.index, end: m.index + m[0].length, title, slugId })
  }
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i]
    // Already covered if an explicit id matched the exact same slug on the heading tag.
    if (sections.some((s) => s.id.toLowerCase() === h.slugId && s.start === h.start)) continue
    push(h.slugId, h.title, 'heading', h.start, h.end)
  }

  return sections.sort((a, b) => a.start - b.start || a.end - b.end)
}

function scanBalancedBraces(text: string, openBraceIdx: number): number {
  if (text[openBraceIdx] !== '{') return -1
  let depth = 0
  let i = openBraceIdx
  while (i < text.length) {
    const ch = text[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2)
      i = nl < 0 ? text.length : nl + 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      i = close < 0 ? text.length : close + 2
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return -1
}

function findSwitchCaseEnd(text: string, afterColon: number): number {
  let braceDepth = 0
  let parenDepth = 0
  let i = afterColon
  while (i < text.length) {
    const ch = text[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2)
      i = nl < 0 ? text.length : nl + 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      i = close < 0 ? text.length : close + 2
      continue
    }
    if (ch === '{') braceDepth++
    else if (ch === '}') {
      if (braceDepth === 0) return i
      braceDepth--
    } else if (ch === '(') parenDepth++
    else if (ch === ')') {
      if (parenDepth > 0) parenDepth--
    } else if (braceDepth === 0 && parenDepth === 0 && ch === '\n') {
      const rest = text.slice(i + 1)
      if (/^[ \t]*(?:case\s+['"`]|default\s*:)/.test(rest)) {
        return i
      }
    }
    i++
  }
  return text.length
}

function parseJsxSections(doc: Document): WebSection[] {
  const text = doc.text
  if (!text) return []

  const sections: WebSection[] = []
  const seenSpans = new Set<string>()
  const push = (id: string, label: string, kind: WebSection['kind'], start: number, end: number) => {
    // Trim trailing whitespace/newlines cleanly
    while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t' || text[end - 1] === '\r' || text[end - 1] === '\n')) {
      end--
    }
    if (!id || end <= start) return
    const key = `${id}\0${start}\0${end}`
    if (seenSpans.has(key)) return
    seenSpans.add(key)
    sections.push({
      id,
      label: label || id,
      kind,
      start,
      end,
      startLine: doc.lineAt(start) + 1,
      endLine: doc.lineAt(Math.max(start, end - 1)) + 1,
      exact: text.slice(start, end),
    })
  }

  // 1. JSX elements with static id="..." / id={'...'} / data-section="..."
  const jsxTagRe = /<([A-Za-z][A-Za-z0-9._-]*)\b([^<>]*)>/g
  let m: RegExpExecArray | null
  while ((m = jsxTagRe.exec(text)) !== null) {
    const tag = m[1]
    const attrs = m[2]
    const idMatch = /\b(?:id|data-section)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)')\s*\})/.exec(attrs)
    if (!idMatch) continue
    const id = (idMatch[1] ?? idMatch[2] ?? idMatch[3] ?? idMatch[4] ?? '').trim()
    if (!id || id.includes('{') || id.includes('$')) continue
    const openEnd = m.index + m[0].length
    const isSelfClosing = m[0].endsWith('/>') || HTML_VOID_TAGS.has(tag.toLowerCase())
    const end = isSelfClosing ? openEnd : findMatchingTagEnd(text, tag, openEnd)
    push(id, `${tag}#${id}`, 'element', m.index, end)
  }

  // 2. `case "section-id":` branches (common in multi-page / lesson / tab React components)
  const caseRe = /^[ \t]*case\s+(?:"([A-Za-z0-9_.:/-]+)"|'([A-Za-z0-9_.:/-]+)')\s*:/gm
  while ((m = caseRe.exec(text)) !== null) {
    const id = (m[1] ?? m[2] ?? '').trim()
    if (!id || id.length < 2) continue
    const start = m.index + (m[0].length - m[0].trimStart().length)
    const end = findSwitchCaseEnd(text, m.index + m[0].length)
    push(id, `case "${id}"`, 'case', start, end)
  }

  // 3. Data-driven page/section object entries `{ id: "section-id", ... }`
  const entryRe = /\{\s*id\s*:\s*(?:"([A-Za-z0-9_.:/-]+)"|'([A-Za-z0-9_.:/-]+)')\s*,/g
  while ((m = entryRe.exec(text)) !== null) {
    const id = (m[1] ?? m[2] ?? '').trim()
    if (!id || id.length < 2) continue
    const end = scanBalancedBraces(text, m.index)
    if (end > m.index) {
      push(id, `{ id: "${id}" }`, 'entry', m.index, end)
    }
  }

  return sections.sort((a, b) => a.start - b.start || a.end - b.end)
}

export function parseWebSections(doc: Document): WebSection[] {
  if (!doc.text || !isWebPageFile(doc.path)) return []
  if (isHtmlFile(doc.path)) return parseHtmlSections(doc)
  if (isJsxFile(doc.path)) return parseJsxSections(doc)
  return []
}

export function hasRenderedWebCopy(doc: Document): boolean {
  if (!doc.text || !isWebPageFile(doc.path)) return false
  if (isHtmlFile(doc.path)) return /<[a-zA-Z]/.test(doc.text)
  // For TSX/JSX, check for actual JSX tags or web sections (avoid utility hooks / pure logic .tsx).
  if (parseJsxSections(doc).length > 0) return true
  return /<[A-Za-z][A-Za-z0-9._-]*(?:\s|>|\/)/.test(doc.text) && /<\/[A-Za-z][A-Za-z0-9._-]*>/.test(doc.text)
}

export function formatWebSectionLocators(doc: Document): { section: WebSection; locator: string }[] {
  const sections = parseWebSections(doc).filter((s) => Buffer.byteLength(s.exact) <= 16384)
  const counts = new Map<string, number>()
  for (const s of sections) {
    const k = s.id.toLowerCase()
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return sections.map((s) => {
    const dup = (counts.get(s.id.toLowerCase()) ?? 0) > 1
    const locator = dup ? `${doc.path}::#${s.id}@L${s.startLine}` : `${doc.path}::#${s.id}`
    return { section: s, locator }
  })
}

export function findWebSection(
  doc: Document,
  fragment: string,
): { section?: WebSection; ambiguous?: WebSection[] } {
  const sections = parseWebSections(doc)
  if (!sections.length) return {}

  // Support explicit line disambiguation `#id@L<line>`
  const lineMatch = /^(.+)@L(\d+)$/.exec(fragment)
  if (lineMatch) {
    const base = lineMatch[1]
    const targetLine = Number(lineMatch[2])
    const baseLower = base.toLowerCase()
    const baseSlug = slug(base)
    const hit = sections.find(
      (s) =>
        s.startLine === targetLine &&
        (s.id === base || s.id.toLowerCase() === baseLower || (baseSlug && slug(s.id) === baseSlug)),
    )
    return hit ? { section: hit } : {}
  }

  const exact = sections.filter((s) => s.id === fragment)
  if (exact.length === 1) return { section: exact[0] }
  if (exact.length > 1) return { ambiguous: exact }

  const lower = fragment.toLowerCase()
  const ci = sections.filter((s) => s.id.toLowerCase() === lower)
  if (ci.length === 1) return { section: ci[0] }
  if (ci.length > 1) return { ambiguous: ci }

  const sl = slug(fragment)
  if (sl) {
    const bySlug = sections.filter((s) => slug(s.id) === sl || slug(s.label) === sl)
    if (bySlug.length === 1) return { section: bySlug[0] }
    if (bySlug.length > 1) return { ambiguous: bySlug }
  }

  // Support `-1`, `-2` duplicate suffix like Markdown headings
  const dupMatch = /^(.+)-(\d+)$/.exec(fragment)
  if (dupMatch) {
    const baseLower = dupMatch[1].toLowerCase()
    const idx = Number(dupMatch[2])
    const matches = sections.filter((s) => s.id.toLowerCase() === baseLower)
    if (idx >= 0 && idx < matches.length) return { section: matches[idx] }
  }

  return {}
}

export function extractWebSectionIdFromText(exact: string): string | undefined {
  const tagId = /^<[A-Za-z][A-Za-z0-9._-]*\b[^<>]*\b(?:id|data-section)\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*(?:"([^"]+)"|'([^']+)')\s*\})/.exec(
    exact.trimStart(),
  )
  if (tagId) return (tagId[1] ?? tagId[2] ?? tagId[3] ?? tagId[4])?.trim()
  const caseId = /^case\s+(?:"([A-Za-z0-9_.:/-]+)"|'([A-Za-z0-9_.:/-]+)')\s*:/.exec(exact.trimStart())
  if (caseId) return (caseId[1] ?? caseId[2])?.trim()
  const entryId = /^\{\s*id\s*:\s*(?:"([A-Za-z0-9_.:/-]+)"|'([A-Za-z0-9_.:/-]+)')/.exec(exact.trimStart())
  if (entryId) return (entryId[1] ?? entryId[2])?.trim()
  const htmlHeading = /^<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(exact.trimStart())
  if (htmlHeading) {
    const sl = slug(stripTags(htmlHeading[1]))
    if (sl) return sl
  }
  return undefined
}
