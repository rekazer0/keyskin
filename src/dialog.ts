import { bindListboxKeys, element, emptyState, iconButton, searchField } from "./dom-element.ts"
import { closeDialog } from "./motion.ts"

/**
 * `.ui-dialog` 的统一行为（DESIGN.md §7）：头部加退出入口，Esc / 点遮罩 / 返回或关闭都走 cancel（默认以 "cancel" 关闭）；
 * 表单提交（method=dialog）以提交按钮的 value 播放退出动效后关闭。表单自己的 submit 处理先 preventDefault 时不接管。
 */
export function bindDialog(dialog: HTMLDialogElement, cancel: () => void = () => void closeDialog(dialog, "cancel")): void {
  const header = dialog.querySelector(".ui-dialog-header")
  const dismiss = dialog.dataset.dismiss
  const backOnly = dismiss === "back"
  const closeOnly = dismiss === "close"
  const noChrome = dismiss === "none"
  if (!noChrome && !closeOnly && header && !header.querySelector("[data-dialog-back]") && (backOnly || dialog.dataset.variant !== "operation" && !dialog.matches('.picker-dialog, .ui-mobile-sheet, .ui-image-editor, [data-variant="tools"]'))) {
    const back = iconButton("arrow-left", "返回上一页", cancel)
    if (backOnly) back.dataset.size = "lg"
    else back.classList.add("ui-mobile-back")
    header.prepend(back)
  }
  if (!noChrome && !backOnly) header?.append(iconButton("x", "关闭", cancel))
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    cancel()
  })
  const onBackdrop = (event: MouseEvent) => {
    if (event.target !== dialog) return false
    const { left, right, top, bottom } = dialog.getBoundingClientRect()
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
  }
  let pressedBackdrop = false
  dialog.addEventListener("pointerdown", event => { pressedBackdrop = onBackdrop(event) }, true)
  dialog.addEventListener("click", event => {
    if (pressedBackdrop && onBackdrop(event)) cancel()
    pressedBackdrop = false
  })
  dialog.addEventListener("submit", (event) => {
    if (event.defaultPrevented || (event.target as Element).closest("dialog") !== dialog) return
    event.preventDefault()
    void closeDialog(dialog, (event.submitter as HTMLButtonElement | null)?.value ?? "")
  })
}

type DialogOptions = {
  id?: string
  className?: string
  title: string
  subtitle?: string
  badge?: string
  headingClass?: string
  size?: "sm" | "lg"
  variant?: string
  mobileSheet?: boolean
  scrollable?: boolean
  formClass?: string
  bodyLayout?: "stack"
  dismiss?: "back" | "close" | "none"
  back?: { label: string; onClick(): void }
  footer?: boolean
  cancel?: () => void
  ephemeral?: boolean
}

type DialogParts = {
  dialog: HTMLDialogElement
  form: HTMLFormElement
  header: HTMLElement
  heading: HTMLDivElement
  titleEl: HTMLHeadingElement
  subtitleEl?: HTMLParagraphElement
  badgeEl?: HTMLSpanElement
  body: HTMLDivElement
  footer: HTMLElement
  focusDefault(): void
}

/** 创建标准 `.ui-dialog` 外壳并绑定关闭/遮罩/Esc 行为。 */
export function createDialog(options: DialogOptions): DialogParts {
  const classes = ["ui-dialog", options.mobileSheet ? "ui-mobile-sheet" : "", options.className ?? ""].filter(Boolean).join(" ")
  const dialog = element("dialog", classes)
  if (options.id) dialog.id = options.id
  if (options.size) dialog.dataset.size = options.size
  if (options.variant) dialog.dataset.variant = options.variant
  if (options.scrollable) dialog.dataset.scrollable = "true"
  if (options.dismiss) dialog.dataset.dismiss = options.dismiss
  dialog.setAttribute("aria-label", options.badge ? `${options.title} · ${options.badge}` : options.title)

  const form = element("form", options.formClass)
  form.method = "dialog"
  const header = element("header", "ui-dialog-header")
  const heading = element("div", options.headingClass ?? (options.badge ? "ui-dialog-title" : undefined))
  const titleEl = element("h2")
  titleEl.textContent = options.title
  heading.append(titleEl)

  let subtitleEl: HTMLParagraphElement | undefined
  if (options.subtitle !== undefined) {
    subtitleEl = element("p")
    subtitleEl.textContent = options.subtitle
    heading.append(subtitleEl)
  }
  let badgeEl: HTMLSpanElement | undefined
  if (options.badge !== undefined) {
    badgeEl = element("span", "ui-badge")
    badgeEl.textContent = options.badge
    heading.append(badgeEl)
  }
  if (options.back) {
    const back = iconButton("arrow-left", options.back.label, options.back.onClick)
    back.dataset.dialogBack = ""
    header.append(back)
  }
  header.append(heading)

  const body = element("div", "ui-dialog-body")
  if (options.bodyLayout) body.dataset.layout = options.bodyLayout
  const footer = element("footer", "ui-dialog-footer")
  form.append(header, body)
  if (options.footer !== false) form.append(footer)
  dialog.append(form)

  bindDialog(dialog, options.cancel)
  if (options.ephemeral !== false) {
    dialog.addEventListener("close", () => dialog.remove(), { once: true })
  }

  const focusDefault = () => {
    const buttons = [...footer.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]
    const target = buttons.find(button => button.value === "cancel")
      ?? buttons.find(button => button.dataset.variant === "primary")
      ?? buttons[0]
      ?? header.querySelector<HTMLButtonElement>('button[aria-label="关闭"]:not(:disabled)')
    target?.focus({ preventScroll: true })
  }

  return { dialog, form, header, heading, titleEl, subtitleEl, badgeEl, body, footer, focusDefault }
}

/** 竖屏手机编辑器弹窗将取消/保存按钮移至顶栏，桌面还原到底栏。 */
export function syncMobileDialogActions(options: {
  mobile: boolean
  headerHost: HTMLElement
  footer: HTMLElement
  cancel: HTMLButtonElement
  save: HTMLButtonElement
  beforeCancel?: Element | null
  close?: HTMLButtonElement | null
}): void {
  const { mobile, headerHost, footer, cancel, save, beforeCancel, close } = options
  if (close) close.hidden = mobile
  if (mobile) {
    if (cancel.parentElement !== headerHost) headerHost.append(cancel, save)
  } else if (cancel.parentElement !== footer || save.parentElement !== footer) {
    if (beforeCancel && beforeCancel.parentElement === footer) beforeCancel.before(cancel)
    else footer.append(cancel)
    footer.append(save)
  }
}

export type ListPickerChoice = readonly [value: string, label: string, build?: () => HTMLElement]

/** 通用可搜索列表选择弹窗：单击或方向键选中，Enter/双击或点应用确认，取消不写入。 */
export function openListPicker(options: {
  title: string
  searchLabel: string
  listLabel: string
  current: string
  choices: ReadonlyArray<ListPickerChoice>
  size?: "sm" | "lg"
  scrollable?: boolean
  applyLabel?: string
  emptyText?: string
  commit: (value: string) => void
}): void {
  const hasCards = options.choices.some(([, , build]) => Boolean(build))
  const { dialog, body, footer, focusDefault } = createDialog({
    title: options.title,
    size: options.size ?? (hasCards ? "lg" : "sm"),
    scrollable: options.scrollable ?? hasCards,
    bodyLayout: "stack",
  })
  const list = element("div", "ui-listbox")
  if (hasCards) list.dataset.size = "fill"
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", options.listLabel)
  let selected = options.choices.some(([value]) => value === options.current) ? options.current : undefined

  const cancel = Object.assign(element("button", "ui-button"), { textContent: "取消", value: "cancel" })
  const apply = Object.assign(element("button", "ui-button"), { textContent: options.applyLabel ?? "应用", value: "apply", disabled: selected === undefined })
  apply.dataset.variant = "primary"
  footer.append(cancel, apply)

  const select = (row: HTMLElement) => {
    selected = row.dataset.value!
    for (const option of list.querySelectorAll<HTMLElement>('[role="option"]')) {
      option.setAttribute("aria-selected", String(option === row))
      option.tabIndex = option === row ? 0 : -1
    }
    apply.disabled = false
    row.focus()
  }

  const render = (query = "") => {
    const term = query.trim().toLowerCase()
    const visible = options.choices.filter(([value, title]) => `${value} ${title}`.toLowerCase().includes(term))
    const focus = visible.find(([value]) => value === selected)?.[0] ?? visible[0]?.[0]
    list.replaceChildren(...visible.map(([value, title, build]) => {
      const row = build?.() ?? Object.assign(element("button", "ui-list-item"), { type: "button", textContent: title })
      row.dataset.value = value
      row.setAttribute("role", "option")
      row.setAttribute("aria-selected", String(value === selected))
      row.tabIndex = value === focus ? 0 : -1
      row.addEventListener("click", () => select(row))
      row.addEventListener("dblclick", () => apply.click())
      if (!build) row.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); select(row); apply.click() } })
      return row
    }))
    if (!list.childElementCount) list.append(emptyState("search-x", options.emptyText ?? "没有可选内容"))
  }

  bindListboxKeys(list, select)
  body.append(searchField({ label: options.searchLabel, onInput: render }), list)
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "apply" && selected !== undefined && options.choices.some(([value]) => value === selected)) {
      options.commit(selected)
    }
  })
  document.body.append(dialog)
  render()
  dialog.showModal()
  focusDefault()
}
