import { selectedKeyName } from "./dom"
import { inspectorPreviewLayer, mobilePortraitQuery, preview } from "./canvas-interaction"
import { appState } from "./state"

/** 竖屏检查器显示单个按键时，把标题更新为按键显示文案（前置检查由 mobile-layout.ts 完成）。 */
export function syncMobileKeyPreview(): void {
  if (inspectorPreviewLayer() || !mobilePortraitQuery.matches || document.documentElement.dataset.mobilePane !== "inspector"
    || appState.selectedPath !== appState.layoutPath || appState.selectedKeySections.length !== 1) return
  const key = preview.keys.find(candidate => candidate.sections.includes(appState.selectedKeySections[0]))
  if (!key) return
  const label = key.show.trim() || (/^[\p{L}\p{N}]$/u.test(key.center) ? key.center : "")
  if (label) selectedKeyName.textContent = `按键 ${label}`
}
