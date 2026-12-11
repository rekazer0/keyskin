import { createAtlasWorkspace } from "../atlas-workspace"
import { type Change } from "../history.ts"
import { moveTileRect, resizeTileSlice, tileCorners, tileRectFromPoints, tileSliceAt, type TilePoint, type TileRect, type TileSlice } from "../tiles.ts"
import { bindAtlasStretchGuides } from "./atlas-tile-preview"
import { scrollSelectedSource } from "./config-context"
import { atlasCanvas, bdaTileUsage, deleteTileButton, duplicateTileButton, newTileButton, resourceBackButton, tileInnerFields, tileModeButtons, tileSourceFields } from "./dom"
import { commitBatch, isEditing, updateDirty } from "./edit-history"
import { canvasToPngBytes, pngImage, runFileOperation, showError } from "./file-operations"
import { renderResourceInspector, selectResourceImage } from "./resource-entry"
import { resourceRootPath } from "./config-context"
import { updateSourceHighlight } from "./source-panel"
import { appState } from "./state"
import {
  atlasImageSize,
  atlasPoint,
  autoSliceSelectedImage,
  commitTile,
  commitTiles,
  deleteSelectedTile,
  drawAtlas,
  duplicateSelectedTile,
  finishAtlasEdits,
  loadAtlasDraft,
  nextSliceIndex,
  populateTileInspector,
  scheduleAtlasDraw,
  setDrawingTile,
  slicesEditable,
  stepAtlasHistory,
  tileGeometryEditable,
  toggleAtlasGuides,
  updateSelectedTile,
  uploadAtlasImage,
} from "./tile-editing"

let wired = false

export async function mountAtlasWorkspace(): Promise<ReturnType<typeof createAtlasWorkspace>> {
  await loadAtlasDraft()
  return createAtlasWorkspace({
    begin: () => { appState.atlasEdits = new Map() },
    finish: (action) => {
      const reference = appState.atlasStyleEdit
      const { selectedResourcePath, selectedTileIndex, selectedTileGroup, bdaTileUsages } = appState
      appState.atlasStyleEdit = undefined
      finishAtlasEdits(action === "save", () => {
        if (action === "source" && selectedTileIndex !== undefined) {
          const archive = appState.archive
          void import("./resource-image-preview").then(({ openResourceImageParameters }) => {
            if (appState.archive === archive && appState.selectedResourcePath === selectedResourcePath) {
              openResourceImageParameters(selectedResourcePath, selectedTileIndex, bdaTileUsages.find(usage => usage.index === selectedTileIndex))
            }
          }).catch(error => showError(error, "加载图片参数"))
        } else if (reference) reference.restore()
        else if (appState.selectedResourcePath) resourceBackButton.click()
      }, reference && (() => reference.save(selectedTileGroup.length ? undefined : selectedTileIndex)))
      if (action === "styles") reference?.allStyles?.()
    },
    autoSlice: () => { void autoSliceSelectedImage() },
    upload: uploadAtlasImage,
    guides: toggleAtlasGuides,
    redraw: scheduleAtlasDraw,
    history: stepAtlasHistory,
    stretch: (enabled) => {
      const slice = appState.slices.find(item => item.index === appState.selectedTileIndex)
      if (!slice || !isEditing() || appState.archive?.format === "bda") return
      const [x, y, width, height] = slice.source
      const left = Math.floor(width / 4), top = Math.floor(height / 4)
      commitTile({ index: slice.index, source: slice.source, ...(enabled ? { inner: [x + left, y + top, width - left * 2, height - top * 2] as TileRect } : {}) })
    },
    copy: () => {
      const path = appState.selectedResourceGalleryPath
      if (!appState.archive?.isImage(path) || !isEditing()) return
      const base = path.replace(/\.png$/i, "")
      let target = `${base}_copy`
      for (let index = 2; appState.archive.getBytes(`${target}.png`) || appState.archive.getBytes(`${target}.til`); index++) target = `${base}_copy${index}`
      const changes: Change[] = ["png", "til"].flatMap(extension => {
        const bytes = appState.archive!.getBytes(`${base}.${extension}`)
        return bytes ? [{ kind: "bytes" as const, path: `${target}.${extension}`, after: bytes.slice() }] : []
      })
      commitBatch(changes)
      renderResourceInspector()
      selectResourceImage(`${target}.png`)
      updateDirty()
    },
    create: (name, width, height) => {
      if (!appState.archive || !isEditing()) return "交互预览中无法编辑"
      if (!/^[^\\/:*?"<>|]+\.png$/i.test(name) || name.startsWith(".")) return "请输入有效的 PNG 文件名"
      const size = [width, height]
      if (size.some(n => !Number.isInteger(n) || n < 1 || n > 8192)) return "宽高必须是 1 至 8192 的整数"
      const base = appState.selectedResourceGalleryPath.substring(0, appState.selectedResourceGalleryPath.lastIndexOf("/")) || resourceRootPath()
      const path = `${base}/${name}`
      if (appState.archive.getBytes(path)) return "同名图片已存在"
      const targetArchive = appState.archive
      const canvas = document.createElement("canvas")
      canvas.width = size[0]; canvas.height = size[1]
      void canvasToPngBytes(canvas).then(bytes => runFileOperation("新建图片", async () => {
        if (appState.archive !== targetArchive || !isEditing()) return false
        commitBatch([{ kind: "bytes", path, after: bytes }])
        renderResourceInspector()
        selectResourceImage(path)
        updateDirty()
        return true
      })).catch(error => showError(error, "新建图片"))
    },
    import: (files) => {
      if (!appState.archive || !isEditing() || !files.length) return
      const targetArchive = appState.archive
      const base = appState.selectedResourceGalleryPath.substring(0, appState.selectedResourceGalleryPath.lastIndexOf("/")) || resourceRootPath()
      void runFileOperation("导入图片目录", async () => {
        const changes: Array<Extract<Change, { kind: "bytes" }>> = []
        const paths = new Set<string>()
        for (const file of files) {
          const relative = file.webkitRelativePath.split("/").slice(1).join("/") || file.name
          if (relative.split("/").some(part => part === ".." || !part)) throw new Error("无效的资源路径")
          const path = `${base}/${relative}`
          if (paths.has(path)) throw new Error(`目录中存在重名资源：${relative}`)
          paths.add(path)
          const bytes = new Uint8Array(await file.arrayBuffer())
          if (/\.png$/i.test(file.name)) {
            const bitmap = await pngImage(bytes)
            bitmap.close()
          }
          changes.push({ kind: "bytes", path, before: targetArchive.getBytes(path)?.slice(), after: bytes })
        }
        if (appState.archive !== targetArchive || !isEditing()) return false
        commitBatch(changes)
        renderResourceInspector()
        const image = changes.find(change => /\.png$/i.test(change.path))
        if (image) selectResourceImage(image.path)
        updateDirty()
        return true
      })
    },
  })
}

export function wireTileEditing(): void {
  if (wired) return
  wired = true
  newTileButton.addEventListener("click", () => {
    if (!appState.selectedResourcePath || !isEditing()) return
    setDrawingTile(!appState.drawingTile)
  })
  duplicateTileButton.addEventListener("click", duplicateSelectedTile)
  deleteTileButton.addEventListener("click", deleteSelectedTile)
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
  const canResizeTiles = () => isEditing() && tileGeometryEditable() && (appState.archive?.format !== "ssf" || /\.png$/i.test(appState.selectedResourcePath))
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
    if (!modified && selected && canResizeTiles() && appState.atlasGuidesVisible && !appState.drawingTile) {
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
    if (!atlasCanvas.hasPointerCapture(event.pointerId) || !canResizeTiles()) return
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
}
