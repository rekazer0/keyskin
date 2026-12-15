import "../inspector.css"
import "../device-preview.css"
import { wirePinnedToolbar } from "./pinned-toolbar"
import { wireWorkspaceNavigation, wireWorkspaceToolsDialog } from "./workspace-navigation"
import { wireCanvasAndInspector } from "./wiring/canvas-and-inspector"
import { wireFilesAndSettings } from "./wiring/files-and-settings"
import { wireEditingControls } from "./wiring/editing-controls"
import { wireResourcesAndStartup } from "./wiring/resources-and-startup"
import { mobileLayoutQuery } from "./canvas-interaction"

import { runFileOperation } from "./file-operations"
import { newDocument } from "./new-document"
import { openNative, loadDroppedSourceWorkspace, restoreLastSourceWorkspace, loadDroppedFile } from "./archive-io"
import { isTauri } from "./platform"

export function startEditor(): void {
  wireCanvasAndInspector()
  wireFilesAndSettings()
  wireEditingControls()
  wireResourcesAndStartup()
  let mobileWired = false
  let desktopWired = false
  wireWorkspaceToolsDialog()
  wirePinnedToolbar()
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
      wireWorkspaceNavigation()
    }
  }
  syncViewportFeatures()
  mobileLayoutQuery.addEventListener("change", syncViewportFeatures)
}

export function createProject(templateID: string, bytes?: Uint8Array, name?: string): Promise<void> {
  return runFileOperation("新建皮肤", () => newDocument(templateID, undefined, bytes, name))
}

export function openBrowserFile(file: File, preReadBytes?: Uint8Array): Promise<void> {
  return runFileOperation("打开", () => loadDroppedFile(file, preReadBytes))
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
