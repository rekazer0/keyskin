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

/** SSIM window size (11x11 Gaussian) */
const SSIM_WINDOW = 11
const SSIM_C1 = 6.5025
const SSIM_C2 = 58.5225

/** Morphological operation kernel size */
const MORPH_KERNEL_SIZE = 3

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

  // Generate diff mask and heatmap
  const diffMask = new Uint8Array(pixelCount) // 0=same, 1=different
  const heatmap = new Uint8ClampedArray(pixelCount * 4)
  let diffPixelCount = 0
  let mseSum = 0

  for (let i = 0; i < dataExpected.length; i += 4) {
    const pixelIdx = i / 4
    const r1 = dataExpected[i]
    const g1 = dataExpected[i + 1]
    const b1 = dataExpected[i + 2]
    const a1 = dataExpected[i + 3]

    const r2 = dataActual[i]
    const g2 = dataActual[i + 1]
    const b2 = dataActual[i + 2]
    const a2 = dataActual[i + 3]

    // Alpha always must match exactly (not subject to tolerance)
    const alphaDiff = Math.abs(a1 - a2)

    // RGB tolerance: ±5% per channel for anti-aliasing
    const rDiff = Math.abs(r1 - r2)
    const gDiff = Math.abs(g1 - g2)
    const bDiff = Math.abs(b1 - b2)

    const isRDiffExceed = rDiff > TOLERANCE_PER_CHANNEL
    const isGDiffExceed = gDiff > TOLERANCE_PER_CHANNEL
    const isBDiffExceed = bDiff > TOLERANCE_PER_CHANNEL
    const isAlphaDiffExceed = alphaDiff > 0

    const isDifferent =
      isRDiffExceed ||
      isGDiffExceed ||
      isBDiffExceed ||
      isAlphaDiffExceed

    if (isDifferent) {
      diffPixelCount++
      diffMask[pixelIdx] = 1
    }

    // Heatmap: magnitude of difference (red channel encodes severity)
    const diffMagnitude = Math.max(rDiff, gDiff, bDiff, alphaDiff)
    heatmap[pixelIdx * 4] = Math.min(255, diffMagnitude * 2) // R: red = diff
    heatmap[pixelIdx * 4 + 1] = 0 // G
    heatmap[pixelIdx * 4 + 2] = 0 // B
    heatmap[pixelIdx * 4 + 3] = 255 // A: always opaque

    // MSE: sum squared errors (normalized per channel)
    mseSum += (rDiff * rDiff + gDiff * gDiff + bDiff * bDiff + alphaDiff * alphaDiff) / 4
  }

  const mse = mseSum / pixelCount
  const ssim = calculateSSIM(dataExpected, dataActual, width, height)

  // Apply morphological filtering to remove noise
  const filteredMask = morphologicalFilter(diffMask, width, height)

  // Cluster diff regions into hotspots
  const hotspots = clusterHotspots(filteredMask, heatmap, width, height)

  // Convert MSE to similarity score (0-100, 100=identical)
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
// SSIM Calculation
// ============================================================================

/**
 * Calculate Structural Similarity Index (SSIM) between two images.
 * SSIM measures perceived quality degradation, 0-1 scale (1=identical).
 */
function calculateSSIM(
  data1: Uint8ClampedArray,
  data2: Uint8ClampedArray,
  width: number,
  height: number
): number {
  let ssimSum = 0
  let count = 0

  // Sample every SSIM_WINDOW pixels to reduce computation
  const step = Math.max(1, Math.floor(SSIM_WINDOW / 2))

  for (let y = 0; y < height - SSIM_WINDOW; y += step) {
    for (let x = 0; x < width - SSIM_WINDOW; x += step) {
      const ssimLocal = calculateSSIMLocal(data1, data2, width, x, y)
      ssimSum += ssimLocal
      count++
    }
  }

  return count > 0 ? ssimSum / count : 1
}

/**
 * Calculate SSIM for a local window (11x11).
 */
function calculateSSIMLocal(
  data1: Uint8ClampedArray,
  data2: Uint8ClampedArray,
  width: number,
  startX: number,
  startY: number
): number {
  const count = SSIM_WINDOW * SSIM_WINDOW
  let channelSum = 0

  for (let channel = 0; channel < 3; channel++) {
    let mean1 = 0
    let mean2 = 0
    for (let dy = 0; dy < SSIM_WINDOW; dy++) {
      for (let dx = 0; dx < SSIM_WINDOW; dx++) {
        const idx = ((startY + dy) * width + (startX + dx)) * 4 + channel
        mean1 += data1[idx]
        mean2 += data2[idx]
      }
    }
    mean1 /= count
    mean2 /= count

    let var1 = 0
    let var2 = 0
    let covar = 0
    for (let dy = 0; dy < SSIM_WINDOW; dy++) {
      for (let dx = 0; dx < SSIM_WINDOW; dx++) {
        const idx = ((startY + dy) * width + (startX + dx)) * 4 + channel
        const diff1 = data1[idx] - mean1
        const diff2 = data2[idx] - mean2
        var1 += diff1 * diff1
        var2 += diff2 * diff2
        covar += diff1 * diff2
      }
    }
    var1 /= count
    var2 /= count
    covar /= count

    const numerator = (2 * mean1 * mean2 + SSIM_C1) * (2 * covar + SSIM_C2)
    const denominator = (mean1 * mean1 + mean2 * mean2 + SSIM_C1) * (var1 + var2 + SSIM_C2)
    channelSum += denominator > 0 ? numerator / denominator : 1
  }

  return channelSum / 3
}

// ============================================================================
// Morphological Operations
// ============================================================================

/**
 * Apply morphological filter (erode then dilate) to remove noise from diff mask.
 * This reduces isolated diff pixels while preserving larger regions.
 */
function morphologicalFilter(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  // Erode: remove isolated pixels
  const eroded = erodeMask(mask, width, height)
  // Dilate: restore some boundaries
  const dilated = dilateMask(eroded, width, height)
  return dilated
}

/**
 * Erode: a pixel is set only if all neighbors in kernel are set.
 */
function erodeMask(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const result = new Uint8Array(mask.length)
  const r = Math.floor(MORPH_KERNEL_SIZE / 2)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x
      let allSet = true

      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const ny = y + dy
          const nx = x + dx
          if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
            if (mask[ny * width + nx] === 0) {
              allSet = false
              break
            }
          }
        }
        if (!allSet) break
      }

      result[idx] = allSet ? 1 : 0
    }
  }

  return result
}

/**
 * Dilate: a pixel is set if any neighbor in kernel is set.
 */
function dilateMask(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const result = new Uint8Array(mask.length)
  const r = Math.floor(MORPH_KERNEL_SIZE / 2)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x
      let anySet = false

      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const ny = y + dy
          const nx = x + dx
          if (ny >= 0 && ny < height && nx >= 0 && nx < width) {
            if (mask[ny * width + nx] === 1) {
              anySet = true
              break
            }
          }
        }
        if (anySet) break
      }

      result[idx] = anySet ? 1 : 0
    }
  }

  return result
}

// ============================================================================
// Hotspot Clustering
// ============================================================================

/**
 * Cluster diff regions into hotspots using connected component analysis.
 * Each hotspot is a bounding box around a connected region of differences.
 */
function clusterHotspots(
  diffMask: Uint8Array,
  heatmap: Uint8ClampedArray,
  width: number,
  height: number
): Hotspot[] {
  const visited = new Uint8Array(diffMask.length)
  const hotspots: Hotspot[] = []

  for (let i = 0; i < diffMask.length; i++) {
    if (diffMask[i] === 1 && visited[i] === 0) {
      const component = floodFill(diffMask, visited, i, width, height)
      if (component.length >= MIN_HOTSPOT_SIZE) {
        const hotspot = boundingBoxToHotspot(component, heatmap, width)
        if (hotspot.severity >= MIN_HOTSPOT_SEVERITY) {
          hotspots.push(hotspot)
        }
      }
    }
  }

  return hotspots
}

/**
 * Flood fill to find connected components of differences.
 */
function floodFill(
  mask: Uint8Array,
  visited: Uint8Array,
  start: number,
  width: number,
  height: number
): number[] {
  const component: number[] = []
  const queue = [start]
  visited[start] = 1

  while (queue.length > 0) {
    const idx = queue.shift()!
    component.push(idx)
    const x = idx % width
    const y = Math.floor(idx / width)

    // 4-connectivity neighbors without wrapping across row boundaries
    const neighbors: Array<[number, number]> = [
      [x, y - 1],
      [x, y + 1],
      [x - 1, y],
      [x + 1, y],
    ]

    for (const [nx, ny] of neighbors) {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
      const nIdx = ny * width + nx
      if (mask[nIdx] === 1 && visited[nIdx] === 0) {
        visited[nIdx] = 1
        queue.push(nIdx)
      }
    }
  }

  return component
}

/**
 * Convert connected component pixels to a hotspot with bounding box.
 */
function boundingBoxToHotspot(
  component: number[],
  heatmap: Uint8ClampedArray,
  width: number
): Hotspot {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let severitySum = 0

  for (const idx of component) {
    const y = Math.floor(idx / width)
    const x = idx % width
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)

    // Sum heatmap red channel (severity)
    severitySum += heatmap[idx * 4]
  }

  const severity = Math.min(1, severitySum / (component.length * 255))

  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    severity,
    pixelCount: component.length,
  }
}
