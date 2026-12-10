export const SXI_SKIN_PATH = "skin.json"

export function isSupportedSkinPath(path: string): boolean {
  return path.startsWith("content://") || /\.(bdi|bds|bda|m?ssf|sxi|it|itx|psd|zip)$/i.test(path)
}
