import { MAX_ARCHIVE_BYTES } from "../skin-limits.ts"

export async function readBrowserSkinFile(file: File, onProgress?: (fraction: number) => void): Promise<Uint8Array> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("皮肤文件超过 64 MB")
  if (typeof file.arrayBuffer === "function" && (!onProgress || !file.stream)) return new Uint8Array(await file.arrayBuffer())
  const output = new Uint8Array(file.size)
  const reader = file.stream().getReader()
  let offset = 0
  let lastPercent = -1
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      output.set(value, offset)
      offset += value.length
      const percent = Math.round(offset / file.size * 100)
      if (percent !== lastPercent) {
        lastPercent = percent
        onProgress?.(offset / file.size)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== file.size) throw new Error("皮肤文件读取不完整")
  return output
}
