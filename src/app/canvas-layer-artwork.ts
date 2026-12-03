import { designPixelBudget } from "../psd-design.ts"
import { isPng } from "../ssf/ssf-png.ts"
import { paintPreview } from "../preview-paint.ts"
import { nineSliceRegion } from "../preview-draw.ts"
import { foregroundSlot, type PreviewLayer } from "../preview-planes.ts"
import { effectivePreviewItem, paddedRect, visiblePreviewItems, type Rect } from "../preview-items.ts"
import type { TileRect } from "../tiles.ts"
import { preview, source } from "./canvas-interaction"
import { orientation, theme } from "./dom"
import { isEditing } from "./edit-history"
import { composePng, pngImage } from "./file-operations"
import { replaceLayoutImage } from "./layout-image-replace"
import { flattenLayerPsd } from "./preview-layer-files"
import { appState } from "./state"

export type LayerArtworkTarget = { layer: PreviewLayer; section?: string }
export type LayerArtwork = { canvas: HTMLCanvasElement; bounds: Rect; stretch?: TileRect; hasImage: boolean; empty: boolean }

export function artworkKeys() {
  return visiblePreviewItems(preview.keys, preview.skinState).filter(({ editable, section, rect }) => editable &&
    /^KEY\d+$/.test(section) && !(rect.x <= 0 && rect.y <= 0 && rect.width >= preview.panelWidth * 0.9 && rect.height >= preview.panelHeight * 0.9))
}

export function artworkFrame({ layer, section }: LayerArtworkTarget): Rect | undefined {
  if (layer === "keyboard" || !section) return { x: 0, y: 0, width: preview.panelWidth, height: preview.surfaceHeight }
  const key = artworkKeys().find(key => key.section === section)
  if (!key) return
  if (appState.archive?.format !== "bdi" && appState.archive?.format !== "bds") return key.rect
  const effective = preview.stateDocument ? effectivePreviewItem(preview.stateDocument, key, preview.skinState ?? 0) : key
  return foregroundSlot(layer) !== undefined && effective.foreRect || paddedRect(effective)
}

export function artworkCanvas(frame: Rect): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(frame.width))
  canvas.height = Math.max(1, Math.round(frame.height))
  return canvas
}

export async function captureArtwork(target: LayerArtworkTarget, frame: Rect, analyze = true): Promise<LayerArtwork> {
  designPixelBudget()(Math.ceil(frame.width) * Math.ceil(frame.height))
  const canvas = artworkCanvas(frame)
  const ctx = canvas.getContext("2d", { willReadFrequently: analyze })!
  ctx.setTransform(canvas.width / frame.width, 0, 0, canvas.height / frame.height,
    -frame.x * canvas.width / frame.width, -frame.y * canvas.height / frame.height)
  let stretch: TileRect | undefined
  let hasImage = false
  await paintPreview(preview, () => ctx, { ...target, pressed: appState.previewLayerPressed, includeText: true,
    image: analyze ? (visual, rect) => {
      hasImage = true
      const { inner, source } = visual
      if (!inner || !source) return
      if (target.layer === "background" && preview.resolver?.androidKeyLayers) {
        const [x, y, width, height] = nineSliceRegion(visual, rect)
        stretch = [rect.x - frame.x + x, rect.y - frame.y + y, width, height]
        return
      }
      const width = rect.width / source[2], height = rect.height / source[3]
      stretch = [(rect.x - frame.x) + inner[0] * width, (rect.y - frame.y) + inner[1] * height,
        inner[2] * width, inner[3] * height].map(Math.round) as TileRect
    } : undefined,
  })
  if (!analyze) return { canvas, bounds: frame, hasImage, empty: false }
  const { width, height } = canvas
  const pixels = ctx.getImageData(0, 0, width, height).data
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!pixels[(y * width + x) * 4 + 3]) continue
    left = Math.min(x, left); right = Math.max(x, right)
    top = Math.min(y, top); bottom = y
  }
  const empty = right < left
  const bounds = empty ? frame : { x: frame.x + left * frame.width / width, y: frame.y + top * frame.height / height,
    width: (right - left + 1) * frame.width / width, height: (bottom - top + 1) * frame.height / height }
  return { canvas, bounds, stretch, hasImage, empty }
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
  const bytes = /\.psd$/i.test(name) ? flattenLayerPsd(source) : source
  if (!isPng(bytes) || bytes.length < 24) throw new Error("请选择有效的 PNG 或 PSD 图片")
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  designPixelBudget()(header.getUint32(16) * header.getUint32(20))
  return pngImage(bytes)
}

export async function loadClipboardArtwork(file: File): Promise<ImageBitmap> {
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

export async function saveLayerArtwork(target: LayerArtworkTarget, image: HTMLCanvasElement | ImageBitmap, check: () => void, stretch?: TileRect): Promise<void> {
  const slot = foregroundSlot(target.layer), pressed = appState.previewLayerPressed
  const imageTarget = target.layer === "keyboard" ? "panel" : slot !== undefined ?
    (pressed ? "fore-highlight" : "fore-normal") : (pressed ? "key-highlight" : "key-normal")
  const { width, height } = image
  const bytes = await composePng(width, height, [{ image, rect: [0, 0, width, height] }])
  check()
  await replaceLayoutImage({ target: imageTarget, bytes, width, height, sections: target.section ? [target.section] : [],
    layer: { check, foregroundSlot: slot, single: Boolean(target.section), stretch, keepEmpty: true } })
}
