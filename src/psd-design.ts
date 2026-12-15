import type { Layer } from "ag-psd"
import { zlibSync } from "fflate"
import { maxProjectPixels } from "./raster-budget.ts"
import type { Rect } from "./preview-items.ts"
import { maxPsdBytes, psdAssetsGroup, writePsdSkinMetadata, type PsdLayoutInfo } from "./psd-skin-metadata.ts"

// Keep individual rasters within WebKit canvas limits and bound the encoder's working set.
const maxDimension = 30_000
const maxRasterPixels = 16_000_000

function checkSize(width: number, height: number, budget: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > maxDimension || height > maxDimension || width * height > budget) {
    throw new Error(`PSD 尺寸超出原尺寸导出上限（${width} × ${height}），未缩小布局`)
  }
}

function canvasContext(width: number, height: number, read = false): CanvasRenderingContext2D {
  checkSize(width, height, maxRasterPixels)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { willReadFrequently: read })
  if (!context) throw new Error("无法创建 PSD 绘图画布")
  return context
}

function alphaBounds({ data, width, height }: ImageData) {
  let left = width, top = height, right = 0, bottom = 0
  for (let y = 0, index = 3; y < height; y++) {
    for (let x = 0; x < width; x++, index += 4) {
      if (!data[index]) continue
      if (x < left) left = x
      if (x >= right) right = x + 1
      if (y < top) top = y
      bottom = y + 1
    }
  }
  if (right) return { left, top, right, bottom }
}

type DesignLayout = { name: string; image: ImageData; layers: Layer[] }
export type SkinDesignLayout = DesignLayout & { design: PsdLayoutInfo }

export function layoutRaster(name: string, width: number, height: number, reserve: (pixels: number) => void) {
  reserve(width * height)
  const composite = canvasContext(width, height, true)
  const raster = canvasContext(width, height, true)
  const layers: Layer[] = []
  let pending: { name: string; group: Layer[]; top: number; sample: Rect } | undefined
  const flush = () => {
    if (!pending) return
    const { name, group, top, sample } = pending
    pending = undefined
    raster.restore()
    if (sample.width <= 0 || sample.height <= 0) return
    const pixels = raster.getImageData(sample.x, sample.y, sample.width, sample.height)
    const bounds = alphaBounds(pixels)
    if (!bounds) return
    const { left, top: y, right, bottom } = bounds
    const w = right - left, h = bottom - y
    reserve(w * h)
    let imageData = pixels
    if (w !== pixels.width || h !== pixels.height) {
      imageData = raster.createImageData(w, h)
      for (let row = 0; row < h; row++) {
        const start = ((y + row) * pixels.width + left) * 4
        imageData.data.set(pixels.data.subarray(start, start + w * 4), row * w * 4)
      }
    }
    const x = sample.x + left, localY = sample.y + y
    group.push({ name, left: x, top: top + localY, imageData })
    composite.drawImage(raster.canvas, x, localY, w, h, x, top + localY, w, h)
  }
  return {
    surface(label: string, top: number, height: number, coordinates = { width, height }) {
      flush()
      const group: Layer[] = []
      layers.push({ name: label, children: group, opened: false })
      const sx = width / coordinates.width, sy = height / coordinates.height
      return (name: string, bounds?: Rect) => {
        flush()
        const x = bounds ? Math.max(0, Math.floor(bounds.x * sx) - 1) : 0
        const y = bounds ? Math.max(0, Math.floor(bounds.y * sy) - 1) : 0
        const right = bounds ? Math.min(width, Math.ceil((bounds.x + bounds.width) * sx) + 1) : width
        const bottom = bounds ? Math.min(height, Math.ceil((bounds.y + bounds.height) * sy) + 1) : height
        const sample = { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
        raster.save()
        raster.clearRect(x, y, sample.width, sample.height)
        raster.beginPath()
        raster.rect(x, y, sample.width, sample.height)
        raster.clip()
        raster.setTransform(sx, 0, 0, sy, 0, 0)
        pending = { name, group, top, sample }
        return raster
      }
    },
    finish(organize?: (layers: Layer[]) => void): DesignLayout {
      flush()
      if (organize) {
        organize(layers)
        const draw = (layer: Layer) => {
          if (layer.hidden) return
          if (layer.children) layer.children.forEach(draw)
          else if (layer.imageData) {
            const image = layer.imageData as ImageData
            raster.putImageData(image, 0, 0)
            composite.drawImage(raster.canvas, 0, 0, image.width, image.height, layer.left ?? 0, layer.top ?? 0, image.width, image.height)
          }
        }
        composite.clearRect(0, 0, width, height)
        layers.forEach(draw)
      }
      return { name, image: composite.getImageData(0, 0, width, height), layers: layers.filter(layer => layer.children?.length) }
    },
    dispose() {
      composite.canvas.width = raster.canvas.width = 0
    },
  }
}

export async function imageAssetLayer(name: string, image: ImageBitmap, reserve: (pixels: number) => void): Promise<Layer> {
  const { ChannelID, ColorMode, Compression } = await import("ag-psd")
  const { width, height } = image
  const context = canvasContext(width, height, true)
  try {
    context.drawImage(image, 0, 0)
    // Store PSD-ready channels so only the current source needs an RGBA buffer.
    const { data } = context.getImageData(0, 0, width, height)
    const plane = new Uint8Array(width * height)
    const channels = [ChannelID.Transparency, ChannelID.Color0, ChannelID.Color1, ChannelID.Color2].map(id => {
      const offset = id === ChannelID.Transparency ? 3 : id
      for (let i = 0; i < plane.length; i++) plane[i] = data[i * 4 + offset]
      const compressed = zlibSync(plane, { level: 1 })
      reserve(Math.ceil(compressed.byteLength / 4))
      return { id, compression: Compression.ZipWithoutPrediction, data: compressed }
    })
    return { name, hidden: true, left: 0, top: 0, right: width, bottom: height,
      rawData: { colorMode: ColorMode.RGB, bitsPerChannel: 8, large: false, channels } }
  } finally {
    context.canvas.width = 0
  }
}

export async function encodeDesignPsd(layouts: SkinDesignLayout[], assets: Layer[]): Promise<Uint8Array> {
  if (!layouts.length && !assets.length) throw new Error("当前皮肤没有可导出的布局或图片")
  const { writePsdUint8Array } = await import("ag-psd")
  const gap = 24
  const target = Math.max(0, ...layouts.map(({ image }) => image.width),
    Math.ceil(Math.sqrt(layouts.reduce((area, { image }) => area + (image.width + gap) * (image.height + gap), 0))))
  let x = 0, y = 0, rowHeight = 0
  // Hidden material retains its full layer bounds without enlarging the merged layout image.
  let width = layouts.length ? 1 : Math.max(1, ...assets.map(asset => asset.imageData?.width ?? asset.right ?? 0))
  let height = layouts.length ? 1 : Math.max(1, ...assets.map(asset => asset.imageData?.height ?? asset.bottom ?? 0))
  const positions = layouts.map(({ image }) => {
    if (x && x + image.width > target) {
      y += rowHeight + gap
      x = rowHeight = 0
    }
    const position = { x, y }
    width = Math.max(width, x + image.width)
    height = Math.max(height, y + image.height)
    x += image.width + gap
    rowHeight = Math.max(rowHeight, image.height)
    return position
  })
  checkSize(width, height, maxProjectPixels)
  const data = new Uint8ClampedArray(width * height * 4)
  const children: Layer[] = []
  for (const [index, { name, image, layers }] of layouts.entries()) {
    const { x, y } = positions[index]
    const stride = image.width * 4
    for (let row = 0; row < image.height; row++) {
      data.set(image.data.subarray(row * stride, (row + 1) * stride), ((row + y) * width + x) * 4)
    }
    const positionLayer = (layer: Layer): Layer => layer.children
      ? { ...layer, children: layer.children.map(positionLayer) }
      : { ...layer, left: (layer.left ?? 0) + x, top: (layer.top ?? 0) + y }
    children.push({ name, children: layers.map(positionLayer), opened: false })
  }
  if (assets.length) children.unshift({ name: psdAssetsGroup, children: assets, opened: false })
  const boards = layouts.map(({ design }, index): PsdLayoutInfo => {
    const { x, y } = positions[index]
    const [left, top, w, h] = design.panel
    const board: PsdLayoutInfo = { ...design, panel: [x + left, y + top, w, h] }
    if ((!board.kind || board.kind === "keyboard") && board.candidate) {
      const [cx, cy, cw, ch] = board.candidate.rect
      board.candidate = { ...board.candidate, rect: [x + cx, y + cy, cw, ch] }
    }
    return board
  })
  const bytes = writePsdUint8Array({ width, height, children, imageData: { width, height, data },
    imageResources: boards.length ? { xmpMetadata: writePsdSkinMetadata(boards) } : undefined }, { noBackground: true })
  if (bytes.byteLength > maxPsdBytes) throw new Error("PSD 文件超出导入容量上限，请减少所选布局")
  return bytes
}

export { designPixelBudget } from "./raster-budget.ts"
