// An SSF document is edited as its own files; the canvas takes its boards from the official Sogou
// skeleton, a read-only package kept next to the document, and paints the skin's own files onto them.

import { loadBuiltInProjectTemplate } from "../operations.ts"
import { SkinArchive } from "../skin.ts"
import { ssfSkeleton } from "../ssf/ssf-skeleton.ts"
import type { SsfTemplates } from "../ssf/ssf-convert.ts"
import { selectedVariant } from "./document-context"
import { layout, orientation, theme } from "./dom"
import { showStatus } from "./file-operations"
import { syncSegmentedControls } from "./mobile-layout"
import { refreshPreview, updateDevicePreview } from "./preview-render"
import { appState } from "./state"
import { preview } from "./canvas-interaction"
import { renderFiles } from "./file-tree"
import { selectFile } from "./navigation"
import { isSsfBoardPath, ssfBoardDocument, ssfDocumentPackage } from "./ssf-documents"

export { ssfDocumentPackage } from "./ssf-documents"

export async function loadSogouTemplate(): Promise<SkinArchive> {
  return appState.sogouTemplate ??= await SkinArchive.openAsync(await loadBuiltInProjectTemplate("official-sogou"))
}

export async function ssfTemplates(): Promise<SsfTemplates> {
  const [bda, sogou] = await Promise.all([
    appState.bdaTemplate ?? loadBuiltInProjectTemplate("default-android").then(bytes => SkinArchive.openAsync(bytes, "bda")),
    loadSogouTemplate(),
  ])
  appState.bdaTemplate = bda
  return { bda, sogou }
}

/**
 * Lays out the official skeleton for the looks and resolution the open SSF document has; the skeleton
 * follows the skin's long-press references, so it is rebuilt when those change. Returns the package's
 * warnings (looks it cannot show).
 */
export function rebuildSsfPreview(): string[] {
  const archive = appState.archive
  if (archive?.format !== "ssf" || !appState.sogouTemplate) return []
  const pkg = ssfDocumentPackage(archive)
  const actions = [...pkg.themes.keys()].map((theme) => pkg.skin(theme).entries().filter(({ key }) => key === "L_KEY" || key === "TEXT"))
  const key = `${pkg.resolution}|${[...pkg.themes.keys()].join(",")}|${JSON.stringify(actions)}`
  if (appState.ssfSkeleton?.archive !== archive || appState.ssfSkeleton.key !== key) {
    appState.ssfSkeleton = { archive, key, boards: ssfSkeleton(pkg, appState.sogouTemplate) }
    const board = ssfBoardDocument(appState.layoutPath)
    if (board) appState.layoutDocument = board
  }
  return pkg.warnings
}

/**
 * Switching theme, orientation or layout only changes which skeleton board the canvas shows: the
 * file selection stays, and a look the skin lacks is not created (that would add Baidu files to it).
 */
export function switchSsfPreviewLayout(path: string): void {
  const board = ssfBoardDocument(path)
  if (board) {
    const boardSelected = isSsfBoardPath(appState.selectedPath) || appState.selectedPath === appState.layoutPath
    appState.layoutPath = path
    appState.layoutDocument = board
    appState.selectedKeySections = []
    preview.setSelected([])
    // 外观切换后，概览显示当前搜狗外观的原始配置文件。
    renderFiles()
    if (boardSelected) selectFile(path)
  } else {
    const current = selectedVariant()
    theme.value = current.theme
    orientation.value = current.orientation
    layout.value = appState.layoutPath.split("/").pop() ?? layout.value
    showStatus("这套搜狗皮肤没有这种外观")
  }
  updateDevicePreview()
  syncSegmentedControls()
  refreshPreview()
}
