import { encodeAnimatedGif, type GifRgbaFrame } from "../gif-encode.ts"
import { decodeFrames, drawSprite, type SceneSprite } from "../native-motion.ts"
import type { SsfBacklightClip } from "./ssf-backlight.ts"
import { SSF_BACKLIGHT_FRAME_SCALE } from "./ssf-backlight.ts"
import { compositeImage, cropImage, decodePng, nineSliceImage, resizeImage, type RgbaImage } from "../png-codec.ts"
import type { LookImage } from "./ssf-look.ts"

type Size = { width: number; height: number }
// A key clip repeats the entire key art on every frame. Cap its raster size to stay within package limits.
const keyFrameScale = (key: Size) => Math.min(1, 120 / Math.max(key.width, key.height))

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

/** Sample SSF's real image tracks, easing and placement into a native Baidu key clip. */
export function ssfDecorationGif(key: Size, duration: number, sprites: (elapsed: number, back?: SceneSprite) => SceneSprite[], background?: LookImage): Uint8Array | undefined {
  if (!duration || typeof document === "undefined") return
  const scale = keyFrameScale(key)
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(key.width * scale))
  canvas.height = Math.max(1, Math.round(key.height * scale))
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return
  const base = background && backgroundSprite(background, canvas.width, canvas.height, key)
  const frames: GifRgbaFrame[] = []
  // ponytail: Baidu presses use a bounded one-shot clip; long or repeating SSF tracks sample their first four seconds.
  const end = Math.min(duration, 4000)
  for (let elapsed = 0; elapsed < end; elapsed += 40) {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.scale(canvas.width / key.width, canvas.height / key.height)
    for (const sprite of sprites(elapsed, base)) drawSprite(context, sprite)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    frames.push({ image: { width: canvas.width, height: canvas.height, data: new Uint8Array(data.buffer) }, delayMs: Math.min(40, end - elapsed) })
  }
  if (!frames.some(({ image }) => image.data.some((value, i) => i % 4 === 3 && value > 0))) return
  return encodeAnimatedGif(frames, { ditherAlpha: true })
}

function keyBackground(background: LookImage, width: number, height: number): RgbaImage | undefined {
  let image: RgbaImage
  try { image = decodePng(background.bytes) } catch { return }
  if (!background.stretch) return resizeImage(image, width, height)
  const [left, right, top, bottom] = background.stretch
  return nineSliceImage(image, [0, 0, image.width, image.height], [left, top, right - left, bottom - top], width, height)
}

function backgroundSprite(background: LookImage, width: number, height: number, key: Size): SceneSprite | undefined {
  const image = keyBackground(background, width, height)
  if (!image) return
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(image.data), width, height), 0, 0)
  return {
    rect: { x: 0, y: 0, ...key },
    paint: (context, rect) => context.drawImage(canvas, rect.x, rect.y, rect.width, rect.height),
  }
}
