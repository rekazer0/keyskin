import { iconButton } from "../dom-element"
import { files, layout, panelScaleButton, previewLayout } from "./dom"
import { isEditing } from "./edit-history"
import { requestEditMode } from "./mobile-layout"
import { appState } from "./state"
import { selectFile } from "./navigation"

export function previewLayoutRows(): HTMLButtonElement[] {
  return Array.from(files.querySelectorAll<HTMLButtonElement>(
    '.sidebar-overview :is(.nav-layout, [data-overview-group="数字与符号"] .nav-item, [data-path$="/hw_grid.ini"], [data-path$="/hw_full.ini"])[data-path]',
  ))
}

export function previewSkinInfoRow(): HTMLButtonElement | undefined {
  // SSF may also contain Info.txt; its native skin settings are added last.
  return files.querySelector<HTMLButtonElement>(".skin-card > .skin-card-info:last-child") ?? undefined
}

export function selectLayoutFile(path: string, view: typeof appState.sidebarView): void {
  if (path.endsWith("py_9.ini") || path.endsWith("py_26.ini")) {
    layout.value = path.endsWith("_9.ini") ? "py_9.ini" : "py_26.ini"
    appState.previewReturnName = layout.value
  }
  selectFile(path, view)
}

export function selectPreviewLayout(row: HTMLButtonElement): void {
  if (appState.sidebarView === "source" && row.dataset.path) selectLayoutFile(row.dataset.path, "source")
  else row.click()
}

export function syncPreviewLayoutSelection(): void {
  const skinInfoPath = previewSkinInfoRow()?.dataset.path
  previewLayout.value = appState.selectedPath === skinInfoPath ? skinInfoPath : appState.layoutPath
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
