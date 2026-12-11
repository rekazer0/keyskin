import { iconButton } from "../dom-element"
import { files, layout, panelScaleButton, previewLayout, previewLayoutControl } from "./dom"
import { isEditing } from "./edit-history"
import { requestEditMode } from "./mobile-layout"
import { appState } from "./state"
import { selectFile, selectPreviewBoard } from "./navigation"
import { canConfigureOpeningAnimation, hasOpeningAnimation, OPENING_ANIMATION, OPENING_ANIMATION_LABEL } from "./opening-animation-entry"

export function previewLayoutRows(): HTMLButtonElement[] {
  return Array.from(files.querySelectorAll<HTMLButtonElement>(
    '.sidebar-overview :is(.nav-layout, [data-overview-group="数字与符号"] .nav-item, [data-path$="/hw_grid.ini"], [data-path$="/hw_full.ini"])[data-path]',
  ))
}

function previewSkinInfoRow(): HTMLButtonElement | undefined {
  // SSF may also contain Info.txt; its native skin settings are added last.
  return files.querySelector<HTMLButtonElement>(".skin-card > .skin-card-info:last-child") ?? undefined
}

export function renderPreviewLayoutOptions(): void {
  const optionFor = (row: HTMLButtonElement) => new Option(row.querySelector(".nav-label")?.textContent ?? row.title, row.dataset.path)
  const options = previewLayoutRows().map(optionFor)
  const general = files.querySelector<HTMLButtonElement>('.sidebar-overview [data-overview-group="键盘布局"] .nav-style[data-path]')
  if (general) options.unshift(optionFor(general))
  const skinInfo = previewSkinInfoRow()
  if (skinInfo) options.unshift(new Option("皮肤信息", skinInfo.dataset.path))
  const placeholder = new Option("选择布局", "")
  placeholder.disabled = true
  previewLayout.replaceChildren(placeholder, ...options)
  const components = files.querySelectorAll<HTMLButtonElement>('.sidebar-overview [data-overview-group="键盘组件"] .nav-item[data-path]')
  if (components.length) {
    const group = document.createElement("optgroup")
    group.label = "键盘组件"
    group.append(...Array.from(components, optionFor))
    previewLayout.append(group)
  }
  syncPreviewLayoutSelection()
}

export function selectLayoutFile(path: string, view?: typeof appState.sidebarView): void {
  if (path.endsWith("py_9.ini") || path.endsWith("py_26.ini")) {
    layout.value = path.endsWith("_9.ini") ? "py_9.ini" : "py_26.ini"
    appState.previewReturnName = layout.value
  }
  if (view) selectFile(path, view)
  else selectPreviewBoard(path)
}

export function syncPreviewLayoutSelection(): void {
  const skinInfoPath = previewSkinInfoRow()?.dataset.path
  const option = previewLayout.querySelector(`option[value="${OPENING_ANIMATION}"]`)
  const available = (isEditing() && canConfigureOpeningAnimation()) || hasOpeningAnimation()
  if (available && !option) {
    const info = Array.from(previewLayout.options).find(item => item.value === skinInfoPath)
    const anchor = info ?? previewLayout.options[0]
    anchor?.after(new Option(OPENING_ANIMATION_LABEL, OPENING_ANIMATION))
  } else if (!available) option?.remove()
  const command = files.querySelector<HTMLButtonElement>("[data-opening-animation]")
  if (command) command.hidden = !available
  previewLayoutControl.hidden = previewLayout.options.length <= 1
  const selected = Array.from(previewLayout.options).find(item => !item.disabled && item.value === appState.selectedPath)
  previewLayout.value = selected?.value ?? appState.layoutPath
  if (previewLayout.selectedIndex < 0) previewLayout.value = ""
}

/** 布局分组提供添加入口。 */
export function decorateLayoutGroup(body: HTMLElement): void {
  const summary = body.previousElementSibling!
  const add = iconButton("plus", "添加布局（面板复制）", () => {
    if (!isEditing()) return requestEditMode()
    panelScaleButton.click()
  })
  add.addEventListener("click", (event) => event.preventDefault())
  summary.append(add)
}

export function stepPreviewLayout(step: number): void {
  const buttons = previewLayoutRows()
  if (!buttons.length) return
  const index = buttons.findIndex(button => button.dataset.path === appState.layoutPath)
  const path = buttons[(index + step + buttons.length) % buttons.length].dataset.path
  if (path) selectLayoutFile(path)
}
