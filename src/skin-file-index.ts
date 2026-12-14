import { inflateSync } from "fflate"
import { parseZip, view, safePath, MAX_FILES, MAX_UNPACKED_BYTES } from "./skin-zip.ts"
import { crc32 } from "./zip-write.ts"

type DeferredFile = { byteLength: number; read(): Uint8Array }
export type SkinFile = Uint8Array | DeferredFile

export function fileBytes(file: SkinFile): Uint8Array
export function fileBytes(file: SkinFile | undefined): Uint8Array | undefined
export function fileBytes(file: SkinFile | undefined) {
  return file instanceof Uint8Array ? file : file?.read()
}

// Only index ordinary ZIPs with consistent headers. Other containers keep the existing reader.
export function indexSkinFiles(input: Uint8Array) {
  const bytes = input.slice()
  let zip: ReturnType<typeof parseZip>
  try { zip = parseZip(bytes) } catch { return }
  if (!zip.entries.length && bytes.length > zip.end.length) return
  const end = view(zip.end)
  if (end.getUint16(8, true) !== end.getUint16(10, true) ||
      zip.entries.reduce((size, entry) => size + entry.central.length, 0) !== end.getUint32(12, true)) return
  const files = new Map<string, SkinFile>()
  if (zip.entries.length > MAX_FILES) throw new Error("皮肤包含过多文件")
  let total = 0
  for (const entry of zip.entries) {
    const { name, method, local, compressedSize, uncompressedSize } = entry
    const header = view(local)
    const central = view(entry.central)
    if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)
    total += uncompressedSize
    if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
    if (files.has(name) || local.length < 30 || method !== 0 && method !== 8) return
    const flags = header.getUint16(6, true)
    const nameLength = header.getUint16(26, true)
    const start = 30 + nameLength + header.getUint16(28, true)
    const expectedCrc = header.getUint32(14, true)
    if (flags !== central.getUint16(8, true) || (flags & ~0x806) !== 0 ||
        header.getUint16(8, true) !== method || start + compressedSize !== local.length ||
        header.getUint32(18, true) !== compressedSize || header.getUint32(22, true) !== uncompressedSize ||
        expectedCrc !== central.getUint32(16, true) ||
        nameLength !== central.getUint16(28, true) || !local.subarray(30, 30 + nameLength).every((v, i) => v === entry.central[46 + i]) ||
        method === 0 && compressedSize !== uncompressedSize) return
    let cached: Uint8Array | undefined
    files.set(name, {
      byteLength: uncompressedSize,
      read() {
        if (cached) return cached
        // Leave room for one excess byte so a size mismatch is detected even with bounded output.
        const data = method === 0 ? local.slice(start) : inflateSync(local.subarray(start), { out: new Uint8Array(uncompressedSize + 1) })
        if (data.length !== uncompressedSize) throw new Error(`皮肤文件大小不符：${name}`)
        if (crc32(data) !== expectedCrc) throw new Error(`皮肤文件校验失败（CRC-32 不符）：${name}`)
        cached = data
        return data
      },
    })
  }
  return { zip, files, bytes }
}
