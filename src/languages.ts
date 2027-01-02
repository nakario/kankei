import path from 'node:path'
import { fail } from './model'

export type LspDocSupport = 'full' | 'partial' | 'none'

export type CustomCommentSyntax = {
  line?: string[]
  block?: [string, string][]
  docLine?: string[]
  docBlock?: [string, string][]
  lspDocSupport?: LspDocSupport
  skipDocCommentsForMentions?: boolean
}

export type CustomLanguageConfig = {
  id: string
  extensions: string[]
  lspLanguageId?: string
  testPatterns?: string[]
  manifestFiles?: string[]
  comments?: CustomCommentSyntax
}

export const BUILTIN_FORMATS = new Map<string, string>(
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

export const BUILTIN_CODE_FORMATS = new Set([
  'python',
  'typescript',
  'tsx',
  'javascript',
  'go',
  'rust',
  'java',
])

export const RESERVED_NON_CODE_FORMATS = new Set([
  'markdown',
  'text',
  'png',
  'jpeg',
  'webp',
  'asset',
  'directory',
])

const COMMON_LSP_LANGUAGE_IDS: Record<string, string> = {
  rb: 'ruby',
  rake: 'ruby',
  gemspec: 'ruby',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hh: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  cs: 'csharp',
  csx: 'csharp',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  php: 'php',
  dart: 'dart',
  lua: 'lua',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hrl: 'erlang',
  zig: 'zig',
  scala: 'scala',
  sc: 'scala',
  groovy: 'groovy',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  sql: 'sql',
  r: 'r',
  pl: 'perl',
  pm: 'perl',
  hs: 'haskell',
  ml: 'ocaml',
  mli: 'ocaml',
  fs: 'fsharp',
  fsx: 'fsharp',
  clj: 'clojure',
  cljs: 'clojure',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  proto: 'proto',
  tf: 'terraform',
  nix: 'nix',
}

const LANG_ID_RE = /^[a-z][a-z0-9._-]{0,31}$/
const EXT_RE = /^[a-z0-9][a-z0-9._-]{0,15}$/
const LSP_LANG_RE = /^[a-zA-Z0-9._+-]{1,64}$/
const MANIFEST_NAME_RE = /^[^/\\:\0-\x1f]{1,128}$/

export function normalizeExtension(raw: string): string {
  return raw.trim().replace(/^\.+/, '').toLowerCase()
}

function validateTokenList(raw: unknown, label: string): string[] {
  if (!Array.isArray(raw) || raw.length > 16) fail('badConfig', `Invalid ${label} in kankei.config.json`)
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item || item.length > 16 || /[\r\n]/.test(item)) {
      fail('badConfig', `Invalid entry in ${label} in kankei.config.json`)
    }
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function validatePairList(raw: unknown, label: string): [string, string][] {
  if (!Array.isArray(raw) || raw.length > 16) fail('badConfig', `Invalid ${label} in kankei.config.json`)
  const out: [string, string][] = []
  for (const pair of raw) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== 'string' ||
      typeof pair[1] !== 'string' ||
      !pair[0] ||
      !pair[1] ||
      pair[0].length > 16 ||
      pair[1].length > 16 ||
      /[\r\n]/.test(pair[0]) ||
      /[\r\n]/.test(pair[1])
    ) {
      fail('badConfig', `Invalid pair in ${label} in kankei.config.json`)
    }
    out.push([pair[0], pair[1]])
  }
  return out
}

function validateCommentSyntax(raw: unknown, langId: string): CustomCommentSyntax {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') {
    fail('badConfig', `Invalid languages[${langId}].comments in kankei.config.json`)
  }
  const obj = raw as Record<string, unknown>
  const allowed = ['line', 'block', 'docLine', 'docBlock', 'lspDocSupport', 'skipDocCommentsForMentions']
  if (Object.keys(obj).some((k) => !allowed.includes(k))) {
    fail('badConfig', `Unknown key in languages[${langId}].comments in kankei.config.json`)
  }
  const result: CustomCommentSyntax = {}
  if (obj.line !== undefined) result.line = validateTokenList(obj.line, `languages[${langId}].comments.line`)
  if (obj.block !== undefined) result.block = validatePairList(obj.block, `languages[${langId}].comments.block`)
  if (obj.docLine !== undefined) result.docLine = validateTokenList(obj.docLine, `languages[${langId}].comments.docLine`)
  if (obj.docBlock !== undefined)
    result.docBlock = validatePairList(obj.docBlock, `languages[${langId}].comments.docBlock`)
  if (obj.lspDocSupport !== undefined) {
    if (obj.lspDocSupport !== 'full' && obj.lspDocSupport !== 'partial' && obj.lspDocSupport !== 'none') {
      fail('badConfig', `Invalid languages[${langId}].comments.lspDocSupport in kankei.config.json`)
    }
    result.lspDocSupport = obj.lspDocSupport
  }
  if (obj.skipDocCommentsForMentions !== undefined) {
    if (typeof obj.skipDocCommentsForMentions !== 'boolean') {
      fail('badConfig', `Invalid languages[${langId}].comments.skipDocCommentsForMentions in kankei.config.json`)
    }
    result.skipDocCommentsForMentions = obj.skipDocCommentsForMentions
  }
  return result
}

export function validateCustomLanguages(raw: unknown): CustomLanguageConfig[] {
  if (!Array.isArray(raw) || raw.length > 64) {
    fail('badConfig', 'languages in kankei.config.json must be an array (up to 64 entries)')
  }
  const seenIds = new Set<string>()
  const seenExts = new Set<string>()
  const out: CustomLanguageConfig[] = []
  const allowedKeys = ['id', 'extensions', 'lspLanguageId', 'testPatterns', 'manifestFiles', 'comments']

  for (const entry of raw) {
    if (!entry || Array.isArray(entry) || typeof entry !== 'object') {
      fail('badConfig', 'Each languages entry in kankei.config.json must be an object')
    }
    const obj = entry as Record<string, unknown>
    if (Object.keys(obj).some((k) => !allowedKeys.includes(k))) {
      fail('badConfig', 'Unknown key in languages entry in kankei.config.json')
    }
    if (typeof obj.id !== 'string' || !LANG_ID_RE.test(obj.id)) {
      fail('badConfig', 'Each language requires a lowercase id matching ^[a-z][a-z0-9._-]{0,31}$')
    }
    const id = obj.id
    if (RESERVED_NON_CODE_FORMATS.has(id) || BUILTIN_CODE_FORMATS.has(id)) {
      fail('badConfig', `Language id "${id}" collides with a built-in format`)
    }
    if (seenIds.has(id)) {
      fail('badConfig', `Duplicate language id "${id}" in kankei.config.json`)
    }
    seenIds.add(id)

    if (!Array.isArray(obj.extensions) || obj.extensions.length === 0 || obj.extensions.length > 32) {
      fail('badConfig', `languages[${id}].extensions must be a non-empty array (up to 32 extensions)`)
    }
    const extensions: string[] = []
    for (const rawExt of obj.extensions) {
      if (typeof rawExt !== 'string') {
        fail('badConfig', `Invalid extension in languages[${id}].extensions`)
      }
      const ext = normalizeExtension(rawExt)
      if (!EXT_RE.test(ext)) {
        fail('badConfig', `Invalid extension "${rawExt}" in languages[${id}].extensions`)
      }
      if (BUILTIN_FORMATS.has(ext)) {
        fail('badConfig', `Extension ".${ext}" in languages[${id}] collides with a built-in format`)
      }
      if (seenExts.has(ext)) {
        fail('badConfig', `Duplicate extension ".${ext}" across languages in kankei.config.json`)
      }
      seenExts.add(ext)
      extensions.push(ext)
    }

    let lspLanguageId: string | undefined
    if (obj.lspLanguageId !== undefined) {
      if (typeof obj.lspLanguageId !== 'string' || !LSP_LANG_RE.test(obj.lspLanguageId)) {
        fail('badConfig', `Invalid languages[${id}].lspLanguageId in kankei.config.json`)
      }
      lspLanguageId = obj.lspLanguageId
    }

    let testPatterns: string[] | undefined
    if (obj.testPatterns !== undefined) {
      if (!Array.isArray(obj.testPatterns) || obj.testPatterns.length > 32) {
        fail('badConfig', `Invalid languages[${id}].testPatterns in kankei.config.json`)
      }
      testPatterns = []
      for (const pat of obj.testPatterns) {
        if (typeof pat !== 'string' || !pat.trim() || pat.length > 128 || /[\0\r\n]/.test(pat)) {
          fail('badConfig', `Invalid pattern in languages[${id}].testPatterns`)
        }
        testPatterns.push(pat.trim())
      }
    }

    let manifestFiles: string[] | undefined
    if (obj.manifestFiles !== undefined) {
      if (!Array.isArray(obj.manifestFiles) || obj.manifestFiles.length > 32) {
        fail('badConfig', `Invalid languages[${id}].manifestFiles in kankei.config.json`)
      }
      manifestFiles = []
      for (const mf of obj.manifestFiles) {
        if (typeof mf !== 'string' || !MANIFEST_NAME_RE.test(mf) || mf === '.' || mf === '..') {
          fail('badConfig', `Invalid filename in languages[${id}].manifestFiles`)
        }
        manifestFiles.push(mf)
      }
    }

    const comments = obj.comments !== undefined ? validateCommentSyntax(obj.comments, id) : undefined
    out.push({
      id,
      extensions,
      ...(lspLanguageId ? { lspLanguageId } : {}),
      ...(testPatterns ? { testPatterns } : {}),
      ...(manifestFiles ? { manifestFiles } : {}),
      ...(comments ? { comments } : {}),
    })
  }
  return out
}

export function extensionOf(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'))
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return ''
  return base.slice(idx + 1).toLowerCase()
}

export function resolveFormat(
  filePath: string,
  customLanguages?: CustomLanguageConfig[],
  extraExtensions?: Map<string, string>,
): string {
  const ext = extensionOf(filePath)
  if (!ext) return 'asset'
  const builtin = BUILTIN_FORMATS.get(ext)
  if (builtin) return builtin
  if (customLanguages) {
    for (const lang of customLanguages) {
      if (lang.extensions.includes(ext)) return lang.id
    }
  }
  if (extraExtensions) {
    const extra = extraExtensions.get(ext)
    if (extra) return extra
  }
  return 'asset'
}

export function isBuiltinCodeFormat(fmt: string): boolean {
  return BUILTIN_CODE_FORMATS.has(fmt)
}

export function isCodeFormat(
  fmt: string,
  customLanguages?: CustomLanguageConfig[],
  extraFormats?: Set<string>,
): boolean {
  if (BUILTIN_CODE_FORMATS.has(fmt)) return true
  if (RESERVED_NON_CODE_FORMATS.has(fmt)) return false
  if (customLanguages?.some((l) => l.id === fmt)) return true
  if (extraFormats?.has(fmt)) return true
  return false
}

export function findCustomLanguageById(
  id: string,
  customLanguages?: CustomLanguageConfig[],
): CustomLanguageConfig | undefined {
  return customLanguages?.find((l) => l.id === id)
}

export function findCustomLanguageByPath(
  filePath: string,
  customLanguages?: CustomLanguageConfig[],
): CustomLanguageConfig | undefined {
  const ext = extensionOf(filePath)
  if (!ext || !customLanguages?.length) return undefined
  return customLanguages.find((l) => l.extensions.includes(ext))
}

export function isCodeExtension(filePath: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const fmt = resolveFormat(filePath, customLanguages)
  return isCodeFormat(fmt, customLanguages)
}

// Safe glob/suffix matcher for custom testPatterns (no user-supplied regexes, zero ReDoS risk).
// - Plain suffix without `/`, `*`, `?` (e.g. `_spec.rb`, `Tests.cs`): matches basename suffix (case-insensitive).
// - Patterns with `*`, `?`, or `/` (e.g. `spec/**`, `*_test.rb`, `**/*Test.kt`): matches workspace-relative POSIX path.
export function matchesTestPattern(relPath: string, pattern: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  const lowerPath = norm.toLowerCase()
  const lowerBase = path.posix.basename(lowerPath)
  const pat = pattern.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  if (!pat) return false

  if (!pat.includes('/') && !pat.includes('*') && !pat.includes('?')) {
    return lowerBase.endsWith(pat)
  }

  // Convert simple glob (`**`, `*`, `?`) to an anchored linear regex.
  const matchTarget = pat.includes('/') ? lowerPath : lowerBase
  let reSrc = '^'
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i]
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        // Collapse consecutive '*'
        while (pat[i + 1] === '*') i++
        if (pat[i + 1] === '/') {
          i++
          reSrc += '(?:.*/)?'
        } else {
          reSrc += '.*'
        }
      } else {
        reSrc += '[^/]*'
      }
    } else if (ch === '?') {
      reSrc += '[^/]'
    } else {
      reSrc += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  reSrc += '$'
  return new RegExp(reSrc).test(matchTarget)
}

export function isTestPath(relPath: string, customLanguages?: CustomLanguageConfig[]): boolean {
  const norm = relPath.replace(/\\/g, '/')
  if (
    /(?:^|\/)(?:__tests__|tests?)\//i.test(norm) ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(norm) ||
    /(?:^|\/)test_[^/]+\.py$/i.test(norm) ||
    /_test\.(?:py|go|rs)$/i.test(norm) ||
    /Test\.java$/.test(norm)
  ) {
    return true
  }
  if (customLanguages) {
    for (const lang of customLanguages) {
      if (!lang.testPatterns?.length) continue
      const ext = extensionOf(norm)
      // Apply testPatterns scoped to this language's extensions (or directory patterns containing `/`)
      const extMatches = ext !== '' && lang.extensions.includes(ext)
      for (const pat of lang.testPatterns) {
        if (!extMatches && !pat.includes('/')) continue
        if (matchesTestPattern(norm, pat)) return true
      }
    }
  }
  return false
}

export function isCustomManifestFile(relPath: string, customLanguages?: CustomLanguageConfig[]): boolean {
  if (!customLanguages?.length) return false
  const base = path.posix.basename(relPath.replace(/\\/g, '/')).toLowerCase()
  for (const lang of customLanguages) {
    if (lang.manifestFiles?.some((m) => m.toLowerCase() === base)) return true
  }
  return false
}

export function resolveLspLanguageId(
  filePath: string,
  format: string,
  customLanguages?: CustomLanguageConfig[],
): string {
  if (format === 'tsx') return 'typescriptreact'
  if (filePath.toLowerCase().endsWith('.jsx')) return 'javascriptreact'
  const custom = findCustomLanguageById(format, customLanguages) ?? findCustomLanguageByPath(filePath, customLanguages)
  if (custom?.lspLanguageId) return custom.lspLanguageId
  if (custom) return custom.id
  if (format && format !== 'asset') return format
  const ext = extensionOf(filePath)
  if (ext && COMMON_LSP_LANGUAGE_IDS[ext]) return COMMON_LSP_LANGUAGE_IDS[ext]
  return 'plaintext'
}
