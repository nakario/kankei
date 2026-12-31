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
    counts: (active, pending) =>
      '7 files · ' + active + ' active links' + (pending ? ' · ' + pending + ' pending review' : ''),
    review: 'review',
    outgoing: 'outgoing',
    incoming: 'incoming',
    retiredEmpty: 'This relation has been retired.',
    selectOthers: 'Select any underlined span to jump.',
    steps: {
      base: {
        badge: 'Step 1 of 4',
        toggle: 'Show Step 1/4',
        title: 'Edit spec wording in guide.md',
        body: 'Rewrite "The total includes shipping." to "Shipping is billed separately." Watch Kankei catch the edit and flag linked files.',
        action: 'Edit spec wording →',
      },
      changed: {
        badge: 'Step 2 of 4 · Drift',
        toggle: 'Show Step 2/4',
        title: 'Drift caught — confirm the span',
        body: 'Kankei caught the edit and flagged pricing.py & checkout.png for review. First, approve the relocated span.',
        action: 'Accept Location →',
      },
      accepted: {
        badge: 'Step 3 of 4 · Meaning',
        toggle: 'Show Step 3/4',
        title: 'Review the pricing.py link',
        body: 'Location confirmed, but pricing.py still adds shipping. Retire this obsolete explains relation without editing source files.',
        action: 'Retire Relation →',
      },
      retired: {
        badge: 'Step 4 of 4 · No Noise',
        toggle: 'Show Step 4/4',
        title: 'Now try a refactor: rename amount',
        body: 'Real drift was caught! Switch to pricing.py and rename amount → order_amount to see AST tracking avoid false positives.',
        action: 'Rename to order_amount →',
      },
      renamed: {
        badge: 'Complete',
        toggle: 'Show Summary',
        title: 'Zero false positives — complete',
        body: 'Anchor ID stayed intact and the remaining links (server.py, notes.txt) stayed active. Explore any file or replay.',
        action: 'Start Over',
      },
    },
    notes: (defId) => ({
      base: [
        'Spec linked to code and screenshot',
        '"The total includes shipping." in guide.md links to pricing.py (explains) and checkout.png (illustrates). Follow Step 1 to edit it and see drift detection.',
      ],
      changed: [
        'Drift detected — linked files need review',
        'The original sentence in guide.md changed. Kankei flagged the span and proposed "Shipping is billed separately." Confirm the relocated span first.',
      ],
      accepted: [
        'Span relocated — does the meaning still match?',
        'pricing.py still adds shipping, while the edited guide says shipping is billed separately. Retire this obsolete relation or update the code/spec.',
      ],
      retired: [
        'Relation retired without touching source files',
        'The obsolete pricing.py link was retired in .kankei/links.json. Next, try Step 4 to see how Kankei handles a harmless rename in pricing.py without CI noise.',
      ],
      renamed: [
        'Zero drift after renaming amount → order_amount',
        'Anchor ID ' +
          defId +
          ' stayed intact via AST fingerprint matching. Both remaining incoming links (server.py, notes.txt) stay active with zero CI false positives.',
      ],
    }),
    copied: 'Copied to clipboard.',
    copyFallback: 'Press Ctrl/Cmd+C to copy the selected commands.',
  },
  ja: {
    screenshotAlt: '合計欄の矩形領域がハイライトされたチェックアウト確認画面のスクリーンショット。',
    inspectSpan: 'この範囲のリンクを確認',
    counts: (active, pending) =>
      '7 ファイル · 有効なリンク ' + active + ' 件' + (pending ? ' · 要確認 ' + pending + ' 件' : ''),
    review: '要確認',
    outgoing: '参照先',
    incoming: '被参照',
    retiredEmpty: 'この関係は終了（retire）されました。',
    selectOthers: '下線付きの範囲をクリックして移動できます。',
    steps: {
      base: {
        badge: 'ステップ 1 / 4',
        toggle: 'ステップ 1/4 を表示',
        title: 'guide.md の仕様文を書き換え',
        body: '"The total includes shipping." を送料別に書き換えます。必要な変更箇所が Kankei に検知される様子を確認しましょう。',
        action: '仕様文を書き換える →',
      },
      changed: {
        badge: 'ステップ 2 / 4 · ドリフト検知',
        toggle: 'ステップ 2/4 を表示',
        title: 'ドリフト検知 — まず位置を確定',
        body: '仕様変更を検知し、関連する pricing.py と checkout.png が要確認になりました。まず新しい範囲の位置を承認します。',
        action: '位置を承認 →',
      },
      accepted: {
        badge: 'ステップ 3 / 4 · 意味の確認',
        toggle: 'ステップ 3/4 を表示',
        title: 'pricing.py へのリンクを確認',
        body: '位置は確定しましたが、pricing.py は送料を加算したままです。元ファイルを触らず古くなった explains 関係を終了します。',
        action: '関係を終了 →',
      },
      retired: {
        badge: 'ステップ 4 / 4 · 誤検知ゼロ',
        toggle: 'ステップ 4/4 を表示',
        title: 'リネームでは誤検知しないことを確認',
        body: '意味の乖離は検知できました。次は pricing.py に移り amount → order_amount へリネームして、AST 自動追従を確認します。',
        action: 'order_amount にリネーム →',
      },
      renamed: {
        badge: '完了',
        toggle: '完了サマリーを表示',
        title: '誤検知ゼロで自動追従 — 完了',
        body: 'アンカー ID は変わらず、残りのリンク（server.py・notes.txt）は有効なまま維持されました。自由にファイル探索ややり直しができます。',
        action: '最初からやり直す',
      },
    },
    notes: (defId) => ({
      base: [
        '仕様文がコードとスクリーンショットに紐づいています',
        'guide.md の "The total includes shipping." は pricing.py（explains）と checkout.png（illustrates）にリンクされています。ステップ 1 で仕様を書き換えてドリフト検知を体験しましょう。',
      ],
      changed: [
        'ドリフトを検知 — 関連ファイルに確認が必要',
        'guide.md の元の文が書き換えられました。Kankei が変更を検知し、"Shipping is billed separately." を候補提示しています。まず新しい位置を確定します。',
      ],
      accepted: [
        '位置を確定しました — 意味は今も一致していますか？',
        'pricing.py は送料を加算したままですが、変更後の guide.md は「送料別」と記述しています。古い関係を終了（retire）するか、コード／仕様を修正します。',
      ],
      retired: [
        '元のファイルを一切変更せずに関係を終了',
        '古い pricing.py へのリンクを .kankei/links.json 側で終了しました。次はステップ 4 で、pricing.py の関数リネームが誤検知ゼロで追従することを確認できます。',
      ],
      renamed: [
        'amount → order_amount のリネームでもドリフトゼロ',
        'アンカー ID ' +
          defId +
          ' は AST フィンガープリント照合により自動追従しました。残りの被参照リンク 2 件（server.py・notes.txt）は有効なままで、CI の誤検知はゼロです。',
      ],
    }),
    copied: 'クリップボードにコピーしました。',
    copyFallback: 'Ctrl/Cmd+C で選択中のコマンドをコピーしてください。',
  },
}[lang]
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
const stepOrder = ['base', 'changed', 'accepted', 'retired', 'renamed']
const supportsPopover =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
const supportsAnchor =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('position-area: block-end') &&
  CSS.supports('position-visibility: anchors-visible')
let mode = 'base',
  current = db?.base?.rule,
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
    img.src = assetBase + file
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
  const configs = {
    base: {
      ...copy.steps.base,
      next: 'changed',
      tone: 'default',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.rule}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    changed: {
      ...copy.steps.changed,
      next: 'accepted',
      tone: 'review',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.rule}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    accepted: {
      ...copy.steps.accepted,
      next: 'retired',
      tone: 'review',
      findTarget: () => {
        const item = $('#links button[data-rel="explains"]')
        if (item) return { el: item, side: narrow ? 'bottom' : 'left' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    retired: {
      ...copy.steps.retired,
      next: 'renamed',
      tone: 'default',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.definition}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="pricing.py"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    renamed: {
      ...copy.steps.renamed,
      next: 'base',
      tone: 'default',
      findTarget: () => ({ el: $('#reset'), side: 'bottom-end' }),
    },
  }
  return configs[mode]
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
  const idx = stepOrder.indexOf(mode)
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
  $('#counts').textContent = copy.counts(active, pending)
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
  const stage = $('#stage')
  const notes = copy.notes(g.definition.slice(0, 10))
  const [title, detail] = notes[mode],
    wrap = element('div')
  wrap.append(element('strong', '', title), element('p', '', detail))
  stage.replaceChildren(wrap)
  stage.classList.toggle('review', ['changed', 'accepted'].includes(mode))
  updateTour(g)
}
function setMode(next) {
  mode = next
  show(mode === 'renamed' ? db[mode].definition : db[mode].rule)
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
  const cur = $('.workbench .demoCursor')
  if (cur) cur.classList.remove('visible', 'clicking')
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
async function animateTextEdit(tok, newText, charMs, seq) {
  tok.classList.add('selecting')
  if (!(await wait(460, seq))) return false
  tok.classList.remove('selecting')
  tok.classList.add('editing')
  const textNode = document.createTextNode('')
  const caret = element('span', 'editCaret')
  tok.replaceChildren(textNode, caret)
  if (!(await wait(160, seq))) return false
  for (let i = 1; i <= newText.length; i++) {
    if (seq !== animSeq) return false
    textNode.textContent = newText.slice(0, i)
    if (!(await wait(charMs, seq))) return false
  }
  return wait(280, seq)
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

  const edits = {
    changed: { file: 'guide.md', anchorKey: 'rule', toText: 'Shipping is billed separately.', charMs: 26 },
    renamed: { file: 'pricing.py', anchorKey: 'definition', toText: 'order_amount', charMs: 52 },
  }
  const edit = edits[next]
  if (edit) {
    const curPath = db[mode].anchors[current]?.path
    if (curPath !== edit.file) {
      const fileBtn = $(`#files button[data-path="${edit.file}"]`)
      if (fileBtn) {
        if (!(await moveCursorTo(cur, fileBtn, seq))) return
        if (!(await clickCursor(cur, seq))) return
        showFile(edit.file)
        if (!(await wait(650, seq))) return
      }
    }
    const tok = $(`#code .token[data-anchor-id="${db[mode][edit.anchorKey]}"]`)
    if (tok) {
      if (!(await moveCursorTo(cur, tok, seq))) return
      if (!(await clickCursor(cur, seq))) return
      if (!(await animateTextEdit(tok, edit.toText, edit.charMs, seq))) return
    }
  } else if (next === 'accepted' || next === 'retired') {
    const curPath = db[mode].anchors[current]?.path
    if (curPath !== 'guide.md') {
      const fileBtn = $('#files button[data-path="guide.md"]')
      if (fileBtn) {
        if (!(await moveCursorTo(cur, fileBtn, seq))) return
        if (!(await clickCursor(cur, seq))) return
        showFile('guide.md')
        if (!(await wait(420, seq))) return
      }
    }
    const target =
      next === 'accepted'
        ? $(`#code .token[data-anchor-id="${db[mode].rule}"]`)
        : $('#links button[data-rel="explains"]')
    if (target) {
      if (!(await moveCursorTo(cur, target, seq))) return
      if (!(await clickCursor(cur, seq))) return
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
$('#copyBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#commands').textContent)
    $('#copyStatus').textContent = copy.copied
  } catch {
    const r = document.createRange()
    r.selectNodeContents($('#commands'))
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(r)
    $('#copyStatus').textContent = copy.copyFallback
  }
})
if (db) setMode('base')
