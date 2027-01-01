import * as v from 'vscode'
import fs from 'node:fs'
import path from 'node:path'
import {
  Anchor,
  Endpoint,
  Link,
  accept,
  createLink,
  decide,
  durable,
  findAnchor,
  isCaptureOrSyntax,
  merge,
  portable,
  readGraph,
  remove,
  review,
  stats,
  suggest,
  Workspace,
  indexWorkspace,
  computeCoverage,
} from '../src/index'
import { Session, tr, error, message } from './session'

const includeCodeLinks = (uri?: v.Uri) =>
  v.workspace.getConfiguration('kankei', uri).get('includeCodeLinks', false)
const visibleLink = (l: Link, uri?: v.Uri) =>
  includeCodeLinks(uri) || !isCaptureOrSyntax(l) || l.status === 'review'

const title = (a: Anchor) => a.path + ' · ' + a.label
type Spec = Exclude<Endpoint, string>
const cmd = (name: string, title: string, ...args: unknown[]): v.Command => ({
  command: 'kankei.' + name,
  title,
  arguments: args,
})
const editor = () => {
  const e = v.window.activeTextEditor
  if (!e) throw new Error(tr('テキストエディターを開いてください。', 'Open a text editor.'))
  return e
}
const label = (l: Link, from: boolean) =>
  l.rel +
  ' · ' +
  (from ? tr('リンク先', 'outgoing') : tr('リンク元', 'incoming')) +
  ' · ' +
  l.owner +
  (l.reviewedBy ? ' (' + tr('確認: ', 'by ') + l.reviewedBy + ')' : '')
function linkTooltip(l: Link, target: Anchor, out: boolean) {
  const lines = [title(target), label(l, out)]
  if (l.note) lines.push('', l.note)
  if (l.evidence) lines.push(tr('根拠: ', 'Evidence: ') + l.evidence)
  return lines.join('\n')
}
type TreeNode = {
  item: v.TreeItem
  children?: () => TreeNode[]
}
function row(text: string, icon: string, command?: v.Command, detail?: string, tooltip?: string): TreeNode {
  const x = new v.TreeItem(text)
  x.iconPath = new v.ThemeIcon(icon)
  if (command) x.command = command
  x.description = detail
  x.tooltip = tooltip ?? [text, detail].filter(Boolean).join('\n')
  return { item: x }
}
function groupNode(
  text: string,
  icon: string,
  expanded: boolean,
  children: () => TreeNode[],
  detail?: string,
): TreeNode {
  const x = new v.TreeItem(
    text,
    expanded ? v.TreeItemCollapsibleState.Expanded : v.TreeItemCollapsibleState.Collapsed,
  )
  x.iconPath = new v.ThemeIcon(icon)
  x.description = detail
  return { item: x, children }
}
function neighbors(s: Session, anchors: Anchor[], includeReview = false, uri?: v.Uri) {
  const g = s.requireGraph()
  const ids = new Set(anchors.map((a) => a.id))
  const items = []
  for (const link of g.links) {
    if (link.status === 'retired') continue
    if (!includeReview && link.status !== 'active') continue
    if (!visibleLink(link, uri)) continue
    if (!ids.has(link.source) && !ids.has(link.target)) continue
    const out = ids.has(link.source),
      a = findAnchor(g, out ? link.target : link.source)
    items.push({
      label: title(a),
      description: label(link, out),
      detail: link.note,
      tooltip: linkTooltip(link, a, out),
      a,
      link,
      out,
    })
  }
  return items
}
function fileAnchorsWithLinks(s: Session, textDoc: v.TextDocument) {
  const g = s.graph
  if (!g || textDoc.isDirty || textDoc.uri.scheme !== 'file') return []
  let doc
  try {
    doc = s.read(textDoc)
  } catch {
    return []
  }
  const resource = g.resources.find((r) => r.path === doc.path)
  if (!resource || resource.revision !== doc.info.revision) return []
  const byId = new Map(g.anchors.map((a) => [a.id, a]))
  const linksByAnchor = new Map<string, { link: Link; other: Anchor; out: boolean }[]>()
  for (const link of g.links) {
    if (link.status === 'retired' || !visibleLink(link, textDoc.uri)) continue
    const src = byId.get(link.source),
      dst = byId.get(link.target)
    if (!src || !dst) continue
    if (src.path === doc.path) {
      const arr = linksByAnchor.get(src.id) ?? []
      arr.push({ link, other: dst, out: true })
      linksByAnchor.set(src.id, arr)
    }
    if (dst.path === doc.path) {
      const arr = linksByAnchor.get(dst.id) ?? []
      arr.push({ link, other: src, out: false })
      linksByAnchor.set(dst.id, arr)
    }
  }
  const pos = (byte: number) => {
    const { line, character } = doc.position(byte)
    return new v.Position(line, Math.max(0, character))
  }
  const out: { anchor: Anchor; range: v.Range; links: { link: Link; other: Anchor; out: boolean }[] }[] = []
  for (const anchor of g.anchors) {
    if (anchor.path !== doc.path) continue
    const links = linksByAnchor.get(anchor.id)
    if (!links?.length) continue
    const b = anchor.status === 'review' && anchor.candidates?.length ? anchor.candidates[0].binding : anchor.binding
    if (b.kind !== 'text') continue
    if (b.start < 0 || b.end > doc.data.length || b.end <= b.start) continue
    out.push({ anchor, range: new v.Range(pos(b.start), pos(b.end)), links })
  }
  return out.sort((x, y) => x.range.start.compareTo(y.range.start))
}

export function activate(context: v.ExtensionContext) {
  if (!v.workspace.isTrusted) return
  const sessions = new Map<string, Session>()
  const refresh = new v.EventEmitter<void>()
  const active = (uri?: v.Uri, required = true) => {
    const file = uri ?? v.window.activeTextEditor?.document.uri
    const folder = file ? v.workspace.getWorkspaceFolder(file) : v.workspace.workspaceFolders?.[0]
    const s = folder ? sessions.get(folder.uri.toString()) : undefined
    if (required && !s)
      throw new Error(tr('ローカルのワークスペースを開いてください。', 'Open a local workspace folder.'))
    return s
  }
  function rebuild() {
    for (const s of sessions.values()) s.dispose()
    sessions.clear()
    for (const folder of v.workspace.workspaceFolders ?? [])
      if (folder.uri.scheme === 'file')
        sessions.set(folder.uri.toString(), new Session(folder, () => refresh.fire()))
    refresh.fire()
  }
  rebuild()
  context.subscriptions.push(
    refresh,
    {
      dispose: () => {
        for (const s of sessions.values()) s.dispose()
      },
    },
    v.workspace.onDidChangeWorkspaceFolders(rebuild),
    v.window.onDidChangeActiveTextEditor(() => refresh.fire()),
    v.window.onDidChangeTextEditorSelection(() => refresh.fire()),
  )
  const command = (name: string, action: (...args: any[]) => any) => {
    context.subscriptions.push(
      v.commands.registerCommand('kankei.' + name, async (...args) => {
        try {
          return await action(...args)
        } catch (e) {
          error(e)
          return undefined
        }
      }),
    )
  }
  command('index', async () => {
    const s = active()!
    const result = await v.window.withProgress(
      { location: v.ProgressLocation.Notification, title: tr('Kankei の索引を更新中', 'Building Kankei index') },
      () => s.index(),
    )
    message(
      tr(
        `${result.files} ファイル・${result.links} リンク・要確認 ${result.pendingAnchors + result.pendingLinks} 件・警告 ${result.diagnostics} 件`,
        `${result.files} files · ${result.links} links · ${result.pendingAnchors + result.pendingLinks} pending · ${result.diagnostics} warnings`,
      ),
    )
    return result
  })
  command('open', (id: string) => active()!.open(id))
  command('find', async () => {
    const s = active()!,
      g = s.requireGraph()
    const items = g.anchors
      .filter((a) => a.status === 'resolved')
      .map((a) => ({ label: a.label, description: a.kind, detail: a.path, id: a.id }))
    const picked = await v.window.showQuickPick(items, {
      matchOnDescription: true,
      matchOnDetail: true,
      placeHolder: tr('アンカー名やファイルを検索', 'Search anchor labels and paths'),
    })
    if (picked) await s.open(picked.id)
  })
  command('links', async () => {
    const e = editor(),
      s = active()!
    const list = neighbors(s, s.at(e.document, e.selection.active), false, e.document.uri)
    if (!list.length) {
      message(tr('この位置に有効なリンクはありません。', 'No active links here.'))
      return
    }
    const picked = await v.window.showQuickPick(list, { matchOnDescription: true })
    if (picked) await s.open(picked.a.id)
  })
  command('linksAtAnchor', async (anchorId: string) => {
    const s = active()!,
      g = s.requireGraph()
    const a = findAnchor(g, anchorId)
    const list = neighbors(s, [a], true, v.Uri.file(s.ws.absolute(a.path)))
    if (!list.length) {
      message(tr('このアンカーにリンクはありません。', 'No links on this anchor.'))
      return
    }
    if (list.length === 1 && list[0].a.status === 'resolved') {
      await s.open(list[0].a.id)
      return
    }
    const picked = await v.window.showQuickPick(list, {
      matchOnDescription: true,
      matchOnDetail: true,
      placeHolder: title(a),
    })
    if (picked) {
      if (picked.a.status === 'resolved') await s.open(picked.a.id)
      else await v.commands.executeCommand('kankei.review')
    }
  })
  command('allLinks', async () => {
    const s = active()!,
      g = s.requireGraph()
    const byId = new Map(g.anchors.map((a) => [a.id, a]))
    const items = g.links
      .filter((l) => l.status !== 'retired' && visibleLink(l, s.folder.uri))
      .map((l) => {
        const src = byId.get(l.source),
          dst = byId.get(l.target)
        if (!src || !dst) return undefined
        return {
          label: `${title(src)}  --[${l.rel}]-->  ${title(dst)}`,
          description: `${l.owner} · ${l.status}`,
          detail: l.note,
          src,
          dst,
          link: l,
        }
      })
      .filter((x): x is NonNullable<typeof x> => !!x)
    if (!items.length) {
      message(tr('ワークスペースにリンクはありません。', 'No links in this workspace.'))
      return
    }
    const picked = await v.window.showQuickPick(items, {
      matchOnDescription: true,
      matchOnDetail: true,
      placeHolder: tr('リンクを検索して移動', 'Search workspace links to navigate'),
    })
    if (!picked) return
    const choices = [
      { label: tr('リンク先を開く: ', 'Open target: ') + title(picked.dst), id: picked.dst.id, status: picked.dst.status },
      { label: tr('リンク元を開く: ', 'Open source: ') + title(picked.src), id: picked.src.id, status: picked.src.status },
    ]
    const dest = await v.window.showQuickPick(choices, {
      placeHolder: `[${picked.link.rel}]` + (picked.link.note ? ' ' + picked.link.note : ''),
    })
    if (dest) {
      if (dest.status === 'resolved') await s.open(dest.id)
      else await v.commands.executeCommand('kankei.review')
    }
  })
  let source: { session: Session; endpoint: Spec } | undefined
  command('source', () => {
    const e = editor(),
      s = active()!
    s.requireGraph()
    source = { session: s, endpoint: s.selection(e.document, e.selection) }
    message(
      tr(
        'リンク元を記録しました。移動先を選び「Kankei: ここへリンク」を実行してください。',
        'Source captured. Select a destination and run Kankei: Link Here.',
      ),
    )
    return source.endpoint
  })
  command('target', async (relation?: string, noteArg?: string) => {
    const e = editor(),
      s = active()!,
      saved = source
    if (!saved || saved.session !== s)
      throw new Error(
        tr('同じフォルダーで先にリンク元を選んでください。', 'Select a source in the same folder first.'),
      )
    const to = s.selection(e.document, e.selection)
    const interactive = typeof relation !== 'string'
    const rel = interactive
      ? await v.window.showQuickPick(
          [
            'explains',
            'specifies',
            'references',
            'illustrates',
            'verifies',
            'calls',
            'mentions',
            'related',
          ],
          { placeHolder: tr('リンクの関係を選択', 'Choose a relation') },
        )
      : relation
    if (!rel) return
    let note = typeof noteArg === 'string' ? noteArg.trim() : undefined
    if (interactive) {
      const entered = await v.window.showInputBox({
        title: tr('リンクのメモ（任意・PR レビュー用）', 'Link note (optional, visible in PR diffs)'),
        placeHolder: tr('例: 支払い仕様と金額計算を一致させる（空欄でスキップ）', 'e.g. Keep billing rule aligned with amount() (leave blank to skip)'),
        ignoreFocusOut: true,
      })
      if (entered === undefined) return
      note = entered.trim() || undefined
    }
    const link = await s.edit((g) =>
      createLink(s.ws, g, saved.endpoint, to, rel, 'human', note ? { note } : undefined),
    )
    source = undefined
    message(tr('リンクを保存しました。', 'Link saved.'))
    return link
  })
  command('unlink', async () => {
    const e = editor(),
      s = active()!
    const options = neighbors(s, s.at(e.document, e.selection.active)).filter((o) => durable(o.link))
    if (!options.length) {
      message(tr('削除できるリンクはありません。', 'No removable links here.'))
      return
    }
    const picked = await v.window.showQuickPick(options, { matchOnDescription: true, matchOnDetail: true })
    if (!picked) return
    const yes = tr('削除', 'Remove')
    if ((await v.window.showWarningMessage(picked.label, { modal: true }, yes)) === yes)
      await s.edit((g) => remove(g, picked.link.id))
  })
  command('review', async (folder?: string) => {
    const s = (typeof folder === 'string' ? sessions.get(folder) : undefined) ?? active()!
    const pending = review(s.requireGraph())
    const list = [
      ...pending.anchors.map((x) => ({
        label: title(x.anchor),
        description: x.anchor.issue,
        detail: undefined as string | undefined,
        anchor: x,
        link: undefined,
      })),
      ...pending.links
        .filter((x) => durable(x.link))
        .map((x) => ({
          label: title(x.source) + '  [' + x.link.rel + ']  ' + title(x.target),
          description:
            tr('関係を確認', 'Review relation') +
            ' · ' +
            x.link.owner +
            (x.link.reviewedBy ? ' (' + x.link.reviewedBy + ')' : ''),
          detail: x.link.note,
          anchor: undefined,
          link: x,
        })),
    ]
    if (!list.length) {
      message(tr('要確認の項目はありません。', 'Nothing to review.'))
      return
    }
    const selected = await v.window.showQuickPick(list, {
      matchOnDescription: true,
      matchOnDetail: true,
      placeHolder: tr(
        '位置の確定後に関係も確認してください。',
        'Confirm locations first, then review relations.',
      ),
    })
    if (selected?.anchor) {
      const { anchor, token } = selected.anchor
      const choices = (anchor.candidates ?? []).map(({ binding: b, reason }, i) => ({
        label: b.kind === 'text' ? b.exact : JSON.stringify(b),
        description: reason,
        detail: b.kind === 'text' ? b.prefix + '【' + b.exact + '】' + b.suffix : anchor.path,
        i,
      }))
      choices.push({
        label: tr('現在の選択範囲に設定', 'Use the current editor selection'),
        description: '',
        detail: '',
        i: -1,
      })
      const file = s.requireGraph().resources.find((r) => r.path === anchor.path)
      if (
        file &&
        ['markdown', 'text'].includes(file.format) &&
        file.size <= 16384 &&
        anchor.binding.kind === 'text'
      ) {
        choices.push({
          label: tr('ローカル Ollama に候補を依頼…', 'Suggest with local Ollama…'),
          description: '127.0.0.1:11434',
          detail: anchor.path,
          i: -2,
        })
      }
      const answer = await v.window.showQuickPick(choices, {
        title: anchor.label,
        placeHolder: tr('新しい位置を選択', 'Select the new location'),
      })
      if (answer?.i === -2 && file) {
        const model = await v.window.showInputBox({
          title: tr('インストール済みローカルモデル名', 'Installed local model name'),
          ignoreFocusOut: true,
        })
        if (!model) return
        const yes = tr('今回だけ送信', 'Send once')
        const ok = await v.window.showWarningMessage(
          tr('Ollama に候補を依頼しますか？', 'Request a suggestion from Ollama?'),
          {
            modal: true,
            detail:
              anchor.path +
              ' · ' +
              model +
              '\n' +
              tr(
                '旧引用と現在のファイル全文を 127.0.0.1:11434 に送ります。モデルの実行先と記録設定を確認してください。',
                'Sends the previous quote and entire current file to 127.0.0.1:11434. Verify model hosting and logging before continuing.',
              ),
          },
          yes,
        )
        if (ok !== yes) return
        const result = await v.window.withProgress(
          { location: v.ProgressLocation.Notification, title: 'Kankei · Ollama' },
          () => suggest(s.ws, anchor.id, model, undefined, { token, revision: file.revision }),
        )
        s.reload()
        message(
          result.proposed
            ? tr(
                '候補を追加しました。「変更を確認」で確認してください。',
                'Candidate added. Run Review Changes to inspect it.',
              )
            : tr('候補が見つかりませんでした。', 'No candidate found.'),
        )
        return
      }
      if (answer) {
        const choice = answer.i === -1 ? s.selection(editor().document, editor().selection) : answer.i
        await s.edit((g) => accept(s.ws, g, anchor.id, token, choice))
        message(
          tr(
            '位置を確定しました。関係の確認が残っています。',
            'Location accepted. Review the relation separately.',
          ),
        )
      }
    } else if (selected?.link) {
      const { source, target, link, token } = selected.link
      const ok = tr('関係を確認', 'Confirm'),
        retire = tr('終了', 'Retire')
      const metaLine =
        'owner: ' + link.owner + (link.reviewedBy ? ' · reviewedBy: ' + link.reviewedBy : '')
      const detailLines = [title(source), '  --' + link.rel + '-->', title(target), '', metaLine]
      if (link.note) detailLines.push(tr('メモ: ', 'Note: ') + link.note)
      const decision = await v.window.showInformationMessage(
        link.rel,
        { modal: true, detail: detailLines.join('\n') },
        ...(source.status === 'resolved' && target.status === 'resolved' ? [ok, retire] : [retire]),
      )
      if (decision) {
        const noteInput = await v.window.showInputBox({
          title: tr('リンクの契約メモ（任意）', 'Link contract note (optional)'),
          value: link.note ?? '',
          placeHolder: tr('契約が変わった場合や終了時のみ更新（そのまま/空欄で維持）', 'Update only if the contract changed or when retiring (leave as-is to keep)'),
          ignoreFocusOut: true,
        })
        if (noteInput === undefined) return
        const note = noteInput.trim() || undefined
        await s.edit((g) =>
          decide(s.ws, g, link.id, token, decision === ok ? 'confirm' : 'retire', {
            ...(note ? { note } : {}),
            reviewedBy: 'human',
          }),
        )
      }
    }
  })
  command('import', async () => {
    const s = active()!
    if (!s.graph) await s.index()
    const files = await v.window.showOpenDialog({
      defaultUri: s.folder.uri,
      canSelectMany: false,
      filters: { Kankei: ['kankei', 'json'] },
    })
    if (!files) return
    const data = readGraph(files[0].fsPath)
    const r = await s.edit((g) => merge(s.ws, g, data))
    message(tr(`${r.added} 件のリンクを追加しました。`, `Imported ${r.added} links.`))
  })
  command('export', async () => {
    const s = active()!
    const doc = portable(s.requireGraph())
    const uri = await v.window.showSaveDialog({
      defaultUri: v.Uri.joinPath(s.folder.uri, 'links.kankei'),
      filters: { Kankei: ['kankei'] },
    })
    if (!uri) return
    if (uri.scheme !== 'file' || !uri.fsPath.endsWith('.kankei')) throw new Error('Choose a local .kankei file')
    fs.writeFileSync(uri.fsPath, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    message(
      tr(
        '新しいファイルに保存しました。引用とパスを確認してから共有してください。',
        'Saved. Check paths and quotes before sharing.',
      ),
    )
  })
  command('demo', async () => {
    const where = await v.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: tr('サンプルの作成先', 'Create sample here'),
    })
    if (!where || where[0].scheme !== 'file') return
    const root = fs.mkdtempSync(path.join(where[0].fsPath, 'kankei-shop-'))
    fs.cpSync(context.asAbsolutePath('shop'), root, { recursive: true })
    const ws = new Workspace(root)
    await indexWorkspace(ws)
    await ws.update((g) => merge(ws, g, readGraph(path.join(root, 'shop.kankei'))))
    await v.commands.executeCommand('vscode.openFolder', v.Uri.file(root), true)
  })
  let capturing = false
  async function capture(usages: boolean) {
    if (capturing) return
    const s = active()!,
      e = editor(),
      p = e.selection.active
    s.requireGraph()
    const from = s.selection(e.document, e.selection)
    capturing = true
    try {
      const locations = await v.commands.executeCommand<(v.Location | v.LocationLink)[]>(
        usages ? 'vscode.executeReferenceProvider' : 'vscode.executeDefinitionProvider',
        e.document.uri,
        p,
      )
      if (locations?.length > 500)
        throw new Error(tr('一度に取り込めるのは 500 件までです。', 'Limit of 500 locations per capture.'))
      const targets: Spec[] = []
      for (const loc of locations ?? []) {
        const uri = 'targetUri' in loc ? loc.targetUri : loc.uri
        if (active(uri, false) !== s || uri.scheme !== 'file') continue
        s.ws.absolute(s.relative(uri))
        const text = await v.workspace.openTextDocument(uri)
        const r = 'targetUri' in loc ? (loc.targetSelectionRange ?? loc.targetRange) : loc.range
        const dest = s.selection(text, r)
        if (JSON.stringify(dest) !== JSON.stringify(from)) targets.push(dest)
      }
      if (!targets.length) {
        message(
          tr(
            '別の言語プロバイダーから候補を取得できませんでした。',
            'No local result from another provider.',
          ),
        )
        return
      }
      const results = await s.edit((g) =>
        targets.map((to) =>
          createLink(s.ws, g, usages ? to : from, usages ? from : to, 'references', 'capture', {
            evidence: 'lsp',
          }),
        ),
      )
      message(
        tr(`参照リンクを ${results.length} 件取り込みました。`, `Captured ${results.length} references.`),
      )
      return results.length
    } finally {
      capturing = false
    }
  }
  command('capture', () => capture(false))
  command('usages', () => capture(true))
  command('openSegment', (relPath: string, startByte: number, endByte: number) =>
    active()!.openSpan(relPath, startByte, endByte),
  )
  command('coverage', async () => {
    const s = active()!
    const g = s.requireGraph()
    const report = computeCoverage(s.ws, g, { includeSegments: false })
    s.coverage = report
    refresh.fire()
    if (!report.files.length) {
      message(tr('カバレッジ対象のドキュメントはありません。', 'No coverage documents found.'))
      return report
    }
    const sorted = [...report.files].sort(
      (a, b) =>
        b.uncovered + b.needsHuman - (a.uncovered + a.needsHuman) ||
        a.coveragePercent - b.coveragePercent ||
        a.path.localeCompare(b.path),
    )
    const pickedFile = await v.window.showQuickPick(
      sorted.map((f) => ({
        label: `${f.coveragePercent}% · ${f.path}`,
        description: `${f.covered}/${f.linkable}` + (f.uncovered ? ` · ${tr('未リンク', 'uncovered')} ${f.uncovered}` : '') + (f.needsHuman ? ` · ${tr('確認待ち', 'needs-human')} ${f.needsHuman}` : ''),
        detail: f.exempt ? tr(`対象外 ${f.exempt} 件`, `${f.exempt} exempt`) : undefined,
        file: f,
      })),
      {
        matchOnDescription: true,
        placeHolder: tr(
          `ドキュメントリンクカバレッジ: 全体 ${report.summary.coveragePercent}% (${report.summary.covered}/${report.summary.linkable})`,
          `Document link coverage: ${report.summary.coveragePercent}% overall (${report.summary.covered}/${report.summary.linkable})`,
        ),
      },
    )
    if (!pickedFile) return report
    const detailed = computeCoverage(s.ws, g, { path: pickedFile.file.path, includeSegments: true }).files[0]
    const gaps = (detailed?.segments ?? []).filter((seg) => seg.status === 'uncovered' || seg.status === 'needs-human')
    if (!gaps.length) {
      const uri = v.Uri.joinPath(s.folder.uri, ...pickedFile.file.path.split('/'))
      await v.commands.executeCommand('vscode.open', uri)
      return report
    }
    const pickedSeg = await v.window.showQuickPick(
      gaps.map((seg) => ({
        label: `L${seg.startLine} · ${seg.text}`,
        description: seg.status === 'needs-human' ? tr('人間確認待ち', 'needs-human') : tr('未リンク', 'uncovered'),
        detail: seg.reason ?? (seg.blockOnlyLinkIds?.length ? tr('ブロックリンクのみ存在', 'Only covered by multi-segment block link') : undefined),
        seg,
      })),
      {
        matchOnDescription: true,
        matchOnDetail: true,
        placeHolder: `${pickedFile.file.path} — ${pickedFile.file.coveragePercent}%`,
      },
    )
    if (pickedSeg) {
      await s.openSpan(pickedFile.file.path, pickedSeg.seg.startByte, pickedSeg.seg.endByte)
    }
    return report
  })

  const provide = (doc: v.TextDocument, p: v.Position, dir: 'in' | 'out') => {
    const s = active(doc.uri, false)
    if (
      capturing ||
      !s?.graph ||
      doc.isDirty ||
      !v.workspace.getConfiguration('kankei', doc.uri).get('navigation', true)
    )
      return []
    try {
      const list = neighbors(s, s.at(doc, p), false, doc.uri).filter(
        (x) => x.a.binding.kind === 'text' && x.out === (dir === 'out'),
      )
      return list.map((x) => s.location(x.a))
    } catch {
      return []
    }
  }
  const activeDecoration = v.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(59, 130, 246, 0.10)',
    borderWidth: '0 0 1px 0',
    borderStyle: 'dotted',
    borderColor: 'rgba(59, 130, 246, 0.75)',
    overviewRulerColor: '#3b82f6',
    overviewRulerLane: v.OverviewRulerLane.Right,
  })
  const reviewDecoration = v.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: '0 0 2px 0',
    borderStyle: 'solid',
    borderColor: 'rgba(245, 158, 11, 0.85)',
    overviewRulerColor: '#f59e0b',
    overviewRulerLane: v.OverviewRulerLane.Right,
  })
  const uncoveredDecoration = v.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(239, 68, 68, 0.11)',
    borderWidth: '0 0 2px 0',
    borderStyle: 'dashed',
    borderColor: 'rgba(239, 68, 68, 0.78)',
    overviewRulerColor: '#ef4444',
    overviewRulerLane: v.OverviewRulerLane.Right,
  })
  const needsHumanDecoration = v.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(245, 158, 11, 0.13)',
    borderWidth: '0 0 2px 0',
    borderStyle: 'dotted',
    borderColor: 'rgba(245, 158, 11, 0.85)',
    overviewRulerColor: '#f59e0b',
    overviewRulerLane: v.OverviewRulerLane.Right,
  })
  const coverageStatusBar = v.window.createStatusBarItem(v.StatusBarAlignment.Right, 100)
  coverageStatusBar.command = 'kankei.coverage'
  const codeLensRefresh = new v.EventEmitter<void>()

  function coverageDecorationsEnabled(s: Session, uri: v.Uri) {
    const mode = v.workspace
      .getConfiguration('kankei', uri)
      .get<'auto' | 'always' | 'off'>('coverageDecorations', 'auto')
    if (mode === 'off') return false
    if (mode === 'always') return true
    return s.hasCoverageStore()
  }

  function updateStatusBar() {
    const s = active(undefined, false)
    const cov = s?.coverage
    if (!s?.graph || !cov || !cov.summary.files) {
      coverageStatusBar.hide()
      return
    }
    const pct = cov.summary.coveragePercent
    const ed = v.window.activeTextEditor
    const rel = ed && active(ed.document.uri, false) === s ? s.relative(ed.document.uri) : undefined
    const fileSum = rel ? cov.files.find((f) => f.path === rel) : undefined
    const icon = pct >= 90 ? '$(shield)' : '$(warning)'
    coverageStatusBar.text = fileSum
      ? `${icon} Kankei: ${fileSum.coveragePercent}% (${tr('全体', 'all')} ${pct}%)`
      : `${icon} Kankei: ${pct}%`
    coverageStatusBar.tooltip = tr(
      `ドキュメントリンクカバレッジ: ${pct}% (${cov.summary.covered}/${cov.summary.linkable}、未リンク ${cov.summary.uncovered}、人間確認待ち ${cov.summary.needsHuman}) — クリックして詳細を表示`,
      `Document link coverage: ${pct}% (${cov.summary.covered}/${cov.summary.linkable}, ${cov.summary.uncovered} uncovered, ${cov.summary.needsHuman} needs-human) — click to inspect`,
    )
    coverageStatusBar.backgroundColor =
      pct < 90 ? new v.ThemeColor('statusBarItem.warningBackground') : undefined
    coverageStatusBar.show()
  }

  function updateDecorationsFor(ed: v.TextEditor) {
    const s = active(ed.document.uri, false)
    if (
      !s?.graph ||
      ed.document.isDirty ||
      !v.workspace.getConfiguration('kankei', ed.document.uri).get('decorations', true)
    ) {
      ed.setDecorations(activeDecoration, [])
      ed.setDecorations(reviewDecoration, [])
      ed.setDecorations(uncoveredDecoration, [])
      ed.setDecorations(needsHumanDecoration, [])
      return
    }
    const activeRanges: v.DecorationOptions[] = []
    const reviewRanges: v.DecorationOptions[] = []
    for (const entry of fileAnchorsWithLinks(s, ed.document)) {
      const md = new v.MarkdownString()
      md.appendMarkdown(`**Kankei** · \`${entry.anchor.label}\`\n\n`)
      for (const item of entry.links.slice(0, 8)) {
        const arrow = item.out ? '→' : '←'
        md.appendMarkdown(
          `- \`${item.link.rel}\` ${arrow} **${item.other.path}** · ${item.other.label}` +
            (item.link.note ? ` — ${item.link.note}` : '') +
            '\n',
        )
      }
      if (entry.links.length > 8) md.appendMarkdown(`\n… +${entry.links.length - 8}\n`)
      const needsReview =
        entry.anchor.status !== 'resolved' || entry.links.some((l) => l.link.status === 'review')
      const opt: v.DecorationOptions = { range: entry.range, hoverMessage: md }
      if (needsReview) reviewRanges.push(opt)
      else activeRanges.push(opt)
    }
    ed.setDecorations(activeDecoration, activeRanges)
    ed.setDecorations(reviewDecoration, reviewRanges)

    const uncoveredRanges: v.DecorationOptions[] = []
    const needsHumanRanges: v.DecorationOptions[] = []
    if (coverageDecorationsEnabled(s, ed.document.uri)) {
      const fileCov = s.fileCoverage(ed.document)
      if (fileCov?.segments?.length) {
        let doc
        try {
          doc = s.read(ed.document)
        } catch {
          doc = undefined
        }
        if (doc) {
          const pos = (byte: number) => {
            const { line, character } = doc.position(byte)
            return new v.Position(line, Math.max(0, character))
          }
          for (const seg of fileCov.segments) {
            if (seg.status !== 'uncovered' && seg.status !== 'needs-human') continue
            if (seg.startByte < 0 || seg.endByte > doc.data.length || seg.endByte <= seg.startByte) continue
            const md = new v.MarkdownString()
            const tag = seg.status === 'needs-human' ? tr('人間確認待ち', 'Needs human hint') : tr('未リンク', 'Uncovered segment')
            md.appendMarkdown(`**Kankei Coverage** · \`${tag}\` (${seg.kind})\n\n`)
            if (seg.reason) md.appendMarkdown(`${seg.reason}\n\n`)
            if (seg.hint) md.appendMarkdown(`*Hint:* ${seg.hint}\n\n`)
            if (seg.blockOnlyLinkIds?.length) {
              md.appendMarkdown(
                tr(
                  '_複数セグメントにまたがるブロックリンクのみ存在します。_\n',
                  '_Only covered by a multi-segment block link._\n',
                ),
              )
            }
            const opt: v.DecorationOptions = {
              range: new v.Range(pos(seg.startByte), pos(seg.endByte)),
              hoverMessage: md,
            }
            if (seg.status === 'needs-human') needsHumanRanges.push(opt)
            else uncoveredRanges.push(opt)
          }
        }
      }
    }
    ed.setDecorations(uncoveredDecoration, uncoveredRanges)
    ed.setDecorations(needsHumanDecoration, needsHumanRanges)
  }
  function updateAllDecorations() {
    for (const ed of v.window.visibleTextEditors) updateDecorationsFor(ed)
    updateStatusBar()
  }

  context.subscriptions.push(
    activeDecoration,
    reviewDecoration,
    uncoveredDecoration,
    needsHumanDecoration,
    coverageStatusBar,
    codeLensRefresh,
    refresh.event(() => {
      codeLensRefresh.fire()
      updateAllDecorations()
    }),
    v.window.onDidChangeVisibleTextEditors(() => updateAllDecorations()),
    v.workspace.onDidSaveTextDocument(() => {
      codeLensRefresh.fire()
      updateAllDecorations()
    }),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('kankei')) {
        for (const s of sessions.values()) s.refreshCoverage()
        refresh.fire()
      }
    }),
    v.languages.registerDefinitionProvider(
      { scheme: 'file' },
      { provideDefinition: (d, p) => provide(d, p, 'out') },
    ),
    v.languages.registerReferenceProvider(
      { scheme: 'file' },
      { provideReferences: (d, p) => provide(d, p, 'in') },
    ),
    v.languages.registerCodeLensProvider(
      { scheme: 'file' },
      {
        onDidChangeCodeLenses: codeLensRefresh.event,
        provideCodeLenses: (doc) => {
          const s = active(doc.uri, false)
          if (
            !s?.graph ||
            doc.isDirty ||
            !v.workspace.getConfiguration('kankei', doc.uri).get('codeLens', true)
          )
            return []
          const lenses: v.CodeLens[] = []
          for (const entry of fileAnchorsWithLinks(s, doc)) {
            const lineRange = new v.Range(entry.range.start.line, 0, entry.range.start.line, 0)
            const hasReview =
              entry.anchor.status !== 'resolved' || entry.links.some((l) => l.link.status === 'review')
            if (hasReview) {
              lenses.push(
                new v.CodeLens(
                  lineRange,
                  cmd(
                    'review',
                    `$(warning) Kankei: ${tr('要確認', 'review needed')} (${entry.links.length})`,
                  ),
                ),
              )
            } else if (entry.links.length === 1) {
              const only = entry.links[0]
              const arrow = only.out ? '→' : '←'
              lenses.push(
                new v.CodeLens(
                  lineRange,
                  cmd(
                    'open',
                    `$(link) ${only.link.rel} ${arrow} ${only.other.path} · ${only.other.label}`,
                    only.other.id,
                  ),
                ),
              )
            } else {
              const outCount = entry.links.filter((x) => x.out).length
              const inCount = entry.links.length - outCount
              lenses.push(
                new v.CodeLens(
                  lineRange,
                  cmd(
                    'linksAtAnchor',
                    `$(link) Kankei: ${entry.links.length} ${tr('件のリンク', 'links')} (${inCount}← ${outCount}→)`,
                    entry.anchor.id,
                  ),
                ),
              )
            }
          }
          return lenses
        },
      },
    ),
    v.window.registerTreeDataProvider<TreeNode>('kankei.linksView', {
      onDidChangeTreeData: refresh.event,
      getTreeItem: (node) => node.item,
      getChildren: (node) => {
        if (node) return node.children ? node.children() : []
        const s = active(undefined, false)
        if (!s) return []
        const indexLabel = tr('索引を更新', 'Index Workspace')
        if (!s.graph)
          return [
            row(indexLabel, 'refresh', cmd('index', indexLabel)),
            row(tr('サンプルを開く', 'Try Example'), 'folder-opened', cmd('demo', 'Demo')),
          ]
        const g = s.graph
        const byId = new Map(g.anchors.map((a) => [a.id, a]))
        const roots: TreeNode[] = []
        const summary = stats(g)
        const pendingCount = summary.pendingAnchors + summary.pendingLinks
        if (pendingCount) {
          const pending = review(g)
          roots.push(
            groupNode(
              tr(`要確認 (${pendingCount})`, `Pending Review (${pendingCount})`),
              'warning',
              true,
              () => [
                ...pending.anchors.map((x) =>
                  row(
                    title(x.anchor),
                    'warning',
                    cmd('review', 'Review'),
                    x.anchor.issue ?? tr('位置を確認', 'Review location'),
                  ),
                ),
                ...pending.links
                  .filter((x) => durable(x.link))
                  .map((x) =>
                    row(
                      `${x.source.path} · ${x.source.label}`,
                      'warning',
                      cmd('review', 'Review'),
                      `${x.link.rel} → ${x.target.path} · ${x.target.label}`,
                      x.link.note,
                    ),
                  ),
              ],
            ),
          )
        }

        const e = v.window.activeTextEditor
        if (e && active(e.document.uri, false) === s) {
          let cursorLinks: ReturnType<typeof neighbors> = []
          try {
            cursorLinks = neighbors(s, s.at(e.document, e.selection.active), true, e.document.uri)
          } catch {}
          if (cursorLinks.length) {
            roots.push(
              groupNode(
                tr(`カーソル位置 (${cursorLinks.length})`, `At Cursor (${cursorLinks.length})`),
                'target',
                true,
                () =>
                  cursorLinks.map((x) =>
                    row(
                      x.a.label,
                      x.out ? 'arrow-right' : 'arrow-left',
                      x.a.status === 'resolved' ? cmd('open', 'Open', x.a.id) : cmd('review', 'Review'),
                      x.description + ' · ' + x.a.path + (x.link.note ? ' — ' + x.link.note : ''),
                      x.tooltip,
                    ),
                  ),
              ),
            )
          }

          const relPath = s.relative(e.document.uri)
          const fileLinks: { anchor: Anchor; other: Anchor; link: Link; out: boolean }[] = []
          for (const l of g.links) {
            if (l.status === 'retired' || !visibleLink(l, e.document.uri)) continue
            const src = byId.get(l.source),
              dst = byId.get(l.target)
            if (!src || !dst) continue
            if (src.path === relPath) fileLinks.push({ anchor: src, other: dst, link: l, out: true })
            else if (dst.path === relPath) fileLinks.push({ anchor: dst, other: src, link: l, out: false })
          }
          roots.push(
            groupNode(
              tr(`現在のファイル (${fileLinks.length})`, `Current File (${fileLinks.length})`),
              'file-code',
              true,
              () =>
                fileLinks.length
                  ? fileLinks.map((x) =>
                      row(
                        `${x.anchor.label}  ${x.out ? '→' : '←'}  ${x.other.path} · ${x.other.label}`,
                        x.link.status === 'review' ? 'warning' : x.out ? 'arrow-right' : 'arrow-left',
                        x.other.status === 'resolved' ? cmd('open', 'Open', x.other.id) : cmd('review', 'Review'),
                        `${x.link.rel} · ${x.link.owner}${x.link.note ? ' — ' + x.link.note : ''}`,
                        linkTooltip(x.link, x.other, x.out),
                      ),
                    )
                  : [row(tr('このファイルにリンクはありません', 'No links in this file'), 'info')],
              relPath,
            ),
          )
        }

        // Workspace-wide links grouped by file
        const activeLinks = g.links.filter((l) => l.status !== 'retired' && visibleLink(l, s.folder.uri))
        const byFile = new Map<string, { anchor: Anchor; other: Anchor; link: Link; out: boolean }[]>()
        for (const l of activeLinks) {
          const src = byId.get(l.source),
            dst = byId.get(l.target)
          if (!src || !dst) continue
          const srcList = byFile.get(src.path) ?? []
          srcList.push({ anchor: src, other: dst, link: l, out: true })
          byFile.set(src.path, srcList)
          if (dst.path !== src.path) {
            const dstList = byFile.get(dst.path) ?? []
            dstList.push({ anchor: dst, other: src, link: l, out: false })
            byFile.set(dst.path, dstList)
          }
        }
        const sortedFiles = Array.from(byFile.keys()).sort()
        roots.push(
          groupNode(
            tr(`リポジトリ全体 (${activeLinks.length})`, `Workspace Links (${activeLinks.length})`),
            'list-tree',
            !e,
            () =>
              sortedFiles.length
                ? sortedFiles.map((file) => {
                    const list = byFile.get(file)!
                    return groupNode(
                      file,
                      'file',
                      false,
                      () =>
                        list.map((x) =>
                          row(
                            `${x.anchor.label}  ${x.out ? '→' : '←'}  ${x.other.path} · ${x.other.label}`,
                            x.link.status === 'review' ? 'warning' : x.out ? 'arrow-right' : 'arrow-left',
                            x.other.status === 'resolved'
                              ? cmd('open', 'Open', x.other.id)
                              : cmd('review', 'Review'),
                            `${x.link.rel} · ${x.link.owner}${x.link.note ? ' — ' + x.link.note : ''}`,
                            linkTooltip(x.link, x.other, x.out),
                          ),
                        ),
                      String(list.length),
                    )
                  })
                : [row(tr('リンクはまだありません', 'No links yet'), 'info')],
          ),
        )

        if (s.coverage && s.coverage.summary.files > 0) {
          const cov = s.coverage
          const covFiles = [...cov.files].sort(
            (a, b) =>
              b.uncovered + b.needsHuman - (a.uncovered + a.needsHuman) ||
              a.coveragePercent - b.coveragePercent ||
              a.path.localeCompare(b.path),
          )
          const gapsCount = cov.summary.uncovered + cov.summary.needsHuman
          roots.push(
            groupNode(
              tr(
                `ドキュメントカバレッジ (${cov.summary.coveragePercent}%)`,
                `Document Coverage (${cov.summary.coveragePercent}%)`,
              ),
              gapsCount ? 'warning' : 'shield',
              gapsCount > 0,
              () =>
                covFiles.map((f) => {
                  const hasGaps = f.uncovered + f.needsHuman > 0
                  const detail = `${f.coveragePercent}% · ${f.covered}/${f.linkable}`
                  if (!hasGaps) {
                    const uri = v.Uri.joinPath(s.folder.uri, ...f.path.split('/'))
                    return row(f.path, 'pass', { command: 'vscode.open', title: 'Open', arguments: [uri] }, detail)
                  }
                  return groupNode(
                    f.path,
                    'warning',
                    false,
                    () => {
                      const detailed = computeCoverage(s.ws, g, { path: f.path, includeSegments: true }).files[0]
                      const gaps = (detailed?.segments ?? []).filter(
                        (seg) => seg.status === 'uncovered' || seg.status === 'needs-human',
                      )
                      return gaps.map((seg) =>
                        row(
                          `L${seg.startLine} · ${seg.text}`,
                          seg.status === 'needs-human' ? 'question' : 'circle-outline',
                          cmd('openSegment', 'Open Segment', f.path, seg.startByte, seg.endByte),
                          seg.status === 'needs-human'
                            ? tr('人間確認待ち', 'needs-human') + (seg.reason ? ' — ' + seg.reason : '')
                            : tr('未リンク', 'uncovered'),
                          seg.reason ?? seg.exact,
                        ),
                      )
                    },
                    detail,
                  )
                }),
              gapsCount
                ? tr(`未カバー ${gapsCount} 件`, `${gapsCount} gaps`)
                : `${cov.summary.covered}/${cov.summary.linkable}`,
            ),
          )
        }

        for (const d of g.diagnostics.slice(0, 4))
          roots.push(row(d.path, 'warning', cmd('index', indexLabel), d.message))
        return roots
      },
    }),
  )
  updateAllDecorations()
}
