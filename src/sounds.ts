import { decodeWav } from "./wav.ts"
import { isSoundPath, soundMimeType, soundResourcePaths, soundPathForFilename, soundStyleForKey, soundFilenameForKey, SOUND_ACCEPT } from "./sound-paths.ts"

export { SOUND_ACCEPT, isSoundPath, soundMimeType, soundResourcePaths, soundPathForFilename, soundStyleForKey, soundFilenameForKey }

type DecodedSound = {
  channelData: Float32Array[]
  samplesDecoded: number
  sampleRate: number
}

export function decodeAiffPcm(bytes: Uint8Array): DecodedSound {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (offset: number, length: number) => new TextDecoder("ascii").decode(bytes.subarray(offset, offset + length))
  if (bytes.length < 12 || text(0, 4) !== "FORM" || !/^AIF[FC]$/.test(text(8, 4))) {
    throw new Error("不是有效的 AIFF 文件")
  }
  let channels = 0
  let frames = 0
  let bits = 0
  let sampleRate = 0
  let littleEndian = false
  let float = false
  let soundOffset = -1
  let soundLength = 0
  // Watermark tools append data (e.g. a "JSONMETA" block) after the FORM; stop at the declared end.
  const formEnd = Math.min(bytes.length, 8 + view.getUint32(4))
  for (let offset = 12; offset + 8 <= formEnd;) {
    const id = text(offset, 4)
    const size = view.getUint32(offset + 4)
    const start = offset + 8
    if (start + size > bytes.length) throw new Error("AIFF 数据块不完整")
    if (id === "COMM" && size >= 18) {
      channels = view.getUint16(start)
      frames = view.getUint32(start + 2)
      bits = view.getUint16(start + 6)
      // 80-bit extended sample rate: bit 15 of the exponent word is the sign. Negative rates are invalid.
      if ((bytes[start + 8] & 0x80) !== 0) throw new Error("AIFF 缺少可播放的 PCM 数据")
      const exponent = ((bytes[start + 8] & 0x7f) << 8) | bytes[start + 9]
      const mantissa = view.getUint32(start + 10) * 2 ** 32 + view.getUint32(start + 14)
      sampleRate = mantissa * 2 ** (exponent - 16383 - 63)
      const compression = size >= 22 ? text(start + 18, 4) : "NONE"
      // Float AIFC (fl32/fl64) is what macOS tools such as afconvert write by default.
      float = /^fl(?:32|64)$/i.test(compression)
      if (float) bits = compression.endsWith("32") ? 32 : 64
      else if (compression !== "NONE" && compression !== "sowt") throw new Error(`不支持的 AIFC 编码：${compression}`)
      littleEndian = compression === "sowt"
    } else if (id === "SSND" && size >= 8) {
      const dataOffset = view.getUint32(start)
      if (dataOffset > size - 8) throw new Error("AIFF 音频偏移无效")
      soundOffset = start + 8 + dataOffset
      soundLength = size - 8 - dataOffset
    }
    offset = start + size + (size & 1)
  }
  if (!(channels > 0 && channels <= 8) || !frames || !Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > 384000 || soundOffset < 0 || soundLength <= 0 || ![8, 16, 24, 32].includes(bits) && !(float && bits === 64)) {
    throw new Error("AIFF 缺少可播放的 PCM 数据")
  }
  const bytesPerSample = bits / 8
  const samplesDecoded = Math.min(frames, Math.floor(soundLength / (channels * bytesPerSample)))
  if (samplesDecoded <= 0) throw new Error("AIFF 缺少可播放的 PCM 数据")
  if (samplesDecoded * channels * 4 > 256 * 1024 * 1024) throw new Error("AIFF 解码后超过 256 MB")
  const channelData = Array.from({ length: channels }, () => new Float32Array(samplesDecoded))
  for (let frame = 0; frame < samplesDecoded; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const offset = soundOffset + (frame * channels + channel) * bytesPerSample
      let sample: number
      if (float) sample = bits === 32 ? view.getFloat32(offset) : view.getFloat64(offset)
      else if (bits === 8) sample = view.getInt8(offset) / 128
      else if (bits === 16) sample = view.getInt16(offset, littleEndian) / 32768
      else if (bits === 24) {
        const value = littleEndian
          ? bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16
          : bytes[offset] << 16 | bytes[offset + 1] << 8 | bytes[offset + 2]
        sample = ((value & 0x800000) ? value | 0xff000000 : value) / 8388608
      } else sample = view.getInt32(offset, littleEndian) / 2147483648
      if (!Number.isFinite(sample)) throw new Error("AIFF 包含无效采样值")
      channelData[channel][frame] = Math.max(-1, Math.min(1, sample))
    }
  }
  return { channelData, samplesDecoded, sampleRate }
}

function writeAscii(bytes: Uint8Array, offset: number, value: string): void {
  for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index)
}

function writePcm16(view: DataView, offset: number, sound: DecodedSound, littleEndian: boolean): void {
  const channels = sound.channelData.length
  for (let frame = 0; frame < sound.samplesDecoded; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = Math.max(-1, Math.min(1, sound.channelData[channel][frame] ?? 0))
      // Scale by 32768 (the decode divisor), not 32767, so PCM16 → float → PCM16 is lossless.
      let pcm = Math.round(sample * 0x8000)
      if (pcm > 0x7fff) pcm = 0x7fff
      else if (pcm < -0x8000) pcm = -0x8000
      view.setInt16(offset, pcm, littleEndian)
      offset += 2
    }
  }
}

function encodeAiffPcm16(sound: DecodedSound): Uint8Array {
  const channels = sound.channelData.length
  const frames = sound.samplesDecoded
  const dataLength = frames * channels * 2
  const bytes = new Uint8Array(54 + dataLength)
  const view = new DataView(bytes.buffer)
  writeAscii(bytes, 0, "FORM")
  view.setUint32(4, bytes.length - 8)
  writeAscii(bytes, 8, "AIFF")
  writeAscii(bytes, 12, "COMM")
  view.setUint32(16, 18)
  view.setUint16(20, channels)
  view.setUint32(22, frames)
  view.setUint16(26, 16)
  // Sample rate as an 80-bit IEEE 754 extended float.
  const rate = Math.round(sound.sampleRate)
  const exponent = Math.floor(Math.log2(rate))
  view.setUint16(28, 16383 + exponent)
  const mantissa = rate * 2 ** (63 - exponent)
  view.setUint32(30, Math.floor(mantissa / 2 ** 32))
  view.setUint32(34, mantissa % 2 ** 32)
  writeAscii(bytes, 38, "SSND")
  view.setUint32(42, 8 + dataLength)
  writePcm16(view, 54, sound, false)
  return bytes
}

function encodeWavPcm16(sound: DecodedSound): Uint8Array {
  const channels = sound.channelData.length
  const dataLength = sound.samplesDecoded * channels * 2
  const bytes = new Uint8Array(44 + dataLength)
  const view = new DataView(bytes.buffer)
  const rate = Math.round(sound.sampleRate)
  writeAscii(bytes, 0, "RIFF")
  view.setUint32(4, bytes.length - 8, true)
  writeAscii(bytes, 8, "WAVE")
  writeAscii(bytes, 12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  writeAscii(bytes, 36, "data")
  view.setUint32(40, dataLength, true)
  writePcm16(view, 44, sound, true)
  return bytes
}

async function decodeOggVorbis(bytes: Uint8Array): Promise<DecodedSound> {
  const { OggVorbisDecoder } = await import("@wasm-audio-decoders/ogg-vorbis")
  const decoder = new OggVorbisDecoder()
  await decoder.ready
  try {
    const decoded = await decoder.decodeFile(bytes)
    if (!decoded.samplesDecoded || !decoded.channelData.length) throw new Error("OGG 文件没有可播放的音频")
    return decoded
  } finally {
    decoder.free()
  }
}

async function encodeOggVorbis(sound: DecodedSound): Promise<Uint8Array> {
  const { createEncoder, createOggEncoder } = await import("wasm-media-encoders")
  // In the page, load the bundled .wasm file: the library's embedded data: URL is blocked by the CSP (connect-src).
  const encoder = typeof document === "undefined"
    ? await createOggEncoder()
    : await createEncoder("audio/ogg", (await import("wasm-media-encoders/wasm/ogg?url")).default)
  const channels = sound.channelData.slice(0, 2)
  encoder.configure({ channels: channels.length as 1 | 2, sampleRate: sound.sampleRate, vbrQuality: 5 })
  const chunks: Uint8Array[] = []
  const block = 4096
  for (let start = 0; start < sound.samplesDecoded; start += block) {
    const end = Math.min(sound.samplesDecoded, start + block)
    // encode() returns a view into WASM memory that the next call overwrites.
    chunks.push(encoder.encode(channels.map((channel) => channel.subarray(start, end))).slice())
  }
  chunks.push(encoder.finalize().slice())
  const output = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.length
  }
  return output
}

export async function decodeSound(bytes: Uint8Array): Promise<DecodedSound> {
  const head = new TextDecoder("ascii").decode(bytes.subarray(0, 4))
  if (head === "FORM") return decodeAiffPcm(bytes)
  if (head === "OggS") return decodeOggVorbis(bytes)
  if (head === "RIFF") return decodeWav(bytes)
  if (head.startsWith("ID3") || bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    if (typeof AudioContext === "undefined") throw new Error("当前环境不支持 MP3 解码")
    const context = new AudioContext()
    try {
      const decoded = await context.decodeAudioData(new Uint8Array(bytes).buffer)
      if (!decoded.length || !decoded.numberOfChannels) throw new Error("MP3 文件没有可播放的音频")
      return {
        channelData: Array.from({ length: decoded.numberOfChannels }, (_, channel) => decoded.getChannelData(channel)),
        samplesDecoded: decoded.length,
        sampleRate: decoded.sampleRate,
      }
    } finally {
      await context.close()
    }
  }
  throw new Error("不支持的音频编码")
}

/** A key sound as 16-bit PCM WAV, the format Sogou skins use; WAV input is returned unchanged. */
export async function soundAsWav(bytes: Uint8Array): Promise<Uint8Array> {
  if (new TextDecoder("ascii").decode(bytes.subarray(0, 4)) === "RIFF") return bytes
  return encodeWavPcm16(await decodeSound(bytes))
}

/** Baidu skins use AIFF on iOS and Ogg Vorbis on Android; retain originals while adding native copies. */
const NATIVE_SOUND_EXTENSION = { bdi: "aiff", bds: "ogg" } as const

/** WAV/MP3 sources also need the target platform's native encoding. */
function soundNeedsTranscode(path: string, format: "bdi" | "bds"): boolean {
  return format === "bdi" ? /\.(?:ogg|wav|mp3)$/i.test(path) : /\.(?:aiff?|caf|wav|mp3)$/i.test(path)
}

/**
 * Rewrites every PRESS/PANEL_SHOW/PANEL_HIDE_SOUND_PATH in each theme's default.css (light and dark each have their own)
 * that needs a native copy: Ogg/WAV/MP3 → AIFF for BDI, AIFF/CAF/WAV/MP3 → Ogg for BDS.
 * A same-named file in the target format next to that css is used as is; otherwise the referenced
 * file is transcoded, and a sound the decoder cannot read is reported in `warnings`.
 * Original files are kept, matching official packages that bundle both formats.
 */
export async function adaptPackageSounds(
  files: Map<string, Uint8Array>,
  format: "bdi" | "bds",
): Promise<{ converted: number; warnings: string[] }> {
  const extension = NATIVE_SOUND_EXTENSION[format]
  const warnings: string[] = []
  const transcoded = new Map<string, string | undefined>()
  const lowerNames = new Map([...files.keys()].map((path) => [path.toLowerCase(), path]))
  const find = (path: string) => lowerNames.get(path.toLowerCase())
  let converted = 0

  const nativeFile = async (directories: string[], filename: string): Promise<string | undefined> => {
    const stem = filename.replace(/\.[^.]+$/, "")
    const alternatives = format === "bdi" ? [`${stem}.aiff`, `${stem}.aif`] : [`${stem}.ogg`]
    const source = directories.map((directory) => find(`${directory}${filename}`)).find(Boolean)
    const siblingDirectories = source ? [source.slice(0, source.lastIndexOf("/") + 1)] : directories
    for (const directory of siblingDirectories) {
      for (const name of alternatives) {
        const existing = find(`${directory}${name}`)
        if (existing) return existing
      }
    }
    if (!source) {
      warnings.push(`${directories[0]}${filename} 不存在，无法生成 ${extension.toUpperCase()}`)
      return
    }
    if (!transcoded.has(source)) {
      const target = source.replace(/\.[^./]+$/, `.${extension}`)
      try {
        const decoded = await decodeSound(files.get(source)!)
        files.set(target, format === "bdi" ? encodeAiffPcm16(decoded) : await encodeOggVorbis(decoded))
        lowerNames.set(target.toLowerCase(), target)
        converted++
        transcoded.set(source, target)
      } catch (error) {
        warnings.push(`${source} 无法转换为 ${extension.toUpperCase()}：${error instanceof Error ? error.message : String(error)}`)
        transcoded.set(source, undefined)
      }
    }
    return transcoded.get(source)
  }

  for (const [path, bytes] of [...files]) {
    if (!/\.css$/i.test(path)) continue
    let text: string
    try {
      // Keep the BOM and leave non-UTF-8 (e.g. GBK) files untouched rather than re-encoding them.
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      continue
    }
    // Sounds sit next to the css (light/res/) or, for an orientation css (light/port/res/), in the theme's res/.
    const directory = path.slice(0, path.lastIndexOf("/") + 1)
    const directories = [...new Set([directory, directory.replace(/(?:land|port)\/res\/$/, "res/")])]
    let next = ""
    let last = 0
    for (const match of text.matchAll(/^(\s*(?:PRESS|PANEL_SHOW|PANEL_HIDE)_SOUND_PATH\s*=\s*)(.*?)(\s*)$/gim)) {
      const value = match[2].trim()
      const filename = value.split(/[\\/]/).pop() ?? ""
      if (!soundNeedsTranscode(filename, format)) continue
      const target = await nativeFile(directories, filename)
      if (!target) continue
      next += text.slice(last, match.index) + match[1] + value.slice(0, value.length - filename.length) + target.split("/").pop() + match[3]
      last = match.index! + match[0].length
    }
    if (last) files.set(path, new TextEncoder().encode(next + text.slice(last)))
  }
  return { converted, warnings }
}
