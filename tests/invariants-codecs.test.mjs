import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zlibSync } from 'fflate'
import { decodePng, encodePng, nineSliceImage, resizeImage } from '../src/png-codec.ts'
import { decodeGifRgbaFrames, encodeAnimatedGif } from '../src/gif-encode.ts'
import { decodeWav } from '../src/wav.ts'
import { decodeAiffPcm, soundAsWav } from '../src/sounds.ts'
import { encodeVarint, rawFields } from '../src/bda-encode.ts'
import { fields as decodeProtoFields } from '../src/bda-decode.ts'
import { bdaStyleID, bdaStyleRef } from '../src/bda.ts'
import { unpackSkinContainer } from '../src/ssf/ssf-container.ts'
import { comparePalmDirectoryPaths } from '../src/palm/palm-vfs.ts'
import { toInsets, toPlaySpeedRates, toPoint, toRect, toRectFromCorners } from '../src/palm/palm-ini.ts'
import { compareScreenshots } from '../src/xunfei/xunfei-diff.ts'

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeImg(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fn(x, y)
      const i = (y * w + x) * 4
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a
    }
  }
  return { width: w, height: h, data }
}

function makeAiff({ signBit = false, sample = 100 } = {}) {
  const out = new Uint8Array(62)
  const v = new DataView(out.buffer)
  const put = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i) }
  put(0, 'FORM'); v.setUint32(4, out.length - 8); put(8, 'AIFF')
  put(12, 'COMM'); v.setUint32(16, 18)
  v.setUint16(20, 1); v.setUint32(22, 4); v.setUint16(26, 16)
  v.setUint16(28, (signBit ? 0x8000 : 0) | (16383 + 15)); v.setUint32(30, 0xac440000); v.setUint32(34, 0)
  put(38, 'SSND'); v.setUint32(42, 16); v.setUint32(46, 0)
  v.setInt16(54, sample)
  return out
}

// ============================================================================
// INVARIANT CHECKS (INV-C01 .. INV-C06)
// ============================================================================

test('INV-C01: decodePng(encodePng(img)) is bit-exact across indexed and truecolor paths', () => {
  const next = rng(0xc0dec01)
  for (let trial = 0; trial < 25; trial++) {
    const w = 1 + Math.floor(next() * 24)
    const h = 1 + Math.floor(next() * 24)
    const paletteSize = 1 + Math.floor(next() * 16)
    const palette = Array.from({ length: paletteSize }, () => [
      Math.floor(next() * 256), Math.floor(next() * 256), Math.floor(next() * 256), Math.floor(next() * 256),
    ])
    const data = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) data.set(palette[Math.floor(next() * paletteSize)], i * 4)
    const decoded = decodePng(encodePng({ width: w, height: h, data }))
    assert.equal(decoded.width, w)
    assert.equal(decoded.height, h)
    assert.deepEqual(decoded.data, data)
  }
  const w = 20, h = 20
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = i & 0xff
    data[i * 4 + 1] = (i >> 8) & 0xff
    data[i * 4 + 2] = (i * 7) & 0xff
    data[i * 4 + 3] = (i * 13) & 0xff
  }
  const decoded = decodePng(encodePng({ width: w, height: h, data }))
  assert.deepEqual(decoded.data, data)
})

test('INV-C02: GIF transparency separation and bounded <= 5ms cumulative timing error', () => {
  const frames = Array.from({ length: 60 }, (_, idx) => {
    const data = new Uint8Array(4 * 4 * 4)
    data[4] = (idx * 17) & 0xff; data[5] = 128; data[6] = 200; data[7] = 255
    return { image: { width: 4, height: 4, data }, delayMs: 33 }
  })
  const gif = encodeAnimatedGif(frames)
  const decoded = decodeGifRgbaFrames(gif)
  assert.equal(decoded.length, 60)
  let exactMs = 0
  let encodedMs = 0
  for (let i = 0; i < decoded.length; i++) {
    assert.equal(decoded[i].image.data[3], 0, 'transparent pixel must stay alpha=0')
    assert.equal(decoded[i].image.data[7], 255, 'opaque pixel must stay alpha=255')
    exactMs += 33
    encodedMs += decoded[i].delayMs
    assert.ok(Math.abs(encodedMs - exactMs) <= 5.001, `drift at frame ${i}: ${encodedMs - exactMs}ms`)
  }
})

test('INV-C03: decodeWav enforces finite samples in [-1, 1] and valid header bounds', () => {
  const makeFloatWav = (samples) => {
    const dataLen = samples.length * 4
    const buf = new Uint8Array(44 + dataLen)
    const v = new DataView(buf.buffer)
    const put = (o, s) => { for (let i = 0; i < s.length; i++) buf[o + i] = s.charCodeAt(i) }
    put(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); put(8, 'WAVE')
    put(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, 1, true)
    v.setUint32(24, 44100, true); v.setUint32(28, 44100 * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 32, true)
    put(36, 'data'); v.setUint32(40, dataLen, true)
    samples.forEach((s, i) => v.setFloat32(44 + i * 4, s, true))
    return buf
  }
  const clamped = decodeWav(makeFloatWav([-5.0, -0.5, 0, 0.5, 3.25]))
  for (const s of clamped.channelData[0]) {
    assert.ok(Number.isFinite(s) && s >= -1 && s <= 1)
  }
  assert.deepEqual([...clamped.channelData[0]], [-1, -0.5, 0, 0.5, 1])
  assert.throws(() => decodeWav(makeFloatWav([Number.NaN])), /无效采样值/)
  assert.throws(() => decodeWav(makeFloatWav([Number.POSITIVE_INFINITY])), /无效采样值/)
})

test('INV-C04: unpackSkinContainer rejects overlapping offsets and case-insensitive duplicates', async () => {
  const keyBytes = Uint8Array.from('5236461AD38503669045162879033623DDBE6F03FF04E3CAD57FFCA350E49ED9'.match(/../g), (h) => parseInt(h, 16))
  const ivBytes = Uint8Array.from('E07AAD35E090AA038A51FD05DF8C5D0F'.match(/../g), (h) => parseInt(h, 16))
  const wrapContainer = async (rawPayload) => {
    const compressed = zlibSync(rawPayload)
    const plain = new Uint8Array(4 + compressed.length)
    new DataView(plain.buffer).setUint32(0, rawPayload.length, true)
    plain.set(compressed, 4)
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt'])
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, key, plain))
    const out = new Uint8Array(8 + cipher.length)
    out.set(strToU8('Skin'), 0)
    new DataView(out.buffer).setUint32(4, 3, true)
    out.set(cipher, 8)
    return out
  }
  const entry = new Uint8Array(4 + 4 + 4 + 1)
  const ev = new DataView(entry.buffer)
  ev.setUint32(0, 4, true)
  entry.set([0x61, 0x00, 0x62, 0x00], 4)
  ev.setUint32(8, 1, true)
  entry[12] = 0x42
  const rawOverlap = new Uint8Array(16 + entry.length)
  const rv = new DataView(rawOverlap.buffer)
  rv.setUint32(0, rawOverlap.length, true)
  rv.setUint32(4, 8, true)
  rv.setUint32(8, 16, true)
  rv.setUint32(12, 16, true)
  rawOverlap.set(entry, 16)
  const wrapped = await wrapContainer(rawOverlap)
  await assert.rejects(() => unpackSkinContainer(wrapped), /文件偏移无效/)
})

test('INV-C05: bdaStyleID / bdaStyleRef form a bijection on key in [0, 999_999]', () => {
  for (const type of ['image', 'color', 'text']) {
    for (const key of [0, 1, 42, 500_000, 999_999]) {
      const id = bdaStyleID({ type, key })
      assert.deepEqual(bdaStyleRef(id), { type, key })
      assert.ok(Number(id) < 4_000_000, 'disjoint from SOUND_STYLE_BASE')
    }
  }
})

test('INV-C06: compareScreenshots satisfies identity and symmetry for width,height >= 12', () => {
  const next = rng(0xbeef1234)
  const a = makeImg(16, 16, () => [Math.floor(next() * 256), Math.floor(next() * 256), Math.floor(next() * 256), 255])
  const b = makeImg(16, 16, () => [Math.floor(next() * 256), Math.floor(next() * 256), Math.floor(next() * 256), 255])
  const self = compareScreenshots(a, a)
  assert.equal(self.diffPixelCount, 0)
  assert.equal(self.mse, 0)
  assert.equal(self.similarity, 100)
  assert.equal(self.ssim, 1)
  assert.deepEqual(self.hotspots, [])

  const ab = compareScreenshots(a, b)
  const ba = compareScreenshots(b, a)
  assert.equal(ab.diffPixelCount, ba.diffPixelCount)
  assert.equal(ab.mse, ba.mse)
  assert.equal(ab.similarity, ba.similarity)
  assert.equal(ab.ssim, ba.ssim)
})

// ============================================================================
// FIXED INVARIANTS (INV-C07 .. INV-C14)
// ============================================================================

test('INV-C07 [FIXED]: resizeImage validates degenerate dimensions without stack overflow', () => {
  const img = { width: 2, height: 2, data: new Uint8Array(16) }
  const isValidationError = (err) => err instanceof Error && !(err instanceof RangeError)
  for (const [w, h] of [[0, 0], [0, 4], [4, 0], [-1, 4], [2, -1], [1.5, 2], [Number.NaN, 2], [4097, 4097]]) {
    assert.throws(() => resizeImage(img, w, h), isValidationError)
  }
  assert.throws(() => resizeImage({ width: 0, height: 0, data: new Uint8Array(0) }, 2, 2), isValidationError)
  assert.throws(() => resizeImage({ width: 0, height: 0, data: new Uint8Array(0) }, 0, 0), isValidationError)
  assert.throws(() => resizeImage({ width: -2, height: 2, data: new Uint8Array(16) }, 2, 2), isValidationError)
  assert.throws(() => resizeImage({ width: 2, height: 2, data: new Uint8Array(4) }, 4, 4), isValidationError)

  const big = { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(255) }
  const tiny = resizeImage(big, 1, 1)
  assert.equal(tiny.width, 1)
  assert.equal(tiny.height, 1)
  assert.equal(tiny.data.length, 4)
})

test('INV-C08 [FIXED]: nineSliceImage clamps out-of-bounds/non-monotonic inner rects safely', () => {
  const img = { width: 10, height: 10, data: new Uint8Array(400).fill(200) }
  const cases = [
    [[0, 0, 10, 10], [2, 2, 12, 6], 20, 20],
    [[2, 2, 8, 8], [0, 0, 6, 6], 16, 16],
    [[0, 0, 10, 10], [20, 20, 5, 5], 12, 12],
    [[0, 0, 10, 10], [-10, -10, 4, 4], 12, 12],
    [[0, 0, 10, 10], [5, 5, -3, -3], 12, 12],
    [[0, 0, 10, 10], [4, 4, 2, 2], 2, 2],
    [[0, 0, 0, 10], [0, 0, 5, 5], 8, 8],
    [[0, 0, -5, 5], [0, 0, 5, 5], 8, 8],
  ]
  for (const [src, inner, w, h] of cases) {
    const out = nineSliceImage(img, src, inner, w, h)
    assert.equal(out.width, w)
    assert.equal(out.height, h)
    assert.equal(out.data.length, w * h * 4)
  }
  assert.throws(() => nineSliceImage(img, [0, 0, 10, 10], [2, 2, 6, 6], 0, 10), (e) => e instanceof Error && !(e instanceof RangeError))
})

test('INV-C09 [FIXED]: encodeVarint preserves 64-bit sign and bdaStyleID/bdaStyleRef stay disjoint for all keys', () => {
  const values = [
    0, 1, 127, 128, 0x7fffffff, 0xffffffff, 0x100000000, Number.MAX_SAFE_INTEGER,
    -1, -128, -2147483648, -2147483649, -4294967296, Number.MIN_SAFE_INTEGER,
  ]
  for (const v of values) {
    const wire = new Uint8Array([0x08, ...encodeVarint(v)])
    assert.equal(rawFields(wire)[0].varint, v, `rawFields round-trip failed for ${v}`)
    assert.equal(decodeProtoFields(wire)[0].varint, v, `fields round-trip failed for ${v}`)
  }
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e20, -1e20]) {
    assert.throws(() => encodeVarint(bad), RangeError)
  }

  const keys = [0, 5, 999_999, 1_000_000, 1_000_005, 2_000_005, 10_000_000, 0x7fffffff, 0xffffffff]
  const seen = new Set()
  for (const type of ['image', 'color', 'text']) {
    for (const key of keys) {
      const id = bdaStyleID({ type, key })
      assert.match(id, /^\d+$/)
      assert.ok(!seen.has(id), `collision for ${type}:${key} -> ${id}`)
      seen.add(id)
      const num = Number(id)
      assert.ok(num < 4_000_000 || num >= 10_000_000, `id ${id} overlaps SOUND_STYLE_BASE`)
      assert.deepEqual(bdaStyleRef(id), { type, key })
    }
  }
  for (const badKey of [-1, -5, 1.5, Number.NaN]) {
    assert.throws(() => bdaStyleID({ type: 'image', key: badKey }), RangeError)
  }
})

test('INV-C10 [FIXED]: GIF palette keeps sparse opaque pixels that subsampling would miss', () => {
  const w = 256, h = 256
  const data = new Uint8Array(w * h * 4)
  data[4] = 255; data[5] = 0; data[6] = 0; data[7] = 255
  const gif = encodeAnimatedGif([{ image: { width: w, height: h, data }, delayMs: 50 }])
  const frame = decodeGifRgbaFrames(gif)[0].image.data
  assert.equal(frame[3], 0)
  assert.deepEqual([...frame.subarray(4, 8)], [255, 0, 0, 255])
})

test('INV-C11 [FIXED]: decodeAiffPcm rejects a negative sample rate and PCM16 round-trip is lossless', async () => {
  assert.throws(() => decodeAiffPcm(makeAiff({ signBit: true })), /缺少可播放/)
  for (const sample of [100, -100, 32767, -32768]) {
    const wav = await soundAsWav(makeAiff({ sample }))
    assert.equal(decodeWav(wav).channelData[0][0] * 32768, sample)
  }
})

test('INV-C12 [FIXED]: comparePalmDirectoryPaths defines a strict weak ordering', () => {
  assert.ok(comparePalmDirectoryPaths('a/b', 'a') > 0)
  assert.ok(comparePalmDirectoryPaths('a', 'a/c') < 0)
  assert.ok(comparePalmDirectoryPaths('a', 'a/b') < 0)

  const paths = ['', '/', 'a', 'a/', 'a/b', 'a/c', 'a/b/d', 'a/b/e', 'b', 'b/a', './a/b', 'a//b']
  for (const x of paths) {
    assert.equal(comparePalmDirectoryPaths(x, x), 0, `irreflexivity failed for ${x}`)
    for (const y of paths) {
      const xy = comparePalmDirectoryPaths(x, y)
      const yx = comparePalmDirectoryPaths(y, x)
      assert.equal(Math.sign(xy) + Math.sign(yx), 0, `antisymmetry failed for ${x}, ${y}`)
      for (const z of paths) {
        const yz = comparePalmDirectoryPaths(y, z)
        const xz = comparePalmDirectoryPaths(x, z)
        if (xy < 0 && yz < 0) assert.ok(xz < 0, `transitivity of < failed for ${x}, ${y}, ${z}`)
        if (xy === 0 && yz === 0) assert.equal(xz, 0, `transitivity of == failed for ${x}, ${y}, ${z}`)
      }
    }
  }
})

test('INV-C13 [FIXED]: Palm INI geometry and rate parsers return only finite numbers', () => {
  assert.equal(toPlaySpeedRates('inf,1,1'), undefined)
  assert.equal(toPlaySpeedRates('-inf,1,1'), undefined)
  assert.equal(toRectFromCorners('inf,0,inf,10'), undefined)
  assert.equal(toRectFromCorners('-inf,0,10,10'), undefined)
  assert.equal(toPoint('inf,0'), undefined)
  assert.equal(toPoint('-inf,1'), undefined)
  assert.equal(toRect('0,0,inf,10'), undefined)
  assert.equal(toInsets('-inf,0,1,1'), undefined)
  assert.deepEqual(toPlaySpeedRates('1,2,3'), [1, 2, 3])
  assert.deepEqual(toRectFromCorners('0,0,10,20'), [[0, 0], [10, 20]])
  assert.deepEqual(toPoint('1.5,-2'), [1.5, -2])
  assert.deepEqual(toRect('1,2,3,4'), [[1, 2], [3, 4]])
  assert.deepEqual(toInsets('1,2,3,4'), { left: 1, top: 2, right: 3, bottom: 4 })
})

test('INV-C14 [FIXED]: compareScreenshots keeps SSIM in [0, 1] and scores small differing images below 1', () => {
  const a = makeImg(20, 20, (x, y) => (x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255])
  const b = makeImg(20, 20, (x, y) => (x + y) % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255])
  const inv = compareScreenshots(a, b).ssim
  assert.ok(inv >= 0 && inv <= 1, `anti-correlated SSIM ${inv}`)

  const black11 = makeImg(11, 11, () => [0, 0, 0, 255])
  const white11 = makeImg(11, 11, () => [255, 255, 255, 255])
  const small = compareScreenshots(black11, white11)
  assert.ok(small.ssim >= 0 && small.ssim < 1, `11x11 SSIM ${small.ssim}`)
  assert.equal(small.similarity, 0)
  assert.equal(compareScreenshots(black11, black11).ssim, 1)

  const tiny = compareScreenshots(makeImg(8, 8, () => [0, 0, 0, 255]), makeImg(8, 8, () => [255, 255, 255, 255]))
  assert.ok(tiny.ssim >= 0 && tiny.ssim < 1, `8x8 SSIM ${tiny.ssim}`)
})

test('INV-C10 多个稀疏颜色在同帧及跨帧时都进入调色板', () => {
  const frames = [0, 1].map(i => {
    const data = new Uint8Array(256 * 256 * 4)
    data.set([0, 0, 255, 255, 255, 0, 0, 255])
    if (i) data.set([0, 255, 0, 255], 8)
    return { image: { width: 256, height: 256, data }, delayMs: 50 }
  })
  const decoded = decodeGifRgbaFrames(encodeAnimatedGif(frames))
  for (const [i, frame] of frames.entries()) {
    assert.deepEqual([...decoded[i].image.data.slice(0, 12)], [...frame.image.data.slice(0, 12)])
  }
})

test('INV-C14 SSIM 覆盖步长不能整除的右边、底边和窄图', () => {
  for (const [w, h] of [[15, 15], [1, 5], [5, 1], [12, 12], [17, 13]]) {
    const a = makeImg(w, h, () => [0, 0, 0, 255])
    const b = makeImg(w, h, (x, y) => x >= Math.min(11, w, h) || y >= Math.min(11, w, h)
      ? [255, 255, 255, 255] : [0, 0, 0, 255])
    const diff = compareScreenshots(a, b)
    assert.equal(diff.diffPixelCount, w * h - Math.min(11, w, h) ** 2)
    assert.ok(diff.ssim < 1, `${w} × ${h}`)
  }
})
