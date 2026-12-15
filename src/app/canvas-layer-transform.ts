import { drawNineSliceImage, fitsFrame, isNativeAtlasSample, nineSliceRegion, nineSliceSampleScale, setCanvasSize } from "../preview-draw.ts"
import { designPixelBudget } from "../raster-budget.ts"
import { createDragSnap } from "../layout.ts"
import { paintGuides } from "../preview-drag-guides.ts"
import { foregroundSlot, type PreviewLayer } from "../preview-planes.ts"
import type { PreviewItem, Rect } from "../preview-items.ts"
import { offsetTileStretchGuide, tileStretchMargins, type TileRect } from "../tiles.ts"
import { artworkCanvas, artworkFrame, captureArtwork, resizeArtworkBounds, saveBaiduArtworkMove, saveLayerArtwork, saveLayerArtworkBatch, type LayerArtwork, type LayerArtworkTarget } from "./canvas-layer-artwork"
import { preview } from "./canvas-interaction"
import { selectedRects } from "./key-editing"
import { moveForeground } from "./canvas-foreground-offset"
import type { LayerStretch } from "./layout-image-replace"
import { appState } from "./state"
import { resizedText, saveTextResizes, textResizeSource, type TextResize } from "./canvas-text-resize"

export type LayerEditFrame = { id: string; keySection?: string; target?: LayerArtworkTarget; frame: Rect; bounds: Rect;
  artwork?: LayerArtwork; surface: HTMLElement; overlay: HTMLElement }
export type Transform = { selection: LayerEditFrame; bounds: Rect; stretch?: TileRect; drop?: PreviewItem }
const tuple = ({ x, y, width, height }: Rect): TileRect => [x, y, width, height]
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

export function place(node: HTMLElement, { x, y, width, height }: Rect, size = preview.logicalSize()): void {
  Object.assign(node.style, { left: `${x / size.width * 100}%`, top: `${y / size.height * 100}%`,
    width: `${width / size.width * 100}%`, height: `${height / size.height * 100}%` })
}

export function layerMoveSnap({ bounds, frame, surface }: LayerEditFrame) {
  const snap = createDragSnap([bounds], [frame])
  const canvas = document.createElement("canvas")
  canvas.className = "ui-canvas-layer-overlay"
  canvas.dataset.alignment = ""
  canvas.setAttribute("aria-hidden", "true")
  return {
    clear: () => canvas.remove(),
    move(x: number, y: number, displaySize: { width: number; height: number }) {
      const delta = snap({ x: Math.round(x), y: Math.round(y) }, preview.snapThreshold(displaySize))
      if (!delta.guides.length) {
        canvas.remove()
        return delta
      }
      if (canvas.parentElement !== surface) surface.append(canvas)
      const scale = window.devicePixelRatio || 1
      const { width, height } = displaySize
      setCanvasSize(canvas, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      const ctx = canvas.getContext("2d")!
      const size = preview.logicalSize()
      ctx.resetTransform()
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.scale(canvas.width / size.width, canvas.height / size.height)
      paintGuides(ctx, delta.guides, size, displaySize)
      return delta
    },
  }
}

export function transformFrames(frames: readonly LayerEditFrame[], grip: string, dx: number, dy: number, preserveRatio: boolean, pointer = true): Transform[] {
  return frames.flatMap(selection => {
    const { bounds, target, artwork } = selection
    if (target && (!artwork || artwork.empty)) return []
    if (grip === "move") {
      const native = target?.section && foregroundSlot(target.layer) !== undefined
      return [{ selection, bounds: { ...bounds, x: bounds.x + (native ? Math.round(dx) : dx), y: bounds.y + (native ? Math.round(dy) : dy) } }]
    }
    if (grip.length === 2) {
      if (artwork?.text && !textResizeSource(selection)) return []
      return [{ selection, bounds: resizeArtworkBounds(bounds, grip, dx, dy, preserveRatio) }]
    }
    if (!canStretchLayer(selection)) return []
    return [{ selection, bounds, stretch: adjustedStretch(selection, grip, grip === "left" || grip === "right" ? dx : dy, pointer) }]
  })
}

export function previewTransforms(transforms: readonly Transform[]): void {
  const artworkDrafts: NonNullable<typeof preview.layerDraft> = new Map()
  const moves: NonNullable<typeof preview.layerMoveDraft> = new Map()
  const stretches: NonNullable<typeof preview.layerStretchDraft> = new Map()
  const keys: NonNullable<typeof preview.keyGeometryDraft> = new Map()
  for (const active of transforms) {
    const { selection, bounds, stretch } = active
    const { target, keySection, frame, artwork } = selection
    const source = artwork?.source, sample = sampleSource(selection, source)
    if (stretch && source?.visual.atlasTile && target?.section) stretches.set(target.section, { layer: target.layer, inner: stretch })
    else if (target) {
      const slot = foregroundSlot(target.layer)
      const text = !stretch && !isMove(active) && resizedText(selection, bounds)
      if (text) moves.set(text.section, { slot: text.slot, dx: 0, dy: 0, transform: text.transform })
      else if (slot !== undefined && target.section && isMove(active)) {
        moves.set(target.section, { slot, dx: bounds.x - selection.bounds.x, dy: bounds.y - selection.bounds.y, clip: active.drop?.rect })
      } else if (stretch || slot === undefined || bounds.width !== selection.bounds.width || bounds.height !== selection.bounds.height) {
        const rect = draftFrame(active)
        artworkDrafts.set(target.section ?? "", { layer: target.layer, rect, image: draftImage(active, rect) })
      }
    } else if (keySection) keys.set(keySection, { rect: bounds })
    const guide = stretch ? source ? projectedBand(source, stretch, source.rect, frame, sample) : stretch : movedStretch(active)
    renderOverlay(selection, bounds, guide)
  }
  preview.layerDraft = artworkDrafts.size ? artworkDrafts : undefined
  preview.layerMoveDraft = moves.size ? moves : undefined
  preview.layerStretchDraft = stretches.size ? stretches : undefined
  preview.keyGeometryDraft = keys.size ? keys : undefined
  preview.draw()
}

export function clearTransformDrafts(): void {
  preview.layerDraft = preview.layerMoveDraft = preview.layerStretchDraft = preview.keyGeometryDraft = undefined
  preview.draw()
}

export async function saveTransforms(transforms: readonly Transform[], check: () => void): Promise<LayerArtworkTarget | void> {
  const first = transforms[0]?.selection.target
  if (!first) return
  if (transforms.length === 1) return saveTransform(first, transforms[0], check, preview.layerDraft?.get(first.section ?? "")?.image)
  const images: Parameters<typeof saveLayerArtworkBatch>[1][number][] = []
  const stretches: LayerStretch[] = []
  const texts: TextResize[] = []
  for (const active of transforms) {
    const { selection, stretch } = active
    const { target, artwork } = selection
    const section = target?.section
    if (!section || !artwork) continue
    const source = artwork.source?.visual
    if (stretch) {
      if ((source?.inner ?? artwork.stretch)?.every((value, i) => value === stretch[i])) continue
      if (source?.atlasTile) { stretches.push({ section, visual: source, stretch }); continue }
      images.push({ section, ...stretchImage(artwork, stretch) })
    } else if (active.bounds.width !== selection.bounds.width || active.bounds.height !== selection.bounds.height) {
      if (artwork.text) {
        const text = resizedText(selection, active.bounds)
        if (text) texts.push(text)
        continue
      }
      const image = preview.layerDraft?.get(section)?.image ?? draftImage(active)
      images.push({ section, image, ...imageOptions(active, image) })
    }
  }
  if (!images.length && !stretches.length) return saveTextResizes(first.layer, texts, check)
  await saveLayerArtworkBatch(first.layer, images, stretches, check, texts)
}

export function refreshLayerEditFrames(frames: Map<string, LayerEditFrame>, layer: PreviewLayer | undefined,
  surface: HTMLElement | null, sections: readonly string[], layoutChanged: boolean, selectedArtwork: ReadonlyMap<string, Rect> | undefined,
  onArtworkReady: () => void): void {
  const keyRects = !layer && sections.length ? selectedRects() : []
  const selected = new Set(sections)
  for (const [section, item] of frames) {
    if (!surface || !selected.has(section) || item.surface !== surface || item.target?.layer !== layer || layoutChanged) {
      item.overlay.remove()
      frames.delete(section)
    }
  }
  if (surface) for (const section of sections) {
    const previous = frames.get(section)
    const keyRect = keyRects && keyRects.find(rect => rect.section === section)
    const target = layer ? { layer, section: section || undefined } : undefined
    const frame = target ? artworkFrame(target) : keyRect
    if (!frame || frame.width <= 0 || frame.height <= 0) {
      previous?.overlay.remove()
      frames.delete(section)
      continue
    }
    const id = JSON.stringify([appState.archive?.revision, preview.skinState, appState.previewLayerPressed, frame, preview.devicePixelWidth])
    if (previous?.id === id) continue
    const overlay = previous?.overlay ?? createLayerEditFrame()
    overlay.dataset.section = section
    const ink = selectedArtwork?.get(section)
    const current: LayerEditFrame = { id, keySection: keyRect ? section : undefined, target, frame, bounds: ink ?? frame,
      surface, overlay }
    frames.set(section, current)
    // Keep the last dragged outline until the newly written artwork has been measured.
    if (!previous || !target) renderOverlay(current)
    if (target) void captureArtwork(target, frame).then(artwork => {
      if (frames.get(section) !== current) return
      current.artwork = artwork
      current.bounds = artwork.source && sampleSource(current, artwork.source) ? artwork.source.rect : artwork.bounds
      renderOverlay(current)
      onArtworkReady()
    }).catch(() => { if (frames.get(section) === current) renderOverlay(current) })
  }
  const existing = preview.selectionFrames
  if (existing?.size === frames.size && [...frames].every(([key, { overlay }]) => existing.get(key)?.overlay === overlay)) return
  if (!existing && !frames.size) return
  preview.selectionFrames = frames.size ? new Map([...frames].map(([key, { keySection, overlay }]) => [key, {
    overlay, follow: keySection ? (rect: Rect) => place(overlay, rect) : undefined,
  }])) : undefined
  preview.draw()
}

function createLayerEditFrame(): HTMLElement {
  const overlay = document.createElement("div")
  overlay.className = "ui-canvas-layer-edit"
  overlay.setAttribute("role", "group")
  overlay.ariaLabel = "图层尺寸与拉伸"
  const grips = ["nw", "ne", "sw", "se", "left", "right", "top", "bottom"]
  for (const grip of grips) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "ui-canvas-layer-grip"
    button.dataset.grip = grip
    if (grip.length > 2) button.dataset.guide = grip === "left" || grip === "right" ? "x" : "y"
    button.ariaLabel = ({ nw: "左上缩放", ne: "右上缩放", sw: "左下缩放", se: "右下缩放", left: "拉伸区域左线", right: "拉伸区域右线", top: "拉伸区域上线", bottom: "拉伸区域下线" })[grip]!
    overlay.append(button)
  }
  return overlay
}

function sourceBand({ visual }: NonNullable<LayerArtwork["source"]>): TileRect {
  const [,, w, h] = visual.source
  const x = Math.floor(w / 4), y = Math.floor(h / 4)
  return visual.inner ?? [x, y, w - 2 * x, h - 2 * y]
}
function sampleSource({ target, frame }: LayerEditFrame, source: LayerArtwork["source"]): boolean {
  return Boolean(target?.section && source && isNativeAtlasSample(source.visual, source.rect, frame))
}
function projectedBand(source: NonNullable<LayerArtwork["source"]>, inner: TileRect, rect: Rect, frame: Rect, sample = false): TileRect {
  const [x, y, width, height] = nineSliceRegion({ ...source.visual, inner }, rect, sample)
  return [rect.x - frame.x + x, rect.y - frame.y + y, width, height]
}
function stretchRegion(current: LayerEditFrame, stretch?: TileRect): TileRect {
  const { frame, bounds, artwork } = current
  const source = artwork?.source
  if (!stretch && source) return projectedBand(source, sourceBand(source), source.rect, frame, sampleSource(current, source))
  return stretch ?? artwork?.stretch ?? [bounds.x - frame.x + bounds.width / 4, bounds.y - frame.y + bounds.height / 4, bounds.width / 2, bounds.height / 2]
}

function canStretchLayer({ artwork }: LayerEditFrame): boolean {
  return Boolean(artwork?.hasImage && !artwork.text)
}

function stretchGeometry(current: LayerEditFrame) {
  const source = current.artwork?.source
  const [,, width, height] = source?.visual.source ?? tuple(current.frame)
  const image: TileRect = [0, 0, width, height]
  const inner = source ? sourceBand(source) : stretchRegion(current)
  return { image, inner }
}

export function layerStretchMargins(current: LayerEditFrame): TileRect | undefined {
  if (!canStretchLayer(current)) return
  const { image, inner } = stretchGeometry(current)
  return tileStretchMargins(image, inner)
}

export function stretchLayer(current: LayerEditFrame, margins: readonly number[]): Transform | undefined {
  const { image, inner } = stretchGeometry(current)
  let stretch = inner
  margins.forEach((value, side) => {
    const delta = value - tileStretchMargins(image, stretch)[side]
    if (delta) stretch = offsetTileStretchGuide(image, stretch, side, side < 2 ? delta : -delta)
  })
  if (stretch.some((value, side) => value !== inner[side])) return { selection: current, bounds: current.bounds, stretch }
}

function adjustedStretch(current: LayerEditFrame, grip: string, delta: number, pointer = false): TileRect {
  const side = ["left", "top", "right", "bottom"].indexOf(grip)
  const source = current.artwork?.source
  const { image, inner } = stretchGeometry(current)
  const scale = pointer && source && sampleSource(current, source)
    ? 1 / nineSliceSampleScale(source.visual.source, source.rect)[side % 2]
    : pointer ? source?.visual.nineSlicePixelScale ?? 1 : 1
  return offsetTileStretchGuide(image, inner, side, delta * scale)
}

export function renderOverlay(current: LayerEditFrame, bounds = current.bounds, stretch?: TileRect): void {
  const { overlay } = current
  if (overlay.parentElement !== current.surface) current.surface.append(overlay)
  place(overlay, bounds)
  const { frame } = current
  const [x, y, width, height] = stretchRegion({ ...current, bounds }, stretch)
  const coord = (part: number, start: number, length: number) => `${clamp((part - start) / length, 0, 1) * 100}%`
  overlay.style.setProperty("--_guide-left", coord(frame.x + x, bounds.x, bounds.width))
  overlay.style.setProperty("--_guide-right", coord(frame.x + x + width, bounds.x, bounds.width))
  overlay.style.setProperty("--_guide-top", coord(frame.y + y, bounds.y, bounds.height))
  overlay.style.setProperty("--_guide-bottom", coord(frame.y + y + height, bounds.y, bounds.height))
  overlay.toggleAttribute("data-fixed", current.artwork?.text ? !textResizeSource(current) :
    !current.target && ["bda", "ssf"].includes(appState.archive?.format ?? ""))
  for (const button of overlay.querySelectorAll("button")) button.hidden = button.hasAttribute("data-guide") ? !canStretchLayer(current) : overlay.hasAttribute("data-fixed")
}

function transformedRect({ selection: current, bounds }: Transform, rect: Rect): Rect {
  const old = current.bounds
  const sx = bounds.width / old.width, sy = bounds.height / old.height
  return { x: bounds.x + (rect.x - old.x) * sx, y: bounds.y + (rect.y - old.y) * sy,
    width: rect.width * sx, height: rect.height * sy }
}

function movedStretch(active: Transform, frame = active.selection.frame): TileRect | undefined {
  const { selection: current } = active
  const source = current.artwork?.source
  if (source) {
    return projectedBand(source, sourceBand(source), transformedRect(active, source.rect), frame)
  }
  const inner = current.artwork?.stretch
  if (!inner) return
  const rect = transformedRect(active, { x: frame.x + inner[0], y: frame.y + inner[1], width: inner[2], height: inner[3] })
  return [rect.x - frame.x, rect.y - frame.y, rect.width, rect.height]
}

// 跨键图片按原偏移中心对称留白，缩放时固定对角，保存后正常态和按下态仍共用同一偏移。
function draftFrame(active: Transform): Rect {
  const { frame, artwork, target } = active.selection
  const rect = artwork?.source?.rect
  if (!rect || !target?.section || foregroundSlot(target.layer) === undefined ||
    !artwork.overflow && fitsFrame(active.bounds, frame)) return frame
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2
  const { x, y, width, height } = active.bounds
  const w = Math.ceil(Math.max(cx - x, x + width - cx) * 2)
  const h = Math.ceil(Math.max(cy - y, y + height - cy) * 2)
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h }
}

function draftImage(active: Transform, frame = draftFrame(active)): HTMLCanvasElement {
  const { selection: current, bounds, stretch } = active
  const { artwork } = current
  const source = artwork?.source
  const scale = source?.visual.nineSlicePixelScale ?? 1
  designPixelBudget()(Math.ceil(frame.width * scale) * Math.ceil(frame.height * scale))
  const canvas = artworkCanvas({ ...frame, width: frame.width * scale, height: frame.height * scale })
  const ctx = canvas.getContext("2d")!
  ctx.scale(canvas.width / frame.width, canvas.height / frame.height)
  const scaling = bounds.width !== current.bounds.width || bounds.height !== current.bounds.height
  const inner = stretch ?? source?.visual.inner
  const relative = (rect: Rect) => ({ ...rect, x: rect.x - frame.x, y: rect.y - frame.y })
  const rect = relative(transformedRect(active, artwork?.overflow ?? current.frame))
  if (source && inner) {
    drawNineSliceImage(ctx, { ...source.visual, inner }, relative(transformedRect(active, source.rect)))
  } else if (artwork?.stretch && scaling) {
    drawNineSliceImage(ctx, { image: artwork.canvas, source: [0, 0, artwork.canvas.width, artwork.canvas.height], inner: artwork.stretch }, rect)
  } else if (artwork) ctx.drawImage(artwork.canvas, ...tuple(rect))
  return canvas
}

async function saveStretch(target: LayerArtworkTarget, artwork: LayerArtwork, check: () => void, stretch: TileRect): Promise<void> {
  const source = artwork.source?.visual
  const previous = source?.inner ?? artwork.stretch
  if (previous?.every((value, i) => value === stretch[i])) return
  if (target.section && source?.atlasTile) {
    return saveLayerArtworkBatch(target.layer, [], [{ section: target.section, visual: source, stretch }], check)
  }
  const { image, geometry } = stretchImage(artwork, stretch)
  return saveLayerArtwork(target, image, check, stretch, geometry)
}

function stretchImage(artwork: LayerArtwork, stretch: TileRect) {
  const source = artwork.source?.visual
  if (!source) return { image: artwork.canvas, stretch, geometry: "positioned" as const }
  const [x, y, width, height] = source.source
  const canvas = artworkCanvas({ x: 0, y: 0, width, height })
  canvas.getContext("2d")!.drawImage(source.image, x, y, width, height, 0, 0, width, height)
  return { image: canvas, stretch, geometry: "source" as const }
}

export async function saveTransform(target: LayerArtworkTarget, active: Transform, check: () => void, draft?: HTMLCanvasElement): Promise<LayerArtworkTarget | void> {
  const { artwork, bounds } = active.selection
  if (active.stretch) { await saveStretch(target, artwork!, check, active.stretch); return }
  const original = tuple(active.selection.bounds)
  if (tuple(active.bounds).every((value, i) => value === original[i])) return
  if (target.section && foregroundSlot(target.layer) !== undefined && isMove(active)) {
    return moveForeground(target, Math.round(active.bounds.x - bounds.x), Math.round(active.bounds.y - bounds.y), check, active.drop)
  }
  const format = appState.archive?.format
  if (isMove(active) && (format === "bdi" || format === "bds")) {
    const pressed = appState.previewLayerPressed
    const { frame } = active.selection
    const other = await captureArtwork(target, frame, !pressed)
    const moved = { selection: { ...active.selection, artwork: other, bounds: other.bounds },
      bounds: { ...other.bounds, x: other.bounds.x + active.bounds.x - bounds.x, y: other.bounds.y + active.bounds.y - bounds.y } }
    const currentImage = draft ?? draftImage(active), otherImage = draftImage(moved)
    const variants = [{ image: currentImage, ...imageOptions(active, currentImage) }, { image: otherImage, ...imageOptions(moved, otherImage) }]
    if (pressed) variants.reverse()
    return saveBaiduArtworkMove(target, check, variants)
  }
  if (artwork?.text) {
    const text = resizedText(active.selection, active.bounds)
    if (text) saveTextResizes(target.layer, [text], check)
    return
  }
  const canvas = draft ?? draftImage(active)
  const options = imageOptions(active, canvas)
  await saveLayerArtwork(target, canvas, check, options.stretch, options.geometry)
}

function isMove({ selection, bounds }: Transform): boolean {
  const old = selection.bounds
  return bounds.width === old.width && bounds.height === old.height && (bounds.x !== old.x || bounds.y !== old.y)
}

function imageOptions(active: Transform, canvas: HTMLCanvasElement) {
  const { artwork } = active.selection
  const frame = draftFrame(active)
  const stretch = artwork?.stretch ? movedStretch(active, frame)?.map((n, i) => n * (i % 2 ? canvas.height / frame.height : canvas.width / frame.width)) as TileRect | undefined : undefined
  const scale = artwork?.source?.visual.nineSlicePixelScale ?? 1
  return { stretch, geometry: scale === 1 && frame === active.selection.frame ? "positioned" as const : "source" as const }
}
