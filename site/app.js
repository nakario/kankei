'use strict'
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))
const db = window.IFLP
const files = ['pricing.py', 'server.py', 'client.ts', 'guide.md', 'shipping.md', 'notes.txt', 'checkout.png']
const ext = (p) => p.split('.').pop()
function element(tag, cls = '', text = '') {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  el.textContent = text
  return el
}
function badge(p) {
  const fmt = ext(p)
  return element('span', 'kind ' + fmt, { py: 'Py', ts: 'TS', md: 'M↓', txt: 'T', png: '▧' }[fmt])
}
function button(cls, label, fn) {
  const b = element('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', fn)
  return b
}
const graphMode = (mode) => (['accepted', 'retired'].includes(mode) ? 'changed' : mode)
let mode = 'base',
  current = db.base.definition
const edges = (g, id) => g.links.filter((l) => l.status !== 'retired' && (l.source === id || l.target === id))
const visible = (g, file) => Object.values(g.anchors).filter((a) => a.path === file && edges(g, a.id).length)
const locationOf = (a) => (a.status === 'review' ? a.candidates[0].binding : a.binding)
const byteLength = (t) => new TextEncoder().encode(t).length
function showFile(file) {
  const g = db[mode],
    anchors = visible(g, file)
  const preferred = {
    'pricing.py': g.definition,
    'guide.md': g.rule,
    'server.py': anchors.find((a) => a.label === 'get_total')?.id,
    'client.ts': anchors.find((a) => a.kind === 'request')?.id,
  }[file]
  show(preferred || anchors[0].id)
}
function show(id) {
  current = id
  render()
}
function annotate(parent, text, program) {
  if (!program) {
    parent.append(text)
    return
  }
  const r = /\b(def|from|import|export|const|await|async|function|return|if|throw|new|int)\b|"[^"]*"/g
  let last = 0
  for (const m of text.matchAll(r)) {
    parent.append(text.slice(last, m.index), element('span', m[1] ? 'keyword' : 'str', m[0]))
    last = m.index + m[0].length
  }
  parent.append(text.slice(last))
}
function codePanel(g, a) {
  const code = $('#code'),
    file = a.path,
    b = locationOf(a)
  const header = $('#fileHead')
  header.replaceChildren(badge(file), file)
  code.replaceChildren()
  const info = $('#location')
  info.textContent =
    'ID ' +
    a.id.slice(0, 10) +
    '  ·  ' +
    (b.kind === 'text'
      ? 'UTF-8 [' + b.start + ', ' + b.end + ')'
      : 'xywh ' + [b.x, b.y, b.width, b.height].join(', '))
  if (b.kind === 'rect') {
    const preview = element('figure', 'preview')
    const img = element('img')
    img.alt = '注文の確認画面。合計 5,400 円の欄を選択中。'
    img.src = file
    const overlay = element('span')
    Object.assign(overlay.style, {
      left: (b.x * 100) / 720 + '%',
      top: (b.y * 100) / 424 + '%',
      width: (b.width * 100) / 720 + '%',
      height: (b.height * 100) / 424 + '%',
    })
    preview.append(img, overlay)
    code.append(preview)
    return
  }
  const active = visible(g, file).sort((x, y) => locationOf(x).start - locationOf(y).start)
  const program = ['ts', 'py'].includes(ext(file))
  const decode = (bytes) => new TextDecoder().decode(bytes)
  const lines = g.files[file].trimEnd().split('\n')
  let offset = 0
  for (const [lineNum, line] of lines.entries()) {
    const el = element('div', 'line'),
      contents = element('span')
    el.append(element('span', 'ln', String(lineNum + 1)), contents)
    const bytes = new TextEncoder().encode(line)
    let at = 0
    for (const anchor of active) {
      const bind = locationOf(anchor)
      if (bind.start < offset || bind.start >= offset + bytes.length) continue
      annotate(contents, decode(bytes.slice(at, bind.start - offset)), program)
      const token = button('token', bind.exact, () => {
        show(anchor.id)
        $('#code .current')?.focus({ preventScroll: true })
      })
      token.title = 'この箇所のリンクを表示'
      token.setAttribute('aria-pressed', String(anchor.id === a.id))
      if (anchor.id === a.id) {
        el.classList.add('selected')
        token.classList.add('current')
      }
      if (anchor.status === 'review') token.classList.add('review')
      contents.append(token)
      at = bind.end - offset
    }
    annotate(contents, decode(bytes.slice(at)), program)
    offset += byteLength(line) + 1
    code.append(el)
  }
  const selected = code.querySelector('.current')
  if (selected) {
    const box = code.getBoundingClientRect(),
      r = selected.getBoundingClientRect()
    code.scrollTop += r.top - box.top - box.height / 2
    code.scrollLeft += r.left - box.left - 56
  }
}
function render() {
  const g = db[mode],
    a = g.anchors[current]
  const active = g.links.filter((l) => l.status === 'active').length
  const pending = g.links.filter((l) => l.status === 'review').length
  $('#counts').textContent =
    '7 ファイル · ' + active + ' リンク' + (pending ? ' · ' + pending + ' 件要確認' : '')
  $$('#modes button').forEach((el) =>
    el.setAttribute('aria-pressed', String(el.dataset.mode === graphMode(mode))),
  )
  $$('#files button').forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.path === a.path)))
  const sel = $('#files [aria-pressed="true"]')
  $('#files').scrollLeft = sel.offsetLeft - $('#files').offsetLeft - 12
  codePanel(g, a)
  const rows = edges(g, a.id)
  $('#num').textContent = rows.length
  const list = $('#links')
  list.replaceChildren()
  for (const edge of rows) {
    const out = edge.source === a.id
    const other = g.anchors[out ? edge.target : edge.source]
    const item = button('', '', () => {
      show(other.id)
      if (matchMedia('(max-width:640px)').matches) $('#fileHead').scrollIntoView({ block: 'nearest' })
      $('#code').focus({ preventScroll: true })
    })
    const head = element('span', 'rel')
    head.append(badge(other.path), other.path)
    if (edge.status === 'review') head.append(element('span', 'state', '要確認'))
    const detail = element('span', 'relation')
    detail.append(out ? 'リンク先' : 'リンク元', element('code', '', edge.rel))
    item.append(head, detail)
    item.title = other.label
    list.append(item)
  }
  if (!rows.length) list.append(element('p', '', 'この関係は終了しました。'))
  if (visible(g, a.path).length > 1) list.append(element('p', 'others', '下線のある別の箇所も選べます。'))
  const stage = $('#stage')
  const notes = {
    base: [
      '定義から根拠へ',
      '関数 amount には 3 件の被リンクがあります。ファイル名や下線の箇所を選ぶと、対応する位置と関連リンクを表示します。',
    ],
    renamed: [
      '改名後も、同じ 3 件の被リンク',
      'amount を order_amount に変更しました。定義の ID は ' +
        g.definition.slice(0, 10) +
        ' のままです。呼び出しと説明文の両方を引き続き参照できます。',
    ],
    changed: [
      '位置を確認してください',
      '「合計額には送料を含みます。」が見つかりません。上の候補「送料は別途ご請求します。」を新しい位置として扱いますか？',
    ],
    accepted: [
      '位置は確定。説明は正しいですか？',
      '実装は送料を加算しています。送料別という説明との関係を終了するか、リセットして元の状態に戻せます。',
    ],
    retired: [
      '説明と関数の関係を終了しました',
      '画像と説明の関係は独立しており、まだ要確認です。ファイル本文や他のリンクは変更されません。',
    ],
  }
  const [title, detail] = notes[mode],
    wrap = element('div')
  wrap.append(element('strong', '', title), element('p', '', detail))
  stage.replaceChildren(wrap)
  stage.classList.toggle('review', ['changed', 'accepted'].includes(mode))
  if (mode === 'changed') {
    if (a.id !== g.rule) stage.append(button('btn dark', '候補を表示', () => show(g.rule)))
    else stage.append(button('btn dark', '位置を確定', () => setMode('accepted')))
  } else if (mode === 'accepted') {
    stage.append(button('btn dark', '関係を終了', () => setMode('retired')))
  } else if (mode === 'retired') {
    stage.append(button('btn dark', '最初に戻る', () => setMode('base')))
  }
}
function setMode(next) {
  mode = next
  show(graphMode(mode) === 'changed' ? db[mode].rule : db[mode].definition)
}
for (const path of files) {
  const b = button('', '', () => showFile(path))
  b.dataset.path = path
  b.append(badge(path), path)
  $('#files').append(b)
}
$$('[data-file]').forEach((el) =>
  el.addEventListener('click', () => {
    mode = 'base'
    showFile(el.dataset.file)
    $('#demo').scrollIntoView()
  }),
)
$$('[data-mode]').forEach((el) => el.addEventListener('click', () => setMode(el.dataset.mode)))
$('#reset').addEventListener('click', () => setMode('base'))
$$('[data-tool]').forEach((btn) =>
  btn.addEventListener('click', () => {
    $$('.tool').forEach((p) => (p.hidden = p.id !== btn.dataset.tool))
    $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)))
  }),
)
$('#copyBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#commands').textContent)
    $('#copyStatus').textContent = 'コピーしました。'
  } catch {
    const r = document.createRange()
    r.selectNodeContents($('#commands'))
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(r)
    $('#copyStatus').textContent = '選択したコマンドをコピーしてください。'
  }
})
if (db) setMode('base')
