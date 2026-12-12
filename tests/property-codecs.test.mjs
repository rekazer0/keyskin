/**
 * Property-based tests for PNG, GIF, AIFF/AIFC/WAV audio codecs, and raster budgets.
 * Covers bug families:
 * - PNG-CODEC-06 (5 commits): 5a09eccb, 6b00938c, 4cb27945, 5fc77137, 17ab459f
 * - GIF-CODEC-07 (3 commits): 5a09eccb, bd32faba, 4cd4ab47
 * - AUDIO-CODEC-08 (10 commits): 5a09eccb, 82495f55, d411e6d6, ac4ca4e8, 8cae4706, e6a2bd99, 3a1110d8, 6b00938c, 344f2852, df2f26c9
 */
import assert from 'node:assert/strict'
import { strToU8, zlibSync } from 'fflate'
import {
  composeAtlasPng,
  compositeImage,
  cropImage,
  decodePng,
  encodePng,
  nineSliceImage,
  placeImage,
  resizeImage,
} from '../src/png-codec.ts'
import { isPng, pngSize } from '../src/png-size.ts'
import { tintImage, whiteMask } from '../src/ssf/ssf-png.ts'
import { decodeGifRgbaFrames, encodeAnimatedGif } from '../src/gif-encode.ts'
import { decodeAiffPcm, soundAsWav } from '../src/sounds.ts'
import { decodeWav } from '../src/wav.ts'
import { designPixelBudget, maxProjectPixels } from '../src/raster-budget.ts'
import { crc32 } from '../src/zip-write.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const PNG_CODEC_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '6b00938ce2b6193fc9cdefc1159cd98513cd2870',
  '4cb27945d9d4948333192bd0059138b1fc323270',
  '5fc77137d00b313fa78f1fc9ca3d14d654322026',
  '17ab459f126e1041b233e81a3661d24d260777c2',
]

const GIF_CODEC_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'bd32faba8365f4d566d9aca61bb94a5e63789b40',
  '4cd4ab470309115411c78bf13d66a686bf531ebf',
]

const AUDIO_CODEC_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '82495f5570556231c6ee4c541f37f315a853eca9',
  'd411e6d662092b4db30ddc85f2e575f37c15119c',
  'ac4ca4e8565112ee8ce99d477da98e78843f368d',
  '8cae47067d3b1b81799622169b7dcbc1d61510c5',
  'e6a2bd993c6d3112f0a9d93d26615d04e89d5614',
  '3a1110d896b4cd3c25ba823f217fefede9456d68',
  '6b00938ce2b6193fc9cdefc1159cd98513cd2870',
  '344f28526f17974b384c2432d8e2cf051aca51ac',
  'df2f26c9b4bdde29aaaf2621dc22f964c0924036',
]

function makePngChunk(type, body) {
  const out = new Uint8Array(12 + body.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(body, 8)
  dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)))
  return out
}

function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

// ---------------------------------------------------------------------------
// PNG-CODEC-06: Validation, Inflate-Bomb Guard, Round-Trip & Image Ops
// ---------------------------------------------------------------------------

propertyTest(
  'encodePng -> decodePng is pixel-for-pixel lossless for indexed (<=256 colors) and truecolor (>256) images',
  fc.oneOf(
    fc.rgbaImage({ minWidth: 1, maxWidth: 16, minHeight: 1, maxHeight: 16 }),
    fc.record({ width: fc.integer(17, 20), height: fc.integer(17, 20), seed: fc.integer(0, 0xffff) }).map(({ width, height, seed }) => {
      const rgba = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        const v = (i * 2654435761 + seed) >>> 0
        rgba[i * 4] = v & 255
        rgba[i * 4 + 1] = (v >>> 8) & 255
        rgba[i * 4 + 2] = (v >>> 16) & 255
        rgba[i * 4 + 3] = (v >>> 24) & 255
      }
      return { width, height, rgba }
    }),
  ),
  ({ width, height, rgba }) => {
    const encoded = encodePng({ width, height, data: rgba })
    assert.equal(isPng(encoded), true)
    assert.deepEqual(pngSize(encoded), [width, height])
    const decoded = decodePng(encoded)
    assert.equal(decoded.width, width)
    assert.equal(decoded.height, height)
    assert.deepEqual(decoded.data, rgba)
  },
  { runs: 60, sync: true, family: 'PNG-CODEC-06', commits: PNG_CODEC_COMMITS },
)

propertyTest(
  'decodePng rejects truncated IHDR, illegal colorType/bitDepth/interlace, and PNG inflate-bombs',
  fc.record({
    mode: fc.constantFrom('trunc-ihdr', 'bad-color-depth', 'bad-interlace', 'inflate-bomb', 'zero-dim'),
    colorType: fc.constantFrom(1, 5, 7, 2, 6),
    depth: fc.constantFrom(0, 3, 5, 32),
    interlace: fc.constantFrom(2, 3, 255),
  }),
  ({ mode, colorType, depth, interlace }) => {
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    if (mode === 'trunc-ihdr') {
      const bad = concatBytes([sig, makePngChunk('IHDR', new Uint8Array(8)), makePngChunk('IEND', new Uint8Array())])
      assert.throws(() => decodePng(bad))
      return
    }
    const ihdr = new Uint8Array(13)
    const dv = new DataView(ihdr.buffer)
    dv.setUint32(0, mode === 'zero-dim' ? 0 : 2)
    dv.setUint32(4, 2)
    ihdr[8] = mode === 'bad-color-depth' ? depth : 8
    ihdr[9] = mode === 'bad-color-depth' ? colorType : 6
    ihdr[12] = mode === 'bad-interlace' ? interlace : 0
    const rawPayload = mode === 'inflate-bomb' ? new Uint8Array(4096) : new Uint8Array(18)
    const bad = concatBytes([sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', zlibSync(rawPayload)), makePngChunk('IEND', new Uint8Array())])
    assert.throws(() => decodePng(bad))
  },
  { runs: 40, sync: true, family: 'PNG-CODEC-06', commits: PNG_CODEC_COMMITS },
)

propertyTest(
  'placeImage/cropImage, resizeImage, compositeImage, nineSliceImage, composeAtlasPng, tintImage & whiteMask preserve bounds and invariants',
  fc.record({
    img: fc.rgbaImage({ minWidth: 2, maxWidth: 10, minHeight: 2, maxHeight: 10 }),
    dstW: fc.integer(1, 16),
    dstH: fc.integer(1, 16),
    argb: fc.color({ format: 'hex8' }).map((c) => c.slice(1)),
  }),
  ({ img, dstW, dstH, argb }) => {
    const src = { width: img.width, height: img.height, data: img.rgba }
    const placed = placeImage(src, img.width + 4, img.height + 4, 2, 2)
    assert.deepEqual(cropImage(placed, 2, 2, img.width, img.height).data, img.rgba)

    const resized = resizeImage(src, dstW, dstH)
    assert.equal(resized.data.length, dstW * dstH * 4)

    const empty = { width: img.width, height: img.height, data: new Uint8Array(img.rgba.length) }
    assert.equal(compositeImage(empty, src).data.length, img.rgba.length)

    const sliced = nineSliceImage(src, [0, 0, img.width, img.height], [0, 0, img.width, img.height], dstW, dstH)
    assert.equal(sliced.data.length, dstW * dstH * 4)

    const atlasPng = composeAtlasPng(img.width + 2, img.height + 2, [{ png: encodePng(src), x: 1, y: 1 }])
    assert.deepEqual(cropImage(decodePng(atlasPng), 1, 1, img.width, img.height).data, img.rgba)

    const tinted = tintImage(src, argb)
    assert.equal(tinted.data.length, img.rgba.length)
    const masked = whiteMask(src)
    assert.equal(masked.data.length, img.rgba.length)
  },
  { runs: 50, sync: true, family: 'PNG-CODEC-06', commits: PNG_CODEC_COMMITS },
)

// ---------------------------------------------------------------------------
// GIF-CODEC-07: Quantization, Delay Clamping & Transparent Palette Guard
// ---------------------------------------------------------------------------

propertyTest(
  'encodeAnimatedGif clamps extreme delays to [20ms, 655350ms], handles fully transparent frames (colorCount===0) and >300 colors',
  fc.record({
    width: fc.integer(2, 20),
    height: fc.integer(2, 20),
    mode: fc.constantFrom('all-transparent', 'high-color', 'mixed-alpha'),
    delayMs: fc.oneOf(
      fc.constantFrom(-100, 0, 1, 19, 20, 100, 655350, 9999999),
      fc.integer(20, 500),
    ),
    ditherAlpha: fc.boolean(),
  }),
  ({ width, height, mode, delayMs, ditherAlpha }) => {
    const data = new Uint8Array(width * height * 4)
    if (mode === 'high-color') {
      for (let i = 0; i < width * height; i++) {
        data[i * 4] = (i * 19) & 255
        data[i * 4 + 1] = (i * 53) & 255
        data[i * 4 + 2] = (i * 97) & 255
        data[i * 4 + 3] = 255
      }
    } else if (mode === 'mixed-alpha') {
      for (let i = 0; i < width * height; i++) {
        data[i * 4] = 200
        data[i * 4 + 1] = 100
        data[i * 4 + 2] = 50
        data[i * 4 + 3] = i % 2 === 0 ? 0 : 255
      }
    }
    const gif = encodeAnimatedGif([{ image: { width, height, data }, delayMs }], { loop: 0, ditherAlpha })
    assert.equal(String.fromCharCode(...gif.subarray(0, 6)), 'GIF89a')
    assert.equal(gif[gif.length - 1], 0x3b)
    const decoded = decodeGifRgbaFrames(gif)
    assert.equal(decoded.length, 1)
    assert.equal(decoded[0].image.width, width)
    assert.equal(decoded[0].image.height, height)
    assert.ok(decoded[0].delayMs >= 20 && decoded[0].delayMs <= 655350)
    if (mode === 'all-transparent') {
      for (let i = 3; i < decoded[0].image.data.length; i += 4) {
        assert.equal(decoded[0].image.data[i], 0)
      }
    }
  },
  { runs: 50, sync: true, family: 'GIF-CODEC-07', commits: GIF_CODEC_COMMITS },
)

// ---------------------------------------------------------------------------
// AUDIO-CODEC-08: AIFF/AIFC/WAV Decoding, Watermark Tolerance & Clamping
// ---------------------------------------------------------------------------

function encodeExtended80(sampleRate) {
  const out = new Uint8Array(10)
  const exp = Math.floor(Math.log2(sampleRate))
  const biasExp = exp + 16383
  out[0] = (biasExp >> 8) & 0x7f
  out[1] = biasExp & 0xff
  const norm = sampleRate / Math.pow(2, exp)
  const mantissa = BigInt(Math.round(norm * Math.pow(2, 63)))
  const dv = new DataView(out.buffer)
  dv.setUint32(2, Number((mantissa >> 32n) & 0xffffffffn))
  dv.setUint32(6, Number(mantissa & 0xffffffffn))
  return out
}

function buildAiff({ channels, sampleRate, bits, compression, samples, trailingWatermark }) {
  const isAifc = compression !== 'NONE'
  const bps = bits / 8
  const frames = samples.length / channels
  const commSize = isAifc ? 22 : 18
  const commBody = new Uint8Array(commSize)
  const cv = new DataView(commBody.buffer)
  cv.setUint16(0, channels)
  cv.setUint32(2, frames)
  cv.setUint16(6, bits)
  commBody.set(encodeExtended80(sampleRate), 8)
  if (isAifc) commBody.set(strToU8(compression), 18)

  const ssndBody = new Uint8Array(8 + samples.length * bps)
  const sv = new DataView(ssndBody.buffer)
  const le = compression === 'sowt'
  const isFloat = compression === 'fl32' || compression === 'fl64'
  for (let i = 0; i < samples.length; i++) {
    const off = 8 + i * bps
    const s = samples[i]
    if (isFloat) {
      if (bits === 32) sv.setFloat32(off, s)
      else sv.setFloat64(off, s)
    } else if (bits === 8) {
      sv.setInt8(off, Math.max(-128, Math.min(127, Math.round(s * 127))))
    } else if (bits === 16) {
      sv.setInt16(off, Math.max(-32768, Math.min(32767, Math.round(s * 32767))), le)
    } else if (bits === 24) {
      const v = Math.max(-8388608, Math.min(8388607, Math.round(s * 8388607)))
      if (le) {
        ssndBody[off] = v & 0xff; ssndBody[off + 1] = (v >> 8) & 0xff; ssndBody[off + 2] = (v >> 16) & 0xff
      } else {
        ssndBody[off] = (v >> 16) & 0xff; ssndBody[off + 1] = (v >> 8) & 0xff; ssndBody[off + 2] = v & 0xff
      }
    } else {
      sv.setInt32(off, Math.max(-2147483648, Math.min(2147483647, Math.round(s * 2147483647))), le)
    }
  }

  const makeChunk = (id, body) => {
    const pad = body.length & 1
    const c = new Uint8Array(8 + body.length + pad)
    c.set(strToU8(id), 0)
    new DataView(c.buffer).setUint32(4, body.length)
    c.set(body, 8)
    return c
  }
  const chunks = concatBytes([makeChunk('COMM', commBody), makeChunk('SSND', ssndBody)])
  const form = new Uint8Array(12 + chunks.length)
  form.set(strToU8('FORM'), 0)
  new DataView(form.buffer).setUint32(4, 4 + chunks.length)
  form.set(strToU8(isAifc ? 'AIFC' : 'AIFF'), 8)
  form.set(chunks, 12)
  return trailingWatermark ? concatBytes([form, trailingWatermark]) : form
}

propertyTest(
  'decodeAiffPcm decodes 8/16/24/32 PCM, sowt, fl32, fl64 ignoring trailing watermarks, clamps to [-1,1], and soundAsWav -> decodeWav round-trips',
  fc.record({
    spec: fc.constantFrom(
      { bits: 8, compression: 'NONE', tol: 0.02 },
      { bits: 16, compression: 'NONE', tol: 0.001 },
      { bits: 16, compression: 'sowt', tol: 0.001 },
      { bits: 24, compression: 'NONE', tol: 0.001 },
      { bits: 32, compression: 'NONE', tol: 0.001 },
      { bits: 32, compression: 'fl32', tol: 0.001 },
      { bits: 64, compression: 'fl64', tol: 0.001 },
    ),
    channels: fc.integer(1, 2),
    sampleRate: fc.constantFrom(8000, 16000, 22050, 44100, 48000),
    frames: fc.integer(2, 16),
    watermark: fc.constantFrom(
      undefined,
      strToU8('JSONMETA{"author":"test","size":99999999}'),
      new Uint8Array([0x4a, 0x53, 0x4f, 0x4e, 0x7f, 0xff, 0xff, 0xff, 1, 2, 3]),
    ),
    overshoot: fc.boolean(),
  }),
  async ({ spec, channels, sampleRate, frames, watermark, overshoot }) => {
    const samples = []
    for (let i = 0; i < frames * channels; i++) {
      const base = Math.sin(i * 0.4) * (overshoot && (spec.compression === 'fl32' || spec.compression === 'fl64') ? 1.5 : 0.85)
      samples.push(base)
    }
    const aiff = buildAiff({ channels, sampleRate, bits: spec.bits, compression: spec.compression, samples, trailingWatermark: watermark })
    const decoded = decodeAiffPcm(aiff)
    assert.equal(decoded.channelData.length, channels)
    assert.equal(decoded.samplesDecoded, frames)
    assert.ok(Math.abs(decoded.sampleRate - sampleRate) <= 1)
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < channels; c++) {
        const v = decoded.channelData[c][f]
        assert.ok(Number.isFinite(v) && v >= -1 && v <= 1)
        const expected = Math.max(-1, Math.min(1, samples[f * channels + c]))
        assert.ok(Math.abs(v - expected) <= spec.tol)
      }
    }
    // Round-trip through soundAsWav -> decodeWav
    const wav = await soundAsWav(aiff)
    const wavDecoded = decodeWav(wav)
    assert.equal(wavDecoded.channelData.length, channels)
    assert.equal(wavDecoded.samplesDecoded, frames)
    assert.equal(wavDecoded.sampleRate, Math.round(decoded.sampleRate))
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < channels; c++) {
        assert.ok(Math.abs(wavDecoded.channelData[c][f] - decoded.channelData[c][f]) <= 1 / 32767 + 1e-4)
      }
    }
  },
  { runs: 45, family: 'AUDIO-CODEC-08', commits: AUDIO_CODEC_COMMITS },
)

propertyTest(
  'decodeAiffPcm and decodeWav reject crafted malicious headers (bad channels, NaN floats, OOM frames, garbage bytes)',
  fc.oneOf(
    fc.constant('bad-channels'),
    fc.constant('nan-float'),
    fc.constant('bad-data-offset'),
    fc.bytes({ minLength: 0, maxLength: 48 }),
  ),
  (kind) => {
    if (kind instanceof Uint8Array) {
      assert.throws(() => decodeAiffPcm(kind))
      assert.throws(() => decodeWav(kind))
      return
    }
    if (kind === 'bad-channels') {
      const bad = buildAiff({ channels: 9, sampleRate: 44100, bits: 16, compression: 'NONE', samples: new Array(9).fill(0) })
      assert.throws(() => decodeAiffPcm(bad))
    } else if (kind === 'nan-float') {
      const bad = buildAiff({ channels: 1, sampleRate: 44100, bits: 32, compression: 'fl32', samples: [NaN, 0.5] })
      assert.throws(() => decodeAiffPcm(bad))
    } else if (kind === 'bad-data-offset') {
      const aiff = buildAiff({ channels: 1, sampleRate: 44100, bits: 16, compression: 'NONE', samples: [0, 0] })
      const ssndIdx = aiff.indexOf(0x53) // 'S' in SSND
      new DataView(aiff.buffer).setUint32(ssndIdx + 8, 9999)
      assert.throws(() => decodeAiffPcm(aiff))
    }
  },
  { runs: 40, sync: true, family: 'AUDIO-CODEC-08', commits: AUDIO_CODEC_COMMITS },
)

propertyTest(
  'designPixelBudget permits cumulative allocations up to maxProjectPixels and throws once exceeded',
  fc.array(fc.integer(0, 10_000_000), { minLength: 1, maxLength: 10 }),
  (chunks) => {
    const charge = designPixelBudget()
    let sum = 0
    for (const n of chunks) {
      sum += n
      if (sum <= maxProjectPixels) charge(n)
      else { assert.throws(() => charge(n)); break }
    }
  },
  { runs: 60, sync: true },
)
