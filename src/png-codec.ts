import { unzlibSync, zlibSync } from "fflate"
import { isPng } from "./png-size.ts"
import { crc32 } from "./zip-write.ts"

export type RgbaImage = { width: number; height: number; data: Uint8Array }

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
/** Largest image decoded or built: 4096 × 4096, far above any keyboard skin image. */
export const MAX_PIXELS = 4096 * 4096
const ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
] as const

const VALID_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
}

const CHUNK_IHDR = 0x49484452
const CHUNK_PLTE = 0x504c5445
const CHUNK_TRNS = 0x74524e53
const CHUNK_IDAT = 0x49444154
const CHUNK_IEND = 0x49454e44

// Branchless residual magnitude table for PNG adaptive filter scoring (maps 0..255 -> 0..128).
const ABS_RESIDUAL = (() => {
  const t = new Uint8Array(256)
  for (let i = 0; i < 256; i++) t[i] = i < 128 ? i : 256 - i
  return t
})()

function channels(colorType: number): number {
  const count = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : (colorType === 0 || colorType === 3) ? 1 : 0
  if (!count) throw new Error(`不支持的 PNG 颜色类型：${colorType}`)
  return count
}

/** Reverses the scanline filters of one (sub)image using per-filter specialized inner loops. */
function unfilter(data: Uint8Array, offset: number, width: number, height: number, bitsPerPixel: number): { rows: Uint8Array; end: number } {
  const stride = Math.ceil(width * bitsPerPixel / 8)
  const bpp = Math.max(1, bitsPerPixel >> 3)
  const rows = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = data[offset++]
    if (offset + stride > data.length) throw new Error("PNG 数据不完整")
    const row = y * stride
    const previous = row - stride
    if (filter === 0) {
      rows.set(data.subarray(offset, offset + stride), row)
    } else if (filter === 1) {
      for (let x = 0; x < bpp; x++) rows[row + x] = data[offset + x]
      for (let x = bpp; x < stride; x++) rows[row + x] = (data[offset + x] + rows[row + x - bpp]) & 0xff
    } else if (filter === 2) {
      if (y === 0) {
        rows.set(data.subarray(offset, offset + stride), row)
      } else {
        for (let x = 0; x < stride; x++) rows[row + x] = (data[offset + x] + rows[previous + x]) & 0xff
      }
    } else if (filter === 3) {
      if (y === 0) {
        for (let x = 0; x < bpp; x++) rows[row + x] = data[offset + x]
        for (let x = bpp; x < stride; x++) rows[row + x] = (data[offset + x] + (rows[row + x - bpp] >> 1)) & 0xff
      } else {
        for (let x = 0; x < bpp; x++) rows[row + x] = (data[offset + x] + (rows[previous + x] >> 1)) & 0xff
        for (let x = bpp; x < stride; x++) rows[row + x] = (data[offset + x] + ((rows[row + x - bpp] + rows[previous + x]) >> 1)) & 0xff
      }
    } else if (filter === 4) {
      if (y === 0) {
        // When up=0 and upLeft=0, paeth(left, 0, 0) === left.
        for (let x = 0; x < bpp; x++) rows[row + x] = data[offset + x]
        for (let x = bpp; x < stride; x++) rows[row + x] = (data[offset + x] + rows[row + x - bpp]) & 0xff
      } else {
        for (let x = 0; x < bpp; x++) rows[row + x] = (data[offset + x] + rows[previous + x]) & 0xff
        for (let x = bpp; x < stride; x++) {
          const a = rows[row + x - bpp]
          const b = rows[previous + x]
          const c = rows[previous + x - bpp]
          const p = a + b - c
          let pa = p - a; pa = (pa ^ (pa >> 31)) - (pa >> 31)
          let pb = p - b; pb = (pb ^ (pb >> 31)) - (pb >> 31)
          let pc = p - c; pc = (pc ^ (pc >> 31)) - (pc >> 31)
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
          rows[row + x] = (data[offset + x] + pred) & 0xff
        }
      }
    } else {
      throw new Error(`PNG 滤波类型无效：${filter}`)
    }
    offset += stride
  }
  return { rows, end: offset }
}

export function decodePng(bytes: Uint8Array): RgbaImage {
  if (!isPng(bytes)) throw new Error("不是有效的 PNG")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let depth = 0
  let colorType = 0
  let interlace = 0
  let palette: Uint8Array = new Uint8Array()
  let transparency: Uint8Array = new Uint8Array()
  const idat: Uint8Array[] = []
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset)
    const type = view.getUint32(offset + 4)
    const bodyStart = offset + 8
    const bodyEnd = bodyStart + length
    if (bodyEnd > bytes.length) throw new Error("PNG 数据不完整")
    if (type === CHUNK_IHDR) {
      if (length < 13) throw new Error("PNG IHDR 数据不完整")
      width = view.getUint32(bodyStart)
      height = view.getUint32(bodyStart + 4)
      depth = bytes[bodyStart + 8]
      colorType = bytes[bodyStart + 9]
      interlace = bytes[bodyStart + 12]
    } else if (type === CHUNK_PLTE) palette = bytes.subarray(bodyStart, bodyEnd)
    else if (type === CHUNK_TRNS) transparency = bytes.subarray(bodyStart, bodyEnd)
    else if (type === CHUNK_IDAT) idat.push(bytes.subarray(bodyStart, bodyEnd))
    else if (type === CHUNK_IEND) break
    offset = bodyEnd + 4
  }
  if (!width || !height || width * height > MAX_PIXELS) throw new Error("PNG 尺寸无效")
  const sampleCount = channels(colorType)
  if (!VALID_DEPTHS[colorType]?.includes(depth)) throw new Error(`不支持的 PNG 位深：${depth}`)
  if (interlace !== 0 && interlace !== 1) throw new Error(`不支持的 PNG 交错方式：${interlace}`)
  const bitsPerPixel = sampleCount * depth
  const expectedRaw = interlace === 1
    ? ADAM7.reduce((sum, [startX, startY, stepX, stepY]) => {
      const pw = Math.ceil((width - startX) / stepX)
      const ph = Math.ceil((height - startY) / stepY)
      return pw > 0 && ph > 0 ? sum + (Math.ceil(pw * bitsPerPixel / 8) + 1) * ph : sum
    }, 0)
    : (Math.ceil(width * bitsPerPixel / 8) + 1) * height
  let compressed: Uint8Array
  if (idat.length === 1) {
    compressed = idat[0]
  } else {
    let total = 0
    for (let i = 0; i < idat.length; i++) total += idat[i].length
    compressed = new Uint8Array(total)
    let pos = 0
    for (let i = 0; i < idat.length; i++) {
      compressed.set(idat[i], pos)
      pos += idat[i].length
    }
  }
  const inflated = unzlibSync(compressed, { out: new Uint8Array(expectedRaw + 1) })
  if (inflated.length > expectedRaw) throw new Error("PNG 解压数据超出预期尺寸")

  // Fast paths for the common non-interlaced 8-bit formats.
  if (interlace === 0 && depth === 8) {
    const { rows } = unfilter(inflated, 0, width, height, bitsPerPixel)
    if (colorType === 6) return { width, height, data: rows }
    const pixelCount = width * height
    const output = new Uint8Array(pixelCount * 4)
    if (colorType === 3) {
      // Precompute 256-entry RGBA lookup table.
      const lutR = new Uint8Array(256)
      const lutG = new Uint8Array(256)
      const lutB = new Uint8Array(256)
      const lutA = new Uint8Array(256)
      lutA.fill(255)
      const entries = Math.min(256, Math.floor(palette.length / 3))
      for (let i = 0; i < entries; i++) {
        lutR[i] = palette[i * 3]
        lutG[i] = palette[i * 3 + 1]
        lutB[i] = palette[i * 3 + 2]
      }
      const tLen = Math.min(256, transparency.length)
      for (let i = 0; i < tLen; i++) lutA[i] = transparency[i]
      for (let p = 0, out = 0; p < pixelCount; p++, out += 4) {
        const idx = rows[p]
        output[out] = lutR[idx]
        output[out + 1] = lutG[idx]
        output[out + 2] = lutB[idx]
        output[out + 3] = lutA[idx]
      }
      return { width, height, data: output }
    }
    if (colorType === 2) {
      const hasTrns = transparency.length >= 6
      const tr = hasTrns ? ((transparency[0] << 8) | transparency[1]) : -1
      const tg = hasTrns ? ((transparency[2] << 8) | transparency[3]) : -1
      const tb = hasTrns ? ((transparency[4] << 8) | transparency[5]) : -1
      for (let src = 0, dst = 0; src < rows.length; src += 3, dst += 4) {
        const r = rows[src], g = rows[src + 1], b = rows[src + 2]
        output[dst] = r
        output[dst + 1] = g
        output[dst + 2] = b
        output[dst + 3] = (hasTrns && r === tr && g === tg && b === tb) ? 0 : 255
      }
      return { width, height, data: output }
    }
    if (colorType === 0) {
      const hasTrns = transparency.length >= 2
      const tk = hasTrns ? ((transparency[0] << 8) | transparency[1]) : -1
      for (let p = 0, dst = 0; p < pixelCount; p++, dst += 4) {
        const g = rows[p]
        output[dst] = output[dst + 1] = output[dst + 2] = g
        output[dst + 3] = g === tk ? 0 : 255
      }
      return { width, height, data: output }
    }
    if (colorType === 4) {
      for (let src = 0, dst = 0; src < rows.length; src += 2, dst += 4) {
        const g = rows[src]
        output[dst] = output[dst + 1] = output[dst + 2] = g
        output[dst + 3] = rows[src + 1]
      }
      return { width, height, data: output }
    }
  }

  const output = new Uint8Array(width * height * 4)
  const maxSample = (1 << Math.min(depth, 8)) - 1
  const transparentKey = (colorType === 2 && transparency.length >= 6) || (colorType === 0 && transparency.length >= 2)
    ? Array.from({ length: colorType === 2 ? 3 : 1 }, (_, index) => (transparency[index * 2] << 8) | transparency[index * 2 + 1])
    : undefined

  const sample = (rows: Uint8Array, rowStart: number, index: number): number => {
    if (depth === 16) return (rows[rowStart + index * 2] << 8) | rows[rowStart + index * 2 + 1]
    if (depth === 8) return rows[rowStart + index]
    const bit = index * depth
    return (rows[rowStart + (bit >> 3)] >> (8 - depth - (bit & 7))) & maxSample
  }
  const to8 = (value: number) => depth === 16 ? value >> 8 : depth === 8 ? value : Math.round(value * 255 / maxSample)

  const writePixel = (rows: Uint8Array, rowStart: number, x: number, target: number) => {
    const first = x * sampleCount
    const v0 = sample(rows, rowStart, first)
    if (colorType === 3) {
      output[target] = palette[v0 * 3] ?? 0
      output[target + 1] = palette[v0 * 3 + 1] ?? 0
      output[target + 2] = palette[v0 * 3 + 2] ?? 0
      output[target + 3] = transparency[v0] ?? 255
    } else if (colorType === 0 || colorType === 4) {
      output[target] = output[target + 1] = output[target + 2] = to8(v0)
      output[target + 3] = colorType === 4 ? to8(sample(rows, rowStart, first + 1)) : transparentKey?.[0] === v0 ? 0 : 255
    } else {
      const v1 = sample(rows, rowStart, first + 1)
      const v2 = sample(rows, rowStart, first + 2)
      output[target] = to8(v0)
      output[target + 1] = to8(v1)
      output[target + 2] = to8(v2)
      output[target + 3] = colorType === 6 ? to8(sample(rows, rowStart, first + 3))
        : transparentKey && transparentKey[0] === v0 && transparentKey[1] === v1 && transparentKey[2] === v2 ? 0 : 255
    }
  }

  if (interlace === 1) {
    let offset = 0
    for (const [startX, startY, stepX, stepY] of ADAM7) {
      const passWidth = Math.ceil((width - startX) / stepX)
      const passHeight = Math.ceil((height - startY) / stepY)
      if (passWidth <= 0 || passHeight <= 0) continue
      const pass = unfilter(inflated, offset, passWidth, passHeight, bitsPerPixel)
      offset = pass.end
      const stride = Math.ceil(passWidth * bitsPerPixel / 8)
      for (let y = 0; y < passHeight; y++) {
        for (let x = 0; x < passWidth; x++) {
          writePixel(pass.rows, y * stride, x, ((startY + y * stepY) * width + startX + x * stepX) * 4)
        }
      }
    }
  } else {
    const { rows } = unfilter(inflated, 0, width, height, bitsPerPixel)
    const stride = Math.ceil(width * bitsPerPixel / 8)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) writePixel(rows, y * stride, x, (y * width + x) * 4)
    }
  }
  return { width, height, data: output }
}

function chunk(type: number, body: Uint8Array): Uint8Array {
  const output = new Uint8Array(12 + body.length)
  const view = new DataView(output.buffer)
  view.setUint32(0, body.length)
  view.setUint32(4, type)
  output.set(body, 8)
  view.setUint32(8 + body.length, crc32(output.subarray(4, 8 + body.length)))
  return output
}

export function encodePng(image: RgbaImage): Uint8Array {
  const { width, height, data } = image
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    throw new Error("PNG 尺寸无效")
  }
  const pixelCount = width * height
  if (data.length !== pixelCount * 4) throw new Error("RGBA 数据长度与尺寸不一致")

  // Fast palette detection (<= 256 unique colors) using a flat 512-slot open-addressed table.
  // Probe up to 1024 pixels before allocating the full pixel index buffer so full-color RGBA
  // images bail out immediately without a 777KB throwaway allocation.
  const HT_MASK = 511
  const htIndex = new Int16Array(512).fill(-1)
  const paletteColors = new Uint32Array(256)
  let colorCount = 0
  let indexed = true
  let prevColor = -1
  let prevIdx = 0
  const probePixels = Math.min(pixelCount, 1024)
  const probeEnd = probePixels * 4

  for (let offset = 0; offset < probeEnd; offset += 4) {
    const color = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0
    if (color === prevColor) continue
    let slot = (Math.imul(color, 2654435761) >>> 23) & HT_MASK
    while (true) {
      const entry = htIndex[slot]
      if (entry === -1) {
        if (colorCount === 256) { indexed = false; break }
        paletteColors[colorCount] = color
        htIndex[slot] = colorCount++
        break
      }
      if (paletteColors[entry] === color) break
      slot = (slot + 1) & HT_MASK
    }
    if (!indexed) break
    prevColor = color
  }

  let samples: Uint8Array = data
  if (indexed) {
    const indexedSamples = new Uint8Array(pixelCount)
    prevColor = -1
    for (let p = 0, offset = 0; p < pixelCount; p++, offset += 4) {
      const color = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0
      if (color === prevColor) {
        indexedSamples[p] = prevIdx
        continue
      }
      let slot = (Math.imul(color, 2654435761) >>> 23) & HT_MASK
      let idx = -1
      while (true) {
        const entry = htIndex[slot]
        if (entry === -1) {
          if (colorCount === 256) { indexed = false; break }
          idx = colorCount++
          paletteColors[idx] = color
          htIndex[slot] = idx
          break
        }
        if (paletteColors[entry] === color) { idx = entry; break }
        slot = (slot + 1) & HT_MASK
      }
      if (!indexed) break
      prevColor = color
      prevIdx = idx
      indexedSamples[p] = idx
    }
    if (indexed) samples = indexedSamples
  }

  const palette = new Uint8Array(indexed ? colorCount * 3 : 0)
  const alpha = new Uint8Array(indexed ? colorCount : 0)
  if (indexed) {
    for (let i = 0; i < colorCount; i++) {
      const color = paletteColors[i]
      palette[i * 3] = color >>> 24
      palette[i * 3 + 1] = (color >>> 16) & 255
      palette[i * 3 + 2] = (color >>> 8) & 255
      alpha[i] = color & 255
    }
  }

  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8
  header[9] = indexed ? 3 : 6
  const bpp = indexed ? 1 : 4
  const stride = width * bpp
  const raw = new Uint8Array((stride + 1) * height)

  // Single-color indexed image: every pixel index is 0 and filter 0 (None) leaves raw all-zeros.
  if (!(indexed && colorCount === 1)) {
    // Sub, Up and Paeth residuals of a row are worked out in one pass; the row keeps whichever sums smallest.
    const sub = new Uint8Array(stride)
    const up = new Uint8Array(stride)
    const paethRow = new Uint8Array(stride)

    // Row 0: top=0 and topLeft=0, so Paeth(left, 0, 0) === left === Sub.
    {
      let subScore = 0
      let upScore = 0
      for (let x = 0; x < bpp; x++) {
        const value = samples[x]
        sub[x] = value
        up[x] = value
        const s = ABS_RESIDUAL[value]
        subScore += s
        upScore += s
      }
      for (let x = bpp; x < stride; x++) {
        const value = samples[x]
        const fromLeft = (value - samples[x - bpp]) & 255
        sub[x] = fromLeft
        up[x] = value
        subScore += ABS_RESIDUAL[fromLeft]
        upScore += ABS_RESIDUAL[value]
      }
      raw[0] = subScore <= upScore ? 1 : 2
      raw.set(subScore <= upScore ? sub : up, 1)
    }

    for (let y = 1; y < height; y++) {
      const row = y * stride
      const above = row - stride
      let subScore = 0
      let upScore = 0
      let paethScore = 0
      for (let x = 0; x < bpp; x++) {
        const value = samples[row + x]
        const top = samples[above + x]
        const fromTop = (value - top) & 255
        sub[x] = value
        up[x] = fromTop
        paethRow[x] = fromTop
        subScore += ABS_RESIDUAL[value]
        const st = ABS_RESIDUAL[fromTop]
        upScore += st
        paethScore += st
      }
      for (let x = bpp; x < stride; x++) {
        const value = samples[row + x]
        const left = samples[row + x - bpp]
        const top = samples[above + x]
        const topLeft = samples[above + x - bpp]
        const fromLeft = (value - left) & 255
        const fromTop = (value - top) & 255
        const p = left + top - topLeft
        let pa = p - left; pa = (pa ^ (pa >> 31)) - (pa >> 31)
        let pb = p - top; pb = (pb ^ (pb >> 31)) - (pb >> 31)
        let pc = p - topLeft; pc = (pc ^ (pc >> 31)) - (pc >> 31)
        const pred = pa <= pb && pa <= pc ? left : pb <= pc ? top : topLeft
        const fromPaeth = (value - pred) & 255
        sub[x] = fromLeft
        up[x] = fromTop
        paethRow[x] = fromPaeth
        subScore += ABS_RESIDUAL[fromLeft]
        upScore += ABS_RESIDUAL[fromTop]
        paethScore += ABS_RESIDUAL[fromPaeth]
      }
      const target = y * (stride + 1)
      if (subScore <= upScore && subScore <= paethScore) {
        raw[target] = 1
        raw.set(sub, target + 1)
      } else if (upScore <= paethScore) {
        raw[target] = 2
        raw.set(up, target + 1)
      } else {
        raw[target] = 4
        raw.set(paethRow, target + 1)
      }
    }
  }
  const parts = [
    SIGNATURE,
    chunk(CHUNK_IHDR, header),
    ...(indexed ? [chunk(CHUNK_PLTE, palette), chunk(CHUNK_TRNS, alpha)] : []),
    chunk(CHUNK_IDAT, zlibSync(raw, { level: 6 })),
    chunk(CHUNK_IEND, new Uint8Array(0)),
  ]
  let total = 0
  for (let i = 0; i < parts.length; i++) total += parts[i].length
  const output = new Uint8Array(total)
  let pos = 0
  for (let i = 0; i < parts.length; i++) {
    output.set(parts[i], pos)
    pos += parts[i].length
  }
  return output
}

/** Places `image` on a transparent canvas of the given size, clipping anything outside it. */
export function placeImage(image: RgbaImage, width: number, height: number, x: number, y: number): RgbaImage {
  const data = new Uint8Array(width * height * 4)
  const startX = Math.max(0, x)
  const endX = Math.min(width, x + image.width)
  if (startX >= endX) return { width, height, data }
  const copyLen = (endX - startX) * 4
  const srcOffsetX = startX - x
  const startRow = Math.max(0, -y)
  const endRow = Math.min(image.height, height - y)
  const srcStride = image.width * 4
  const dstStride = width * 4
  for (let row = startRow; row < endRow; row++) {
    const src = row * srcStride + srcOffsetX * 4
    const dst = (row + y) * dstStride + startX * 4
    data.set(image.data.subarray(src, src + copyLen), dst)
  }
  return { width, height, data }
}

export function cropImage(image: RgbaImage, x: number, y: number, width: number, height: number): RgbaImage {
  return placeImage(image, width, height, -x, -y)
}

/** Bilinear resize on premultiplied alpha, so transparent edges do not bleed dark fringes. */
export function resizeImage(image: RgbaImage, width: number, height: number): RgbaImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    throw new Error("PNG 尺寸无效")
  }
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0 || image.data.length < image.width * image.height * 4) {
    throw new Error("PNG 尺寸无效")
  }
  if (width === image.width && height === image.height) return image
  // Bilinear at exactly half size averages 2×2 blocks; halving first keeps big shrinks from aliasing.
  if (image.width > width * 2 && image.height > height * 2) {
    return resizeImage(resizeImage(image, Math.round(image.width / 2), Math.round(image.height / 2)), width, height)
  }
  const data = new Uint8Array(width * height * 4)
  const source = image.data
  const srcW = image.width
  const srcH = image.height
  const srcW4 = srcW * 4
  // Column offsets and weights are the same on every row; working them out once keeps the loop allocation-free.
  const x0s = new Int32Array(width)
  const x1s = new Int32Array(width)
  const fxs = new Float64Array(width)
  for (let x = 0; x < width; x++) {
    const sx = Math.min(srcW - 1, Math.max(0, (x + 0.5) * srcW / width - 0.5))
    const x0 = Math.floor(sx)
    x0s[x] = x0 * 4
    x1s[x] = (x0 + 1 < srcW ? x0 + 1 : srcW - 1) * 4
    fxs[x] = sx - x0
  }
  for (let y = 0; y < height; y++) {
    const sy = Math.min(srcH - 1, Math.max(0, (y + 0.5) * srcH / height - 0.5))
    const y0 = Math.floor(sy)
    const row0 = y0 * srcW4
    const row1 = (y0 + 1 < srcH ? y0 + 1 : srcH - 1) * srcW4
    const fy = sy - y0
    const fy1 = 1 - fy
    let target = y * width * 4
    for (let x = 0; x < width; x++, target += 4) {
      const fx = fxs[x]
      const fx1 = 1 - fx
      const x0 = x0s[x]
      const x1 = x1s[x]
      const a00 = row0 + x0
      const a01 = row0 + x1
      const a10 = row1 + x0
      const a11 = row1 + x1
      const w00 = source[a00 + 3] * (fx1 * fy1)
      const w01 = source[a01 + 3] * (fx * fy1)
      const w10 = source[a10 + 3] * (fx1 * fy)
      const w11 = source[a11 + 3] * (fx * fy)
      const alpha = w00 + w01 + w10 + w11
      if (alpha > 0) {
        const invAlpha = 1 / alpha
        data[target] = Math.round((source[a00] * w00 + source[a01] * w01 + source[a10] * w10 + source[a11] * w11) * invAlpha)
        data[target + 1] = Math.round((source[a00 + 1] * w00 + source[a01 + 1] * w01 + source[a10 + 1] * w10 + source[a11 + 1] * w11) * invAlpha)
        data[target + 2] = Math.round((source[a00 + 2] * w00 + source[a01 + 2] * w01 + source[a10 + 2] * w10 + source[a11 + 2] * w11) * invAlpha)
      }
      data[target + 3] = Math.round(alpha)
    }
  }
  return { width, height, data }
}

/** Source-over composite of `top` onto `bottom`; both must have the same size. */
export function compositeImage(bottom: RgbaImage, top: RgbaImage): RgbaImage {
  if (bottom.width !== top.width || bottom.height !== top.height) throw new Error("合成图片尺寸不一致")
  const bData = bottom.data
  const tData = top.data
  const len = bData.length
  const data = new Uint8Array(bData)
  const INV_255 = 1 / 255
  for (let offset = 0; offset < len; offset += 4) {
    const ta = tData[offset + 3]
    if (ta === 0) continue
    if (ta === 255) {
      data[offset] = tData[offset]
      data[offset + 1] = tData[offset + 1]
      data[offset + 2] = tData[offset + 2]
      data[offset + 3] = 255
      continue
    }
    const ba = bData[offset + 3]
    if (ba === 0) {
      data[offset] = tData[offset]
      data[offset + 1] = tData[offset + 1]
      data[offset + 2] = tData[offset + 2]
      data[offset + 3] = ta
      continue
    }
    const topAlpha = ta * INV_255
    const bottomWeight = ba * INV_255 * (1 - topAlpha)
    const alpha = topAlpha + bottomWeight
    const invAlpha = 1 / alpha
    data[offset] = Math.round((tData[offset] * topAlpha + bData[offset] * bottomWeight) * invAlpha)
    data[offset + 1] = Math.round((tData[offset + 1] * topAlpha + bData[offset + 1] * bottomWeight) * invAlpha)
    data[offset + 2] = Math.round((tData[offset + 2] * topAlpha + bData[offset + 2] * bottomWeight) * invAlpha)
    data[offset + 3] = Math.round(alpha * 255)
  }
  return { width: bottom.width, height: bottom.height, data }
}

/** Paints the atlas borders at their design size and stretches only the inner band. */
function axis(size: number, leading: number, trailing: number): [number, number, number, number] {
  const lead = Math.max(0, leading)
  const trail = Math.max(0, trailing)
  const total = lead + trail
  const scale = total > size ? size / total : 1
  const first = Math.min(size, Math.max(0, Math.round(lead * scale)))
  const second = Math.min(size, Math.max(first, Math.round(size - trail * scale)))
  return [0, first, second, size]
}

export function nineSliceImage(image: RgbaImage, source: readonly number[], inner: readonly number[], width: number, height: number): RgbaImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) {
    throw new Error("PNG 尺寸无效")
  }
  const data = new Uint8Array(width * height * 4)
  const [rawX, rawY, rawSw, rawSh] = source
  const [rawIx, rawIy, rawIw, rawIh] = inner
  if (![rawX, rawY, rawSw, rawSh, rawIx, rawIy, rawIw, rawIh].every(Number.isFinite)) {
    return { width, height, data }
  }
  const x = Math.round(rawX)
  const y = Math.round(rawY)
  const sw = Math.round(rawSw)
  const sh = Math.round(rawSh)
  if (sw <= 0 || sh <= 0) return { width, height, data }
  if (sw * sh > MAX_PIXELS) throw new Error("PNG 尺寸无效")
  const left = Math.min(sw, Math.max(0, Math.round(rawIx) - x))
  const right = Math.min(sw, Math.max(left, Math.round(rawIx + rawIw) - x))
  const top = Math.min(sh, Math.max(0, Math.round(rawIy) - y))
  const bottom = Math.min(sh, Math.max(top, Math.round(rawIy + rawIh) - y))
  const xs = [0, left, right, sw]
  const ys = [0, top, bottom, sh]
  const dx = axis(width, xs[1], sw - xs[2])
  const dy = axis(height, ys[1], sh - ys[2])
  for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
    const sourceWidth = xs[column + 1] - xs[column]
    const sourceHeight = ys[row + 1] - ys[row]
    const targetWidth = dx[column + 1] - dx[column]
    const targetHeight = dy[row + 1] - dy[row]
    if (Math.min(sourceWidth, sourceHeight, targetWidth, targetHeight) <= 0) continue
    const tile = resizeImage(cropImage(image, x + xs[column], y + ys[row], sourceWidth, sourceHeight), targetWidth, targetHeight)
    for (let yy = 0; yy < targetHeight; yy++) {
      data.set(tile.data.subarray(yy * targetWidth * 4, (yy + 1) * targetWidth * 4),
        ((dy[row] + yy) * width + dx[column]) * 4)
    }
  }
  return { width, height, data }
}

/** 把多张 PNG 按坐标拼成一张图集（导出 BDS 合图用）。 */
export function composeAtlasPng(width: number, height: number, parts: ReadonlyArray<{ png: Uint8Array; x: number; y: number }>): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) throw new Error("PNG 尺寸无效")
  const data = new Uint8Array(width * height * 4)
  // 直接复制切片像素，避免 Canvas 的预乘透明度舍入与 PNG 重编码膨胀。
  for (const { png, x, y } of parts) {
    const image = decodePng(png)
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x + image.width > width || y + image.height > height) throw new Error("图片超出图集范围")
    for (let row = 0; row < image.height; row++) {
      data.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), ((y + row) * width + x) * 4)
    }
  }
  return encodePng({ width, height, data })
}
