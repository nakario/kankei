'use strict'
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))
const db = window.KANKEI
const lang = document.documentElement.lang?.toLowerCase().startsWith('ja') ? 'ja' : 'en'
const assetBase = document.documentElement.dataset.assetBase || ''
const copy = {
  en: {
    screenshotAlt: 'Checkout confirmation screenshot with the total region highlighted.',
    inspectSpan: 'Inspect links for this span',
    counts: (active) => '7 files · ' + active + ' active links',
    statusOk: '✓ All links verified',
    statusReview: (n) => '⚠ ' + n + ' pending review',
    dropPrompt: 'Drop to replace checkout.png',
    review: 'review',
    outgoing: 'outgoing',
    incoming: 'incoming',
    retiredEmpty: 'This relation has been retired.',
    selectOthers: 'Select any underlined span to jump.',
    scenarios: {
      fix: {
        intro:
          'Change pricing code, watch Kankei flag the affected spec and screenshot, update both (with drag-and-drop image replacement), and confirm sync.',
        labels: ['Edit code', 'Update spec', 'Drop screenshot', 'Confirm sync'],
        steps: {
          base: {
            badge: 'Step 1 of 4',
            toggle: 'Show Step 1/4',
            title: 'Edit pricing logic in pricing.py',
            body: 'Change return subtotal + shipping to return subtotal. Watch Kankei flag the affected spec and checklist.',
            action: 'Edit pricing.py →',
          },
          code_changed: {
            badge: 'Step 2 of 4 · Drift',
            toggle: 'Show Step 2/4',
            title: 'Drift caught — update guide.md',
            body: 'guide.md and checklist.txt are flagged for review. Jump to guide.md via Linked Items and update the spec.',
            action: 'Jump & update guide.md →',
          },
          spec_updated: {
            badge: 'Step 3 of 4 · Image Drift',
            toggle: 'Show Step 3/4',
            title: 'Update checkout.png screenshot',
            body: 'checkout.png still shows "Total (incl. shipping)". Drag and drop the updated screenshot to replace it.',
            action: 'Drop updated screenshot →',
          },
          image_updated: {
            badge: 'Step 4 of 4 · Confirm',
            toggle: 'Show Step 4/4',
            title: 'Click Confirm to clear review',
            body: 'Code, spec, and screenshot all match now. Click Confirm Sync in the review panel to restore green status.',
            action: 'Click Confirm Sync →',
          },
          confirmed: {
            badge: 'Complete',
            toggle: 'Show Summary',
            title: 'All files in sync — verified',
            body: 'All 8 links remain active and verified without touching source files. Try the Safe Refactor or Retire Link tabs above.',
            action: 'Start Over',
          },
        },
        reviewBar: {
          image_updated: {
            kind: 'confirm',
            hint: 'Code, spec, and screenshot are updated. Confirm to record verification in .kankei/links.json.',
            label: '✓ Confirm Sync',
          },
        },
      },
      refactor: {
        intro:
          'Rename a function across files and watch Tree-sitter AST fingerprints keep every link intact with zero CI false positives.',
        labels: ['Rename function'],
        steps: {
          base: {
            badge: 'Step 1 of 1',
            toggle: 'Show Step 1/1',
            title: 'Rename amount → order_amount',
            body: 'Refactor amount in pricing.py & server.py. Kankei matches the AST fingerprint so links stay verified.',
            action: 'Rename to order_amount →',
          },
          renamed: {
            badge: 'Complete',
            toggle: 'Show Summary',
            title: 'Zero drift on rename',
            body: 'Anchor ID stayed identical and all 8 links remain verified with zero CI false positives.',
            action: 'Replay Rename',
          },
        },
        reviewBar: {},
      },
      retire: {
        intro:
          'When a one-off pre-release checklist item is completed, retire its link cleanly in .kankei/links.json so it no longer triggers drift.',
        labels: ['Complete task', 'Retire link'],
        steps: {
          base: {
            badge: 'Step 1 of 2',
            toggle: 'Show Step 1/2',
            title: 'Mark pre-release task complete',
            body: 'Check off "Verify the order total matches the cart line items." in checklist.txt once release verification is done.',
            action: 'Mark task done →',
          },
          retire_task: {
            badge: 'Step 2 of 2 · Retire',
            toggle: 'Show Step 2/2',
            title: 'Retire the completed task link',
            body: 'This one-off verification is finished and no longer needs drift tracking. Click Retire Completed Link in the panel.',
            action: 'Click Retire Link →',
          },
          retired: {
            badge: 'Complete',
            toggle: 'Show Summary',
            title: 'Completed task link retired',
            body: 'The one-off checklist link was retired in .kankei/links.json with a note — 0 pending reviews and zero contradictions.',
            action: 'Start Over',
          },
        },
        reviewBar: {
          retire_task: {
            kind: 'retire',
            hint: 'Release verification is done. Retire this one-off verifies link so future pricing edits will not flag it.',
            label: '✕ Retire Completed Link',
          },
        },
      },
    },
    notes: (defId) => ({
      base: [
        'Code linked to specs, checklist, and screenshot',
        'pricing.py::amount connects to server.py, guide.md, and checklist.txt — and guide.md links to checkout.png. Follow Step 1 to see drift detection.',
      ],
      code_changed: [
        'Drift detected — spec & checklist need review',
        'pricing.py no longer adds shipping, so Kankei flagged guide.md (explains) and checklist.txt (verifies). Click Step 2 to jump to guide.md.',
      ],
      spec_updated: [
        'Spec updated — linked screenshot still shows old total',
        'guide.md now says "Shipping is billed separately.", while checkout.png still shows "Total (incl. shipping)". Drop the updated screenshot in Step 3.',
      ],
      image_updated: [
        'Screenshot updated — ready to confirm sync',
        'checkout.png now shows "Total (excl. shipping) $48.00" with the same highlighted region. Click Confirm Sync in the right panel to clear review.',
      ],
      confirmed: [
        'All links verified — zero drift, zero source pollution',
        'Code, spec, and screenshot are back in sync, and all 8 links stay active in .kankei/links.json. Try the other scenario tabs above!',
      ],
      renamed: [
        'Zero drift after renaming amount → order_amount',
        'Anchor ID ' +
          defId +
          ' stayed intact via AST fingerprint matching. All 8 links remain verified with zero CI false positives.',
      ],
      retire_task: [
        'Checklist item completed — retire its one-off link',
        'The pre-release check in checklist.txt is done. Click Retire Completed Link in the right panel to stop tracking this finished task.',
      ],
      retired: [
        'Completed task link retired — all remaining links verified',
        'The one-off checklist.txt link was retired in .kankei/links.json while pricing.py, guide.md, and checkout.png stay fully in sync.',
      ],
    }),
    copied: 'Copied',
    copyFailed: 'Copy failed',
  },
  ja: {
    screenshotAlt: '合計欄の矩形領域がハイライトされたチェックアウト確認画面のスクリーンショット。',
    inspectSpan: 'この範囲のリンクを確認',
    counts: (active) => '7 ファイル · 有効なリンク ' + active + ' 件',
    statusOk: '✓ 整合性 OK',
    statusReview: (n) => '⚠ 要確認 ' + n + ' 件',
    dropPrompt: 'ドロップして checkout.png を差し替え',
    review: '要確認',
    outgoing: '参照先',
    incoming: '被参照',
    retiredEmpty: 'この関係は終了（retire）されました。',
    selectOthers: '下線付きの範囲をクリックして移動できます。',
    scenarios: {
      fix: {
        intro:
          '価格計算コードを変更し、仕様書とスクリーンショットの更新漏れを検知 → 修正・画像ドラッグ＆ドロップ差替え → 確認ボタンで整合性を回復します。',
        labels: ['コード変更', '仕様を修正', '画像を差替え', '整合を確認'],
        steps: {
          base: {
            badge: 'ステップ 1 / 4',
            toggle: 'ステップ 1/4 を表示',
            title: 'pricing.py の計算ロジックを変更',
            body: 'return subtotal + shipping を return subtotal に書き換えます。関連する仕様書とチェックリストが検知されます。',
            action: 'pricing.py を変更 →',
          },
          code_changed: {
            badge: 'ステップ 2 / 4 · ドリフト検知',
            toggle: 'ステップ 2/4 を表示',
            title: 'ドリフト検知 — guide.md を修正',
            body: 'guide.md と checklist.txt に要確認が点灯しました。関連リンクから guide.md へ移動し、仕様文を修正します。',
            action: 'guide.md を修正 →',
          },
          spec_updated: {
            badge: 'ステップ 3 / 4 · 画像ドリフト',
            toggle: 'ステップ 3/4 を表示',
            title: 'checkout.png の画像を差し替え',
            body: 'checkout.png はまだ「Total (incl. shipping)」のままです。新しいスクリーンショットをドラッグ＆ドロップで差し替えます。',
            action: '新しい画像をドロップ →',
          },
          image_updated: {
            badge: 'ステップ 4 / 4 · 整合を確認',
            toggle: 'ステップ 4/4 を表示',
            title: '確認ボタンを押してレビュー完了',
            body: 'コード・仕様書・画像がすべて揃いました。右パネルの「整合を確認して完了」ボタンを押して検証済みにします。',
            action: '確認ボタンを押す →',
          },
          confirmed: {
            badge: '完了',
            toggle: '完了サマリーを表示',
            title: 'すべて整合性 OK に回復しました',
            body: '元ファイルを汚さず全 8 件のリンクを維持しました。上のタブから「リネーム自動追従」や「不要リンクの終了」も試せます。',
            action: '最初からやり直す',
          },
        },
        reviewBar: {
          image_updated: {
            kind: 'confirm',
            hint: 'コード・仕様書・画像が揃いました。確認ボタンを押すと .kankei/links.json に検証済みを記録します。',
            label: '✓ 整合を確認して完了',
          },
        },
      },
      refactor: {
        intro:
          '関数リネームなどのリファクタリングでは、Tree-sitter の AST フィンガープリント照合により誤検知ゼロで自動追従します。',
        labels: ['関数をリネーム'],
        steps: {
          base: {
            badge: 'ステップ 1 / 1',
            toggle: 'ステップ 1/1 を表示',
            title: 'amount → order_amount にリネーム',
            body: 'pricing.py と server.py で関数名を変更します。AST フィンガープリントで自動追従し、要確認は増えません。',
            action: 'order_amount にリネーム →',
          },
          renamed: {
            badge: '完了',
            toggle: '完了サマリーを表示',
            title: 'リネームでもドリフトゼロ',
            body: 'アンカー ID は変わらず、全 8 件のリンクは有効なまま維持されました（CI 誤検知ゼロ）。',
            action: 'もう一度試す',
          },
        },
        reviewBar: {},
      },
      retire: {
        intro:
          'リリース前チェックリストなどの一時的なタスクが完了したら、元ファイルを汚さず .kankei/links.json 側でリンクを終了（retire）できます。',
        labels: ['タスクを完了', '関係を終了'],
        steps: {
          base: {
            badge: 'ステップ 1 / 2',
            toggle: 'ステップ 1/2 を表示',
            title: 'リリース前チェックを完了にする',
            body: 'checklist.txt の確認項目を完了（[Done]）に書き換えます。',
            action: 'タスクを完了にする →',
          },
          retire_task: {
            badge: 'ステップ 2 / 2 · 関係終了',
            toggle: 'ステップ 2/2 を表示',
            title: '完了したタスクのリンクを終了',
            body: 'この一時チェックは完了し、今後のドリフト監視は不要です。右パネルの終了ボタンを押します。',
            action: '終了ボタンを押す →',
          },
          retired: {
            badge: '完了',
            toggle: '完了サマリーを表示',
            title: '完了済みリンクを終了しました',
            body: '元ファイルや仕様に矛盾を残さず、.kankei/links.json 側で一時リンクを終了しました（要確認 0 件）。',
            action: '最初からやり直す',
          },
        },
        reviewBar: {
          retire_task: {
            kind: 'retire',
            hint: 'リリース前確認が完了しました。今後のコード変更で不要な警告が出ないよう verifies リンクを終了します。',
            label: '✕ 完了済みリンクを終了',
          },
        },
      },
    },
    notes: (defId) => ({
      base: [
        'コードが仕様書・確認リスト・スクリーンショットに紐づいています',
        'pricing.py の amount は server.py・guide.md・checklist.txt と繋がり、guide.md は checkout.png と繋がっています。ステップ 1 で変更を試しましょう。',
      ],
      code_changed: [
        'ドリフトを検知 — 仕様書と確認リストに確認が必要',
        'pricing.py が送料を加算しなくなったため、guide.md（explains）と checklist.txt（verifies）が要確認になりました。ステップ 2 で guide.md を修正します。',
      ],
      spec_updated: [
        '仕様書を修正 — 連動する画像もまだ古い表記のまま',
        'guide.md は「送料別」になりましたが、checkout.png はまだ「Total (incl. shipping)」のままです。ステップ 3 で新しい画像をドロップして差し替えます。',
      ],
      image_updated: [
        '画像を差し替えました — 確認ボタンを押して完了',
        'checkout.png が「Total (excl. shipping) $48.00」に更新されました。右パネルの「整合を確認して完了」ボタンで全リンクを検証済みに戻します。',
      ],
      confirmed: [
        '整合性 OK — コード・仕様書・画像がすべて一致',
        '全 8 件のリンクは切らずに有効なまま更新されました。上のタブから「リネーム自動追従」「不要リンクの終了」も試せます。',
      ],
      renamed: [
        'amount → order_amount のリネームでもドリフトゼロ',
        'アンカー ID ' +
          defId +
          ' は AST フィンガープリント照合により自動追従しました。全 8 件のリンクは有効なままで、CI の誤検知はゼロです。',
      ],
      retire_task: [
        'チェック項目が完了 — 一時リンクを終了',
        'checklist.txt のリリース前確認が完了しました。右パネルの「完了済みリンクを終了」ボタンで監視対象から外します。',
      ],
      retired: [
        '完了済みタスクのリンクを終了 — 全リンク整合性 OK',
        'pricing.py・guide.md・checkout.png の整合性を保ったまま、一時チェック項目のリンクだけを .kankei/links.json 側で終了しました。',
      ],
    }),
    copied: 'クリップボードにコピーしました。',
    copyFallback: 'Ctrl/Cmd+C で選択中のコマンドをコピーしてください。',
  },
}[lang]

const SCENARIOS = {
  fix: {
    modes: ['base', 'code_changed', 'spec_updated', 'image_updated', 'confirmed'],
    focus: (m, g) =>
      m === 'spec_updated'
        ? g.rule
        : ['image_updated', 'confirmed'].includes(m)
          ? g.screenshot
          : g.definition,
  },
  refactor: {
    modes: ['base', 'renamed'],
    focus: (_m, g) => g.definition,
  },
  retire: {
    modes: ['base', 'retire_task', 'retired'],
    focus: (_m, g) => g.checklist,
  },
}

const files = [
  'pricing.py',
  'server.py',
  'client.ts',
  'guide.md',
  'shipping.md',
  'checklist.txt',
  'checkout.png',
]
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
const supportsPopover =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
const supportsAnchor =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('position-area: block-end') &&
  CSS.supports('position-visibility: anchors-visible')
let scenario = 'fix',
  mode = 'base',
  current = db?.base?.definition,
  tourDismissed = false,
  demoInView = typeof IntersectionObserver !== 'function',
  activeTarget = null,
  activeSide = 'bottom',
  rafId = 0,
  animating = false,
  animSeq = 0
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
    'checkout.png': g.screenshot,
    'checklist.txt': g.checklist,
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
    img.alt = copy.screenshotAlt
    img.src = assetBase + (g.imageSrc || file)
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
  const changedLine = {
    code_changed: file === 'pricing.py' ? 2 : 0,
    spec_updated: file === 'guide.md' ? 5 : 0,
    retire_task: file === 'checklist.txt' ? 2 : 0,
    renamed: file === 'pricing.py' ? 1 : 0,
  }[mode]
  const lines = g.files[file].trimEnd().split('\n')
  let offset = 0
  for (const [lineNum, line] of lines.entries()) {
    const el = element('div', 'line'),
      contents = element('span')
    if (lineNum + 1 === changedLine) el.classList.add('changed')
    el.append(element('span', 'ln', String(lineNum + 1)), contents)
    const bytes = new TextEncoder().encode(line)
    let at = 0
    for (const anchor of active) {
      const bind = locationOf(anchor)
      if (bind.start < offset || bind.start >= offset + bytes.length) continue
      annotate(contents, decode(bytes.slice(at, bind.start - offset)), program)
      const token = button('token', bind.exact, () => {
        cancelAnimation()
        show(anchor.id)
        $('#code .current')?.focus({ preventScroll: true })
      })
      token.dataset.anchorId = anchor.id
      token.title = copy.inspectSpan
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
function isNarrow() {
  return typeof matchMedia === 'function' && matchMedia('(max-width: 840px)').matches
}
function stepConfig(g) {
  const narrow = isNarrow()
  const scCopy = copy.scenarios[scenario]
  const scDef = SCENARIOS[scenario]
  const modes = scDef.modes
  const idx = modes.indexOf(mode)
  const next = idx >= 0 && idx < modes.length - 1 ? modes[idx + 1] : 'base'
  const text = scCopy.steps[mode]
  if (!text) return null
  const isReview = ['code_changed', 'spec_updated', 'image_updated', 'retire_task'].includes(mode)
  const findTarget = () => {
    if (idx === modes.length - 1) return { el: $('#reset'), side: 'bottom-end' }
    if (mode === 'code_changed') {
      const item = $('#links button[data-path="guide.md"]')
      if (item) return { el: item, side: narrow ? 'bottom' : 'left' }
      return { el: $('#files [data-path="pricing.py"]'), side: narrow ? 'bottom' : 'right' }
    }
    if (mode === 'spec_updated') {
      const item = $('#links button[data-path="checkout.png"]')
      if (item) return { el: item, side: narrow ? 'bottom' : 'left' }
      return { el: $('#files [data-path="checkout.png"]'), side: narrow ? 'bottom' : 'right' }
    }
    if (mode === 'image_updated' || mode === 'retire_task') {
      const btn = $('#reviewActionBtn')
      if (btn) return { el: btn, side: narrow ? 'bottom' : 'left' }
      return { el: $('#files [data-path="checkout.png"]'), side: narrow ? 'bottom' : 'right' }
    }
    if (scenario === 'retire') {
      const tok = $(`#code .token[data-anchor-id="${g.checklist}"]`)
      if (tok) return { el: tok, side: 'bottom' }
      return { el: $('#files [data-path="checklist.txt"]'), side: narrow ? 'bottom' : 'right' }
    }
    const tok = $(`#code .token[data-anchor-id="${g.definition}"]`)
    if (tok) return { el: tok, side: 'bottom' }
    return { el: $('#files [data-path="pricing.py"]'), side: narrow ? 'bottom' : 'right' }
  }
  return { ...text, next, tone: isReview ? 'review' : 'default', findTarget }
}
function renderStepTrack() {
  const track = $('#stepTrack')
  if (!track) return
  const scCopy = copy.scenarios[scenario]
  const modes = SCENARIOS[scenario].modes
  track.replaceChildren()
  scCopy.labels.forEach((label, i) => {
    const stepMode = modes[i]
    const li = element('li')
    li.dataset.step = stepMode
    const btn = button('', '', () => {
      cancelAnimation()
      tourDismissed = false
      setMode(stepMode)
    })
    btn.dataset.goto = stepMode
    btn.append(element('span', 'stepNum', String(i + 1)), label)
    li.append(btn)
    track.append(li)
  })
}
function renderReviewBar() {
  const bar = $('#reviewBar')
  if (!bar) return
  const cfg = copy.scenarios[scenario].reviewBar[mode]
  if (!cfg) {
    bar.hidden = true
    bar.replaceChildren()
    return
  }
  const nextMode = mode === 'image_updated' ? 'confirmed' : 'retired'
  bar.hidden = false
  const hint = element('span', 'reviewHint', cfg.hint)
  const btn = button('reviewActionBtn', cfg.label, () => {
    tourDismissed = false
    runStepTransition(nextMode)
  })
  btn.id = 'reviewActionBtn'
  btn.dataset.kind = cfg.kind
  bar.replaceChildren(hint, btn)
}
function openPopover(el) {
  if (supportsPopover) {
    if (!el.matches(':popover-open')) el.showPopover()
  } else {
    el.classList.add(':popover-open')
  }
}
function closePopover(el) {
  if (supportsPopover) {
    if (el.matches(':popover-open')) el.hidePopover()
  } else {
    el.classList.remove(':popover-open')
  }
}
function positionPopover() {
  const pop = $('#tourPopover')
  if (!pop || tourDismissed || !activeTarget || supportsAnchor) return
  const vw = window.innerWidth,
    vh = window.innerHeight
  if (!vw || !vh) return
  const r = activeTarget.getBoundingClientRect()
  const inViewport = r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw
  let clippedByCode = false
  const code = $('#code')
  if (code && code.contains(activeTarget)) {
    const cr = code.getBoundingClientRect()
    clippedByCode = r.bottom < cr.top || r.top > cr.bottom || r.right < cr.left || r.left > cr.right
  }
  if (!inViewport || clippedByCode || (r.width === 0 && r.height === 0)) {
    pop.dataset.offscreen = 'true'
    return
  }
  delete pop.dataset.offscreen
  const pw = pop.offsetWidth || 296,
    ph = pop.offsetHeight || 156,
    gap = 12,
    pad = 12
  let placement = activeSide
  if (placement === 'right' && r.right + gap + pw > vw - pad) placement = 'bottom'
  if (placement === 'left' && r.left - gap - pw < pad) placement = 'bottom-end'
  if (
    (placement === 'bottom' || placement === 'bottom-end') &&
    r.bottom + gap + ph > vh - pad &&
    r.top - gap - ph > pad
  )
    placement = 'top'
  let top = r.bottom + gap,
    left = r.left
  if (placement === 'top') {
    top = r.top - gap - ph
    left = r.left
  } else if (placement === 'bottom-end') {
    top = r.bottom + gap
    left = r.right - pw
  } else if (placement === 'right') {
    top = r.top - 8
    left = r.right + gap
  } else if (placement === 'left') {
    top = r.top - 8
    left = r.left - gap - pw
  }
  left = Math.max(pad, Math.min(left, vw - pw - pad))
  top = Math.max(pad, Math.min(top, vh - ph - pad))
  pop.dataset.placement = placement
  pop.style.inset = 'auto'
  pop.style.margin = '0'
  pop.style.left = Math.round(left) + 'px'
  pop.style.top = Math.round(top) + 'px'
}
function schedulePosition() {
  if (supportsAnchor || tourDismissed || !activeTarget || rafId) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    positionPopover()
  })
}
function updateTour(g) {
  const pop = $('#tourPopover'),
    toggle = $('#guideToggle'),
    step = stepConfig(g)
  $$('.tourTarget').forEach((el) => el.classList.remove('tourTarget', 'reviewTarget'))
  activeTarget = null
  if (!pop || !step) return
  const modes = SCENARIOS[scenario].modes
  const idx = modes.indexOf(mode)
  $$('#stepTrack li').forEach((li, i) => {
    const state = i < idx ? 'done' : i === idx ? 'current' : 'upcoming'
    li.dataset.state = state
    if (state === 'current') {
      li.setAttribute('aria-current', 'step')
      li.dataset.tone = step.tone
    } else {
      li.removeAttribute('aria-current')
      delete li.dataset.tone
    }
  })
  toggle.textContent = step.toggle
  toggle.hidden = !tourDismissed
  const found = step.findTarget()
  if (!found || !found.el) {
    closePopover(pop)
    return
  }
  activeTarget = found.el
  activeSide = found.side
  if (!tourDismissed) {
    activeTarget.classList.add('tourTarget')
    if (step.tone === 'review') activeTarget.classList.add('reviewTarget')
  }
  $('#tourBadge').textContent = step.badge
  $('#tourTitle').textContent = step.title
  $('#tourBody').textContent = step.body
  const actionBtn = $('#tourAction')
  actionBtn.textContent = step.action
  actionBtn.dataset.nextMode = step.next
  pop.dataset.scenario = scenario
  pop.dataset.step = mode
  pop.dataset.tone = step.tone
  pop.dataset.side = activeSide
  pop.dataset.placement = activeSide
  delete pop.dataset.offscreen
  if (tourDismissed || !demoInView || animating) {
    closePopover(pop)
    return
  }
  if (supportsAnchor) {
    pop.style.left = ''
    pop.style.top = ''
    pop.style.inset = ''
    pop.style.margin = ''
  }
  openPopover(pop)
  if (!supportsAnchor) positionPopover()
}
function render() {
  const g = db[mode],
    a = g.anchors[current]
  const active = g.links.filter((l) => l.status === 'active').length
  const pending = g.links.filter((l) => l.status === 'review').length
  $('#counts').textContent = copy.counts(active)
  const pill = $('#statusPill')
  if (pill) {
    pill.textContent = pending ? copy.statusReview(pending) : copy.statusOk
    pill.dataset.state = pending ? 'review' : 'ok'
  }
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
      cancelAnimation()
      show(other.id)
      if (matchMedia('(max-width:640px)').matches) $('#fileHead').scrollIntoView({ block: 'nearest' })
      $('#code').focus({ preventScroll: true })
    })
    item.dataset.rel = edge.rel
    item.dataset.path = other.path
    const head = element('span', 'rel')
    head.append(badge(other.path), other.path)
    if (edge.status === 'review') head.append(element('span', 'state', copy.review))
    const detail = element('span', 'relation')
    detail.append(out ? copy.outgoing : copy.incoming, element('code', '', edge.rel))
    item.append(head, detail)
    item.title = other.label
    list.append(item)
  }
  if (!rows.length) list.append(element('p', '', copy.retiredEmpty))
  if (visible(g, a.path).length > 1) list.append(element('p', 'others', copy.selectOthers))
  renderReviewBar()
  const stage = $('#stage')
  const notes = copy.notes(g.definition.slice(0, 10))
  const [title, detail] = notes[mode],
    wrap = element('div')
  wrap.append(element('strong', '', title), element('p', '', detail))
  stage.replaceChildren(wrap)
  stage.classList.toggle(
    'review',
    ['code_changed', 'spec_updated', 'image_updated', 'retire_task'].includes(mode),
  )
  updateTour(g)
}
function setMode(next) {
  mode = next
  show(SCENARIOS[scenario].focus(mode, db[mode]))
}
function setScenario(nextScenario) {
  cancelAnimation()
  scenario = nextScenario
  tourDismissed = false
  $$('#scenarioTabs [data-scenario]').forEach((b) =>
    b.setAttribute('aria-selected', String(b.dataset.scenario === scenario)),
  )
  const intro = $('#scenarioIntro')
  if (intro) intro.textContent = copy.scenarios[scenario].intro
  renderStepTrack()
  setMode('base')
}
function ensureCursor() {
  const wb = $('.workbench')
  if (!wb) return null
  let cur = wb.querySelector('.demoCursor')
  if (cur) return cur
  cur = element('div', 'demoCursor')
  cur.setAttribute('aria-hidden', 'true')
  cur.append(element('span', 'clickRing'))
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  const pointer = document.createElementNS(ns, 'path')
  pointer.setAttribute('d', 'M4.5 2.5L19 12.2l-6.3 1.1 3.2 6.8-2.3 1.1-3.2-6.8-4.5 4.4z')
  pointer.setAttribute('fill', '#172137')
  pointer.setAttribute('stroke', '#ffffff')
  pointer.setAttribute('stroke-width', '1.8')
  pointer.setAttribute('stroke-linejoin', 'round')
  svg.append(pointer)
  cur.append(svg)
  wb.append(cur)
  return cur
}
function shouldAnimate() {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  const wb = $('.workbench')
  if (!wb) return false
  const r = wb.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}
function cancelAnimation() {
  animSeq++
  if (!animating) return
  animating = false
  const wb = $('.workbench')
  const cur = wb?.querySelector('.demoCursor')
  if (cur) cur.classList.remove('visible', 'clicking')
  wb?.querySelector('.dragGhost')?.remove()
  $('.preview.dropActive')?.classList.remove('dropActive', 'dropFlash')
  $('.dropOverlay')?.remove()
  const actionBtn = $('#tourAction')
  if (actionBtn) actionBtn.disabled = false
}
const wait = (ms, seq) =>
  new Promise((resolve) => {
    setTimeout(() => resolve(seq === animSeq), ms)
  })
async function moveCursorTo(cur, target, seq, instant = false) {
  const wb = $('.workbench')
  if (!wb || !target) return false
  const wr = wb.getBoundingClientRect(),
    tr = target.getBoundingClientRect()
  if (tr.width === 0 && tr.height === 0) return false
  const x = Math.round(tr.left - wr.left + Math.min(tr.width * 0.45, 72))
  const y = Math.round(tr.top - wr.top + tr.height * 0.55)
  if (instant) {
    const prev = cur.style.transition
    cur.style.transition = 'none'
    cur.style.transform = `translate3d(${x}px, ${y}px, 0)`
    cur.getBoundingClientRect()
    cur.style.transition = prev
    return seq === animSeq
  }
  cur.style.transform = `translate3d(${x}px, ${y}px, 0)`
  return wait(440, seq)
}
async function clickCursor(cur, seq) {
  cur.classList.remove('clicking')
  cur.getBoundingClientRect()
  cur.classList.add('clicking')
  const ok = await wait(230, seq)
  cur.classList.remove('clicking')
  return ok
}
async function animateTextEdit(el, newText, charMs, seq) {
  el.classList.add('selecting')
  if (!(await wait(460, seq))) return false
  el.classList.remove('selecting')
  el.classList.add('editing')
  const textNode = document.createTextNode('')
  const caret = element('span', 'editCaret')
  el.replaceChildren(textNode, caret)
  if (!(await wait(160, seq))) return false
  for (let i = 1; i <= newText.length; i++) {
    if (seq !== animSeq) return false
    textNode.textContent = newText.slice(0, i)
    if (!(await wait(charMs, seq))) return false
  }
  return wait(280, seq)
}
async function animateImageDrop(cur, seq) {
  const wb = $('.workbench'),
    preview = $('#code .preview')
  if (!wb || !preview) return true
  const wr = wb.getBoundingClientRect(),
    pr = preview.getBoundingClientRect()
  if (pr.width === 0 || pr.height === 0) return true
  const startX = Math.max(16, Math.round(wr.width - 120))
  const startY = 24
  const dropX = Math.round(pr.left - wr.left + pr.width * 0.5)
  const dropY = Math.round(pr.top - wr.top + pr.height * 0.52)

  const ghost = element('div', 'dragGhost')
  ghost.setAttribute('aria-hidden', 'true')
  const thumb = element('img')
  thumb.src = assetBase + 'checkout-updated.png'
  thumb.alt = ''
  ghost.append(thumb, element('span', '', 'checkout-updated.png'))
  ghost.style.transition = 'none'
  ghost.style.transform = `translate3d(${startX - 40}px, ${startY}px, 0) scale(0.92)`
  wb.append(ghost)

  const prevCurTrans = cur.style.transition
  cur.style.transition = 'none'
  cur.style.transform = `translate3d(${startX}px, ${startY + 24}px, 0)`
  ghost.getBoundingClientRect()
  ghost.style.transition = ''
  cur.style.transition = prevCurTrans
  ghost.classList.add('visible')
  if (!(await wait(120, seq))) return false

  preview.classList.add('dropActive')
  const overlay = element('div', 'dropOverlay', copy.dropPrompt)
  preview.append(overlay)
  cur.style.transform = `translate3d(${dropX}px, ${dropY}px, 0)`
  ghost.style.transform = `translate3d(${dropX - 74}px, ${dropY - 46}px, 0) scale(1)`
  if (!(await wait(620, seq))) return false

  if (!(await clickCursor(cur, seq))) return false
  ghost.classList.remove('visible')
  overlay.remove()
  preview.classList.remove('dropActive')
  preview.classList.add('dropFlash')
  const img = preview.querySelector('img')
  if (img) img.src = assetBase + 'checkout-updated.png'
  const ok = await wait(420, seq)
  ghost.remove()
  preview.classList.remove('dropFlash')
  return ok
}
function wrapInlineTarget(lineNum, substring) {
  const line = $(`#code .line:nth-child(${lineNum})`)
  if (!line) return null
  const content = line.children[1]
  if (!content) return null
  for (const node of Array.from(content.childNodes)) {
    if (node.nodeType !== 3) continue
    const idx = node.textContent.indexOf(substring)
    if (idx === -1) continue
    const before = node.textContent.slice(0, idx)
    const after = node.textContent.slice(idx + substring.length)
    const span = element('span', 'inlineEdit', substring)
    const frag = document.createDocumentFragment()
    if (before) frag.append(document.createTextNode(before))
    frag.append(span)
    if (after) frag.append(document.createTextNode(after))
    node.replaceWith(frag)
    return span
  }
  return null
}
async function ensureFile(cur, targetFile, seq, pauseMs = 650, preferLink = false) {
  const curPath = db[mode].anchors[current]?.path
  if (curPath === targetFile) return true
  const trigger =
    (preferLink && $(`#links button[data-path="${targetFile}"]`)) ||
    $(`#files button[data-path="${targetFile}"]`)
  if (!trigger) return true
  if (!(await moveCursorTo(cur, trigger, seq))) return false
  if (!(await clickCursor(cur, seq))) return false
  showFile(targetFile)
  return wait(pauseMs, seq)
}
async function runStepTransition(next) {
  if (!shouldAnimate() || next === 'base') {
    cancelAnimation()
    setMode(next)
    $('#tourAction')?.focus({ preventScroll: true })
    return
  }
  cancelAnimation()
  const seq = ++animSeq
  const cur = ensureCursor()
  if (!cur) {
    setMode(next)
    return
  }
  animating = true
  const actionBtn = $('#tourAction')
  if (actionBtn) actionBtn.disabled = true
  const pop = $('#tourPopover')
  if (pop) closePopover(pop)
  const startAnchor = activeTarget || $('#files [aria-pressed="true"]') || $('.workbench')
  await moveCursorTo(cur, startAnchor, seq, true)
  cur.classList.add('visible')
  if (!(await wait(80, seq))) return

  if (next === 'code_changed') {
    if (!(await ensureFile(cur, 'pricing.py', seq, 650))) return
    const target = wrapInlineTarget(2, 'subtotal + shipping')
    if (target) {
      if (!(await moveCursorTo(cur, target, seq))) return
      if (!(await clickCursor(cur, seq))) return
      if (!(await animateTextEdit(target, 'subtotal', 55, seq))) return
    }
  } else if (next === 'spec_updated') {
    if (!(await ensureFile(cur, 'guide.md', seq, 650, true))) return
    const tok = $(`#code .token[data-anchor-id="${db[mode].rule}"]`)
    if (tok) {
      if (!(await moveCursorTo(cur, tok, seq))) return
      if (!(await clickCursor(cur, seq))) return
      if (!(await animateTextEdit(tok, 'Shipping is billed separately.', 26, seq))) return
    }
  } else if (next === 'retire_task') {
    if (!(await ensureFile(cur, 'checklist.txt', seq, 650))) return
    const tok = $(`#code .token[data-anchor-id="${db[mode].checklist}"]`)
    if (tok) {
      if (!(await moveCursorTo(cur, tok, seq))) return
      if (!(await clickCursor(cur, seq))) return
      if (!(await animateTextEdit(tok, '[Done] Order total verified for release.', 24, seq))) return
    }
  } else if (next === 'image_updated') {
    if (!(await ensureFile(cur, 'checkout.png', seq, 650, true))) return
    if (!(await animateImageDrop(cur, seq))) return
  } else if (next === 'confirmed' || next === 'retired') {
    const btn = $('#reviewActionBtn')
    if (btn) {
      if (!(await moveCursorTo(cur, btn, seq))) return
      btn.classList.add('pressed')
      if (!(await clickCursor(cur, seq))) return
      if (!(await wait(240, seq))) return
      btn.classList.remove('pressed')
    }
  } else if (next === 'renamed') {
    if (!(await ensureFile(cur, 'pricing.py', seq, 650))) return
    const tok = $(`#code .token[data-anchor-id="${db[mode].definition}"]`)
    if (tok) {
      if (!(await moveCursorTo(cur, tok, seq))) return
      if (!(await clickCursor(cur, seq))) return
      if (!(await animateTextEdit(tok, 'order_amount', 52, seq))) return
    }
  }

  if (seq !== animSeq) return
  cur.classList.remove('visible', 'clicking')
  animating = false
  if (actionBtn) actionBtn.disabled = false
  setMode(next)
  $('#tourAction')?.focus({ preventScroll: true })
}
for (const path of files) {
  const b = button('', '', () => {
    cancelAnimation()
    showFile(path)
  })
  b.dataset.path = path
  b.append(badge(path), path)
  $('#files').append(b)
}
$$('#scenarioTabs [data-scenario]').forEach((tab) =>
  tab.addEventListener('click', () => {
    if (tab.dataset.scenario !== scenario) setScenario(tab.dataset.scenario)
  }),
)
$$('[data-file]').forEach((el) =>
  el.addEventListener('click', () => {
    cancelAnimation()
    mode = 'base'
    tourDismissed = false
    showFile(el.dataset.file)
    $('#demo').scrollIntoView()
  }),
)
$('#tourAction')?.addEventListener('click', () => {
  const next = $('#tourAction').dataset.nextMode
  if (!next) return
  tourDismissed = false
  runStepTransition(next)
})
$('#tourClose')?.addEventListener('click', () => {
  tourDismissed = true
  updateTour(db[mode])
  $('#guideToggle')?.focus({ preventScroll: true })
})
$('#guideToggle')?.addEventListener('click', () => {
  tourDismissed = false
  updateTour(db[mode])
  $('#tourAction')?.focus({ preventScroll: true })
})
$('#reset').addEventListener('click', () => {
  cancelAnimation()
  tourDismissed = false
  setMode('base')
})
window.addEventListener('scroll', schedulePosition, { passive: true })
window.addEventListener('resize', () => {
  if (!tourDismissed && db) updateTour(db[mode])
})
$('#code')?.addEventListener('scroll', schedulePosition, { passive: true })
if (typeof IntersectionObserver === 'function' && $('.workbench')) {
  new IntersectionObserver(
    (entries) => {
      const visibleNow = entries.some((e) => e.isIntersecting)
      if (visibleNow === demoInView) return
      demoInView = visibleNow
      if (db) updateTour(db[mode])
    },
    { threshold: 0.25 },
  ).observe($('.workbench'))
}
$$('[data-tool]').forEach((btn) =>
  btn.addEventListener('click', () => {
    $$('.tool').forEach((p) => (p.hidden = p.id !== btn.dataset.tool))
    $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)))
  }),
)
const copyTimers = new WeakMap()
let lastCopyMessage = ''
function reportCopy(button, ok) {
  const tip = button.nextElementSibling
  clearTimeout(copyTimers.get(button))
  button.removeAttribute('data-copied')
  button.removeAttribute('data-failed')
  let message = ok ? copy.copied : copy.copyFailed
  if (message === lastCopyMessage) message += '\u00A0'
  lastCopyMessage = message
  if (tip) tip.textContent = ''
  void button.offsetWidth
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '')
  const writeTip = () => {
    if (tip) tip.textContent = message
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(writeTip)
  else writeTip()
  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute('data-copied')
      button.removeAttribute('data-failed')
      if (tip) tip.textContent = ''
    }, 2000),
  )
}
async function copyFromTarget(button, target) {
  const text = (target.innerText || target.textContent || '').trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    reportCopy(button, true)
  } catch {
    try {
      const r = document.createRange()
      r.selectNodeContents(target)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(r)
    } catch {}
    reportCopy(button, false)
  }
}
document.addEventListener(
  'command',
  (event) => {
    if (event.command === '--copy') copyFromTarget(event.source, event.target)
  },
  true,
)
if (!('CommandEvent' in window)) {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const btn = event.target.closest('button[command="--copy"]')
    if (!btn) return
    const target = document.getElementById(btn.getAttribute('commandfor'))
    if (target) copyFromTarget(btn, target)
  })
}
if (db) setScenario('fix')
