import path from 'node:path'
import type { Node as SyntaxNode, Parser as TreeParser } from '@vscode/tree-sitter-wasm'
import { Facts } from './facts'
import { hash, fail } from './model'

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
const methodName = (n: SyntaxNode | null) =>
  n && (n.type === 'identifier' || n.type === 'property_identifier') ? n : null
function literal(n: SyntaxNode | undefined | null) {
  if (!n) return undefined
  return n.text.match(/^["'](\/[a-zA-Z0-9_.~/-]*)["']$/)?.[1]
}
function signature(n: SyntaxNode, id: SyntaxNode) {
  return hash(
    n.type +
      '\n' +
      n.text.slice(0, id.startIndex - n.startIndex) +
      '\0' +
      n.text.slice(id.endIndex - n.startIndex),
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
  'function_definition',
  'function_item',
  'method_declaration',
  'method_definition',
  'variable_declarator',
]
const scopeTypes = new Set([
  'class_declaration',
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

function scopeOf(n: SyntaxNode, lang: string): string | undefined {
  let p = n.parent
  while (p) {
    if (lang === 'java' && p.type === 'class_declaration') return field(p, 'name')?.text
    if (jsLike(lang) && p.type === 'class_declaration') {
      const cname = field(p, 'name')?.text
      return cname ? 'class:' + cname : undefined
    }
    if (lang === 'python' && p.type === 'class_definition') {
      const cname = field(p, 'name')?.text
      return cname ? 'class:' + cname : undefined
    }
    if (['impl_item', 'mod_item'].includes(p.type)) return
    p = p.parent
  }
  return ''
}

function directName(n: SyntaxNode, lang: string): SyntaxNode | null {
  if (lang === 'java' && n.type !== 'method_declaration') return null
  if (n.type === 'method_definition') {
    if (!jsLike(lang) || n.parent?.type !== 'class_body') return null
    const id = methodName(field(n, 'name'))
    if (!id || id.text === 'constructor') return null
    return id
  }
  let parent = n.parent
  if (n.type === 'variable_declarator') {
    if (
      !jsLike(lang) ||
      !['arrow_function', 'function_expression'].includes(field(n, 'value')?.type ?? '')
    )
      return null
    parent = parent?.parent ?? null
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
  const exp =
    n.parent?.type === 'export_statement'
      ? n.parent
      : n.parent?.parent?.type === 'export_statement'
        ? n.parent.parent
        : null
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

export async function parseCode(f: Facts) {
  const { text, info } = f.doc,
    lang = info.format
  if (!text) return
  const parser = await parserFor(lang)
  const tree = parser.parse(text)
  if (!tree) fail('parseError', 'Parser stopped for ' + f.path)
  try {
    const root = tree.rootNode
    if (root.hasError) {
      f.warn('Syntax error. Automatic code links suspended.')
      return
    }
    if (lang === 'go') f.packageName = descendants(root, ['package_identifier'])[0]?.text
    for (const n of children(root))
      if (n.type === 'import_statement' || n.type === 'import_from_statement') imports(f, n)
    const shadow = new Set<string>()
    for (const n of descendants(root, [
      ...defTypes,
      'assignment',
      'let_declaration',
      'short_var_declaration',
    ])) {
      const id = directName(n, lang),
        scope = scopeOf(n, lang)
      if (!id || scope === undefined) {
        const other = field(n, 'name') ?? field(n, 'left') ?? field(n, 'pattern')
        if (other) shadow.add(other.text)
        continue
      }
      const a = f.add('definition', f.doc.range(id.startIndex, id.endIndex), id.text, signature(n, id))
      const { exported, defaultExport } = exportInfo(n)
      f.definitions.push({
        a,
        scope,
        exported: exported || undefined,
        defaultExport: defaultExport || undefined,
      })
      if (lang === 'python' && scope === '') pythonRoutes(f, n, a)
    }
    for (const n of descendants(root, ['call', 'call_expression', 'method_invocation'])) {
      if (n.type === 'method_invocation' && field(n, 'object')) continue
      const fnNode = field(n, n.type === 'method_invocation' ? 'name' : 'function')
      const scope = scopeOf(n, lang)
      if (scope === undefined) continue

      // Handle explicit intra-class self.method() (Python) and this.method() (JS/TS).
      if (
        jsLike(lang) &&
        fnNode?.type === 'member_expression' &&
        field(fnNode, 'object')?.type === 'this' &&
        scope.startsWith('class:')
      ) {
        const prop = methodName(field(fnNode, 'property'))
        if (prop) {
          const a = f.add('use', f.doc.range(prop.startIndex, prop.endIndex), prop.text, signature(n, prop))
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
          const a = f.add('use', f.doc.range(attr.startIndex, attr.endIndex), attr.text, signature(n, attr))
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
      const a = f.add('use', f.doc.range(id.startIndex, id.endIndex), id.text, signature(n, id))
      // Unqualified calls inside JS/TS/Python class methods resolve against module scope (not class methods).
      const callScope = (jsLike(lang) || lang === 'python') && scope.startsWith('class:') ? '' : scope
      f.uses.push({ a, scope: callScope })
    }
  } finally {
    tree.delete()
  }
}
