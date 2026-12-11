// Pure-TypeScript animated GIF89a encoder and headless RGBA frame decoder (no DOM canvas required).
// Used to carry Sogou PNG-sequence backlight animations (`op.ini`) into Baidu BDS/BDI/SXI (`CATEGORY=2`
// `ANIM_PATH` / `af2`), and to unpack GIF key animations back into PNG sequences when exporting SSF.

import { decompressFrame, parseGIF } from "gifuct-js"
import { resizeImage, type RgbaImage } from "./png-codec.ts"

export type GifRgbaFrame = { image: RgbaImage; delayMs: number }

const TRANSPARENT_INDEX = 255
const MAX_COLORS = 255
const ALPHA_THRESHOLD = 16

type ColorBox = { colors: number[]; counts: Map<number, number> }

function quantizePalette(frames: readonly GifRgbaFrame[]): { palette: Uint8Array; colorCount: number } {
  // Sample RGBA pixels into 5-bit/channel buckets (32×32×32) for fast, smooth median-cut.
  const counts = new Map<number, number>()
  for (const { image } of frames) {
    const { data, width, height } = image
    const step = Math.max(1, Math.floor((width * height) / 16384))
    for (let i = 0; i < data.length; i += 4 * step) {
      if (data[i + 3] < ALPHA_THRESHOLD) continue
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const palette = new Uint8Array(256 * 3)
  const keys = [...counts.keys()]
  if (!keys.length) return { palette, colorCount: 0 }

  const channel = (key: number, axis: number) => axis === 0 ? (key >> 10) & 31 : axis === 1 ? (key >> 5) & 31 : key & 31
  const boxes: ColorBox[] = [{ colors: keys, counts }]
  while (boxes.length < MAX_COLORS) {
    let bestIndex = -1
    let bestRange = 0
    let bestAxis = 0
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]
      if (box.colors.length <= 1) continue
      for (let axis = 0; axis < 3; axis++) {
        let min = 31
        let max = 0
        for (const key of box.colors) {
          const v = channel(key, axis)
          if (v < min) min = v
          if (v > max) max = v
        }
        const range = max - min
        if (range > bestRange) {
          bestRange = range
          bestIndex = i
          bestAxis = axis
        }
      }
    }
    if (bestIndex < 0 || bestRange === 0) break
    const box = boxes.splice(bestIndex, 1)[0]
    box.colors.sort((a, b) => channel(a, bestAxis) - channel(b, bestAxis))
    const mid = Math.max(1, box.colors.length >> 1)
    boxes.push(
      { colors: box.colors.slice(0, mid), counts: box.counts },
      { colors: box.colors.slice(mid), counts: box.counts },
    )
  }

  const colorCount = Math.min(boxes.length, MAX_COLORS)
  for (let i = 0; i < colorCount; i++) {
    let r = 0, g = 0, b = 0, weight = 0
    for (const key of boxes[i].colors) {
      const w = boxes[i].counts.get(key) ?? 1
      r += (((key >> 10) & 31) * 255 / 31) * w
      g += (((key >> 5) & 31) * 255 / 31) * w
      b += ((key & 31) * 255 / 31) * w
      weight += w
    }
    palette[i * 3] = Math.round(r / weight)
    palette[i * 3 + 1] = Math.round(g / weight)
    palette[i * 3 + 2] = Math.round(b / weight)
  }
  return { palette, colorCount }
}

function mapFrameToIndices(image: RgbaImage, palette: Uint8Array, colorCount: number, cache: Int16Array): Uint8Array {
  const { data, width, height } = image
  const out = new Uint8Array(width * height)
  for (let p = 0, i = 0; p < out.length; p++, i += 4) {
    if (data[i + 3] < ALPHA_THRESHOLD) {
      out[p] = TRANSPARENT_INDEX
      continue
    }
    const r = data[i], g = data[i + 1], b = data[i + 2]
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    let matched = cache[key]
    if (matched < 0) {
      let best = 0
      let bestDist = Infinity
      for (let c = 0; c < colorCount; c++) {
        const dr = r - palette[c * 3]
        const dg = g - palette[c * 3 + 1]
        const db = b - palette[c * 3 + 2]
        const dist = dr * dr + dg * dg + db * db
        if (dist < bestDist) {
          bestDist = dist
          best = c
          if (dist === 0) break
        }
      }
      matched = best
      cache[key] = best
    }
    out[p] = matched
  }
  return out
}

/** Standard GIF variable-width LZW encoder (minCodeSize = 8). */
function lzwEncode(indices: Uint8Array): Uint8Array {
  const minCodeSize = 8
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const chunks: number[] = [minCodeSize]
  const block: number[] = []

  let bitBuffer = 0
  let bitCount = 0
  const flushBlock = () => {
    if (!block.length) return
    chunks.push(block.length, ...block)
    block.length = 0
  }
  const emit = (code: number, size: number) => {
    bitBuffer |= code << bitCount
    bitCount += size
    while (bitCount >= 8) {
      block.push(bitBuffer & 0xff)
      if (block.length === 255) flushBlock()
      bitBuffer >>= 8
      bitCount -= 8
    }
  }

  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  // Fast flat open-addressed hash table: key = (prefix << 8) | suffix.
  const HASH_SIZE = 8192
  const hashKey = new Int32Array(HASH_SIZE).fill(-1)
  const hashVal = new Int32Array(HASH_SIZE)

  const reset = () => {
    hashKey.fill(-1)
    codeSize = minCodeSize + 1
    nextCode = eoiCode + 1
  }

  emit(clearCode, codeSize)
  if (indices.length) {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      let slot = ((key * 2654435761) >>> 19) & (HASH_SIZE - 1)
      let found = -1
      while (hashKey[slot] !== -1) {
        if (hashKey[slot] === key) {
          found = hashVal[slot]
          break
        }
        slot = (slot + 1) & (HASH_SIZE - 1)
      }
      if (found !== -1) {
        prefix = found
      } else {
        emit(prefix, codeSize)
        if (nextCode < 4096) {
          hashKey[slot] = key
          hashVal[slot] = nextCode++
          if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++
        } else {
          emit(clearCode, codeSize)
          reset()
        }
        prefix = k
      }
    }
    emit(prefix, codeSize)
  }
  emit(eoiCode, codeSize)
  if (bitCount > 0) {
    block.push(bitBuffer & 0xff)
  }
  flushBlock()
  chunks.push(0) // Block terminator
  return new Uint8Array(chunks)
}

/**
 * Encodes RGBA frames into a compact animated GIF89a with transparency and restore-to-background
 * disposal (so semi-transparent glow frames never smear across frames).
 */
/**
 * GIF has 1-bit transparency, so a soft glow would turn into a hard opaque disc. Floyd–Steinberg
 * dithering of the alpha channel keeps its falloff as pixel density, which the client's scaling smooths.
 */
function ditheredAlpha(image: RgbaImage): RgbaImage {
  const { width, height } = image
  const data = new Uint8Array(image.data)
  const error = new Float32Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x
    const wanted = data[p * 4 + 3] + error[p]
    const shown = wanted >= 128 ? 255 : 0
    data[p * 4 + 3] = shown
    const rest = wanted - shown
    if (x + 1 < width) error[p + 1] += rest * 7 / 16
    if (y + 1 < height) {
      if (x > 0) error[p + width - 1] += rest * 3 / 16
      error[p + width] += rest * 5 / 16
      if (x + 1 < width) error[p + width + 1] += rest / 16
    }
  }
  return { ...image, data }
}

export function encodeAnimatedGif(
  frames: readonly GifRgbaFrame[],
  options: { loop?: number; maxSize?: number; ditherAlpha?: boolean } = {},
): Uint8Array {
  if (!frames.length) throw new Error("GIF 编码需要至少一帧图像")
  const maxSize = options.maxSize ?? 0
  const baseWidth = frames[0].image.width
  const baseHeight = frames[0].image.height
  const scale = maxSize > 0 && Math.max(baseWidth, baseHeight) > maxSize
    ? maxSize / Math.max(baseWidth, baseHeight)
    : 1
  const width = Math.max(1, Math.round(baseWidth * scale))
  const height = Math.max(1, Math.round(baseHeight * scale))

  const normalized = frames.map(({ image, delayMs }) => ({
    image: options.ditherAlpha ? ditheredAlpha(image.width === width && image.height === height ? image : resizeImage(image, width, height)) : image.width === width && image.height === height ? image : resizeImage(image, width, height),
    delayMs,
  }))
  const { palette, colorCount } = quantizePalette(normalized)
  const searchColors = Math.max(1, colorCount)
  const colorCache = new Int16Array(32768).fill(-1)

  const parts: Uint8Array[] = []
  const u16 = (value: number) => [value & 0xff, (value >> 8) & 0xff]

  // GIF89a header + Logical Screen Descriptor (256-color global palette: 0xf7).
  parts.push(new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    ...u16(width), ...u16(height),
    0xf7, TRANSPARENT_INDEX, 0x00,
  ]))
  parts.push(palette)

  // NETSCAPE2.0 looping extension (0 = infinite; omit for single-shot, or write explicit loop count).
  if (options.loop !== undefined && options.loop >= 0) {
    parts.push(new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
      0x03, 0x01, ...u16(options.loop), 0x00,
    ]))
  }

  let exactTime = 0, encodedTime = 0
  for (const { image, delayMs } of normalized) {
    exactTime += Math.min(655350, Math.max(20, delayMs)) / 10
    const centiseconds = Math.min(65535, Math.max(2, Math.round(exactTime) - encodedTime))
    encodedTime += centiseconds
    // Graphic Control Extension: disposal = 2 (restore to background), transparent flag = 1.
    parts.push(new Uint8Array([
      0x21, 0xf9, 0x04,
      0x09, ...u16(centiseconds), TRANSPARENT_INDEX, 0x00,
    ]))
    // Image Descriptor (full canvas, no local palette).
    parts.push(new Uint8Array([
      0x2c, 0x00, 0x00, 0x00, 0x00,
      ...u16(width), ...u16(height),
      0x00,
    ]))
    parts.push(lzwEncode(mapFrameToIndices(image, palette, searchColors, colorCache)))
  }
  parts.push(new Uint8Array([0x3b])) // GIF Trailer

  const total = parts.reduce((sum, chunk) => sum + chunk.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of parts) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

/** Decodes a GIF into full-canvas composited RGBA frames without requiring DOM Canvas. */
export function decodeGifRgbaFrames(bytes: Uint8Array): GifRgbaFrame[] {
  let gif: ReturnType<typeof parseGIF>
  try {
    gif = parseGIF(new Uint8Array(bytes).buffer)
  } catch {
    return []
  }
  if (gif.header?.signature !== "GIF" || !["87a", "89a"].includes(gif.header.version)) return []
  const { width, height } = gif.lsd
  const images = gif.frames.filter((frame) => "image" in frame)
  if (!width || !height || width * height * images.length > 32_000_000) return []

  const canvas = new Uint8Array(width * height * 4)
  const output: GifRgbaFrame[] = []
  for (const raw of images) {
    let frame
    try {
      frame = decompressFrame(raw, gif.gct, true)
    } catch {
      continue
    }
    const { left, top, width: w, height: h } = frame.dims
    if (!w || !h || left < 0 || top < 0 || left + w > width || top + h > height) continue
    const previous = frame.disposalType === 3 ? canvas.slice() : undefined
    const patch = frame.patch
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const src = (y * w + x) * 4
        if (patch[src + 3] === 0) continue
        const dst = ((top + y) * width + (left + x)) * 4
        canvas[dst] = patch[src]
        canvas[dst + 1] = patch[src + 1]
        canvas[dst + 2] = patch[src + 2]
        canvas[dst + 3] = patch[src + 3]
      }
    }
    output.push({ image: { width, height, data: canvas.slice() }, delayMs: Math.max(10, frame.delay || 100) })
    if (frame.disposalType === 2) {
      for (let y = 0; y < h; y++) {
        const start = ((top + y) * width + left) * 4
        canvas.fill(0, start, start + w * 4)
      }
    } else if (previous) {
      canvas.set(previous)
    }
  }
  return output
}
