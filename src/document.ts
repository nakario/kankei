import { isUtf8 } from 'node:buffer'
import { Binding, fail, hash, Resource, Selector, TextBinding } from './model'

export const MAX_TEXT = 2 * 1024 * 1024,
  MAX_ASSET = 32 * 1024 * 1024
export const formats = new Map(
  Object.entries({
    py: 'python',
    pyi: 'python',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'tsx',
    go: 'go',
    rs: 'rust',
    java: 'java',
    md: 'markdown',
    mdx: 'markdown',
    markdown: 'markdown',
    txt: 'text',
    text: 'text',
    rst: 'text',
    adoc: 'text',
    png: 'png',
  }),
)
export const formatOf = (path: string) => formats.get(path.toLowerCase().split('.').pop()!) || 'asset'
const boundary = (bytes: Buffer, n: number) => n === bytes.length || (bytes[n] & 0xc0) !== 0x80

/** All public offsets are bytes in the original file. Tree-sitter JS and VS Code use UTF-16. */
export class Document {
  readonly info: Resource
  readonly text: string
  readonly lines: number[] = [0]
  private offsets?: Uint32Array
  constructor(
    readonly path: string,
    readonly data: Buffer,
    format = formatOf(path),
  ) {
    this.info = { path, revision: hash(data), format, size: data.length }
    this.text = data.length <= MAX_TEXT && !data.includes(0) && isUtf8(data) ? data.toString('utf8') : ''
    for (let i = 0; i < this.text.length; i++) if (this.text[i] === '\n') this.lines.push(i + 1)
  }
  byte(u16: number) {
    if (!Number.isSafeInteger(u16) || u16 < 0 || u16 > this.text.length)
      fail('badRange', 'Invalid UTF-16 position')
    if (this.data.length === this.text.length) return u16
    if (!this.offsets) {
      this.offsets = new Uint32Array(this.text.length + 1)
      let i = 0,
        b = 0
      for (const ch of this.text) {
        if (ch.length === 2) this.offsets[i + 1] = 0xffffffff
        i += ch.length
        b += Buffer.byteLength(ch)
        this.offsets[i] = b
      }
    }
    if (this.offsets[u16] === 0xffffffff) fail('badRange', 'Position splits a surrogate pair')
    return this.offsets[u16]
  }
  utf16(byte: number) {
    if (
      !Number.isSafeInteger(byte) ||
      byte < 0 ||
      byte > this.data.length ||
      !boundary(this.data, byte) ||
      (!this.text && byte)
    )
      fail('badRange', 'Byte offset outside UTF-8 text or inside a character')
    if (this.data.length === this.text.length) return byte
    let left = 0,
      right = this.text.length
    while (left < right) {
      let m = Math.floor((left + right) / 2)
      if ((this.text.charCodeAt(m) & 0xfc00) === 0xdc00) m--
      if (this.byte(m) < byte) left = m + (this.text.codePointAt(m)! > 0xffff ? 2 : 1)
      else right = m
    }
    return left
  }
  lineAt(offset: number) {
    let l = 0,
      r = this.lines.length
    while (l + 1 < r) {
      const m = (l + r) >> 1
      if (this.lines[m] <= offset) l = m
      else r = m
    }
    return l
  }
  position(byte: number) {
    const offset = this.utf16(byte),
      line = this.lineAt(offset)
    return {
      line,
      character: offset - this.lines[line] - (line === 0 && this.text.startsWith('\ufeff') ? 1 : 0),
    }
  }
  lineRange(line: number) {
    const start = this.lines[line]
    if (start === undefined) fail('badRange', 'Unknown line')
    return { start, end: start + this.text.slice(start, this.lines[line + 1]).replace(/[\r\n]+$/, '').length }
  }
  range(start: number, end: number): TextBinding {
    return this.bind({ kind: 'text', start: this.byte(start), end: this.byte(end) }) as TextBinding
  }
  bind(sel: Selector): Binding {
    const revision = this.info.revision
    if (sel.kind === 'file') return { kind: 'file', revision }
    if (sel.kind === 'rect') {
      const { x, y, width, height } = sel
      if (
        this.data.length < 24 ||
        this.data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        this.data.toString('ascii', 12, 16) !== 'IHDR'
      )
        fail('badSelector', 'Region selection requires a PNG image')
      if (
        ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 ||
        y < 0 ||
        width <= 0 ||
        height <= 0 ||
        x + width > this.data.readUInt32BE(16) ||
        y + height > this.data.readUInt32BE(20)
      )
        fail('badRange', 'Region outside image')
      return { kind: 'rect', revision, x, y, width, height }
    }
    if (sel.kind !== 'text') fail('badSelector', 'Unsupported selector')
    const { start, end } = sel
    if (
      !this.text ||
      ![start, end].every(Number.isSafeInteger) ||
      start < 0 ||
      end > this.data.length ||
      start >= end ||
      !boundary(this.data, start) ||
      !boundary(this.data, end) ||
      end - start > 16384
    )
      fail('badRange', 'Select 1–16384 complete UTF-8 bytes')
    let left = Math.max(0, start - 96),
      right = Math.min(this.data.length, end + 96)
    while (!boundary(this.data, left)) left++
    while (!boundary(this.data, right)) right--
    const read = (a: number, b: number) => this.data.toString('utf8', a, b)
    return {
      kind: 'text',
      revision,
      start,
      end,
      exact: read(start, end),
      prefix: read(left, start),
      suffix: read(end, right),
    }
  }
}
