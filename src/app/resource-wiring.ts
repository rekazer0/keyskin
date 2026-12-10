import { type BdaAppearanceStyleGroup } from "../bda.ts"
import { bindListboxKeys, searchField } from "../dom-element.ts"
import { preview, source } from "./canvas-interaction"
import { confirmDeletion } from "./ask"
import { previewStyleAnimation } from "./animation-entry"
import {
  quickInspector,
  resourceBackButton,
  resourceCategory,
  resourceDeleteButton,
  resourceDetail,
  resourceDownloadButton,
  resourceGallery,
  resourceRenameButton,
  resourceSearch,
  resourceUploadButton,
  resourceUploadInput,
} from "./dom"
import { commitBatch, isEditing, updateDirty } from "./edit-history"
import { hideImageWorkspace, runFileOperation, showError, showStatus } from "./file-operations"
import { renderFiles } from "./file-tree"
import { bdaEditor } from "./format-modules"
import { populateKeyInspector } from "./key-inspector"
import { setMobileInspectorGroup } from "./mobile-layout"
import { selectFile } from "./navigation"
import { syncCandidateSelection } from "./preview-render"
import { wireResourceSelection } from "./resource-gallery"
import { resourceWindow } from "./resource-grid-window"
import { renderResourceInspector, selectStyleResource, showResourceList, updateResourceActionButtons } from "./resource-inspector"
import { renderResourceCatalogSearch, wireResourcePage } from "./resource-page"
import { deleteCatalogFont, downloadResourceSelection, wireResourceTransfer } from "./resource-transfer"
import { revealSourceFile } from "./source-files"
import { appState } from "./state"

let wired = false

export function wireResourceWorkspace(): void {
  if (wired) return
  wired = true
  wireResourcePage()
  wireResourceSelection()
  wireResourceTransfer()
  bindListboxKeys(resourceGallery, (card, event) => {
    card.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey }))
    card.focus()
  }, () => resourceWindow)
  resourceRenameButton.addEventListener("click", () => {
    const { archive, selectedResourceGalleryPath } = appState
    void import("./image-rename").then(({ renameResourceImage }) => {
      if (appState.archive === archive && appState.selectedResourceGalleryPath === selectedResourceGalleryPath) renameResourceImage()
    }).catch(error => showError(error, "加载重命名"))
  })
  resourceGallery.addEventListener("keydown", (event) => {
    if (!event.defaultPrevented && event.key === "F2" && !resourceRenameButton.disabled && !resourceRenameButton.hidden) {
      event.preventDefault()
      resourceRenameButton.click()
    }
  })
  resourceUploadButton.addEventListener("click", () => {
    if (!appState.archive || !isEditing()) return
    resourceUploadInput.value = ""
    resourceUploadInput.click()
  })
  resourceDownloadButton.addEventListener("click", () => {
    void runFileOperation("下载资源", downloadResourceSelection)
  })
  resourceDeleteButton.addEventListener("click", async () => {
    if (appState.resourceCatalog === "font") { await deleteCatalogFont(); return }
    const archive = appState.archive
    if (!archive || appState.resourceInspectorMode !== "image" || !isEditing()) return
    const paths = appState.selectedResourceGalleryPaths.filter(path => archive.isImage(path))
    if (!paths.length) return
    const revision = archive.revision
    const target = paths.length === 1 ? `图片「${paths[0].split("/").pop()}」` : `${paths.length} 张图片`
    if (!await confirmDeletion(`删除${target}？`) || appState.archive !== archive || archive.revision !== revision || !isEditing()) return
    commitBatch(paths.map(path => ({ kind: "bytes", path, before: archive.getBytes(path) })))
    if (paths.includes(appState.selectedResourcePath)) {
      appState.selectedResourcePath = ""
      appState.slices = []
      appState.selectedTileIndex = undefined
      resourceDetail.hidden = true
      hideImageWorkspace()
    }
    appState.selectedResourceGalleryPath = ""
    appState.selectedResourceGalleryPaths = []
    updateResourceActionButtons()
    renderResourceInspector()
    updateDirty()
    showStatus(`已删除 ${paths.length} 张图片，可撤销`)
  })
  resourceBackButton.addEventListener("click", () => {
    if (appState.resourceInspectorMode === "image" && appState.bdaSliceReturn) {
      const { path, styleID, styleReturnPath, styleReturnCandidate } = appState.bdaSliceReturn
      selectFile(path, "overview", "style")
      appState.styleReturnPath = styleReturnPath
      appState.styleReturnCandidate = styleReturnCandidate
      selectStyleResource(styleID)
      return
    }
    if (appState.resourceInspectorMode === "style" && appState.styleReturnPath) {
      const path = appState.styleReturnPath
      const selection = [...appState.styleReturnSelection]
      const candidate = appState.styleReturnCandidate
      const scrollTop = appState.styleReturnScrollTop
      const inspectorGroup = appState.styleReturnInspectorGroup
      appState.styleReturnPath = ""
      appState.styleReturnCandidate = false
      selectFile(path, "overview")
      appState.selectedKeySections = candidate ? [] : selection
      appState.selectedToolbarSections = candidate ? selection : []
      appState.selectedCandidate = candidate
      preview.setSelected(appState.selectedKeySections)
      syncCandidateSelection()
      populateKeyInspector()
      if (inspectorGroup) setMobileInspectorGroup(inspectorGroup, false)
      quickInspector.scrollTop = scrollTop
      revealSourceFile(path)
      return
    }
    showResourceList()
  })
  searchField({ label: "搜索图片", input: resourceSearch, onInput: () => { if (!renderResourceCatalogSearch()) renderResourceInspector() } })
  resourceCategory.addEventListener("change", () => {
    if (appState.archive?.format !== "bda" || appState.resourceInspectorMode !== "style" || !appState.resourceConfigActive) {
      renderResourceInspector()
      return
    }
    const group = resourceCategory.value as BdaAppearanceStyleGroup
    if (!bdaEditor!.bdaAppearanceStyleGroups.some(([value]) => value === group)) return
    source.commit()
    appState.selectedBdaStyleGroup = group
    renderFiles()
    selectFile(bdaEditor!.bdaAppearanceStylePath(group), "overview", "style")
  })
  // keep reference clean for unused-imports check when animation triggers aren't direct
  void previewStyleAnimation
}
