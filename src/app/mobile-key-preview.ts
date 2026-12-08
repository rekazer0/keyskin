import { layout, selectedKeyName, selectedKeyContext } from "./dom"
import { inspectorPreviewLayer, mobilePortraitQuery, preview } from "./canvas-interaction"
import { appState } from "./state"
import { layoutLabel } from "./file-tree"

/** 同步对象标题和 AI 使用的按键名称。 */
export function syncMobileKeyPreview(): void {
  if (inspectorPreviewLayer()) return
  const layoutName = appState.layoutPath && /\.ini$/i.test(appState.layoutPath)
    ? layoutLabel(appState.layoutPath.split("/").pop()!) : layout.selectedOptions[0]?.textContent ?? "画布"
  if (!appState.selectedKeySections.length && appState.selectedPath === appState.layoutPath && appState.layoutPath && !appState.selectedCandidate && !appState.selectedToolbarSections.length) {
    selectedKeyName.textContent = layoutName
    selectedKeyContext.textContent = "点击画布中的按键，开始编辑"
  }
  if (appState.animationDesignMode !== "all") {
    const title = document.querySelector<HTMLElement>("#document-fields")?.dataset.mobileAnimationLabel
    if (title) selectedKeyName.textContent = title
  }
  if (!mobilePortraitQuery.matches || document.documentElement.dataset.mobilePane !== "inspector"
    || appState.selectedPath !== appState.layoutPath || appState.selectedKeySections.length !== 1) return
  const section = appState.selectedKeySections[0]
  const key = preview.keys.find(key => key.sections.includes(section))
  if (!key) return
  const label = key.show.trim() || (/^[\p{L}\p{N}]$/u.test(key.center) ? key.center : "")
  if (label) selectedKeyName.textContent = `按键 ${label}`
}
