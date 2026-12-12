// Pure-TypeScript animated GIF89a encoder and headless RGBA frame decoder (no DOM canvas required).
// Used to carry Sogou PNG-sequence backlight animations (`op.ini`) into Baidu BDS/BDI/SXI (`CATEGORY=2`
// `ANIM_PATH` / `af2`), and to unpack GIF key animations back into PNG sequences when exporting SSF.

import { decompressFrame, parseGIF } from "gifuct-js"
import { resizeImage, type RgbaImage } from "./png-codec.ts"

export type GifRgbaFrame = { image: RgbaImage; delayMs: number }

const TRANSPARENT_INDEX = 255
const MAX_COLORS = 255
const ALPHA_THRESHOLD = 16

type ColorBox = {
  colors: Int32Array
  start: number
  end: number
  bestAxis: number
  bestRange: number
}

function makeColorBox(colors: Int32Array, start: number, end: number): ColorBox {
  if (end - start <= 1) return { colors, start, end, bestAxis: 0, bestRange: 0 }
  let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0
  for (let i = start; i < end; i++) {
    const key = colors[i]
    const r = (key >> 10) & 31
    const g = (key >> 5) & 31
    const b = key & 31
    if (r < rMin) rMin = r; if (r > rMax) rMax = r
    if (g < gMin) gMin = g; if (g > gMax) gMax = g
    if (b < bMin) bMin = b; if (b > bMax) bMax = b
  }
  const rRange = rMax - rMin
  const gRange = gMax - gMin
  const bRange = bMax - bMin
  let bestAxis = 0
  let bestRange = rRange
  if (gRange > bestRange) { bestRange = gRange; bestAxis = 1 }
  if (bRange > bestRange) { bestRange = bRange; bestAxis = 2 }
  return { colors, start, end, bestAxis, bestRange }
}

function quantizePalette(frames: readonly GifRgbaFrame[]): { palette: Uint8Array; colorCount: number } {
  // Sample RGBA pixels into 5-bit/channel flat histogram (32×32×32) for fast median-cut.
  const counts = new Uint32Array(32768)
  let unique = 0
  const tally = (data: Uint8Array, step: number) => {
    for (let i = 0; i < data.length; i += step) {
      if (data[i + 3] < ALPHA_THRESHOLD) continue
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)
      if (counts[key] === 0) unique++
      counts[key]++
    }
  }
  let coarse = false
  for (let f = 0; f < frames.length; f++) {
    const { data, width, height } = frames[f].image
    const pixelStep = Math.max(1, Math.floor((width * height) / 16384))
    if (pixelStep > 1) coarse = true
    tally(data, pixelStep * 4)
  }
  // Subsampling can miss every opaque pixel on a sparse canvas and leave the palette black.
  if (unique === 0 && coarse) {
    for (let f = 0; f < frames.length; f++) tally(frames[f].image.data, 4)
  }
  const palette = new Uint8Array(256 * 3)
  if (!unique) return { palette, colorCount: 0 }

  const keys = new Int32Array(unique)
  for (let key = 0, out = 0; key < 32768; key++) {
    if (counts[key] > 0) keys[out++] = key
  }

  // Reusable bucket buffer for O(n) counting-sort partition along a 5-bit channel (0..31).
  const bucketCounts = new Int32Array(32)
  const bucketOffsets = new Int32Array(32)
  const scratch = new Int32Array(unique)

  const boxes: ColorBox[] = [makeColorBox(keys, 0, unique)]
  while (boxes.length < MAX_COLORS) {
    let bestIndex = -1
    let bestRange = 0
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].bestRange > bestRange) {
        bestRange = boxes[i].bestRange
        bestIndex = i
      }
    }
    if (bestIndex < 0 || bestRange === 0) break
    const box = boxes[bestIndex]
    const shift = box.bestAxis === 0 ? 10 : box.bestAxis === 1 ? 5 : 0
    const { colors, start, end } = box
    const len = end - start
    // O(n) counting sort along the 5-bit channel instead of comparison sort.
    bucketCounts.fill(0)
    for (let i = start; i < end; i++) bucketCounts[(colors[i] >> shift) & 31]++
    let acc = 0
    for (let b = 0; b < 32; b++) {
      bucketOffsets[b] = acc
      acc += bucketCounts[b]
    }
    for (let i = start; i < end; i++) {
      const k = colors[i]
      scratch[bucketOffsets[(k >> shift) & 31]++] = k
    }
    for (let i = 0; i < len; i++) colors[start + i] = scratch[i]

    const mid = start + Math.max(1, len >> 1)
    boxes[bestIndex] = makeColorBox(colors, start, mid)
    boxes.push(makeColorBox(colors, mid, end))
  }

  const colorCount = Math.min(boxes.length, MAX_COLORS)
  const SCALE = 255 / 31
  for (let i = 0; i < colorCount; i++) {
    const { colors, start, end } = boxes[i]
    let r = 0, g = 0, b = 0, weight = 0
    for (let j = start; j < end; j++) {
      const key = colors[j]
      const w = counts[key] || 1
      r += ((key >> 10) & 31) * w
      g += ((key >> 5) & 31) * w
      b += (key & 31) * w
      weight += w
    }
    const inv = SCALE / weight
    palette[i * 3] = Math.round(r * inv)
    palette[i * 3 + 1] = Math.round(g * inv)
    palette[i * 3 + 2] = Math.round(b * inv)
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
      let bestDist = 0x7fffffff
      for (let c = 0, po = 0; c < colorCount; c++, po += 3) {
        const dr = r - palette[po]
        const dg = g - palette[po + 1]
        const db = b - palette[po + 2]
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

/** Standard GIF variable-width LZW encoder (minCodeSize = 8) writing straight into a typed buffer. */
function lzwEncode(indices: Uint8Array): Uint8Array {
  const minCodeSize = 8
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1

  let out = new Uint8Array(Math.max(4096, (indices.length >> 1) + 512))
  let outPos = 0
  out[outPos++] = minCodeSize

  const block = new Uint8Array(255)
  let blockLen = 0
  let bitBuffer = 0
  let bitCount = 0

  const flushBlock = () => {
    if (!blockLen) return
    if (outPos + blockLen + 2 > out.length) {
      const grown = new Uint8Array(out.length * 2 + blockLen + 2)
      grown.set(out.subarray(0, outPos))
      out = grown
    }
    out[outPos++] = blockLen
    out.set(block.subarray(0, blockLen), outPos)
    outPos += blockLen
    blockLen = 0
  }

  const emit = (code: number, size: number) => {
    bitBuffer |= code << bitCount
    bitCount += size
    while (bitCount >= 8) {
      block[blockLen++] = bitBuffer & 0xff
      if (blockLen === 255) flushBlock()
      bitBuffer >>>= 8
      bitCount -= 8
    }
  }

  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  // Fast flat open-addressed hash table: key = (prefix << 8) | suffix.
  const HASH_SIZE = 8192
  const HASH_MASK = HASH_SIZE - 1
  const hashKey = new Int32Array(HASH_SIZE).fill(-1)
  const hashVal = new Int32Array(HASH_SIZE)

  emit(clearCode, codeSize)
  const len = indices.length
  if (len) {
    let prefix = indices[0]
    for (let i = 1; i < len; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      let slot = (Math.imul(key, 2654435761) >>> 19) & HASH_MASK
      let found = -1
      while (true) {
        const hk = hashKey[slot]
        if (hk === -1) break
        if (hk === key) {
          found = hashVal[slot]
          break
        }
        slot = (slot + 1) & HASH_MASK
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
          hashKey.fill(-1)
          codeSize = minCodeSize + 1
          nextCode = eoiCode + 1
        }
        prefix = k
      }
    }
    emit(prefix, codeSize)
  }
  emit(eoiCode, codeSize)
  if (bitCount > 0) block[blockLen++] = bitBuffer & 0xff
  flushBlock()
  if (outPos >= out.length) {
    const grown = new Uint8Array(outPos + 1)
    grown.set(out.subarray(0, outPos))
    out = grown
  }
  out[outPos++] = 0 // Block terminator
  return out.subarray(0, outPos)
}

/**
 * GIF has 1-bit transparency, so a soft glow would turn into a hard opaque disc. Floyd–Steinberg
 * dithering of the alpha channel keeps its falloff as pixel density, which the client's scaling smooths.
 */
function ditheredAlpha(image: RgbaImage): RgbaImage {
  const { width, height } = image
  const data = new Uint8Array(image.data)
  let currErr = new Float32Array(width)
  let nextErr = new Float32Array(width)
  const INV_16 = 1 / 16
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4
    const hasNext = y + 1 < height
    for (let x = 0; x < width; x++) {
      const aOff = rowOff + x * 4 + 3
      const wanted = data[aOff] + currErr[x]
      const shown = wanted >= 128 ? 255 : 0
      data[aOff] = shown
      const rest = wanted - shown
      if (rest !== 0) {
        const unit = rest * INV_16
        if (x + 1 < width) currErr[x + 1] += unit * 7
        if (hasNext) {
          if (x > 0) nextErr[x - 1] += unit * 3
          nextErr[x] += unit * 5
          if (x + 1 < width) nextErr[x + 1] += unit
        }
      }
    }
    const swap = currErr
    currErr = nextErr
    nextErr = swap
    nextErr.fill(0)
  }
  return { width, height, data }
}

/**
 * Encodes RGBA frames into a compact animated GIF89a with transparency and restore-to-background
 * disposal (so semi-transparent glow frames never smear across frames).
 */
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

  const normalized = frames.map(({ image, delayMs }) => {
    const sized = image.width === width && image.height === height ? image : resizeImage(image, width, height)
    return {
      image: options.ditherAlpha ? ditheredAlpha(sized) : sized,
      delayMs,
    }
  })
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

  let total = 0
  for (let i = 0; i < parts.length; i++) total += parts[i].length
  const result = new Uint8Array(total)
  let offset = 0
  for (let i = 0; i < parts.length; i++) {
    result.set(parts[i], offset)
    offset += parts[i].length
  }
  return result
}

/** Decodes a GIF into full-canvas composited RGBA frames without requiring DOM Canvas. */
export function decodeGifRgbaFrames(bytes: Uint8Array): GifRgbaFrame[] {
  let gif: ReturnType<typeof parseGIF>
  try {
    const buffer = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.slice().buffer
    gif = parseGIF(buffer)
  } catch {
    return []
  }
  if (gif.header?.signature !== "GIF" || !["87a", "89a"].includes(gif.header.version)) return []
  const { width, height } = gif.lsd
  const images = gif.frames.filter((frame) => "image" in frame)
  if (!width || !height || width * height * images.length > 32_000_000) return []

  const canvas = new Uint8Array(width * height * 4)
  const output: GifRgbaFrame[] = []
  const canvasStride = width * 4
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
    const patchStride = w * 4
    const left4 = left * 4
    for (let y = 0; y < h; y++) {
      let src = y * patchStride
      let dst = (top + y) * canvasStride + left4
      const srcEnd = src + patchStride
      for (; src < srcEnd; src += 4, dst += 4) {
        const a = patch[src + 3]
        if (a === 0) continue
        canvas[dst] = patch[src]
        canvas[dst + 1] = patch[src + 1]
        canvas[dst + 2] = patch[src + 2]
        canvas[dst + 3] = a
      }
    }
    output.push({ image: { width, height, data: canvas.slice() }, delayMs: Math.max(10, frame.delay || 100) })
    if (frame.disposalType === 2) {
      if (w === width && left === 0) {
        canvas.fill(0, top * canvasStride, (top + h) * canvasStride)
      } else {
        for (let y = 0; y < h; y++) {
          const start = (top + y) * canvasStride + left4
          canvas.fill(0, start, start + patchStride)
        }
      }
    } else if (previous) {
      canvas.set(previous)
    }
  }
  return output
}
