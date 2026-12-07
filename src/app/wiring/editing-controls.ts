import { source, keyboardFields, layoutActionButtons, preview, inspectorTabButtons, mobilePortraitQuery, activateSkinState, selectCandidateBar } from "../canvas-interaction"
import { bindDialog } from "../ask.ts"
import { renderResourceCatalogSearch } from "../resource-page"
import { searchField } from "../../dom-element.ts"
import { closeDialog } from "../../motion.ts"
import { type SourceEditorValueClick } from "../../lazy-source-editor.ts"
import { openSourceColorPicker, openSourceStyleDefinition, openSourceStylePicker, scheduleSourceSearch, closeSourceFind, findSourceMatch, openSourceFind, syncSourceFindBarOffset, replaceSourceMatches, updateInspectorView, updateSourceHighlight, toggleInspectorSource } from "../source-panel"
import { settingsWorkspace, sourceSearch, sourceSearchPrevious, sourceSearchNext, sourceFindToggle, sourceEditor, sourceReplaceToggle, sourceReplaceRow, sourceReplacement, sourceReplace, sourceReplaceAll, keyFields, toolbarFields, skinFields, gapFields, quickInspector, mobileKeyCopy, mobileKeyDelete, aiDesignPanel, aiDesignStatus, theme, orientation, mode, eventLog, modeChoiceButtons, mobileChoiceButtons, toggleGuides, mobilePreviewGuides, newTileButton, duplicateTileButton, deleteTileButton, resourceBackButton, resourceSearch, resourceCategory, bdaTileUsage, tileModeButtons, atlasCanvas, tileSourceFields, tileInnerFields, skinState, panelScaleButton, adaptIos26Button, panelCopySource, panelTargetWidth, panelTargetHeight, panelCopyTarget, panelScaleEnabled, panelScaleForm, panelScaleDialog, candidateArea, fontImportInput } from "../dom"
import { appState } from "../state"
import { mobileKeyNudge, resourceSourceToggle } from "../dom"
import { resizeMobileInspector } from "../mobile-inspector"
import { updateSelectedKey, updateKeyboard, updateToolbar, updateSkinInfo, populateKeyInspector } from "../key-inspector"
import { scrollSelectedSource } from "../config-context"
import { applyExactGap, applyLayoutAction, duplicateSelectedKeys, deleteSelectedKeys, moveSelectedKeys } from "../key-editing"
import { shouldClearMixedInput } from "../../mixed-input.ts"
import { syncCandidateSelection, updateDevicePreview, refreshPreview, setGuidesVisible } from "../preview-render"
import { setMobilePane, syncSegmentedControls, applyModeState, selectChoice, setMobileInspectorGroup, requestEditMode, showMissingThemeLayout } from "../mobile-layout"
import { ensureAiChat, aiDesignErrorMessage } from "../ai-panel"
import { switchSsfPreviewLayout } from "../ssf-preview"
import { preferredPalmBoard, switchPalmLayout } from "../sxi-documents"
import { preferredPath, createMissingVariant, bdaAvailableLayoutPaths, bdaAppearanceStyleGroups, bdaAppearanceStylePath } from "../bda-documents"
import { renderFiles } from "../file-tree"
import { selectFile, selectPreviewBoard } from "../navigation"
import { IniDocument } from "../../ini.ts"
import { importFontFile } from "../skin-fonts"
import { populateTileInspector, setDrawingTile, duplicateSelectedTile, deleteSelectedTile, drawAtlas, atlasPoint, atlasImageSize, scheduleAtlasDraw, commitTile, commitTiles, updateSelectedTile, nextSliceIndex, slicesEditable } from "../tile-editing"
import { isEditing } from "../edit-history"
import { selectStyleResource, showResourceList, renderResourceInspector, renderStyleResourceDetail } from "../resource-inspector"
import { revealSourceFile } from "../source-files"
import { type BdaAppearanceStyleGroup } from "../../bda.ts"
import { tileSliceAt, tileRectFromPoints, moveTileRect, resizeTileSlice, tileCorners, type TilePoint, type TileSlice } from "../../tiles.ts"
import { runFileOperation, adaptArchiveForIos26, showError } from "../file-operations"
import { openPanelCopyDialog, updatePanelCopyForm, copyPanel } from "../panel-copy"
import { inspectorSourceToggle } from "../dom"
import { layoutConversionButton, mobilePanelScaleMode } from "../dom"
import { bindAtlasStretchGuides } from "../atlas-tile-preview"
import type { Rect } from "../../preview-items.ts"

function bindMobileKeyNudge(): void {
  const directions = { up: [0, -1], left: [-1, 0], right: [1, 0], down: [0, 1] } as const
  const handle = mobileKeyNudge.querySelector<HTMLButtonElement>('[data-direction="center"]')!
  for (const [direction, [x, y]] of Object.entries(directions)) {
    mobileKeyNudge.querySelector(`[data-direction="${direction}"]`)!.addEventListener("click", () => moveSelectedKeys(x, y))
  }
  type Drag = {
    id: number; x: number; y: number; dx: number; dy: number; radius: number
    sections: typeof appState.selectedKeySections; path: string; keys: typeof preview.keys
    draft: NonNullable<typeof preview.keyGeometryDraft>
  }
  let drag: Drag | undefined
  const isCurrent = (start: Drag) => start.sections === appState.selectedKeySections && start.path === appState.layoutPath &&
    start.keys === preview.keys && !preview.editDrag && (!preview.keyGeometryDraft || preview.keyGeometryDraft === start.draft)
  const steps = (x: number, y: number) => {
    const pixelsPerStep = 4
    return { dx: Math.trunc(x / pixelsPerStep), dy: Math.trunc(y / pixelsPerStep) }
  }
  const reset = () => {
    if (preview.keyGeometryDraft && preview.keyGeometryDraft === drag?.draft) {
      preview.keyGeometryDraft = undefined
      preview.draw()
    }
    drag = undefined
    handle.style.removeProperty("translate")
  }
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || drag || preview.editDrag || preview.keyGeometryDraft) return
    handle.focus({ preventScroll: true })
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, radius: handle.offsetWidth / 2,
      sections: appState.selectedKeySections, path: appState.layoutPath, keys: preview.keys, draft: new Map() }
    handle.setPointerCapture(event.pointerId)
  })
  handle.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return
    if (!isCurrent(drag)) return reset()
    const x = event.clientX - drag.x, y = event.clientY - drag.y
    const distance = Math.hypot(x, y)
    const scale = distance ? Math.min(1, drag.radius / distance) : 1
    handle.style.translate = `${x * scale}px ${y * scale}px`
    const { dx, dy } = steps(x, y)
    if (dx === drag.dx && dy === drag.dy) return
    drag.dx = dx
    drag.dy = dy
    drag.draft.clear()
    const offset = (rect: Rect): Rect => ({ ...rect, x: rect.x + dx, y: rect.y + dy })
    if (dx || dy) for (const key of drag.keys) {
      if (!drag.sections.includes(key.section)) continue
      drag.draft.set(key.section, { rect: offset(key.rect), touchRect: key.touchRect && offset(key.touchRect) })
    }
    preview.keyGeometryDraft = drag.draft.size ? drag.draft : undefined
    preview.draw()
  })
  handle.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return
    const { x, y, sections } = drag
    const commit = isCurrent(drag) && mobileKeyNudge.getClientRects().length
    reset()
    if (!commit) return
    const { dx, dy } = steps(event.clientX - x, event.clientY - y)
    if (dx || dy) moveSelectedKeys(dx, dy, sections)
  })
  for (const name of ["pointercancel", "lostpointercapture"] as const) {
    handle.addEventListener(name, (event) => { if (drag?.id === event.pointerId) reset() })
  }
  handle.addEventListener("keydown", (event) => {
    if (drag) {
      if (event.key === "Escape") {
        event.preventDefault()
        reset()
      }
      return
    }
    const direction = event.key.slice(5).toLowerCase()
    if (!event.key.startsWith("Arrow") || !Object.hasOwn(directions, direction)) return
    event.preventDefault()
    const [x, y] = directions[direction as keyof typeof directions]
    const step = event.shiftKey ? 10 : 1
    moveSelectedKeys(x * step, y * step, appState.selectedKeySections, event.repeat)
  })
}

/** 源码编辑器、属性字段、主题与方向、资源与键盘图替换。只在启动时由 main.ts 按顺序调用一次。 */
export function wireEditingControls(): void {
  inspectorSourceToggle.addEventListener("click", () => toggleInspectorSource(populateKeyInspector))
  resourceSourceToggle.addEventListener("click", () => toggleInspectorSource(() => {
    if (appState.inspectorTab === "properties") void renderStyleResourceDetail()
  }))
  fontImportInput.addEventListener("change", () => {
    const file = fontImportInput.files?.[0]
    if (file) void importFontFile(file, fontImportInput.dataset.theme)
  })
  source.addEventListener("valueclick", (event) => {
    const detail = (event as CustomEvent<SourceEditorValueClick>).detail
    if (!detail || detail.kind === "action") return
    if (detail.kind === "color") openSourceColorPicker(detail)
    else if (detail.kind === "style" && detail.modifier) openSourceStyleDefinition(detail.value.replace(/^STYLE/i, ""))
    else if (detail.kind === "style") openSourceStylePicker(detail)
  })
  sourceSearch.addEventListener("input", () => {
    appState.sourceSearchIndex = sourceSearch.value.trim() ? 0 : -1
    scheduleSourceSearch()
  })
  sourceSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      closeSourceFind()
      return
    }
    if (event.key !== "Enter") return
    event.preventDefault()
    findSourceMatch(event.shiftKey ? -1 : 1)
  })
  sourceSearchPrevious.addEventListener("click", () => findSourceMatch(-1))
  sourceSearchNext.addEventListener("click", () => findSourceMatch(1))
  sourceFindToggle.addEventListener("click", () => {
    if (appState.sourceFindVisible) closeSourceFind()
    else openSourceFind()
  })
  window.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") return
    if (!settingsWorkspace.hidden || sourceEditor.hidden) return
    event.preventDefault()
    openSourceFind()
  })
  sourceReplaceToggle.addEventListener("click", () => {
    const expanded = sourceReplaceRow.hidden
    sourceReplaceRow.hidden = !expanded
    sourceReplaceToggle.setAttribute("aria-expanded", String(expanded))
    sourceReplaceToggle.title = sourceReplaceToggle.ariaLabel = expanded ? "收起替换" : "展开替换"
    syncSourceFindBarOffset()
    if (expanded) sourceReplacement.focus()
  })
  sourceReplace.addEventListener("click", () => replaceSourceMatches(false))
  sourceReplaceAll.addEventListener("click", () => replaceSourceMatches(true))
  sourceReplacement.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    replaceSourceMatches(event.metaKey || event.ctrlKey)
  })
  for (const field of keyFields) {
    field.addEventListener("input", () => {
      updateSelectedKey(field)
    })
  }
  for (const field of keyboardFields) {
    field.addEventListener("change", () => updateKeyboard(field))
  }
  for (const field of toolbarFields) {
    field.addEventListener("change", () => updateToolbar(field))
  }
  for (const field of skinFields) {
    field.addEventListener("change", () => updateSkinInfo(field))
  }
  for (const field of gapFields) {
    field.addEventListener("change", () => applyExactGap(field))
  }
  quickInspector.addEventListener("keydown", (event) => {
    const field = event.target
    if (!(field instanceof HTMLInputElement)) return
    if (!shouldClearMixedInput(event.key, field.placeholder, field.disabled)) return
    event.preventDefault()
    field.value = ""
    field.placeholder = ""
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
  for (const button of layoutActionButtons) {
    button.addEventListener("click", () => applyLayoutAction(button.dataset.layoutAction ?? ""))
  }
  bindMobileKeyNudge()
  mobileKeyCopy.addEventListener("click", () => duplicateSelectedKeys())
  mobileKeyDelete.addEventListener("click", () => deleteSelectedKeys())
  for (const button of inspectorTabButtons) {
    button.addEventListener("click", () => {
      const tab = button.dataset.inspectorTab
      appState.inspectorTab = tab === "source" ? "source" : tab === "ai" ? "ai" : "properties"
      if (mobilePortraitQuery.matches) {
        if (appState.inspectorTab !== "properties" && document.documentElement.dataset.mobilePanel === "collapsed") resizeMobileInspector(50)
        setMobilePane("inspector")
      }
      updateInspectorView()
      if (!quickInspector.hidden) populateKeyInspector()
      if (appState.inspectorTab === "source") scrollSelectedSource()
      if (!aiDesignPanel.hidden) {
        void ensureAiChat()
          .catch((error) => { aiDesignStatus.textContent = aiDesignErrorMessage(error) })
      }
    })
  }
  for (const control of [theme, orientation]) {
    control.addEventListener("change", () => {
      const browsing = control === theme && appState.resourceConfigActive
      const archive = appState.archive
      const otherOrientation = orientation.value === "port" ? "land" : "port"
      let path = preferredPath()
      // 切换外观或横竖屏时，搜狗皮肤停留在当前键盘（概览里选的可能不是 9 / 26 键）。
      if (appState.archive?.format === "ssf") {
        return switchSsfPreviewLayout(path.replace(/[^/]+$/, appState.layoutPath.split("/").pop()!))
      }
      if (archive?.format === "sxi") {
        if (browsing && !preferredPalmBoard()) orientation.value = otherOrientation
        return switchPalmLayout(control === theme && !browsing)
      }
      if (control === theme && archive) {
        // 外观目录已就绪；在目标外观中选择可用布局，不补复制单个布局。
        const layouts = () => {
          if (archive.format === "bda") return bdaAvailableLayoutPaths()
          const prefix = `${theme.value}/skin/${orientation.value}/`
          return archive.names().filter(name => name.startsWith(prefix) && /^(?!gen\.ini$)[^/]+\.ini$/i.test(name.slice(prefix.length)))
        }
        const shown = /^(light|dark)\/skin\/(port|land)\/([^/]+\.ini)$/i.exec(appState.layoutPath)
        const counterpart = shown && `${theme.value}/skin/${orientation.value}/${shown[3]}`
        let paths = layouts()
        if (counterpart && shown[1] !== theme.value && !paths.includes(counterpart) && !browsing) {
          const target = theme.value
          theme.value = shown[1]
          updateDevicePreview()
          syncSegmentedControls()
          showMissingThemeLayout(target)
          return
        }
        if (!paths.length) {
          const previous = orientation.value
          orientation.value = otherOrientation
          paths = layouts()
          if (!paths.length) orientation.value = previous
        }
        path = counterpart && paths.includes(counterpart) ? counterpart : paths.includes(preferredPath()) ? preferredPath() : paths[0] ?? path
        if (!paths.length) renderFiles()
      } else if (!createMissingVariant(path)) return
      let selected = false
      if (appState.archive?.format === "bda") {
        renderFiles()
        if (bdaAvailableLayoutPaths().includes(path)) {
          selectPreviewBoard(path, true)
          selected = true
        }
      } else if (appState.archive?.names().includes(path)) {
        appState.layoutPath = path
        appState.layoutDocument = IniDocument.parse(appState.archive.getText(path))
        appState.selectedKeySections = []
        preview.setSelected([])
        renderFiles()
        selectPreviewBoard(path, true)
        selected = true
      }
      updateDevicePreview()
      syncSegmentedControls()
      if (!selected) refreshPreview()
    })
  }
  mode.addEventListener("change", () => {
    applyModeState()
    if (appState.resourceConfigActive) {
      renderResourceInspector()
      if (appState.resourceInspectorMode === "style" && appState.selectedStyleID) void renderStyleResourceDetail()
      populateTileInspector()
    }
    else populateKeyInspector()
    eventLog.textContent = ""
  })
  // 只读表单里的禁用控件仍接收指针（components.css），点击统一提示切换模式。
  document.addEventListener("pointerdown", (event) => {
    const target = event.target instanceof Element ? event.target.closest(":disabled") : null
    if (!target?.closest('.ui-form[data-readonly="true"]')) return
    event.preventDefault()
    requestEditMode()
  })
  for (const button of modeChoiceButtons) {
    button.addEventListener("click", () => selectChoice(mode, button.dataset.modeChoice ?? "preview"))
  }
  for (const button of mobileChoiceButtons) {
    button.addEventListener("click", () => {
      const choice = button.dataset.mobileChoice
      const select = choice === "mode" ? mode : choice === "theme" ? theme : orientation
      const values = Array.from(select.options).map((option) => option.value)
      const next = values[(values.indexOf(select.value) + 1) % values.length]
      selectChoice(select, next)
    })
  }
  for (const button of [toggleGuides, mobilePreviewGuides]) {
    button.addEventListener("click", () => setGuidesVisible(!appState.guidesVisible))
  }
  newTileButton.addEventListener("click", () => {
    if (!appState.selectedResourcePath || !isEditing()) return
    setDrawingTile(!appState.drawingTile)
  })
  duplicateTileButton.addEventListener("click", duplicateSelectedTile)
  deleteTileButton.addEventListener("click", deleteSelectedTile)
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
    if (!bdaAppearanceStyleGroups.some(([value]) => value === group)) return
    source.commit()
    appState.selectedBdaStyleGroup = group
    renderFiles()
    selectFile(bdaAppearanceStylePath(group), "overview", "style")
  })
  bdaTileUsage.addEventListener("change", () => {
    appState.selectedTileIndex = Number(bdaTileUsage.value)
    populateTileInspector()
    drawAtlas()
  })
  for (const button of tileModeButtons) {
    button.addEventListener("click", () => {
      appState.tileMode = button.dataset.tileMode === "move" ? "move" : "select"
      tileModeButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)))
      setDrawingTile(false)
    })
  }
  const updateTileSelection = (indices: number[], primary = indices.at(-1)) => {
    appState.atlasFeedback = ""
    appState.selectedTileIndex = primary
    appState.selectedTileGroup = indices.length > 1 ? indices : []
    updateSourceHighlight()
    if (primary !== undefined) requestAnimationFrame(scrollSelectedSource)
    populateTileInspector()
    drawAtlas()
  }
  const canTransformTiles = () => isEditing() && slicesEditable()
  const chooseTile = (index: number | undefined, event: PointerEvent) => {
    const { selectedTileIndex, selectedTileGroup, slices } = appState
    const additive = event.ctrlKey || event.metaKey
    const current = selectedTileGroup.length ? selectedTileGroup : selectedTileIndex === undefined ? [] : [selectedTileIndex]
    const selected = new Set(additive ? current : [])
    const anchor = slices.findIndex(slice => slice.index === (appState.tileSelectionAnchor ?? selectedTileIndex))
    const end = slices.findIndex(slice => slice.index === index)
    if (event.shiftKey && anchor >= 0 && end >= 0) {
      for (const slice of slices.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)) selected.add(slice.index)
      appState.tileSelectionAnchor = slices[anchor].index
    } else if (index !== undefined) {
      if (selected.has(index)) selected.delete(index)
      else selected.add(index)
      appState.tileSelectionAnchor = index
    } else if (additive || event.shiftKey) return
    else appState.tileSelectionAnchor = undefined
    updateTileSelection([...selected], index !== undefined && selected.has(index) ? index : undefined)
  }
  const startTransform = (event: PointerEvent, point: TilePoint, slice: TileSlice, corner?: number) => {
    const indices = appState.selectedTileGroup
    const slices = indices.length ? appState.slices.filter(item => indices.includes(item.index)) : [slice]
    appState.tileTransform = { pointerId: event.pointerId, start: point, slices, corner }
    atlasCanvas.setPointerCapture(event.pointerId)
  }
  atlasCanvas.tabIndex = 0
  const atlasFigure = atlasCanvas.parentElement!
  atlasFigure.addEventListener("pointerdown", (event) => {
    if ((!appState.resourceConfigActive && !appState.atlasStyleEdit) || event.button !== 0 || !event.isPrimary || atlasCanvas.hidden) return
    const onCanvas = event.target === atlasCanvas
    const point = atlasPoint(event)
    if (appState.drawingTile && onCanvas && canTransformTiles()) {
      atlasCanvas.focus({ preventScroll: true })
      appState.tileDragStart = point
      appState.tileDraft = undefined
      atlasCanvas.setPointerCapture(event.pointerId)
      return
    }
    const modified = event.ctrlKey || event.metaKey || event.shiftKey
    const selected = appState.slices.find(slice => slice.index === appState.selectedTileIndex)
    if (!modified && selected && canTransformTiles() && appState.atlasGuidesVisible && !appState.drawingTile) {
      const scale = atlasImageSize()[0] / atlasCanvas.getBoundingClientRect().width
      const [, , width, height] = selected.source
      const radius = event.pointerType === "touch" ? 22 : 6
      const corner = tileCorners(selected.source).findIndex(({ x, y }) =>
        Math.abs(point.x - x) <= Math.min(radius * scale, width / 3) &&
        Math.abs(point.y - y) <= Math.min(radius * scale, height / 3))
      if (corner >= 0) {
        atlasCanvas.focus({ preventScroll: true })
        startTransform(event, point, selected, corner)
        return
      }
    }
    if (!onCanvas) return
    atlasCanvas.focus({ preventScroll: true })
    if (appState.archive?.format === "bda") return
    const hit = tileSliceAt(appState.slices, point)
    if (!modified && appState.tileMode === "move" && hit && canTransformTiles()) {
      if (!appState.selectedTileGroup.includes(hit.index)) chooseTile(hit.index, event)
      startTransform(event, point, hit)
    } else chooseTile(hit?.index, event)
  })
  atlasCanvas.addEventListener("contextmenu", event => { if (event.ctrlKey) event.preventDefault() })
  const updateTileDrag = (event: PointerEvent) => {
    if (!atlasCanvas.hasPointerCapture(event.pointerId) || !canTransformTiles()) return
    const point = atlasPoint(event)
    const [width, height] = atlasImageSize()
    if (appState.tileDragStart && appState.drawingTile) {
      appState.tileDraft = tileRectFromPoints(appState.tileDragStart, point)
    } else {
      const drag = appState.tileTransform
      if (!drag || drag.pointerId !== event.pointerId) return
      const dx = Math.round(point.x - drag.start.x)
      const dy = Math.round(point.y - drag.start.y)
      const corner = drag.corner
      appState.movingTiles = !dx && !dy ? [] : drag.slices.map(slice => {
        if (corner !== undefined) {
          const origin = tileCorners(slice.source)[corner]
          return resizeTileSlice(slice, corner, { x: origin.x + dx, y: origin.y + dy })
        }
        const source = moveTileRect(slice.source, dx, dy, width, height)
        const inner = slice.inner && moveTileRect(slice.inner, source[0] - slice.source[0], source[1] - slice.source[1], width, height)
        return { ...slice, source, inner }
      })
    }
    scheduleAtlasDraw()
  }
  atlasCanvas.addEventListener("pointermove", updateTileDrag)
  atlasCanvas.addEventListener("pointerup", (event) => {
    if (!atlasCanvas.hasPointerCapture(event.pointerId)) return
    updateTileDrag(event)
    const { tileDraft, movingTiles } = appState
    setDrawingTile(false)
    if (tileDraft) commitTile({ index: nextSliceIndex(), source: tileDraft })
    else if (movingTiles.length) commitTiles(movingTiles, true)
  })
  for (const type of ["pointercancel", "lostpointercapture"]) {
    atlasCanvas.addEventListener(type, () => {
      if (appState.tileTransform || appState.tileDragStart) setDrawingTile(false)
    })
  }
  document.addEventListener("keydown", (event) => {
    const target = event.target as Element | null
    if (event.defaultPrevented || !target?.closest("#atlas-editor-dialog[open]") || target.closest("input, textarea, select, [contenteditable]")) return
    if (event.key === "Escape" && (appState.tileTransform || appState.tileDragStart)) {
      event.preventDefault()
      setDrawingTile(false)
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a" && slicesEditable()) {
      event.preventDefault()
      const indices = appState.slices.map(slice => slice.index)
      updateTileSelection(indices, appState.selectedTileIndex ?? indices[0])
    }
  })
  for (const field of [...tileSourceFields, ...tileInnerFields]) {
    field.addEventListener("change", updateSelectedTile)
  }
  bindAtlasStretchGuides({ schedule: scheduleAtlasDraw, draw: drawAtlas, commit: commitTile })
  skinState.addEventListener("change", () => {
    const state = skinState.value ? Number(skinState.value) : undefined
    activateSkinState(state)
  })
  panelScaleButton.addEventListener("click", openPanelCopyDialog)
  layoutConversionButton.addEventListener("click", () => {
    const archive = appState.archive
    void import("../layout-conversion").then(({ openLayoutConversionDialog }) => {
      if (archive === appState.archive) openLayoutConversionDialog()
    }).catch(error => showError(error, "加载布局转换"))
  })
  // 适配走撤销栈，不再确认（DESIGN.md §7）。
  adaptIos26Button.addEventListener("click", () => void runFileOperation("适配 iOS 26", adaptArchiveForIos26))
  bindDialog(panelScaleDialog)
  panelCopySource.addEventListener("input", () => {
    panelTargetWidth.value = ""
    panelTargetHeight.value = ""
    updatePanelCopyForm()
  })
  panelCopyTarget.addEventListener("input", updatePanelCopyForm)
  panelScaleEnabled.addEventListener("change", updatePanelCopyForm)
  mobilePanelScaleMode.addEventListener("change", () => {
    panelScaleEnabled.checked = mobilePanelScaleMode.value === "scale"
    updatePanelCopyForm()
  })
  panelScaleForm.addEventListener("submit", (event) => {
    if ((event.submitter as HTMLButtonElement | null)?.value !== "copy") return
    event.preventDefault()
    closeDialog(panelScaleDialog)
    void runFileOperation("复制面板", copyPanel)
  })
  candidateArea.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLElement && event.target.id === "candidate-input" && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault()
      event.target.click()
    }
  })
  candidateArea.addEventListener("click", (event) => {
    if (!isEditing()) return
    if (event.target instanceof Element && event.target.closest("#toolbar-preview")) return
    const inputRegion = event.target instanceof Element && Boolean(event.target.closest("#candidate-input"))
    if (inputRegion) appState.textStyleTarget = "input"
    selectCandidateBar(inputRegion)
  })
}
