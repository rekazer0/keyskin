import { loadShareDialog as openShareDialog } from "../export-entry"
import { bindDialog } from "../../dialog.ts"
import { closeDialog } from "../../motion.ts"
import { bdaEditor, palmInspector, sourceEditPath } from "../format-modules"
import { requestEditMode, setMobilePane } from "../mobile-layout"
import { $, files, sourceFileToolbar, mobileExportOpen, sourcePasteButton, sourceMoveButton, toolbarMenus, saveButton, mobileShareButton, settingsWorkspace, sidebarViewButtons, undoButton, redoButton, fileOperationDialog, canvasWrap, replaceAssetButton, imageOpen, assetBackButton, sourceColorPicker } from "../dom"
import { isLayerImagePath } from "../skin-path"
import { appState } from "../state"
import { isEditing, commitBatch, undo, redo, commitBytes, updateDirty, commitText } from "../edit-history"
import { wireSourceFileSearch, sourceTargetFolder, sourceCopyPath, refreshAfterSourceMutation, setSourceTransfer, setSidebarView, revealSourceFile, setSourceDropTarget } from "../source-files"
import { type Change } from "../../history.ts"
import { preview, source, scheduleSelectionInspectorSync } from "../canvas-interaction"
import { pngImage, runFileOperation, showImage, showError } from "../file-operations"
import { saveArchive, currentExportFormat, isSupportedSkinPath, loadDroppedFile } from "../archive-io"
import { renderRecentFiles } from "../recent-files"
import { dismissLayoutOverview } from "../layout-overview-entry"
import { applyEditorCrosshairSetting, applySourceEditorFeatures } from "../preferences"
import { wireCanvasPreferences } from "../canvas-preferences"
import { setGuidesVisible, updateDevicePreview, refreshPreview } from "../preview-render"
import { selectFile } from "../navigation"
import { scheduleSourceInputHighlight, applySourceColorPicker, selectKeyFromSourceOffset } from "../source-panel"
import { IniDocument } from "../../ini.ts"
import { tileSlices } from "../../tiles.ts"
import { bindMenuKeys } from "../../dom-element.ts"
import { populateTileInspector, drawAtlas } from "../tile-editing-entry"
import { type SourceEditorCursorMove } from "../../lazy-source-editor.ts"
import { keyEventElement } from "../key-editing"

/** 源文件工具栏、源码目录、设置项、窗口事件与拖放。只在启动时由 main.ts 按顺序调用一次。 */
export function wireFilesAndSettings(): void {
  wireCanvasPreferences()
  document.addEventListener("canvas-preference-change", () => { updateDevicePreview(); refreshPreview() })
  document.addEventListener("editor-crosshair-change", applyEditorCrosshairSetting)
  document.addEventListener("source-features-change", applySourceEditorFeatures)
  document.addEventListener("settings-guides-change", () => setGuidesVisible($("#settings-layout-guides").matches(":checked")))
  setGuidesVisible(localStorage.getItem("settings-layout-guides") === "true")
  applyEditorCrosshairSetting()
  applySourceEditorFeatures()
  let sourceMenuPromise: Promise<void> | undefined
  const menuAbort = new AbortController()
  const ensureSourceFileMenu = () => {
    sourceMenuPromise ??= import("../source-file-menu").then(({ wireSourceFileMenu }) => {
      menuAbort.abort()
      wireSourceFileMenu()
    }).catch((error) => { sourceMenuPromise = undefined; throw error })
    return sourceMenuPromise
  }
  const replay = (target: Element | null, replayEvent: () => void) => {
    void ensureSourceFileMenu().then(() => { if (!target || target.isConnected) replayEvent() })
  }
  files.addEventListener("contextmenu", (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>(".raw-files .source-tree-row")
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    replay(row, () => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY })))
  }, { capture: true, signal: menuAbort.signal })
  files.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" && (event.target as Element | null)?.closest(".raw-files .source-tree-row")) void ensureSourceFileMenu()
  }, { capture: true, signal: menuAbort.signal })
  files.addEventListener("keydown", (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const target = event.target as HTMLElement | null
      event.preventDefault()
      event.stopPropagation()
      replay(target, () => target?.dispatchEvent(new KeyboardEvent("keydown", { key: event.key, shiftKey: event.shiftKey, bubbles: true, cancelable: true })))
    } else void ensureSourceFileMenu()
  }, { capture: true, signal: menuAbort.signal })
  sourceFileToolbar.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button")
    if (!button) return
    event.preventDefault()
    event.stopPropagation()
    replay(button, () => button.click())
  }, { capture: true, signal: menuAbort.signal })
  wireSourceFileSearch()
  for (const button of [sourcePasteButton, sourceMoveButton]) {
    button.addEventListener("click", (event) => {
      if (isEditing()) return
      event.stopImmediatePropagation()
      requestEditMode()
    }, { capture: true })
  }
  sourcePasteButton.addEventListener("click", () => {
    if (!appState.archive || !isEditing() || !appState.sourceTransfer?.files.length) return
    const folder = sourceTargetFolder()
    if (appState.sourceTransfer.mode === "move" && appState.sourceTransfer.roots.some(root =>
      root.folder && (folder === root.sourcePath || folder.startsWith(`${root.sourcePath}/`)))) {
      showError(new Error("不能将文件夹移动到自身内部"), "移动")
      return
    }
    let copies = appState.sourceTransfer.files.map(({ path, source, bytes }) => ({
      path: folder ? `${folder}/${path}` : path,
      source,
      bytes,
    }))
    if (appState.sourceTransfer.mode === "move" && copies.every(({ path, source }) => path === source)) return
    // 复制后粘贴回原位置：按访达习惯另存为「名称 副本」，而不是询问是否用自己替换自己。
    if (appState.sourceTransfer.mode === "copy") {
      const names = [...appState.archive.names(), ...copies.map(copy => copy.path)]
      for (const root of appState.sourceTransfer.roots) {
        const top = `${folder ? `${folder}/` : ""}${root.path}`
        if (top !== root.sourcePath) continue
        const renamed = sourceCopyPath(top, candidate => names.some(name => name === candidate || name.startsWith(`${candidate}/`)))
        copies = copies.map(copy => copy.path === top || root.folder && copy.path.startsWith(`${top}/`)
          ? { ...copy, path: renamed + copy.path.slice(top.length) } : copy)
        names.push(renamed)
      }
    }
    // 覆盖同名文件和删除一样进撤销栈，不再弹确认框（DESIGN.md §7）。
    const sources = new Set(appState.sourceTransfer.files.map(({ source }) => source))
    const changes: Change[] = copies.map(({ path, bytes }) => ({
      kind: "bytes",
      path,
      before: appState.archive!.getBytes(path)?.slice(),
      after: bytes.slice(),
    }))
    if (appState.sourceTransfer.mode === "move") {
      for (const source of sources) {
        if (!copies.some(({ path }) => path === source)) {
          changes.push({ kind: "bytes", path: source, before: appState.archive.getBytes(source)?.slice() })
        }
      }
      appState.sourceTransfer = undefined
    }
    commitBatch(changes)
    refreshAfterSourceMutation(copies[0]?.path)
  })
  sourceMoveButton.addEventListener("click", () => {
    setSourceTransfer("move")
  })
  for (const menu of toolbarMenus) {
    bindMenuKeys(menu)
    menu.addEventListener("click", (event) => {
      if ((event.target as Element).closest("button")) menu.open = false
    })
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return
    const menuOpen = toolbarMenus.some((menu) => menu.open)
    for (const menu of toolbarMenus) menu.open = false
    // Esc 取消画布上的按键选择（与点空白处一致）；输入框、弹窗和菜单里的 Esc 留给它们自己。
    if (menuOpen || !settingsWorkspace.hidden || !isEditing() || !appState.selectedKeySections.length || document.querySelector("dialog[open]")) return
    if (keyEventElement(event.target)?.closest("input, textarea, select, [contenteditable], .cm-editor")) return
    preview.setSelected([])
    appState.selectedKeySections = []
    source.collapseSelection()
    scheduleSelectionInspectorSync(preview)
  })
  // ⌘/Ctrl + S 只打开分享与导出；阻止浏览器的默认保存动作。
  document.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") return
    event.preventDefault()
    if (!event.repeat && settingsWorkspace.hidden && !appState.fileOperationRunning && !document.querySelector("dialog[open]")) openShareDialog()
  })
  // 回到启动页但不关闭当前皮肤；打开别的皮肤时再询问是否导出。
  $("#recent-files")?.addEventListener("click", () => {
    dismissLayoutOverview()
    canvasWrap.classList.add("empty")
    setMobilePane("canvas")
    renderRecentFiles()
  })
  saveButton.addEventListener("click", async () => {
    await openShareDialog()
    void runFileOperation("保存", () => saveArchive(false, currentExportFormat()))
  })
  mobileShareButton.addEventListener("click", async () => {
    await openShareDialog()
    void runFileOperation("分享皮肤", async () => (await import("../system-share")).shareArchiveToMobile())
  })
  mobileExportOpen.addEventListener("click", () => openShareDialog(true))
  $("#workspace-export").addEventListener("click", () => openShareDialog())
  for (const button of sidebarViewButtons) {
    button.addEventListener("click", () => setSidebarView(button.dataset.sidebarView === "source" ? "source" : "overview"))
  }
  undoButton.addEventListener("click", undo)
  redoButton.addEventListener("click", redo)
  bindDialog(fileOperationDialog, () => {
    if (!appState.fileOperationRunning) void closeDialog(fileOperationDialog)
  })
  document.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  })
  // A skin package opens a document even when dropped on a resource upload target.
  document.addEventListener("drop", (event) => {
    const files = Array.from(event.dataTransfer?.files ?? [])
    const image = files.find(file => isLayerImagePath(file.name))
    if (image && appState.layoutImageDrop) {
      event.preventDefault()
      event.stopPropagation()
      appState.layoutImageDrop(image.name, async () => new Uint8Array(await image.arrayBuffer()))
      return
    }
    if (image && appState.canvasLayerFiles?.drop(event, image.name, async () => new Uint8Array(await image.arrayBuffer()))) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const file = files.find(file => isSupportedSkinPath(file.name))
    if (!file) return
    event.preventDefault()
    event.stopPropagation()
    setSourceDropTarget()
    void runFileOperation("打开", () => loadDroppedFile(file))
  }, { capture: true })
  replaceAssetButton.addEventListener("click", () => imageOpen.click())
  assetBackButton.addEventListener("click", () => {
    const path = appState.assetReturnPath
    if (!path || !appState.archive?.names().includes(path)) return
    appState.assetReturnPath = ""
    selectFile(path)
    revealSourceFile(path)
  })
  imageOpen.addEventListener("change", async () => {
    const file = imageOpen.files?.[0]
    if (file && isEditing() && appState.archive?.isImage(appState.selectedPath)) {
      const targetArchive = appState.archive
      const path = appState.selectedPath
      await runFileOperation("替换图片", async () => {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const bitmap = await pngImage(bytes)
        bitmap.close()
        if (appState.archive !== targetArchive || !isEditing()) return false
        commitBytes(path, appState.archive.getBytes(path)?.slice(), bytes)
        if (appState.ssfAtlasEdit?.imagePath === path) appState.ssfAtlasSlice = undefined
        if (appState.selectedPath === path) showImage(path)
        refreshPreview()
        updateDirty()
        return true
      })
    }
    imageOpen.value = ""
  })
  source.addEventListener("input", () => {
    if (!isEditing() || !appState.archive || !appState.selectedPath) return
    if (appState.archive.isBdaConfig(appState.selectedPath) || bdaEditor?.isBdaAppearancePartPath(appState.selectedPath) || palmInspector?.isSxiSourcePath(appState.selectedPath)) {
      scheduleSourceInputHighlight()
      return
    }
    if (appState.resourceConfigActive && appState.selectedResourcePath) {
      const before = appState.tileDocument?.toString() ?? ""
      appState.tileDocument = IniDocument.parse(source.value)
      commitText(appState.tilePath, before, source.value)
      appState.slices = tileSlices(appState.tileDocument)
      if (!appState.slices.some((slice) => slice.index === appState.selectedTileIndex)) appState.selectedTileIndex = undefined
      populateTileInspector()
      drawAtlas()
      updateDirty()
      scheduleSourceInputHighlight()
      return
    }
    const sourcePath = sourceEditPath()
    if (sourcePath !== appState.selectedPath) {
      commitText(sourcePath, appState.archive.getText(sourcePath), source.value)
      updateDirty()
      scheduleSourceInputHighlight(true)
      return
    }
    const before = appState.archive.getText(appState.selectedPath)
    appState.selectedDocument = IniDocument.parse(source.value)
    commitText(appState.selectedPath, before, source.value)
    if (appState.selectedPath === appState.layoutPath) appState.layoutDocument = appState.selectedDocument
    updateDirty()
    scheduleSourceInputHighlight(true)
  })
  source.addEventListener("change", () => bdaEditor?.commitBdaSourceEdit())
  source.addEventListener("change", () => palmInspector?.commitSxiSourceEdit())
  sourceColorPicker.addEventListener("change", applySourceColorPicker)
  /**
   * Reverse direction of the canvas ↔ source link: putting the caret inside a
   * configuration block selects the key that block describes. The canvas is
   * updated without echoing back into the editor, so the two stay in step
   * without fighting over the caret.
   *
   * The lazy editor is a plain EventTarget rather than a DOM node, so this is
   * bound to the instance (the editor also re-raises with `bubbles`, which the
   * document-level listener below picks up if that ever changes).
   */
  source.addEventListener("cursormove", (event) => {
    const detail = (event as CustomEvent<SourceEditorCursorMove>).detail
    if (!detail) return
    selectKeyFromSourceOffset(detail.offset)
  })
}
