import { canvasFont, retinaThumbnail, withTextShadow, type VisualResolver } from "./atlas.ts"
import { element, emptyState, iconButton, mobileLayoutMedia } from "./dom-element.ts"
import { releaseOnRemove } from "./dom-lifecycle.ts"
import { createIcon } from "./icons.ts"
import { playEnter } from "./motion.ts"
import { createDialog } from "./dialog.ts"

/** 样式类型的名称与图标：样式列表、全部样式、检查器引用卡共用，同一类型处处同一图标。 */
const styleKinds: Record<string, { label: string; icon: string }> = {
  image: { label: "图片", icon: "image" },
  anim: { label: "动画", icon: "clapperboard" },
  text: { label: "文字", icon: "type" },
  sound: { label: "音效", icon: "volume-2" },
  empty: { label: "空", icon: "square-dashed" },
}

export const styleTypeOptions = [
  ["all", "全部"], ["image", "图片"], ["text", "文字"],
  ["anim", "动画"], ["sound", "音效"], ["empty", "空"],
] as const
export const styleUsageOptions = [
  ["all", "全部"], ["panel", "键盘背景"], ["key", "按键背景"], ["candidate", "候选栏"], ["foreground", "前景"],
] as const

/** Native color-only styles keep their own data and previews, but belong to the text category. */
export function styleCategory(kind: string): string {
  return kind === "color" ? "text" : kind
}

export function styleMatches(item: { kind: string; categories: Iterable<string>; search: string }, kind: string, usage: string, query: string): boolean {
  return (kind === "all" || styleCategory(item.kind) === kind)
    && (usage === "all" || [...item.categories].includes(usage))
    && item.search.toLowerCase().includes(query.trim().toLowerCase().replace(/^#/, ""))
}

export function styleFilterButtons(options: readonly (readonly [string, string])[], attribute: string, selected: string, change: (value: string) => void): HTMLElement {
  const group = element("div", "ui-style-filters")
  const kinds = attribute !== "libraryFilter"
  if (kinds) group.dataset.variant = "pill"
  group.setAttribute("role", "group")
  group.setAttribute("aria-label", kinds ? "按样式类型筛选" : "按当前布局用途筛选")
  for (const [value, label] of options) {
    if (kinds && value === "empty") continue
    const button = element("button", "ui-button")
    button.type = "button"
    button.dataset.variant = "quiet"
    button.dataset[attribute] = value
    button.setAttribute("aria-pressed", String(value === selected))
    button.textContent = label
    button.addEventListener("click", () => change(value))
    group.append(button)
  }
  group.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const buttons = [...group.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.click()
    buttons[next]?.focus()
  })
  return group
}

export async function textStyleSample(canvas: HTMLCanvasElement, resolver: VisualResolver, styleID: string, highlighted: boolean): Promise<void> {
  const text = resolver.resolveStyleText?.(styleID, highlighted)
  const sample = text?.text || "键设 Aa"
  const visual = text ?? resolver.resolveText(styleID, highlighted)
  await resolver.ready?.()
  const context = canvas.getContext("2d")
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = visual?.color ?? getComputedStyle(canvas).getPropertyValue("--text").trim()
  // 字号随预览块高度缩放：保留样式间的大小差别，又不会在宽卡片里撑满或在窄卡片里小到看不清。
  // 放不下时等比缩小字号，不用 fillText 的 maxWidth 把字形横向压扁。
  const size = Math.min(32, Math.max(16, visual?.fontSize ?? 24)) / 32 * canvas.height * 0.3
  context.font = canvasFont(size, visual)
  const fit = Math.min(1, (canvas.width * 0.85) / Math.max(1, context.measureText(sample).width))
  if (fit < 1) context.font = canvasFont(size * fit, visual)
  context.textAlign = "center"
  context.textBaseline = "middle"
  withTextShadow(context, visual, () => context.fillText(sample, canvas.width / 2, canvas.height / 2))
  canvas.setAttribute("aria-label", `${highlighted ? "按下" : "正常"}文字示例：${sample}`)
}

// 几千个样式时缩略图进入视口才绘制，打开列表不必一次画完；尺寸按实际布局取，卡片随窗口缩放后在可见时重画。
// 先量完这一批再统一绘制：边量边改画布尺寸，每张卡都会强制重排一次整个网格。
const pendingDraws = new WeakMap<Element, () => (() => void) | void>()
const drawing: { observer?: IntersectionObserver; resize?: ResizeObserver } = {}
function drawObserver(): IntersectionObserver {
  return drawing.observer ??= new IntersectionObserver((entries) => {
    const draws = entries.flatMap((entry) => {
      if (!entry.isIntersecting) return []
      drawing.observer?.unobserve(entry.target)
      return pendingDraws.get(entry.target)?.() ?? []
    })
    for (const draw of draws) draw()
  }, { rootMargin: "200px" })
}
function resizeObserver(): ResizeObserver {
  return drawing.resize ??= new ResizeObserver((entries) => {
    for (const entry of entries) if (entry.contentRect.width && entry.contentRect.height) drawObserver().observe(entry.target)
  })
}

/**
 * 画布按显示尺寸绘制，进入视口才画、尺寸变了再画。卡片移出文档后释放位图：WebKit 的 GC 不计入画布位图，
 * 检查器反复重建时旧位图会越积越多（被复用到新卡片里的画布还连着文档，不释放）。
 */
function lazyDraw(owner: Element, target: Element, canvases: HTMLCanvasElement[], draw: (canvas: HTMLCanvasElement, index: number) => void | Promise<void>): void {
  let drawnSize = ""
  pendingDraws.set(target, () => {
    const size = canvases.map(canvas => `${canvas.clientWidth}x${canvas.clientHeight}`).join()
    if (size === drawnSize) return
    drawnSize = size
    const sizes = canvases.map(canvas => [canvas.clientWidth || 160, canvas.clientHeight || 80] as const)
    return () => canvases.forEach((canvas, index) => {
      retinaThumbnail(canvas, ...sizes[index])
      void draw(canvas, index)
    })
  })
  drawObserver().observe(target)
  resizeObserver().observe(target)
  releaseOnRemove(owner, () => {
    drawObserver().unobserve(target)
    resizeObserver().unobserve(target)
    for (const canvas of canvases) if (!canvas.isConnected) canvas.width = canvas.height = 0
  })
}

function drawStyleStates(previews: HTMLElement, options: {
  stateLayout?: "single" | "joined"
  canvas?: (width: number, height: number) => HTMLCanvasElement
  draw?: (canvas: HTMLCanvasElement, highlighted: boolean) => void | Promise<void>
}): void {
  const merged = options.stateLayout === "single"
  const canvases = (merged ? [false] : [false, true]).map((highlighted) => {
    const state = element("span", "ui-style-state")
    state.dataset.state = highlighted ? "pressed" : "normal"
    const canvas = options.canvas?.(160, 80) ?? element("canvas")
    canvas.setAttribute("role", "img")
    canvas.setAttribute("aria-label", merged ? "正常与按下状态" : highlighted ? "按下状态" : "正常状态")
    state.append(canvas)
    previews.append(state)
    return canvas
  })
  if (options.draw) lazyDraw(previews, previews, canvases, (canvas, index) => options.draw?.(canvas, Boolean(index)))
}

export function textStylePreview(resolver: VisualResolver, id: string): HTMLElement {
  const previews = element("div", "ui-style-preview")
  previews.dataset.variant = "joined"
  previews.setAttribute("role", "group")
  previews.setAttribute("aria-label", "文字预览")
  drawStyleStates(previews, { draw: (canvas, highlighted) => textStyleSample(canvas, resolver, id, highlighted) })
  return previews
}

/** 类型标识只放图标，类型名在悬停提示与无障碍名称里。 */
export function styleKindIcon(kind: string, label = styleKinds[styleCategory(kind)]?.label ?? kind, icon = styleKinds[styleCategory(kind)]?.icon ?? "square-dashed"): HTMLElement {
  const badge = element("span", "ui-style-card-kind")
  badge.dataset.styleKind = kind
  badge.title = label
  badge.setAttribute("role", "img")
  badge.setAttribute("aria-label", label)
  badge.append(createIcon(icon, 14))
  return badge
}

function cardMeta(note?: string, icon?: HTMLElement): HTMLElement | undefined {
  if (!note && !icon) return
  const meta = element("span", "ui-list-item-meta")
  if (note) meta.append(Object.assign(element("small"), { textContent: note }))
  if (icon) meta.append(icon)
  return meta
}

/** 列表卡片的键盘：Space 选中，Enter 选中并执行主动作（同双击）。 */
function bindCardKeys(card: HTMLElement): void {
  card.addEventListener("keydown", event => {
    if (event.target !== card) return
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault()
      card.click()
      if (event.key === "Enter") card.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    }
  })
}

/**
 * Both windows share this card structure (role=option in a listbox). Visual styles show normal and pressed
 * states; animation previews use the same thumbnail player and styling in each window.
 */
export function styleCard(options: {
  id: string; label: string; kind: string; kindLabel?: string; kindIcon?: string
  info?: string
  variant?: "animation"
  animationPreview?: boolean
  stateLayout?: "single" | "joined"
  draw?: (canvas: HTMLCanvasElement, highlighted: boolean) => void | Promise<void>
  animation?: () => HTMLElement[] | Promise<HTMLElement[]>
  summary?: string
  sound?: () => HTMLElement
  canvas?: (width: number, height: number) => HTMLCanvasElement
  note?: string
}, existing?: HTMLElement): HTMLElement {
  const card = existing ?? element("div", "ui-style-card")
  card.replaceChildren()
  card.tabIndex = 0
  card.setAttribute("role", "option")
  card.setAttribute("aria-selected", "false")
  card.title = [options.label, options.info].filter(Boolean).join(" · ")
  card.dataset.styleKind = options.kind
  card.dataset.styleId = options.id
  if (options.variant) card.dataset.variant = options.variant
  else delete card.dataset.variant
  const animation = options.variant === "animation"
  const primaryInfo = animation ? options.info : undefined
  const heading = element("span", "ui-style-card-heading")
  const label = element("strong")
  label.textContent = primaryInfo || options.label
  heading.append(label)
  const icon = styleKindIcon(options.kind, options.kindLabel, options.kindIcon)
  if (!animation) heading.append(icon)
  if (!existing) bindCardKeys(card)
  const previews = element("span", "ui-style-preview")
  if (options.kind === "anim" || options.animationPreview) {
    previews.dataset.variant = "animation"
    previews.title = options.summary || "未设置"
    previews.setAttribute("aria-label", previews.title)
    pendingDraws.set(previews, () => {
      if (card.isConnected) void Promise.resolve(options.animation?.() ?? []).then(players => {
        if (previews.isConnected) previews.append(...players)
      })
    })
    drawObserver().observe(previews)
    releaseOnRemove(previews, () => drawObserver().unobserve(previews))
  } else if (options.kind === "empty") {
    previews.title = "暂无样式属性"
    previews.setAttribute("aria-label", previews.title)
  } else if (options.kind !== "sound") {
    if (options.stateLayout) previews.dataset.variant = options.stateLayout
    pendingDraws.set(previews, () => drawStyleStates(previews, options))
    drawObserver().observe(previews)
    releaseOnRemove(card, () => drawObserver().unobserve(previews))
  }
  const caption = element("span", "ui-style-card-caption")
  caption.append(heading)
  const subtitle = primaryInfo ? options.label : options.info
  if (subtitle) {
    const info = element("span", "ui-style-card-info")
    info.textContent = subtitle
    ;(primaryInfo ? heading : caption).append(info)
  }
  const sample = options.sound?.()
  if (options.kind === "sound" && sample) {
    sample.dataset.variant = "card"
    icon.remove()
    sample.querySelector(".ui-style-sound-info")?.prepend(caption)
    previews.setAttribute("aria-hidden", "true")
    card.append(previews, sample)
  } else {
    card.append(caption, previews)
    if (sample) heading.append(sample)
  }
  const meta = cardMeta(options.note, animation ? icon : undefined)
  if (meta) (options.kind === "sound" && sample ? heading : card).append(meta)
  return card
}

/** 样式引用卡右侧的移除条：悬停卡片时半透明出现，悬停自身时加宽变红。 */
function removeStrip(label: string, run: () => void): HTMLButtonElement {
  const button = iconButton("trash-2", label, event => {
    // 移除后 label 中的控件会重建，阻止默认点击转发给新的添加按钮。
    event.preventDefault()
    event.stopPropagation()
    run()
  })
  button.className = "ui-style-remove"
  return button
}

/** 网格末尾新建样式的虚线卡：只放 plus 图标。 */
export function styleAddCard(onAdd: () => void, label = "新建样式"): HTMLButtonElement {
  const card = iconButton("plus", label, onAdd)
  card.className = "ui-style-add"
  card.replaceChildren(createIcon("plus", 20))
  playEnter(card)
  return card
}

export type StyleReferenceState = {
  label: string
  /** Draws the state at the canvas's display size; omit for `content`. */
  draw?(canvas: HTMLCanvasElement): void | Promise<void>
  /** An animation thumbnail, a sound sample or a status text instead of a canvas. */
  content?: Element | string
  /** `edit` is a Command/Ctrl click: go to the referenced style or animation. */
  onClick?(edit: boolean): void
  editLabel?: string
  /** Editable filename or label rendered directly below this state's preview (stacked card layout). */
  caption?: HTMLInputElement
}

/** 引用字段标题右侧的添加入口，选择后才写入配置。 */
export function styleReferenceAddButton(label: string, run: () => void, disabled = false): HTMLButtonElement {
  const add = iconButton("plus", label, run)
  add.classList.add("ui-style-ref-append")
  add.dataset.size = "sm"
  add.disabled = disabled
  return add
}

type StyleReferenceAction = { label: string; run(): void }

function openStyleReferencePreview(card: HTMLElement, states: HTMLElement, title: string, detail: string, actions: StyleReferenceAction[], sync: () => void): void {
  const { dialog, subtitleEl, body, focusDefault } = createDialog({
    title,
    subtitle: detail || undefined,
    variant: "style-reference",
    mobileSheet: true,
    bodyLayout: "stack",
    footer: false,
  })
  if (subtitleEl) subtitleEl.className = "ui-field-note"
  const preview = element("div", "ui-style-ref")
  preview.dataset.variant = card.dataset.variant === "sound" ? "sound" : "preview"
  body.append(preview)
  actions.forEach(({ label }, index) => {
    const button = Object.assign(element("button", "ui-button"), { type: "submit", textContent: label, value: String(index) })
    if (index === 0) button.dataset.variant = "primary"
    body.append(button)
  })
  const next = states.nextSibling
  const labels = states.dataset.variant === "joined" ? [...states.querySelectorAll<HTMLElement>(".ui-style-state")].map(state => {
    const label = element("span", "ui-style-state-label")
    label.textContent = state.dataset.state === "pressed" ? "按下" : "正常"
    state.append(label)
    return label
  }) : []
  dialog.addEventListener("close", () => {
    states.querySelector<HTMLButtonElement>('.ui-style-sound[data-playing="true"] button')?.click()
    labels.forEach(label => label.remove())
    card.insertBefore(states, next?.parentNode === card ? next : null)
    sync()
    if (card.isConnected && /^\d+$/.test(dialog.returnValue)) actions[Number(dialog.returnValue)]?.run()
  }, { once: true })
  document.body.append(dialog)
  // Move the live preview so animation, canvas drawing and the sound player keep their listeners.
  preview.append(states)
  sync()
  dialog.showModal()
  ;(body.querySelector<HTMLButtonElement>('button[data-variant="primary"]') ?? body.querySelector<HTMLButtonElement>("button"))?.focus({ preventScroll: true })
    || focusDefault()
}

/**
 * 检查器里的样式引用卡（.ui-style-ref，DESIGN.md §10）：左侧可直接输入的编号与类型图标，右侧并排的状态预览
 * 或单格内容。未配置时从字段标题添加；每张已绑定的卡都可移除。
 */
const mobileLayoutQuery = typeof matchMedia === "function" ? matchMedia(mobileLayoutMedia) : { matches: false, addEventListener() {}, removeEventListener() {} }

export function styleReferenceCard(options: {
  /** The editable number; Sogou cards have one file name per state. */
  name: HTMLInputElement | HTMLInputElement[]
  kind?: HTMLElement
  reference?: { label: string; run(edit: boolean): void }
  states: StyleReferenceState[]
  remove?: StyleReferenceAction
  previewActions?: StyleReferenceAction[]
  disabled?: boolean
  layout?: "stacked"
  /** Optional caption row host where `meta` is placed inline (e.g. SSF section reference). */
  metaHost?: HTMLElement | null
}): HTMLElement {
  const card = element("div", "ui-style-ref")
  const meta = element("span", "ui-style-ref-meta")
  for (const name of [options.name].flat()) {
    name.classList.add("ui-style-ref-number")
    meta.append(name)
  }
  if (options.reference && !options.disabled) {
    const { label, run } = options.reference
    const activate = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      run(event.metaKey || event.ctrlKey)
    }
    const button = iconButton("layers", label, activate)
    button.className = "ui-style-ref-action"
    if (options.kind) button.replaceChildren(options.kind)
    meta.append(button)
    meta.addEventListener("click", event => { if (event.target === meta) activate(event) })
  } else if (options.kind) meta.append(options.kind)
  const states = element("span", "ui-style-ref-states")
  const stateActions: HTMLElement[] = []
  const action = (item: HTMLElement, run: ((edit: boolean) => void) | undefined) => {
    if (!run || options.disabled) return
    stateActions.push(item)
    item.addEventListener("click", event => {
      if (mobileLayoutQuery.matches || states.parentElement !== card) return
      event.preventDefault()
      run(event.metaKey || event.ctrlKey)
    })
    item.addEventListener("keydown", event => {
      if (mobileLayoutQuery.matches || states.parentElement !== card || event.target !== item || (event.key !== "Enter" && event.key !== " ")) return
      event.preventDefault()
      run(event.metaKey || event.ctrlKey)
    })
  }
  const canvases: HTMLCanvasElement[] = []
  const draws: Array<(canvas: HTMLCanvasElement) => void | Promise<void>> = []
  const stacked = options.layout === "stacked" || options.states.some(state => Boolean(state.caption))
  const captions = stacked ? element("span", "ui-style-ref-captions") : undefined
  for (const [index, item] of options.states.entries()) {
    const state = element("span", "ui-style-state")
    state.dataset.state = options.states.length === 1 ? "single" : index ? "pressed" : "normal"
    state.title = item.label
    state.setAttribute("aria-label", item.label)
    if (item.draw) {
      const canvas = element("canvas")
      canvas.setAttribute("aria-hidden", "true")
      state.append(canvas)
      canvases.push(canvas)
      draws.push(item.draw)
    } else if (item.content) state.append(item.content)
    action(state, item.onClick)
    if (item.editLabel && item.onClick && !options.disabled) {
      const slot = element("span", "ui-style-state-slot")
      const edit = iconButton("pencil-line", item.editLabel, () => item.onClick?.(true))
      edit.dataset.size = "sm"
      slot.append(state, edit)
      states.append(slot)
    } else states.append(state)
    if (captions) {
      const cell = element("span", "ui-style-ref-caption")
      if (item.caption) cell.append(item.caption)
      captions.append(cell)
    }
  }
  if (options.states.length === 1) states.dataset.variant = "single"
  else if (options.states.length === 2 && canvases.length === 2) {
    states.dataset.variant = "joined"
    states.classList.add("ui-checker")
  }
  if (canvases.length) lazyDraw(card, states, canvases, (canvas, index) => draws[index](canvas))
  const soundInfo = options.states.length === 1 && states.querySelector(".ui-style-sound-info")
  if (soundInfo) {
    card.dataset.variant = "sound"
    states.querySelector<HTMLElement>(".ui-style-sound")!.dataset.variant = "card"
    // 名称仍可直接编辑，点击输入区不打开资源选择器。
    meta.addEventListener("click", event => event.stopPropagation())
    soundInfo.prepend(meta)
    card.append(states)
  } else if (stacked) {
    card.dataset.variant = "stacked"
    if (options.metaHost && meta.childElementCount) {
      meta.dataset.variant = "inline"
      options.metaHost.append(meta)
    }
    card.append(states, captions!)
  } else card.append(meta, states)
  if (options.remove && !options.disabled) {
    card.append(soundInfo ? iconButton("trash-2", options.remove.label, event => {
      event.preventDefault()
      event.stopPropagation()
      options.remove!.run()
    }) : removeStrip(options.remove.label, options.remove.run))
  }
  const trigger = element("button", "ui-style-ref-open")
  trigger.type = "button"
  trigger.setAttribute("aria-haspopup", "dialog")
  const kind = soundInfo ? "sound" : styleCategory(options.kind?.dataset.styleKind ?? "")
  const title = kind !== "empty" && styleKinds[kind] ? `${styleKinds[kind].label}样式` : "样式预览"
  const captionInputs = options.states.flatMap(state => state.caption ? [state.caption] : [])
  const detail = () => ([...[options.name].flat(), ...captionInputs]).map(input => input.value.trim() || input.placeholder).filter(Boolean).join(" / ")
  const fallback = options.states.find(state => state.onClick)
  const actions = options.disabled ? [] : options.previewActions ?? (options.reference
    ? [{ label: options.reference.label, run: () => options.reference!.run(false) }]
    : fallback ? [{ label: fallback.label, run: () => fallback.onClick?.(false) }] : [])
  card.append(trigger)
  const sync = () => {
    const mobile = mobileLayoutQuery.matches
    card.toggleAttribute("data-whole-card", mobile)
    trigger.hidden = !mobile
    trigger.setAttribute("aria-label", [title, detail()].filter(Boolean).join("："))
    meta.inert = mobile
    states.inert = mobile && states.parentElement === card
    if (captions) {
      captions.inert = mobile
      captions.setAttribute("aria-hidden", String(mobile))
    }
    meta.setAttribute("aria-hidden", String(mobile))
    states.setAttribute("aria-hidden", String(states.inert))
    for (const item of stateActions) {
      if (mobile || states.parentElement !== card) { item.removeAttribute("role"); item.removeAttribute("tabindex") }
      else { item.setAttribute("role", "button"); item.tabIndex = 0 }
    }
  }
  trigger.addEventListener("click", () => openStyleReferencePreview(card, states, title, detail(), actions, sync))
  sync()
  mobileLayoutQuery.addEventListener("change", sync)
  releaseOnRemove(trigger, () => mobileLayoutQuery.removeEventListener("change", sync))
  return card
}

/** 图片资源卡片（.ui-image-card）：侧栏图片列表与「全部图片」共用。 */
export function imageResourceCard(options: { path: string; src?: string; load?: () => Promise<string | undefined>; til?: boolean; slices?: number }): HTMLElement {
  const card = element("div", "ui-image-card")
  card.tabIndex = 0
  card.setAttribute("role", "option")
  card.setAttribute("aria-selected", "false")
  card.dataset.path = options.path
  card.title = options.path
  const image = element("img")
  image.alt = ""
  image.loading = "lazy"
  image.decoding = "async"
  const preview = element("span", "ui-image-card-preview")
  preview.setAttribute("aria-busy", String(Boolean(options.src)))
  const fail = () => {
    preview.setAttribute("aria-busy", "false")
    preview.title = "无法预览此图片"
    preview.setAttribute("aria-label", preview.title)
    if (!preview.querySelector(".ui-empty")) preview.append(emptyState("image-off"))
    image.hidden = true
  }
  if (options.load) {
    pendingDraws.set(preview, () => {
      if (!card.isConnected) return
      preview.setAttribute("aria-busy", "true")
      void options.load?.().then(src => {
        if (!card.isConnected) return
        if (src) image.src = src
        else fail()
      }).catch(fail)
    })
    drawObserver().observe(preview)
    releaseOnRemove(card, () => drawObserver().unobserve(preview))
  }
  const size = element("span", "ui-image-card-size")
  size.hidden = true
  preview.append(image, size)
  image.addEventListener("load", () => {
    preview.setAttribute("aria-busy", "false")
    size.textContent = `${image.naturalWidth} × ${image.naturalHeight}`
    size.hidden = false
  })
  image.addEventListener("error", fail)
  if (options.src) image.src = options.src
  else if (!options.load) fail()
  const caption = element("span", "ui-image-card-caption")
  const name = element("strong")
  name.textContent = options.path.split("/").pop() ?? options.path
  caption.append(name)
  if (options.til || options.slices) {
    const til = element("span", "ui-image-card-til")
    til.title = options.slices ? `${options.slices} 个切片` : "有切片"
    til.setAttribute("aria-label", til.title)
    til.append(createIcon("grid-2x2"))
    caption.append(til)
  }
  card.append(preview, caption)
  bindCardKeys(card)
  return card
}

/** 唯一的音效试听外观；播放由调用方注入（主窗口直接播放，弹窗发消息给主窗口），没有 play 时按钮禁用。 */
export function soundStyleSample(filename: string | undefined, play?: (sample: HTMLElement) => void): HTMLElement {
  const root = element("div", "ui-style-sound")
  root.title = filename ?? "未设置"
  const button = iconButton("play", "试听")
  button.disabled = !play
  button.addEventListener("click", event => {
    event.stopPropagation()
    play?.(root)
  })
  const info = element("span", "ui-style-sound-info")
  const name = element("strong")
  name.textContent = filename ?? "未设置"
  const meta = element("small")
  meta.textContent = filename && !play ? "文件缺失" : ""
  info.append(name, meta)
  root.append(button, info)
  return root
}

/** 试听中切到停止图标；出错时把原因写在文件名下面。 */
export function setSoundSamplePlaying(sample: HTMLElement, playing: boolean, error = ""): void {
  const button = sample.querySelector<HTMLButtonElement>(".ui-icon-button")
  button?.replaceChildren(createIcon(playing ? "square" : "play", 14))
  button?.setAttribute("aria-label", playing ? "停止试听" : "试听")
  if (button) button.title = button.getAttribute("aria-label")!
  sample.dataset.playing = String(playing)
  const meta = sample.querySelector("small")
  if (meta && error) meta.textContent = error
}
