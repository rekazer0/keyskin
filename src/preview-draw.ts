import { withTextTransform } from "./text-transform.ts"
import type { NativeScene } from "./native-scene.ts"
import type { Preview } from "./preview.ts"
import { type StyleTextVisual, type Visual, canvasFont, isTransparentColor, withTextShadow } from "./atlas.ts"
import { dynamicToolbarRect, type PreviewItem, type Rect } from "./preview-items.ts"
import { iconMarkup } from "./icons.ts"
import { tileStretchSample, type TileRect } from "./tiles.ts"
import { candidateWordsForeground } from "./candidate-style.ts"

/** 默认图标只用于预览，不写入皮肤图片或配置。 */
export async function defaultToolbarIcon(name: string, size: number, color: string): Promise<Visual> {
  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconMarkup(name, size * 3).replaceAll("currentColor", color))}`
  await image.decode()
  const side = Math.max(1, Math.round(size))
  const bitmap = await createImageBitmap(image, { resizeWidth: side, resizeHeight: side })
  return { image: bitmap, source: [0, 0, bitmap.width, bitmap.height] }
}

export async function resolvePreviewToolbar({ resolver, document, offsets, panelWidth, panelHeight, theme, canvas }: Preview): Promise<Visual[]> {
  if (!resolver) return []
  const android = resolver.androidKeyLayers
  const available = await resolver.resolveToolbarImages()
  let visuals = available
  if (android && available.every(visual => !visual.image)) {
    const { ANDROID_BUILTIN_TOOLBAR } = await import("./android-toolbar.ts")
    visuals = ANDROID_BUILTIN_TOOLBAR.flatMap(index => available.find(visual => visual.atlas?.index === index) ?? [])
  }
  if (visuals.every(visual => visual.image || !visual.defaultIcon)) return visuals
  const toolbar = android && document && dynamicToolbarRect(document, panelWidth, panelHeight)
  const size = toolbar ? Math.min(toolbar.width / visuals.length, toolbar.height) * 0.8
    : Math.min(panelWidth / 18, panelHeight * 0.45)
  const computed = getComputedStyle(canvas)
  const defaultColor = android && theme === "light" ? computed.getPropertyValue("--android-toolbar-default-icon").trim() : ""
  const color = defaultColor || (resolver.resolveText(candidateWordsForeground(document, offsets), false)?.color ?? computed.color)
  return Promise.all(visuals.map(async visual => visual.image || !visual.defaultIcon ? visual : {
    ...visual, ...await defaultToolbarIcon(visual.defaultIcon, size, color), imageSource: undefined,
  }))
}

export function toolbarImageRect(visual: Visual, slot: Rect, panelWidth: number, devicePointWidth?: number): Rect {
  const [, , width, height] = visual.source ?? [0, 0, slot.width, slot.height]
  const android = /\/logo\/pop_menu_icons\.png$/i.test(visual.imagePath ?? "")
  // CandHandler.g1()/r3(): normal Android toolbar foregrounds use 0.82×, truncated to pixels.
  const points = android ? 0.82
    : /@3x\.png$/i.test(visual.imagePath ?? "") && devicePointWidth ? panelWidth / 3 / devicePointWidth : 1
  const scale = Math.min(points, slot.width / width, slot.height / height)
  const w = android ? Math.trunc(width * scale) : width * scale
  const h = android ? Math.trunc(height * scale) : height * scale
  return { x: slot.x + (slot.width - w) / 2, y: slot.y + (slot.height - h) / 2, width: w, height: h }
}

type NineSliceCanvas = Pick<HTMLCanvasElement, "width" | "height" | "getContext">

let nineSliceBuffer: HTMLCanvasElement | undefined
let nineSliceSource: HTMLCanvasElement | undefined

export function setCanvasSize(
  canvas: Pick<HTMLCanvasElement, "width" | "height">,
  width: number,
  height: number,
): boolean {
  if (canvas.width === width && canvas.height === height) return false
  canvas.width = width
  canvas.height = height
  return true
}

export function constrainedCanvasSize(
  width: number,
  height: number,
  maxWidth = Number.POSITIVE_INFINITY,
  maxHeight = Number.POSITIVE_INFINITY,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width))
  const safeHeight = Math.max(1, Math.round(height))
  const scale = Math.min(1, maxWidth / safeWidth, maxHeight / safeHeight)
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  }
}

function sharedNineSliceBuffer(): HTMLCanvasElement {
  nineSliceBuffer ??= document.createElement("canvas")
  return nineSliceBuffer
}

function nineSliceAxis(size: number, leading: number, trailing: number): [number, number, number, number] {
  const fixed = leading + trailing
  const scale = fixed > size && fixed > 0 ? size / fixed : 1
  const first = Math.round(leading * scale)
  const second = Math.max(first, Math.round(size - trailing * scale))
  return [0, first, second, size]
}

export function fitsFrame({ x, y, width, height }: Rect, frame: Rect): boolean {
  return x >= frame.x && y >= frame.y && x + width <= frame.x + frame.width && y + height <= frame.y + frame.height
}

export function isNativeAtlasSample(visual: Pick<Visual, "source" | "atlasTile" | "nineSlicePixelScale">, destination: Rect, frame: Rect): boolean {
  const { width, height } = destination
  const pixelScale = visual.nineSlicePixelScale ?? 1
  return Boolean(visual.atlasTile && visual.source?.[2] === Math.round(width * pixelScale) &&
    visual.source[3] === Math.round(height * pixelScale) && fitsFrame(destination, frame))
}

export function nineSliceSampleScale(source: TileRect, destination: Pick<Rect, "width" | "height">): readonly [number, number] {
  return [destination.width / (source[2] * tileStretchSample[0]), destination.height / (source[3] * tileStretchSample[1])]
}

function nineSliceGrid(visual: Pick<Visual, "source" | "inner" | "nineSlicePixelScale">, destination: Rect, sample = false) {
  const [,, sw, sh] = visual.source!
  const [ix, iy, iw, ih] = visual.inner!
  const scale = visual.nineSlicePixelScale ?? 1
  const width = Math.max(1, Math.round(destination.width * scale))
  const height = Math.max(1, Math.round(destination.height * scale))
  const [sx, sy] = sample ? nineSliceSampleScale(visual.source!, { width, height }) : [1, 1]
  return {
    width, height,
    dx: nineSliceAxis(width, ix * sx, (sw - ix - iw) * sx),
    dy: nineSliceAxis(height, iy * sy, (sh - iy - ih) * sy),
  }
}

export function nineSliceRegion(visual: Pick<Visual, "source" | "inner" | "nineSlicePixelScale">, destination: Rect, sample = false): TileRect {
  const { dx, dy, width, height } = nineSliceGrid(visual, destination, sample)
  const sx = destination.width / width, sy = destination.height / height
  return [dx[1] * sx, dy[1] * sy, (dx[2] - dx[1]) * sx, (dy[2] - dy[1]) * sy]
}

export function drawNineSliceImage(
  context: Pick<CanvasRenderingContext2D, "drawImage">,
  visual: Pick<Visual, "source" | "inner" | "nineSlicePixelScale"> & { image?: CanvasImageSource },
  destination: Rect,
  createCanvas: () => NineSliceCanvas = sharedNineSliceBuffer,
  sample = false,
): void {
  if (!visual.image || !visual.source || !visual.inner) return
  const [sx, sy, sw, sh] = visual.source
  let image = visual.image
  // 双三次插值会取到图集内相邻切片或透明间隙的像素。先按原尺寸裁出独立的采样边界。
  const crop = "width" in image && "height" in image && (image.width !== sw || image.height !== sh)
    && [sx, sy, sw, sh].every(Number.isInteger) && sx >= 0 && sy >= 0 && sw > 0 && sh > 0
    && sx + sw <= Number(image.width) && sy + sh <= Number(image.height) && sw * sh <= nineSliceBudget
  if (crop) {
    nineSliceSource ??= document.createElement("canvas")
    setCanvasSize(nineSliceSource, sw, sh)
    const source = nineSliceSource.getContext("2d")
    if (!source) return
    source.imageSmoothingEnabled = false
    source.globalCompositeOperation = "copy"
    source.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh)
    image = nineSliceSource
  }
  const [ix, iy, iw, ih] = visual.inner
  const { width, height, dx, dy } = nineSliceGrid(visual, destination, sample)
  // 此画布会被下一次绘制覆盖，不能作为不同样式或尺寸的缓存结果。
  // 只增不减：WebKit 每次改画布尺寸都重新分配 GPU 缓冲，逐键重设会让每次重绘分配几十次。
  const buffer = createCanvas()
  // Keep a transparent filtering margin even before the buffer first grows past this key.
  if (!(buffer.width >= width + 2)) buffer.width = width + 2
  if (!(buffer.height >= height + 2)) buffer.height = height + 2
  const bufferContext = buffer.getContext("2d")
  if (!bufferContext) return
  // Image filtering samples beyond the source crop; clear the retained buffer's old edge pixels too.
  bufferContext.clearRect(0, 0, buffer.width, buffer.height)
  bufferContext.imageSmoothingEnabled = true
  bufferContext.imageSmoothingQuality = "high"

  const xs = [0, ix, ix + iw, sw]
  const ys = [0, iy, iy + ih, sh]
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      const sourceWidth = xs[column + 1] - xs[column]
      const sourceHeight = ys[row + 1] - ys[row]
      const targetWidth = dx[column + 1] - dx[column]
      const targetHeight = dy[row + 1] - dy[row]
      if (sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) continue
      bufferContext.drawImage(
        image,
        (crop ? 0 : sx) + xs[column],
        (crop ? 0 : sy) + ys[row],
        sourceWidth,
        sourceHeight,
        dx[column],
        dy[row],
        targetWidth,
        targetHeight,
      )
    }
  }
  context.drawImage(
    buffer as CanvasImageSource,
    0,
    0,
    width,
    height,
    destination.x,
    destination.y,
    destination.width,
    destination.height,
  )
}

export function drawListText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
): void {
  context.save()
  context.textAlign = "left"
  context.textBaseline = "alphabetic"
  const metrics = context.measureText(text)
  const values = [
    metrics.actualBoundingBoxAscent,
    metrics.actualBoundingBoxDescent,
    metrics.actualBoundingBoxLeft,
    metrics.actualBoundingBoxRight,
  ]
  if (
    values.every(Number.isFinite) &&
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent > 0
  ) {
    const cjkOffset = /^[，。？！]$/.test(text) &&
        metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight >= metrics.width * 0.8
      ? -metrics.width / 4
      : (metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2
    context.fillText(
      text,
      x + cjkOffset,
      y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2,
    )
  } else {
    context.textAlign = "center"
    context.textBaseline = "middle"
    context.fillText(text, x, y)
  }
  context.restore()
}

export function foregroundLayerRect(
  key: Rect,
  source: [number, number, number, number] | undefined,
  offset?: [number, number],
): Rect {
  if (!source || !offset) return key
  const [, , width, height] = source
  return {
    x: key.x + (key.width - width) / 2 + offset[0],
    y: key.y + (key.height - height) / 2 + offset[1],
    width,
    height,
  }
}

export function foregroundTextPoint(rect: Rect, offset?: [number, number]): { x: number; y: number } {
  return {
    x: rect.x + rect.width / 2 + (offset?.[0] ?? 0),
    y: rect.y + rect.height / 2 + (offset?.[1] ?? 0),
  }
}

export function phoneForegroundVisual(visual: Visual | undefined): Visual | undefined {
  if (!visual?.image || !visual.source) return
  const { color: _, ...imageVisual } = visual
  return imageVisual
}

export function phoneForegroundLayers(visuals: Array<Visual | undefined>): Array<Visual | undefined> {
  return visuals.map(phoneForegroundVisual)
}

// The bitmap is immutable; editing artwork produces a new bitmap, and editing a tile changes its coordinates.
const nineSliceImageIDs = new WeakMap<ImageBitmap, number>()
const nineSliceRasters = new Map<string, HTMLCanvasElement>()
const nineSliceBudget = 4 * 1024 * 1024
let nineSliceImageID = 0
let nineSlicePixels = 0

function drawNineSlice(context: CanvasRenderingContext2D, visual: Visual, destination: Rect, sample: boolean): void {
  const image = visual.image!
  const scale = visual.nineSlicePixelScale ?? 1
  const width = Math.max(1, Math.round(destination.width * scale))
  const height = Math.max(1, Math.round(destination.height * scale))
  const pixels = (width + 2) * (height + 2)
  // An oversized skin panel shouldn't flush the small, frequently reused keycaps.
  if (pixels > nineSliceBudget / 2) return drawNineSliceImage(context, visual, destination, undefined, sample)

  let id = nineSliceImageIDs.get(image)
  if (id === undefined) nineSliceImageIDs.set(image, id = ++nineSliceImageID)
  const key = `${id}:${visual.source}:${visual.inner}:${width}:${height}:${sample}`
  const raster = nineSliceRasters.get(key)
  if (raster) {
    nineSliceRasters.delete(key)
    nineSliceRasters.set(key, raster)
    context.drawImage(raster, 0, 0, width, height, destination.x, destination.y, destination.width, destination.height)
    return
  }
  while (nineSlicePixels + pixels > nineSliceBudget || nineSliceRasters.size >= 128) {
    const [oldKey, old] = nineSliceRasters.entries().next().value!
    nineSliceRasters.delete(oldKey)
    nineSlicePixels -= old.width * old.height
  }
  const buffer = document.createElement("canvas")
  setCanvasSize(buffer, width + 2, height + 2)
  drawNineSliceImage(context, visual, destination, () => buffer, sample)
  nineSliceRasters.set(key, buffer)
  nineSlicePixels += pixels
}

export function drawVisual(
  context: CanvasRenderingContext2D,
  visual: Visual | undefined,
  destination: Rect,
  stretch: boolean,
  sample = false,
  transient = false,
): void {
  if (!visual) return
  if (visual.color && !isTransparentColor(visual.color)) {
    context.fillStyle = visual.color
    context.fillRect(destination.x, destination.y, destination.width, destination.height)
  }
  if (!visual.image || !visual.source) {
    strokeBorder(context, visual, destination)
    return
  }
  const [sx, sy, sw, sh] = visual.source
  const solidPixel = sw === 1 && sh === 1
  if (stretch && visual.inner && !solidPixel) {
    if (transient) drawNineSliceImage(context, visual, destination, undefined, sample)
    else drawNineSlice(context, visual, destination, sample)
  } else {
    if (stretch) {
      // A single-pixel fill needs no interpolation; smoothing can sample adjacent atlas tiles.
      const restoreSmoothing = solidPixel && context.imageSmoothingEnabled
      if (restoreSmoothing) context.imageSmoothingEnabled = false
      context.drawImage(
        visual.image,
        sx,
        sy,
        sw,
        sh,
        destination.x,
        destination.y,
        destination.width,
        destination.height,
      )
      if (restoreSmoothing) context.imageSmoothingEnabled = true
    } else {
      context.drawImage(
        visual.image,
        sx,
        sy,
        sw,
        sh,
        destination.x + (destination.width - sw) / 2,
        destination.y + (destination.height - sh) / 2,
        sw,
        sh,
      )
    }
  }
  // BDA filterColor 是叠加在图片之上的颜色滤镜（tint），在图片之后绘制。
  if (visual.filterColor && !isTransparentColor(visual.filterColor)) {
    context.save()
    context.globalAlpha = filterAlpha(visual.filterColor)
    context.fillStyle = filterRgb(visual.filterColor)
    context.fillRect(destination.x, destination.y, destination.width, destination.height)
    context.restore()
  }
  strokeBorder(context, visual, destination)
}

/**
 * Baidu Android's input code bar background (`InputBarView`): `[INPUT] BACK_STYLE`'s NM_COLOR fills
 * the box, the style's image only when it has no colour (none, or 00000000); BORDER_COLOR edges the
 * left, top and right.
 */
export function drawInputBarBackground(
  context: CanvasRenderingContext2D,
  visual: Visual | undefined,
  width: number,
  height: number,
): void {
  if (!visual) return
  const box = { x: 0, y: 0, width, height }
  if (visual.color && visual.color !== "rgba(0, 0, 0, 0)") {
    if (!isTransparentColor(visual.color)) {
      context.fillStyle = visual.color
      context.fillRect(0, 0, width, height)
    }
  } else {
    drawVisual(context, { ...visual, borderColor: undefined }, box, true)
  }
  if (!visual.borderColor || isTransparentColor(visual.borderColor)) return
  context.strokeStyle = visual.borderColor
  context.lineWidth = 1
  context.beginPath()
  context.moveTo(0.5, height)
  context.lineTo(0.5, 0.5)
  context.lineTo(width - 0.5, 0.5)
  context.lineTo(width - 0.5, height)
  context.stroke()
}

function filterRgb(color: string): string {
  const match = color.match(/^rgba\(([^,]+),([^,]+),([^,]+),/)
  return match ? `rgb(${match[1]}, ${match[2]}, ${match[3]})` : color
}

function filterAlpha(color: string): number {
  const match = color.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/)
  return match ? Math.max(0, Math.min(1, Number(match[1]))) : 1
}

function strokeBorder(
  context: CanvasRenderingContext2D,
  visual: Visual,
  destination: Rect,
): void {
  if (!visual.borderColor || isTransparentColor(visual.borderColor)) return
  context.strokeStyle = visual.borderColor
  context.lineWidth = 1
  context.strokeRect(destination.x + 0.5, destination.y + 0.5, destination.width - 1, destination.height - 1)
}

export function withTransform(
  context: CanvasRenderingContext2D,
  rect: Rect,
  scale: readonly [number, number] | undefined,
  translation: readonly [number, number] | undefined,
  rotation: number | undefined,
  opacity: number | undefined,
  draw: () => void,
  pivot?: readonly [number, number],
): void {
  if (!scale && !translation && rotation === undefined && opacity === undefined) {
    draw()
    return
  }
  const [centerX, centerY] = pivot ?? [rect.x + rect.width / 2, rect.y + rect.height / 2]
  context.save()
  if (opacity !== undefined) context.globalAlpha *= opacity
  if (translation) context.translate(translation[0], translation[1])
  if (scale || rotation !== undefined) {
    context.translate(centerX, centerY)
    if (rotation !== undefined) context.rotate(rotation * Math.PI / 180)
    if (scale) context.scale(scale[0], scale[1])
    context.translate(-centerX, -centerY)
  }
  draw()
  context.restore()
}

export function drawStyleText(
  context: CanvasRenderingContext2D,
  visual: StyleTextVisual,
  point: { x: number; y: number },
  theme: "light" | "dark",
): void {
  context.fillStyle = visual.color ?? (theme === "dark" ? "#f5f5f7" : "#17191c")
  context.font = canvasFont(visual.fontSize ?? 24, visual)
  context.textAlign = "center"
  context.textBaseline = "middle"
  withTextTransform(context, point.x, point.y, visual.transform, (x, y) =>
    withTextShadow(context, visual, () => context.fillText(visual.text, x, y)))
}

export function drawSelectionOutline(self: Preview, context: CanvasRenderingContext2D,
  { x, y, width, height }: Rect, colorToken: string, style = getComputedStyle(self.canvas)): void {
  const cssWidth = parseFloat(style.getPropertyValue("--canvas-selection-width"))
  const scale = (parseFloat(style.width) || self.panelWidth) / self.panelWidth
  const lineWidth = Math.min(cssWidth / scale, width, height)
  if (!(lineWidth > 0)) return
  const inset = lineWidth / 2
  context.save()
  context.strokeStyle = style.getPropertyValue(colorToken).trim()
  context.lineWidth = lineWidth
  context.strokeRect(x + inset, y + inset, width - inset * 2, height - inset * 2)
  context.restore()
}

export function drawKeySelection(self: Preview, context: CanvasRenderingContext2D, key: PreviewItem, scene?: NativeScene): void {
  const rect = self.editRect(key, scene ?? null)
  const { x, y, width, height } = rect
  if (width <= 0 || height <= 0) return
  const touch = self.toolbarSlots ? undefined : key.touchRect
  const frame = key.sections.map(section => self.selectionFrames?.get(section)).find(Boolean)
  const style = getComputedStyle(self.canvas)
  if (frame) frame.follow?.(rect)
  else {
    const displayColor = touch ? "--accent" : self.toolbarSlots || self.keyPressed(key) ? "--selection" : "--guide-selected"
    drawSelectionOutline(self, context, rect, displayColor, style)
  }
  if (touch) {
    const original = self.editDrag?.original.get(key.section)
    const tx = touch.x + (original ? key.rect.x - original.x : 0)
    const ty = touch.y + (original ? key.rect.y - original.y : 0)
    // Keep coincident rectangles readable without changing either hit area.
    const inner = Math.min(tx === x && ty === y && touch.width === width && touch.height === height ? 6 : 2,
      touch.width / 4, touch.height / 4)
    context.save()
    context.strokeStyle = style.getPropertyValue("--selection").trim()
    context.lineWidth = 2
    context.setLineDash([8, 5])
    context.strokeRect(tx + inner, ty + inner, touch.width - inner * 2, touch.height - inner * 2)
    context.restore()
  }
}
