import { element } from "../dom-element.ts"
import { drawNineSliceImage, nineSliceRegion, nineSliceSampleScale } from "../preview-draw.ts"
import { offsetTileStretchGuide, tilePreviewDestination, tileStretchMargins, tileStretchSample, type TileRect, type TileSlice } from "../tiles.ts"
import { tileInnerFields, tilePreview, tilePreviewGuides, tilePreviewWrap } from "./dom"
import { isEditing } from "./edit-history"
import { appState } from "./state"

const sides = ["左", "上", "右", "下"]
const [stretchWidth, stretchHeight] = tileStretchSample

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
  const destination = tilePreviewDestination(stretch ? width * stretchWidth : width, stretch ? height * stretchHeight : height, previewWidth, previewHeight)
  context.imageSmoothingEnabled = false
  const visual = { image, source: slice.source, inner: margins && inner && [margins[0], margins[1], inner[2], inner[3]] as TileRect }
  if (stretch) drawNineSliceImage(context, visual, destination, undefined, true)
  else context.drawImage(image, x, y, width, height, destination.x, destination.y, destination.width, destination.height)
  context.lineWidth = 2
  context.strokeStyle = getComputedStyle(tilePreview).getPropertyValue("--accent").trim()
  context.strokeRect(destination.x + 1, destination.y + 1, destination.width - 2, destination.height - 2)

  tilePreviewGuides.hidden = !stretch || !editable || !appState.atlasEdits
  if (tilePreviewGuides.hidden || !margins) return
  const cssScale = Math.min(clientWidth / previewWidth, clientHeight / previewHeight)
  Object.assign(tilePreviewGuides.style, {
    left: `${(clientWidth - destination.width * cssScale) / 2}px`,
    top: `${(clientHeight - destination.height * cssScale) / 2}px`,
    width: `${destination.width * cssScale}px`, height: `${destination.height * cssScale}px`,
  })
  const [left, top, w, h] = nineSliceRegion(visual, destination, true)
  const positions = [left, top, left + w, top + h]
  for (const [index, node] of Array.from(tilePreviewGuides.children).entries()) {
    const guide = node as HTMLButtonElement
    const axis = index % 2
    const size = axis ? destination.height : destination.width
    guide.style[axis ? "top" : "left"] = `${positions[index] / size * 100}%`
    guide.setAttribute("aria-valuenow", String(margins[index]))
    guide.setAttribute("aria-valuemax", String(slice.source[axis + 2] - margins[(index + 2) % 4] - 1))
    guide.disabled = !isEditing()
  }
}

export function bindAtlasStretchGuides({ schedule, draw, commit }: {
  schedule(): void
  draw(): void
  commit(slice: TileSlice): void
}): void {
  const current = () => appState.slices.find(slice => slice.index === appState.selectedTileIndex)
  const syncFields = (slice: TileSlice) => {
    if (slice.inner) tileStretchMargins(slice.source, slice.inner).forEach((value, index) => { tileInnerFields[index].value = String(value) })
  }
  let dragging = false
  for (const [index, side] of sides.entries()) {
    const axis = index % 2
    const guide = element("button", "ui-canvas-layer-grip")
    guide.type = "button"
    guide.dataset.guide = axis ? "y" : "x"
    guide.setAttribute("role", "slider")
    guide.setAttribute("aria-label", `拉伸 ${side}辅助线`)
    guide.setAttribute("aria-orientation", axis ? "vertical" : "horizontal")
    guide.setAttribute("aria-valuemin", "0")
    let drag: { id: number; start: number; scale: number; slice: TileSlice; draft: TileSlice; edits: typeof appState.atlasEdits } | undefined
    const offset = (slice: TileSlice, delta: number): TileSlice => ({
      ...slice, inner: offsetTileStretchGuide(slice.source, slice.inner!, index, delta),
    })
    const position = (event: PointerEvent) => axis ? event.clientY : event.clientX
    const canStart = () => !dragging && !appState.tileTransform && !appState.tileDragStart && !guide.disabled && !tilePreviewGuides.hidden
    const stillCurrent = (active: NonNullable<typeof drag>) => appState.atlasEdits === active.edits && current() === active.slice
    guide.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary || !canStart()) return
      event.preventDefault()
      guide.focus({ preventScroll: true })
      const slice = current()
      if (!slice?.inner) return
      const box = tilePreviewGuides.getBoundingClientRect()
      const scale = nineSliceSampleScale(slice.source, box)[axis]
      if (!scale) return
      drag = { id: event.pointerId, start: position(event), scale, slice, draft: slice, edits: appState.atlasEdits }
      dragging = true
      guide.setPointerCapture(event.pointerId)
    })
    guide.addEventListener("pointermove", event => {
      if (!drag || drag.id !== event.pointerId || !stillCurrent(drag)) return
      drag.draft = offset(drag.slice, (position(event) - drag.start) / drag.scale)
      appState.movingTiles = [drag.draft]
      syncFields(drag.draft)
      schedule()
    })
    const finish = (cancel: boolean) => {
      if (!drag) return
      const active = drag
      drag = undefined
      dragging = false
      if (guide.hasPointerCapture(active.id)) guide.releasePointerCapture(active.id)
      if (!stillCurrent(active)) return
      appState.movingTiles = []
      if (!cancel && active.draft.inner!.some((value, i) => value !== active.slice.inner![i])) commit(active.draft)
      else { syncFields(active.slice); draw() }
    }
    guide.addEventListener("pointerup", event => {
      if (drag?.id === event.pointerId) {
        drag.draft = offset(drag.slice, (position(event) - drag.start) / drag.scale)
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
      const delta = event.key === (axis ? "ArrowDown" : "ArrowRight") ? 1 : event.key === (axis ? "ArrowUp" : "ArrowLeft") ? -1 : 0
      const slice = current()
      if (!delta || !slice?.inner || !canStart()) return
      event.preventDefault()
      const draft = offset(slice, delta * (event.shiftKey ? 10 : 1))
      if (draft.inner!.some((value, i) => value !== slice.inner![i])) commit(draft)
    })
    tilePreviewGuides.append(guide)
  }
  new ResizeObserver(() => {
    if (!tilePreviewWrap.hidden && tilePreviewWrap.closest("dialog[open]")) draw()
  }).observe(tilePreviewWrap)
}
