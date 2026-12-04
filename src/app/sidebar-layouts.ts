import { iconButton } from "../dom-element"
import { files, panelScaleButton, previewLayout } from "./dom"
import { isEditing } from "./edit-history"
import { requestEditMode } from "./mobile-layout"
import { appState } from "./state"

export function previewLayoutRows(): HTMLButtonElement[] {
  return Array.from(files.querySelectorAll<HTMLButtonElement>(
    '.sidebar-overview :is(.nav-layout, [data-overview-group="数字与符号"] .nav-item, [data-path$="/hw_grid.ini"], [data-path$="/hw_full.ini"])[data-path]',
  ))
}

export function previewSkinInfoRow(): HTMLButtonElement | undefined {
  // SSF may also contain Info.txt; its native skin settings are added last.
  return files.querySelector<HTMLButtonElement>(".skin-card > .skin-card-info:last-child") ?? undefined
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
