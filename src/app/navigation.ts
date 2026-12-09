import { appState } from "./state"
import { source, preview } from "./canvas-interaction"
import { candidateComposition, canvasWrap, newTileButton, atlasCanvas, resourceListView, resourceDetail, sourceName, quickInspector, files } from "./dom"
import { setGuidesVisible, refreshPreview, syncCandidateSelection } from "./preview-render"
import { textDocument } from "./document-context"
import { clearResourceWindow } from "./resource-grid-window"
import { hideImageWorkspace, renderResourceInspector } from "./resource-inspector"
import { IniDocument } from "../ini.ts"
import { previewItems } from "../preview-items.ts"
import { isSkinInfoPath, setSourceValue, showsLayoutProperties } from "./config-context"
import { showError, showImage, showWorkspaceImage } from "./file-operations"
import { isListCell } from "../layout.ts"
import { updateInspectorView, updateSourceSearchStatus } from "./source-panel"
import { populateKeyInspector } from "./key-inspector"
import { animationInspectorReady, loadAnimationInspector, bdaEditor, palmInspector, sourceEditPath, sogouDocuments } from "./format-modules"
import { ensureSourcePathRendered, setRowSelected, setSidebarView, updateSourceFileActions } from "./source-files"
import { syncPreviewLayoutSelection } from "./sidebar-layouts"
import { dismissLayoutOverview } from "./layout-overview-entry"
import { aiWorkspace } from "./ai-workspace"

export function syncSkinInfoPreview(): boolean {
  const { selectedPath, resourceConfigActive, animationDesignMode } = appState
  if (resourceConfigActive || animationDesignMode !== "all" || !selectedPath || !(
    isSkinInfoPath(selectedPath) || files.querySelector(`.skin-card-info[data-path="${CSS.escape(selectedPath)}"]`)
  )) return false
  const previewPath = files.querySelector<HTMLButtonElement>(".skin-card-preview[data-path]")?.dataset.path
  dismissLayoutOverview()
  showWorkspaceImage(appState.archive?.getBytes(previewPath ?? ""), "效果预览")
  return true
}

export function currentNavigationMode(): string {
  if (appState.resourceConfigActive) return appState.resourceInspectorMode === "image" ? "resource" : appState.resourceInspectorMode
  return appState.animationDesignMode === "all" ? "document" : appState.animationDesignMode
}

/** 动画工作区切换画布布局时，继续显示正在编辑的动画文件。 */
export function selectPreviewBoard(path: string, variantChanged = false): void {
  const { animationDesignMode, selectedPath } = appState
  if (animationDesignMode === "all") return void selectFile(path)
  let animationPath = selectedPath
  if (variantChanged) {
    const rows = [...files.querySelectorAll<HTMLElement>(`.sidebar-overview [data-nav-mode="${animationDesignMode}"]`)]
    animationPath = (rows.find(row => row.dataset.path === selectedPath) ?? rows.find(row => row.dataset.path))?.dataset.path ?? ""
    if (!animationPath) return void selectFile(path)
  }
  if (bdaEditor?.isBdaLayoutPath(path)) {
    if (!bdaEditor!.refreshBdaLayout(path)) return
  } else if (palmInspector?.isSxiBoardAddress(path)) {
    appState.layoutPath = path
    appState.layoutDocument = undefined
  } else {
    const board = textDocument(path)
    if (!board) return
    appState.layoutPath = path
    appState.layoutDocument = board
  }
  appState.animationKeys = []
  delete canvasWrap.dataset.animationComponent
  preview.setSelected([])
  refreshPreview()
  if (animationPath !== selectedPath) selectFile(animationPath, appState.sidebarView, animationDesignMode)
  else if (!quickInspector.hidden) populateKeyInspector()
}

let fileSelection = 0

export function selectFile(
  path: string,
  preferredSidebarView = appState.sidebarView,
  resourceMode: "document" | "image" | "style" | "sound" | "motion" | "particle" = "document",
  preserveInspectorView = false,
): void | Promise<void> {
  const selection = ++fileSelection
  const { archive } = appState
  const format = archive?.format
  if (!animationInspectorReady(format) &&
    (resourceMode === "motion" || resourceMode === "particle" ||
      (format === "bdi" || format === "bds") && /(^|\/)anim\.ini$/i.test(path) ||
      format === "bda" && /animationConfig$/i.test(path) ||
      format === "sxi" && palmInspector?.sxiPointer(path)?.[2] === "ss_2")) {
    return loadAnimationInspector(format).then(() => {
      if (appState.archive === archive && fileSelection === selection) {
        selectFile(path, preferredSidebarView, resourceMode, preserveInspectorView)
      }
    }).catch(error => showError(error, "加载动画检查器"))
  }
  const enteringAnimation = (resourceMode === "motion" || resourceMode === "particle") && !preview.animationView &&
    (appState.archive?.format === "bdi" || appState.archive?.format === "bds" || appState.archive?.format === "sxi")
  const pickedKeys = enteringAnimation && appState.selectedPath === appState.layoutPath ? [...appState.selectedKeySections] : []
  if (enteringAnimation && appState.selectedCandidate) canvasWrap.dataset.animationComponent = candidateComposition.hidden && appState.selectedCandidate !== "input" ? "SWITCH" : "CAND"
  else if (path !== appState.selectedPath) delete canvasWrap.dataset.animationComponent
  clearResourceWindow()
  appState.resourceCatalog = ""
  if (path !== appState.selectedPath || (resourceMode === "motion" || resourceMode === "particle") && resourceMode !== appState.animationDesignMode) appState.animationStyleEditing = false
  appState.bdaSliceReturn = undefined
  if (path !== appState.selectedPath) source.commit()
  // 原地刷新（撤销、同步源码）不是换对象，不要短暂切回整页并重拍属性基线。
  if (!preserveInspectorView || path !== appState.selectedPath) {
    const layerSource = appState.previewLayerSelection?.source
    appState.previewLayerSelection = undefined
    layerSource?.draw()
    appState.selectedToolbarSections = []
    appState.selectedCandidate = false
  }
  const previousInspectorTab = appState.inspectorTab
  const preserveCurrentInspectorView = preserveInspectorView || path === appState.selectedPath
  if (path !== appState.selectedPath) appState.sourceHistoryHighlight = undefined
  if (path !== appState.sourceImageTarget?.path) appState.sourceImageTarget = undefined
  appState.styleReturnPath = ""
  appState.styleReturnCandidate = false
  // A document refresh (undo, source sync, tree rebuild) keeps the selected animation view and its picked key.
  if (path !== appState.selectedPath || (resourceMode === "motion" || resourceMode === "particle") && resourceMode !== appState.animationDesignMode) appState.animationKeys = pickedKeys
  if (resourceMode === "motion" || resourceMode === "particle") {
    appState.animationDesignMode = resourceMode
    appState.animationWorkspaceMode = resourceMode
  } else if (path !== appState.selectedPath) appState.animationDesignMode = "all"
  appState.animationWorkspace?.update(appState.animationDesignMode !== "all")
  preview.animationView = appState.animationDesignMode !== "all"
  appState.resourceConfigActive = resourceMode === "image" || resourceMode === "style" || resourceMode === "sound"
  appState.resourceInspectorMode = resourceMode === "style" ? "style" : resourceMode === "sound" ? "sound" : "image"
  if (resourceMode === "motion" || resourceMode === "particle") setGuidesVisible(false)
  appState.selectedResourceGalleryPaths = []
  appState.resourceSelectionAnchor = ""
  if (!appState.resourceConfigActive) {
    appState.selectedResourcePath = ""
    appState.drawingTile = false
    appState.tileDragStart = undefined
    appState.tileDraft = undefined
    newTileButton.setAttribute("aria-pressed", "false")
    atlasCanvas.classList.remove("drawing")
  } else {
    appState.selectedResourcePath = ""
    appState.selectedStyleID = ""
    appState.selectedSoundID = ""
    appState.selectedResourceGalleryPath = ""
    resourceListView.hidden = false
    resourceDetail.hidden = true
  }
  if (appState.archive?.isImage(path) && appState.selectedPath && !appState.archive.isImage(appState.selectedPath)) {
    appState.assetReturnPath = appState.selectedPath
  }
  appState.selectedPath = path
  if (path !== appState.layoutPath) {
    appState.selectedKeySections = []
    preview.setSelected(preview.animationView ? appState.animationKeys : [])
  }
  const appearancePart = bdaEditor?.bdaAppearancePart(path)
  if (appearancePart) {
    const info = bdaEditor?.currentBdaAppearance()
    if (!info) return
    const basePath = bdaEditor!.bdaBasePath(path)
    const base = appearancePart.kind === "panel" && appState.bdaBase?.isText(basePath)
      ? IniDocument.parse(appState.bdaBase.getText(basePath))
      : undefined
    const previewLayout = Boolean(base && previewItems(base).some((item) => item.editable))
    if (previewLayout && !bdaEditor!.refreshBdaLayout(path)) return
    appState.selectedDocument = previewLayout ? appState.layoutDocument : undefined
    if (previewLayout) {
      const existing = new Set(appState.layoutDocument?.sections())
      appState.selectedKeySections = appState.selectedKeySections.filter(section => existing.has(section))
      preview.setSelected(appState.selectedKeySections)
    }
    setSourceValue(appearancePart.kind === "styles" ? bdaEditor!.decodedBdaEditorSource(info.path, info.bytes) : bdaEditor!.decodedBdaAppearancePart(info.bytes, appearancePart))
    source.disabled = false
    const partName = appearancePart.kind === "panel" ? appearancePart.name : appearancePart.group
    sourceName.textContent = `${info.path} · ${partName} · 解码源码`
    appState.inspectorTab = "properties"
  } else if (bdaEditor?.isBdaVirtualTextPath(path)) {
    const panelName = path.split("/").pop()?.replace(/\.ini$/i, "") ?? path
    const base = IniDocument.parse(appState.bdaBase!.getText(bdaEditor!.bdaBasePath(path)))
    const previewLayout = bdaEditor?.isBdaLayoutPath(path) && previewItems(base).some((item) => item.editable)
    if (previewLayout && !bdaEditor!.refreshBdaLayout(path)) return
    if (previewLayout) appState.layoutPath = path
    appState.selectedDocument = previewLayout ? appState.layoutDocument : base
    if (previewLayout) {
      const existing = new Set(appState.layoutDocument?.sections())
      appState.selectedKeySections = appState.selectedKeySections.filter(section => existing.has(section))
      preview.setSelected(appState.selectedKeySections)
    }
    const info = bdaEditor?.currentBdaAppearance()
    setSourceValue(info ? bdaEditor!.decodedBdaSource(info.path, info.bytes, panelName) : "{}")
    source.disabled = true
    sourceName.textContent = info ? `${info.path} · ${panelName} · 解码源码` : panelName
    appState.inspectorTab = "properties"
  } else if (palmInspector?.sxiPointer(path)) {
    // A part of a Palm skin.json: the source editor shows skin.json, the inspector the part itself.
    appState.selectedDocument = undefined
    palmInspector!.showSxiSource(path)
    if (palmInspector?.isSxiBoardAddress(path)) {
      // Undo / redo reselect the same board: the key selection stays.
      const kept = path === appState.layoutPath ? appState.selectedKeySections : []
      appState.layoutPath = path
      appState.layoutDocument = undefined
      appState.selectedKeySections = kept
      preview.setSelected(kept)
      refreshPreview()
    }
    appState.inspectorTab = "properties"
  } else if (appState.archive?.isImage(path)) {
    appState.inspectorTab = "properties"
    appState.selectedDocument = undefined
    showImage(path)
  } else if (appState.archive?.isText(path) || sogouDocuments?.isSsfBoardPath(path)) {
    // A Sogou board is a skeleton layout, not a file of the skin; its source is the skin's phoneSkin.ini.
    appState.selectedDocument = sogouDocuments?.ssfBoardDocument(path) ?? IniDocument.parse(appState.archive!.getText(path))
    const sourcePath = sourceEditPath(path)
    setSourceValue(appState.archive!.getText(sourcePath))
    source.disabled = false
    sourceName.textContent = sourcePath
    const previewLayout =
      /\.ini$/i.test(path) &&
      !/(^|\/)gen\.ini$/i.test(path) &&
      previewItems(appState.selectedDocument).some((item) => item.editable)
    if (previewLayout) {
      // 撤销 / 重做会重新选中同一个布局：保留仍然存在的按键选择，检查器不跳回面板。
      const existing = new Set(appState.selectedDocument.sections())
      const kept = path === appState.layoutPath
        ? appState.selectedKeySections.filter((section) => existing.has(section) || isListCell(section))
        : []
      appState.layoutPath = path
      appState.layoutDocument = appState.selectedDocument
      appState.selectedKeySections = kept
      preview.setSelected(kept)
      appState.inspectorTab = "properties"
    } else if (preferredSidebarView === "overview" || showsLayoutProperties(path)) {
      // INI/CND/POP 布局文件始终打开属性面板，不论从哪个侧边栏点进来。
      appState.inspectorTab = "properties"
    } else if (path !== appState.layoutPath) {
      appState.inspectorTab = "source"
    }
    if (palmInspector?.isSxiSourcePath(path)) palmInspector!.showSxiSource(path)
  } else if (appState.archive?.isBdaConfig(path)) {
    appState.selectedDocument = undefined
    setSourceValue(bdaEditor!.decodedBdaEditorSource(path, appState.archive.getBytes(path)!))
    source.disabled = !bdaEditor!.bdaDecodedSourceEditable(path)
    sourceName.textContent = `${path} · 解码源码${source.disabled ? "（原始字段，只读）" : ""}`
    appState.inspectorTab = "properties"
  } else {
    return
  }
  if (!appState.archive?.isImage(path) && !syncSkinInfoPreview()) hideImageWorkspace()
  if (path === appState.layoutPath && appState.selectedDocument) {
    appState.layoutDocument = appState.selectedDocument
    refreshPreview()
  }
  if (preferredSidebarView === "source" && (
    appState.archive?.isText(path) || appState.archive?.isBdaConfig(path) || bdaEditor?.isBdaAppearancePartPath(path)
) && path !== appState.layoutPath && !showsLayoutProperties(path)) {
    appState.inspectorTab = "source"
  }
  const keepAi = previousInspectorTab === "ai" && resourceMode === "document" && path === appState.layoutPath
  if (preserveCurrentInspectorView || previousInspectorTab === "source" || keepAi) {
    appState.inspectorTab = previousInspectorTab
  }
  setRowSelected(appState.selectedFileButton, false)
  if (preferredSidebarView === "source") ensureSourcePathRendered(path)
  const preferredContainer = files.querySelector(preferredSidebarView === "overview" ? ".sidebar-overview" : ".raw-files")
  const navMode = currentNavigationMode()
  appState.selectedFileButton = preferredContainer?.querySelector<HTMLElement>(`button[data-path="${CSS.escape(path)}"][data-nav-mode="${navMode}"]`)
    ?? preferredContainer?.querySelector<HTMLElement>(`button[data-path="${CSS.escape(path)}"]`)
    ?? (preferredSidebarView === "overview" ? files.querySelector<HTMLElement>(`button[data-path="${CSS.escape(path)}"]`) : undefined)
    ?? undefined
  if (preferredSidebarView === "source") setSidebarView("source")
  else if (appState.selectedFileButton) {
    setSidebarView(appState.selectedFileButton.closest(".raw-files") ? "source" : "overview")
  }
  updateInspectorView()
  const resourcesReady = appState.resourceConfigActive ? renderResourceInspector() : undefined
  if (!quickInspector.hidden) populateKeyInspector()
  else if (appState.inspectorTab === "ai") aiWorkspace?.syncAiDesignContext()
  setRowSelected(appState.selectedFileButton, true)
  updateSourceFileActions()
  updateSourceSearchStatus()
  syncPreviewLayoutSelection()
  syncCandidateSelection()
  return resourcesReady
}

export const overviewGroupState = new Map<string, boolean>()
