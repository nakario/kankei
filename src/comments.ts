import type { Node as SyntaxNode } from '@vscode/tree-sitter-wasm'
import type { Document } from './document'
import type { CustomCommentSyntax, CustomLanguageConfig, LspDocSupport } from './languages'

export type { LspDocSupport }
export type CommentKind = 'doc' | 'normal'
export type CommentRefKind = 'backtick' | 'qualified' | 'sphinx-role' | 'jsdoc-link' | 'file-path'

export type SerializedCommentBlock = {
  kind: CommentKind
  start: number // 0-based UTF-8 byte offset
  end: number // 0-based half-open UTF-8 byte offset
  enclosingName?: string
  localExcluded?: string[]
  calledInScope?: string[]
}

export type LanguageCommentProfile = {
  format: string
  lspDocSupport: LspDocSupport
  docSyntax: string
  /**
   * When true, native doc comments (e.g. Rust `///`, Java `/**`, Go declaration doc comments)
   * are deferred to the language's own LSP during mechanical `commentMentions` indexing,
   * while normal comments (`//`, `/*`) are still extracted.
   */
  skipDocCommentsForMentions: boolean
}

export const LANGUAGE_COMMENT_PROFILES: Record<string, LanguageCommentProfile> = {
  rust: {
    format: 'rust',
    lspDocSupport: 'full',
    docSyntax: 'Rustdoc (///, //!, [Symbol])',
    skipDocCommentsForMentions: true,
  },
  go: {
    format: 'go',
    lspDocSupport: 'full',
    docSyntax: 'Go Doc Comments ([Symbol])',
    skipDocCommentsForMentions: true,
  },
  java: {
    format: 'java',
    lspDocSupport: 'full',
    docSyntax: 'Javadoc ({@link}, @see, /// [Symbol])',
    skipDocCommentsForMentions: true,
  },
  typescript: {
    format: 'typescript',
    lspDocSupport: 'partial',
    docSyntax: 'JSDoc / TSDoc ({@link}, @see)',
    skipDocCommentsForMentions: false,
  },
  tsx: {
    format: 'tsx',
    lspDocSupport: 'partial',
    docSyntax: 'JSDoc / TSDoc ({@link}, @see)',
    skipDocCommentsForMentions: false,
  },
  javascript: {
    format: 'javascript',
    lspDocSupport: 'partial',
    docSyntax: 'JSDoc ({@link}, @see)',
    skipDocCommentsForMentions: false,
  },
  python: {
    format: 'python',
    lspDocSupport: 'none',
    docSyntax: 'Docstrings (PEP 257 / Sphinx / Google / NumPy)',
    skipDocCommentsForMentions: false,
  },
}

export function commentProfileFor(
  lang: string,
  customLanguages?: CustomLanguageConfig[],
): LanguageCommentProfile {
  if (LANGUAGE_COMMENT_PROFILES[lang]) return LANGUAGE_COMMENT_PROFILES[lang]
  const custom = customLanguages?.find((l) => l.id === lang)
  if (custom?.comments) {
    const lspDocSupport: LspDocSupport = custom.comments.lspDocSupport ?? 'none'
    const skipDocCommentsForMentions =
      custom.comments.skipDocCommentsForMentions ?? lspDocSupport === 'full'
    return {
      format: lang,
      lspDocSupport,
      docSyntax: `Custom (${lang})`,
      skipDocCommentsForMentions,
    }
  }
  return {
    format: lang,
    lspDocSupport: 'none',
    docSyntax: 'Plain comments',
    skipDocCommentsForMentions: false,
  }
}

export type ExtractedCommentBlock = {
  kind: CommentKind
  startIndex: number
  endIndex: number
  startLine: number // 1-based
  endLine: number // 1-based
  text: string
  enclosingName?: string
  localExcluded: Set<string>
  calledInScope: Set<string>
}

export type ExtractedCommentRef = {
  refKind: CommentRefKind
  rawText: string
  symbol: string
  qualifier?: string
  filePath?: string
  start: number // UTF-16 char offset in full source text
  end: number // UTF-16 char offset in full source text
  needsUnimportedCheck?: boolean
}

const JS_LIKE = new Set(['javascript', 'typescript', 'tsx'])

const SCOPE_CONTAINER_TYPES = new Set([
  'function_declaration',
  'function_definition',
  'function_item',
  'method_declaration',
  'method_definition',
  'class_declaration',
  'abstract_class_declaration',
  'class_definition',
  'interface_declaration',
  'enum_declaration',
  'impl_item',
  'struct_item',
  'enum_item',
  'trait_item',
  'arrow_function',
  'function_expression',
])

const GO_DECL_TYPES = new Set([
  'package_clause',
  'function_declaration',
  'method_declaration',
  'type_declaration',
  'var_declaration',
  'const_declaration',
])

const LOCAL_DECL_TYPES = new Set([
  'variable_declarator',
  'let_declaration',
  'short_var_declaration',
  'local_variable_declaration',
  'var_spec',
  'const_spec',
  'assignment',
])

// Generic words, language keywords, and common primitive/builtin names that should not
// auto-link as unqualified bare identifiers in comments.
export const COMMENT_IGNORED_WORDS = new Set([
  // Language keywords & literals
  'true',
  'false',
  'null',
  'none',
  'nil',
  'undefined',
  'void',
  'nan',
  'infinity',
  'self',
  'this',
  'super',
  'cls',
  'return',
  'yield',
  'await',
  'async',
  'const',
  'let',
  'var',
  'let',
  'mut',
  'pub',
  'def',
  'func',
  'function',
  'class',
  'struct',
  'enum',
  'trait',
  'impl',
  'interface',
  'type',
  'module',
  'package',
  'import',
  'export',
  'from',
  'static',
  'final',
  'private',
  'public',
  'protected',
  'default',
  'new',
  'delete',
  'throw',
  'raise',
  'try',
  'catch',
  'except',
  'finally',
  'match',
  'switch',
  'case',
  'break',
  'continue',
  'pass',
  'else',
  'elif',
  'while',
  'for',
  'loop',
  'with',
  'defer',
  'unsafe',
  'where',
  // Primitive / stdlib types
  'string',
  'str',
  'number',
  'num',
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'usize',
  'isize',
  'i8',
  'i16',
  'i32',
  'i64',
  'u8',
  'u16',
  'u32',
  'u64',
  'f32',
  'f64',
  'float',
  'double',
  'boolean',
  'bool',
  'byte',
  'bytes',
  'char',
  'rune',
  'any',
  'unknown',
  'never',
  'object',
  'array',
  'list',
  'dict',
  'tuple',
  'set',
  'map',
  'vec',
  'box',
  'arc',
  'option',
  'some',
  'result',
  'ok',
  'err',
  'error',
  'errors',
  'promise',
  'buffer',
  'stream',
  'date',
  'regexp',
  'symbol',
  'bigint',
  'json',
  'yaml',
  'toml',
  'html',
  'http',
  'https',
  'utf8',
  'utf16',
  'ascii',
  'todo',
  'fixme',
  'note',
  'hack',
  'xxx',
  // Generic domain/programming words prone to coincidental bare matches
  'config',
  'options',
  'opts',
  'params',
  'param',
  'args',
  'kwargs',
  'value',
  'values',
  'data',
  'item',
  'items',
  'entry',
  'entries',
  'node',
  'nodes',
  'name',
  'names',
  'path',
  'paths',
  'file',
  'files',
  'line',
  'lines',
  'text',
  'index',
  'count',
  'size',
  'length',
  'start',
  'end',
  'offset',
  'range',
  'key',
  'keys',
  'state',
  'status',
  'mode',
  'kind',
  'code',
  'info',
  'meta',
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
  'remove',
  'insert',
  'select',
  'search',
  'filter',
  'target',
  'source',
  'method',
  'plugin',
  'readme',
  'main',
  'init',
  'test',
  'tests',
  'spec',
  'mock',
  'stub',
  'util',
  'utils',
  'helper',
  'helpers',
])

const IGNORED_QUALIFIERS = new Set([
  'self',
  'this',
  'super',
  'cls',
  'std',
  'core',
  'alloc',
  'node',
  'java',
  'javax',
  'jakarta',
  'org',
  'com',
  'net',
  'io',
  'os',
  'sys',
  'fs',
  'path',
  'fmt',
  'http',
  'https',
  'json',
  'math',
  'object',
  'array',
  'string',
  'number',
  'boolean',
  'promise',
  'console',
  'window',
  'document',
  'process',
  'buffer',
  'globalthis',
  'import',
  'typing',
  'collections',
  'itertools',
  'functools',
  'pathlib',
  'unittest',
  'pytest',
  'asyncio',
  'dataclasses',
  'enum',
  'abc',
  're',
  'time',
  'datetime',
  'logging',
  'strings',
  'bytes',
  'slices',
  'maps',
  'errors',
  'context',
  'sync',
  'testing',
  'runtime',
  'reflect',
  'strconv',
  'filepath',
  'encoding',
])

const KNOWN_FILE_EXT_RE =
  /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|pyi|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|dart|zig|lua|sh|bash|zsh|sql|md|markdown|mdx|rst|adoc|asciidoc|txt|json|ya?ml|toml|xml|html?|css|scss|svg|png|jpe?g|webp|kankei)$/i

const URL_HOST_EXT_RE = /\.(?:com|org|net|io|dev|app|edu|gov|gg|ai|co|me|info)$/i

const STRONG_CONTRACT_PATTERNS: [RegExp, string][] = [
  [/\bkeep(?:s|ing)?\s+in\s+sync\b/i, 'keep in sync'],
  [/\b(?:stay|stays|remain|remains)\s+in\s+sync\b/i, 'in sync'],
  [/\bin\s+sync\s+with\b/i, 'in sync with'],
  [/\bmust\s+(?:match|stay|mirror|align|be|equal|follow|use|keep)\b/i, 'must match/stay'],
  [/\b(?:assumes?|relying\s+on|relies\s+on|depends?\s+on)\b/i, 'assumes/depends on'],
  [/\b(?:invariant|contract|coupled\s+(?:to|with)|compatible\s+with)\b/i, 'invariant/contract'],
  [/\b(?:mirrors?|corresponds?\s+to|aligned\s+with|matches?\s+the)\b/i, 'mirrors/matches'],
  [/\bworkaround\s+for\b/i, 'workaround'],
  [/同期|一致|前提|整合|不変条件|契約|依存/, '契約/同期制約'],
]

const MEDIUM_CONTRACT_PATTERNS: [RegExp, string][] = [
  [/\b(?:must|always|never|important|warning|caution)\b/i, 'normative cue'],
  [/\b(?:see|cf\.|refer\s+to|delegates?\s+to|handled\s+by|defined\s+in|implemented\s+in)\b/i, 'cross-reference cue'],
  [/参照|定義|実装|仕様|注意/, '参照/仕様キュー'],
]

export function detectContractCues(commentText: string): {
  hasContractCue: boolean
  strength: 'strong' | 'medium' | 'none'
  cues: string[]
} {
  const cues: string[] = []
  let hasStrong = false
  let hasMedium = false
  for (const [re, label] of STRONG_CONTRACT_PATTERNS) {
    if (re.test(commentText)) {
      hasStrong = true
      if (!cues.includes(label)) cues.push(label)
    }
  }
  for (const [re, label] of MEDIUM_CONTRACT_PATTERNS) {
    if (re.test(commentText)) {
      hasMedium = true
      if (!cues.includes(label)) cues.push(label)
    }
  }
  return {
    hasContractCue: hasStrong || hasMedium,
    strength: hasStrong ? 'strong' : hasMedium ? 'medium' : 'none',
    cues,
  }
}

function lineNumberAt(text: string, index: number): number {
  let line = 1
  const end = Math.min(index, text.length)
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) line++
  }
  return line
}

function nodeDeclName(n: SyntaxNode | null): string | undefined {
  if (!n) return undefined
  const direct = n.childForFieldName('name')
  if (direct && ['identifier', 'property_identifier', 'type_identifier', 'field_identifier'].includes(direct.type)) {
    return direct.text
  }
  if (n.type === 'export_statement' || n.type === 'decorated_definition') {
    for (const c of n.namedChildren) {
      if (!c) continue
      const inner = nodeDeclName(c)
      if (inner) return inner
    }
  }
  if (n.type === 'lexical_declaration' || n.type === 'variable_declaration') {
    const first = n.namedChildren.find((c) => c?.type === 'variable_declarator')
    return first ? nodeDeclName(first) : undefined
  }
  if (n.type === 'type_declaration' || n.type === 'var_declaration' || n.type === 'const_declaration') {
    for (const c of n.namedChildren) {
      if (!c) continue
      const inner = nodeDeclName(c)
      if (inner) return inner
    }
  }
  if (n.type === 'impl_item') {
    const ty = n.childForFieldName('type')
    if (ty?.type === 'type_identifier') return ty.text
    return ty?.descendantsOfType(['type_identifier'])[0]?.text
  }
  return undefined
}

function collectIdentifiers(n: SyntaxNode | null, out: Set<string>) {
  if (!n) return
  for (const id of n.descendantsOfType(['identifier', 'shorthand_property_identifier_pattern', 'type_identifier'])) {
    if (id && id.text) out.add(id.text)
  }
}

function collectScopeContext(scopeNode: SyntaxNode | null, localExcluded: Set<string>, calledInScope: Set<string>) {
  if (!scopeNode) return
  const declName = nodeDeclName(scopeNode)
  if (declName) localExcluded.add(declName)

  for (const key of ['parameters', 'formal_parameters', 'parameter', 'receiver', 'type_parameters']) {
    collectIdentifiers(scopeNode.childForFieldName(key), localExcluded)
  }
  for (const child of scopeNode.namedChildren) {
    if (!child) continue
    if (
      child.type === 'parameters' ||
      child.type === 'formal_parameters' ||
      child.type === 'parameter_list' ||
      child.type === 'type_parameters'
    ) {
      collectIdentifiers(child, localExcluded)
    }
  }

  // Local variable bindings inside the enclosing function/method
  const isFnScope =
    scopeNode.type.includes('function') ||
    scopeNode.type.includes('method') ||
    scopeNode.type === 'arrow_function'
  if (isFnScope) {
    for (const decl of scopeNode.descendantsOfType([...LOCAL_DECL_TYPES])) {
      if (!decl) continue
      const lhs =
        decl.childForFieldName('name') ??
        decl.childForFieldName('left') ??
        decl.childForFieldName('pattern') ??
        decl.childForFieldName('declarator')
      if (lhs) {
        if (lhs.type === 'identifier') localExcluded.add(lhs.text)
        else collectIdentifiers(lhs, localExcluded)
      }
    }
    // Identifiers called inside this function/method body
    for (const call of scopeNode.descendantsOfType(['call', 'call_expression', 'method_invocation'])) {
      if (!call) continue
      const fnNode = call.childForFieldName(call.type === 'method_invocation' ? 'name' : 'function')
      if (!fnNode) continue
      if (fnNode.type === 'identifier') {
        calledInScope.add(fnNode.text)
      } else {
        const prop =
          fnNode.childForFieldName('property') ??
          fnNode.childForFieldName('attribute') ??
          fnNode.childForFieldName('field')
        if (prop?.text) calledInScope.add(prop.text)
      }
    }
  }
}

function isDocCommentNode(node: SyntaxNode, lang: string, text: string): boolean {
  const raw = node.text
  if (lang === 'python') {
    return node.type === 'string'
  }
  if (JS_LIKE.has(lang)) {
    return /^\/\*\*(?!\*)/.test(raw)
  }
  if (lang === 'rust') {
    return (
      raw.startsWith('///') ||
      raw.startsWith('//!') ||
      /^\/\*\*(?!\*)/.test(raw) ||
      /^\/\*\!(?!\*)/.test(raw)
    )
  }
  if (lang === 'java') {
    return /^\/\*\*(?!\*)/.test(raw) || raw.startsWith('///')
  }
  if (lang === 'go') {
    if (node.parent?.type !== 'source_file') return false
    // Walk forward through contiguous comment siblings (no blank lines between them)
    let cur: SyntaxNode | null = node
    let next = cur.nextNamedSibling
    while (next && next.type === 'comment') {
      const gap = text.slice(cur.endIndex, next.startIndex)
      if (/\n[ \t]*\r?\n/.test(gap)) return false
      cur = next
      next = cur.nextNamedSibling
    }
    if (!next || !GO_DECL_TYPES.has(next.type)) return false
    const gapToDecl = text.slice(cur.endIndex, next.startIndex)
    return !/\n[ \t]*\r?\n/.test(gapToDecl)
  }
  return false
}

function isPythonDocstringString(node: SyntaxNode): boolean {
  if (node.type !== 'string') return false
  const stmt = node.parent
  if (!stmt || stmt.type !== 'expression_statement') return false
  if (stmt.namedChildCount !== 1) return false
  const container = stmt.parent
  if (!container) return false
  const validContainer =
    container.type === 'module' ||
    (container.type === 'block' &&
      (container.parent?.type === 'function_definition' || container.parent?.type === 'class_definition'))
  if (!validContainer) return false
  // Must be the first non-comment named statement in the container.
  for (const sib of container.namedChildren) {
    if (!sib || sib.type === 'comment') continue
    return sib.id === stmt.id
  }
  return false
}

function attachedFollowingDecl(node: SyntaxNode, text: string): SyntaxNode | null {
  let cur: SyntaxNode | null = node
  let next = cur.nextNamedSibling
  while (next && (next.type === 'comment' || next.type === 'line_comment' || next.type === 'block_comment')) {
    const gap = text.slice(cur.endIndex, next.startIndex)
    if (/\n[ \t]*\r?\n/.test(gap)) return null
    cur = next
    next = cur.nextNamedSibling
  }
  if (!next) return null
  const gap = text.slice(cur.endIndex, next.startIndex)
  if (/\n[ \t]*\r?\n/.test(gap)) return null
  if (
    SCOPE_CONTAINER_TYPES.has(next.type) ||
    next.type === 'export_statement' ||
    next.type === 'decorated_definition' ||
    GO_DECL_TYPES.has(next.type)
  ) {
    return next
  }
  return null
}

function findEnclosingScope(node: SyntaxNode): SyntaxNode | null {
  let p = node.parent
  while (p) {
    if (SCOPE_CONTAINER_TYPES.has(p.type)) return p
    p = p.parent
  }
  return null
}

/**
 * Extract comment blocks (and Python docstrings) from a parsed Tree-sitter AST,
 * grouping contiguous same-kind line comments and collecting enclosing scope context
 * so local variables, parameters, and self-references can be filtered deterministically.
 */
export function extractCodeComments(root: SyntaxNode, lang: string, text: string): ExtractedCommentBlock[] {
  type RawComment = {
    node: SyntaxNode
    kind: CommentKind
    isLine: boolean
    startIndex: number
    endIndex: number
  }
  const raw: RawComment[] = []
  const visit = (n: SyntaxNode) => {
    if (
      n.type === 'comment' ||
      n.type === 'line_comment' ||
      n.type === 'block_comment'
    ) {
      const kind: CommentKind = isDocCommentNode(n, lang, text) ? 'doc' : 'normal'
      const isLine = n.type === 'line_comment' || n.text.startsWith('//') || n.text.startsWith('#')
      // Rust line_comment includes trailing newline in node.endIndex; trim it so ranges stay clean.
      let endIndex = n.endIndex
      while (endIndex > n.startIndex && (text[endIndex - 1] === '\n' || text[endIndex - 1] === '\r')) {
        endIndex--
      }
      raw.push({ node: n, kind, isLine, startIndex: n.startIndex, endIndex })
      return // Do not descend into Rust's child doc_comment nodes.
    }
    if (lang === 'python' && isPythonDocstringString(n)) {
      raw.push({ node: n, kind: 'doc', isLine: false, startIndex: n.startIndex, endIndex: n.endIndex })
      return
    }
    for (const c of n.children) {
      if (c) visit(c)
    }
  }
  visit(root)

  const blocks: ExtractedCommentBlock[] = []
  let i = 0
  while (i < raw.length) {
    const first = raw[i]
    let last = first
    let j = i + 1
    if (first.isLine) {
      while (j < raw.length) {
        const next = raw[j]
        if (!next.isLine || next.kind !== first.kind || next.node.parent?.id !== first.node.parent?.id) break
        const gap = text.slice(last.endIndex, next.startIndex)
        // Only merge consecutive line comments separated by a single newline + indentation.
        if (!/^\r?\n[ \t]*$/.test(gap)) break
        last = next
        j++
      }
    }

    const localExcluded = new Set<string>()
    const calledInScope = new Set<string>()
    const enclosing = findEnclosingScope(first.node)
    const following = attachedFollowingDecl(last.node, text)
    if (enclosing) collectScopeContext(enclosing, localExcluded, calledInScope)
    if (following) {
      // Unwrap export_statement / decorated_definition to inspect parameters & name
      let target: SyntaxNode | null = following
      if (target.type === 'export_statement' || target.type === 'decorated_definition') {
        const inner = target.namedChildren.find(
          (c) => c && (SCOPE_CONTAINER_TYPES.has(c.type) || c.type === 'lexical_declaration' || c.type === 'variable_declaration'),
        )
        if (inner) target = inner
      }
      collectScopeContext(target, localExcluded, calledInScope)
    }
    const enclosingName = nodeDeclName(following) ?? nodeDeclName(enclosing)

    blocks.push({
      kind: first.kind,
      startIndex: first.startIndex,
      endIndex: last.endIndex,
      startLine: lineNumberAt(text, first.startIndex),
      endLine: lineNumberAt(text, last.endIndex),
      text: text.slice(first.startIndex, last.endIndex),
      enclosingName,
      localExcluded,
      calledInScope,
    })
    i = j
  }

  return blocks
}

function maskFencedCodeBlocks(raw: string): string {
  // Replace ```...``` fenced blocks inside docstrings/comments with spaces of identical length
  // so character offsets remain 1:1 with the original source text.
  return raw.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\r\n]/g, ' '))
}

function isFilePathCandidate(tok: string): boolean {
  if (tok.length < 4 || tok.length > 160) return false
  if (/^(?:https?|mailto|file):/i.test(tok) || tok.startsWith('/') || tok.includes('..') || /\s/.test(tok)) {
    return false
  }
  if (/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+$/.test(tok)) {
    return !URL_HOST_EXT_RE.test(tok)
  }
  if (/^[a-zA-Z0-9_.-]+$/.test(tok) && KNOWN_FILE_EXT_RE.test(tok) && !URL_HOST_EXT_RE.test(tok)) {
    return true
  }
  return false
}

function parseQualifiedSymbol(tok: string): { qualifier: string; symbol: string } | undefined {
  // Matches Class.method, Struct::method, Class#method, pkg.Func (2+ segments)
  const m = /^([A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*)(?:\.|::|#)([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(
    tok,
  )
  if (!m) return undefined
  const qualParts = m[1].split(/\.|::/)
  const firstQual = qualParts[0].toLowerCase()
  const qualifier = qualParts[qualParts.length - 1]
  const symbol = m[2]
  if (symbol.length < 2) return undefined
  if (IGNORED_QUALIFIERS.has(firstQual) || IGNORED_QUALIFIERS.has(qualifier.toLowerCase())) return undefined
  if (KNOWN_FILE_EXT_RE.test(tok) || URL_HOST_EXT_RE.test(tok)) return undefined
  return { qualifier, symbol }
}

/**
 * Extract symbol and file references from a single comment block, applying
 * scope-local exclusion and generic-word filtering.
 */
export function extractCommentRefs(
  block: ExtractedCommentBlock,
  lang: string,
): ExtractedCommentRef[] {
  const masked = maskFencedCodeBlocks(block.text)
  const refs: ExtractedCommentRef[] = []
  const claimed: [number, number][] = []
  const overlaps = (s: number, e: number) => claimed.some(([cs, ce]) => s < ce && e > cs)
  const claim = (s: number, e: number) => claimed.push([s, e])

  const pushSymbolOrPath = (
    rawInner: string,
    innerStartOffset: number,
    refKindHint?: CommentRefKind,
    needsUnimportedCheck?: boolean,
  ) => {
    const trimmed = rawInner.trim()
    if (!trimmed || trimmed.includes('\n')) return
    const lead = rawInner.indexOf(trimmed)
    // Strip optional trailing () for function calls like `calculate_tax()`
    const clean = trimmed.endsWith('()') ? trimmed.slice(0, -2) : trimmed
    if (!clean) return
    const spanStart = block.startIndex + innerStartOffset + lead
    const spanEnd = spanStart + clean.length
    if (overlaps(spanStart, spanEnd)) return

    if (refKindHint === 'sphinx-role') {
      const stripped = clean.replace(/^~?\.?/, '')
      const stripDelta = clean.length - stripped.length
      if (!stripped) return
      const parts = stripped.split('.')
      const symbol = parts[parts.length - 1]
      const qualifier = parts.length >= 2 ? parts[parts.length - 2] : undefined
      if (symbol.length < 2) return
      if (!qualifier && (block.localExcluded.has(symbol) || COMMENT_IGNORED_WORDS.has(symbol.toLowerCase()))) return
      claim(spanStart + stripDelta, spanEnd)
      refs.push({
        refKind: 'sphinx-role',
        rawText: stripped,
        symbol,
        qualifier,
        start: spanStart + stripDelta,
        end: spanEnd,
      })
      return
    }

    if (refKindHint === 'jsdoc-link') {
      if (/^https?:/i.test(clean)) return
      const qual = parseQualifiedSymbol(clean)
      if (qual) {
        claim(spanStart, spanEnd)
        refs.push({
          refKind: 'jsdoc-link',
          rawText: clean,
          symbol: qual.symbol,
          qualifier: qual.qualifier,
          start: spanStart,
          end: spanEnd,
          needsUnimportedCheck: true,
        })
        return
      }
      if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(clean) && clean.length >= 3) {
        if (block.localExcluded.has(clean) || COMMENT_IGNORED_WORDS.has(clean.toLowerCase())) return
        claim(spanStart, spanEnd)
        refs.push({
          refKind: 'jsdoc-link',
          rawText: clean,
          symbol: clean,
          start: spanStart,
          end: spanEnd,
          needsUnimportedCheck: true,
        })
      }
      return
    }

    // 1. File path candidate inside backticks (e.g. `src/prose.ts`, `kankei.config.json`)
    if (isFilePathCandidate(clean)) {
      claim(spanStart, spanEnd)
      refs.push({
        refKind: 'file-path',
        rawText: clean,
        symbol: clean,
        filePath: clean,
        start: spanStart,
        end: spanEnd,
      })
      return
    }

    // 2. Qualified symbol inside backticks (e.g. `Class.method`, `Struct::fn`, `pricing.amount`)
    const qual = parseQualifiedSymbol(clean)
    if (qual) {
      claim(spanStart, spanEnd)
      refs.push({
        refKind: 'qualified',
        rawText: clean,
        symbol: qual.symbol,
        qualifier: qual.qualifier,
        start: spanStart,
        end: spanEnd,
        ...(needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
      })
      return
    }

    // 3. Bare identifier inside backticks (e.g. `normalizePath`, `calculate_tax`)
    if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(clean)) {
      if (clean.length < 3) return
      if (block.localExcluded.has(clean)) return
      if (COMMENT_IGNORED_WORDS.has(clean.toLowerCase())) return
      claim(spanStart, spanEnd)
      refs.push({
        refKind: 'backtick',
        rawText: clean,
        symbol: clean,
        start: spanStart,
        end: spanEnd,
        ...(needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
      })
    }
  }

  // Pass 1: Python Sphinx / RST roles: :func:`~pkg.fn`, :class:`.MyClass`, :meth:`Cls.m`
  if (lang === 'python') {
    for (const m of masked.matchAll(
      /:(?:func|meth|class|data|attr|exc|obj|mod):`([^`\n]+)`/g,
    )) {
      const inner = m[1]
      const tickOffset = m[0].indexOf('`') + 1
      pushSymbolOrPath(inner, (m.index ?? 0) + tickOffset, 'sphinx-role')
    }
  }

  // Pass 2: JS/TS JSDoc {@link Target} and @see Target (for unimported / cross-file linking)
  if (JS_LIKE.has(lang) && block.kind === 'doc') {
    for (const m of masked.matchAll(/\{@link(?:code|plain)?\s+([^\s|}\n]+)(?:[\s|][^}\n]*)?\}/g)) {
      const inner = m[1]
      const offset = (m.index ?? 0) + m[0].indexOf(inner)
      pushSymbolOrPath(inner, offset, 'jsdoc-link', true)
    }
    for (const m of masked.matchAll(/@see\s+([A-Za-z_$][A-Za-z0-9_$.#]*)/g)) {
      const inner = m[1]
      const offset = (m.index ?? 0) + m[0].indexOf(inner)
      pushSymbolOrPath(inner, offset, 'jsdoc-link', true)
    }
  }

  // Pass 3: RST double-backtick inline literals in Python docstrings: ``symbol``
  if (lang === 'python' && block.kind === 'doc') {
    for (const m of masked.matchAll(/(?<![`\\])``([^`\n]+)``(?!`)/g)) {
      pushSymbolOrPath(m[1], (m.index ?? 0) + 2)
    }
  }

  // Pass 4: Single-backtick inline code spans: `symbol`, `Class.method`, `src/file.ts`
  for (const m of masked.matchAll(/(?<![`\\])`([^`\n]+)`(?!`)/g)) {
    // Skip Rustdoc intra-doc bracketed links [`Foo`] when encountered in Rust doc comments
    const idx = m.index ?? 0
    if (lang === 'rust' && block.kind === 'doc') {
      const before = idx > 0 ? masked[idx - 1] : ''
      const after = idx + m[0].length < masked.length ? masked[idx + m[0].length] : ''
      if (before === '[' && after === ']') continue
    }
    pushSymbolOrPath(m[1], idx + 1)
  }

  return refs
}

function followingDeclarationName(text: string, endIndex: number): string | undefined {
  let i = endIndex
  // Skip rest of current line (if any) and at most one newline + indentation (no blank line gap).
  while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i++
  if (i < text.length && text[i] === '\n') i++
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++
  if (i >= text.length || text[i] === '\n' || text[i] === '\r') return undefined
  const lineEnd = text.indexOf('\n', i)
  const line = text.slice(i, lineEnd < 0 ? text.length : lineEnd).trim()
  const m =
    /^(?:(?:export|public|private|protected|internal|static|final|abstract|override|async|pub(?:\([^)]*\))?|virtual|inline|extern|open|sealed|data|suspend|const|readonly)\s+)*(?:def|func|fn|fun|function|class|struct|enum|trait|interface|module|record|protocol|type|sub|proc)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
      line,
    )
  return m?.[1]
}

/**
 * Language-agnostic, string-literal-aware comment scanner driven by declarative
 * `languages[].comments` syntax in `kankei.config.json`. Powers `commentMentions`
 * and `discover_links` (`commentReferences`) for custom languages without requiring
 * a built-in Tree-sitter grammar.
 */
export function extractGenericCodeComments(
  text: string,
  syntax: CustomCommentSyntax,
): ExtractedCommentBlock[] {
  if (!text) return []
  type Delim =
    | { kind: CommentKind; isLine: true; open: string }
    | { kind: CommentKind; isLine: false; open: string; close: string }

  const delims: Delim[] = []
  for (const open of syntax.docLine ?? []) delims.push({ kind: 'doc', isLine: true, open })
  for (const open of syntax.line ?? []) delims.push({ kind: 'normal', isLine: true, open })
  for (const [open, close] of syntax.docBlock ?? []) delims.push({ kind: 'doc', isLine: false, open, close })
  for (const [open, close] of syntax.block ?? []) delims.push({ kind: 'normal', isLine: false, open, close })
  if (!delims.length) return []

  // Match longest opening delimiter first; prefer doc over normal on ties.
  delims.sort((a, b) => b.open.length - a.open.length || (a.kind === 'doc' ? -1 : 0) - (b.kind === 'doc' ? -1 : 0))

  type RawSpan = { kind: CommentKind; isLine: boolean; startIndex: number; endIndex: number }
  const raw: RawSpan[] = []
  const n = text.length
  let i = 0

  while (i < n) {
    const ch = text[i]
    // Skip double-quoted string literals (allowing escapes) so URLs or `#` inside strings are ignored.
    if (ch === '"') {
      i++
      while (i < n && text[i] !== '\n') {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === '"') {
          i++
          break
        }
        i++
      }
      continue
    }
    // Skip single-line single-quoted strings when a matching quote exists on the same line.
    if (ch === "'") {
      const nl = text.indexOf('\n', i + 1)
      const lineLimit = nl < 0 ? n : nl
      let j = i + 1
      let closed = false
      while (j < lineLimit) {
        if (text[j] === '\\') {
          j += 2
          continue
        }
        if (text[j] === "'") {
          closed = true
          j++
          break
        }
        j++
      }
      if (closed) {
        i = j
        continue
      }
    }

    let matched: Delim | undefined
    for (const d of delims) {
      if (!text.startsWith(d.open, i)) continue
      // Avoid classifying decorative `/***` banners as `/**` doc blocks.
      if (!d.isLine && d.kind === 'doc' && d.open === '/**' && text[i + 3] === '*') continue
      matched = d
      break
    }

    if (!matched) {
      i++
      continue
    }

    const startIndex = i
    if (matched.isLine) {
      let endIndex = i + matched.open.length
      while (endIndex < n && text[endIndex] !== '\n' && text[endIndex] !== '\r') endIndex++
      raw.push({ kind: matched.kind, isLine: true, startIndex, endIndex })
      i = endIndex
    } else {
      const closeIdx = text.indexOf(matched.close, i + matched.open.length)
      const endIndex = closeIdx < 0 ? n : closeIdx + matched.close.length
      raw.push({ kind: matched.kind, isLine: false, startIndex, endIndex })
      i = endIndex
    }
  }

  const blocks: ExtractedCommentBlock[] = []
  let idx = 0
  while (idx < raw.length) {
    const first = raw[idx]
    let last = first
    let j = idx + 1
    if (first.isLine) {
      while (j < raw.length) {
        const next = raw[j]
        if (!next.isLine || next.kind !== first.kind) break
        const gap = text.slice(last.endIndex, next.startIndex)
        if (!/^\r?\n[ \t]*$/.test(gap)) break
        last = next
        j++
      }
    }
    const localExcluded = new Set<string>()
    const enclosingName = followingDeclarationName(text, last.endIndex)
    if (enclosingName) localExcluded.add(enclosingName)
    blocks.push({
      kind: first.kind,
      startIndex: first.startIndex,
      endIndex: last.endIndex,
      startLine: lineNumberAt(text, first.startIndex),
      endLine: lineNumberAt(text, last.endIndex),
      text: text.slice(first.startIndex, last.endIndex),
      enclosingName,
      localExcluded,
      calledInScope: new Set<string>(),
    })
    idx = j
  }
  return blocks
}

export function commentBlocksFromSerialized(
  doc: Document,
  serialized: SerializedCommentBlock[],
): ExtractedCommentBlock[] {
  const blocks: ExtractedCommentBlock[] = []
  for (const s of serialized) {
    try {
      const startIndex = doc.utf16(s.start)
      const endIndex = doc.utf16(s.end)
      if (endIndex <= startIndex) continue
      blocks.push({
        kind: s.kind,
        startIndex,
        endIndex,
        startLine: doc.lineAt(startIndex) + 1,
        endLine: doc.lineAt(Math.max(startIndex, endIndex - 1)) + 1,
        text: doc.text.slice(startIndex, endIndex),
        ...(s.enclosingName ? { enclosingName: s.enclosingName } : {}),
        localExcluded: new Set(s.localExcluded ?? []),
        calledInScope: new Set(s.calledInScope ?? []),
      })
    } catch {
      // Skip out-of-range cached comment blocks defensively.
    }
  }
  return blocks
}

