// RIFF/WAVE PCM and IEEE float key sounds, decoded without a browser AudioContext.
const FOURCC_RIFF = 0x52494646
const FOURCC_WAVE = 0x57415645
const FOURCC_FMT = 0x666d7420
const FOURCC_DATA = 0x64617461

export function decodeWav(bytes: Uint8Array): { channelData: Float32Array[]; samplesDecoded: number; sampleRate: number } {
  if (bytes.length < 12) throw new Error("不是有效的 WAV 文件")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0) !== FOURCC_RIFF || view.getUint32(8) !== FOURCC_WAVE) throw new Error("不是有效的 WAV 文件")
  const end = 8 + view.getUint32(4, true)
  if (end > bytes.length || end < 12) throw new Error("WAV 数据不完整")
  let encoding = 0
  let channels = 0
  let sampleRate = 0
  let bits = 0
  let alignment = 0
  let data: Uint8Array | undefined
  for (let offset = 12; offset + 8 <= end;) {
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > end) throw new Error("WAV 数据块不完整")
    const id = view.getUint32(offset)
    if (id === FOURCC_FMT && size >= 16) {
      encoding = view.getUint16(start, true)
      channels = view.getUint16(start + 2, true)
      sampleRate = view.getUint32(start + 4, true)
      alignment = view.getUint16(start + 12, true)
      bits = view.getUint16(start + 14, true)
      if (encoding === 0xfffe && size >= 40) {
        // WAVE_FORMAT_EXTENSIBLE: only PCM / IEEE float with the standard subtype GUID.
        const guid = [...bytes.subarray(start + 26, start + 40)].join(",")
        if (guid !== "0,0,0,0,16,0,128,0,0,170,0,56,155,113") throw new Error("不支持的 WAV 子编码")
        encoding = view.getUint16(start + 24, true)
        if (view.getUint16(start + 18, true) !== bits) throw new Error("不支持的 WAV 有效位深")
      }
    } else if (id === FOURCC_DATA && !data) data = bytes.subarray(start, start + size)
    offset = start + size + (size & 1)
  }
  if (encoding !== 1 && encoding !== 3) throw new Error(`不支持的 WAV 编码：${encoding}`)
  if (!(channels > 0 && channels <= 32 && sampleRate > 0 && sampleRate <= 384000) || !data) throw new Error("WAV 缺少有效音频数据")
  const validBits = encoding === 1
    ? (bits === 8 || bits === 16 || bits === 24 || bits === 32)
    : (bits === 32 || bits === 64)
  if (!validBits || alignment !== channels * bits / 8) throw new Error("不支持的 WAV 位深或帧大小")
  if (!data.length || data.length % alignment) throw new Error("WAV 音频帧不完整")
  const samplesDecoded = data.length / alignment
  if (samplesDecoded * channels * 4 > 256 * 1024 * 1024) throw new Error("WAV 解码后超过 256 MB")
  const channelData = Array.from({ length: channels }, () => new Float32Array(samplesDecoded))
  const pcm = new DataView(data.buffer, data.byteOffset, data.byteLength)

  // Specialize inner loop per (encoding, bits) to avoid per-sample branching.
  if (encoding === 1 && bits === 16) {
    const INV_32768 = 1 / 32768
    if (channels === 1) {
      const ch0 = channelData[0]
      for (let frame = 0, off = 0; frame < samplesDecoded; frame++, off += 2) {
        ch0[frame] = pcm.getInt16(off, true) * INV_32768
      }
    } else if (channels === 2) {
      const ch0 = channelData[0]
      const ch1 = channelData[1]
      for (let frame = 0, off = 0; frame < samplesDecoded; frame++, off += 4) {
        ch0[frame] = pcm.getInt16(off, true) * INV_32768
        ch1[frame] = pcm.getInt16(off + 2, true) * INV_32768
      }
    } else {
      for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
        for (let channel = 0; channel < channels; channel++, off += 2) {
          channelData[channel][frame] = pcm.getInt16(off, true) * INV_32768
        }
      }
    }
  } else if (encoding === 1 && bits === 8) {
    const INV_128 = 1 / 128
    for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
      for (let channel = 0; channel < channels; channel++, off++) {
        channelData[channel][frame] = (data[off] - 128) * INV_128
      }
    }
  } else if (encoding === 1 && bits === 24) {
    const INV_8388608 = 1 / 8388608
    for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
      for (let channel = 0; channel < channels; channel++, off += 3) {
        const s = data[off] | (data[off + 1] << 8) | ((data[off + 2] << 24) >> 8)
        channelData[channel][frame] = s * INV_8388608
      }
    }
  } else if (encoding === 1) {
    const INV_2147483648 = 1 / 2147483648
    for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
      for (let channel = 0; channel < channels; channel++, off += 4) {
        channelData[channel][frame] = pcm.getInt32(off, true) * INV_2147483648
      }
    }
  } else if (bits === 32) {
    for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
      for (let channel = 0; channel < channels; channel++, off += 4) {
        const value = pcm.getFloat32(off, true)
        if (!Number.isFinite(value)) throw new Error("WAV 包含无效采样值")
        channelData[channel][frame] = value < -1 ? -1 : value > 1 ? 1 : value
      }
    }
  } else {
    for (let frame = 0, off = 0; frame < samplesDecoded; frame++) {
      for (let channel = 0; channel < channels; channel++, off += 8) {
        const value = pcm.getFloat64(off, true)
        if (!Number.isFinite(value)) throw new Error("WAV 包含无效采样值")
        channelData[channel][frame] = value < -1 ? -1 : value > 1 ? 1 : value
      }
    }
  }
  return { channelData, samplesDecoded, sampleRate }
}
