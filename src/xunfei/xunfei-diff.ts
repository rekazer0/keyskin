/**
 * Xunfei Screenshot Diff: compare rendered keyboard previews using SSIM and pixel-level analysis.
 *
 * Features:
 * - Structural Similarity Index (SSIM) for perceptual matching
 * - Pixel-by-pixel RGBA comparison with anti-aliasing tolerance (±5% per channel)
 * - Morphological filtering to remove noise (dilate/erode)
 * - Hotspot clustering for region-level impact analysis
 */

// ============================================================================
// Types & Constants
// ============================================================================

interface DiffReport {
  /** Similarity score 0-100 (100 = identical) */
  similarity: number
  /** Number of pixels exceeding tolerance threshold */
  diffPixelCount: number
  /** Heatmap as RGBA Uint8ClampedArray (R=diff magnitude, G/B=0, A=255) */
  heatmap: Uint8ClampedArray
  /** Width and height of compared images */
  width: number
  height: number
  /** MSE (Mean Squared Error) for reference */
  mse: number
  /** SSIM (Structural Similarity Index) 0-1 */
  ssim: number
  /** Hotspots: regions of significant differences */
  hotspots: Hotspot[]
}

interface Hotspot {
  x: number
  y: number
  width: number
  height: number
  /** Severity 0-1, where 1 is most different */
  severity: number
  /** Number of differing pixels in this hotspot */
  pixelCount: number
}

/** Tolerance per RGB channel (5% = 12.75/255) */
const TOLERANCE_PER_CHANNEL = 12.75

/** SSIM window size (11x11) */
const SSIM_WINDOW = 11
const SSIM_C1 = 6.5025
const SSIM_C2 = 58.5225

/** Minimum hotspot size (pixels) to cluster */
const MIN_HOTSPOT_SIZE = 50

/** Minimum hotspot severity to report */
const MIN_HOTSPOT_SEVERITY = 0.1

// ============================================================================
// Core Comparison
// ============================================================================

/**
 * Compare two ImageData objects and return structured diff report.
 * Calculates SSIM, MSE, diff pixels, heatmap, and hotspot regions.
 */
export function compareScreenshots(
  expected: ImageData,
  actual: ImageData
): DiffReport {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    throw new Error(
      `Image dimensions mismatch: ${expected.width}x${expected.height} vs ${actual.width}x${actual.height}`
    )
  }

  const width = expected.width
  const height = expected.height
  const dataExpected = expected.data
  const dataActual = actual.data
  const pixelCount = width * height

  const diffMask = new Uint8Array(pixelCount)
  const heatmap = new Uint8ClampedArray(pixelCount * 4)
  let diffPixelCount = 0
  let mseSum = 0

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const rDiff = Math.abs(dataExpected[i] - dataActual[i])
    const gDiff = Math.abs(dataExpected[i + 1] - dataActual[i + 1])
    const bDiff = Math.abs(dataExpected[i + 2] - dataActual[i + 2])
    const alphaDiff = Math.abs(dataExpected[i + 3] - dataActual[i + 3])

    if (
      rDiff > TOLERANCE_PER_CHANNEL ||
      gDiff > TOLERANCE_PER_CHANNEL ||
      bDiff > TOLERANCE_PER_CHANNEL ||
      alphaDiff > 0
    ) {
      diffPixelCount++
      diffMask[p] = 1
    }

    let diffMagnitude = rDiff > gDiff ? rDiff : gDiff
    if (bDiff > diffMagnitude) diffMagnitude = bDiff
    if (alphaDiff > diffMagnitude) diffMagnitude = alphaDiff
    const heat = diffMagnitude * 2
    heatmap[i] = heat > 255 ? 255 : heat
    heatmap[i + 3] = 255

    mseSum += (rDiff * rDiff + gDiff * gDiff + bDiff * bDiff + alphaDiff * alphaDiff) * 0.25
  }

  const mse = mseSum / pixelCount
  const ssim = calculateSSIM(dataExpected, dataActual, width, height)

  const hotspots = diffPixelCount > 0
    ? clusterHotspots(morphologicalFilter(diffMask, width, height), heatmap, width, height)
    : []

  const similarity = Math.max(0, 100 - mse / 2.55)

  return {
    similarity: Math.round(similarity * 100) / 100,
    diffPixelCount,
    heatmap,
    width,
    height,
    mse: Math.round(mse * 100) / 100,
    ssim: Math.round(ssim * 10000) / 10000,
    hotspots,
  }
}

// ============================================================================
// SSIM Calculation (single-pass 3-channel window accumulation)
// ============================================================================

function calculateSSIM(
  data1: Uint8ClampedArray,
  data2: Uint8ClampedArray,
  width: number,
  height: number
): number {
  let ssimSum = 0
  let count = 0
  const step = Math.max(1, Math.floor(SSIM_WINDOW / 2))
  const winPixels = SSIM_WINDOW * SSIM_WINDOW
  const invN = 1 / winPixels
  const stride = width * 4
  const maxY = height - SSIM_WINDOW
  const maxX = width - SSIM_WINDOW

  for (let y = 0; y < maxY; y += step) {
    for (let x = 0; x < maxX; x += step) {
      let s1r = 0, s2r = 0, sq1r = 0, sq2r = 0, covr = 0
      let s1g = 0, s2g = 0, sq1g = 0, sq2g = 0, covg = 0
      let s1b = 0, s2b = 0, sq1b = 0, sq2b = 0, covb = 0

      let rowBase = (y * width + x) * 4
      for (let dy = 0; dy < SSIM_WINDOW; dy++) {
        let idx = rowBase
        for (let dx = 0; dx < SSIM_WINDOW; dx++, idx += 4) {
          const r1 = data1[idx], r2 = data2[idx]
          s1r += r1; s2r += r2; sq1r += r1 * r1; sq2r += r2 * r2; covr += r1 * r2
          const g1 = data1[idx + 1], g2 = data2[idx + 1]
          s1g += g1; s2g += g2; sq1g += g1 * g1; sq2g += g2 * g2; covg += g1 * g2
          const b1 = data1[idx + 2], b2 = data2[idx + 2]
          s1b += b1; s2b += b2; sq1b += b1 * b1; sq2b += b2 * b2; covb += b1 * b2
        }
        rowBase += stride
      }

      const m1r = s1r * invN, m2r = s2r * invN
      const v1r = sq1r * invN - m1r * m1r, v2r = sq2r * invN - m2r * m2r, cr = covr * invN - m1r * m2r
      const dr = (m1r * m1r + m2r * m2r + SSIM_C1) * (v1r + v2r + SSIM_C2)
      const sr = dr > 0 ? ((2 * m1r * m2r + SSIM_C1) * (2 * cr + SSIM_C2)) / dr : 1

      const m1g = s1g * invN, m2g = s2g * invN
      const v1g = sq1g * invN - m1g * m1g, v2g = sq2g * invN - m2g * m2g, cg = covg * invN - m1g * m2g
      const dg = (m1g * m1g + m2g * m2g + SSIM_C1) * (v1g + v2g + SSIM_C2)
      const sg = dg > 0 ? ((2 * m1g * m2g + SSIM_C1) * (2 * cg + SSIM_C2)) / dg : 1

      const m1b = s1b * invN, m2b = s2b * invN
      const v1b = sq1b * invN - m1b * m1b, v2b = sq2b * invN - m2b * m2b, cb = covb * invN - m1b * m2b
      const db = (m1b * m1b + m2b * m2b + SSIM_C1) * (v1b + v2b + SSIM_C2)
      const sb = db > 0 ? ((2 * m1b * m2b + SSIM_C1) * (2 * cb + SSIM_C2)) / db : 1

      ssimSum += (sr + sg + sb) / 3
      count++
    }
  }

  return count > 0 ? ssimSum / count : 1
}

// ============================================================================
// Morphological Operations (separable 3×3 erode then dilate)
// ============================================================================

function morphologicalFilter(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const eroded = erodeMask(mask, width, height)
  return dilateMask(eroded, width, height)
}

function erodeMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  // Separable 3x3 erosion: horizontal 1x3 AND then vertical 3x1 AND.
  const horiz = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    if (width === 1) {
      horiz[row] = mask[row]
      continue
    }
    horiz[row] = mask[row] & mask[row + 1]
    const last = row + width - 1
    for (let i = row + 1; i < last; i++) {
      horiz[i] = mask[i - 1] & mask[i] & mask[i + 1]
    }
    horiz[last] = mask[last - 1] & mask[last]
  }
  const result = new Uint8Array(mask.length)
  if (height === 1) return horiz
  for (let x = 0; x < width; x++) result[x] = horiz[x] & horiz[width + x]
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    const prev = row - width
    const next = row + width
    for (let x = 0; x < width; x++) {
      result[row + x] = horiz[prev + x] & horiz[row + x] & horiz[next + x]
    }
  }
  const lastRow = (height - 1) * width
  const prevRow = lastRow - width
  for (let x = 0; x < width; x++) result[lastRow + x] = horiz[prevRow + x] & horiz[lastRow + x]
  return result
}

function dilateMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  // Separable 3x3 dilation: horizontal 1x3 OR then vertical 3x1 OR.
  const horiz = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    if (width === 1) {
      horiz[row] = mask[row]
      continue
    }
    horiz[row] = mask[row] | mask[row + 1]
    const last = row + width - 1
    for (let i = row + 1; i < last; i++) {
      horiz[i] = mask[i - 1] | mask[i] | mask[i + 1]
    }
    horiz[last] = mask[last - 1] | mask[last]
  }
  const result = new Uint8Array(mask.length)
  if (height === 1) return horiz
  for (let x = 0; x < width; x++) result[x] = horiz[x] | horiz[width + x]
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    const prev = row - width
    const next = row + width
    for (let x = 0; x < width; x++) {
      result[row + x] = horiz[prev + x] | horiz[row + x] | horiz[next + x]
    }
  }
  const lastRow = (height - 1) * width
  const prevRow = lastRow - width
  for (let x = 0; x < width; x++) result[lastRow + x] = horiz[prevRow + x] | horiz[lastRow + x]
  return result
}

// ============================================================================
// Hotspot Clustering (O(P) flat typed-array BFS without queue.shift())
// ============================================================================

function clusterHotspots(
  diffMask: Uint8Array,
  heatmap: Uint8ClampedArray,
  width: number,
  height: number
): Hotspot[] {
  const total = diffMask.length
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  const hotspots: Hotspot[] = []

  for (let start = 0; start < total; start++) {
    if (diffMask[start] !== 1 || visited[start] !== 0) continue

    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    let minX = width
    let maxX = -1
    let minY = height
    let maxY = -1
    let severitySum = 0

    while (head < tail) {
      const idx = queue[head++]
      const y = (idx / width) | 0
      const x = idx - y * width

      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      severitySum += heatmap[idx * 4]

      if (y > 0) {
        const up = idx - width
        if (diffMask[up] === 1 && visited[up] === 0) {
          visited[up] = 1
          queue[tail++] = up
        }
      }
      if (y + 1 < height) {
        const down = idx + width
        if (diffMask[down] === 1 && visited[down] === 0) {
          visited[down] = 1
          queue[tail++] = down
        }
      }
      if (x > 0) {
        const left = idx - 1
        if (diffMask[left] === 1 && visited[left] === 0) {
          visited[left] = 1
          queue[tail++] = left
        }
      }
      if (x + 1 < width) {
        const right = idx + 1
        if (diffMask[right] === 1 && visited[right] === 0) {
          visited[right] = 1
          queue[tail++] = right
        }
      }
    }

    if (tail >= MIN_HOTSPOT_SIZE) {
      const severity = Math.min(1, severitySum / (tail * 255))
      if (severity >= MIN_HOTSPOT_SEVERITY) {
        hotspots.push({
          x: minX,
          y: minY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
          severity,
          pixelCount: tail,
        })
      }
    }
  }

  return hotspots
}
