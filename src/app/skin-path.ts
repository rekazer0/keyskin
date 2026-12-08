export function isSupportedSkinPath(path: string): boolean {
  return path.startsWith("content://") || /\.(bdi|bds|bda|m?ssf|sxi|it|itx|psd)$/i.test(path)
}
