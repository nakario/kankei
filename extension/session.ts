import * as vscode from 'vscode'
import path from 'node:path'
import fs from 'node:fs'
import { Worker } from 'node:worker_threads'
import {
  Workspace,
  Graph,
  Anchor,
  Endpoint,
  verify,
  anchorAt,
  findAnchor,
  stats,
  Document,
  inspectImage,
  listLinkbaseFiles,
  writeLinkbase,
  CoverageReport,
  FileCoverageSummary,
  computeCoverage,
  coverageFilePath,
  isCoverageDocument,
} from '../src/index'

export const jp = vscode.env.language.startsWith('ja')
export const tr = (ja: string, en: string) => (jp ? ja : en)
export const message = (s: string) => vscode.window.showInformationMessage('Kankei · ' + s)
export const error = (e: unknown) =>
  vscode.window.showErrorMessage('Kankei · ' + (e instanceof Error ? e.message : String(e)))
export const saved = tr('先にファイルを保存してください。', 'Save the file first.')
function runWorker(root: string) {
  return new Promise<ReturnType<typeof stats>>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'worker.cjs'), { workerData: { root } })
    worker.on('message', (m) => (m.error ? reject(new Error(m.error)) : resolve(m.summary)))
    worker.on('error', reject)
    worker.on('exit', (code) => {
      if (code) reject(new Error('Kankei worker exited with ' + code))
    })
  })
}

export class Session implements vscode.Disposable {
  readonly ws: Workspace
  graph?: Graph
  coverage?: CoverageReport
  private timer?: NodeJS.Timeout
  private busy?: Promise<ReturnType<typeof stats>>
  private readonly watch: vscode.FileSystemWatcher
  private readonly indexWatch: vscode.FileSystemWatcher
  private readonly linkbaseWatch: vscode.FileSystemWatcher
  private readonly coverageWatch: vscode.FileSystemWatcher
  constructor(
    readonly folder: vscode.WorkspaceFolder,
    private refresh: () => void,
  ) {
    this.ws = new Workspace(folder.uri.fsPath)
    this.reload()
    this.watch = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'))
    const schedule = (uri: vscode.Uri) => {
      const rel = this.relative(uri)
      if (
        rel
          .split('/')
          .some((part) =>
            ['node_modules', 'vendor', 'target', 'dist', 'build', '.git', '.kankei', '__pycache__'].includes(
              part,
            ),
          )
      )
        return
      if (this.graph && vscode.workspace.getConfiguration('kankei', folder.uri).get('autoIndex', true)) {
        clearTimeout(this.timer)
        this.timer = setTimeout(async () => {
          const last = this.graph ? stats(this.graph).pendingLinks : 0
          try {
            const summary = await this.index()
            if (
              summary.pendingLinks > last &&
              vscode.workspace.getConfiguration('kankei', folder.uri).get('notifyOnReview', true)
            ) {
              const open = tr('変更を確認', 'Review Changes')
              const action = await vscode.window.showInformationMessage(
                'Kankei · ' +
                  folder.name +
                  ' · ' +
                  summary.pendingLinks +
                  tr(' 件のリンクが要確認です。', ' links need review.'),
                open,
              )
              if (action === open) await vscode.commands.executeCommand('kankei.review', folder.uri.toString())
            }
          } catch (e) {
            error(e)
          }
        }, 800)
      }
    }
    this.watch.onDidChange(schedule)
    this.watch.onDidCreate(schedule)
    this.watch.onDidDelete(schedule)
    this.indexWatch = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '.kankei/cache/index.json'),
    )
    for (const event of [
      this.indexWatch.onDidCreate,
      this.indexWatch.onDidChange,
      this.indexWatch.onDidDelete,
    ])
      event(() => this.reload())

    this.linkbaseWatch = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '.kankei/{links.json,links/*.json}'),
    )
    const onLinkbaseChange = () => {
      if (this.busy) return
      if (vscode.workspace.getConfiguration('kankei', folder.uri).get('autoIndex', true)) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          this.index().catch(error)
        }, 400)
      }
    }
    this.linkbaseWatch.onDidCreate(onLinkbaseChange)
    this.linkbaseWatch.onDidChange(onLinkbaseChange)
    this.linkbaseWatch.onDidDelete(onLinkbaseChange)

    this.coverageWatch = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, '.kankei/coverage.json'),
    )
    const onCoverageChange = () => {
      this.refreshCoverage()
      this.refresh()
    }
    this.coverageWatch.onDidCreate(onCoverageChange)
    this.coverageWatch.onDidChange(onCoverageChange)
    this.coverageWatch.onDidDelete(onCoverageChange)

    // On a fresh clone with committed .kankei/links.json and no local index yet, hydrate automatically.
    if (!this.graph && listLinkbaseFiles(this.ws).length) {
      this.index().catch(error)
    }
  }
  dispose() {
    clearTimeout(this.timer)
    this.watch.dispose()
    this.indexWatch.dispose()
    this.linkbaseWatch.dispose()
    this.coverageWatch.dispose()
  }
  hasCoverageStore() {
    return fs.existsSync(coverageFilePath(this.ws))
  }
  refreshCoverage(force = false): CoverageReport | undefined {
    if (!this.graph) {
      this.coverage = undefined
      return undefined
    }
    const mode = vscode.workspace
      .getConfiguration('kankei', this.folder.uri)
      .get<'auto' | 'always' | 'off'>('coverageDecorations', 'auto')
    if (!force && (mode === 'off' || (mode === 'auto' && !this.hasCoverageStore()))) {
      this.coverage = undefined
      return undefined
    }
    try {
      this.coverage = computeCoverage(this.ws, this.graph, { includeSegments: false })
    } catch {
      this.coverage = undefined
    }
    return this.coverage
  }
  fileCoverage(text: vscode.TextDocument): FileCoverageSummary | undefined {
    if (!this.graph || text.isDirty || text.uri.scheme !== 'file') return undefined
    const rel = this.relative(text.uri)
    if (!isCoverageDocument(rel, false)) return undefined
    try {
      return computeCoverage(this.ws, this.graph, { path: rel, includeSegments: true }).files[0]
    } catch {
      return undefined
    }
  }
  async openSpan(relPath: string, startByte: number, endByte: number) {
    const uri = vscode.Uri.joinPath(this.folder.uri, ...relPath.split('/'))
    const doc = this.ws.read(relPath)
    const pos = (byte: number) => {
      const { line, character } = doc.position(byte)
      return new vscode.Position(line, Math.max(0, character))
    }
    const range = new vscode.Range(pos(startByte), pos(endByte))
    const text = await vscode.workspace.openTextDocument(uri)
    return vscode.window.showTextDocument(text, { selection: range, preview: true })
  }
  reload() {
    this.graph = undefined
    this.coverage = undefined
    if (fs.existsSync(this.ws.file))
      try {
        this.graph = this.ws.load()
      } catch (e) {
        error(e)
      }
    this.refreshCoverage()
    this.refresh()
  }
  requireGraph() {
    if (!this.graph)
      throw new Error(tr('「Kankei: 索引を更新」を実行してください。', 'Run Kankei: Index Workspace first.'))
    return this.graph
  }
  async index(): Promise<ReturnType<typeof stats>> {
    clearTimeout(this.timer)
    while (this.busy) await this.busy
    this.busy = runWorker(this.ws.root)
    try {
      const s = await this.busy
      this.reload()
      return s
    } finally {
      this.busy = undefined
    }
  }
  async edit<T>(change: (g: Graph) => T) {
    while (this.busy) await this.busy
    const value = await this.ws.update(change)
    writeLinkbase(this.ws, this.ws.load())
    this.reload()
    return value
  }
  relative(uri: vscode.Uri) {
    return path.relative(this.folder.uri.fsPath, uri.fsPath).split(path.sep).join('/')
  }
  read(text: vscode.TextDocument) {
    if (text.isDirty) throw new Error(saved)
    const doc = this.ws.read(this.relative(text.uri))
    const value = text.getText()
    if (doc.text !== value && doc.text !== '\ufeff' + value)
      throw new Error(tr('UTF-8 の保存済みファイルが必要です。', 'Expected saved UTF-8 text.'))
    return doc
  }
  byte(doc: Document, text: vscode.TextDocument, p: vscode.Position) {
    return doc.byte(text.offsetAt(p) + doc.text.length - text.getText().length)
  }
  at(text: vscode.TextDocument, p: vscode.Position) {
    const g = this.requireGraph(),
      doc = this.read(text)
    const r = g.resources.find((r) => r.path === doc.path)
    if (!r || r.revision !== doc.info.revision) return []
    const byte = this.byte(doc, text, p)
    const results = anchorAt(g, doc.path, byte)
    return results.length || !byte ? results : anchorAt(g, doc.path, byte - 1)
  }
  selection(text: vscode.TextDocument, r: vscode.Range): Exclude<Endpoint, string> {
    if (r.isEmpty) r = text.getWordRangeAtPosition(r.start) ?? r
    if (r.isEmpty) throw new Error(tr('テキストを選択してください。', 'Select a text range.'))
    const doc = this.read(text)
    return {
      path: doc.path,
      revision: doc.info.revision,
      selector: { kind: 'text', start: this.byte(doc, text, r.start), end: this.byte(doc, text, r.end) },
    }
  }
  location(a: Anchor) {
    const doc = verify(this.ws, a)
    const uri = vscode.Uri.joinPath(this.folder.uri, ...a.path.split('/'))
    if (vscode.workspace.textDocuments.some((d) => d.uri.toString() === uri.toString() && d.isDirty))
      throw new Error(saved)
    if (a.binding.kind !== 'text' || !doc) return new vscode.Location(uri, new vscode.Position(0, 0))
    const pos = (byte: number) => {
      const { line, character } = doc.position(byte)
      return new vscode.Position(line, Math.max(0, character))
    }
    return new vscode.Location(uri, new vscode.Range(pos(a.binding.start), pos(a.binding.end)))
  }
  async open(id: string) {
    const a = findAnchor(this.requireGraph(), id)
    const loc = this.location(a)
    if (a.binding.kind === 'rect') {
      const bytes = verify(this.ws, a)!.data
      const image = inspectImage(bytes)
      if (!image) throw new Error(tr('未対応の画像形式です。', 'Unsupported image format.'))
      const { width: w, height: h, mime, format } = image
      const { x, y, width, height } = a.binding
      const panel = vscode.window.createWebviewPanel('kankei.rect', a.path, vscode.ViewColumn.Active, {
        enableScripts: false,
        localResourceRoots: [],
      })
      panel.webview.html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>figure{position:relative;margin:2rem auto;width:min(100%,${w}px)}img{display:block;width:100%}div{position:absolute;box-sizing:border-box;outline:3px solid #f97316;background:#ff92091a}</style></head><body><figure><img src="data:${mime};base64,${bytes.toString('base64')}" alt="${format.toUpperCase()}"><div style="left:${(x * 100) / w}%;top:${(y * 100) / h}%;width:${(width * 100) / w}%;height:${(height * 100) / h}%"></div></figure><p>xywh = ${x}, ${y}, ${width}, ${height}</p></body></html>`
      return
    }
    if (a.binding.kind === 'file' || a.binding.kind === 'path')
      return vscode.commands.executeCommand('vscode.open', loc.uri)
    if (a.binding.kind === 'directory')
      return vscode.commands.executeCommand('revealInExplorer', loc.uri)
    if (a.binding.kind !== 'text') {
      const kind = String(a.binding.kind)
      message(
        tr(
          '部分表示に未対応のバインディング (' + kind + ') のためファイル全体を開きます。',
          'Unsupported sub-file binding (' + kind + '); opening file.',
        ),
      )
      return vscode.commands.executeCommand('vscode.open', loc.uri)
    }
    const text = await vscode.workspace.openTextDocument(loc.uri)
    if (text.isDirty || text.getText(loc.range) !== a.binding.exact)
      throw new Error(tr('位置が変わりました。索引を更新してください。', 'Position changed. Index again.'))
    return vscode.window.showTextDocument(text, { selection: loc.range, preview: true })
  }
}
