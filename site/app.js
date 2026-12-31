'use strict'
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))
const db = window.KANKEI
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
const stepOrder = ['base', 'renamed', 'changed', 'accepted', 'retired']
const supportsPopover =
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
const supportsAnchor =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('position-area: block-end') &&
  CSS.supports('position-visibility: anchors-visible')
let mode = 'base',
  current = db.base.definition,
  tourDismissed = false,
  demoInView = typeof IntersectionObserver !== 'function',
  activeTarget = null,
  activeSide = 'bottom',
  rafId = 0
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
    img.alt = 'Checkout confirmation screenshot with the total region highlighted.'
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
      token.dataset.anchorId = anchor.id
      token.title = 'Inspect links for this span'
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
      badge: 'Step 1 of 4',
      toggle: 'Show Step 1/4',
      title: 'Rename amount in pricing.py',
      body: 'Refactor amount → order_amount in pricing.py & server.py. Kankei tracks the AST fingerprint so links stay intact.',
      action: 'Rename to order_amount →',
      next: 'renamed',
      tone: 'default',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.definition}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="pricing.py"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    renamed: {
      badge: 'Step 2 of 4',
      toggle: 'Show Step 2/4',
      title: 'Edit spec wording in guide.md',
      body: 'Zero drift on rename! Next, rewrite "The total includes shipping." in guide.md to trigger semantic drift detection.',
      action: 'Edit spec wording →',
      next: 'changed',
      tone: 'default',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.rule}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    changed: {
      badge: 'Step 3 of 4 · Drift',
      toggle: 'Show Step 3/4',
      title: 'Confirm the relocated span',
      body: 'Kankei caught the wording edit and proposed "Shipping is billed separately." Approve the new location first.',
      action: 'Accept Location →',
      next: 'accepted',
      tone: 'review',
      findTarget: () => {
        const tok = $(`#code .token[data-anchor-id="${g.rule}"]`)
        if (tok) return { el: tok, side: 'bottom' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    accepted: {
      badge: 'Step 4 of 4 · Meaning',
      toggle: 'Show Step 4/4',
      title: 'Review the pricing.py link',
      body: 'Location confirmed, but pricing.py still adds shipping. Retire this obsolete explains relation.',
      action: 'Retire Relation →',
      next: 'retired',
      tone: 'review',
      findTarget: () => {
        const item = $('#links button[data-rel="explains"]')
        if (item) return { el: item, side: narrow ? 'bottom' : 'left' }
        return { el: $('#files [data-path="guide.md"]'), side: narrow ? 'bottom' : 'right' }
      },
    },
    retired: {
      badge: 'Complete',
      toggle: 'Show Summary',
      title: 'Workflow complete',
      body: 'The stale link was retired in .kankei/links.json without mutating source files. Explore any file or replay.',
      action: 'Start Over',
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
  if (tourDismissed || !demoInView) {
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
  $('#counts').textContent =
    '7 files · ' + active + ' active links' + (pending ? ' · ' + pending + ' pending review' : '')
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
    item.dataset.rel = edge.rel
    item.dataset.path = other.path
    const head = element('span', 'rel')
    head.append(badge(other.path), other.path)
    if (edge.status === 'review') head.append(element('span', 'state', 'review'))
    const detail = element('span', 'relation')
    detail.append(out ? 'outgoing' : 'incoming', element('code', '', edge.rel))
    item.append(head, detail)
    item.title = other.label
    list.append(item)
  }
  if (!rows.length) list.append(element('p', '', 'This relation has been retired.'))
  if (visible(g, a.path).length > 1)
    list.append(element('p', 'others', 'Select any underlined span to jump.'))
  const stage = $('#stage')
  const notes = {
    base: [
      'From code definition to specs, tests, and callers',
      'amount has 3 incoming links (server.py, guide.md, notes.txt). Follow Step 1 to rename it, or click any file to explore.',
    ],
    renamed: [
      'Zero drift after renaming amount → order_amount',
      'Anchor ID ' +
        g.definition.slice(0, 10) +
        ' stayed intact via AST fingerprint matching. All 3 incoming links remain active with zero CI false positives.',
    ],
    changed: [
      'Drift detected — confirm the new span first',
      'The original sentence in guide.md changed. Review the proposed span ("Shipping is billed separately.") before deciding whether the relation still holds.',
    ],
    accepted: [
      'Span relocated — does the meaning still match?',
      'pricing.py still adds shipping, while the edited guide says shipping is billed separately. Retire this obsolete relation or update the code/spec.',
    ],
    retired: [
      'Relation retired without touching source files',
      'The screenshot link remains independent and pending review. Neither guide.md nor pricing.py was mutated.',
    ],
  }
  const [title, detail] = notes[mode],
    wrap = element('div')
  wrap.append(element('strong', '', title), element('p', '', detail))
  stage.replaceChildren(wrap)
  stage.classList.toggle('review', ['changed', 'accepted'].includes(mode))
  updateTour(g)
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
    tourDismissed = false
    showFile(el.dataset.file)
    $('#demo').scrollIntoView()
  }),
)
$('#tourAction')?.addEventListener('click', () => {
  const next = $('#tourAction').dataset.nextMode
  if (!next) return
  tourDismissed = false
  setMode(next)
  $('#tourAction')?.focus({ preventScroll: true })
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
    $('#copyStatus').textContent = 'Copied to clipboard.'
  } catch {
    const r = document.createRange()
    r.selectNodeContents($('#commands'))
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(r)
    $('#copyStatus').textContent = 'Press Ctrl/Cmd+C to copy the selected commands.'
  }
})
if (db) setMode('base')
