/**
 * Property-based tests for ZIP repair, ZIP64 recovery, security limits, zip-slip, and patching.
 * Covers bug families:
 * - ZIP-REPAIR-01 (9 commits): 78fc627f, 88d0ecc9, 1807f26c, 9c49cf79, 44c4a8fc, f205c3b2, 344f2852, f61c0edb, 6bbdc359
 * - ZIP-SAFETY-02 (4 commits): 5a09eccb, 72045817, db7ae487, 410ff949
 */
import assert from 'node:assert/strict'
import { deflateSync, strToU8, unzipSync, zipSync } from 'fflate'
import { crc32, writeUint16, writeUint32, zipCentralHeader, zipLocalHeader } from '../src/zip-write.ts'
import {
  ENCRYPTION_FLAGS,
  MAX_FILES,
  MAX_UNPACKED_BYTES,
  addZipEntry,
  findEnd,
  hasEncryptedCentralEntries,
  isZipEntryEncrypted,
  parseZip,
  patchZip,
  readArchiveEntry,
  safePath,
  unpackArchive,
  unpackArchiveSync,
  validateArchiveLimits,
  view,
  withDirectoryEntries,
  zipArchiveAsync,
} from '../src/skin-zip.ts'
import { normalizeArchive } from '../src/skin-zip-repair.ts'
import { fileBytes, indexSkinFiles } from '../src/skin-file-index.ts'
import { SkinArchive } from '../src/skin.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const ZIP_REPAIR_COMMITS = [
  '78fc627f2a6dfef4d2550378d97ff10efe852fac',
  '88d0ecc9d632e9ae15103086dfb1d9ed136849ed',
  '1807f26ca6c8520eb4ac8f5762dae3507789dc5a',
  '9c49cf79e09efacfbe8618ffd1b7d96862a2e101',
  '44c4a8fcc3f727a132187260a3fcffff9626dc75',
  'f205c3b2fddfde00198600a4428fbfc7d1e78269',
  '344f28526f17974b384c2432d8e2cf051aca51ac',
  'f61c0edb4946049ed50e9e631bd546fd1d443da6',
  '6bbdc35995442d719bb59aa6718f2b79211d7c6b',
]

const ZIP_SAFETY_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '720458170c55c084e85c3d9d8581ef2aacc0fb88',
  'db7ae487d195eafbfd9d6ff239f50072f0d88f37',
  '410ff9491e85b0ddda34d5c1d17e187e4f108124',
]

/** Build a custom ZIP with optional ZIP64 extra field (id=1) without ZIP64 EOCD, and permuted central directory order. */
function buildCustomZip(entries, { zip64Extra = false, reverseCentral = false, falseDataDescriptor = false } = {}) {
  const locals = []
  const meta = []
  let offset = 0
  for (const [name, data] of entries) {
    const nameBytes = strToU8(name)
    const method = data.length > 0 ? 8 : 0
    const payload = method === 8 ? deflateSync(data, { level: 6 }) : data
    const crc = crc32(data)
    const local = zipLocalHeader(nameBytes, method, crc, payload.length, data.length)
    if (falseDataDescriptor && payload.length > 0) {
      const f = view(local).getUint16(6, true)
      writeUint16(local, 6, f | 0x08)
    }
    locals.push(local, payload)
    meta.push({ nameBytes, method, crc, compressed: payload.length, uncompressed: data.length, offset })
    offset += local.length + payload.length
  }
  const orderedMeta = reverseCentral ? [...meta].reverse() : meta
  const centrals = orderedMeta.map((m) => {
    const base = zipCentralHeader(m.nameBytes, m.method, m.crc, m.compressed, m.uncompressed, m.offset)
    if (!zip64Extra) return base
    // Append ZIP64 extra field (id=0x0001, size=24: uncompressed, compressed, offset as uint64 LE)
    const extra = new Uint8Array(28)
    const ev = view(extra)
    ev.setUint16(0, 0x0001, true)
    ev.setUint16(2, 24, true)
    ev.setBigUint64(4, BigInt(m.uncompressed), true)
    ev.setBigUint64(12, BigInt(m.compressed), true)
    ev.setBigUint64(20, BigInt(m.offset), true)
    const combined = new Uint8Array(base.length + extra.length)
    combined.set(base)
    combined.set(extra, base.length)
    writeUint16(combined, 30, extra.length)
    writeUint32(combined, 20, 0xffffffff)
    writeUint32(combined, 24, 0xffffffff)
    writeUint32(combined, 42, 0xffffffff)
    return combined
  })
  const centralSize = centrals.reduce((s, c) => s + c.length, 0)
  const end = new Uint8Array(22)
  const ev = view(end)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + centralSize + 22)
  let pos = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

// ---------------------------------------------------------------------------
// ZIP-REPAIR-01: Anti-Extraction & Corrupted ZIP / ZIP64 Archive Recovery
// ---------------------------------------------------------------------------

propertyTest(
  'normalizeArchive repairs EOCD zero disk count, decoy encryption flags, and 0xFFFFFFFF central dirs (including permuted order)',
  fc.record({
    entries: fc.uniqueArray(
      fc.tuple(
        fc.oneOf(
          fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `res/${s}.bin`),
          fc.constantFrom('Info.txt', 'res/default.css', 'res/按键音.wav', 'port/py_26.ini'),
        ),
        fc.bytes({ minLength: 0, maxLength: 96 }),
      ),
      { minLength: 1, maxLength: 6, key: ([n]) => n.toLowerCase() },
    ),
    zeroDiskCount: fc.boolean(),
    decoyEncrypt: fc.boolean(),
    corruptOffsets: fc.boolean(),
    reverseCentral: fc.boolean(),
  }),
  ({ entries, zeroDiskCount, decoyEncrypt, corruptOffsets, reverseCentral }) => {
    const mutated = buildCustomZip(entries, { reverseCentral })
    const dv = view(mutated)
    const endOffset = findEnd(mutated)
    const centralOffset = dv.getUint32(endOffset + 16, true)
    const total = dv.getUint16(endOffset + 10, true)

    if (zeroDiskCount) {
      writeUint16(mutated, endOffset + 4, 2)
      writeUint16(mutated, endOffset + 8, 0)
    }
    let off = centralOffset
    for (let i = 0; i < total; i++) {
      const nameLen = dv.getUint16(off + 28, true)
      const extraLen = dv.getUint16(off + 30, true)
      const commentLen = dv.getUint16(off + 32, true)
      if (decoyEncrypt) {
        const flags = dv.getUint16(off + 8, true)
        writeUint16(mutated, off + 8, flags | 1 | (1 << 6))
      }
      if (corruptOffsets) {
        writeUint32(mutated, off + 20, 0xffffffff)
        writeUint32(mutated, off + 24, 0xffffffff)
        writeUint32(mutated, off + 42, 0xffffffff)
      }
      off += 46 + nameLen + extraLen + commentLen
    }

    if (decoyEncrypt) assert.equal(hasEncryptedCentralEntries(mutated), true)
    const repaired = normalizeArchive(mutated)
    assert.equal(hasEncryptedCentralEntries(repaired), false)

    const unpacked = unpackArchiveSync(repaired)
    assert.equal(Object.keys(unpacked).length, entries.length)
    for (const [name, data] of entries) {
      assert.deepEqual(unpacked[name], data)
    }
    assert.deepEqual(normalizeArchive(repaired), repaired)
  },
  { runs: 60, sync: true, family: 'ZIP-REPAIR-01', commits: ZIP_REPAIR_COMMITS },
)

propertyTest(
  'ZIP64 central extra-field (id=1) without ZIP64 EOCD recovers exact sizes and offsets',
  fc.uniqueArray(
    fc.tuple(
      fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `res/${s}.dat`),
      fc.bytes({ minLength: 1, maxLength: 80 }),
    ),
    { minLength: 1, maxLength: 5, key: ([n]) => n.toLowerCase() },
  ),
  (entries) => {
    const zip64 = buildCustomZip(entries, { zip64Extra: true, reverseCentral: true })
    validateArchiveLimits(zip64)
    const repaired = normalizeArchive(zip64)
    const unpacked = unpackArchiveSync(repaired)
    assert.equal(Object.keys(unpacked).length, entries.length)
    for (const [name, data] of entries) {
      assert.deepEqual(unpacked[name], data)
    }
  },
  { runs: 40, sync: true, family: 'ZIP-REPAIR-01', commits: ZIP_REPAIR_COMMITS },
)

propertyTest(
  'false bit-3 data-descriptor flag on entries followed by PK header does not truncate 12 trailing bytes',
  fc.uniqueArray(
    fc.tuple(
      fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `res/${s}.wav`),
      fc.bytes({ minLength: 12, maxLength: 80 }),
    ),
    { minLength: 1, maxLength: 5, key: ([n]) => n.toLowerCase() },
  ),
  async (entries) => {
    const poisoned = buildCustomZip(entries, { falseDataDescriptor: true })
    // Force the local-header fallback while leaving local method and CRC intact.
    for (const entry of parseZip(poisoned).entries) writeUint16(entry.central, 10, 0xffff)
    const unpacked = await unpackArchive(poisoned, () => {})
    for (const [name, data] of entries) {
      assert.deepEqual(unpacked[name], data, `entry ${name} tail must not be truncated by 12B`)
    }
  },
  { runs: 30, family: 'ZIP-REPAIR-01', commits: ZIP_REPAIR_COMMITS },
)

propertyTest(
  'SkinArchive.open -> toBytes cleans decoy central encryption flags and exports standard ZIP',
  fc.record({
    name: fc.ident({ minLength: 1, maxLength: 8 }),
    payload: fc.bytes({ minLength: 1, maxLength: 64 }),
  }),
  ({ name, payload }) => {
    const raw = zipSync({
      'Info.txt': strToU8('SkinName=Decoy\n'),
      'res/default.css': strToU8('[STYLE1]\nNM_IMG=a,1\n'),
      [`res/${name}.bin`]: payload,
    })
    const poisoned = raw.slice()
    const dv = view(poisoned)
    const endOffset = findEnd(poisoned)
    let off = dv.getUint32(endOffset + 16, true)
    const total = dv.getUint16(endOffset + 10, true)
    for (let i = 0; i < total; i++) {
      const f = dv.getUint16(off + 8, true)
      writeUint16(poisoned, off + 8, f | 1)
      off += 46 + dv.getUint16(off + 28, true) + dv.getUint16(off + 30, true) + dv.getUint16(off + 32, true)
    }
    const archive = SkinArchive.open(poisoned, 'bds')
    const exported = archive.toBytes()
    assert.equal(hasEncryptedCentralEntries(exported), false)
    for (const entry of parseZip(exported).entries) {
      assert.equal(isZipEntryEncrypted(entry), false)
    }
    const reopened = SkinArchive.open(exported, 'bds')
    assert.deepEqual(reopened.getBytes(`light/skin/res/${name}.bin`), payload)
  },
  { runs: 35, sync: true, family: 'ZIP-REPAIR-01', commits: ZIP_REPAIR_COMMITS },
)

// ---------------------------------------------------------------------------
// ZIP-SAFETY-02: Security Bounds, Zip-Slip, UTF-8 Names, Folder Entries & Patching
// ---------------------------------------------------------------------------

propertyTest(
  'crc32 matches standard IEEE 802.3 CRC32 (cross-checked against fflate zip header)',
  fc.bytes({ minLength: 0, maxLength: 256 }),
  (data) => {
    const actual = crc32(data)
    assert.equal(actual, actual >>> 0)
    const zipped = zipSync({ f: [data, { level: 0 }] })
    assert.equal(actual, view(zipped).getUint32(14, true))
  },
  { runs: 100, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'safePath rejects every path traversal, leading slash, backslash root, and Windows drive prefix',
  fc.oneOf(
    fc.constant(''),
    fc.ascii({ maxLength: 12 }).map((s) => `/${s}`),
    fc.ascii({ maxLength: 12 }).map((s) => `\\${s}`),
    fc.tuple(fc.char('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'), fc.ascii({ maxLength: 10 }))
      .map(([d, rest]) => `${d}:${rest}`),
    fc.tuple(fc.ascii({ maxLength: 6, charset: 'abc/' }), fc.constantFrom('/', '\\'), fc.ascii({ maxLength: 6, charset: 'abc/' }))
      .map(([a, sep, b]) => `${a}${sep}..${sep}${b}`),
    fc.constantFrom('..', '../a', 'a/..', 'a\\..\\b'),
  ),
  (badPath) => {
    assert.equal(safePath(badPath), false)
  },
  { runs: 100, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'safePath accepts arbitrary clean relative POSIX paths without ".." segments',
  fc.array(fc.ident({ minLength: 1, maxLength: 10 }), { minLength: 1, maxLength: 5 }).map((parts) => parts.join('/')),
  (goodPath) => {
    assert.equal(safePath(goodPath), true)
  },
  { runs: 80, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'validateArchiveLimits, unpackArchiveSync, and indexSkinFiles reject zip-slip paths and oversized header claims',
  fc.constantFrom('../escape.txt', '/abs.txt', 'a/../../b.ini', 'C:\\evil.ini'),
  (badName) => {
    const zip = zipSync({ [badName]: strToU8('payload') })
    assert.throws(() => validateArchiveLimits(zip), /不安全路径/)
    assert.throws(() => unpackArchiveSync(zip), /不安全路径/)
    assert.throws(() => indexSkinFiles(zip), /不安全路径/)

    // Forged > MAX_UNPACKED_BYTES central header claim rejected immediately without OOM
    const bomb = zipSync({ 'safe.bin': new Uint8Array(16) })
    const endOff = findEnd(bomb)
    const cOff = view(bomb).getUint32(endOff + 16, true)
    writeUint32(bomb, cOff + 24, MAX_UNPACKED_BYTES + 1)
    assert.throws(() => validateArchiveLimits(bomb), /256 MB/)
    assert.throws(() => indexSkinFiles(bomb), /256 MB/)
    assert.ok(MAX_FILES === 5000)
  },
  { runs: 8, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'zipArchiveAsync -> unpackArchiveSync / unpackArchive / indexSkinFiles round-trip losslessly and deterministically',
  fc.dict(
    fc.array(fc.ident({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 3 }).map((p) => p.join('/') + '.bin'),
    fc.bytes({ minLength: 0, maxLength: 200 }),
    { minLength: 1, maxLength: 6 },
  ),
  async (files) => {
    const packed1 = await zipArchiveAsync(files)
    const packed2 = await zipArchiveAsync(files)
    assert.deepEqual(packed1, packed2)
    validateArchiveLimits(packed1)

    const syncOut = unpackArchiveSync(packed1)
    const asyncOut = await unpackArchive(packed1)
    const fflateOut = unzipSync(packed1)
    const indexed = indexSkinFiles(packed1)
    assert.ok(indexed)

    const expectedKeys = Object.keys(files).sort()
    assert.deepEqual(Object.keys(syncOut).sort(), expectedKeys)
    assert.deepEqual(Object.keys(asyncOut).sort(), expectedKeys)
    assert.deepEqual(Object.keys(fflateOut).sort(), expectedKeys)
    assert.deepEqual([...indexed.files.keys()].sort(), expectedKeys)

    for (const name of expectedKeys) {
      assert.deepEqual(syncOut[name], files[name])
      assert.deepEqual(asyncOut[name], files[name])
      assert.deepEqual(fflateOut[name], files[name])
      assert.deepEqual(fileBytes(indexed.files.get(name)), files[name])
      const hit = readArchiveEntry(packed1, (n) => n === name)
      assert.ok(hit && hit.name === name)
      assert.deepEqual(hit.data, files[name])
    }
  },
  { runs: 30, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'patchZip preserves untouched entries, updates modified entries, inserts added entries, and deletes removed entries',
  fc.record({
    base: fc.dict(
      fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `res/${s}.txt`),
      fc.bytes({ minLength: 0, maxLength: 100 }),
      { minLength: 1, maxLength: 5 },
    ),
    added: fc.dict(
      fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `new/${s}.txt`),
      fc.bytes({ minLength: 0, maxLength: 100 }),
      { minLength: 0, maxLength: 3 },
    ),
    modifyMask: fc.array(fc.constantFrom('keep', 'modify', 'delete'), { minLength: 5, maxLength: 5 }),
    replacement: fc.bytes({ minLength: 1, maxLength: 80 }),
  }),
  ({ base, added, modifyMask, replacement }) => {
    const initialZip = zipSync(base)
    const parsed = parseZip(initialZip)
    const changes = new Map()
    const expected = new Map(Object.entries(base))

    const baseKeys = Object.keys(base)
    baseKeys.forEach((name, idx) => {
      const action = modifyMask[idx % modifyMask.length]
      if (action === 'modify') {
        changes.set(name, replacement)
        expected.set(name, replacement)
      } else if (action === 'delete') {
        changes.set(name, undefined)
        expected.delete(name)
      }
    })
    for (const [name, data] of Object.entries(added)) {
      changes.set(name, data)
      expected.set(name, data)
    }

    const patched = patchZip(parsed, changes)
    const unpacked = unzipSync(patched)
    assert.deepEqual(Object.keys(unpacked).sort(), [...expected.keys()].sort())
    for (const [name, data] of expected) {
      assert.deepEqual(unpacked[name], data)
    }
    assert.equal(parseZip(patched).entries.length, expected.size)
  },
  { runs: 60, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'withDirectoryEntries and addZipEntry emit every ancestor directory entry strictly before its files',
  fc.uniqueArray(
    fc.array(fc.ident({ minLength: 1, maxLength: 6 }), { minLength: 2, maxLength: 4 }).map((p) => p.join('/') + '.png'),
    { minLength: 1, maxLength: 6 },
  ),
  (paths) => {
    const input = paths.map((p) => [p, new Uint8Array([1, 2, 3])])
    const out = withDirectoryEntries(input)
    const manual = new Map()
    for (const [p, d] of input) addZipEntry(manual, p, d)
    assert.deepEqual([...out.keys()], [...manual.keys()])
    const keys = [...out.keys()]
    for (const p of paths) {
      const fileIdx = keys.indexOf(p)
      assert.ok(fileIdx > 0)
      const parts = p.split('/')
      for (let i = 1; i < parts.length; i++) {
        const dir = `${parts.slice(0, i).join('/')}/`
        const dirIdx = keys.indexOf(dir)
        assert.ok(dirIdx >= 0 && dirIdx < fileIdx)
        assert.equal(out.get(dir).length, 0)
      }
    }
  },
  { runs: 60, sync: true, family: 'ZIP-SAFETY-02', commits: ZIP_SAFETY_COMMITS },
)

propertyTest(
  'normalizeArchive and indexSkinFiles never crash unexpectedly on arbitrary garbage bytes',
  fc.bytes({ minLength: 0, maxLength: 128 }),
  (garbage) => {
    const out = normalizeArchive(garbage)
    assert.ok(out instanceof Uint8Array)
    try {
      indexSkinFiles(garbage)
    } catch (err) {
      assert.ok(err instanceof Error)
    }
  },
  { runs: 80, sync: true, family: 'ZIP-REPAIR-01', commits: ZIP_REPAIR_COMMITS },
)
