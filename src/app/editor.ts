import "../inspector.css"
import "../device-preview.css"
import { wireCanvasAndInspector } from "./wiring/canvas-and-inspector"
import { wireFilesAndSettings } from "./wiring/files-and-settings"
import { wireEditingControls } from "./wiring/editing-controls"
import { wireResourcesAndStartup } from "./wiring/resources-and-startup"
import { mobileLayoutQuery } from "./canvas-interaction"

import { runFileOperation, readBrowserSkinFile } from "./file-operations"
import { newDocument } from "./new-document"
import { openNative, loadDroppedSourceWorkspace, restoreLastSourceWorkspace, openSkinBytes, UNSUPPORTED_SKIN_MESSAGE } from "./archive-io"
import { isSupportedSkinPath } from "./skin-path"
import { prepareDocumentReplacement } from "./edit-history"
import { isTauri } from "./platform"

export function startEditor(): void {
  wireCanvasAndInspector()
  wireFilesAndSettings()
  wireEditingControls()
  wireResourcesAndStartup()
  let mobileWired = false
  let desktopWired = false
  let pinnedToolbarWired = false
  let workspaceNavWired = false
  const syncViewportFeatures = () => {
    if (mobileLayoutQuery.matches) {
      if (mobileWired) return
      mobileWired = true
      void import("./mobile-studio").then(({ wireMobileStudio }) => wireMobileStudio()).catch((error) => {
        mobileWired = false
        console.error("Failed to initialize mobile studio", error)
      })
    } else {
      if (desktopWired) return
      desktopWired = true
      void Promise.all([import("./workspace-navigation"), import("./pinned-toolbar")]).then(([{ wireWorkspaceNavigation }, { wirePinnedToolbar }]) => {
        if (!pinnedToolbarWired) {
          wirePinnedToolbar()
          pinnedToolbarWired = true
        }
        if (!workspaceNavWired) {
          wireWorkspaceNavigation()
          workspaceNavWired = true
        }
      }).catch((error) => {
        desktopWired = false
        console.error("Failed to initialize desktop workspace", error)
      })
    }
  }
  syncViewportFeatures()
  mobileLayoutQuery.addEventListener("change", syncViewportFeatures)
}

export function createProject(templateID: string, bytes?: Uint8Array): Promise<void> {
  return runFileOperation("新建皮肤", () => newDocument(templateID, undefined, bytes))
}

export function openBrowserFile(file: File): Promise<void> {
  return runFileOperation("打开", async () => {
    if (!isSupportedSkinPath(file.name)) throw new Error(UNSUPPORTED_SKIN_MESSAGE)
    if (!(await prepareDocumentReplacement("open"))) return false
    return openSkinBytes(await readBrowserSkinFile(file), file.name)
  })
}

export function openNativePath(path?: string, directory = false): Promise<void> {
  return directory
    ? runFileOperation("打开源码文件夹", () => loadDroppedSourceWorkspace(path!))
    : runFileOperation("打开", () => openNative(path))
}

export async function restoreWorkspace(): Promise<void> {
  if (isTauri()) await (await import("./source-directory")).sourceDirectoryInitialization
  await restoreLastSourceWorkspace()
}
