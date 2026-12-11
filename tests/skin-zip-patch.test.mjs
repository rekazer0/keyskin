import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, unzipSync, strToU8, Zip, ZipDeflate, deflateSync } from 'fflate'
import { parseZip, patchZip, readArchiveEntry, unpackArchiveSync, validateArchiveLimits, view } from '../src/skin-zip.ts'
import { SkinArchive } from '../src/skin.ts'

for (const level of [0, 6]) test(`ZIP patch 增删改和空文件，原样保留其他条目（level=${level}）`, () => {
  const bytes = zipSync({ '中文.ini': strToU8('before'), 'remove': strToU8('x'), 'resource': new Uint8Array(4096).fill(42) }, { level })
  const source = parseZip(bytes)
  const original = bytes.slice()
  const output = patchZip(source, new Map([
    ['中文.ini', strToU8('after')], ['remove', undefined], ['new/', new Uint8Array()], ['new/empty', new Uint8Array()],
  ]))
  assert.deepEqual(unzipSync(output), {
    '中文.ini': strToU8('after'), 'resource': new Uint8Array(4096).fill(42), 'new/': new Uint8Array(), 'new/empty': new Uint8Array(),
  })
  const resource = (zip) => zip.entries.find(({ name }) => name === 'resource').local
  assert.deepEqual(resource(parseZip(output)), resource(source))
  assert.deepEqual(bytes, original)
  assert.deepEqual(unzipSync(patchZip(source, new Map(source.entries.map(({ name }) => [name, undefined])))), {})
})

test('ZIP patch 更新流式条目的数据描述符及中央目录', () => {
  const chunks = []
  const zip = new Zip((error, chunk) => { assert.ifError(error); chunks.push(chunk) })
  const file = new ZipDeflate('stream.ini')
  zip.add(file)
  file.push(strToU8('before'), true)
  zip.end()
  const bytes = new Uint8Array(Buffer.concat(chunks))
  const output = patchZip(parseZip(bytes), new Map([['stream.ini', strToU8('after after')]]))
  assert.deepEqual(unzipSync(output)['stream.ini'], strToU8('after after'))
  assert.equal(parseZip(output).entries[0].uncompressedSize, 11)
})

test('ZIP patch 修复普通条目缺失的数据描述符，不重压其他条目', () => {
  const source = parseZip(zipSync({ 'cand.cnd': strToU8('before'), resource: strToU8('unchanged') }))
  const [candidate, resource] = source.entries
  view(candidate.local).setUint16(6, 8, true)
  view(candidate.central).setUint16(8, 8, true)
  const edited = strToU8('after after')
  const output = patchZip(source, new Map([['cand.cnd', edited]]))
  assert.deepEqual(unzipSync(output), { 'cand.cnd': edited, resource: strToU8('unchanged') })
  const [updated, preserved] = parseZip(output).entries
  assert.equal(view(updated.local).getUint16(6, true) & 8, 0)
  assert.equal(view(updated.central).getUint16(8, true) & 8, 0)
  assert.deepEqual(preserved.local, resource.local)
})

test('ZIP patch 不尝试重写标记为加密的条目', () => {
  const source = parseZip(zipSync({ 'protected.ini': strToU8('before') }))
  view(source.entries[0].central).setUint16(8, 1, true)
  assert.throws(() => patchZip(source, new Map([['protected.ini', strToU8('after')]])), /加密.*protected\.ini/)
})

test('ZIP64 校验拒绝 >=4GiB、未恢复 0xFFFFFFFF 及越界 extra，且 parseZip 支持 16 字节 ZIP64 与重名条目', () => {
  // 1. ZIP64 high !== 0 (>= 4 GiB) 必须立即拒绝
  const base = zipSync({ 'a.txt': strToU8('hello') })
  const parsed = parseZip(base)
  const entry = parsed.entries[0]
  const extra = new Uint8Array(20)
  const ev = view(extra)
  ev.setUint16(0, 0x0001, true)
  ev.setUint16(2, 16, true)
  ev.setUint32(4, 0, true)
  ev.setUint32(8, 1, true) // high = 1 => 4 GiB
  ev.setUint32(12, entry.compressedSize, true)
  ev.setUint32(16, 0, true)
  const central = new Uint8Array(entry.central.length + extra.length)
  central.set(entry.central)
  central.set(extra, entry.central.length)
  const cv = view(central)
  cv.setUint32(20, 0xffffffff, true)
  cv.setUint32(24, 0xffffffff, true)
  cv.setUint16(30, extra.length, true)
  const end = parsed.end.slice()
  view(end).setUint32(12, central.length, true)
  view(end).setUint32(16, entry.local.length, true)
  const hugeZip = new Uint8Array(entry.local.length + central.length + end.length)
  hugeZip.set(entry.local, 0)
  hugeZip.set(central, entry.local.length)
  hugeZip.set(end, entry.local.length + central.length)
  assert.throws(() => validateArchiveLimits(hugeZip), /超过 256 MB/)

  // 2. 16 字节 ZIP64 extra（仅未压缩/压缩字段为 0xFFFFFFFF）在 parseZip 中按 APPNOTE 4.5.3 顺序解析
  ev.setUint32(4, 5, true)
  ev.setUint32(8, 0, true)
  central.set(extra, entry.central.length)
  const validZip64 = new Uint8Array(entry.local.length + central.length + end.length)
  validZip64.set(entry.local, 0)
  validZip64.set(central, entry.local.length)
  validZip64.set(end, entry.local.length + central.length)
  const parsed64 = parseZip(validZip64)
  assert.equal(parsed64.entries[0].uncompressedSize, 5)
  assert.equal(parsed64.entries[0].compressedSize, entry.compressedSize)

  // 3. 中央目录与本地头均为 0xFFFFFFFF 且无 ZIP64 extra 时拒绝而不是静音归零
  const unrecoverable = base.slice()
  const uv = view(unrecoverable)
  uv.setUint32(22, 0xffffffff, true)
  const cOff = uv.getUint32(unrecoverable.length - 6, true)
  uv.setUint32(cOff + 24, 0xffffffff, true)
  assert.throws(() => validateArchiveLimits(unrecoverable), /超过 256 MB/)

  // 4. 重复文件名条目在 parseZip 中保留各自独立的 local 切片
  const z1 = parseZip(zipSync({ 'dup.txt': strToU8('first') }))
  const z2 = parseZip(zipSync({ 'dup.txt': strToU8('second-longer') }))
  const c1 = z1.entries[0].central.slice()
  const c2 = z2.entries[0].central.slice()
  view(c1).setUint32(42, 0, true)
  view(c2).setUint32(42, z1.entries[0].local.length, true)
  const dupEnd = z1.end.slice()
  view(dupEnd).setUint16(8, 2, true)
  view(dupEnd).setUint16(10, 2, true)
  view(dupEnd).setUint32(12, c1.length + c2.length, true)
  view(dupEnd).setUint32(16, z1.entries[0].local.length + z2.entries[0].local.length, true)
  const dupZip = new Uint8Array(z1.entries[0].local.length + z2.entries[0].local.length + c1.length + c2.length + dupEnd.length)
  let pos = 0
  for (const part of [z1.entries[0].local, z2.entries[0].local, c1, c2, dupEnd]) { dupZip.set(part, pos); pos += part.length }
  const parsedDup = parseZip(dupZip)
  assert.equal(parsedDup.entries.length, 2)
  assert.equal(parsedDup.entries[0].local.length, z1.entries[0].local.length)
  assert.equal(parsedDup.entries[1].local.length, z2.entries[0].local.length)

  // 5. 非 UTF-8 文件名且未置位 bit 11 时回退 Latin-1 与 fflate 对齐
  const latin = zipSync({ 'abcd.txt': strToU8('x') })
  const lv = view(latin)
  for (let i = 0; i < latin.length - 4; i++) {
    if (latin[i] === 0x61 && latin[i + 1] === 0x62 && latin[i + 2] === 0x63 && latin[i + 3] === 0x64) {
      latin[i] = 0xd6; latin[i + 1] = 0xd0; latin[i + 2] = 0x31; latin[i + 3] = 0x32
    }
  }
  lv.setUint16(6, lv.getUint16(6, true) & ~0x0800, true)
  const lcOff = lv.getUint32(latin.length - 6, true)
  lv.setUint16(lcOff + 8, lv.getUint16(lcOff + 8, true) & ~0x0800, true)
  assert.equal(parseZip(latin).entries[0].name, Object.keys(unzipSync(latin))[0])

  // 6. readArchiveEntry 在伪造小尺寸的 deflate 炸弹上安全返回 undefined 而不解压超限
  const bombData = deflateSync(new Uint8Array(100_000).fill(0))
  const bombZip = zipSync({ 'bomb.bin': new Uint8Array(100_000).fill(0) })
  const bv = view(bombZip)
  bv.setUint32(22, 10, true) // 伪造本地头 uncompressedSize = 10
  assert.equal(readArchiveEntry(bombZip, (name) => name === 'bomb.bin'), undefined)
  assert.ok(bombData.length < 1000)

  // 7. 讯飞皮肤禁止通过 SkinArchive.toBytes 直接改包
  const itArchive = SkinArchive.open(zipSync({ 'offset.ini': strToU8('[PANEL]\n') }), 'it')
  assert.throws(() => itArchive.toBytes('bds'), /讯飞皮肤/)

  // 8. 空 stored 条目附带 Data Descriptor 时不会把描述符字节当成文件内容
  const emptyWithDd = zipSync({ 'empty.txt': new Uint8Array(0) }, { level: 0 })
  const parsedEmpty = parseZip(emptyWithDd)
  const localWithDd = new Uint8Array(parsedEmpty.entries[0].local.length + 16)
  localWithDd.set(parsedEmpty.entries[0].local, 0)
  view(localWithDd).setUint16(6, view(localWithDd).getUint16(6, true) | 0x08, true)
  view(localWithDd).setUint32(parsedEmpty.entries[0].local.length, 0x08074b50, true)
  const centralWithDd = parsedEmpty.entries[0].central.slice()
  view(centralWithDd).setUint16(8, view(centralWithDd).getUint16(8, true) | 0x08, true)
  const endWithDd = parsedEmpty.end.slice()
  view(endWithDd).setUint32(16, localWithDd.length, true)
  const ddArchive = new Uint8Array(localWithDd.length + centralWithDd.length + endWithDd.length)
  ddArchive.set(localWithDd, 0)
  ddArchive.set(centralWithDd, localWithDd.length)
  ddArchive.set(endWithDd, localWithDd.length + centralWithDd.length)
  assert.deepEqual(unpackArchiveSync(ddArchive)['empty.txt'], new Uint8Array(0))

  // 9. 损坏的本地头与非 ZIP 字节抛出异常而非静默返回空包
  const corruptLocal = zipSync({ 'a.txt': strToU8('hello') })
  corruptLocal[0] = 0x00
  assert.throws(() => unpackArchiveSync(corruptLocal))
  assert.throws(() => unpackArchiveSync(strToU8('not a zip')))

  // 10. 不支持的压缩方式抛出明确错误，不泄露内部 TypeError
  const badMethod = zipSync({ 'a.txt': strToU8('hello') }, { level: 0 })
  const bmv = view(badMethod)
  bmv.setUint16(8, 99, true)
  const bmCentral = bmv.getUint32(badMethod.length - 6, true)
  bmv.setUint16(bmCentral + 10, 99, true)
  assert.throws(() => unpackArchiveSync(badMethod), (error) => !(error instanceof TypeError))
})
