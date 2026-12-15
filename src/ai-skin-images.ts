import { bytesToBase64 } from "./bytes.ts"
import type { TileRect, TileSlice } from "./tiles.ts"

export type AiSkinImageFile = {
  path: string
  bytes: Uint8Array
  /** The image's slices, as the skin keeps them (a Baidu .til, a Palm tile map in skin.json). */
  slices?: readonly TileSlice[]
}

export type AiSkinImageDraft = { path: string; syntax: "png"; before?: Uint8Array; after: Uint8Array; created?: boolean }

type Rgb = [number, number, number]

const MAX_VIEW_SIDE = 384
const MAX_VIEW_SLICES = 24
const NEUTRAL_SATURATION = 0.15

export function parseHexColor(value: string): Rgb {
  const match = value.trim().replace(/^#/, "").match(/^(?:[0-9a-f]{2})?([0-9a-f]{6})$/i)
  if (!match) throw new Error("颜色必须是 RRGGBB 或 AARRGGBB")
  const hex = match[1]
  return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)) as Rgb
}

function toHsl([r, g, b]: Rgb): Rgb {
  const [red, green, blue] = [r / 255, g / 255, b / 255]
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === red ? (green - blue) / d + (green < blue ? 6 : 0) : max === green ? (blue - red) / d + 2 : (red - green) / d + 4
  return [h / 6, s, l]
}

function fromHsl([h, s, l]: Rgb): Rgb {
  if (!s) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t: number) => {
    t = (t + 1) % 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  return [channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255]
}

/**
 * Recolours RGBA pixels in place: hue and saturation become the target's, lightness is
 * scaled so the region's average matches the target, keeping gloss, shading and alpha.
 * With preserveNeutral, grey/white/black pixels (glyphs, shadows) are left untouched.
 */
export function tintPixels(data: Uint8ClampedArray, color: Rgb, preserveNeutral = true): number {
  const [hue, saturation, lightness] = toHsl(color)
  const picked: number[] = []
  let total = 0
  for (let index = 0; index < data.length; index += 4) {
    if (!data[index + 3]) continue
    const hsl = toHsl([data[index], data[index + 1], data[index + 2]])
    if (preserveNeutral && hsl[1] < NEUTRAL_SATURATION) continue
    picked.push(index)
    total += hsl[2]
  }
  if (!picked.length) return 0
  const average = total / picked.length
  for (const index of picked) {
    const l = toHsl([data[index], data[index + 1], data[index + 2]])[2]
    const nextL = average < 0.02
      ? lightness
      : l <= average
        ? (l / average) * lightness
        : average >= 0.999
          ? lightness
          : lightness + ((l - average) / (1 - average)) * (1 - lightness)
    const rgb = fromHsl([hue, saturation, Math.min(1, Math.max(0, nextL))])
    data[index] = rgb[0]
    data[index + 1] = rgb[1]
    data[index + 2] = rgb[2]
  }
  return picked.length
}

export function base64(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
}

function isPngBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
}

async function decode(bytes: Uint8Array): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes as BlobPart], { type: "image/png" }))
}

async function encode(canvas: OffscreenCanvas): Promise<Uint8Array> {
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer())
}

/** Returns valid PNG bytes, transcoding browser-decodable formats (JPEG/WebP/GIF/BMP) when needed. */
export async function ensurePngBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (isPngBytes(bytes)) return bytes.slice()
  const image = await createImageBitmap(new Blob([bytes as BlobPart]))
  try {
    const [canvas, context] = canvas2d(image.width, image.height)
    context.drawImage(image, 0, 0)
    return await encode(canvas)
  } finally {
    image.close()
  }
}

export async function previewImageDataUrl(bytes: Uint8Array): Promise<string> {
  const image = await createImageBitmap(new Blob([bytes as BlobPart]))
  try {
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height))
    const [canvas, context] = canvas2d(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return `data:image/png;base64,${base64(await encode(canvas))}`
  } finally {
    image.close()
  }
}

function canvas2d(width: number, height: number): [OffscreenCanvas, OffscreenCanvasRenderingContext2D] {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("无法创建图片画布")
  return [canvas, context]
}

/** PNG assets the AI may view and redraw; edits stay in memory as drafts. */
export class AiSkinImages {
  private readonly files = new Map<string, AiSkinImageFile>()
  private readonly current = new Map<string, Uint8Array>()
  private readonly createdPaths = new Set<string>()

  constructor(files: readonly AiSkinImageFile[]) {
    for (const file of files) this.files.set(file.path, file)
  }

  paths(): string[] {
    return [...this.files.keys()].sort()
  }

  bytes(path: string): Uint8Array {
    const file = this.files.get(path)
    if (!file) throw new Error(`不允许访问未授权图片：${path}`)
    return this.current.get(path) ?? file.bytes
  }

  slices(path: string): Array<{ index: number; rect: TileRect }> {
    this.bytes(path)
    return (this.files.get(path)!.slices ?? []).map((slice) => ({ index: slice.index, rect: slice.source }))
  }

  private rect(path: string, image: ImageBitmap, slice?: number): TileRect {
    if (slice === undefined) return [0, 0, image.width, image.height]
    const found = this.slices(path).find((entry) => entry.index === slice)
    if (!found) throw new Error(`图片 ${path} 没有切片 IMG${slice}`)
    const [x, y, width, height] = found.rect
    if (width <= 0 || height <= 0 || x < 0 || y < 0 || x + width > image.width || y + height > image.height) {
      throw new Error(`切片 IMG${slice} 超出图片范围`)
    }
    return found.rect
  }

  /** Returns a downscaled PNG of the image or one slice, plus its average colour for text-only models. */
  async view(path: string, slice?: number) {
    const image = await decode(this.bytes(path))
    try {
      const [x, y, width, height] = this.rect(path, image, slice)
      const scale = Math.min(1, MAX_VIEW_SIDE / Math.max(width, height))
      const [canvas, context] = canvas2d(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      const sum = [0, 0, 0, 0]
      for (let index = 0; index < pixels.length; index += 4) {
        const alpha = pixels[index + 3]
        for (let channel = 0; channel < 3; channel++) sum[channel] += pixels[index + channel] * alpha
        sum[3] += alpha
      }
      const averageColor = sum[3]
        ? sum.slice(0, 3).map((value) => Math.round(value / sum[3]).toString(16).padStart(2, "0")).join("").toUpperCase()
        : "透明"
      const allSlices = slice === undefined ? this.slices(path) : undefined
      const slices = allSlices && allSlices.length > MAX_VIEW_SLICES ? allSlices.slice(0, MAX_VIEW_SLICES) : allSlices
      return {
        info: {
          path,
          imageSize: [image.width, image.height],
          rect: [x, y, width, height],
          averageColor,
          slices,
          ...(allSlices && allSlices.length > MAX_VIEW_SLICES ? { sliceCount: allSlices.length, slicesTruncated: true } : {}),
        },
        png: base64(await encode(canvas)),
      }
    } finally {
      image.close()
    }
  }

  async recolor(path: string, color: string, slice?: number, preserveNeutral = true): Promise<number> {
    const rgb = parseHexColor(color)
    const image = await decode(this.bytes(path))
    try {
      const [x, y, width, height] = this.rect(path, image, slice)
      const [canvas, context] = canvas2d(image.width, image.height)
      context.drawImage(image, 0, 0)
      const region = context.getImageData(x, y, width, height)
      const changed = tintPixels(region.data, rgb, preserveNeutral)
      if (!changed) return 0
      context.putImageData(region, x, y)
      this.current.set(path, await encode(canvas))
      return changed
    } finally {
      image.close()
    }
  }

  async recolorMany(
    path: string,
    entries: readonly { slice?: number; color: string; preserveNeutral?: boolean }[],
  ): Promise<{ slices: number; recoloredPixels: number; unchangedSlices: number[] }> {
    const parsed = entries.map((entry) => ({
      slice: entry.slice,
      rgb: parseHexColor(entry.color),
      preserveNeutral: entry.preserveNeutral ?? true,
    }))
    const image = await decode(this.bytes(path))
    try {
      const regions = parsed.map((entry) => ({ ...entry, rect: this.rect(path, image, entry.slice) }))
      const [canvas, context] = canvas2d(image.width, image.height)
      context.drawImage(image, 0, 0)
      let recoloredPixels = 0
      const unchangedSlices: number[] = []
      for (const entry of regions) {
        const [x, y, width, height] = entry.rect
        const region = context.getImageData(x, y, width, height)
        const changed = tintPixels(region.data, entry.rgb, entry.preserveNeutral)
        if (changed) {
          context.putImageData(region, x, y)
          recoloredPixels += changed
        } else if (entry.slice !== undefined) {
          unchangedSlices.push(entry.slice)
        }
      }
      if (recoloredPixels) this.current.set(path, await encode(canvas))
      return { slices: regions.length, recoloredPixels, unchangedSlices }
    } finally {
      image.close()
    }
  }

  /** Draws a generated picture over the image or slice (cover fit); keepShape clips it to the original alpha. */
  async paint(path: string, picture: Uint8Array, slice?: number, keepShape = true): Promise<void> {
    const image = await decode(this.bytes(path))
    try {
      const source = await createImageBitmap(new Blob([picture as BlobPart]))
      try {
        const [x, y, width, height] = this.rect(path, image, slice)
        const [patch, patchContext] = canvas2d(width, height)
        const scale = Math.max(width / source.width, height / source.height)
        patchContext.drawImage(source, (width - source.width * scale) / 2, (height - source.height * scale) / 2, source.width * scale, source.height * scale)
        if (keepShape) {
          patchContext.globalCompositeOperation = "destination-in"
          patchContext.drawImage(image, x, y, width, height, 0, 0, width, height)
        }
        const [canvas, context] = canvas2d(image.width, image.height)
        context.drawImage(image, 0, 0)
        context.clearRect(x, y, width, height)
        context.drawImage(patch, x, y)
        this.current.set(path, await encode(canvas))
      } finally {
        source.close()
      }
    } finally {
      image.close()
    }
  }

  /** Creates a new PNG asset in memory (e.g. a particle sprite inside res/). */
  async createImage(path: string, bytes: Uint8Array): Promise<{ width: number; height: number }> {
    const clean = path.trim()
    const segments = clean.split(/[\\/]/)
    if (!clean || clean.startsWith("/") || clean.includes("\\") || segments.includes("..") || segments.includes(".") || !/\.png$/i.test(clean)) {
      throw new Error(`新建图片路径无效：${path}`)
    }
    if (this.files.has(clean)) throw new Error(`图片已存在：${clean}`)
    const image = await createImageBitmap(new Blob([bytes as BlobPart]))
    try {
      const size = { width: image.width, height: image.height }
      let png: Uint8Array
      if (isPngBytes(bytes)) {
        png = bytes.slice()
      } else {
        const [canvas, context] = canvas2d(image.width, image.height)
        context.drawImage(image, 0, 0)
        png = await encode(canvas)
      }
      this.files.set(clean, { path: clean, bytes: png })
      this.current.set(clean, png)
      this.createdPaths.add(clean)
      return size
    } finally {
      image.close()
    }
  }

  changes(): AiSkinImageDraft[] {
    return [...this.current].map(([path, after]) => this.createdPaths.has(path)
      ? { path, syntax: "png" as const, after, created: true }
      : { path, syntax: "png" as const, before: this.files.get(path)!.bytes, after })
  }
}
