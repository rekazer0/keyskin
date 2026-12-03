import { element } from "../dom-element.ts"
import { drawNineSliceImage } from "../preview-draw.ts"
import { tilePreviewDestination, type TileRect, type TileSlice } from "../tiles.ts"
import { tileInnerFields, tilePreview, tilePreviewGuides, tilePreviewWrap } from "./dom"
import { isEditing } from "./edit-history"
import { appState } from "./state"

const sides = ["左", "上", "右", "下"]
const stretchWidth = 1.75, stretchHeight = 1.25

export function tileStretchMargins([x, y, w, h]: TileRect, [ix, iy, iw, ih]: TileRect): TileRect {
  return [ix - x, iy - y, x + w - ix - iw, y + h - iy - ih]
}

export function drawAtlasTilePreview(slice: TileSlice | undefined, image: CanvasImageSource | undefined, editable: boolean): void {
  tilePreviewWrap.hidden = !slice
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
  const destination = tilePreviewDestination(stretch ? width * stretchWidth : width, stretch ? height * stretchHeight : height, tilePreview.width)
  const scale = destination.width / (width * stretchWidth)
  context.imageSmoothingEnabled = false
  if (stretch && margins) drawNineSliceImage(context, { image, source: slice.source, inner: [margins[0], margins[1], inner[2], inner[3]] }, destination, undefined, scale)
  else context.drawImage(image, x, y, width, height, destination.x, destination.y, destination.width, destination.height)
  context.lineWidth = 2
  context.strokeStyle = getComputedStyle(tilePreview).getPropertyValue("--accent").trim()
  context.strokeRect(destination.x + 1, destination.y + 1, destination.width - 2, destination.height - 2)

  tilePreviewGuides.hidden = !stretch || !editable || !appState.atlasEdits
  if (tilePreviewGuides.hidden || !margins) return
  const cssScale = Math.min(tilePreview.clientWidth, tilePreview.clientHeight) / tilePreview.width
  Object.assign(tilePreviewGuides.style, {
    left: `${(tilePreview.clientWidth - destination.width * cssScale) / 2}px`,
    top: `${(tilePreview.clientHeight - destination.height * cssScale) / 2}px`,
    width: `${destination.width * cssScale}px`, height: `${destination.height * cssScale}px`,
  })
  for (const [index, node] of Array.from(tilePreviewGuides.children).entries()) {
    const guide = node as HTMLButtonElement
    const axis = index % 2
    const size = axis ? destination.height : destination.width
    const position = Math.round(index < 2 ? margins[index] * scale : Math.round(size) - margins[index] * scale)
    guide.style[axis ? "top" : "left"] = `${position / Math.round(size) * 100}%`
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
    const sign = index < 2 ? 1 : -1
    const guide = element("button", "ui-image-editor-guide")
    guide.type = "button"
    guide.dataset.axis = axis ? "y" : "x"
    if (sign < 0) guide.dataset.variant = "end"
    guide.setAttribute("role", "slider")
    guide.setAttribute("aria-label", `拉伸 ${side}辅助线`)
    guide.setAttribute("aria-orientation", axis ? "vertical" : "horizontal")
    guide.setAttribute("aria-valuemin", "0")
    let drag: { id: number; start: number; scale: number; slice: TileSlice; draft: TileSlice; edits: typeof appState.atlasEdits } | undefined
    const offset = (slice: TileSlice, delta: number): TileSlice => {
      const margins = tileStretchMargins(slice.source, slice.inner!)
      const [x, y, width, height] = slice.source
      margins[index] = Math.max(0, Math.min(slice.source[axis + 2] - margins[(index + 2) % 4] - 1, Math.round(margins[index] + delta * sign)))
      const [left, top, right, bottom] = margins
      return { ...slice, inner: [x + left, y + top, width - left - right, height - top - bottom] }
    }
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
      const scale = axis ? box.height / (slice.source[3] * stretchHeight) : box.width / (slice.source[2] * stretchWidth)
      if (!scale) return
      drag = { id: event.pointerId, start: position(event), scale, slice, draft: slice, edits: appState.atlasEdits }
      dragging = true
      guide.dataset.dragging = ""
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
      delete guide.dataset.dragging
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
    if (!tilePreviewGuides.hidden && tilePreviewWrap.closest("dialog[open]")) draw()
  }).observe(tilePreviewWrap)
}
