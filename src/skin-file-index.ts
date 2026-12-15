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
export function indexSkinFiles(input: Uint8Array, owned = false) {
  let zip: ReturnType<typeof parseZip>
  try { zip = parseZip(input) } catch { return }
  if (!zip.entries.length && input.length > zip.end.length) return
  const end = view(zip.end)
  if (end.getUint16(8, true) !== end.getUint16(10, true) ||
      zip.entries.reduce((size, entry) => size + entry.central.length, 0) !== end.getUint32(12, true)) return
  if (zip.entries.length > MAX_FILES) throw new Error("皮肤包含过多文件")
  const seen = new Set<string>()
  const descriptors: Array<{
    name: string
    method: number
    start: number
    compressedSize: number
    uncompressedSize: number
    expectedCrc: number
    localOffset: number
    localLength: number
    centralOffset: number
    centralLength: number
  }> = []
  let total = 0
  for (const entry of zip.entries) {
    const { name, method, local, compressedSize, uncompressedSize } = entry
    const header = view(local)
    const central = view(entry.central)
    if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)
    total += uncompressedSize
    if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
    if (seen.has(name) || local.length < 30 || method !== 0 && method !== 8) return
    seen.add(name)
    const flags = header.getUint16(6, true)
    const deferred = (flags & 0x008) !== 0
    const nameLength = header.getUint16(26, true)
    const start = 30 + nameLength + header.getUint16(28, true)
    const expectedCrc = central.getUint32(16, true)
    if (flags !== central.getUint16(8, true) || (flags & ~0x80e) !== 0 ||
        header.getUint16(8, true) !== method ||
        nameLength !== central.getUint16(28, true) || !local.subarray(30, 30 + nameLength).every((v, i) => v === entry.central[46 + i]) ||
        method === 0 && compressedSize !== uncompressedSize) return
    const localCrc = header.getUint32(14, true)
    const localComp = header.getUint32(18, true)
    const localUncomp = header.getUint32(22, true)
    const payloadEnd = start + compressedSize
    if (!deferred) {
      if (payloadEnd !== local.length || localCrc !== expectedCrc || localComp !== compressedSize || localUncomp !== uncompressedSize) return
    } else {
      if ((localCrc !== 0 && localCrc !== expectedCrc) ||
          (localComp !== 0 && localComp !== compressedSize) ||
          (localUncomp !== 0 && localUncomp !== uncompressedSize) ||
          payloadEnd > local.length) return
      const trailer = local.subarray(payloadEnd)
      if (trailer.byteLength === 0) {
        if (localComp !== compressedSize || localUncomp !== uncompressedSize) return
      } else if (trailer.byteLength === 12) {
        const tv = view(trailer)
        if (tv.getUint32(0, true) !== expectedCrc || tv.getUint32(4, true) !== compressedSize || tv.getUint32(8, true) !== uncompressedSize) return
      } else if (trailer.byteLength === 16) {
        const tv = view(trailer)
        if (tv.getUint32(0, true) !== 0x08074b50 || tv.getUint32(4, true) !== expectedCrc || tv.getUint32(8, true) !== compressedSize || tv.getUint32(12, true) !== uncompressedSize) return
      } else {
        return
      }
    }
    descriptors.push({
      name, method, start, compressedSize, uncompressedSize, expectedCrc,
      localOffset: local.byteOffset - input.byteOffset,
      localLength: local.byteLength,
      centralOffset: entry.central.byteOffset - input.byteOffset,
      centralLength: entry.central.byteLength,
    })
  }
  const bytes = owned ? input : input.slice()
  const reboundZip = owned ? zip : {
    end: bytes.subarray(zip.end.byteOffset - input.byteOffset, zip.end.byteOffset - input.byteOffset + zip.end.byteLength),
    entries: zip.entries.map((entry, index) => {
      const desc = descriptors[index]!
      return {
        ...entry,
        local: bytes.subarray(desc.localOffset, desc.localOffset + desc.localLength),
        central: bytes.subarray(desc.centralOffset, desc.centralOffset + desc.centralLength),
      }
    }),
  }
  const files = new Map<string, SkinFile>()
  for (const desc of descriptors) {
    const payloadStart = desc.localOffset + desc.start
    const payloadEnd = payloadStart + desc.compressedSize
    let cached: Uint8Array | undefined
    files.set(desc.name, {
      byteLength: desc.uncompressedSize,
      read() {
        if (cached) return cached
        // Leave room for one excess byte so a size mismatch is detected even with bounded output.
        const data = desc.method === 0
          ? bytes.slice(payloadStart, payloadEnd)
          : inflateSync(bytes.subarray(payloadStart, payloadEnd), { out: new Uint8Array(desc.uncompressedSize + 1) })
        if (data.length !== desc.uncompressedSize) throw new Error(`皮肤文件大小不符：${desc.name}`)
        if (crc32(data) !== desc.expectedCrc) throw new Error(`皮肤文件校验失败（CRC-32 不符）：${desc.name}`)
        cached = data
        return data
      },
    })
  }
  return { zip: reboundZip, files, bytes }
}
