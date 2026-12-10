import type { RgbaImage } from "../png-codec.ts"

export { isPng, pngSize } from "../png-size.ts"
export {
  MAX_PIXELS,
  composeAtlasPng,
  compositeImage,
  cropImage,
  decodePng,
  encodePng,
  nineSliceImage,
  placeImage,
  resizeImage,
  type RgbaImage,
} from "../png-codec.ts"

/** Recolours every pixel to `argb` (AARRGGBB hex), keeping the image's own alpha as the glyph mask. */
export function tintImage(image: RgbaImage, argb: string): RgbaImage {
  const value = Number.parseInt(argb, 16) >>> 0
  const alpha = (value >>> 24) / 255
  const data = new Uint8Array(image.data.length)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = (value >>> 16) & 0xff
    data[offset + 1] = (value >>> 8) & 0xff
    data[offset + 2] = value & 0xff
    data[offset + 3] = Math.round(image.data[offset + 3] * alpha)
  }
  return { width: image.width, height: image.height, data }
}

/** Keeps only the white parts of a mark (Sogou's logo is a white S on a translucent orange tile), fully opaque. */
export function whiteMask(image: RgbaImage): RgbaImage {
  const data = new Uint8Array(image.data)
  for (let offset = 0; offset < data.length; offset += 4) {
    // The tile's palest orange still has a channel near 64; only lighter pixels belong to the mark.
    const light = Math.min(data[offset], data[offset + 1], data[offset + 2])
    data[offset + 3] = data[offset + 3] ? Math.max(0, Math.round((light - 64) * 255 / 191)) : 0
  }
  return { width: image.width, height: image.height, data }
}
