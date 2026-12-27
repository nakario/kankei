import MarkdownIt from 'markdown-it'
import { Facts } from './facts'

const md = new MarkdownIt({ html: false, linkify: false })
export function slug(s: string) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '')
    .replace(/\s+/g, '-')
}
function block(
  f: Facts,
  start: number,
  end: number,
  heading: boolean,
  mentions: boolean,
  urls?: string[],
  title?: string,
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
  const a = f.add(heading ? 'heading' : 'paragraph', doc.range(start, start + s.length), title)
  if (heading) {
    const base = slug(title ?? s)
    let key = base,
      num = 0
    while (f.headings.has(key)) key = base + '-' + ++num
    f.headings.set(key, a)
  }
  if (urls?.length) {
    for (const match of s.matchAll(/(?<!!)\[[^\]\n]*\]\(\s*([^\s()<>]+)\s*(?:["'][^"']*["'])?\s*\)/g)) {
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
      const i = start + m.index! + 1
      f.mentions.push(f.add('mention', doc.range(i, i + m[1].length)))
    }
}
export function parseProse(f: Facts, mentions: boolean) {
  const { text, lines, info } = f.doc
  if (info.format === 'text') {
    for (let i = 0; i < lines.length; i++) block(f, lines[i], lines[i + 1] ?? text.length, false, mentions)
    return
  }
  const tokens = md.parse(text, {})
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
    const title = heading ? t.children?.map((c) => c.content).join('') : undefined
    if (idx >= 0) block(f, start + idx, start + idx + t.content.length, heading, mentions, urls, title)
    else block(f, start, end, heading, mentions, urls, title)
  }
}
