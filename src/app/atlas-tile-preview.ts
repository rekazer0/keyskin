import { element } from "../dom-element.ts"
import { drawNineSliceImage, nineSliceRegion, nineSliceSampleScale } from "../preview-draw.ts"
import { offsetTileStretchGuide, resizeTileSlice, tileCorners, tilePreviewDestination, tileStretchMargins, tileStretchSample, type TileRect, type TileSlice } from "../tiles.ts"
import { tileInnerFields, tileSourceFields, tilePreview, tilePreviewGuides, tilePreviewWrap } from "./dom"
import { isEditing } from "./edit-history"
import { appState } from "./state"

const sides = ["左", "上", "右", "下"]
const [stretchWidth, stretchHeight] = tileStretchSample

type PreviewRect = ReturnType<typeof tilePreviewDestination>
let resizing: { source: TileRect; destination: PreviewRect; index: number } | undefined
let drawnDestination: PreviewRect | undefined

export function drawAtlasTilePreview(slice: TileSlice | undefined, image: CanvasImageSource | undefined, editable: boolean): void {
  tilePreviewWrap.hidden = !slice
  const { clientWidth, clientHeight, height: previewHeight } = tilePreview
  const mobile = tilePreviewWrap.closest("[data-mobile-atlas]")
  const previewWidth = mobile && clientWidth && clientHeight ? Math.round(previewHeight * clientWidth / clientHeight) : previewHeight
  if (tilePreview.width !== previewWidth) tilePreview.width = previewWidth
  const context = tilePreview.getContext("2d")
  context?.clearRect(0, 0, tilePreview.width, tilePreview.height)
  if (!context || !slice || !image || slice.source[2] <= 0 || slice.source[3] <= 0) {
    tilePreviewGuides.hidden = true
    return
  }
  const [x, y, width, height] = slice.source
  const { inner } = slice
  const margins = inner && tileStretchMargins(slice.source, inner)
  const stretch = inner && inner[2] > 0 && inner[3] > 0 && margins?.every(value => value >= 0)
  let destination = tilePreviewDestination(stretch ? width * stretchWidth : width, stretch ? height * stretchHeight : height, previewWidth, previewHeight)
  if (resizing && resizing.index === slice.index) {
    const { source, destination: original } = resizing
    const sx = original.width / source[2], sy = original.height / source[3]
    destination = { x: original.x + (x - source[0]) * sx, y: original.y + (y - source[1]) * sy,
      width: width * sx, height: height * sy }
  }
  drawnDestination = destination
  context.imageSmoothingEnabled = false
  const visual = { image, source: slice.source, inner: margins && inner && [margins[0], margins[1], inner[2], inner[3]] as TileRect }
  if (stretch) drawNineSliceImage(context, visual, destination, undefined, true)
  else context.drawImage(image, x, y, width, height, destination.x, destination.y, destination.width, destination.height)
  context.lineWidth = 2
  context.strokeStyle = getComputedStyle(tilePreview).getPropertyValue("--accent").trim()
  context.strokeRect(destination.x + 1, destination.y + 1, destination.width - 2, destination.height - 2)

  tilePreviewGuides.hidden = !editable || !appState.atlasEdits
  if (tilePreviewGuides.hidden) return
  const cssScale = Math.min(clientWidth / previewWidth, clientHeight / previewHeight)
  Object.assign(tilePreviewGuides.style, {
    left: `${(clientWidth - previewWidth * cssScale) / 2 + destination.x * cssScale}px`,
    top: `${(clientHeight - previewHeight * cssScale) / 2 + destination.y * cssScale}px`,
    width: `${destination.width * cssScale}px`, height: `${destination.height * cssScale}px`,
  })
  const canResize = appState.archive?.format !== "ssf" || /\.png$/i.test(appState.selectedResourcePath)
  for (const button of tilePreviewGuides.querySelectorAll<HTMLButtonElement>("button")) {
    button.disabled = !isEditing()
    button.hidden = Boolean(button.dataset.guide ? !stretch : !canResize)
  }
  if (!stretch || !margins) return
  const [left, top, w, h] = nineSliceRegion(visual, destination, true)
  const positions = [left, top, left + w, top + h]
  for (const [index, node] of Array.from(tilePreviewGuides.querySelectorAll("[data-guide]")).entries()) {
    const guide = node as HTMLButtonElement
    const axis = index % 2
    const size = axis ? destination.height : destination.width
    guide.style[axis ? "top" : "left"] = `${positions[index] / size * 100}%`
    guide.setAttribute("aria-valuenow", String(margins[index]))
    guide.setAttribute("aria-valuemax", String(slice.source[axis + 2] - margins[(index + 2) % 4] - 1))
  }
}

export function bindAtlasStretchGuides({ schedule, draw, commit }: {
  schedule(): void
  draw(): void
  commit(slice: TileSlice): void
}): void {
  const current = () => appState.slices.find(slice => slice.index === appState.selectedTileIndex)
  const syncFields = (slice: TileSlice) => {
    slice.source.forEach((value, i) => { tileSourceFields[i].value = String(value) })
    const margins = slice.inner && tileStretchMargins(slice.source, slice.inner)
    tileInnerFields.forEach((field, i) => { field.value = margins ? String(margins[i]) : "" })
  }
  let dragging = false
  const corners = ["nw", "ne", "sw", "se"]
  for (const [i, side] of [...sides, "左上", "右上", "左下", "右下"].entries()) {
    const corner = i >= sides.length
    const index = i % 4
    const axis = index % 2
    const guide = element("button", "ui-canvas-layer-grip")
    guide.type = "button"
    if (corner) {
      guide.dataset.grip = corners[index]
      guide.setAttribute("aria-label", `调整切片${side}角`)
    } else {
      guide.dataset.guide = axis ? "y" : "x"
      guide.setAttribute("role", "slider")
      guide.setAttribute("aria-label", `拉伸 ${side}辅助线`)
      guide.setAttribute("aria-orientation", axis ? "vertical" : "horizontal")
      guide.setAttribute("aria-valuemin", "0")
    }
    let drag: { id: number; update(event: PointerEvent): TileSlice; slice: TileSlice; draft: TileSlice; edits: typeof appState.atlasEdits } | undefined
    const offsetGuide = (slice: TileSlice, delta: number): TileSlice => ({
      ...slice, inner: offsetTileStretchGuide(slice.source, slice.inner!, index, delta),
    })
    const resize = (slice: TileSlice, dx: number, dy: number) => {
      const origin = tileCorners(slice.source)[index]
      return resizeTileSlice(slice, index, { x: origin.x + dx, y: origin.y + dy })
    }
    const changed = (a: TileSlice, b: TileSlice) => corner ? a.source.some((v, i) => v !== b.source[i]) : a.inner!.some((v, i) => v !== b.inner![i])
    const position = (event: PointerEvent) => axis ? event.clientY : event.clientX
    const canStart = () => !dragging && !appState.tileTransform && !appState.tileDragStart && !guide.disabled && !tilePreviewGuides.hidden
    const stillCurrent = (active: NonNullable<typeof drag>) => appState.atlasEdits === active.edits && current() === active.slice
    guide.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary || !canStart()) return
      event.preventDefault()
      guide.focus({ preventScroll: true })
      const slice = current()
      if (!slice || (!corner && !slice.inner) || !drawnDestination) return
      const box = tilePreviewGuides.getBoundingClientRect()
      const scale = nineSliceSampleScale(slice.source, box)[axis]
      if (!scale) return
      if (!box.width || !box.height) return
      if (corner) resizing = { source: slice.source, destination: drawnDestination, index: slice.index }
      const update = (next: PointerEvent) => corner
        ? resize(slice, (next.clientX - event.clientX) * slice.source[2] / box.width,
          (next.clientY - event.clientY) * slice.source[3] / box.height)
        : offsetGuide(slice, (position(next) - position(event)) / scale)
      drag = { id: event.pointerId, update, slice, draft: slice, edits: appState.atlasEdits }
      dragging = true
      guide.setPointerCapture(event.pointerId)
    })
    guide.addEventListener("pointermove", event => {
      if (!drag || drag.id !== event.pointerId || !stillCurrent(drag)) return
      drag.draft = drag.update(event)
      appState.movingTiles = [drag.draft]
      syncFields(drag.draft)
      schedule()
    })
    const finish = (cancel: boolean) => {
      if (!drag) return
      const active = drag
      drag = undefined
      resizing = undefined
      dragging = false
      if (guide.hasPointerCapture(active.id)) guide.releasePointerCapture(active.id)
      if (!stillCurrent(active)) return
      appState.movingTiles = []
      if (!cancel && changed(active.draft, active.slice)) commit(active.draft)
      else { syncFields(active.slice); draw() }
    }
    guide.addEventListener("pointerup", event => {
      if (drag?.id === event.pointerId) {
        drag.draft = drag.update(event)
        finish(false)
      }
    })
    for (const type of ["pointercancel", "lostpointercapture"]) guide.addEventListener(type, () => finish(true))
    guide.addEventListener("keydown", event => {
      if (event.key === "Escape" && drag) {
        event.preventDefault()
        event.stopPropagation()
        finish(true)
        return
      }
      const step = event.shiftKey ? 10 : 1
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0
      const delta = axis ? dy : dx
      const slice = current()
      if (!slice || !canStart() || (corner ? !dx && !dy : !delta || !slice.inner)) return
      event.preventDefault()
      const draft = corner ? resize(slice, dx, dy) : offsetGuide(slice, delta)
      if (changed(draft, slice)) commit(draft)
    })
    tilePreviewGuides.append(guide)
  }
  new ResizeObserver(() => {
    if (!tilePreviewWrap.hidden && tilePreviewWrap.closest("dialog[open]")) draw()
  }).observe(tilePreviewWrap)
}
