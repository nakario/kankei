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
  merge,
  portable,
  readGraph,
  remove,
  review,
  stats,
  suggest,
  Workspace,
  indexWorkspace,
} from '../src/index'
import { Session, tr, error, message } from './session'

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
function row(text: string, icon: string, command: v.Command, detail?: string, tooltip?: string) {
  const x = new v.TreeItem(text)
  x.iconPath = new v.ThemeIcon(icon)
  x.command = command
  x.description = detail
  x.tooltip = tooltip ?? [text, detail].filter(Boolean).join('\n')
  return x
}
function neighbors(s: Session, anchors: Anchor[]) {
  const g = s.requireGraph()
  const ids = new Set(anchors.map((a) => a.id))
  const items = []
  for (const link of g.links) {
    if (link.status !== 'active' || (!ids.has(link.source) && !ids.has(link.target))) continue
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
    const list = neighbors(s, s.at(e.document, e.selection.active))
    if (!list.length) {
      message(tr('この位置に有効なリンクはありません。', 'No active links here.'))
      return
    }
    const picked = await v.window.showQuickPick(list, { matchOnDescription: true })
    if (picked) await s.open(picked.a.id)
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
          title: tr('レビューのメモ（任意）', 'Review note (optional)'),
          value: link.note ?? '',
          placeHolder: tr('変更理由を記録（空欄で元のメモを維持）', 'Record why this link was confirmed or retired (blank keeps existing)'),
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
        targets.map((to) => createLink(s.ws, g, usages ? to : from, usages ? from : to, 'references', 'lsp')),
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
      const list = neighbors(s, s.at(doc, p)).filter(
        (x) => x.a.binding.kind === 'text' && x.out === (dir === 'out'),
      )
      return list.map((x) => s.location(x.a))
    } catch {
      return []
    }
  }
  context.subscriptions.push(
    v.languages.registerDefinitionProvider(
      { scheme: 'file' },
      { provideDefinition: (d, p) => provide(d, p, 'out') },
    ),
    v.languages.registerReferenceProvider(
      { scheme: 'file' },
      { provideReferences: (d, p) => provide(d, p, 'in') },
    ),
    v.window.registerTreeDataProvider<v.TreeItem>('kankei.linksView', {
      onDidChangeTreeData: refresh.event,
      getTreeItem: (item) => item,
      getChildren: () => {
        const s = active(undefined, false)
        if (!s) return []
        const index = tr('索引を更新', 'Index Workspace')
        if (!s.graph)
          return [
            row(index, 'refresh', cmd('index', index)),
            row(tr('サンプルを開く', 'Try Example'), 'folder-opened', cmd('demo', 'Demo')),
          ]
        const items: v.TreeItem[] = []
        const summary = stats(s.graph)
        const count = summary.pendingAnchors + summary.pendingLinks
        if (count)
          items.push(
            row(tr(`要確認 ${count} 件`, `Review ${count} items`), 'warning', cmd('review', 'Review')),
          )
        const e = v.window.activeTextEditor
        if (e)
          try {
            for (const x of neighbors(s, s.at(e.document, e.selection.active)))
              items.push(
                row(
                  x.a.label,
                  x.out ? 'arrow-right' : 'arrow-left',
                  cmd('open', 'Open', x.a.id),
                  x.description + ' · ' + x.a.path + (x.link.note ? ' — ' + x.link.note : ''),
                  x.tooltip,
                ),
              )
          } catch {}
        items.push(
          row(
            tr('アンカーを検索', 'Find Anchor'),
            'search',
            cmd('find', 'Find'),
            tr(`${summary.links} リンク`, `${summary.links} links`),
          ),
        )
        for (const d of s.graph.diagnostics.slice(0, 4))
          items.push(row(d.path, 'warning', cmd('index', index), d.message))
        return items
      },
    }),
  )
}
