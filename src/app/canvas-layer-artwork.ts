import { designPixelBudget } from "../raster-budget.ts"
import { alphaMask, detectGridCells } from "../layout-scan.ts"
import { isPng } from "../png-size.ts"
import { paintPreview, inkExtent } from "../preview-paint.ts"
import { constrainedCanvasSize, fitsFrame, nineSliceRegion, setCanvasSize } from "../preview-draw.ts"
import { foregroundSlot, layerImageTarget, type PreviewLayer } from "../preview-planes.ts"
import { privatePanelStateSection } from "../panel-tools.ts"
import { effectivePreviewItem, foregroundOffset, paddedRect, visiblePreviewItems, type Rect } from "../preview-items.ts"
import type { LayerMultiSelect } from "../preview.ts"
import type { Visual } from "../atlas.ts"
import type { TileRect } from "../tiles.ts"
import { preview, source } from "./canvas-interaction"
import { orientation, theme } from "./dom"
import { currentSkinState, effectiveKeyValue, styleConfigPath } from "./config-context"
import { commitTextChanges, isEditing } from "./edit-history"
import { composePng, pngImage, showStatus } from "./file-operations"
import type { LayerStretch, LayoutImageInput } from "./layout-image-replace"
import { appState } from "./state"
import { styleConfigDocument } from "./style-picker"
import type { TextResize } from "./canvas-text-resize"

export type LayerArtworkTarget = { layer: PreviewLayer; section?: string }
type ArtworkStyle = { path: string } & (
  { kind: "foreground" | "keyboard"; id: string } | { kind: "background"; id: string; highlight: string }
)
export type LayerArtwork = { canvas: HTMLCanvasElement; bounds: Rect; stretch?: TileRect; overflow?: Rect;
  source?: { visual: Visual & { image: ImageBitmap; source: TileRect }; rect: Rect }; hasImage: boolean; empty: boolean; text?: { anchor?: { x: number; y: number } } }
export type ClipboardArtwork = { normal: LayerArtwork; highlight?: LayerArtwork; style?: ArtworkStyle }

const isBaiduAtlas = () => appState.archive?.format === "bdi" || appState.archive?.format === "bds"

function foregroundStyles(section: string): string[] {
  return (effectiveKeyValue(section, "FORE_STYLE") ?? "").split(",").map(id => id.trim()).filter(Boolean)
}

function artworkStyle({ layer, section }: LayerArtworkTarget): ArtworkStyle | undefined {
  if (!isBaiduAtlas()) return
  const path = styleConfigPath()
  if (layer === "keyboard") return { path, kind: "keyboard", id: preview.panelStyle || "0" }
  if (!section) return
  if (layer === "background") {
    const reference = (field: string) => effectiveKeyValue(section, field)?.split(",")[0].trim() || ""
    return { path, kind: "background", id: reference("BACK_STYLE") || "0", highlight: reference("HL_BACK_STYLE") }
  }
  const slot = foregroundSlot(layer)
  const id = slot === undefined ? undefined : foregroundStyles(section)[slot]
  if (id && id !== "0") return { path, kind: "foreground", id }
}

function writeArtworkStyle(layer: PreviewLayer, sections: readonly string[], style: ArtworkStyle): void {
  const { archive, layoutPath } = appState
  if (!archive) return
  const before = archive.getText(layoutPath), layout = archive.readIni(layoutPath, before)
  const skinState = currentSkinState()
  const slot = foregroundSlot(layer)
  if (style.kind === "keyboard") layout.set("PANEL", "BACK_STYLE", style.id)
  else for (const section of sections) {
    if (style.kind === "background") {
      const normal = effectiveKeyValue(section, "BACK_STYLE")?.trim() || "0"
      const highlight = effectiveKeyValue(section, "HL_BACK_STYLE")?.trim() || ""
      if (normal === style.id && highlight === style.highlight) continue
      const target = privatePanelStateSection(layout, section, skinState)
      layout.set(target, "BACK_STYLE", style.id)
      // An empty value overrides a base key's highlighted reference in a state-specific TIP.
      if (highlight || style.highlight) layout.set(target, "HL_BACK_STYLE", style.highlight)
      continue
    }
    if (slot === undefined) continue
    const styles = foregroundStyles(section)
    if (styles[slot] === style.id) continue
    while (styles.length < slot) styles.push("0")
    styles[slot] = style.id
    layout.set(privatePanelStateSection(layout, section, skinState), "FORE_STYLE", styles.join(","))
  }
  commitTextChanges([{ path: layoutPath, before, after: layout.toString() }])
}

export function cutArtworkStyle({ layer, section }: LayerArtworkTarget, style: ArtworkStyle): void {
  writeArtworkStyle(layer, section ? [section] : [],
    style.kind === "background" ? { ...style, id: "0", highlight: "" } : { ...style, id: "0" })
}

export function artworkKeys() {
  return visiblePreviewItems(preview.keys, preview.skinState).filter(({ editable, section, rect }) => editable &&
    /^KEY\d+$/.test(section) && !(rect.x <= 0 && rect.y <= 0 && rect.width >= preview.panelWidth * 0.9 && rect.height >= preview.panelHeight * 0.9))
}

export function layerPointAt(event: { clientX: number; clientY: number }, surface: HTMLElement) {
  const box = surface.getBoundingClientRect()
  const plane = surface.closest(".ui-exploded-preview-plane")
  if (!plane) return { x: (event.clientX - box.left) / box.width * preview.panelWidth,
    y: (event.clientY - box.top) / box.height * preview.surfaceHeight, displaySize: box }
  const a = new DOMMatrix(getComputedStyle(plane).transform)
  const inverse = new DOMMatrix([a.a, a.b, a.c, a.d, 0, 0]).invertSelf()
  const p = new DOMPoint(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2).matrixTransform(inverse)
  const { clientWidth: width, clientHeight: height } = surface
  return { x: (p.x / width + 0.5) * preview.panelWidth, y: (p.y / height + 0.5) * preview.surfaceHeight,
    displaySize: { width: width * Math.hypot(a.a, a.b), height: height * Math.hypot(a.c, a.d) } }
}

export function artworkFrame({ layer, section }: LayerArtworkTarget): Rect | undefined {
  if (layer === "keyboard" || !section) return { x: 0, y: 0, width: preview.panelWidth, height: preview.surfaceHeight }
  const key = artworkKeys().find(key => key.section === section)
  if (!key) return
  if (!isBaiduAtlas()) return key.rect
  const effective = preview.stateDocument ? effectivePreviewItem(preview.stateDocument, key, preview.skinState ?? 0) : key
  return foregroundSlot(layer) !== undefined && effective.foreRect || paddedRect(effective)
}

export function resizeArtworkBounds(rect: Rect, grip: string, dx: number, dy: number, shift: boolean): Rect {
  const left = grip.includes("w"), top = grip.includes("n")
  let width = Math.max(1, rect.width + dx * (left ? -1 : 1))
  let height = Math.max(1, rect.height + dy * (top ? -1 : 1))
  if (shift) {
    const sx = width / rect.width, sy = height / rect.height
    const scale = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy
    width = rect.width * scale
    height = rect.height * scale
  }
  return { x: rect.x + (left ? rect.width - width : 0), y: rect.y + (top ? rect.height - height : 0), width, height }
}

export function artworkCanvas(frame: Rect): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(frame.width))
  canvas.height = Math.max(1, Math.round(frame.height))
  return canvas
}

export async function captureArtwork(target: LayerArtworkTarget, frame: Rect, pressed = appState.previewLayerPressed): Promise<LayerArtwork> {
  designPixelBudget()(Math.ceil(frame.width) * Math.ceil(frame.height))
  const canvas = artworkCanvas(frame)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  const align = (rect: Rect) => ctx.setTransform(canvas.width / rect.width, 0, 0, canvas.height / rect.height,
    -rect.x * canvas.width / rect.width, -rect.y * canvas.height / rect.height)
  align(frame)
  let overflow: Rect | undefined
  let stretch: TileRect | undefined
  let source: LayerArtwork["source"]
  let hasImage = false
  let text: LayerArtwork["text"]
  await paintPreview(preview, () => ctx, { ...target, pressed, includeText: true,
    text: (anchor) => { text = { anchor: !text && isBaiduAtlas() ? anchor : undefined } },
    image: (visual, rect) => {
      if (!hasImage && isBaiduAtlas() && visual.image && visual.source) source = { visual: { ...visual, image: visual.image, source: visual.source }, rect }
      else source = undefined
      // 百度前景可以跨键。绘制前改用贴纸自身的范围截取，按键仍是偏移和吸附的参照。
      if (source && target.section && foregroundSlot(target.layer) !== undefined && !fitsFrame(rect, frame)) {
        designPixelBudget()(Math.ceil(rect.width) * Math.ceil(rect.height))
        overflow = rect
        setCanvasSize(canvas, Math.ceil(rect.width), Math.ceil(rect.height))
        align(rect)
      }
      hasImage = true
      if (!visual.inner || !visual.source) return
      const [x, y, width, height] = nineSliceRegion(visual, rect)
      stretch = [rect.x - frame.x + x, rect.y - frame.y + y, width, height]
    },
  })
  const bounds = inkBounds(ctx, overflow ?? frame)
  return { canvas, bounds: bounds ?? frame, overflow, stretch, source, hasImage, text, empty: !bounds }
}

export async function captureClipboardArtwork(target: LayerArtworkTarget, frame: Rect): Promise<ClipboardArtwork> {
  if (!isBaiduAtlas()) return { normal: await captureArtwork(target, frame) }
  const style = artworkStyle(target)
  const [normal, highlight] = await Promise.all([captureArtwork(target, frame, false), captureArtwork(target, frame, true)])
  return { normal, highlight, style }
}

/**
 * 不透明像素的外接矩形。给出 `extent` 时只读回并扫描这一块（外扩一圈，容纳描边和九宫格出血）；
 * 墨迹顶到窗口边缘就沿该方向扩到画布边界再扫一次，素材画到范围之外也不会被裁掉。
 */
function inkBounds(ctx: CanvasRenderingContext2D, frame: Rect, extent?: Rect): Rect | undefined {
  const { width, height } = ctx.canvas
  const scaleX = width / frame.width, scaleY = height / frame.height
  // 返回像素坐标的外接框，右下为开区间。
  const scan = (left: number, top: number, right: number, bottom: number) => {
    const boxWidth = right - left, boxHeight = bottom - top
    if (boxWidth <= 0 || boxHeight <= 0) return
    const pixels = ctx.getImageData(left, top, boxWidth, boxHeight).data
    let minX = boxWidth, minY = boxHeight, maxX = -1, maxY = -1
    for (let y = 0; y < boxHeight; y++) {
      const row = y * boxWidth * 4 + 3
      let first = -1, last = -1
      for (let x = 0; x < boxWidth; x++) if (pixels[row + x * 4]) { if (first < 0) first = x; last = x }
      if (first < 0) continue
      if (first < minX) minX = first
      if (last > maxX) maxX = last
      if (y < minY) minY = y
      maxY = y
    }
    return maxX < 0 ? undefined : { left: left + minX, top: top + minY, right: left + maxX + 1, bottom: top + maxY + 1 }
  }
  const measure = (box: { left: number; top: number; right: number; bottom: number }) => ({
    x: frame.x + box.left / scaleX, y: frame.y + box.top / scaleY,
    width: (box.right - box.left) / scaleX, height: (box.bottom - box.top) / scaleY,
  })
  if (!extent) { const whole = scan(0, 0, width, height); return whole && measure(whole) }
  const pad = Math.max(8, extent.width * 0.1, extent.height * 0.1)
  const left = Math.max(0, Math.floor((extent.x - pad - frame.x) * scaleX))
  const top = Math.max(0, Math.floor((extent.y - pad - frame.y) * scaleY))
  const right = Math.min(width, Math.ceil((extent.x + extent.width + pad - frame.x) * scaleX))
  const bottom = Math.min(height, Math.ceil((extent.y + extent.height + pad - frame.y) * scaleY))
  const near = scan(left, top, right, bottom)
  if (!near) return
  const west = near.left === left && left > 0, east = near.right === right && right < width
  const north = near.top === top && top > 0, south = near.bottom === bottom && bottom < height
  const box = west || east || north || south
    ? scan(west ? 0 : left, north ? 0 : top, east ? width : right, south ? height : bottom)
    : near
  return box && measure(box)
}

export async function captureLayerSelection(layer: PreviewLayer): Promise<Map<string, Rect>> {
  const frame = { x: 0, y: 0, width: preview.panelWidth, height: preview.surfaceHeight }
  // ponytail: one bounded scratch canvas measures rendered bounds, including text and overlapping artwork.
  const size = constrainedCanvasSize(frame.width, frame.height, 1024, 1024)
  const canvas = artworkCanvas({ ...frame, ...size })
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  const items = new Map<string, Rect>()
  const anchors: { x: number; y: number }[] = []
  let strayText = false
  await paintPreview(preview, () => ctx, { layer, pressed: appState.previewLayerPressed, includeText: true,
    text: point => { if (point) anchors.push(point); else strayText = true },
    item: (section, draw, rects) => {
      ctx.resetTransform()
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.scale(canvas.width / frame.width, canvas.height / frame.height)
      anchors.length = 0
      strayText = false
      draw(ctx)
      const drawn = rects?.()
      if (drawn === null) return
      // 文字只报锚点，取一块够大的窗口；锚点未知（固定前景区、回退文字）或矩形不可靠就整幅扫描。
      const reach = 64
      const window = drawn && !strayText
        ? inkExtent([...drawn, ...anchors.map(({ x, y }) => ({ x: x - reach, y: y - reach, width: reach * 2, height: reach * 2 }))])
        : undefined
      const bounds = inkBounds(ctx, frame, window)
      if (bounds) items.set(section, bounds)
    },
  })
  return items
}

export function layerSelectionItems(layer: PreviewLayer, artwork: Map<string, Rect>, action: LayerMultiSelect,
  existing: readonly string[], anchor?: string): Map<string, Rect> | undefined {
  if (action === "all") return artwork
  const selected = new Set(existing)
  if ("box" in action) {
    if (!action.additive) selected.clear()
    const { x, y, width, height } = action.box
    for (const [section, rect] of artwork) {
      if (rect.x < x + width && rect.x + rect.width > x && rect.y < y + height && rect.y + rect.height > y) selected.add(section)
    }
  } else {
    const section = layer === "keyboard" ? "" : action.section
    const rect = artwork.get(section)
    if (!rect) return
    if (action.single) return new Map([[section, rect]])
    if (action.range) {
      const all = [...artwork.keys()]
      const to = all.indexOf(section), index = anchor === undefined ? -1 : all.indexOf(anchor)
      const from = index < 0 ? to : index
      selected.clear()
      for (const key of all.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(key)
    } else if (selected.has(section) && !action.keep) selected.delete(section)
    else selected.add(section)
  }
  return new Map([...artwork].filter(([section]) => selected.has(section)))
}

export function artworkGuard(): () => void {
  source.commit()
  const { archive, layoutPath, previewLayerPressed } = appState
  const revision = archive?.revision
  const look = theme.value, direction = orientation.value, state = preview.skinState
  return () => {
    if (archive !== appState.archive || revision !== archive?.revision || layoutPath !== appState.layoutPath ||
      previewLayerPressed !== appState.previewLayerPressed || look !== theme.value || direction !== orientation.value ||
      state !== preview.skinState || !isEditing()) throw new Error("当前图层已改变，请重试")
  }
}

export async function loadLayerArtwork(name: string, read: () => Promise<Uint8Array>): Promise<ImageBitmap> {
  const source = await read()
  const bytes = /\.psd$/i.test(name) ? (await import("../psd-skin-import.ts")).flattenLayerPsd(source) : source
  if (!isPng(bytes) || bytes.length < 24) throw new Error("请选择有效的 PNG 或 PSD 图片")
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  designPixelBudget()(header.getUint32(16) * header.getUint32(20))
  return pngImage(bytes)
}

async function loadClipboardArtwork(file: File): Promise<ImageBitmap> {
  if (file.type === "image/png" || /\.(?:png|psd)$/i.test(file.name)) {
    return loadLayerArtwork(file.type === "image/png" ? "clipboard.png" : file.name, async () => new Uint8Array(await file.arrayBuffer()))
  }
  const image = await createImageBitmap(file)
  try {
    designPixelBudget()(image.width * image.height)
    return image
  } catch (error) {
    image.close()
    throw error
  }
}

export function deviceArtworkSize(image: ImageBitmap): "single" | "keys" | "panel" {
  if (!artworkKeys().length) return "panel"
  // ponytail: dimensions and alpha gutters distinguish panel artwork; ambiguous images are treated as one key.
  const panelAspect = preview.panelWidth / preview.surfaceHeight
  const aspectError = Math.abs(Math.log(image.width / image.height / panelAspect))
  if (aspectError >= 0.4) return "single"
  const scale = Math.min(1, 256 / Math.max(image.width, image.height))
  const canvas = artworkCanvas({ x: 0, y: 0, width: image.width * scale, height: image.height * scale })
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  const { width, height } = canvas
  ctx.drawImage(image, 0, 0, width, height)
  const mask = alphaMask(ctx.getImageData(0, 0, width, height).data, width, height)
  if (detectGridCells(mask, width, height).length >= 2) return "keys"
  if (image.width >= preview.panelWidth * 0.65 && image.height >= preview.surfaceHeight * 0.58) return aspectError < 0.18 ? "panel" : "keys"
  return "single"
}

export async function pasteLayerArtwork(layer: PreviewLayer, selected: readonly string[], check: () => void,
  file?: File, clipboard?: ClipboardArtwork): Promise<boolean> {
  const bitmap = file ? await loadClipboardArtwork(file) : undefined
  try {
    check()
    const { normal, highlight, style } = clipboard ?? {}
    const image = bitmap ?? normal?.canvas
    if (!image) return false
    const requested = new Set(selected)
    const sections = layer === "keyboard" || !requested.size ? [] : artworkKeys().filter(key => requested.has(key.section)).map(key => key.section)
    const single = layer !== "keyboard" && (!bitmap || deviceArtworkSize(bitmap) === "single")
    if (layer !== "keyboard" && !sections.length && (single || selected.length)) {
      showStatus("请先选中要粘贴的按键")
      return false
    }
    const kind = foregroundSlot(layer) === undefined ? layer : "foreground"
    if (style && kind === style.kind && style.path === styleConfigPath()) {
      const styles = styleConfigDocument()
      const ids = style.kind === "background" ? [style.id, style.highlight] : [style.id]
      if (ids.some(id => id && id !== "0" && !styles?.hasSection(`STYLE${id}`))) throw new Error("已复制的样式不存在")
      writeArtworkStyle(layer, sections, style)
      return true
    }
    const target = { layer, section: sections[0] }
    const grouped = layer !== "keyboard" && (!single || sections.length > 1)
    const frame = grouped ? undefined : artworkFrame(target)
    if (!grouped && !frame) return false
    const prepare = (source: HTMLCanvasElement | ImageBitmap, pressed: boolean, stretch?: TileRect) => {
      if (!frame) return layerArtworkInput(layer, source, sections, { check, single, stretch }, pressed)
      const canvas = artworkCanvas(frame)
      canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height)
      const scaled = stretch && scaleStretch(stretch, canvas.width / source.width, canvas.height / source.height)
      const prepared = positionLayerImage(target, canvas, scaled, "positioned")
      return layerArtworkInput(layer, prepared.image, sections,
        { check, single, nativeSize: prepared.nativeSize, stretch: prepared.stretch }, pressed)
    }
    const [input, alternate] = await Promise.all([
      prepare(image, !highlight && appState.previewLayerPressed, normal?.stretch),
      highlight && prepare(highlight.canvas, true, highlight.stretch),
    ])
    check()
    await (await import("./layout-image-replace")).replaceLayoutImage(input, alternate)
    return true
  } finally { bitmap?.close() }
}

export async function saveLayerArtwork(target: LayerArtworkTarget, image: HTMLCanvasElement | ImageBitmap, check: () => void,
  stretch?: TileRect, geometry?: "source" | "positioned"): Promise<void> {
  check()
  const prepared = positionLayerImage(target, image, stretch, geometry)
  await writeLayerArtwork(target.layer, prepared.image, target.section ? [target.section] : [], {
    check, single: Boolean(target.section), nativeSize: prepared.nativeSize, stretch: prepared.stretch,
  })
}

export async function saveBaiduArtworkMove(target: LayerArtworkTarget, check: () => void,
  variants: readonly { image: HTMLCanvasElement; stretch?: TileRect; geometry: "source" | "positioned" }[]): Promise<void> {
  check()
  const inputs = await Promise.all(variants.map(({ image, stretch, geometry }, index) =>
    layerArtworkInput(target.layer, image, target.section ? [target.section] : [],
      { check, single: Boolean(target.section), nativeSize: geometry === "source", stretch }, index === 1)))
  await (await import("./layout-image-replace")).replaceLayoutImage(inputs[0], inputs[1])
}

function positionLayerImage<T extends HTMLCanvasElement | ImageBitmap>(target: LayerArtworkTarget, image: T, stretch?: TileRect, geometry?: "source" | "positioned") {
  let output: T | HTMLCanvasElement = image
  const slot = foregroundSlot(target.layer)
  let nativeSize = geometry === "source"
  if (geometry === "positioned" && isBaiduAtlas() && slot !== undefined && target.section) {
    const item = artworkKeys().find(key => key.section === target.section)
    const key = item && (preview.stateDocument ? effectivePreviewItem(preview.stateDocument, item, preview.skinState ?? 0) : item)
    if (key && !key.foreRect) {
      // The native renderer centers this slice and then adds the offset. Pad around that anchor
      // so the baked pixels stay where they were dragged without moving the other image state.
      const [x, y] = foregroundOffset(preview.offsets, key, slot, paddedRect(key))
      if (x || y) {
        const width = image.width + Math.ceil(2 * Math.abs(x)), height = image.height + Math.ceil(2 * Math.abs(y))
        designPixelBudget()(width * height)
        const canvas = artworkCanvas({ x: 0, y: 0, width, height })
        const left = (width - image.width) / 2 - x, top = (height - image.height) / 2 - y
        canvas.getContext("2d")!.drawImage(image, left, top)
        output = canvas
        if (stretch) stretch = [stretch[0] + left, stretch[1] + top, stretch[2], stretch[3]]
        nativeSize = true
      }
    }
  }
  return { image: output, stretch, nativeSize }
}

export async function saveLayerArtworkBatch(layer: PreviewLayer,
  edits: readonly { section: string; image: HTMLCanvasElement; stretch?: TileRect; geometry: "source" | "positioned" }[],
  stretches: readonly LayerStretch[], check: () => void, textResizes?: readonly TextResize[]): Promise<void> {
  if (!edits.length && !stretches.length) return
  check()
  const images = edits.map(({ section, image, stretch, geometry }) => ({ section,
    ...positionLayerImage({ layer, section }, image, stretch, geometry),
  }))
  await (await import("./layout-image-replace")).replaceLayoutImage({ target: layerImageTarget(layer, appState.previewLayerPressed), bytes: new Uint8Array(), width: 0, height: 0,
    sections: [...edits, ...stretches].map(({ section }) => section), images, stretches, textResizes,
    layer: { check, foregroundSlot: foregroundSlot(layer), keepEmpty: true },
  })
}

function scaleStretch(stretch: TileRect, x: number, y: number): TileRect {
  return stretch.map((n, i) => Math.round(n * (i % 2 ? y : x))) as TileRect
}

export async function writeLayerArtwork(layer: PreviewLayer, image: HTMLCanvasElement | ImageBitmap, sections: readonly string[], options: LayoutImageInput["layer"]): Promise<void> {
  const input = await layerArtworkInput(layer, image, sections, options, options.pressed ?? appState.previewLayerPressed)
  options.check()
  await (await import("./layout-image-replace")).replaceLayoutImage(input)
}

async function layerArtworkInput(layer: PreviewLayer, image: HTMLCanvasElement | ImageBitmap, sections: readonly string[],
  options: LayoutImageInput["layer"], pressed: boolean): Promise<LayoutImageInput> {
  const { width, height } = image
  const bytes = await composePng(width, height, [{ image, rect: [0, 0, width, height] }])
  return { target: layerImageTarget(layer, pressed), bytes, width, height, sections,
    layer: { ...options, pressed, foregroundSlot: foregroundSlot(layer), keepEmpty: true } }
}
