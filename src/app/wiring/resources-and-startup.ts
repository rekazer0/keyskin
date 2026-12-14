import { $, settingsWorkspace, aiDesignChat, inspectorResizeHandle, resourceDetail, resourceBackButton, device, clearSimulationButton, simulatedOutput, toolbarMenus, mode } from "../dom"
import { appState } from "../state"
import { isTauri, isAndroidTauri, mobilePortraitQuery, syncDeviceControlIcon, clearSimulatedOutput } from "../canvas-interaction"
import { canvasEditable, isEditing, redo, undo, hasUnsavedChanges, prepareDocumentReplacement } from "../edit-history"
import { bindPaneResize, applyModeState } from "../mobile-layout"
import { refreshPreview, updateDevicePreview, refreshSimulationPreview, fitCanvasPreview } from "../preview-render"
import { selectFile } from "../navigation"
import { populateKeyInspector } from "../key-inspector"
import { resourceDropTarget, uploadResourceFiles } from "../resource-entry"
import { handleTileShortcut, initAtlasWorkspaceProxy } from "../tile-editing-entry"
import { runFileOperation, showError } from "../file-operations"
import { isSupportedSkinPath, loadDroppedPath, loadDroppedSourceWorkspace } from "../archive-io"
import { canvasBackgroundFromDevice } from "../../canvas-background.ts"
import { applyCanvasBackground } from "../preferences"
import { aiWorkspace } from "../ai-workspace"
import { isTextEditingTarget, deleteSelectedKeys, runKeyClipboardShortcut } from "../key-editing"
import type { DragDropEvent } from "@tauri-apps/api/webview"
import { setSourceDropTarget, sourceDropFolder, commitSourceUploads } from "../source-files"
import { closeSourceFind, updateSourceHighlight, updateInspectorView } from "../source-panel"
import { initInspectorShell } from "../../inspector-shell.ts"
import { collapseMobileInspector, exitMobileInspectorFullscreen } from "../mobile-inspector"
import { closeLayoutOverview, refreshLayoutOverview } from "../layout-overview-entry"

import { isLayerImagePath } from "../skin-path"

/** 样式图片资源、面板缩放、模拟输入与启动时的初始状态。只在启动时由 main.ts 按顺序调用一次。 */
export function wireResourcesAndStartup(): void {
  bindPaneResize($("#sidebar-resize-handle"), "--sidebar-width", "sidebarWidthV2", 180, 248, 1)
  bindPaneResize(inspectorResizeHandle, "--inspector-width", "inspectorWidthV5", 220, 360, -1)
  let loadingAnimation: Promise<void> | undefined
  let showAllAnimations = false
  appState.animationWorkspace = {
    hosts: undefined,
    showAll() { showAllAnimations = true },
    update(active) {
      if (!active) { showAllAnimations = false; return }
      loadingAnimation ??= import("../../animation-workspace").then(({ createAnimationWorkspace }) => {
        const workspace = createAnimationWorkspace({
          relayout: () => populateKeyInspector(),
          changeMode: particle => selectFile(appState.selectedPath, "overview", particle ? "particle" : "motion"),
        })
        appState.animationWorkspace = workspace
        if (appState.animationDesignMode !== "all") {
          populateKeyInspector()
          if (showAllAnimations) workspace.showAll()
        }
      }).catch(error => { loadingAnimation = undefined; showError(error, "加载动效设计") })
    },
  }
  initAtlasWorkspaceProxy()
  device.addEventListener("change", () => {
    const background = canvasBackgroundFromDevice(device.value)
    if (background) applyCanvasBackground(background)
    syncDeviceControlIcon()
    aiWorkspace?.syncAiDesignContext()
    updateDevicePreview()
    refreshPreview()
    refreshLayoutOverview()
  })
  clearSimulationButton.addEventListener("click", clearSimulatedOutput)
  simulatedOutput.addEventListener("input", refreshSimulationPreview)
  window.addEventListener("keydown", (event) => {
    // 列表、菜单、搜索框已经处理过这次按键（方向键选项、Delete 删除列表项、Esc 清除）。
    if (event.defaultPrevented || !settingsWorkspace.hidden) return
    const layerKey = event.target instanceof Element && event.target.closest('.ui-exploded-preview-key[data-section]')
    const deleting = (event.key === "Delete" || (event.key === "Backspace" && !event.altKey && !event.shiftKey))
      && !event.repeat && !event.metaKey && !event.ctrlKey
      && (layerKey || !isTextEditingTarget(event.target)) && !document.querySelector('dialog[open]:not(#atlas-editor-dialog)')
    if (appState.resourceConfigActive && !isTextEditingTarget(event.target)) {
      if (handleTileShortcut(event, deleting)) return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.repeat && !event.isComposing
      && !appState.resourceConfigActive && !appState.atlasEdits && !appState.layoutOverview
      && !isTextEditingTarget(event.target) && !document.querySelector("dialog[open]")
      && runKeyClipboardShortcut(event.key.toLowerCase())) {
      event.preventDefault()
      return
    }
    if (deleting && !appState.resourceConfigActive && !appState.atlasEdits && canvasEditable() && appState.selectedKeySections.length) {
      event.preventDefault()
      deleteSelectedKeys()
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return
    // The AI composer keeps its own text undo; the skin history is not what the user is typing.
    if (appState.atlasEdits || event.composedPath().includes(aiDesignChat)) return
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
  })
  window.addEventListener("pointerdown", (event) => {
    for (const menu of toolbarMenus) {
      if (menu.open && !menu.contains(event.target as Node)) menu.open = false
    }
  })
  window.addEventListener("beforeunload", (event) => {
    if (isTauri() || !hasUnsavedChanges()) return
    event.preventDefault()
    event.returnValue = ""
  })
  // 系统返回只退一层；仅在首页退出时询问未保存修改。
  if (isAndroidTauri()) {
    let backing = false
    document.addEventListener("native-back", async () => {
      if (backing) return
      const dialog = document.activeElement?.closest<HTMLDialogElement>("dialog[open]") ?? Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1)
      if (dialog) {
        if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close()
        return
      }
      const menu = toolbarMenus.find(menu => menu.open)
      if (menu) { menu.open = false; return }
      if (!settingsWorkspace.hidden) {
        if (mobilePortraitQuery.matches && settingsWorkspace.dataset.mobileSettings === "detail") $(".mobile-settings-back").click()
        else settingsWorkspace.dispatchEvent(new Event("settings-request-exit"))
        return
      }
      if (mobilePortraitQuery.matches) {
        const root = document.documentElement
        if (appState.layoutOverview) { closeLayoutOverview(); return }
        if (appState.inspectorTab === "source" && appState.sourceFindVisible) { closeSourceFind(); return }
        if (root.dataset.mobilePage === "resources" && !resourceDetail.hidden) { resourceBackButton.click(); return }
        const filters = $("#mobile-resource-filters-toggle")
        if (root.dataset.mobileResourceList === "true" && filters.ariaExpanded === "true") {
          filters.click()
          filters.focus({ preventScroll: true })
          return
        }
        if (root.dataset.mobilePage !== "home") {
          if (exitMobileInspectorFullscreen()) return
          const returningToEditor = root.dataset.mobilePage !== "edit" || appState.inspectorTab !== "properties"
          if (returningToEditor) $("#mobile-back").click()
          else if (mode.value !== "edit" || !collapseMobileInspector()) $("#mobile-back").click()
          return
        }
      }
      backing = true
      try {
        if (await prepareDocumentReplacement()) {
          const { invoke } = await import("@tauri-apps/api/core")
          await invoke("quit_app")
        }
      } finally { backing = false }
    })
  }
  if (isTauri()) {
    void Promise.all([import("@tauri-apps/api/window"), import("@tauri-apps/api/core")]).then(([{ getCurrentWindow }, { invoke }]) => {
      let movingDebounce: ReturnType<typeof setTimeout> | undefined
      void getCurrentWindow().onMoved(() => {
        clearTimeout(movingDebounce)
        clearTimeout(appState.fitCanvasDebounce)
        movingDebounce = setTimeout(() => { fitCanvasPreview() }, 300)
      })
      let destroyingWindow = false
      void getCurrentWindow().onCloseRequested(async (event) => {
        if (destroyingWindow) return
        event.preventDefault()
        const shouldClose = await prepareDocumentReplacement()
        if (!shouldClose) return
        destroyingWindow = true
        void invoke("quit_app")
      })
      // Wry sends AppKit points on macOS, but WebView2 sends physical pixels.
      const scale = document.documentElement.classList.contains("macos") ? 1 : getCurrentWindow().scaleFactor().catch(() => window.devicePixelRatio)
      let layerImageDragged: string | undefined
      document.addEventListener("native-drag-drop", async (event) => {
        const scaleFactor = await scale
        const payload = (event as CustomEvent<DragDropEvent>).detail
        if (payload.type === "leave") {
          layerImageDragged = undefined
          appState.canvasLayerFiles?.clear()
          setSourceDropTarget()
          return
        }
        const clientX = payload.position.x / scaleFactor, clientY = payload.position.y / scaleFactor
        const target = document.elementFromPoint(clientX, clientY)
        const point = { clientX, clientY, target }
        const folder = sourceDropFolder(target)
        const read = (path: string) => async () => new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }))
        if (payload.type === "enter") layerImageDragged = payload.paths.find(isLayerImagePath)
        if (payload.type === "enter" || payload.type === "over") {
          if (layerImageDragged) appState.canvasLayerFiles?.over(point, layerImageDragged, read(layerImageDragged))
          setSourceDropTarget(folder === undefined ? undefined : target)
          return
        }
        layerImageDragged = undefined
        setSourceDropTarget()
        const image = payload.paths.find(isLayerImagePath)
        if (image && appState.layoutImageDrop) {
          appState.layoutImageDrop(image, read(image))
          return
        }
        if (image && appState.canvasLayerFiles?.drop(point, image, read(image))) return
        appState.canvasLayerFiles?.clear()
        const archive = appState.archive
        const uploadResources = resourceDropTarget(target)
        void (async () => {
          for (const path of payload.paths) {
            if (await invoke<boolean>("path_is_directory", { path })) {
              await runFileOperation("打开源码文件夹", () => loadDroppedSourceWorkspace(path))
              return
            }
          }
          const skin = payload.paths.find(isSupportedSkinPath)
          if (skin) {
            await runFileOperation("打开", () => loadDroppedPath(skin))
            return
          }
          if (appState.archive !== archive) return
          if (uploadResources) {
            if (!isEditing()) return
            await runFileOperation("上传资源", async () => {
              const files = await Promise.all(payload.paths.map(async path => new File(
                [new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }))], path.split(/[\\/]/).pop()!,
              )))
              return appState.archive === archive && uploadResourceFiles(files, "drop")
            })
            return
          }
          if (folder !== undefined && appState.archive && isEditing()) {
            await runFileOperation("上传文件", async () => commitSourceUploads(
              await Promise.all(payload.paths.map(async (path) => ({
                name: path,
                bytes: new Uint8Array(await invoke<ArrayBuffer>("read_file", { path })),
              }))),
              folder,
            ))
            return
          }
        })().catch((error) => showError(error, "处理拖入文件"))
      })
    })
  }
  applyModeState()
  syncDeviceControlIcon()
  updateDevicePreview()
  updateSourceHighlight()
  updateInspectorView()
  // 检查器外壳：搜索 / 状态作用域 / 常驻动作条 / 分区折叠
  initInspectorShell()
}
