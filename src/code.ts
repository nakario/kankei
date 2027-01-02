import path from 'node:path'
import type { Node as SyntaxNode, Parser as TreeParser } from '@vscode/tree-sitter-wasm'
import { Document } from './document'
import { Facts } from './facts'
import { hash, fail } from './model'
import {
  ExtractedCommentBlock,
  commentProfileFor,
  extractCodeComments,
  extractCommentRefs,
} from './comments'

// The runtime and language grammars ship with the CLI and extension.
const TS: typeof import('@vscode/tree-sitter-wasm') = require('./wasm/tree-sitter.js')
let ready: Promise<void> | undefined
const parsers = new Map<string, Promise<TreeParser>>()
function parserFor(lang: string) {
  ready ??= TS.Parser.init()
  if (!parsers.has(lang))
    parsers.set(
      lang,
      (async () => {
        await ready
        const parser = new TS.Parser()
        parser.setLanguage(
          await TS.Language.load(path.join(__dirname, 'wasm', 'tree-sitter-' + lang + '.wasm')),
        )
        return parser
      })(),
    )
  return parsers.get(lang)!
}
const field = (n: SyntaxNode, k: string) => n.childForFieldName(k)
const children = (n: SyntaxNode) =>
  n.namedChildren.filter((x): x is SyntaxNode => !!x && x.type !== 'comment')
const descendants = (n: SyntaxNode, types: string[]) =>
  n.descendantsOfType(types).filter((x): x is SyntaxNode => !!x)
const leafName = (n: SyntaxNode | null) => (n?.type === 'identifier' ? n : null)
const symbolName = (n: SyntaxNode | null) =>
  n && ['identifier', 'property_identifier', 'type_identifier', 'field_identifier'].includes(n.type) ? n : null
function literal(n: SyntaxNode | undefined | null) {
  if (!n) return undefined
  return n.text.match(/^["'](\/[a-zA-Z0-9_.~/-]*)["']$/)?.[1]
}
function stringLiteral(n: SyntaxNode | undefined | null) {
  if (!n) return undefined
  return n.text.match(/^["']([^"'\n]+)["']$/)?.[1]
}
function signature(n: SyntaxNode, id: SyntaxNode, origText: string, extra?: string) {
  let end = n.endIndex
  if (n.hasError) {
    let sib = n.nextNamedSibling
    while (sib && sib.type === 'ERROR') {
      end = Math.max(end, sib.endIndex)
      sib = sib.nextNamedSibling
    }
  }
  return hash(
    n.type +
      '\n' +
      origText.slice(n.startIndex, id.startIndex) +
      '\0' +
      origText.slice(id.endIndex, end) +
      (extra ? '\n' + extra : ''),
  )
}
function imports(f: Facts, n: SyntaxNode) {
  if (n.type === 'import_statement') {
    const source = field(n, 'source')?.text.slice(1, -1)
    if (!source?.startsWith('.')) return
    const clause = children(n).find((c) => c.type === 'import_clause')
    if (clause) {
      const defId = children(clause).find((c) => c.type === 'identifier')
      if (defId) f.imports.push({ name: 'default', local: defId.text, module: source, isDefault: true })
    }
    for (const child of descendants(n, ['import_specifier'])) {
      const name = field(child, 'name')?.text
      if (name) f.imports.push({ name, local: field(child, 'alias')?.text ?? name, module: source })
    }
  } else {
    const module = field(n, 'module_name')?.text
    if (!module) return
    for (const child of n.childrenForFieldName('name')) {
      if (!child) continue
      const name = field(child, 'name')?.text ?? child.text
      f.imports.push({ name, local: field(child, 'alias')?.text ?? name, module })
    }
  }
}
function reexports(f: Facts, n: SyntaxNode) {
  const source = stringLiteral(field(n, 'source'))
  if (!source?.startsWith('.')) return
  const specs = descendants(n, ['export_specifier'])
  if (specs.length) {
    for (const spec of specs) {
      const name = field(spec, 'name')?.text
      if (name)
        f.reexports.push({ name, exportedAs: field(spec, 'alias')?.text ?? name, module: source })
    }
    return
  }
  if (n.children.some((c) => c?.type === '*')) {
    f.reexports.push({ name: '*', exportedAs: '*', module: source, star: true })
  }
}
function commonJsRequire(f: Facts, n: SyntaxNode) {
  const val = field(n, 'value')
  if (!val || val.type !== 'call_expression') return false
  if (field(val, 'function')?.text !== 'require') return false
  const args = field(val, 'arguments')
  const firstArg = args ? children(args)[0] : undefined
  const source = stringLiteral(firstArg)
  if (!source?.startsWith('.')) return false
  const lhs = field(n, 'name')
  if (!lhs) return false
  if (lhs.type === 'identifier') {
    f.imports.push({ name: 'default', local: lhs.text, module: source, isDefault: true })
    return true
  }
  if (lhs.type === 'object_pattern') {
    for (const prop of children(lhs)) {
      if (prop.type === 'shorthand_property_identifier_pattern') {
        f.imports.push({ name: prop.text, local: prop.text, module: source })
      } else if (prop.type === 'pair_pattern') {
        const key = field(prop, 'key')?.text
        const value = field(prop, 'value')
        if (key && value?.type === 'identifier') {
          f.imports.push({ name: key, local: value.text, module: source })
        }
      }
    }
    return true
  }
  return false
}
function markCommonJsExports(root: SyntaxNode, exportedNames: Set<string>) {
  for (const assign of descendants(root, ['assignment_expression'])) {
    const left = field(assign, 'left')
    const right = field(assign, 'right')
    if (!left || !right) continue
    if (left.text === 'module.exports') {
      if (right.type === 'identifier') exportedNames.add(right.text)
      else if (right.type === 'object') {
        for (const prop of children(right)) {
          if (prop.type === 'shorthand_property_identifier') exportedNames.add(prop.text)
          else if (prop.type === 'pair') {
            const v = field(prop, 'value')
            if (v?.type === 'identifier') exportedNames.add(v.text)
          }
        }
      }
    } else if (left.type === 'member_expression' && ['exports', 'module.exports'].includes(field(left, 'object')?.text ?? '')) {
      const prop = field(left, 'property')?.text
      if (prop) exportedNames.add(prop)
      if (right.type === 'identifier') exportedNames.add(right.text)
    }
  }
}
function request(f: Facts, n: SyntaxNode) {
  const args = field(n, 'arguments')
  if (!args) return
  const [url, options] = children(args)
  const route = literal(url)
  if (!route) return
  let method = 'GET'
  if (options) {
    if (options.type !== 'object') return
    for (const prop of children(options)) {
      if (prop.type !== 'pair' || field(prop, 'key')?.type === 'computed_property_name') return
      if (field(prop, 'key')?.text.replace(/["']/g, '') === 'method') {
        const v = field(prop, 'value')?.text.match(/^["']([a-zA-Z]+)["']$/)?.[1]
        if (!v) return
        method = v.toUpperCase()
      }
    }
  }
  const end = Buffer.byteLength(n.text) <= 16384 ? n.endIndex : url.endIndex
  const a = f.add('request', f.doc.range(n.startIndex, end), method + ' ' + route)
  f.requests.push({ a, method, route })
}
function pythonRoutes(f: Facts, n: SyntaxNode, a: ReturnType<Facts['add']>) {
  if (n.parent?.type !== 'decorated_definition') return
  for (const d of children(n.parent).filter((t) => t.type === 'decorator')) {
    const call = d.firstNamedChild
    if (!call || call.type !== 'call') continue
    const method = field(call, 'function')?.text.match(
      /^(?:app|router)\.(get|post|put|patch|delete|head)$/,
    )?.[1]
    const route = literal(field(call, 'arguments')?.firstNamedChild)
    if (method && route) f.handlers.push({ a, method: method.toUpperCase(), route })
  }
}
const defTypes = [
  'function_declaration',
  'function_signature',
  'function_definition',
  'function_item',
  'method_declaration',
  'method_definition',
  'class_declaration',
  'abstract_class_declaration',
  'class_definition',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
  'internal_module',
  'module',
  'variable_declarator',
  'var_spec',
  'const_spec',
  'type_spec',
  'const_item',
  'static_item',
  'struct_item',
  'enum_item',
  'trait_item',
  'type_item',
  'field_declaration',
]
const scopeTypes = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'class_definition',
  'impl_item',
  'function_definition',
  'function_declaration',
  'function_item',
  'method_declaration',
  'method_definition',
  'arrow_function',
  'function_expression',
  'lambda',
  'closure_expression',
])
const top = new Set(['module', 'program', 'source_file', 'class_body'])
const jsLike = (lang: string) => ['javascript', 'typescript', 'tsx'].includes(lang)

function isJsTopOrAmbient(parent: SyntaxNode | null): boolean {
  let p = parent
  while (p) {
    if (p.type === 'export_statement' || p.type === 'ambient_declaration') {
      p = p.parent
      continue
    }
    if (p.type === 'statement_block' && (p.parent?.type === 'internal_module' || p.parent?.type === 'module')) {
      p = p.parent.parent
      continue
    }
    return top.has(p.type)
  }
  return false
}

function isInsideAmbient(n: SyntaxNode): boolean {
  let p = n.parent
  while (p) {
    if (p.type === 'ambient_declaration') return true
    if (p.type === 'program') return false
    p = p.parent
  }
  return false
}

function rustImplType(n: SyntaxNode): string | undefined {
  const ty = field(n, 'type')
  if (!ty) return undefined
  if (ty.type === 'type_identifier') return ty.text
  return descendants(ty, ['type_identifier'])[0]?.text
}

function goReceiverType(n: SyntaxNode): string | undefined {
  const recv = field(n, 'receiver')
  if (!recv) return undefined
  return descendants(recv, ['type_identifier'])[0]?.text
}

function scopeOf(n: SyntaxNode, lang: string): string | undefined {
  if (lang === 'go' && n.type === 'method_declaration') {
    const recv = goReceiverType(n)
    return recv ? 'type:' + recv : undefined
  }
  let p = n.parent
  while (p) {
    if (lang === 'java' && ['class_declaration', 'interface_declaration', 'enum_declaration'].includes(p.type))
      return field(p, 'name')?.text
    if (jsLike(lang) && (p.type === 'class_declaration' || p.type === 'abstract_class_declaration')) {
      const cname = field(p, 'name')?.text
      return cname ? 'class:' + cname : undefined
    }
    if (jsLike(lang) && (p.type === 'internal_module' || p.type === 'module')) {
      const ns = field(p, 'name')?.text
      return ns ? 'ns:' + ns : undefined
    }
    if (lang === 'python' && p.type === 'class_definition') {
      const cname = field(p, 'name')?.text
      return cname ? 'class:' + cname : undefined
    }
    if (lang === 'rust' && p.type === 'impl_item') {
      const tname = rustImplType(p)
      return tname ? 'impl:' + tname : undefined
    }
    if (p.type === 'mod_item') return
    p = p.parent
  }
  return ''
}

function directName(n: SyntaxNode, lang: string): SyntaxNode | null {
  if (lang === 'java') {
    if (n.type === 'method_declaration') {
      return n.parent?.type === 'class_body' ? leafName(field(n, 'name')) : null
    }
    if (['class_declaration', 'interface_declaration', 'enum_declaration'].includes(n.type)) {
      if (n.parent?.type !== 'program' && n.parent?.type !== 'class_body') return null
      return symbolName(field(n, 'name'))
    }
    if (n.type === 'field_declaration') {
      if (n.parent?.type !== 'class_body') return null
      const mods = children(n).find((c) => c.type === 'modifiers')?.text ?? ''
      if (!/\bstatic\b/.test(mods) || !/\bfinal\b/.test(mods)) return null
      const decls = n.childrenForFieldName('declarator').filter(Boolean)
      if (decls.length !== 1) return null
      return leafName(field(decls[0]!, 'name'))
    }
    return null
  }
  if (lang === 'go') {
    if (n.type === 'method_declaration') {
      if (n.parent?.type !== 'source_file') return null
      return symbolName(field(n, 'name'))
    }
    if (n.type === 'var_spec') {
      const p = n.parent
      const topVar =
        (p?.type === 'var_declaration' && p.parent?.type === 'source_file') ||
        (p?.type === 'var_spec_list' && p.parent?.type === 'var_declaration' && p.parent.parent?.type === 'source_file')
      if (!topVar) return null
      const names = n.childrenForFieldName('name').filter(Boolean)
      return names.length === 1 ? leafName(names[0]!) : null
    }
    if (n.type === 'const_spec') {
      if (n.parent?.type !== 'const_declaration' || n.parent.parent?.type !== 'source_file') return null
      const names = n.childrenForFieldName('name').filter(Boolean)
      return names.length === 1 ? leafName(names[0]!) : null
    }
    if (n.type === 'type_spec') {
      if (n.parent?.type !== 'type_declaration' || n.parent.parent?.type !== 'source_file') return null
      return symbolName(field(n, 'name'))
    }
  }
  if (n.type === 'method_definition') {
    if (!jsLike(lang) || n.parent?.type !== 'class_body') return null
    const id = symbolName(field(n, 'name'))
    if (!id || id.text === 'constructor') return null
    return id
  }
  if (
    [
      'class_declaration',
      'abstract_class_declaration',
      'interface_declaration',
      'type_alias_declaration',
      'enum_declaration',
      'function_signature',
      'internal_module',
      'module',
    ].includes(n.type)
  ) {
    if (!jsLike(lang)) return null
    if (!isJsTopOrAmbient(n.parent)) return null
    return symbolName(field(n, 'name'))
  }
  if (lang === 'rust') {
    if (n.type === 'function_item' && n.parent?.type === 'declaration_list') {
      if (n.parent.parent?.type === 'impl_item') return leafName(field(n, 'name'))
      return null
    }
    if (['const_item', 'static_item', 'struct_item', 'enum_item', 'trait_item', 'type_item'].includes(n.type)) {
      if (n.parent?.type === 'source_file') return symbolName(field(n, 'name'))
      if (
        ['const_item', 'type_item'].includes(n.type) &&
        n.parent?.type === 'declaration_list' &&
        n.parent.parent?.type === 'impl_item'
      )
        return symbolName(field(n, 'name'))
      return null
    }
  }
  if (lang === 'python') {
    if (n.type === 'class_definition') {
      let parent = n.parent
      if (parent?.type === 'decorated_definition') parent = parent.parent
      return parent?.type === 'module' ? leafName(field(n, 'name')) : null
    }
    if (n.type === 'assignment') {
      if (n.parent?.type !== 'expression_statement' || n.parent.parent?.type !== 'module') return null
      return leafName(field(n, 'left'))
    }
  }
  if (n.type === 'assignment') return null
  if (
    [
      'var_spec',
      'const_spec',
      'type_spec',
      'const_item',
      'static_item',
      'struct_item',
      'enum_item',
      'trait_item',
      'type_item',
      'field_declaration',
      'class_definition',
    ].includes(n.type)
  )
    return null
  let parent = n.parent
  if (n.type === 'variable_declarator') {
    if (!jsLike(lang)) return null
    const hasValue = !!field(n, 'value')
    const hasAmbientType = !!field(n, 'type') && (isInsideAmbient(n) || isJsTopOrAmbient(parent?.parent ?? null))
    if (!hasValue && !hasAmbientType) return null
    if (!['lexical_declaration', 'variable_declaration'].includes(parent?.type ?? '')) return null
    return isJsTopOrAmbient(parent?.parent ?? null) ? leafName(field(n, 'name')) : null
  }
  if (jsLike(lang) && n.type === 'function_declaration') {
    return isJsTopOrAmbient(parent) ? leafName(field(n, 'name')) : null
  }
  if (['export_statement', 'decorated_definition'].includes(parent?.type ?? ''))
    parent = parent?.parent ?? null
  if (
    lang === 'python' &&
    n.type === 'function_definition' &&
    parent?.type === 'block' &&
    parent.parent?.type === 'class_definition'
  ) {
    return leafName(field(n, 'name'))
  }
  if (!parent || !top.has(parent.type)) return null
  return leafName(field(n, 'name'))
}

function exportInfo(n: SyntaxNode) {
  let p: SyntaxNode | null = n.parent
  let depth = 0
  let exp: SyntaxNode | null = null
  while (p && depth < 3) {
    if (p.type === 'export_statement') {
      exp = p
      break
    }
    if (!['lexical_declaration', 'variable_declaration', 'ambient_declaration'].includes(p.type)) break
    p = p.parent
    depth++
  }
  if (!exp) return { exported: false, defaultExport: false }
  const defaultExport = exp.children.some((c) => c?.type === 'default')
  return { exported: true, defaultExport }
}

function isShadowed(call: SyntaxNode, name: string) {
  let p = call.parent
  while (p) {
    if (scopeTypes.has(p.type)) {
      for (const key of ['parameters', 'parameter']) {
        const params = field(p, key)
        if (
          params &&
          (params.text === name || descendants(params, ['identifier']).some((t) => t.text === name))
        )
          return true
      }
    }
    p = p.parent
  }
  return false
}

/**
 * Byte-identical normalization for known Tree-sitter grammar gaps (TS 4.7+ variance modifiers
 * and Go 1.26 new(expr)). Only attempted when the initial parse has errors, and only accepted
 * if the normalized parse succeeds cleanly with zero syntax errors.
 */
function normalizeForGrammarGap(lang: string, text: string): string | undefined {
  if (jsLike(lang)) {
    const replaced = text.replace(
      /(<|,)\s*\b((?:in\s+out|in|out|const))(\s+)(?=[A-Za-z_$][A-Za-z0-9_$]*(?:\s*(?:extends|=|,|>)))/g,
      (full, sep: string, mod: string, sp: string) => {
        const lead = full.slice(sep.length, full.length - mod.length - sp.length)
        return sep + lead + ' '.repeat(mod.length) + sp
      },
    )
    return replaced !== text ? replaced : undefined
  }
  if (lang === 'go') {
    const replaced = text.replace(/\bnew(?=\s*\()/g, 'n_w')
    return replaced !== text ? replaced : undefined
  }
  return undefined
}

async function parseTreeWithGapNormalization(lang: string, text: string, filePath: string) {
  const parser = await parserFor(lang)
  let tree = parser.parse(text)
  if (!tree) fail('parseError', 'Parser stopped for ' + filePath)
  if (tree.rootNode.hasError) {
    const normalized = normalizeForGrammarGap(lang, text)
    if (normalized) {
      const retry = parser.parse(normalized)
      if (retry && !retry.rootNode.hasError) {
        tree.delete()
        tree = retry
      } else {
        retry?.delete()
      }
    }
  }
  return tree
}

export async function parseCodeComments(doc: Document): Promise<ExtractedCommentBlock[]> {
  const { text, info } = doc
  const lang = info.format
  if (!text) return []
  const tree = await parseTreeWithGapNormalization(lang, text, doc.path)
  try {
    return extractCodeComments(tree.rootNode, lang, text)
  } finally {
    tree.delete()
  }
}

export async function parseCode(f: Facts, options?: { commentMentions?: boolean }) {
  const { text, info } = f.doc,
    lang = info.format
  if (!text) return
  const tree = await parseTreeWithGapNormalization(lang, text, f.path)
  try {
    const root = tree.rootNode
    const hasSyntaxError = root.hasError
    if (hasSyntaxError) {
      f.warn('Syntax error. Automatic code links suspended.')
    }
    if (lang === 'go' && !hasSyntaxError) f.packageName = descendants(root, ['package_identifier'])[0]?.text
    const cjsExports = new Set<string>()
    if (jsLike(lang) && !hasSyntaxError) markCommonJsExports(root, cjsExports)
    if (!hasSyntaxError) {
      for (const n of children(root)) {
        if (n.type === 'import_statement' || n.type === 'import_from_statement') imports(f, n)
        if (jsLike(lang) && n.type === 'export_statement' && field(n, 'source')) reexports(f, n)
      }
    }
    // Associate same-file Rust impl blocks with their struct/enum definitions so edits to
    // trait or inherent impls trigger drift on the type anchor (e.g. unit structs like `struct Glob;`).
    const rustImpls = new Map<string, string[]>()
    if (lang === 'rust') {
      for (const impl of descendants(root, ['impl_item'])) {
        const tname = rustImplType(impl)
        if (!tname) continue
        const body = text.slice(impl.startIndex, impl.endIndex)
        const list = rustImpls.get(tname)
        if (list) list.push(body)
        else rustImpls.set(tname, [body])
      }
    }
    const shadow = new Set<string>()
    for (const n of descendants(root, [
      ...defTypes,
      'assignment',
      'let_declaration',
      'short_var_declaration',
    ])) {
      if (!hasSyntaxError && jsLike(lang) && n.type === 'variable_declarator' && commonJsRequire(f, n)) continue
      const id = directName(n, lang),
        scope = scopeOf(n, lang)
      if (!id || scope === undefined || id.hasError || id.isMissing) {
        const other = field(n, 'name') ?? field(n, 'left') ?? field(n, 'pattern')
        if (other) shadow.add(other.text)
        continue
      }
      const extraFp =
        lang === 'rust' && (n.type === 'struct_item' || n.type === 'enum_item')
          ? rustImpls.get(id.text)?.join('\n')
          : undefined
      const a = f.add('definition', f.doc.range(id.startIndex, id.endIndex), id.text, signature(n, id, text, extraFp))
      const { exported, defaultExport } = exportInfo(n)
      const isExported = exported || cjsExports.has(id.text)
      f.definitions.push({
        a,
        scope,
        exported: isExported || undefined,
        defaultExport: defaultExport || undefined,
      })
      if (!hasSyntaxError && lang === 'python' && scope === '') pythonRoutes(f, n, a)
    }
    if (hasSyntaxError) return
    for (const n of descendants(root, ['call', 'call_expression', 'method_invocation'])) {
      if (n.type === 'method_invocation' && field(n, 'object')) continue
      const fnNode = field(n, n.type === 'method_invocation' ? 'name' : 'function')
      const scope = scopeOf(n, lang)
      if (scope === undefined) continue

      // Handle explicit intra-class / intra-impl calls: this.m() (JS/TS), self.m() (Python & Rust).
      if (
        jsLike(lang) &&
        fnNode?.type === 'member_expression' &&
        field(fnNode, 'object')?.type === 'this' &&
        scope.startsWith('class:')
      ) {
        const prop = symbolName(field(fnNode, 'property'))
        if (prop) {
          const a = f.add('use', f.doc.range(prop.startIndex, prop.endIndex), prop.text, signature(n, prop, text))
          f.uses.push({ a, scope })
        }
        continue
      }
      if (
        lang === 'python' &&
        fnNode?.type === 'attribute' &&
        field(fnNode, 'object')?.text === 'self' &&
        scope.startsWith('class:')
      ) {
        const attr = leafName(field(fnNode, 'attribute'))
        if (attr) {
          const a = f.add('use', f.doc.range(attr.startIndex, attr.endIndex), attr.text, signature(n, attr, text))
          f.uses.push({ a, scope })
        }
        continue
      }
      if (
        lang === 'rust' &&
        fnNode?.type === 'field_expression' &&
        field(fnNode, 'value')?.text === 'self' &&
        scope.startsWith('impl:')
      ) {
        const fld = symbolName(field(fnNode, 'field'))
        if (fld) {
          const a = f.add('use', f.doc.range(fld.startIndex, fld.endIndex), fld.text, signature(n, fld, text))
          f.uses.push({ a, scope })
        }
        continue
      }

      const id = leafName(fnNode)
      if (!id || shadow.has(id.text) || isShadowed(n, id.text)) continue
      if (
        id.text === 'fetch' &&
        jsLike(lang) &&
        !f.definitions.some((d) => d.a.label === 'fetch') &&
        !f.imports.some((i) => i.local === 'fetch')
      )
        request(f, n)
      const a = f.add('use', f.doc.range(id.startIndex, id.endIndex), id.text, signature(n, id, text))
      // Unqualified calls inside JS/TS/Python/Rust class/impl methods resolve against module scope.
      const callScope =
        (jsLike(lang) || lang === 'python' || lang === 'rust') &&
        (scope.startsWith('class:') || scope.startsWith('impl:'))
          ? ''
          : scope
      f.uses.push({ a, scope: callScope })
    }
    if (options?.commentMentions) {
      const profile = commentProfileFor(lang)
      const comments = extractCodeComments(root, lang, text)
      for (const block of comments) {
        if (block.kind === 'doc' && profile.skipDocCommentsForMentions) continue
        for (const ref of extractCommentRefs(block, lang)) {
          if (f.atLimit()) break
          const a = f.add('mention', f.doc.range(ref.start, ref.end), ref.rawText)
          f.commentMentions.push({
            a,
            symbol: ref.symbol,
            ...(ref.qualifier ? { qualifier: ref.qualifier } : {}),
            ...(ref.filePath ? { filePath: ref.filePath } : {}),
            refKind: ref.refKind,
            ...(ref.needsUnimportedCheck ? { needsUnimportedCheck: true } : {}),
            line: block.startLine,
          })
        }
      }
    }
  } finally {
    tree.delete()
  }
}
