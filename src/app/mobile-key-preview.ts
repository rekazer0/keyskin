import { layout, selectedKeyName, selectedKeyContext, selectedKeyPreview } from "./dom"
import { inspectorPreviewLayer, mobilePortraitQuery, preview } from "./canvas-interaction"
import { appState } from "./state"
import { layoutLabel } from "./file-tree"
import { retinaThumbnail } from "../atlas.ts"

/** 复用画布的真实渲染，保持原生格式、文字、图片和按下态一致。 */
export function syncMobileKeyPreview(): void {
  if (inspectorPreviewLayer()) return
  const layoutName = appState.layoutPath && /\.ini$/i.test(appState.layoutPath)
    ? layoutLabel(appState.layoutPath.split("/").pop()!) : layout.selectedOptions[0]?.textContent ?? "画布"
  if (!appState.selectedKeySections.length && appState.selectedPath === appState.layoutPath && appState.layoutPath && !appState.selectedCandidate && !appState.selectedToolbarSections.length) {
    selectedKeyName.textContent = layoutName
    const { width, height } = preview.logicalSize()
    selectedKeyContext.textContent = mobilePortraitQuery.matches && appState.archive
      ? `${width} × ${height} · ${appState.archive.format.toUpperCase()}` : "点击画布中的按键，开始编辑"
  }
  if (appState.animationDesignMode !== "all") {
    const title = document.querySelector<HTMLElement>("#document-fields")?.dataset.mobileAnimationLabel
    if (title) selectedKeyName.textContent = title
  }
  const inMobileInspector = () => mobilePortraitQuery.matches && document.documentElement.dataset.mobilePane === "inspector"
    && appState.selectedPath === appState.layoutPath
  if (!inMobileInspector() || appState.selectedKeySections.length !== 1) return
  const section = appState.selectedKeySections[0]
  const key = preview.keys.find(key => key.sections.includes(section))
  if (!key) return
  selectedKeyContext.textContent = `${layoutName} · ${section}`
  const label = key.show.trim() || (/^[\p{L}\p{N}]$/u.test(key.center) ? key.center : "")
  if (label) selectedKeyName.textContent = `按键 ${label}`
  void preview.whenDrawn().then(() => {
    if (appState.selectedKeySections.length !== 1 || appState.selectedKeySections[0] !== section || !inMobileInspector() || inspectorPreviewLayer() || !preview.keys.includes(key)) return
    const { rect } = key
    if (rect.width <= 0 || rect.height <= 0 || !preview.canvas.width || !preview.canvas.height) return
    const size = preview.logicalSize()
    const scaleX = preview.canvas.width / size.width, scaleY = preview.canvas.height / size.height
    const fit = Math.min(selectedKeyPreview.clientWidth / rect.width, selectedKeyPreview.clientHeight / rect.height)
    if (fit <= 0) return
    const thumbnail = selectedKeyPreview.querySelector("canvas") ?? document.createElement("canvas")
    retinaThumbnail(thumbnail, rect.width * fit, rect.height * fit)
    thumbnail.getContext("2d")?.drawImage(preview.canvas,
      rect.x * scaleX, rect.y * scaleY, rect.width * scaleX, rect.height * scaleY,
      0, 0, thumbnail.width, thumbnail.height)
    if (thumbnail.parentElement !== selectedKeyPreview) selectedKeyPreview.replaceChildren(thumbnail)
  }).catch(() => {})
}
