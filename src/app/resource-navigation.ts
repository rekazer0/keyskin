import { resourceNavigationPath } from "./resource-entry"
import { appState } from "./state"
import { resourceSearch } from "./dom"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { showResourceList } from "./resource-inspector"

export { resourceNavigationPath }

/** 桌面与手机共用资源入口，不再依赖概览中的资源磁贴。 */
export function openResources(kind: "style" | "image" | "sound" = "style", imageFolder = ""): void {
  const path = resourceNavigationPath(kind)
  if (!path) {
    if (kind === "style") openResources("image")
    return
  }
  resourceSearch.value = ""
  appState.resourceImageFolder = imageFolder
  appState.inspectorTab = "properties"
  selectFile(path, "overview", kind)
  setSidebarView("overview")
  if (kind === "image") showResourceList()
}
