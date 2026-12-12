import { crc32, writeUint16, writeUint32, zipCentralHeader, zipLocalHeader } from "./zip-write.ts"
import { deflateSync, Inflate, inflateSync, strFromU8, strToU8, Unzip, UnzipInflate } from "fflate"

export const MAX_FILES = 5_000
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024
export const LOCAL_SIGNATURE = 0x04034b50
export const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50
const DATA_DESCRIPTOR_FLAG = 1 << 3
/** ZIP 的加密标记位：传统加密、强加密和掩码头加密。 */
export const ENCRYPTION_FLAGS = (1 << 0) | (1 << 6) | (1 << 13)

type ZipEntry = {
  name: string
  central: Uint8Array
  local: Uint8Array
  method: number
  compressedSize: number
  uncompressedSize: number
}

const utf8Strict = new TextDecoder("utf-8", { fatal: true })
const utf8Loose = new TextDecoder()

function decodeZipName(raw: Uint8Array, flags: number): string {
  if (flags & 0x0800) return utf8Loose.decode(raw)
  try {
    return utf8Strict.decode(raw)
  } catch {
    return strFromU8(raw, true)
  }
}

function inflateBounded(compressed: Uint8Array, maxBytes: number): Uint8Array {
  const chunks: Uint8Array[] = []
  let total = 0
  const inflater = new Inflate((chunk) => {
    total += chunk.length
    if (total > maxBytes) throw new Error("皮肤解压后超过 256 MB")
    chunks.push(chunk)
  })
  const step = 16 * 1024
  if (!compressed.length) inflater.push(compressed, true)
  else for (let offset = 0; offset < compressed.length; offset += step) {
    const end = Math.min(compressed.length, offset + step)
    inflater.push(compressed.subarray(offset, end), end === compressed.length)
  }
  if (!chunks.length) return new Uint8Array(0)
  if (chunks.length === 1) return chunks[0]
  const out = new Uint8Array(total)
  let pos = 0
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.length
  }
  return out
}

export const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export function isZipEntryEncrypted(entry: ZipEntry): boolean {
  const localFlags = entry.local.byteLength >= 8 ? view(entry.local).getUint16(6, true) : 0
  return Boolean((localFlags | view(entry.central).getUint16(8, true)) & ENCRYPTION_FLAGS)
}

export function findEnd(bytes: Uint8Array): number {
  const data = view(bytes)
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (data.getUint32(offset, true) === END_SIGNATURE) return offset
  }
  throw new Error("无效的 ZIP：找不到中央目录")
}

/** Read encryption flags even when an incorrect entry count hides records from parseZip. */
export function hasEncryptedCentralEntries(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false
  let endOffset: number
  try { endOffset = findEnd(bytes) } catch { return false }
  const data = view(bytes)
  let offset = data.getUint32(endOffset + 16, true)
  for (let index = 0; index < MAX_FILES && offset + 46 <= endOffset; index++) {
    if (data.getUint32(offset, true) !== CENTRAL_SIGNATURE) break
    if (data.getUint16(offset + 8, true) & ENCRYPTION_FLAGS) return true
    offset += 46 + data.getUint16(offset + 28, true) + data.getUint16(offset + 30, true) + data.getUint16(offset + 32, true)
  }
  return false
}

/** 恢复损坏的 ZIP 中所有本地头偏移都是 0xFFFFFFFF 的情况：通过扫描本地头签名来恢复 */
function recoverLocalHeaders(bytes: Uint8Array, centralOffset: number): Map<string, number> {
  const data = view(bytes)
  const localOffsets = new Map<string, number>()

  // 第一遍：利用原生 indexOf(0x50) 快速定位本地头签名 PK\x03\x04
  const limit = Math.min(centralOffset, bytes.length)
  for (let offset = bytes.indexOf(0x50, 0); offset !== -1 && offset + 30 <= limit; offset = bytes.indexOf(0x50, offset + 1)) {
    if (bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x03 || bytes[offset + 3] !== 0x04) continue
    const flags = data.getUint16(offset + 6, true)
    const nameLength = data.getUint16(offset + 26, true)
    const extraLength = data.getUint16(offset + 28, true)
    if (nameLength > 0 && nameLength < 300 && extraLength < 10000) {
      const headerEnd = offset + 30 + nameLength + extraLength
      if (headerEnd <= limit) {
        localOffsets.set(decodeZipName(bytes.subarray(offset + 30, offset + 30 + nameLength), flags), offset)
      }
    }
  }
  return localOffsets
}

export function parseZip(bytes: Uint8Array): { entries: ZipEntry[]; end: Uint8Array } {
  const data = view(bytes)
  const endOffset = findEnd(bytes)
  const centralOffset = data.getUint32(endOffset + 16, true)
  const count = data.getUint16(endOffset + 10, true)
  if (centralOffset > endOffset) throw new Error("无效的 ZIP 中央目录")
  const partial: Array<Omit<ZipEntry, "local"> & { localOffset: number }> = []
  let offset = centralOffset

  // 检测是否所有本地头偏移都是 0xFFFFFFFF（损坏的 ZIP）
  let allOffsetsInvalid = count > 0
  for (let checkOffset = centralOffset, checkIndex = 0; checkIndex < Math.min(count, 10); checkIndex++) {
    if (checkOffset + 46 > endOffset || data.getUint32(checkOffset, true) !== CENTRAL_SIGNATURE) {
      allOffsetsInvalid = false
      break
    }
    const nameLength = data.getUint16(checkOffset + 28, true)
    const extraLength = data.getUint16(checkOffset + 30, true)
    const commentLength = data.getUint16(checkOffset + 32, true)
    const localOffset = data.getUint32(checkOffset + 42, true)
    if (localOffset !== 0xFFFFFFFF) {
      allOffsetsInvalid = false
      break
    }
    checkOffset += 46 + nameLength + extraLength + commentLength
    if (checkOffset > endOffset) break
  }

  // 如果本地头偏移都损坏，尝试从本地头扫描恢复
  const recoveredOffsets = allOffsetsInvalid ? recoverLocalHeaders(bytes, centralOffset) : new Map<string, number>()

  for (let index = 0; index < count; index++) {
    if (offset + 46 > endOffset || data.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error("无效的 ZIP 中央目录")
    }
    const flags = data.getUint16(offset + 8, true)
    const nameLength = data.getUint16(offset + 28, true)
    const extraLength = data.getUint16(offset + 30, true)
    const commentLength = data.getUint16(offset + 32, true)
    const length = 46 + nameLength + extraLength + commentLength
    if (offset + length > endOffset) throw new Error("无效的 ZIP 中央目录")
    const central = bytes.subarray(offset, offset + length)

    const name = decodeZipName(bytes.subarray(offset + 46, offset + 46 + nameLength), flags)
    let compressedSize = data.getUint32(offset + 20, true)
    let uncompressedSize = data.getUint32(offset + 24, true)
    let localOffset = data.getUint32(offset + 42, true)

    // 处理 ZIP64（APPNOTE 4.5.3）：仅按未压缩、压缩、偏移顺序读取 32 位字段为 0xFFFFFFFF 的项
    if ((compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) && extraLength > 0) {
      let extraOffset = offset + 46 + nameLength
      const extraEnd = extraOffset + extraLength
      while (extraOffset + 4 <= extraEnd) {
        const headerId = data.getUint16(extraOffset, true)
        const headerSize = data.getUint16(extraOffset + 2, true)
        extraOffset += 4
        if (extraOffset + headerSize > extraEnd) break

        if (headerId === 0x0001) {
          let cursor = extraOffset
          const fieldEnd = extraOffset + headerSize
          const readU64 = () => {
            if (cursor + 8 > fieldEnd) return undefined
            const value = data.getBigUint64(cursor, true)
            cursor += 8
            return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : Number.POSITIVE_INFINITY
          }
          if (uncompressedSize === 0xFFFFFFFF) {
            const value = readU64()
            if (value !== undefined) uncompressedSize = value
          }
          if (compressedSize === 0xFFFFFFFF) {
            const value = readU64()
            if (value !== undefined) compressedSize = value
          }
          if (localOffset === 0xFFFFFFFF) {
            const value = readU64()
            if (value !== undefined) localOffset = value
          }
          break
        }
        extraOffset += headerSize
      }
    }

    // 如果仍然无法获得本地头偏移，尝试从扫描恢复
    if (localOffset === 0xFFFFFFFF && recoveredOffsets.has(name)) {
      localOffset = recoveredOffsets.get(name)!
      if (localOffset + 30 <= bytes.length) {
        if (compressedSize === 0xFFFFFFFF) {
          compressedSize = data.getUint32(localOffset + 18, true)
        }
        if (uncompressedSize === 0xFFFFFFFF) {
          uncompressedSize = data.getUint32(localOffset + 22, true)
        }
      }
    }

    partial.push({
      name,
      central,
      localOffset,
      method: data.getUint16(offset + 10, true),
      compressedSize,
      uncompressedSize,
    })
    offset += length
  }
  const byOffset = [...partial].sort((a, b) => a.localOffset - b.localOffset)
  const localEnds = new Map<(typeof partial)[number], number>()
  byOffset.forEach((entry, index) => {
    localEnds.set(entry, byOffset[index + 1]?.localOffset ?? centralOffset)
  })
  return {
    entries: partial.map((item) => {
      const { localOffset, ...entry } = item
      if (localOffset === 0xFFFFFFFF || !Number.isFinite(localOffset)) {
        throw new Error(`无效的 ZIP 本地头偏移：${entry.name}（无法恢复）`)
      }
      if (localOffset < 0 || localOffset + 30 > bytes.length || data.getUint32(localOffset, true) !== LOCAL_SIGNATURE) {
        throw new Error(`无效的 ZIP 本地条目：${entry.name}`)
      }

      // 从本地头中读取实际大小（如果中央目录中的大小是 0xFFFFFFFF）
      let compressedSize = entry.compressedSize
      let uncompressedSize = entry.uncompressedSize
      if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF) {
        const localCompressed = data.getUint32(localOffset + 18, true)
        const localUncompressed = data.getUint32(localOffset + 22, true)
        if (compressedSize === 0xFFFFFFFF && localCompressed !== 0xFFFFFFFF) {
          compressedSize = localCompressed
        }
        if (uncompressedSize === 0xFFFFFFFF && localUncompressed !== 0xFFFFFFFF) {
          uncompressedSize = localUncompressed
        }
      }

      const end = localEnds.get(item) ?? centralOffset
      if (end < localOffset || end > bytes.length) throw new Error(`无效的 ZIP 本地条目：${entry.name}`)
      return { ...entry, compressedSize, uncompressedSize, local: bytes.subarray(localOffset, end) }
    }),
    end: bytes.subarray(endOffset),
  }
}

/**
 * Sets `name` after an entry for each folder above it. Sogou's installer finds the resolution folders
 * (`1080/`) only through such entries; ZIP writers like fflate add none on their own.
 */
export function addZipEntry(output: Map<string, Uint8Array>, name: string, data: Uint8Array): void {
  const parts = name.split("/")
  for (let index = 1; index < parts.length; index++) {
    const directory = `${parts.slice(0, index).join("/")}/`
    if (!output.has(directory)) output.set(directory, new Uint8Array())
  }
  output.set(name, data)
}

/** The same files, each folder listed as its own entry ahead of its contents. */
export function withDirectoryEntries(files: Iterable<[string, Uint8Array]>): Map<string, Uint8Array> {
  const output = new Map<string, Uint8Array>()
  for (const [name, data] of files) addZipEntry(output, name, data)
  return output
}

/**
 * 逐文件压缩、按文件让出主线程的 ZIP 写入，用于长任务导出。
 * 不用 fflate 的异步 `zip`：它把大文件丢给 blob worker，页面 CSP 会拦掉且不再回调。
 */
export async function zipArchiveAsync(
  files: Record<string, Uint8Array>,
  onProgress?: (fraction: number) => void | Promise<void>,
): Promise<Uint8Array> {
  const names = Object.keys(files)
  const chunks: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  let last = performance.now()
  await onProgress?.(0)
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (const [index, name] of names.entries()) {
    const data = files[name]
    const method = data.length === 0 ? 0 : 8
    const payload = method === 0 ? data : deflateSync(data, { level: 6 })
    const crc = crc32(data)
    const nameBytes = strToU8(name)
    const local = zipLocalHeader(nameBytes, method, crc, payload.length, data.length)
    chunks.push(local, payload)
    centrals.push(zipCentralHeader(nameBytes, method, crc, payload.length, data.length, offset))
    offset += local.length + payload.length
    if (performance.now() - last >= 12) {
      last = performance.now()
      await onProgress?.((index + 1) / names.length)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  }
  const centralSize = centrals.reduce((total, chunk) => total + chunk.length, 0)
  const end = new Uint8Array(22)
  const endView = view(end)
  endView.setUint32(0, END_SIGNATURE, true)
  endView.setUint16(8, names.length, true)
  endView.setUint16(10, names.length, true)
  endView.setUint32(12, centralSize, true)
  endView.setUint32(16, offset, true)
  const output = new Uint8Array(offset + centralSize + end.length)
  let written = 0
  for (const chunk of [...chunks, ...centrals, end]) {
    output.set(chunk, written)
    written += chunk.length
  }
  await onProgress?.(1)
  return output
}

function compressedPayload(data: Uint8Array, level: 0 | 6): { crc: number; compressed: Uint8Array } {
  return { crc: crc32(data), compressed: level === 0 ? data : deflateSync(data, { level }) }
}

function changedLocal(entry: ZipEntry, data: Uint8Array): {
  local: Uint8Array
  crc: number
  compressedSize: number
  removedDescriptorFlag: boolean
} {
  const localView = view(entry.local)
  if (entry.local.length < 30) throw new Error(`ZIP 条目的文件头不完整：${entry.name}`)
  const flags = localView.getUint16(6, true)
  if (isZipEntryEncrypted(entry)) {
    throw new Error(`无法重写标记为加密的 ZIP 条目：${entry.name}。请使用未加密的原始皮肤包`)
  }
  const nameLength = localView.getUint16(26, true)
  const extraLength = localView.getUint16(28, true)
  const dataOffset = 30 + nameLength + extraLength
  const trailerOffset = dataOffset + entry.compressedSize
  if (trailerOffset > entry.local.length) throw new Error(`ZIP 条目的压缩数据不完整：${entry.name}`)
  const { crc, compressed } = compressedPayload(data, entry.method === 0 ? 0 : 6)
  const header = entry.local.slice(0, dataOffset)
  let trailer = entry.local.slice(trailerOffset)
  const hasDescriptor = (flags & DATA_DESCRIPTOR_FLAG) !== 0
  const descriptorOffset = hasDescriptor && trailer.length >= 4 && view(trailer).getUint32(0, true) === 0x08074b50 ? 4 : 0
  const removedDescriptorFlag = hasDescriptor && trailer.length < descriptorOffset + 12
  if (hasDescriptor && !removedDescriptorFlag) {
    writeUint32(trailer, descriptorOffset, crc)
    writeUint32(trailer, descriptorOffset + 4, compressed.length)
    writeUint32(trailer, descriptorOffset + 8, data.length)
  } else {
    if (removedDescriptorFlag) {
      // 新数据的 CRC 和大小已知，直接写入文件头，不再依赖不完整的数据描述符。
      writeUint16(header, 6, flags & ~DATA_DESCRIPTOR_FLAG)
      trailer = trailer.subarray(0, 0)
    }
    writeUint32(header, 14, crc)
    writeUint32(header, 18, compressed.length)
    writeUint32(header, 22, data.length)
  }
  const output = new Uint8Array(header.length + compressed.length + trailer.length)
  output.set(header)
  output.set(compressed, header.length)
  output.set(trailer, header.length + compressed.length)
  return { local: output, crc, compressedSize: compressed.length, removedDescriptorFlag }
}

/** 只压缩新增或改动的条目，其他本地文件头和压缩数据原样复用。undefined 表示删除。 */
export function patchZip(source: ReturnType<typeof parseZip>, changes: ReadonlyMap<string, Uint8Array | undefined>): Uint8Array {
  const sourceNames = new Set(source.entries.map((entry) => entry.name))
  const added: ZipEntry[] = []
  for (const [name, data] of changes) {
    if (sourceNames.has(name) || !data) continue
    const method = data.length === 0 ? 0 : 8
    const payload = method === 0 ? data : deflateSync(data, { level: 6 })
    const crc = crc32(data)
    const nameBytes = strToU8(name)
    const header = zipLocalHeader(nameBytes, method, crc, payload.length, data.length)
    const local = new Uint8Array(header.length + payload.length)
    local.set(header)
    local.set(payload, header.length)
    added.push({ name, local, central: zipCentralHeader(nameBytes, method, crc, payload.length, data.length, 0), method, compressedSize: payload.length, uncompressedSize: data.length })
  }
  const entries = [...source.entries.filter((entry) => !changes.has(entry.name) || changes.get(entry.name)), ...added]
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let localOffset = 0
  for (const entry of entries) {
    const data = sourceNames.has(entry.name) ? changes.get(entry.name) : undefined
    const changed = data ? changedLocal(entry, data) : undefined
    const local = changed?.local ?? entry.local
    const central = entry.central.slice()
    writeUint32(central, 42, localOffset)
    if (changed && data) {
      if (changed.removedDescriptorFlag) writeUint16(central, 8, view(central).getUint16(8, true) & ~DATA_DESCRIPTOR_FLAG)
      writeUint32(central, 16, changed.crc)
      writeUint32(central, 20, changed.compressedSize)
      writeUint32(central, 24, data.length)
    }
    locals.push(local)
    centrals.push(central)
    localOffset += local.length
  }
  const centralSize = centrals.reduce((total, bytes) => total + bytes.length, 0)
  const end = source.end.slice()
  writeUint16(end, 8, entries.length)
  writeUint16(end, 10, entries.length)
  writeUint32(end, 12, centralSize)
  writeUint32(end, 16, localOffset)
  const output = new Uint8Array(localOffset + centralSize + end.length)
  let offset = 0
  for (const part of [...locals, ...centrals, end]) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

const UNSAFE_PATH_CONTROL = /[\x00-\x1f\x7f]/

export function safePath(path: string): boolean {
  if (!path || UNSAFE_PATH_CONTROL.test(path) || path[0] === "/" || path[0] === "\\" || /^[A-Za-z]:/.test(path)) return false
  for (const part of path.split(/[\\/]/)) {
    if (!part) continue
    const trimmed = part.trim()
    if (trimmed === "." || trimmed === ".." || part.endsWith(" ") || part.endsWith(".")) return false
  }
  return true
}

export function validateArchiveLimits(bytes: Uint8Array): void {
  if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new Error("皮肤文件超过 64 MB")
  const data = view(bytes)
  const endOffset = findEnd(bytes)
  const count = data.getUint16(endOffset + 10, true)
  if (count > MAX_FILES) throw new Error(`皮肤包含过多文件（${count}）`)
  let offset = data.getUint32(endOffset + 16, true)
  let total = 0

  // 仅在确实遇到 0xFFFFFFFF 未压缩大小时延迟扫描本地文件头，避免正常包多扫一遍。
  let locals: Map<string, number> | undefined
  const getLocals = () => {
    if (!locals) {
      locals = new Map<string, number>()
      for (let local = 0; local + 30 <= bytes.length && data.getUint32(local, true) === LOCAL_SIGNATURE;) {
        const flags = data.getUint16(local + 6, true)
        const nameLen = data.getUint16(local + 26, true)
        const extraLen = data.getUint16(local + 28, true)
        const compSize = data.getUint32(local + 18, true)
        if (local + 30 + nameLen > bytes.length) break
        locals.set(decodeZipName(bytes.subarray(local + 30, local + 30 + nameLen), flags), local)
        if (compSize === 0xFFFFFFFF) break
        local += 30 + nameLen + extraLen + compSize
      }
    }
    return locals
  }

  for (let index = 0; index < count; index++) {
    if (offset + 46 > endOffset || data.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error("无效的 ZIP 中央目录")
    }
    const flags = data.getUint16(offset + 8, true)
    const nameLength = data.getUint16(offset + 28, true)
    const extraLength = data.getUint16(offset + 30, true)
    const commentLength = data.getUint16(offset + 32, true)
    const length = 46 + nameLength + extraLength + commentLength
    if (offset + length > endOffset) throw new Error("无效的 ZIP 中央目录")
    const name = decodeZipName(bytes.subarray(offset + 46, offset + 46 + nameLength), flags)
    if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)

    // 处理 ZIP64：从中央目录读取大小，可能需要从 extra 字段或本地头恢复
    let uncompressedSize = data.getUint32(offset + 24, true)
    if (uncompressedSize === 0xFFFFFFFF && extraLength > 0) {
      let extraOffset = offset + 46 + nameLength
      const extraEnd = extraOffset + extraLength
      while (extraOffset + 4 <= extraEnd) {
        const headerId = data.getUint16(extraOffset, true)
        const headerSize = data.getUint16(extraOffset + 2, true)
        extraOffset += 4
        if (extraOffset + headerSize > extraEnd) break
        // ZIP64 扩展字段标签为 0x0001，包含未压缩大小在第一个 8 字节
        if (headerId === 0x0001 && headerSize >= 8) {
          const low = data.getUint32(extraOffset, true)
          const high = data.getUint32(extraOffset + 4, true)
          if (high !== 0) throw new Error("皮肤解压后超过 256 MB")
          uncompressedSize = low
          break
        }
        extraOffset += headerSize
      }
    }

    // 如果中央目录仍为 0xFFFFFFFF，从本地文件头恢复（防解包工具情况）
    if (uncompressedSize === 0xFFFFFFFF) {
      const localOffset = getLocals().get(name)
      if (localOffset !== undefined && localOffset + 26 <= bytes.length) {
        uncompressedSize = data.getUint32(localOffset + 22, true)
      }
      if (uncompressedSize === 0xFFFFFFFF) {
        throw new Error("皮肤解压后超过 256 MB")
      }
    }

    total += uncompressedSize
    if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
    offset += length
  }
}

/**
 * 部分“加密”打包工具会给每个条目都打上“数据描述符”标志（bit 3），实际却把大小写在本地文件头里、
 * 数据后面也没有描述符。fflate 的流式 Unzip 看到这个标志就忽略头里的大小，把下一个文件头前的
 * 12 字节当描述符吃掉，每个文件都少了结尾 12 字节（音效因此损坏、转换后没声音）。
 * 这里顺序扫本地文件头，只给“数据后面紧跟下一个 PK 头”的条目清掉这个标志，返回修正后的副本。
 */
function clearMissingDataDescriptorFlags(bytes: Uint8Array): Uint8Array {
  const data = view(bytes)
  const repairs: number[] = []
  let offset = 0
  while (offset + 30 <= bytes.length && data.getUint32(offset, true) === LOCAL_SIGNATURE) {
    const compressedSize = data.getUint32(offset + 18, true)
    const end = offset + 30 + data.getUint16(offset + 26, true) + data.getUint16(offset + 28, true) + compressedSize
    if (end + 4 > bytes.length) break
    const next = data.getUint32(end, true)
    if (next !== LOCAL_SIGNATURE && next !== CENTRAL_SIGNATURE) break
    if (data.getUint16(offset + 6, true) & 8 && compressedSize) repairs.push(offset + 6)
    offset = end
  }
  if (!repairs.length) return bytes
  const repaired = bytes.slice()
  const repairedView = view(repaired)
  for (const flagOffset of repairs) repairedView.setUint16(flagOffset, repairedView.getUint16(flagOffset, true) & ~8, true)
  return repaired
}

async function unzipWithProgress(
  input: Uint8Array,
  onProgress?: (value: number) => void,
): Promise<Record<string, Uint8Array>> {
  const bytes = clearMissingDataDescriptorFlags(input)
  const expected = view(bytes).getUint16(findEnd(bytes) + 10, true)
  const files: Record<string, Uint8Array> = {}
  let discovered = 0
  let completed = 0
  let totalUnpacked = 0
  let inputProgress = 0
  let inputDone = false
  let settled = false
  let resolveResult!: (files: Record<string, Uint8Array>) => void
  let rejectResult!: (error: unknown) => void
  const result = new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })
  const fail = (error: unknown) => {
    if (settled) return
    settled = true
    rejectResult(error)
  }
  const finish = () => {
    onProgress?.(inputProgress * 0.7 + (expected ? completed / expected : 1) * 0.3)
    // 以实际读到的条目数为准：EOCD 里的总条目数被写坏时也能正常结束（空包也一样）。
    if (inputDone && completed === discovered && !settled) {
      settled = true
      resolveResult(files)
    }
  }
  const unzipper = new Unzip((file) => {
    if (settled) { file.terminate(); return }
    discovered++
    if (discovered > MAX_FILES) {
      file.terminate()
      fail(new Error(`皮肤包含过多文件（${discovered}）`))
      return
    }
    if (!safePath(file.name)) {
      file.terminate()
      fail(new Error(`皮肤包含不安全路径：${file.name}`))
      return
    }
    const chunks: Uint8Array[] = []
    let length = 0
    file.ondata = (error, chunk, final) => {
      if (settled) return
      if (error) {
        fail(error)
        return
      }
      totalUnpacked += chunk.length
      if (totalUnpacked > MAX_UNPACKED_BYTES) {
        file.terminate()
        fail(new Error("皮肤解压后超过 256 MB"))
        return
      }
      chunks.push(chunk)
      length += chunk.length
      if (!final) return
      const data = new Uint8Array(length)
      let offset = 0
      for (const part of chunks) {
        data.set(part, offset)
        offset += part.length
      }
      files[file.name] = data
      completed++
      finish()
    }
    file.start()
  })
  unzipper.register(UnzipInflate)
  const chunkSize = 256 * 1024
  try {
    for (let offset = 0; offset < bytes.length && !settled; offset += chunkSize) {
      const end = Math.min(bytes.length, offset + chunkSize)
      unzipper.push(bytes.subarray(offset, end), end === bytes.length)
      if (settled) break
      inputProgress = end / bytes.length
      inputDone = end === bytes.length
      finish()
      // 没有进度回调时不需要让出主线程：分段推送只会白白付出 setTimeout 的钳制开销。
      if (!inputDone && onProgress) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  } catch (error) {
    fail(error)
  }
  return result
}

/** 同步解包时限制文件数与解压总大小，防止伪造大小的 deflate bomb 撑爆内存。 */
export function unpackArchiveSync(input: Uint8Array): Record<string, Uint8Array> {
  let parseError: unknown
  try {
    const zip = parseZip(input)
    if (zip.entries.length > MAX_FILES) throw new Error(`皮肤包含过多文件（${zip.entries.length}）`)
    const files: Record<string, Uint8Array> = {}
    let total = 0
    for (const entry of zip.entries) {
      if (!safePath(entry.name)) throw new Error(`皮肤包含不安全路径：${entry.name}`)
      if (entry.method !== 0 && entry.method !== 8) throw new Error("unsupported")
      if (entry.local.byteLength < 30) throw new Error("incomplete")
      const header = view(entry.local)
      const central = view(entry.central)
      const start = 30 + header.getUint16(26, true) + header.getUint16(28, true)
      const end = entry.compressedSize > 0
        ? start + entry.compressedSize
        : (entry.method === 0 && entry.uncompressedSize === 0 ? start : entry.local.length)
      if (start > entry.local.length || end > entry.local.length) throw new Error("incomplete")
      const slice = entry.local.subarray(start, end)
      const remaining = MAX_UNPACKED_BYTES - total
      let data: Uint8Array
      if (entry.method === 0) {
        if (slice.byteLength > remaining) throw new Error("皮肤解压后超过 256 MB")
        data = slice.slice()
      } else if (entry.uncompressedSize > 0 && entry.uncompressedSize <= remaining && entry.uncompressedSize < 0xFFFFFFFF) {
        // 已知合理未压缩大小时直接单次 inflateSync（多留 1 字节以检测超长篡改流），省去流式分片与合并拷贝。
        const out = inflateSync(slice, { out: new Uint8Array(entry.uncompressedSize + 1) })
        data = out.length > entry.uncompressedSize ? inflateBounded(slice, remaining) : out
      } else {
        data = inflateBounded(slice, remaining)
      }
      const hasDescriptor = ((header.getUint16(6, true) | central.getUint16(8, true)) & DATA_DESCRIPTOR_FLAG) !== 0
      const expectedCrc = hasDescriptor
        ? (central.getUint32(16, true) || header.getUint32(14, true))
        : (header.getUint32(14, true) || central.getUint32(16, true))
      if (!(hasDescriptor && expectedCrc === 0) && crc32(data) !== expectedCrc) throw new Error(`皮肤文件校验失败（CRC-32 不符）：${entry.name}`)
      total += data.byteLength
      if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
      files[entry.name] = data
    }
    // EOCD 条目数可能被清零，除最小空包外仍需检查本地文件头。
    if (zip.entries.length || input.length <= 22) return files
  } catch (error) {
    if (error instanceof Error && /^(?:皮肤包含|皮肤解压后超过|皮肤文件校验失败)/.test(error.message)) throw error
    parseError = error
  }
  const bytes = clearMissingDataDescriptorFlags(input)
  const files: Record<string, Uint8Array> = {}
  let discovered = 0
  let totalUnpacked = 0
  let failure: unknown
  const unzipper = new Unzip((file) => {
    if (failure) { file.terminate(); return }
    discovered++
    if (discovered > MAX_FILES) {
      file.terminate()
      failure = new Error(`皮肤包含过多文件（${discovered}）`)
      return
    }
    if (!safePath(file.name)) {
      file.terminate()
      failure = new Error(`皮肤包含不安全路径：${file.name}`)
      return
    }
    const chunks: Uint8Array[] = []
    let length = 0
    file.ondata = (error, chunk, final) => {
      if (failure) return
      if (error) { failure = error; return }
      totalUnpacked += chunk.length
      if (totalUnpacked > MAX_UNPACKED_BYTES) {
        file.terminate()
        failure = new Error("皮肤解压后超过 256 MB")
        return
      }
      chunks.push(chunk)
      length += chunk.length
      if (!final) return
      const data = new Uint8Array(length)
      let pos = 0
      for (const part of chunks) { data.set(part, pos); pos += part.length }
      files[file.name] = data
    }
    file.start()
  })
  unzipper.register(UnzipInflate)
  const step = 64 * 1024
  try {
    for (let offset = 0; offset < bytes.length && !failure; offset += step) {
      const end = Math.min(bytes.length, offset + step)
      unzipper.push(bytes.subarray(offset, end), end === bytes.length)
    }
  } catch (error) {
    if (!failure) failure = error
  }
  if (failure) throw failure
  if (discovered === 0 && parseError !== undefined) throw parseError
  return files
}

/**
 * 只取出包里的一个文件：顺序扫本地文件头，只解压命中的条目。
 * 缩略图只要一张 demo 图，没必要把整包十几 MB 都解出来。
 * 条目大小写在数据描述符里、或压缩方式不常用时会返回 undefined，由调用方退回整包解压。
 */
export function readArchiveEntry(
  bytes: Uint8Array,
  match: (name: string) => boolean,
): { name: string; data: Uint8Array } | undefined {
  const data = view(bytes)
  let offset = 0
  while (offset + 30 <= bytes.length && data.getUint32(offset, true) === LOCAL_SIGNATURE) {
    const flags = data.getUint16(offset + 6, true)
    if (flags & 8) return
    const method = data.getUint16(offset + 8, true)
    const compressedSize = data.getUint32(offset + 18, true)
    const uncompressedSize = data.getUint32(offset + 22, true)
    const nameLength = data.getUint16(offset + 26, true)
    const extraLength = data.getUint16(offset + 28, true)
    if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF || compressedSize > MAX_ARCHIVE_BYTES || uncompressedSize > MAX_UNPACKED_BYTES) return
    const start = offset + 30 + nameLength + extraLength
    const end = start + compressedSize
    if (end > bytes.length) return
    const name = decodeZipName(bytes.subarray(offset + 30, offset + 30 + nameLength), flags)
    if (match(name)) {
      if (method === 0) return { name, data: bytes.slice(start, end) }
      if (method === 8) {
        try {
          return { name, data: inflateBounded(bytes.subarray(start, end), uncompressedSize) }
        } catch {
          return
        }
      }
      return
    }
    offset = end
  }
  return
}

/**
 * 少数第三方“加密”打包工具（如百叶加密）只保证本地文件头正确，中央目录里的压缩方式
 * 会被写成非法值，fflate 的 unzip/unzipSync 依赖中央目录，于是整包解出 0 个文件。
 * 这种情况退回流式解包：它顺序读本地文件头，能把这些皮肤正常读出来。
 */
export async function unpackArchive(
  bytes: Uint8Array,
  onProgress?: (value: number) => void,
): Promise<Record<string, Uint8Array>> {
  const report = onProgress ? (value: number) => onProgress(value * 0.85) : undefined
  try {
    // fflate's async `unzip` inflates big entries in blob workers, which the page CSP blocks
    // without ever calling back; small skins unpack synchronously instead.
    const unpacked = report ? await unzipWithProgress(bytes, report) : unpackArchiveSync(bytes)
    if (Object.keys(unpacked).length) return unpacked
  } catch (error) {
    if (error instanceof Error && /^(?:皮肤包含|皮肤解压后超过|皮肤文件校验失败)/.test(error.message)) throw error
    // 中央目录不可用，交给下面的本地文件头解包。
  }
  return unzipWithProgress(bytes)
}
