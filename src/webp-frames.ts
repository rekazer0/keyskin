import type { Frame } from "./native-motion.ts"
import { MAX_PIXELS } from "./png-codec.ts"

const fourCC = (bytes: Uint8Array, offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4))
const u24 = (bytes: Uint8Array, offset: number) => bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16
const setU24 = (bytes: Uint8Array, offset: number, value: number) => bytes.set([value, value >> 8, value >> 16], offset)

/** Wrap ANMF's compressed image in a still WebP so the browser can decode it. */
function frameImage(payload: Uint8Array, width: number, height: number): Blob {
  const alpha = fourCC(payload, 0) === "ALPH"
  const headerSize = alpha ? 30 : 12
  const file = new Uint8Array(headerSize + payload.length)
  file.set([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]) // RIFF … WEBP
  new DataView(file.buffer).setUint32(4, file.length - 8, true)
  if (alpha) {
    file.set([86, 80, 56, 88, 10, 0, 0, 0, 16], 12) // VP8X with alpha
    setU24(file, 24, width - 1)
    setU24(file, 27, height - 1)
  }
  file.set(payload, headerSize)
  return new Blob([file], { type: "image/webp" })
}

/** Animated WebP fallback for WebViews without WebCodecs ImageDecoder (RFC 9649). */
export async function decodeWebpFrames(bytes: Uint8Array): Promise<Frame[]> {
  if (bytes.length < 30 || fourCC(bytes, 0) !== "RIFF" || fourCC(bytes, 8) !== "WEBP"
    || fourCC(bytes, 12) !== "VP8X" || !(bytes[20] & 2)) return []
  const width = u24(bytes, 24) + 1
  const height = u24(bytes, 27) + 1
  if (width * height > MAX_PIXELS) return []
  const context = new OffscreenCanvas(width, height).getContext("2d")
  if (!context) return []
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const frames: Frame[] = []
  try {
    for (let offset = 30; offset + 8 <= bytes.length;) {
      const chunk = fourCC(bytes, offset)
      const size = data.getUint32(offset + 4, true)
      const start = offset + 8
      const end = start + size
      if (end > bytes.length) throw new Error("Truncated WebP chunk")
      offset = end + (size & 1)
      if (chunk !== "ANMF") continue
      if (size < 24) throw new Error("Invalid WebP frame")
      const x = u24(bytes, start) * 2
      const y = u24(bytes, start + 3) * 2
      const w = u24(bytes, start + 6) + 1
      const h = u24(bytes, start + 9) + 1
      if (x + w > width || y + h > height) throw new Error("WebP frame exceeds canvas")
      const duration = Math.max(1, u24(bytes, start + 12))
      const flags = bytes[start + 15]
      const bitmap = await createImageBitmap(frameImage(bytes.subarray(start + 16, end), w, h))
      try {
        if (flags & 2) context.clearRect(x, y, w, h)
        context.drawImage(bitmap, x, y)
      } finally {
        bitmap.close()
      }
      const image = await createImageBitmap(context.canvas)
      frames.push({ visual: { image, source: [0, 0, width, height] }, duration })
      // Use transparent disposal, matching the browser's WebP decoder for transparent overlays.
      if (flags & 1) context.clearRect(x, y, w, h)
    }
  } catch {
    for (const frame of frames) frame.visual.image?.close()
    return []
  }
  return frames
}
