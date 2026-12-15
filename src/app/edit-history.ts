import { isSoundPath } from "../sound-paths"
import { canvasWrap, mode, theme, resourceSearch, dirty, undoButton, redoButton, sourceName, documentName, shareDocumentStatus } from "./dom"
import { appState } from "./state"
import { ask } from "./ask"
import { recordRecentFile, refreshVisibleRecentPreviews } from "./recent-files"
import { isPreviewImagePath } from "../template-preview"
import { stripSkinExtension } from "./skin-path"
import { flushNumberInputWheel, numberInputGesture } from "../number-input-wheel.ts"
import { flushSourceAutosave, scheduleSourceAutosave } from "./source-workspace-entry"
import { showError } from "./file-operations"
import { keySoundBuffers, recordChange, mobilePortraitQuery, pendingSourcePaths, releaseKeySound } from "./canvas-interaction"
import { saveArchive, currentExportFormat } from "./archive-io"
import { type Change } from "../history.ts"
import { insertedTextRange } from "../highlight.ts"
import { availableSkinThemes, legacyAnimationConfigPath, setSourceValue, usesSkinThemeDirectories } from "./config-context"
import { tileSlices } from "../tiles.ts"
import { updateSourceHighlight } from "./source-panel"
import { populateTileInspector, drawAtlas, loadTiles } from "./tile-editing-entry"
import { refreshPreview } from "./preview-render"
import { populateKeyInspector } from "./key-inspector"
import { renderFiles } from "./file-tree"
import { selectFile } from "./navigation"
import { selectResourceImage, renderResourceInspector, openResources } from "./resource-entry"
import { bdaEditor, palmInspector, sourceEditPath, sogouDocuments } from "./format-modules"
import { loadShareDialog as openShareDialog } from "./export-entry"

export function isEditing(): boolean {
  return mode.value === "edit"
}

/**
 * Keys and panels are moved, added and removed on the canvas only for Baidu skins. A Sogou skin has no
 * key geometry: its keys are selected on the canvas and restyled in the inspector.
 */
export function canvasEditable(): boolean {
  return isEditing() && appState.archive?.format !== "ssf"
}

export function hasUnsavedChanges(): boolean {
  if (appState.sourceWorkspacePath) return appState.sourceWriteInProgress || pendingSourcePaths.size > 0
  return appState.unsavedNew || Boolean(appState.archive?.changed.size)
}

export async function prepareDocumentReplacement(intent: "open" | "leave" = "leave"): Promise<boolean> {
  flushNumberInputWheel()
  try {
    await appState.sourceWorkspaceCreation
    await flushSourceAutosave()
  } catch (error) {
    showError(error, "自动保存源码")
    return false
  }
  if (intent === "open" && appState.archive) {
    const decision = await ask({
      title: "是否导出当前皮肤？",
      detail: appState.sourceWorkspacePath
        ? `打开其他皮肤将关闭 ${documentName.textContent || "当前皮肤"}。修改会保留在本地源码文件夹，导出可另生成皮肤包。`
        : `打开其他皮肤将关闭 ${documentName.textContent || "当前皮肤"}，未保存的修改将不会保留。`,
      actions: [{ value: "cancel", label: "取消" }, { value: "discard", label: "不导出" }, { value: "export", label: "去分享导出", variant: "primary" }],
    })
    if (decision === "export") {
      canvasWrap.classList.remove("empty")
      await openShareDialog(true)
    }
    return decision === "discard"
  }
  if (!hasUnsavedChanges()) return true
  const decision = await ask({
    title: mobilePortraitQuery.matches ? "未保存保护" : "未保存的皮肤",
    prompt: mobilePortraitQuery.matches ? "离开前，保存一下？" : undefined,
    detail: `${documentName.textContent || "当前皮肤"} 有未保存的修改。\n离开后，这些修改将不会保留。`,
    actions: [{ value: "cancel", label: mobilePortraitQuery.matches ? "取消，继续编辑" : "取消" }, { value: "discard", label: mobilePortraitQuery.matches ? "暂不保存，离开" : "不保存" }, { value: "save", label: mobilePortraitQuery.matches ? "保存后再离开" : "保存", variant: "primary" }],
  })
  if (decision === "cancel") return false
  if (decision === "discard") return true
  try {
    const saved = await saveArchive(false, currentExportFormat())
    return saved && !hasUnsavedChanges()
  } catch (error) {
    showError(error, "保存")
    return false
  }
}

export function updateDirty(): void {
  const unsaved = hasUnsavedChanges()
  const workspace = Boolean(appState.sourceWorkspacePath)
  const saveStatus = workspace
    ? unsaved ? "尚未写入本地源码文件夹" : "已写入本地源码文件夹"
    : unsaved ? "有未保存的修改" : "已保存在本机"
  dirty.hidden = !unsaved
  if (unsaved) dirty.title = saveStatus
  if (shareDocumentStatus.textContent !== saveStatus) shareDocumentStatus.textContent = saveStatus
}

export function updateHistoryButtons(): void {
  undoButton.disabled = appState.undoStack.length === 0
  redoButton.disabled = appState.redoStack.length === 0
}

export function commitText(path: string, before: string, after: string, coalesce = false): void {
  if (!appState.archive || before === after) return
  appState.sourceHistoryHighlight = undefined
  appState.archive.setText(path, after)
  recordChange(appState.undoStack, { kind: "text", path, before, after }, numberInputGesture(), coalesce)
  appState.redoStack = []
  scheduleSourceAutosave([path])
  updateHistoryButtons()
}

export function commitBytes(path: string, before: Uint8Array | undefined, after: Uint8Array): void {
  if (!appState.archive || before && before.length === after.length && before.every((byte, index) => byte === after[index])) return
  appState.archive.setBytes(path, after)
  recordChange(appState.undoStack, { kind: "bytes", path, before, after }, numberInputGesture())
  appState.redoStack = []
  scheduleSourceAutosave([path])
  if (isPreviewImagePath(path)) refreshVisibleRecentPreviews()
  updateHistoryButtons()
}

function setDocumentTitle(title: string): void {
  documentName.textContent = title
  if (appState.currentTemplatePath) {
    const name = stripSkinExtension(title)
    recordRecentFile(appState.currentTemplatePath, name, appState.sourceWorkspacePath, "", name)
  }
}

export function commitBatch(changes: Change[], nextTitle?: string): void {
  const title = nextTitle ? { before: documentName.textContent ?? "", after: nextTitle } : undefined
  if (!appState.archive || !changes.length && !title) return
  for (const change of changes) {
    if (change.kind === "text") appState.archive.setText(change.path, change.after)
    else if (change.kind === "bytes") {
      if (change.after) appState.archive.setBytes(change.path, change.after)
      else appState.archive.delete(change.path)
    }
  }
  if (title) setDocumentTitle(title.after)
  recordChange(appState.undoStack, { kind: "batch", changes, title }, title ? undefined : numberInputGesture())
  appState.redoStack = []
  const changedPaths = changes.flatMap((change) => change.kind === "batch" ? [] : [change.path])
  scheduleSourceAutosave(changedPaths)
  if (changedPaths.some(isPreviewImagePath)) refreshVisibleRecentPreviews()
  updateHistoryButtons()
}

/** A save-as operation creates resources and changes their reference as one undo step. */
export function groupUndoChanges<T>(run: () => T): T {
  const previous = appState.undoStack.at(-1)
  try { return run() } finally {
    const changes = appState.undoStack.splice(previous ? appState.undoStack.indexOf(previous) + 1 : 0)
    if (changes.length) appState.undoStack.push(changes.length === 1 ? changes[0] : { kind: "batch", changes })
    updateHistoryButtons()
  }
}

/**
 * Commits text edits of several INI files as one undo step, then shows them: the source panel if it
 * holds one of the files, the layout document, the canvas and the inspector.
 */
export function commitTextChanges(changes: ReadonlyArray<{ path: string; before?: string; after: string }>, coalesce = false): void {
  const edited = changes.filter((change) => change.before !== change.after)
  if (!appState.archive || !edited.length) return
  if (edited.length === 1 && edited[0].before !== undefined) commitText(edited[0].path, edited[0].before, edited[0].after, coalesce)
  else commitBatch(edited.map(change => change.before === undefined
    ? { kind: "bytes" as const, path: change.path, before: undefined, after: new TextEncoder().encode(change.after) }
    : { kind: "text" as const, ...change, before: change.before }))
  for (const { path, after } of edited) refreshTextViews(path, after)
  refreshPreview()
  populateKeyInspector()
  updateDirty()
}

function applyTextSnapshot(path: string, text: string, refresh = true): void {
  if (!appState.archive) return
  if (path === appState.selectedPath) appState.sourceHistoryHighlight = insertedTextRange(appState.archive.getText(path), text)
  appState.archive.setText(path, text)
  scheduleSourceAutosave([path])
  refreshTextViews(path, text)
  if (refresh) refreshSnapshotViews()
}

function refreshTextViews(path: string, text: string): void {
  if (path === appState.layoutPath) appState.layoutDocument = appState.archive!.readIni(path, text)
  if (path === appState.selectedPath) {
    appState.selectedDocument = appState.archive!.readIni(path, text)
    setSourceValue(text)
  } else if (path === sourceEditPath()) setSourceValue(text)
  if (appState.resourceConfigActive && path === appState.tilePath) {
    appState.tileDocument = appState.archive!.readIni(path, text)
    appState.slices = tileSlices(appState.tileDocument)
    setSourceValue(text)
    sourceName.textContent = appState.tilePath
    if (!appState.slices.some((slice) => slice.index === appState.selectedTileIndex)) appState.selectedTileIndex = undefined
    updateSourceHighlight()
    populateTileInspector()
    drawAtlas()
  }
}

/** The canvas, the inspector and the unsaved mark after a history step has been written into the archive. */
function refreshSnapshotViews(): void {
  refreshPreview()
  populateKeyInspector()
  updateDirty()
}

/** 删除当前百度布局或整个外观目录后，避免继续编辑已删除的文档。 */
export function syncSourceLayout(): void {
  const { archive, layoutPath } = appState
  if (!archive || (archive.format !== "bds" && archive.format !== "bdi") || archive.hasFile(layoutPath)) return
  appState.layoutPath = ""
  appState.layoutDocument = undefined
  appState.selectedKeySections = []
  const themes = availableSkinThemes()
  if (!themes.length) return
  if (!themes.includes(theme.value)) theme.value = themes[0]
  // 复用外观切换的布局选择逻辑，优先尝试原布局和方向。
  theme.dispatchEvent(new Event("change"))
}

function refreshHistorySelection(): void {
  const path = appState.selectedResourcePath
  const index = appState.selectedTileIndex
  const resourceMode = appState.resourceConfigActive ? appState.resourceInspectorMode : "document"
  const themes = usesSkinThemeDirectories() ? availableSkinThemes() : []
  if (themes.length && !themes.includes(theme.value)) {
    const { resourceCatalog, resourceImageFolder } = appState
    const search = resourceSearch.value
    theme.value = themes[0]
    theme.dispatchEvent(new Event("change"))
    if (resourceMode !== "document") {
      openResources(resourceMode, resourceImageFolder)
      appState.resourceCatalog = resourceCatalog
      resourceSearch.value = search
      if (resourceCatalog || search) renderResourceInspector()
    }
    return
  }
  renderFiles()
  if (appState.resourceConfigActive && appState.resourceCatalog) {
    renderResourceInspector()
  } else if (resourceMode === "image" && appState.archive?.isImage(path)) {
    // 切片界面原地刷新：经 selectFile 会先切到第一张图再切回来，画布在两张图之间闪一下。
    renderResourceInspector()
    selectResourceImage(path)
    appState.selectedTileIndex = appState.slices.some(slice => slice.index === index) ? index : undefined
    populateTileInspector()
    drawAtlas()
  } else if (resourceMode === "image" || resourceMode === "sound") {
    renderResourceInspector()
  } else if (appState.animationDesignMode !== "all" && appState.archive?.format !== "bda" && !legacyAnimationConfigPath() && appState.layoutPath) {
    // Undoing 「自动创建」 removes the animation configuration being shown.
    selectFile(appState.layoutPath, appState.sidebarView)
  } else if (appState.selectedPath && (
    appState.archive?.getBytes(appState.selectedPath) || bdaEditor?.isBdaAppearancePartPath(appState.selectedPath) ||
    palmInspector?.sxiPointer(appState.selectedPath) || sogouDocuments?.isSsfBoardPath(appState.selectedPath)
  )) {
    selectFile(appState.selectedPath, appState.sidebarView, resourceMode, true)
  }
  updateHistoryButtons()
}

export function undo(): void {
  flushNumberInputWheel()
  const change = appState.undoStack.pop()
  if (!change) return
  appState.sourceHistoryHighlight = undefined
  appState.redoStack.push(change)
  applyChangeSnapshot(change, "before")
  refreshHistorySelection()
}

export function redo(): void {
  flushNumberInputWheel()
  const change = appState.redoStack.pop()
  if (!change) return
  appState.sourceHistoryHighlight = undefined
  appState.undoStack.push(change)
  applyChangeSnapshot(change, "after")
  refreshHistorySelection()
}

function historyLeaves(change: Change): Change[] {
  return change.kind === "batch" ? change.changes.flatMap(historyLeaves) : [change]
}

export function applyChangeSnapshot(change: Change, side: "before" | "after"): void {
  if (change.kind === "text") return applyTextSnapshot(change.path, change[side])
  if (change.kind === "bytes") return applyBytesSnapshot(change.path, change[side])
  // A batch (panel copy, iOS 26 adaptation…) writes every file first and redraws once, not once per file.
  if (change.title) setDocumentTitle(change.title[side])
  const leaves = historyLeaves(change)
  for (const leaf of side === "before" ? [...leaves].reverse() : leaves) {
    if (leaf.kind === "text") applyTextSnapshot(leaf.path, leaf[side], false)
    else if (leaf.kind === "bytes") applyBytesSnapshot(leaf.path, leaf[side], false)
  }
  if (leaves.some((leaf) => leaf.kind === "bytes")) {
    const selected = leaves.some((leaf) => leaf.kind === "bytes" && leaf.path === appState.selectedPath) ? appState.selectedPath : undefined
    refreshBinaryViews(selected, selected ? appState.archive?.getBytes(selected) : undefined)
  }
  refreshSnapshotViews()
}

export function applyBytesSnapshot(path: string, bytes?: Uint8Array, refresh = true): void {
  if (!appState.archive) return
  if (bytes) appState.archive.setBytes(path, bytes)
  else appState.archive.delete(path)
  scheduleSourceAutosave([path])
  if (isSoundPath(path)) {
    keySoundBuffers.delete(path)
    if (appState.keySoundPath === path) releaseKeySound()
  }
  if (!refresh) return
  refreshBinaryViews(path, bytes)
  refreshSnapshotViews()
}

/** Views decoded from binary files: the BDA layout, the selected decoded source and the open BDA resources. */
function refreshBinaryViews(path?: string, bytes?: Uint8Array): void {
  syncSourceLayout()
  bdaEditor?.refreshBdaLayout(appState.layoutPath || undefined)
  if (path && appState.selectedPath === path && bytes && appState.archive?.isBdaConfig(path)) setSourceValue(bdaEditor!.decodedBdaEditorSource(path, bytes))
  // A BDA panel or style table is a view of appearanceConfig: re-read it, or a later source edit re-applies the undone value.
  else bdaEditor?.refreshSelectedBdaSource()
  if (appState.resourceConfigActive && appState.archive?.format === "bda" && appState.selectedResourcePath) {
    loadTiles(appState.selectedResourcePath)
    renderResourceInspector()
  }
}
