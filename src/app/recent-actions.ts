import { runFileOperation } from "./file-operations"
import { prepareDocumentReplacement } from "./edit-history"
import { loadNativePath, loadSourceWorkspace } from "./archive-io"
import { newDocument } from "./new-document"
import { selectChoice } from "./mobile-layout"
import { selectFile } from "./navigation"
import { canvasWrap, mode } from "./dom"
import { appState } from "./state"
import { mobilePortraitQuery } from "./platform"
import { recentTemplateId } from "./recent-files"
import type { RecentFile } from "./types"

/** 回到内存里还没关闭的当前文档：回到首页后再点它，不重新加载、不丢未保存修改。 */
export function resumeCurrentDocument(): void {
  canvasWrap.classList.remove("empty")
  if (mobilePortraitQuery.matches) {
    if (appState.layoutPath && (appState.selectedPath !== appState.layoutPath || appState.resourceConfigActive)) selectFile(appState.layoutPath)
    selectChoice(mode, "edit")
  }
}

export function openRecentFile(item: RecentFile): void {
  if (appState.fileOperationRunning || appState.recentDeleting) return
  const template = recentTemplateId(item.path)
  // 当前皮肤直接重用内存中的文档，不重新加载、不丢未保存修改。
  if (appState.archive && (template !== undefined
    ? item.path === appState.currentTemplatePath
    : !appState.unsavedNew && item.path === appState.currentPath)) {
    resumeCurrentDocument()
    return
  }
  void runFileOperation("打开", async () => {
    if (template !== undefined && !item.source) return newDocument(template, item.path, undefined, item.projectName)
    if (!(await prepareDocumentReplacement("open"))) return false
    return template !== undefined && item.source ? loadSourceWorkspace(item.source, "", item) : loadNativePath(item.path)
  })
}

