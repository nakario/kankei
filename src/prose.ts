import MarkdownIt from 'markdown-it'
import { Facts } from './facts'
import { hash } from './model'

const md = new MarkdownIt({ html: false, linkify: false })
export function slug(s: string) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s+/g, '-')
}
export function cleanHeadingMeta(raw: string): { title: string; explicitId?: string } {
  let explicitId: string | undefined
  let cleaned = raw
  const attrMatch = /\s*\{\s*#([A-Za-z0-9_.:-]+)\s*\}\s*$/.exec(cleaned)
  if (attrMatch) {
    explicitId = attrMatch[1]
    cleaned = cleaned.slice(0, attrMatch.index)
  }
  if (!explicitId) {
    const htmlIdMatch = /<a\s+[^>]*(?:id|name)=["']([A-Za-z0-9_.:-]+)["'][^>]*>/i.exec(cleaned)
    if (htmlIdMatch) explicitId = htmlIdMatch[1]
  }
  cleaned = cleaned.replace(/<\/?[a-zA-Z][^>]*>/g, '').trim()
  return { title: cleaned || raw.trim(), explicitId }
}

function maskFrontmatter(text: string): string {
  const firstLineEnd = text.indexOf('\n')
  if (firstLineEnd < 0) return text
  const firstLine = text.slice(0, firstLineEnd).replace(/\r$/, '')
  const isYaml = firstLine === '---'
  const isToml = firstLine === '+++'
  if (!isYaml && !isToml) return text

  const rawLines = text.split('\n')
  const maxScan = Math.min(rawLines.length - 1, 200)
  let closeLine = -1
  let sawKeyValue = false
  let nonEmptyInside = 0
  for (let i = 1; i <= maxScan; i++) {
    const line = rawLines[i].replace(/\r$/, '')
    if ((isYaml && (line === '---' || line === '...')) || (isToml && line === '+++')) {
      closeLine = i
      break
    }
    const trimmed = line.trim()
    if (!trimmed) continue
    nonEmptyInside++
    if (isYaml && /^#{1,6}\s/.test(trimmed)) return text
    if (isYaml && (/^[A-Za-z0-9_.-]+\s*:/.test(trimmed) || trimmed.startsWith('#'))) sawKeyValue = true
    if (isToml && (/^[A-Za-z0-9_.-]+\s*=/.test(trimmed) || trimmed.startsWith('[') || trimmed.startsWith('#')))
      sawKeyValue = true
  }
  if (closeLine < 0 || (nonEmptyInside > 0 && !sawKeyValue)) return text

  const out = rawLines.slice()
  for (let i = 0; i <= closeLine; i++) {
    out[i] = out[i].endsWith('\r') ? '\r' : ''
  }
  return out.join('\n')
}

function sectionFingerprint(text: string, bodyStart: number, bodyEnd: number) {
  return hash('section\n' + text.slice(bodyStart, bodyEnd).replace(/\r\n/g, '\n').trim())
}
function block(
  f: Facts,
  start: number,
  end: number,
  heading: boolean,
  mentions: boolean,
  urls?: string[],
  title?: string,
  fingerprint?: string,
  explicitId?: string,
) {
  const doc = f.doc
  let s = doc.text.slice(start, end)
  start += s.length - s.trimStart().length
  s = s.trim()
  if (!s) return
  if (Buffer.byteLength(s) > 16384) {
    f.warn('Skipped long text block')
    return
  }
  if (f.atLimit()) {
    if (!f.diagnostics.some((d) => d.message.startsWith('Per-file anchor limit'))) {
      f.warn(`Per-file anchor limit (${f.maxAnchors}) reached; remaining prose anchors skipped`)
    }
    return
  }
  const a = f.add(heading ? 'heading' : 'paragraph', doc.range(start, start + s.length), title, fingerprint)
  if (heading) {
    const base = slug(title ?? s)
    if (base) {
      let key = base,
        num = 0
      while (f.headings.has(key)) key = base + '-' + ++num
      f.headings.set(key, a)
    }
    if (explicitId) {
      const explicitKey = explicitId.trim().toLowerCase()
      if (explicitKey && !f.headings.has(explicitKey)) f.headings.set(explicitKey, a)
    }
  }
  if (urls?.length) {
    for (const match of s.matchAll(/(?<!!)\[[^\]\n]*\]\(\s*([^\s()<>]+)\s*(?:["'][^"']*["'])?\s*\)/g)) {
      if (f.atLimit()) break
      const url = match[1],
        at = urls.findIndex((u) => u === url || u === md.normalizeLink(url))
      if (at < 0 || url.startsWith('/') || /^[a-z][\w+.-]*:/i.test(url)) continue
      urls.splice(at, 1)
      const idx = start + match.index! + match[0].indexOf(url, match[0].indexOf('](') + 2)
      f.urls.push({ a: f.add('url', doc.range(idx, idx + url.length)), url })
    }
  }
  if (mentions)
    for (const m of s.matchAll(/(?<![`\\])`([\p{L}_$][\p{L}\p{N}_$]*)`(?!`)/gu)) {
      if (f.atLimit()) break
      const i = start + m.index! + 1
      f.mentions.push(f.add('mention', doc.range(i, i + m[1].length)))
    }
}

type SectionHeading = {
  startLine: number
  endLine: number
  level: number
  titleStart: number
  titleEnd: number
  title: string
}

function emitSectionHeadings(f: Facts, headings: SectionHeading[], mentions: boolean) {
  const { text, lines } = f.doc
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i]
    let bodyEnd = text.length
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= h.level) {
        bodyEnd = lines[headings[j].startLine] ?? text.length
        break
      }
    }
    const bodyStart = lines[h.endLine] ?? text.length
    const fp = sectionFingerprint(text, bodyStart, bodyEnd)
    block(f, h.titleStart, h.titleEnd, true, mentions, undefined, h.title, fp)
  }
}

const RST_ADORNMENT = /^([=\-~^"'#*+`:.!$&(),/;<>?@[\\\]_{|}])\1{2,}\s*$/

function parseRst(f: Facts, mentions: boolean) {
  const { text, lines } = f.doc
  const lineText = (i: number) => {
    const r = f.doc.lineRange(i)
    return { start: r.start, end: r.end, raw: text.slice(r.start, r.end) }
  }
  const headings: SectionHeading[] = []
  const headingLines = new Set<number>()
  const levelMap = new Map<string, number>()
  const levelOf = (key: string) => {
    let lv = levelMap.get(key)
    if (!lv) {
      lv = levelMap.size + 1
      levelMap.set(key, lv)
    }
    return lv
  }
  for (let i = 0; i < lines.length; i++) {
    const cur = lineText(i)
    const trimmed = cur.raw.trim()
    if (!trimmed) continue
    // Overline + title + underline heading
    const overMatch = RST_ADORNMENT.exec(trimmed)
    if (overMatch && i + 2 < lines.length) {
      const mid = lineText(i + 1)
      const under = lineText(i + 2)
      const midTrim = mid.raw.trim()
      const underTrim = under.raw.trim()
      const underMatch = RST_ADORNMENT.exec(underTrim)
      if (
        midTrim &&
        !RST_ADORNMENT.test(midTrim) &&
        underMatch &&
        underMatch[1] === overMatch[1] &&
        underTrim.length >= midTrim.length
      ) {
        headings.push({
          startLine: i,
          endLine: i + 3,
          level: levelOf('over:' + overMatch[1]),
          titleStart: mid.start,
          titleEnd: mid.end,
          title: midTrim,
        })
        headingLines.add(i)
        headingLines.add(i + 1)
        headingLines.add(i + 2)
        i += 2
        continue
      }
    }
    // Title + underline heading
    if (!overMatch && !/^\s/.test(cur.raw) && !trimmed.startsWith('..') && i + 1 < lines.length) {
      const next = lineText(i + 1)
      const nextTrim = next.raw.trim()
      const underMatch = RST_ADORNMENT.exec(nextTrim)
      if (underMatch && nextTrim.length >= trimmed.length) {
        headings.push({
          startLine: i,
          endLine: i + 2,
          level: levelOf('under:' + underMatch[1]),
          titleStart: cur.start,
          titleEnd: cur.end,
          title: trimmed,
        })
        headingLines.add(i)
        headingLines.add(i + 1)
        i += 1
      }
    }
  }
  emitSectionHeadings(f, headings, mentions)
  // Emit blank-line-delimited logical paragraphs for non-heading text blocks.
  let pStart = -1
  let pEnd = -1
  const flush = () => {
    if (pStart >= 0 && pEnd > pStart) block(f, pStart, pEnd, false, mentions)
    pStart = -1
    pEnd = -1
  }
  for (let i = 0; i < lines.length; i++) {
    if (headingLines.has(i)) {
      flush()
      continue
    }
    const r = f.doc.lineRange(i)
    if (!text.slice(r.start, r.end).trim()) {
      flush()
      continue
    }
    if (pStart < 0) pStart = r.start
    pEnd = r.end
  }
  flush()
}

function parseAdoc(f: Facts, mentions: boolean) {
  const { text, lines } = f.doc
  const headings: SectionHeading[] = []
  const headingLines = new Set<number>()
  for (let i = 0; i < lines.length; i++) {
    const r = f.doc.lineRange(i)
    const raw = text.slice(r.start, r.end)
    const m = /^(=+)\s+(.+?)\s*$/.exec(raw)
    if (m && m[1].length <= 6) {
      const idx = raw.indexOf(m[2])
      headings.push({
        startLine: i,
        endLine: i + 1,
        level: m[1].length,
        titleStart: r.start + idx,
        titleEnd: r.start + idx + m[2].length,
        title: m[2],
      })
      headingLines.add(i)
    }
  }
  emitSectionHeadings(f, headings, mentions)
  let pStart = -1
  let pEnd = -1
  const flush = () => {
    if (pStart >= 0 && pEnd > pStart) block(f, pStart, pEnd, false, mentions)
    pStart = -1
    pEnd = -1
  }
  for (let i = 0; i < lines.length; i++) {
    if (headingLines.has(i)) {
      flush()
      continue
    }
    const r = f.doc.lineRange(i)
    if (!text.slice(r.start, r.end).trim()) {
      flush()
      continue
    }
    if (pStart < 0) pStart = r.start
    pEnd = r.end
  }
  flush()
}

export function parseProse(f: Facts, mentions: boolean) {
  const { text, lines, info } = f.doc
  if (info.format === 'text') {
    if (/\.rst$/i.test(f.path)) {
      parseRst(f, mentions)
      return
    }
    if (/\.(?:adoc|asciidoc)$/i.test(f.path)) {
      parseAdoc(f, mentions)
      return
    }
    for (let i = 0; i < lines.length; i++) block(f, lines[i], lines[i + 1] ?? text.length, false, mentions)
    return
  }
  const tokens = md.parse(maskFrontmatter(text), {})
  const mdHeadings: { tokenIndex: number; level: number; startLine: number; endLine: number }[] = []
  for (const [i, t] of tokens.entries()) {
    if (t.type === 'inline' && t.map && t.content && tokens[i - 1]?.type === 'heading_open') {
      const open = tokens[i - 1]
      const level = Number(open.tag.slice(1)) || 1
      const map = open.map ?? t.map
      mdHeadings.push({ tokenIndex: i, level, startLine: map[0], endLine: map[1] })
    }
  }
  const headingFpByToken = new Map<number, string>()
  for (let h = 0; h < mdHeadings.length; h++) {
    const cur = mdHeadings[h]
    let bodyEnd = text.length
    for (let j = h + 1; j < mdHeadings.length; j++) {
      if (mdHeadings[j].level <= cur.level) {
        bodyEnd = lines[mdHeadings[j].startLine] ?? text.length
        break
      }
    }
    const bodyStart = lines[cur.endLine] ?? text.length
    headingFpByToken.set(cur.tokenIndex, sectionFingerprint(text, bodyStart, bodyEnd))
  }
  for (const [i, t] of tokens.entries()) {
    if (t.type !== 'inline' || !t.map || !t.content) continue
    const heading = tokens[i - 1]?.type === 'heading_open'
    const start = lines[t.map[0]] ?? 0,
      end = lines[t.map[1]] ?? text.length
    const src = text.slice(start, end),
      idx = src.indexOf(t.content)
    const urls = t.children
      ?.filter((c) => c.type === 'link_open')
      .map((c) => c.attrGet('href')!)
      .filter(Boolean)
    const rawTitle = heading ? t.children?.map((c) => c.content).join('') : undefined
    const meta = heading && rawTitle !== undefined ? cleanHeadingMeta(rawTitle) : undefined
    const title = meta ? meta.title : rawTitle
    const explicitId = meta?.explicitId
    const fp = heading ? headingFpByToken.get(i) : undefined
    if (idx >= 0) block(f, start + idx, start + idx + t.content.length, heading, mentions, urls, title, fp, explicitId)
    else block(f, start, end, heading, mentions, urls, title, fp, explicitId)
  }
}
