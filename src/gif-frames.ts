import type { Frame } from "./native-motion.ts"

/** WebViews without ImageDecoder use the same full-size, composited frames as the native decoder. */
export async function decodeGifFrames(bytes: Uint8Array): Promise<Frame[]> {
  const { parseGIF, decompressFrame } = await import("gifuct-js")
  const gif = parseGIF(new Uint8Array(bytes).buffer)
  if (gif.header.signature !== "GIF" || !["87a", "89a"].includes(gif.header.version)) return []
  const { width, height } = gif.lsd
  const images = gif.frames.filter(frame => "image" in frame)
  // Frames are retained for seeking. Bound both the composed bitmaps and any individual patch.
  if (!width || !height || width * height * images.length > 32_000_000) return []
  if (images.some(({ image: { descriptor: { width: w, height: h } } }) => !w || !h || w > width || h > height)) return []
  const canvas = document.createElement("canvas")
  const patch = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { willReadFrequently: true })
  const patchContext = patch.getContext("2d")
  if (!context || !patchContext) return []
  const frames: Frame[] = []
  try {
    for (const image of images) {
      const frame = decompressFrame(image, gif.gct, true)
      const { left, top, width: w, height: h } = frame.dims
      const previous = frame.disposalType === 3 ? context.getImageData(0, 0, width, height) : undefined
      patch.width = w
      patch.height = h
      patchContext.putImageData(new ImageData(new Uint8ClampedArray(frame.patch), w, h), 0, 0)
      context.drawImage(patch, left, top)
      const bitmap = await createImageBitmap(canvas)
      frames.push({ visual: { image: bitmap, source: [0, 0, width, height] }, duration: frame.delay ?? 100 })
      if (frame.disposalType === 2) context.clearRect(left, top, w, h)
      else if (previous) context.putImageData(previous, 0, 0)
    }
  } catch (error) {
    for (const frame of frames) frame.visual.image?.close()
    throw error
  }
  return frames
}
