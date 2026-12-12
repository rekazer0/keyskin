import { encodeAnimatedGif, type GifRgbaFrame } from "../gif-encode.ts"
import { decodeFrames, drawSprite, type SceneSprite } from "../native-motion.ts"
import type { SsfBacklightClip } from "./ssf-backlight.ts"
import { SSF_BACKLIGHT_FRAME_SCALE } from "./ssf-backlight.ts"
import { compositeImage, cropImage, decodePng, nineSliceImage, resizeImage, type RgbaImage } from "../png-codec.ts"
import type { LookImage } from "./ssf-look.ts"

type Size = { width: number; height: number }
// A key clip repeats the entire key art on every frame. Cap its raster size to stay within package limits.
const keyFrameScale = (key: Size, maxSize = 120) => Math.min(1, maxSize / Math.max(key.width, key.height))
const visibleBoxCache = new WeakMap<object, Map<string, readonly [number, number, number, number] | null>>()

/** Normalized [u0, v0, u1, v1] bounding box of non-transparent pixels in a sprite frame. */
function visibleVisualBox(
  image: CanvasImageSource,
  source: readonly [number, number, number, number],
): readonly [number, number, number, number] | null {
  const key = source.join(",")
  let bySource = visibleBoxCache.get(image as object)
  if (bySource?.has(key)) return bySource.get(key)!
  const [sx, sy, sw, sh] = source
  if (sw <= 0 || sh <= 0) return null
  const scale = Math.min(1, 128 / Math.max(sw, sh))
  const w = Math.max(1, Math.round(sw * scale))
  const h = Math.max(1, Math.round(sh * scale))
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return [0, 0, 1, 1]
  context.drawImage(image, sx, sy, sw, sh, 0, 0, w, h)
  const { data } = context.getImageData(0, 0, w, h)
  let minX = w, minY = h, maxX = -1, maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 0) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  const box = maxX < minX ? null : [
    Math.max(0, minX / w),
    Math.max(0, minY / h),
    Math.min(1, (maxX + 1) / w),
    Math.min(1, (maxY + 1) / h),
  ] as const
  if (!bySource) visibleBoxCache.set(image as object, bySource = new Map())
  bySource.set(key, box)
  return box
}

export async function ssfPanelGif(bytes: Uint8Array, loop: boolean): Promise<Uint8Array | undefined> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") return
  const source = await decodeFrames(bytes, "image/webp").catch(() => [])
  const bitmap = source[0]?.visual.image
  if (!bitmap || source.length < 2) return
  const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return
  const { width, height } = canvas
  const frames = source.flatMap(({ visual, duration }): GifRgbaFrame[] => {
    if (!visual.image) return []
    context.clearRect(0, 0, width, height)
    context.drawImage(visual.image, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    return [{ image: { width, height, data: new Uint8Array(data.buffer) }, delayMs: duration }]
  })
  return encodeAnimatedGif(frames, { ditherAlpha: true, loop: loop ? 0 : undefined })
}

/** Both Baidu clients stretch key GIFs to the key rectangle. Bake the SSF image bounds into it. */
export function ssfBacklightGif(frames: GifRgbaFrame[], clip: SsfBacklightClip, key: Size, unit: number, background?: LookImage): Uint8Array {
  const scale = keyFrameScale(key)
  const width = Math.max(1, Math.round(key.width * scale)), height = Math.max(1, Math.round(key.height * scale))
  const back = background && keyBackground(background, width, height)
  const placed = frames.map(({ image }) => {
    const w = Math.max(1, Math.round(image.width * SSF_BACKLIGHT_FRAME_SCALE * unit * scale))
    const h = Math.max(1, Math.round(image.height * SSF_BACKLIGHT_FRAME_SCALE * unit * scale))
    const light = cropImage(resizeImage(image, w, h), Math.round((w - width) / 2), Math.round((h - height) / 2), width, height)
    return { image: back ? compositeImage(light, back) : light, delayMs: clip.timeDelay }
  })
  return encodeAnimatedGif(placed, { ditherAlpha: true })
}

/** Sample SSF's real image tracks, easing and placement into RGBA key-sized frames. */
export function ssfDecorationFrames(
  key: Size,
  duration: number,
  sprites: (elapsed: number) => SceneSprite[],
  maxSize = 120,
): GifRgbaFrame[] | undefined {
  if (!duration || typeof document === "undefined") return
  const scale = keyFrameScale(key, maxSize)
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(key.width * scale))
  canvas.height = Math.max(1, Math.round(key.height * scale))
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return
  const frames: GifRgbaFrame[] = []
  // Use one scale for the whole shot so a disappearing sprite cannot resize its neighbours.
  const end = Math.min(duration, 4000)
  const samples = Array.from({ length: Math.ceil(end / 40) }, (_, i) => sprites(i * 40))
  // Measure visible non-transparent content bounds instead of transparent padding around oversized SSF canvases.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const layers of samples) {
    for (const { visual, rect, motion } of layers) {
      if (motion?.opacity !== undefined && motion.opacity <= 0) continue
      const uv = visual?.image && visual.source ? visibleVisualBox(visual.image, visual.source) : [0, 0, 1, 1] as const
      if (!uv) continue
      const [u0, v0, u1, v1] = uv
      const [sx, sy] = motion?.scale ?? [1, 1]
      const [dx, dy] = motion?.translation ?? [0, 0]
      const [px, py] = motion?.pivot ?? [0.5, 0.5]
      const ox = rect.x + rect.width * px
      const oy = rect.y + rect.height * py
      const x0 = ox + (rect.x + rect.width * u0 - ox) * sx + dx
      const x1 = ox + (rect.x + rect.width * u1 - ox) * sx + dx
      const y0 = oy + (rect.y + rect.height * v0 - oy) * sy + dy
      const y1 = oy + (rect.y + rect.height * v1 - oy) * sy + dy
      minX = Math.min(minX, x0, x1)
      maxX = Math.max(maxX, x0, x1)
      minY = Math.min(minY, y0, y1)
      maxY = Math.max(maxY, y0, y1)
    }
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return
  const fit = Math.min(1, key.width / (maxX - minX), key.height / (maxY - minY))
  let tx = key.width * (1 - fit) / 2
  let ty = key.height * (1 - fit) / 2
  if (minX * fit + tx < 0) tx = -minX * fit
  else if (maxX * fit + tx > key.width) tx = key.width - maxX * fit
  if (minY * fit + ty < 0) ty = -minY * fit
  else if (maxY * fit + ty > key.height) ty = key.height - maxY * fit
  context.imageSmoothingQuality = "high"
  for (const [index, layers] of samples.entries()) {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.scale(canvas.width / key.width, canvas.height / key.height)
    context.translate(tx, ty)
    context.scale(fit, fit)
    for (const sprite of layers) drawSprite(context, sprite)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    frames.push({ image: { width: canvas.width, height: canvas.height, data: new Uint8Array(data.buffer) }, delayMs: Math.min(40, end - index * 40) })
  }
  if (!frames.some(({ image }) => image.data.some((value, i) => i % 4 === 3 && value > 0))) return
  return frames
}

/** Sample SSF's real image tracks, easing and placement into a native Baidu key clip. */
export function ssfDecorationGif(key: Size, duration: number, sprites: (elapsed: number) => SceneSprite[]): Uint8Array | undefined {
  const frames = ssfDecorationFrames(key, duration, sprites)
  return frames && encodeAnimatedGif(frames, { ditherAlpha: true })
}

function keyBackground(background: LookImage, width: number, height: number): RgbaImage | undefined {
  let image: RgbaImage
  try { image = decodePng(background.bytes) } catch { return }
  if (!background.stretch) return resizeImage(image, width, height)
  const [left, right, top, bottom] = background.stretch
  return nineSliceImage(image, [0, 0, image.width, image.height], [left, top, right - left, bottom - top], width, height)
}
