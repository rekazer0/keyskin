import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { parseXmlPlist } from '../src/xml-plist.ts'
import { SkinArchive } from '../src/skin.ts'
import { parseZip, safePath, zipArchiveAsync } from '../src/skin-zip.ts'
import { normalizeArchive } from '../src/skin-zip-repair.ts'
import { crc32 } from '../src/zip-write.ts'
import { indexSkinFiles } from '../src/skin-file-index.ts'
import { withoutTextNoise } from '../src/skin-text.ts'

// Deterministic PRNG (mulberry32) for bounded property checks
function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ============================================================================
// INVARIANT CHECKS (INV-P01 .. INV-P05)
// ============================================================================

test('INV-P01: IniDocument.parse(s).toString() === s for arbitrary strings', () => {
  const edgeCases = [
    '',
    '\n',
    '\r\n',
    '\r',
    '\uFEFF[PANEL]\r\nKEY_NUM=1\r;comment\n#hash\nnoequals\n[S]\n  a = 1 \r\n',
    '[A]\nB=1\n[A]\nB=2',
    'key=val\n[unclosed\n[]=empty\n=nokey\n',
    '中文=测试\r\n[段1]\n表情=😀\n',
  ]
  for (const s of edgeCases) {
    assert.equal(IniDocument.parse(s, 'first').toString(), s)
    assert.equal(IniDocument.parse(s, 'last').toString(), s)
  }
  const next = rng(0x1a2b3c4d)
  const alphabet = ['[', ']', '=', ';', '#', '\r', '\n', ' ', '\t', 'A', '1', '中', '\uFEFF', ',']
  for (let trial = 0; trial < 300; trial++) {
    const len = Math.floor(next() * 120)
    let s = ''
    for (let i = 0; i < len; i++) s += alphabet[Math.floor(next() * alphabet.length)]
    assert.equal(IniDocument.parse(s).toString(), s)
  }
})

test('INV-P02: IniDocument.renumberSections produces contiguous indices without swap collision', () => {
  const swapped = IniDocument.parse('[KEY2]\nA=2\n[KEY1]\nA=1\n')
  const fileOrder = swapped.renumberSections('KEY', 'file')
  assert.deepEqual([...fileOrder.entries()], [['KEY2', 'KEY1'], ['KEY1', 'KEY2']])
  assert.equal(swapped.get('KEY1', 'A'), '2')
  assert.equal(swapped.get('KEY2', 'A'), '1')

  const zeroBased = IniDocument.parse('[KEY0]\nX=0\n[KEY5]\nX=5\n[KEY2]\nX=2\n')
  zeroBased.renumberSections('KEY', 'index')
  assert.deepEqual(zeroBased.sections(), ['KEY0', 'KEY2', 'KEY1'])
  assert.equal(zeroBased.get('KEY0', 'X'), '0')
  assert.equal(zeroBased.get('KEY1', 'X'), '2')
  assert.equal(zeroBased.get('KEY2', 'X'), '5')

  const next = rng(0x55aa1122)
  for (let trial = 0; trial < 100; trial++) {
    const count = 1 + Math.floor(next() * 12)
    const ids = new Set()
    while (ids.size < count) ids.add(Math.floor(next() * 40))
    const src = [...ids].map((n) => `[KEY${n}]\nV=${n}\n`).join('')
    for (const order of ['index', 'file']) {
      const doc = IniDocument.parse(src)
      doc.renumberSections('KEY', order)
      const nums = doc.sections().map((s) => Number(s.slice(3))).sort((a, b) => a - b)
      const expectedStart = order === 'file' ? 1 : Math.min(1, Math.min(...ids))
      assert.deepEqual(nums, Array.from({ length: count }, (_, i) => expectedStart + i))
    }
  }
})

test('INV-P03: crc32 IEEE 802.3 vector and zipArchiveAsync determinism + header consistency', async () => {
  assert.equal(crc32(strToU8('123456789')), 0xcbf43926)
  assert.equal(crc32(new Uint8Array(0)), 0x00000000)

  const files = {
    'Info.txt': strToU8('Name=Invariant\nSupportPlatform=A\n'),
    'res/empty.bin': new Uint8Array(0),
    'res/data.bin': Uint8Array.from({ length: 512 }, (_, i) => (i * 37) & 0xff),
  }
  const zipA = await zipArchiveAsync(files)
  const zipB = await zipArchiveAsync(files)
  assert.deepEqual(zipA, zipB, 'zipArchiveAsync must be byte-deterministic')

  const parsed = parseZip(zipA)
  assert.equal(parsed.entries.length, 3)
  const unpacked = unzipSync(zipA)
  for (const [name, expected] of Object.entries(files)) {
    assert.deepEqual(unpacked[name], expected)
    const entry = parsed.entries.find((e) => e.name === name)
    assert.ok(entry)
    const lv = new DataView(entry.local.buffer, entry.local.byteOffset, entry.local.byteLength)
    const cv = new DataView(entry.central.buffer, entry.central.byteOffset, entry.central.byteLength)
    assert.equal(lv.getUint32(14, true), crc32(expected))
    assert.equal(cv.getUint32(16, true), crc32(expected))
    assert.equal(entry.uncompressedSize, expected.length)
  }
})

test('INV-P04: SkinArchive.setText preserves UTF-8 BOM iff original had BOM', () => {
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8('Name=Orig\nSupportPlatform=A\n')])
  const withoutBom = strToU8('[PANEL]\nKEY_NUM=0\n')
  const archive = SkinArchive.open(zipSync({ 'Info.txt': withBom, 'port/gen.ini': withoutBom }, { level: 0 }), 'bds')

  assert.equal(archive.getText('Info.txt').startsWith('\uFEFF'), false)
  archive.setText('Info.txt', 'Name=Edited\nSupportPlatform=A\n')
  const editedInfo = archive.getBytes('Info.txt')
  assert.deepEqual([...editedInfo.subarray(0, 3)], [0xef, 0xbb, 0xbf])

  archive.setText('light/skin/port/gen.ini', '[PANEL]\nKEY_NUM=1\n')
  const editedGen = archive.getBytes('light/skin/port/gen.ini')
  assert.notDeepEqual([...editedGen.subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('INV-P05: withoutTextNoise is idempotent and always returns valid UTF-8 without trailing NULs', () => {
  const samples = [
    new Uint8Array([0xff, 0xfe, ...strToU8('[PANEL]\n'), 0, 0]),
    new Uint8Array([...strToU8('hello'), 0]),
    new Uint8Array([0xff, 0xfe, 0x41, 0x42]),
    new Uint8Array([0xff, 0xfe, 0x80, 0x81]), // invalid UTF-8 body -> undefined
    strToU8('clean utf8'),
  ]
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  for (const input of samples) {
    const cleaned = withoutTextNoise(input)
    if (cleaned !== undefined) {
      assert.doesNotThrow(() => utf8.decode(cleaned))
      assert.notEqual(cleaned.at(-1), 0)
      assert.equal(withoutTextNoise(cleaned), undefined, 'must be idempotent')
    }
  }
})

// ============================================================================
// REGRESSION TESTS FOR FIXED INVARIANTS (INV-P06 .. INV-P14)
// ============================================================================

test('INV-P06 [FIXED]: remove clears every duplicate across repeated sections in both modes', () => {
  const source = '[S]\nK=1\nK=2\n[T]\nK=other\n[S]\nK=3\nX=keep\n'
  for (const mode of ['first', 'last']) {
    const doc = IniDocument.parse(source, mode)
    const shared = IniDocument.parse(source, mode)
    const expected = mode === 'first' ? '1' : '3'
    assert.equal(doc.get('S', 'K'), expected)
    assert.equal(doc.remove('S', 'K'), true)
    assert.equal(doc.get('S', 'K'), undefined)
    assert.equal(doc.remove('S', 'K'), false)
    assert.equal(doc.toString(), '[S]\n[T]\nK=other\n[S]\nX=keep\n')
    assert.equal(shared.get('S', 'K'), expected)
    assert.equal(shared.toString(), source)

    doc.set('S', 'K', 'new')
    doc.appendSection('S', [{ key: 'K', value: 'again' }])
    assert.equal(doc.entries('S').length, 3)
    assert.equal(doc.get('S', 'K'), mode === 'first' ? 'new' : 'again')
    assert.equal(doc.remove('S', 'K'), true)
    assert.equal(doc.get('S', 'K'), undefined)
    assert.deepEqual(doc.entries('S'), [{ section: 'S', key: 'X', value: 'keep' }])
    assert.equal(doc.get('T', 'K'), 'other')
  }
})

test('INV-P07 [FIXED]: NUL in a section or key never aliases another entry', () => {
  for (const mode of ['first', 'last']) {
    const doc = IniDocument.parse('[A]\nB\0C=1\n[A\0B]\nC=2\n', mode)
    assert.equal(doc.get('A', 'B\0C'), '1')
    assert.equal(doc.get('A\0B', 'C'), '2')
    doc.set('A\0B', 'C', 'updated')
    assert.equal(doc.get('A', 'B\0C'), '1')
    assert.equal(doc.remove('A', 'B\0C'), true)
    assert.equal(doc.get('A', 'B\0C'), undefined)
    assert.equal(doc.get('A\0B', 'C'), 'updated')
    doc.set('A', 'B\0C', 'new')
    assert.equal(doc.get('A', 'B\0C'), 'new')
    assert.equal(doc.get('A\0B', 'C'), 'updated')
  }
})

test('INV-P08 [FIXED]: IniDocument.set and appendSection reject newline/delimiter injection and preserve reparse round-trip', () => {
  const doc = IniDocument.parse('[S]\nA=1\n')
  assert.throws(() => doc.set('S', 'A', '1\nB=2'), RangeError)
  assert.throws(() => doc.set('S', 'A', '1\rB=2'), RangeError)
  assert.throws(() => doc.set('S', 'A=B', '1'), RangeError)
  assert.throws(() => doc.set('S', 'A\nB', '1'), RangeError)
  assert.throws(() => doc.set('S', ';comment', '1'), RangeError)
  assert.throws(() => doc.appendSection('S]\n[EVIL', [{ key: 'X', value: '1' }]), RangeError)
  assert.throws(() => doc.appendSection('S2', [{ key: 'K', value: '1\nX=2' }]), RangeError)
  assert.equal(doc.hasSection('S2'), false, 'failed appendSection must not partially mutate document')
  const reparsed = IniDocument.parse(doc.toString())
  assert.equal(doc.get('S', 'A'), '1')
  assert.equal(reparsed.get('S', 'A'), '1')
  assert.equal(reparsed.get('S', 'B'), undefined)

  assert.equal(doc.set('S', 'A', 'safe,value=with=equals'), true)
  const reparsedOk = IniDocument.parse(doc.toString())
  assert.equal(reparsedOk.get('S', 'A'), 'safe,value=with=equals')
})

test('INV-P09 [FIXED]: parseXmlPlist never throws on malformed numeric entities and decodes decimal/hex entities', () => {
  assert.doesNotThrow(() => parseXmlPlist(strToU8('<plist><string>&#999999999;</string></plist>')))
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#999999999;</string></plist>')), undefined)
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#x110000;</string></plist>')), undefined)
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#xD800;</string></plist>')), undefined)
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#55296;</string></plist>')), undefined)
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#0;</string></plist>')), undefined)
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#x41;&#X42;&#67;</string></plist>')), 'ABC')
  assert.equal(parseXmlPlist(strToU8('<plist><string>&amp;lt;&#38;amp;</string></plist>')), '&lt;&amp;')
  assert.equal(parseXmlPlist(strToU8('<plist><string>&#x1F600;</string></plist>')), '😀')
})

test('INV-P10 [FIXED]: parseXmlPlist preserves siblings after <true></true>/<false></false> and prevents __proto__ mutation', () => {
  const dict = parseXmlPlist(strToU8(
    '<plist><dict><key>a</key><true></true><key>b</key><false></false><key>c</key><string>ok</string></dict></plist>',
  ))
  assert.deepEqual(dict, { a: true, b: false, c: 'ok' })
  assert.deepEqual(
    parseXmlPlist(strToU8('<plist><array><true></true><false></false><integer>7</integer></array></plist>')),
    [true, false, 7],
  )

  const proto = parseXmlPlist(strToU8('<plist><dict><key>__proto__</key><dict><key>polluted</key><true/></dict></dict></plist>'))
  assert.equal(Object.hasOwn(proto, '__proto__'), true)
  assert.equal(Object.getPrototypeOf(proto), Object.prototype)
  assert.equal(proto.polluted, undefined)
  assert.deepEqual(proto['__proto__'], { polluted: true })
})

test('INV-P11 [FIXED]: normalizeArchive bounds-checks oversized/truncated ZIP64 extra fields without throwing', () => {
  const base = zipSync({ 'a.txt': strToU8('hi') }, { level: 0 })
  const dv = new DataView(base.buffer, base.byteOffset, base.byteLength)
  const eocd = base.length - 22
  const cdOff = dv.getUint32(eocd + 16, true)
  const nameLen = dv.getUint16(cdOff + 28, true)
  const extra = new Uint8Array([0x01, 0x00, 0xff, 0xff])
  const patched = new Uint8Array(base.length + 4)
  const cdInsert = cdOff + 46 + nameLen
  patched.set(base.subarray(0, cdInsert), 0)
  patched.set(extra, cdInsert)
  patched.set(base.subarray(cdInsert), cdInsert + 4)
  const pv = new DataView(patched.buffer)
  pv.setUint32(cdOff + 24, 0xffffffff, true)
  pv.setUint16(cdOff + 30, 4, true)
  const newEocd = patched.length - 22
  pv.setUint32(newEocd + 12, pv.getUint32(newEocd + 12, true) + 4, true)
  const normalized = normalizeArchive(patched)
  assert.ok(normalized instanceof Uint8Array)
  assert.equal(strFromU8(SkinArchive.open(normalized).getBytes('a.txt')), 'hi')
})

test('INV-P12 [FIXED]: unpackArchiveSync and indexSkinFiles reject CRC-32 corrupted payloads', () => {
  const bytes = zipSync({ 'Info.txt': strToU8('Name=Ok\n'), 'res/a.txt': strToU8('hello') }, { level: 0 })
  const corrupted = bytes.slice()
  const payloadOffset = Buffer.from(corrupted).indexOf('hello')
  assert.ok(payloadOffset >= 0)
  corrupted[payloadOffset] = 0x58 // 'X' without updating CRC32
  assert.throws(() => SkinArchive.open(corrupted), /CRC-32/)
  const indexed = indexSkinFiles(corrupted)
  assert.ok(indexed)
  assert.throws(() => indexed.files.get('res/a.txt').read(), /CRC-32/)
})

test('INV-P13 [FIXED]: open and openAsync recover the same files when both EOCD counts are zero', async () => {
  const bytes = zipSync({ 'Info.txt': strToU8('Name=Test\nSupportPlatform=A\n'), 'port/gen.ini': strToU8('[PANEL]\n') }, { level: 0 })
  const forged = bytes.slice()
  const dv = new DataView(forged.buffer)
  const eocd = forged.length - 22
  dv.setUint16(eocd + 8, 0, true)
  dv.setUint16(eocd + 10, 0, true)

  const syncArchive = SkinArchive.open(forged)
  const asyncArchive = await SkinArchive.openAsync(forged)
  const streamed = await SkinArchive.openAsync(forged, undefined, () => {})
  assert.deepEqual(asyncArchive.names(), ['Info.txt', 'light/skin/port/gen.ini'])
  assert.deepEqual(syncArchive.names(), asyncArchive.names())
  assert.deepEqual(streamed.names(), asyncArchive.names())
  for (const name of asyncArchive.names()) {
    assert.deepEqual(syncArchive.getBytes(name), asyncArchive.getBytes(name))
    assert.deepEqual(streamed.getBytes(name), asyncArchive.getBytes(name))
  }

  // A real empty archive can be longer than the 22-byte EOCD if it has a comment.
  const comment = strToU8('abc')
  const empty = new Uint8Array([...zipSync({}), ...comment])
  new DataView(empty.buffer).setUint16(20, comment.length, true)
  assert.deepEqual(SkinArchive.open(empty).names(), [])
  assert.deepEqual((await SkinArchive.openAsync(empty)).names(), [])
})

test('INV-P14 [FIXED]: bds-single preserves canonicalToRaw injectivity and names()<=>hasFile() coherence', () => {
  const bytes = zipSync({ 'Info.txt': strToU8('Name=Orig\nSupportPlatform=A\n'), 'port/gen.ini': strToU8('[PANEL]\n') }, { level: 0 })
  const archive = SkinArchive.open(bytes, 'bds')
  archive.setBytes('light/skin/Info.txt', strToU8('Name=Clobbered\n'))
  assert.equal(archive.getText('Info.txt'), 'Name=Orig\nSupportPlatform=A\n')
  assert.equal(archive.getText('light/skin/Info.txt'), 'Name=Clobbered\n')
  assert.notEqual(archive.sourcePath('Info.txt'), archive.sourcePath('light/skin/Info.txt'))

  for (const name of archive.names()) assert.equal(archive.hasFile(name), true)

  archive.delete('light/skin/Info.txt')
  assert.equal(archive.names().includes('light/skin/Info.txt'), false)
  assert.equal(archive.hasFile('light/skin/Info.txt'), false)
  assert.equal(archive.names().includes('Info.txt'), true)
  assert.equal(archive.hasFile('Info.txt'), true)
  assert.equal(archive.getText('Info.txt'), 'Name=Orig\nSupportPlatform=A\n')
})

test('INV-P08 等号后的空白归入前缀，更新、插入和追加的内存值均与重读一致', () => {
  const doc = IniDocument.parse('[S]\nA =  x\n')
  doc.set('S', 'A', '  hello ')
  doc.set('S', 'B', '\tvalue')
  doc.appendSection('T', [{ key: 'C', value: '\u3000value' }])
  assert.equal(doc.toString(), '[S]\nA =  hello \nB=value\n[T]\nC=value\n')
  assert.deepEqual(doc.entries(), IniDocument.parse(doc.toString()).entries())
  assert.equal(doc.set('S', 'A', '  hello '), false)
})
