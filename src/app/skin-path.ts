export const SXI_SKIN_PATH = "skin.json"

export const isLayerImagePath = (path: string): boolean => /\.(png|psd)$/i.test(path)

export const ensurePngExtension = (name: string): string => /\.\w+$/.test(name) ? name : `${name}.png`

export const stripSkinExtension = (name: string): string => name.replace(/\.(?:bdi|bds|bda|m?ssf|sxi|it|itx)$/i, "")

export function isSupportedSkinPath(path: string): boolean {
  return path.startsWith("content://") || /\.(bdi|bds|bda|m?ssf|sxi|it|itx|psd|zip)$/i.test(path)
}
