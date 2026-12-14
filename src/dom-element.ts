import { createIcon } from "./icons.ts"
import { cssTimeMs, initDisclosureReveal } from "./motion.ts"

export const mobileLayoutMedia = "(max-width: 760px), (max-width: 950px) and (max-height: 600px)"
export const mobilePortraitMedia = "(max-width: 760px) and (orientation: portrait)"

/** `document.createElement` with an optional class, for inspector rows built at run time. */
export function element<K extends keyof HTMLElementTagNameMap>(name: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(name)
  if (className) node.className = className
  return node
}

/** A square `.ui-icon-button` (DESIGN.md §9): the label is both its accessible name and its tooltip. */
export function iconButton(icon: string, label: string, onClick?: (event: MouseEvent) => void): HTMLButtonElement {
  const button = element("button", "ui-icon-button")
  button.type = "button"
  button.title = label
  button.setAttribute("aria-label", label)
  button.append(createIcon(icon, 14))
  if (onClick) button.addEventListener("click", onClick)
  return button
}

/** `.ui-empty`：居中的大图标，可选一行短字；能只放图标就只放图标。 */
export function emptyState(icon: string, text?: string): HTMLElement {
  const root = element("div", "ui-empty")
  root.append(createIcon(icon, 20))
  if (text) root.append(Object.assign(element("p"), { textContent: text }))
  return root
}

/**
 * `.ui-pane-header`：返回 + 标题 + 数量角标 + 尾部操作。返回按钮的名字固定为「返回」，去处写在悬停提示里。
 * 之后要改标题或数量时，改返回元素里的 `h2` 与 `.ui-badge`。
 */
export function paneHeader(options: { back?: { to: string; run(): void }; title: string; count?: string; actions?: HTMLElement[] }): HTMLElement {
  const header = element("header", "ui-pane-header")
  if (options.back) {
    const back = iconButton("arrow-left", "返回", options.back.run)
    back.title = `返回${options.back.to}`
    header.append(back)
  }
  const title = element("h2")
  title.textContent = options.title
  const count = element("span", "ui-badge")
  count.dataset.variant = "pill"
  count.textContent = options.count ?? ""
  count.hidden = !options.count
  header.append(title, count)
  if (options.actions?.length) {
    const actions = element("div", "ui-pane-header-actions")
    actions.append(...options.actions)
    header.append(actions)
  }
  return header
}

/**
 * `.ui-search`：放大镜前缀，有内容时尾部出现清除按钮。Esc 先清除内容；内容为空时失焦并把 Esc 交给外层
 * （例如关闭对话框）。取输入框用返回元素的 `querySelector("input")`。
 * 传入 `input` 时接管 HTML 里已写好的 `label.ui-input.ui-search`（含放大镜前缀），只补清除按钮与键盘行为。
 */
export function searchField(options: { label: string; onInput(query: string): void; input?: HTMLInputElement }): HTMLLabelElement {
  const input = options.input ?? element("input")
  let root = input.closest("label")
  if (!root) {
    root = element("label", "ui-input ui-search")
    const affix = element("span", "ui-input-affix")
    affix.append(createIcon("search", 14))
    root.append(affix, input)
  }
  input.type = "text"
  input.placeholder = "搜索"
  input.autocomplete = "off"
  input.spellcheck = false
  input.setAttribute("role", "searchbox")
  input.setAttribute("aria-label", options.label)
  const update = () => {
    clear.hidden = !input.value
    options.onInput(input.value.trim())
  }
  const clear = iconButton("x", "清除", () => {
    input.focus()
    input.value = ""
    update()
  })
  clear.dataset.size = "sm"
  clear.hidden = true
  input.addEventListener("input", update)
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return
    if (!input.value) {
      input.blur()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    input.value = ""
    update()
  })
  root.append(clear)
  return root
}

type ToolbarAction = { label: string; run(): void; disabled?: boolean; title?: string }

/** `.ui-list-toolbar`：列表的新建 / 复制 / 删除。新建有多个种类时传入现成的下拉（带 plus 前缀）。 */
export function listToolbar(actions: { create?: ToolbarAction | HTMLElement; duplicate?: ToolbarAction; remove?: ToolbarAction }): HTMLElement {
  const bar = element("div", "ui-list-toolbar")
  for (const [icon, action] of [["plus", actions.create], ["copy", actions.duplicate], ["trash-2", actions.remove]] as const) {
    if (!action) continue
    if (action instanceof HTMLElement) {
      bar.append(action)
      continue
    }
    const button = iconButton(icon, action.label, action.run)
    button.dataset.listAction = icon === "copy" ? "duplicate" : icon === "trash-2" ? "remove" : "create"
    button.disabled = Boolean(action.disabled)
    if (action.title) button.title = action.title
    bar.append(button)
  }
  return bar
}

const listActionBars = new WeakMap<HTMLElement, HTMLElement>()

/**
 * 列表获得焦点时 Delete 点工具条的删除（`[data-list-action="remove"]`），⌘/Ctrl D 点复制；
 * 工具条内被禁用或隐藏的动作不会执行。工具条每次重建时重复调用即可，监听只挂一次。
 */
export function bindListActionKeys(list: HTMLElement, bar: HTMLElement): void {
  const bound = listActionBars.has(list)
  listActionBars.set(list, bar)
  if (bound) return
  list.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || (event.target as Element).closest("input, textarea, select, [contenteditable]")) return
    const mod = event.metaKey || event.ctrlKey
    if (!mod && event.key === "Backspace") { event.preventDefault(); return }
    const action = !mod && event.key === "Delete" ? "remove"
      : mod && !event.shiftKey && event.key.toLowerCase() === "d" ? "duplicate" : undefined
    const bar = listActionBars.get(list)
    const button = action && bar && [...bar.querySelectorAll<HTMLButtonElement>(`[data-list-action="${action}"]`)]
      .find(button => !bar.contains(button.closest("[hidden]")))
    if (!button) return
    event.preventDefault()
    if (!button.disabled && !event.repeat) button.click()
  })
}

export function usesAppleShortcuts(): boolean {
  return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
}

/** 快捷键按平台写 ⌘ 或 Ctrl：`shortcutLabel("Z", true)` → ⇧⌘Z / Ctrl Shift Z；非字母键之间留空格（⌘ 单击）。 */
export function shortcutLabel(key: string, shift = false): string {
  if (!usesAppleShortcuts()) return ["Ctrl", shift && "Shift", key].filter(Boolean).join(" ")
  return `${shift ? "⇧" : ""}⌘${/^[!-~]+$/.test(key) ? "" : " "}${key}`
}

/** HTML 里写 `data-shortcut="F"`（或 `shift+Z`、`单击`）：kbd 填快捷键，其余元素在 title 后补「（快捷键）」。 */
export function hydrateShortcuts(root: ParentNode = document): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-shortcut]"))) {
    const [key, shift] = (el.dataset.shortcut ?? "").split("+").reverse()
    const label = shortcutLabel(key ?? "", shift === "shift")
    if (el.tagName === "KBD") el.textContent = label
    else el.title = `${el.title}（${label}）`
    delete el.dataset.shortcut
  }
}

/**
 * 列表框 / 网格（role=listbox，子项 role=option + aria-selected）的方向键、Home、End。
 * 网格里上下键按列数跳行；选中项不变时什么也不做。
 */
export function bindListboxKeys(list: HTMLElement, onSelect: (option: HTMLElement, event: KeyboardEvent) => void,
  windowed?: () => { length: number; current: number; columns: number; at(index: number): HTMLElement | undefined } | undefined): void {
  list.addEventListener("keydown", (event) => {
    // 嵌套的列表框（例如资源网格里的音效列表）已经处理过这次按键。
    if (event.defaultPrevented) return
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    const orientation = list.getAttribute("aria-orientation")
    if (orientation === "horizontal" && ["ArrowDown", "ArrowUp"].includes(event.key)) return
    const model = windowed?.()
    const options = model ? [] : [...list.querySelectorAll<HTMLElement>('[role="option"]')].filter(option => !option.hidden)
    const length = model?.length ?? options.length
    if (!length) return
    const focused = options.indexOf(document.activeElement as HTMLElement)
    const index = model?.current ?? (focused >= 0 ? focused : options.findIndex(option => option.getAttribute("aria-selected") === "true"))
    let columns = model?.columns ?? 1
    if (!model && !orientation && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const top = options[0]!.offsetTop
      const rowEnd = options.findIndex((option) => option.offsetTop !== top)
      columns = rowEnd < 0 ? options.length : rowEnd || 1
    }
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns } as Record<string, number>)[event.key]
    const next = step !== undefined ? (index < 0 ? 0 : index + step)
      : event.key === "Home" ? 0 : event.key === "End" ? length - 1 : undefined
    if (next === undefined) return
    event.preventDefault()
    const target = Math.max(0, Math.min(length - 1, next))
    const option = model ? model.at(target) : options[target]
    if (!option) return
    if (model) option.scrollIntoView({ block: "nearest" })
    if (option.getAttribute("aria-selected") !== "true" || list.getAttribute("aria-multiselectable") === "true") onSelect(option, event)
  })
}

/** 菜单用方向键移动；Esc 留在触发处，Tab 从触发处继续原生焦点顺序。 */
export function bindMenuKeys(menu: HTMLDetailsElement, trigger: HTMLElement = menu.querySelector("summary")!): void {
  menu.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return
    if (menu.open && (event.key === "Escape" || event.key === "Tab" && (event.target !== trigger || event.shiftKey))) {
      if (event.key === "Escape") event.preventDefault() // 不让原生 dialog 同时响应 cancel。
      event.stopPropagation()
      if (menu.popover) menu.hidePopover()
      else menu.open = false
      trigger.focus()
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    menu.open = true
    const items = [...menu.querySelectorAll<HTMLButtonElement>(":scope > :not(summary) button:not(:disabled)")]
      .filter(item => item.getClientRects().length > 0)
    if (!items.length) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === "Home" ? 0 : event.key === "End" || event.key === "ArrowUp" && index < 0 ? items.length - 1
      : index + (event.key === "ArrowDown" ? 1 : -1)
    event.preventDefault()
    items[(next + items.length) % items.length]!.focus()
  })
}

/** 打开文件选择框并等待用户选择或取消；无论结果如何都会移除临时节点。 */
export function pickFiles(options: { accept?: string; multiple?: boolean; directory?: boolean; host?: HTMLElement } = {}): Promise<File[]> {
  return new Promise(resolve => {
    const input = element("input")
    input.type = "file"
    input.hidden = true
    if (options.accept) input.accept = options.accept
    if (options.multiple) input.multiple = true
    if (options.directory) input.setAttribute("webkitdirectory", "")
    let settled = false
    const finish = (files: File[]) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(files)
    }
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])))
    input.addEventListener("cancel", () => finish([]))
    ;(options.host ?? document.body).append(input)
    input.click()
  })
}

/** `<span class="ui-input ui-select"><select>…</select></span>`（DESIGN.md §9.1）。 */
export function selectControl(
  options: ReadonlyArray<readonly [value: string, label: string]>,
  config: { label?: string; id?: string; value?: string; disabled?: boolean; className?: string; onChange?(value: string): void } = {},
): { root: HTMLSpanElement; select: HTMLSelectElement } {
  const root = element("span", config.className ? `ui-input ui-select ${config.className}` : "ui-input ui-select")
  const select = element("select")
  if (config.id) select.id = config.id
  if (config.label) select.setAttribute("aria-label", config.label)
  if (config.disabled !== undefined) select.disabled = config.disabled
  select.append(...options.map(([value, label]) => new Option(label, value)))
  if (config.value !== undefined) select.value = config.value
  if (config.onChange) select.addEventListener("change", () => config.onChange!(select.value))
  root.append(select)
  return { root, select }
}

/** 带可选 14px 图标与统一 variant / size 的 `.ui-button`。 */
export function actionButton(
  label: string,
  options: { icon?: string; size?: "sm" | "lg"; variant?: "primary" | "quiet" | "danger"; type?: "button" | "submit"; disabled?: boolean; className?: string; onClick?(event: MouseEvent): void } = {},
): HTMLButtonElement {
  const button = element("button", options.className ? `ui-button ${options.className}` : "ui-button")
  button.type = options.type ?? "button"
  if (options.size) button.dataset.size = options.size
  if (options.variant) button.dataset.variant = options.variant
  if (options.disabled !== undefined) button.disabled = options.disabled
  if (options.icon) button.append(createIcon(options.icon, 14), label)
  else button.textContent = label
  if (options.onClick) button.addEventListener("click", options.onClick)
  return button
}

/** `.ui-segmented` 分段按钮组，统一 `role="group"`、`aria-label` 与 `aria-pressed`。 */
export function segmentedControl(
  items: ReadonlyArray<{ value: string; label: string; icon?: string; disabled?: boolean; title?: string }>,
  config: { label: string; value?: string; variant?: "icon" | "actions"; size?: "sm" | "lg"; fill?: boolean; className?: string; onSelect?(value: string, button: HTMLButtonElement): void },
): HTMLElement {
  const group = element("div", config.className ? `ui-segmented ${config.className}` : "ui-segmented")
  group.setAttribute("role", "group")
  group.setAttribute("aria-label", config.label)
  if (config.variant) group.dataset.variant = config.variant
  if (config.size) group.dataset.size = config.size
  if (config.fill) group.dataset.fill = ""
  const buttons = items.map(item => {
    const button = element("button")
    button.type = "button"
    button.dataset.segmentValue = item.value
    if (config.variant !== "actions") button.setAttribute("aria-pressed", String(item.value === config.value))
    if (item.disabled) button.disabled = true
    if (config.variant === "icon" && item.icon) {
      button.setAttribute("aria-label", item.label)
      button.title = item.title ?? item.label
      button.append(createIcon(item.icon, 14))
    } else if (item.icon) {
      button.append(createIcon(item.icon, 14), item.label)
      if (item.title) button.title = item.title
    } else {
      button.textContent = item.label
      if (item.title) button.title = item.title
    }
    button.addEventListener("click", () => {
      if (config.variant !== "actions") {
        for (const sibling of buttons) sibling.setAttribute("aria-pressed", String(sibling === button))
      }
      config.onSelect?.(item.value, button)
    })
    group.append(button)
    return button
  })
  return group
}

/** `.ui-disclosure` 折叠区块，统一 `summary.ui-button`、箭头图标与 `initDisclosureReveal`。 */
export function disclosure(
  title: string,
  content: HTMLElement | HTMLElement[],
  options: { open?: boolean; size?: "sm" | "lg" } = {},
): HTMLDetailsElement {
  const details = element("details", "ui-disclosure")
  if (options.open) details.open = true
  const summary = element("summary", "ui-button")
  summary.dataset.variant = "quiet"
  if (options.size) summary.dataset.size = options.size
  summary.append(createIcon("chevron-right", 14), title)
  details.append(summary, ...[content].flat())
  initDisclosureReveal(details)
  return details
}

/** 下拉菜单统一键盘（`bindMenuKeys`）、点击菜单项收起与外部点击收起。 */
export function bindDropdownMenu(menu: HTMLDetailsElement, trigger?: HTMLElement): void {
  bindMenuKeys(menu, trigger)
  menu.addEventListener("click", (event) => {
    if ((event.target as Element).closest("button")) menu.open = false
  })
  document.addEventListener("pointerdown", (event) => {
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false
  })
}

/** 列表项的统一双击 / Enter 主动作激活。 */
export function bindOptionActivation(option: HTMLElement, onActivate: (option: HTMLElement) => void, includeEnter = true): void {
  option.addEventListener("dblclick", () => onActivate(option))
  if (includeEnter) {
    option.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); onActivate(option) }
    })
  }
}

/** 横向按钮组（筛选条 / 分段开关）的左右方向键、Home/End 切换并聚焦。 */
export function bindHorizontalButtonKeys(container: HTMLElement, selector: string): void {
  container.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(selector)]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.click()
    buttons[next]?.focus()
  })
}

/** 容器内目标元素的长按识别（读取 `--long-press-delay`，位移超 8px 取消，可抑制松手后的 click）。 */
export function bindLongPress<T extends HTMLElement>(container: HTMLElement, options: {
  target: (event: Event) => T | null
  capture?: boolean; touchOnly?: boolean; onCancelOnDrag?: boolean
  canStart?: () => boolean; canTrigger?: (target: T) => boolean
  onTrigger: (target: T, event: PointerEvent) => void
}): { stop(): void; consumeHeld(target: T, detail: number): boolean; isActive(target: T): boolean } {
  const { target: findTarget, capture = false, touchOnly = false, canStart, canTrigger, onTrigger, onCancelOnDrag = false } = options
  let press: { id: number; x: number; y: number; timer: number } | undefined, held: T | undefined
  const stop = () => { if (press) clearTimeout(press.timer); press = undefined }
  container.addEventListener("pointerdown", event => {
    if ((touchOnly && event.pointerType !== "touch") || event.button !== 0 || !event.isPrimary || canStart?.() === false) return
    const target = findTarget(event)
    if (!target) return
    stop(); held = undefined
    const delay = cssTimeMs(getComputedStyle(container).getPropertyValue("--long-press-delay"))
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
      if (target.isConnected && canTrigger?.(target) !== false) { held = target; onTrigger(target, event) }
    }, delay) }
  }, capture)
  container.addEventListener("pointermove", event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) stop()
  }, capture)
  for (const name of ["pointerup", "pointercancel", "pointerleave"] as const) container.addEventListener(name, stop, capture)
  // 长按菜单可能覆盖原触点，松手时浏览器合成的点击会误触菜单项。
  container.addEventListener("touchend", event => {
    if (held?.contains(event.target as Node) && event.cancelable) event.preventDefault()
  }, { capture, passive: false })
  if (onCancelOnDrag) container.addEventListener("dragstart", event => { event.preventDefault(); stop() })
  return {
    stop,
    consumeHeld: (target, detail) => held === target && Boolean(detail) ? (held = undefined, true) : false,
    isActive: target => Boolean(press || held === target),
  }
}
