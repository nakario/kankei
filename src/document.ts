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
    asciidoc: 'text',
    png: 'png',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    webp: 'webp',
  }),
)
export const isImageFormat = (fmt: string) => fmt === 'png' || fmt === 'jpeg' || fmt === 'webp'
export const formatOf = (path: string) => formats.get(path.toLowerCase().split('.').pop()!) || 'asset'
const boundary = (bytes: Buffer, n: number) => n === bytes.length || (bytes[n] & 0xc0) !== 0x80

export type ImageInfo = {
  format: 'png' | 'jpeg' | 'webp'
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
}

function parseExifOrientation(tiff: Buffer): number | undefined {
  if (tiff.length < 8) return undefined
  const le = tiff[0] === 0x49 && tiff[1] === 0x49
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d
  if (!le && !be) return undefined
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o))
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o))
  if (u16(2) !== 42) return undefined
  const ifd = u32(4)
  if (ifd < 8 || ifd + 2 > tiff.length) return undefined
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > tiff.length) break
    if (u16(entry) !== 0x0112) continue
    if (u16(entry + 2) !== 3 || u32(entry + 4) < 1) return undefined
    const val = u16(entry + 8)
    return val >= 1 && val <= 8 ? val : undefined
  }
  return undefined
}

function inspectPng(data: Buffer): ImageInfo | undefined {
  if (
    data.length < 24 ||
    data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    data.toString('ascii', 12, 16) !== 'IHDR'
  )
    return undefined
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  if (!width || !height) return undefined
  return { format: 'png', mime: 'image/png', width, height }
}

function inspectJpeg(data: Buffer): ImageInfo | undefined {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return undefined
  let offset = 2
  let width = 0
  let height = 0
  let orientation: number | undefined
  while (offset < data.length) {
    if (data[offset] !== 0xff) return undefined
    while (offset < data.length && data[offset] === 0xff) offset++
    if (offset >= data.length) return undefined
    const marker = data[offset++]
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (offset + 2 > data.length) return undefined
    const len = data.readUInt16BE(offset)
    if (len < 2 || offset + len > data.length) return undefined
    if (
      marker === 0xe1 &&
      orientation === undefined &&
      len >= 8 &&
      data.toString('ascii', offset + 2, offset + 8) === 'Exif\0\0'
    ) {
      orientation = parseExifOrientation(data.subarray(offset + 8, offset + len))
    } else if (
      !width &&
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (len < 7) return undefined
      height = data.readUInt16BE(offset + 3)
      width = data.readUInt16BE(offset + 5)
      if (!width || !height) return undefined
    }
    if (width && height && orientation !== undefined) break
    offset += len
  }
  if (!width || !height) return undefined
  if (orientation !== undefined && orientation >= 5 && orientation <= 8) [width, height] = [height, width]
  return { format: 'jpeg', mime: 'image/jpeg', width, height }
}

function inspectWebp(data: Buffer): ImageInfo | undefined {
  if (
    data.length < 20 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP'
  )
    return undefined
  const firstType = data.toString('ascii', 12, 16)
  const firstSize = data.readUInt32LE(16)
  if (20 + firstSize > data.length) return undefined
  const payload = data.subarray(20, 20 + firstSize)
  if (firstType === 'VP8 ') {
    if (
      payload.length < 10 ||
      (payload[0] & 1) !== 0 ||
      payload[3] !== 0x9d ||
      payload[4] !== 0x01 ||
      payload[5] !== 0x2a
    )
      return undefined
    const width = payload.readUInt16LE(6) & 0x3fff
    const height = payload.readUInt16LE(8) & 0x3fff
    if (!width || !height) return undefined
    return { format: 'webp', mime: 'image/webp', width, height }
  }
  if (firstType === 'VP8L') {
    if (payload.length < 5 || payload[0] !== 0x2f) return undefined
    const bits = payload.readUInt32LE(1)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >>> 14) & 0x3fff) + 1
    return { format: 'webp', mime: 'image/webp', width, height }
  }
  if (firstType === 'VP8X') {
    if (payload.length < 10) return undefined
    let width = (payload[4] | (payload[5] << 8) | (payload[6] << 16)) + 1
    let height = (payload[7] | (payload[8] << 8) | (payload[9] << 16)) + 1
    let orientation: number | undefined
    let offset = 20 + firstSize + (firstSize % 2)
    while (offset + 8 <= data.length) {
      const type = data.toString('ascii', offset, offset + 4)
      const size = data.readUInt32LE(offset + 4)
      const end = offset + 8 + size
      if (end > data.length) break
      if (type === 'EXIF') {
        let exif = data.subarray(offset + 8, end)
        if (exif.length >= 6 && exif.toString('ascii', 0, 6) === 'Exif\0\0') exif = exif.subarray(6)
        orientation = parseExifOrientation(exif)
        break
      }
      offset = end + (size % 2)
    }
    if (orientation !== undefined && orientation >= 5 && orientation <= 8) [width, height] = [height, width]
    return { format: 'webp', mime: 'image/webp', width, height }
  }
  return undefined
}

export function inspectImage(data: Buffer): ImageInfo | undefined {
  return inspectPng(data) ?? inspectJpeg(data) ?? inspectWebp(data)
}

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
    if (sel.kind === 'path') return { kind: 'path' }
    if (sel.kind === 'directory') fail('badSelector', 'Directory selector requires a directory path')
    if (sel.kind === 'rect') {
      const { x, y, width, height } = sel
      const image = inspectImage(this.data)
      if (!image) fail('badSelector', 'Region selection requires a PNG, JPEG, or WebP image')
      if (
        ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 ||
        y < 0 ||
        width <= 0 ||
        height <= 0 ||
        x + width > image.width ||
        y + height > image.height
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
