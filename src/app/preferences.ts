export { nativeSettings } from "./platform"
import { canvasWrap, editorCrosshair, deviceShell, panelStatus, previewCoordinates, editorCoordinateSnapSetting, sourceCompletionEnabled, sourceValueHintsEnabled, sourceLineExplanationEnabled } from "./dom"
import { preview, toolbarPreview, source } from "./canvas-interaction"
import { appState } from "./state"
import { updateSourceHighlight } from "./source-panel"

export { sourceDirectoryInitialization } from "./source-directory"

export function applyEditorCrosshairSetting(): void {
  const state = editorCrosshair.checked ? "on" : "off"
  deviceShell.dataset.crosshair = state
  // 全局预览里没有十字线浮层，不能隐藏系统光标。
  preview.setCrosshair(editorCrosshair.checked && !appState.layoutOverview)
  toolbarPreview.setCrosshair(editorCrosshair.checked && !appState.layoutOverview)
  editorCoordinateSnapSetting.hidden = !editorCrosshair.checked
  previewCoordinates.hidden = editorCrosshair.checked
  if (editorCrosshair.checked) {
    canvasWrap.append(previewCoordinates)
  } else {
    panelStatus.before(previewCoordinates)
    for (const property of ["left", "top", "width", "height"]) previewCoordinates.style.removeProperty(property)
    appState.pointerOverlayGeometry = undefined
  }
}

export function applySourceEditorFeatures(): void {
  source.setFeatures({
    completion: sourceCompletionEnabled.checked,
    valueHints: sourceValueHintsEnabled.checked,
    explanations: sourceLineExplanationEnabled.checked,
  })
  updateSourceHighlight()
}

export { applyCanvasBackground, initialCanvasBackground } from "./canvas-preferences"
