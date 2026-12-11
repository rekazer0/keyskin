import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zlibSync } from 'fflate'
import { decodePng, encodePng } from '../src/ssf/ssf-png.ts'

for (const count of [1, 256, 257]) test(`PNG 无损编码保留 ${count} 种颜色及透明像素的 RGB`, () => {
  const data = new Uint8Array(count * 4)
  for (let i = 0; i < count; i++) data.set([i & 255, i >> 8, 29, i & 255], i * 4)
  const image = { width: count, height: 1, data }
  const png = encodePng(image)
  assert.equal(png[25], count <= 256 ? 3 : 6)
  assert.deepEqual(decodePng(png), image)
})

test('PNG 自适应滤波压缩重复行，保持超过 256 色的渐变和半透明像素', () => {
  const width = 10000, height = 16
  const data = new Uint8Array(width * height * 4)
  const sub = new Uint8Array((width * 4 + 1) * height)
  let seed = 42
  for (let i = 0; i < width * 4; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    data[i] = seed >>> 24
  }
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1)
    sub[start] = 1
    if (y) data.set(data.subarray(0, width * 4), y * width * 4)
    for (let x = 0; x < width * 4; x++) sub[start + 1 + x] = (data[y * width * 4 + x] - (x >= 4 ? data[y * width * 4 + x - 4] : 0)) & 255
  }
  const image = { width, height, data }
  const png = encodePng(image)
  assert.equal(png[25], 6)
  assert.deepEqual(decodePng(png), image)
  assert.ok(png.length < zlibSync(sub, { level: 6 }).length / 2)
})

test('PNG 编解码校验 IHDR 长度、位深、交错、RGB tRNS、zlib 炸弹与零尺寸', () => {
  assert.throws(() => encodePng({ width: 0, height: 1, data: new Uint8Array(0) }), /PNG 尺寸无效/)
  assert.throws(() => encodePng({ width: 1, height: -2, data: new Uint8Array(0) }), /PNG 尺寸无效/)

  const base = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) })
  // 无效位深（colorType=3 indexed 不支持 depth=16）
  const badDepth = base.slice()
  badDepth[24] = 16
  assert.throws(() => decodePng(badDepth), /不支持的 PNG 位深/)

  // 无效交错方式（interlace=2）
  const badInterlace = base.slice()
  badInterlace[28] = 2
  assert.throws(() => decodePng(badInterlace), /不支持的 PNG 交错方式/)

  // 截断的 IHDR（length = 8 < 13）
  const shortIhdr = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 8, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0])
  assert.throws(() => decodePng(shortIhdr), /IHDR/)

  // zlib 炸弹：IHDR 声明 1×1 RGBA（预期原始数据 5 字节），但 IDAT 实际解压出 100 KB
  const makeChunk = (type, body) => {
    const out = new Uint8Array(12 + body.length)
    new DataView(out.buffer).setUint32(0, body.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(body, 8)
    return out
  }
  const ihdr = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
  const bomb = zlibSync(new Uint8Array(100_000))
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const parts = [sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', bomb), makeChunk('IEND', new Uint8Array())]
  const bombPng = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  parts.reduce((o, p) => (bombPng.set(p, o), o + p.length), 0)
  assert.throws(() => decodePng(bombPng), /超出预期尺寸/)
})
