import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { SkinArchive } from "../src/skin.ts"
import { IniDocument } from "../src/ini.ts"
import { isZipEntryEncrypted, parseZip, readArchiveEntry } from "../src/skin-zip.ts"
import { AtlasResolver } from "../src/atlas.ts"
import { encodePng } from "../src/ssf/ssf-png.ts"

const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50

test('打开普通 ZIP 后按需读取，源数组修改不影响文档，同格式保存保留未编辑资源的压缩数据', async () => {
  const picture = new Uint8Array(64 * 1024).fill(42)
  const bytes = zipSync({ 'Info.txt': strToU8('Name=original'), 'light/res/unused.png': picture })
  const originalEntry = parseZip(bytes).entries.find(entry => entry.name === 'light/res/unused.png').local.slice()
  const progress = []
  const archive = await SkinArchive.openAsync(bytes, 'bds', fraction => progress.push(fraction))
  bytes.fill(0)
  const path = 'light/skin/res/unused.png'
  assert.deepEqual(progress, [1])
  assert.ok(archive.hasFile(path) && archive.isImage(path))
  archive.setText('Info.txt', 'Name=edited')
  const output = await archive.toBytesAsync('bds')
  assert.deepEqual(parseZip(output).entries.find(entry => entry.name === 'light/res/unused.png').local, originalEntry)
  assert.deepEqual(archive.getBytes(path), picture)
  assert.equal(archive.getBytes(path), archive.getBytes(path))
})

test('直接从文件建档保持格式、隔离输入，首次同步和异步导出都写入完整文件', async () => {
  const files = new Map([
    ['Info.txt', strToU8('Name=from files\n')],
    ['light/port/py_26.ini', strToU8('[KEY1]\nCENTER=a\n')],
  ])
  const archive = SkinArchive.fromFiles(files, 'bds')
  files.get('Info.txt')[0] = 0
  assert.equal(archive.format, 'bds')
  assert.equal(archive.infoField('Name'), 'from files')
  assert.equal(archive.changed.size, 0)
  for (const bytes of [archive.toBytes(), await archive.toBytesAsync()]) {
    const opened = SkinArchive.open(bytes, 'bds')
    assert.equal(opened.infoField('Name'), 'from files')
    assert.equal(opened.getText('light/skin/port/py_26.ini'), '[KEY1]\nCENTER=a\n')
  }
  archive.setText('Info.txt', 'Name=edited\n')
  const saved = await archive.toBytesAsync()
  archive.markSaved(saved)
  assert.equal(archive.changed.size, 0)
  assert.equal(SkinArchive.open(await archive.toBytesAsync(), 'bds').infoField('Name'), 'edited')
  assert.throws(() => SkinArchive.fromFiles(new Map([['../bad', new Uint8Array()]])), /不安全路径/)
  assert.throws(() => SkinArchive.fromFiles(new Map(Array.from({ length: 5001 }, (_, i) => [`file${i}`, new Uint8Array()]))), /过多文件/)
})

test('unpacked source files use the unpacked byte limit, not a temporary ZIP limit', () => {
  const tile = new Uint8Array(1024 * 1024).fill(7)
  const files = Array.from({ length: 65 }, (_, i) => ({ path: `light/res/tile${i}.png`, data: tile }))
  const archive = SkinArchive.fromSourceFiles(files)
  tile[0] = 0
  assert.equal(archive.format, 'bds')
  assert.equal(archive.sourceByteLength(), 65 * 1024 * 1024)
  assert.equal(archive.getBytes('light/skin/res/tile64.png')[0], 7)
})

function sampleArchive(level = 0) {
  return zipSync({
    'Info.txt': strToU8('AtomSkinName=test'),
    'light/port/gen.ini': strToU8('[PANEL]\nSIZE=480,320'),
    'light/port/py_9.ini': strToU8('[PANEL]\nSIZE=480,320'),
    'light/port/res/default.css': strToU8('[GLOBAL]\n'),
  }, { level })
}

function dataView(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function endOffset(bytes) {
  const view = dataView(bytes)
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (view.getUint32(offset, true) === END_SIGNATURE) return offset
  }
  throw new Error('missing EOCD')
}

// Some Android packers write 0 into the per-disk entry count and leave the total intact.
function clearPerDiskCount(bytes) {
  const view = dataView(bytes)
  const offset = endOffset(bytes)
  view.setUint16(offset + 4, 1, true)
  view.setUint16(offset + 6, 1, true)
  view.setUint16(offset + 8, 0, true)
}

// Third-party "encrypted" packers keep valid local headers but break the central directory.
function breakCentralMethods(bytes) {
  const view = dataView(bytes)
  for (let offset = 0; offset + 46 <= bytes.length; offset++) {
    if (view.getUint32(offset, true) === CENTRAL_SIGNATURE) view.setUint16(offset + 10, 0xffff, true)
  }
}

test('百度单外观新增深色后，保存和重开保留两套独立资源', async () => {
  for (const [format, prefix, file, platform] of [
    ['bdi', 'skin/', 'port/py_26.ini', 'I'],
    ['bds', '', 'port/py_26.ini', 'A'],
    ['bda', '', 'port/appearanceConfig', 'A'],
    ['bda', 'skin_light/', 'port/appearanceConfig', 'I'],
  ]) {
    const archive = SkinArchive.open(zipSync({
      [`${prefix}${file}`]: strToU8('light'),
      [`${format === 'bdi' ? 'skin/' : ''}Info.txt`]: strToU8(`SupportPlatform=${platform}\n`),
    }), format)
    const light = `light/skin/${file}`
    const dark = `dark/skin/${file}`
    archive.setBytes(dark, strToU8('dark'))
    assert.equal(archive.canonicalSourcePath(archive.sourcePath(dark)), dark)
    assert.deepEqual(archive.getBytes(light), strToU8('light'))
    for (const bytes of [archive.toBytes(format), await archive.toBytesAsync(format)]) {
      const reopened = SkinArchive.open(bytes, format)
      assert.deepEqual(reopened.getBytes(light), strToU8('light'))
      assert.deepEqual(reopened.getBytes(dark), strToU8('dark'))
      assert.match(reopened.getText('Info.txt'), /SupportDarkMode=1/)
    }
    archive.markSaved(await archive.toBytesAsync(format), format)
    archive.delete(dark)
    const undone = SkinArchive.open(await archive.toBytesAsync(format), format)
    assert.deepEqual(undone.getBytes(light), strToU8('light'))
    assert.equal(undone.getBytes(dark), undefined)
  }
})

test('BDS 单外观创建深色后，从源码工作区重开能识别两套外观', async () => {
  const light = 'light/skin/port/def_9.ini'
  const dark = 'dark/skin/port/def_9.ini'
  const archive = SkinArchive.fromFiles(new Map([['port/def_9.ini', strToU8('light')]]))
  archive.setText(dark, 'dark')
  const reopened = SkinArchive.fromSourceFiles(archive.sourceFiles())
  assert.deepEqual(reopened.names(), [dark, light])
  assert.equal(reopened.sourcePath(dark), archive.sourcePath(dark))
  assert.equal(reopened.canonicalSourcePath(reopened.sourcePath(dark)), dark)

  reopened.setText(dark, 'edited dark')
  const saved = SkinArchive.open(await reopened.toBytesAsync('bds'))
  assert.equal(saved.sourcePath(dark), 'dark/port/def_9.ini')
  assert.equal(saved.getText(dark), 'edited dark')
  assert.equal(saved.getText(light), 'light')
})

test('opens a well formed archive', async () => {
  const archive = await SkinArchive.openAsync(sampleArchive())
  assert.deepEqual(archive.names(), [
    'Info.txt',
    'light/skin/port/gen.ini',
    'light/skin/port/py_9.ini',
    'light/skin/port/res/default.css',
  ])
})

test('a BDS with a second skin tree uses the Android root layouts and preserves both trees on save', async () => {
  const bytes = zipSync({
    'Info.txt': strToU8('Name=Legacy\r\nSupportPlatform=A\r\n'),
    'port/py_26.ini': strToU8('[KEY1]\nCENTER=a\n'),
    'skin/Info.txt': strToU8('Name=Copied skin\n'),
    'skin/port/py_26.ini': strToU8('[KEY1]\nCENTER=b\n'),
  })
  const path = 'light/skin/port/py_26.ini'
  for (const archive of [SkinArchive.open(bytes), await SkinArchive.openAsync(bytes, 'bds')]) {
    assert.equal(archive.format, 'bds')
    assert.equal(archive.readIni(path).get('KEY1', 'CENTER'), 'a')
    assert.equal(archive.sourcePath(path), 'port/py_26.ini')
    archive.setText(path, '[KEY1]\nCENTER=c\n')
    const saved = SkinArchive.open(await archive.toBytesAsync('bds'))
    assert.equal(saved.readIni(path).get('KEY1', 'CENTER'), 'c')
    assert.equal(saved.readIni('skin/port/py_26.ini').get('KEY1', 'CENTER'), 'b')
  }
})

test('opens an archive whose EOCD per-disk entry count is zero', async () => {
  const bytes = sampleArchive()
  clearPerDiskCount(bytes)
  const archive = await SkinArchive.openAsync(bytes)
  assert.equal(archive.names().length, 4)
  assert.equal(archive.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
})

test('falls back to local file headers when the central directory is unusable', async () => {
  const bytes = sampleArchive()
  clearPerDiskCount(bytes)
  breakCentralMethods(bytes)
  const archive = await SkinArchive.openAsync(bytes)
  assert.equal(archive.names().length, 4)
  assert.equal(archive.getText('light/skin/port/gen.ini'), '[PANEL]\nSIZE=480,320')
})

// The 塔塔 BDI packer flags every entry "encrypted + data descriptor" (9) yet writes no descriptor;
// fflate's streaming Unzip then dropped the last 12 bytes of each file and the key sounds broke.
function flagMissingDataDescriptors(bytes) {
  const view = dataView(bytes)
  for (let offset = 0; offset + 46 <= bytes.length; offset++) {
    const signature = view.getUint32(offset, true)
    if (signature === LOCAL_SIGNATURE) view.setUint16(offset + 6, 9, true)
    if (signature === CENTRAL_SIGNATURE) view.setUint16(offset + 8, 9, true)
  }
}

test('keeps whole files when entries claim a data descriptor that is not there', async () => {
  for (const breakCentral of [false, true]) {
    const bytes = sampleArchive()
    flagMissingDataDescriptors(bytes)
    if (breakCentral) breakCentralMethods(bytes)
    const archive = await SkinArchive.openAsync(bytes, undefined, () => {})
    assert.equal(archive.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
    assert.equal(archive.getText('light/skin/port/res/default.css'), '[GLOBAL]\n')
  }
})

// Anti-extraction packers (seen in 赫本有只喵の极简绿m.bds) write 0xFFFFFFFF for every central
// directory size and local offset without a ZIP64 record; the skin used to fail with "超过 256 MB".
function poisonCentralSizes(bytes) {
  const view = dataView(bytes)
  for (let offset = 0; offset + 46 <= bytes.length; offset++) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) continue
    for (const field of [20, 24, 42]) view.setUint32(offset + field, 0xffffffff, true)
  }
}

test('recovers central directory sizes and offsets from local headers', async () => {
  const bytes = sampleArchive()
  poisonCentralSizes(bytes)
  for (const archive of [SkinArchive.open(bytes), await SkinArchive.openAsync(bytes), await SkinArchive.openAsync(bytes, undefined, () => {})]) {
    assert.equal(archive.names().length, 4)
    assert.equal(archive.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
  }
  const archive = await SkinArchive.openAsync(bytes)
  archive.setText('Info.txt', 'AtomSkinName=changed')
  const saved = await SkinArchive.openAsync(await archive.toBytesAsync('bds'))
  assert.equal(saved.getText('Info.txt'), 'AtomSkinName=changed')
})

// Some anti-extraction packers poison the central directory and also flag every entry "encrypted";
// the local headers stay sane, so the flag is a decoy (seen in JM馨-萌度可爱.bds).
function markCentralEncrypted(bytes, local = false) {
  const view = dataView(bytes)
  for (let offset = 0; offset + 46 <= bytes.length; offset++) {
    const signature = view.getUint32(offset, true)
    if (local && signature === LOCAL_SIGNATURE) view.setUint16(offset + 6, view.getUint16(offset + 6, true) | 1, true)
    if (signature === CENTRAL_SIGNATURE) view.setUint16(offset + 8, view.getUint16(offset + 8, true) | 1, true)
  }
}

test('recovers a poisoned central directory whose entries fake an encryption flag', async () => {
  const bytes = sampleArchive()
  poisonCentralSizes(bytes)
  markCentralEncrypted(bytes)
  for (const archive of [SkinArchive.open(bytes), await SkinArchive.openAsync(bytes)]) {
    assert.equal(archive.names().length, 4)
    assert.equal(archive.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
  }
  const archive = await SkinArchive.openAsync(bytes)
  // The repaired ZIP must be readable and free of the decoy encryption bits, even without edits.
  for (const saved of [archive.toBytes('bds'), await archive.toBytesAsync('bds')]) {
    const entries = parseZip(saved).entries
    assert.equal(entries.length, 4)
    assert.equal(entries.filter(isZipEntryEncrypted).length, 0)
    assert.equal(SkinArchive.open(saved, 'bds').getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
  }
  const bdi = SkinArchive.open(await archive.toBytesAsync('bdi'), 'bdi')
  assert.equal(bdi.format, 'bdi')
  assert.equal(bdi.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
  assert.equal(bdi.getText('light/skin/port/res/default.css'), '[GLOBAL]\n')
})

// Anti-extraction packers (seen in 微光 9.0.bdi) leave the central directory otherwise intact
// but flag every entry "encrypted"; the local headers and the data are clean.
test('clears decoy encryption flags that the packer writes only into the central directory', async () => {
  const bytes = sampleArchive()
  markCentralEncrypted(bytes)
  for (const archive of [SkinArchive.open(bytes), await SkinArchive.openAsync(bytes)]) {
    assert.equal(archive.names().length, 4)
    assert.deepEqual(archive.zipEncryptedPaths(), [])
  }
  const archive = await SkinArchive.openAsync(bytes)
  archive.setText('Info.txt', 'AtomSkinName=decoy')
  // Same-format save reuses the untouched entries: the decoy must not be written back either.
  for (const saved of [archive.toBytes('bds'), await archive.toBytesAsync('bds')]) {
    const entries = parseZip(saved).entries
    assert.equal(entries.filter(isZipEntryEncrypted).length, 0)
    assert.equal(SkinArchive.open(saved, 'bds').getText('Info.txt'), 'AtomSkinName=decoy')
  }
  // Converting to another format works without any edit.
  const converted = SkinArchive.open(await archive.toBytesAsync('bdi'), 'bdi')
  assert.equal(converted.format, 'bdi')
  assert.equal(converted.getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
})

test('rebuilds from the opened content when the local headers also carry an encryption marker', async () => {
  const bytes = sampleArchive()
  poisonCentralSizes(bytes)
  markCentralEncrypted(bytes, true)
  const archive = await SkinArchive.openAsync(bytes)
  // 能打开说明内容已经解出来了：导出按解包结果重新压缩，不再被源包标记挡住。
  const bdi = await archive.toBytesAsync('bdi')
  assert.deepEqual(parseZip(bdi).entries.filter(isZipEntryEncrypted), [])
  assert.equal(SkinArchive.open(bdi, 'bdi').getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
})

// Palm 的打包器把真实大小写进中央目录的 ZIP64 extra 字段，却不写 ZIP64 结束记录，
// fflate 因此不会读到实际大小，可能误报“超过 256 MB”。
function zip64Archive() {
  const entries = [
    ['Info.txt', strToU8('AtomSkinName=zip64')],
    ['light/port/py_9.ini', strToU8('[PANEL]\nSIZE=480,320')],
  ]
  const parts = []
  const centrals = []
  let offset = 0
  for (const [name, data] of entries) {
    const nameBytes = strToU8(name)
    const compressed = deflateSync(data)
    const header = new Uint8Array(30 + nameBytes.length + 20)
    const headerView = dataView(header)
    headerView.setUint32(0, LOCAL_SIGNATURE, true)
    headerView.setUint16(4, 45, true)
    headerView.setUint16(6, 0x08, true)
    headerView.setUint16(8, 8, true)
    headerView.setUint32(18, 0xffffffff, true)
    headerView.setUint32(22, 0xffffffff, true)
    headerView.setUint16(26, nameBytes.length, true)
    headerView.setUint16(28, 20, true)
    header.set(nameBytes, 30)
    // 本地头里的 ZIP64 占位全是 0，真实大小在数据描述符里。
    headerView.setUint16(30 + nameBytes.length, 1, true)
    headerView.setUint16(32 + nameBytes.length, 16, true)
    const descriptor = new Uint8Array(24)
    const descriptorView = dataView(descriptor)
    descriptorView.setUint32(0, 0x08074b50, true)
    descriptorView.setUint32(8, compressed.length, true)
    descriptorView.setUint32(16, data.length, true)
    const central = new Uint8Array(46 + nameBytes.length + 20)
    const centralView = dataView(central)
    centralView.setUint32(0, CENTRAL_SIGNATURE, true)
    centralView.setUint16(4, 45, true)
    centralView.setUint16(6, 45, true)
    centralView.setUint16(8, 0x08, true)
    centralView.setUint16(10, 8, true)
    centralView.setUint32(20, 0xffffffff, true)
    centralView.setUint32(24, 0xffffffff, true)
    centralView.setUint32(42, offset, true)
    centralView.setUint16(28, nameBytes.length, true)
    centralView.setUint16(30, 20, true)
    central.set(nameBytes, 46)
    const extra = 46 + nameBytes.length
    centralView.setUint16(extra, 1, true)
    centralView.setUint16(extra + 2, 16, true)
    centralView.setUint32(extra + 4, data.length, true)
    centralView.setUint32(extra + 12, compressed.length, true)
    parts.push(header, compressed, descriptor)
    centrals.push(central)
    offset += header.length + compressed.length + descriptor.length
  }
  const end = new Uint8Array(22)
  const endView = dataView(end)
  endView.setUint32(0, END_SIGNATURE, true)
  endView.setUint16(8, entries.length, true)
  endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centrals.reduce((total, part) => total + part.length, 0), true)
  endView.setUint32(16, offset, true)
  const all = [...parts, ...centrals, end]
  const bytes = new Uint8Array(all.reduce((total, part) => total + part.length, 0))
  let position = 0
  for (const part of all) {
    bytes.set(part, position)
    position += part.length
  }
  return bytes
}

test('recovers ZIP64 central directory sizes without a ZIP64 end record', async () => {
  const bytes = zip64Archive()
  for (const archive of [SkinArchive.open(bytes), await SkinArchive.openAsync(bytes)]) {
    assert.equal(archive.names().length, 2)
    assert.equal(archive.getText('Info.txt'), 'AtomSkinName=zip64')
    assert.equal(archive.getText('light/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
  }
  const archive = await SkinArchive.openAsync(bytes)
  archive.setText('Info.txt', 'AtomSkinName=saved')
  const saved = await SkinArchive.openAsync(await archive.toBytesAsync('bds'))
  assert.equal(saved.getText('Info.txt'), 'AtomSkinName=saved')
})

test('keeps edits made after the saved bytes were produced dirty', async () => {
  const archive = SkinArchive.open(sampleArchive())
  archive.setText('Info.txt', 'AtomSkinName=first')
  const revision = archive.revision
  const savedBytes = await archive.toBytesAsync('bds')
  archive.setText('Info.txt', 'AtomSkinName=second')
  archive.markSaved(savedBytes, 'bds', revision)
  assert.ok(archive.changed.has('Info.txt'))
  assert.equal(archive.getText('Info.txt'), 'AtomSkinName=second')
  assert.equal(SkinArchive.open(savedBytes, 'bds').getText('Info.txt'), 'AtomSkinName=first')
})
test('undo during a save compares against the written archive rather than leaving a false dirty mark', async () => {
  const archive = SkinArchive.open(sampleArchive())
  archive.setText('Info.txt', 'AtomSkinName=first')
  const revision = archive.revision
  const savedBytes = await archive.toBytesAsync('bds')
  archive.setText('Info.txt', 'AtomSkinName=second')
  archive.setText('Info.txt', 'AtomSkinName=first')
  archive.markSaved(savedBytes, 'bds', revision)
  assert.equal(archive.changed.size, 0)
})

test('opens an archive without any entries', async () => {
  const archive = await SkinArchive.openAsync(zipSync({}))
  assert.deepEqual(archive.names(), [])
})

test('reports progress while unpacking the fallback path', async () => {
  const bytes = sampleArchive()
  clearPerDiskCount(bytes)
  breakCentralMethods(bytes)
  const seen = []
  const archive = await SkinArchive.openAsync(bytes, undefined, (value) => seen.push(value))
  assert.equal(archive.names().length, 4)
  assert.equal(seen.at(-1), 1)
})

test('reads one entry straight from its local file header', () => {
  const bytes = zipSync({
    'Info.txt': strToU8('AtomSkinName=test'),
    '__MACOSX/._demo.png': strToU8('junk'),
    'dark/skin/demo.png': strToU8('demo-bytes'),
  }, { level: 6 })
  const entry = readArchiveEntry(bytes, (name) => name === 'dark/skin/demo.png')
  assert.equal(entry?.name, 'dark/skin/demo.png')
  assert.equal(new TextDecoder().decode(entry.data), 'demo-bytes')
})

test('reads a stored entry without touching the bytes around it', () => {
  const bytes = zipSync({ 'demo.png': strToU8('demo-bytes') }, { level: 0 })
  const entry = readArchiveEntry(bytes, (name) => name === 'demo.png')
  assert.equal(new TextDecoder().decode(entry?.data), 'demo-bytes')
})

test('gives up when a local header defers sizes to a data descriptor', () => {
  const bytes = zipSync({ 'demo.png': strToU8('demo-bytes') }, { level: 0 })
  const view = dataView(bytes)
  for (let offset = 0; offset + 30 <= bytes.length; offset++) {
    if (view.getUint32(offset, true) === LOCAL_SIGNATURE) view.setUint16(offset + 6, 0x08, true)
  }
  assert.equal(readArchiveEntry(bytes, (name) => name === 'demo.png'), undefined)
})

test('returns nothing when no entry matches', () => {
  assert.equal(readArchiveEntry(sampleArchive(), (name) => name === 'demo.png'), undefined)
})

test('sxi thumbnails use the root preview.png over per-appearance demo images', async () => {
  globalThis.window ??= globalThis
  const { archiveDemoImage } = await import('../src/template-preview.ts')
  const bytes = zipSync({
    'dark/skin/demo.png': strToU8('dark-demo'),
    'preview.png': strToU8('sxi-preview'),
  }, { level: 0 })
  assert.equal(await (await archiveDemoImage(bytes)).text(), 'sxi-preview')
})

test('BDI → BDS preserves the normal, pressed and panel artwork of an out-of-order atlas', async () => {
  const til = '\uFEFF[GLOBAL]\r\nTILE_NUM=12\r\n[IMG12]\r\nSOURCE_RECT=0,0,1,1\r\n[IMG3]\r\nSOURCE_RECT=1,0,1,1\r\n[IMG1]\r\nSOURCE_RECT=0,1,2,1\r\n'
  const view = '[PANEL]\nSIZE=2,1\nBACK_STYLE=2\n[KEY1]\nVIEW_RECT=0,0,1,1\nBACK_STYLE=1\nCENTER=a\n'
  const css = '[STYLE1]\nNM_IMG=atlas,1\nHL_IMG=atlas,2\n[STYLE2]\nNM_IMG=atlas,3\n'
  const png = encodePng({ width: 2, height: 2, data: new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255,
  ]) })
  const path = 'light/skin/res/atlas'
  const source = SkinArchive.open(zipSync({
    'skin/Info.txt': strToU8('Name=plain synthetic atlas'),
    'skin/light/skin/port/py_26.ini': strToU8(view),
    'skin/light/skin/res/default.css': strToU8(css),
    [`skin/${path}.til`]: strToU8(til),
    [`skin/${path}.png`]: png,
  }), 'bdi')
  const rects = (archive) => {
    const atlas = new AtlasResolver(archive, 'light', 'port')
    return [atlas.sourceRect('1', false), atlas.sourceRect('1', true), atlas.sourceRect('2', false)]
  }
  assert.deepEqual(rects(source), [[0, 0, 1, 1], [1, 0, 1, 1], [0, 1, 2, 1]])
  for (const bytes of [source.toBytes('bds'), await source.toBytesAsync('bds')]) {
    const result = SkinArchive.open(bytes, 'bds')
    assert.deepEqual(rects(result), rects(source))
    assert.deepEqual(result.getBytes(`${path}.png`), png)
    assert.equal(result.getText('light/skin/port/py_26.ini'), view)
    assert.equal(result.getText('light/skin/res/default.css'), css)
    assert.deepEqual(result.getBytes(`${path}.til`), strToU8(
      '\uFEFF[GLOBAL]\r\nTILE_NUM=3\r\n[IMG1]\r\nSOURCE_RECT=0,0,1,1\r\n[IMG2]\r\nSOURCE_RECT=1,0,1,1\r\n[IMG3]\r\nSOURCE_RECT=0,1,2,1\r\n',
    ))
  }
  assert.deepEqual(source.getBytes(`${path}.til`), strToU8(til))
})

test('BDI → BDS drops a stray UTF-16LE BOM and a trailing NUL from text files', async () => {
  const noisy = (text) => new Uint8Array([0xff, 0xfe, ...strToU8(text), 0])
  const til = '[GLOBAL]\r\nTILE_NUM=2\r\n\r\n[IMG2]\r\nSOURCE_RECT=0,0,1,1\r\n\r\n[IMG1]\r\nSOURCE_RECT=0,1,2,1\r\n'
  const panel = '[PANEL]\nSIZE=2,1\nKEY_NUM=1\n\n[KEY1]\nVIEW_RECT=0,0,1,1\nCENTER=a\n'
  const css = '[GLOBAL]\nSTYLE_NUM=1\n\n[STYLE1]\nNM_COLOR=ff000000\n'
  const png = encodePng({ width: 2, height: 2, data: new Uint8Array(2 * 2 * 4).fill(255) })
  const source = SkinArchive.open(zipSync({
    'skin/Info.txt': strToU8('Name=noisy text'),
    'skin/light/skin/port/py_26.ini': noisy(panel),
    'skin/light/skin/res/default.css': noisy(css),
    'skin/light/skin/res/atlas.til': noisy(til),
    'skin/light/skin/res/atlas.png': png,
  }), 'bdi')
  for (const bytes of [source.toBytes('bds'), await source.toBytesAsync('bds')]) {
    const result = SkinArchive.open(bytes, 'bds')
    const tile = result.getBytes('light/skin/res/atlas.til')
    assert.ok(!tile.includes(0))
    assert.equal(tile[0], '['.charCodeAt(0))
    assert.equal(strFromU8(tile), '[GLOBAL]\r\nTILE_NUM=2\r\n\r\n[IMG1]\r\nSOURCE_RECT=0,0,1,1\r\n\r\n[IMG2]\r\nSOURCE_RECT=0,1,2,1\r\n')
    for (const path of ['light/skin/port/py_26.ini', 'light/skin/res/default.css']) {
      const text = result.getText(path)
      assert.ok(!text.includes('\uFFFD'))
      assert.ok(text.startsWith('['))
    }
  }
  assert.equal(source.getText('light/skin/port/py_26.ini'), panel)
  assert.equal(IniDocument.parse(source.getText('light/skin/port/py_26.ini')).get('PANEL', 'SIZE'), '2,1')
  assert.equal(source.getText('light/skin/res/default.css'), css)
  assert.equal(source.getText('light/skin/res/atlas.til'), til)
  assert.deepEqual(source.getBytes('light/skin/res/atlas.til'), noisy(til))
})

test('BDI → BDS still rejects a real UTF-16 tile table instead of silently keeping NUL bytes', () => {
  const utf16 = Uint8Array.from([0xff, 0xfe, ...Array.from('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,1,1\n').flatMap((char) => [char.charCodeAt(0), 0])])
  const source = SkinArchive.open(zipSync({ 'skin/light/skin/res/atlas.til': utf16 }, { level: 0 }), 'bdi')
  assert.throws(() => source.toBytes('bds'), /切片表含有无效字符/)
})

test('BDI → BDS rebuilds entries whose local headers only carry a fake encryption marker', async () => {
  for (const flag of [1, 64]) {
    const view = '[PANEL]\nSIZE=10,10\n'
    const bytes = zipSync({ 'skin/port/py_26.ini': strToU8(view) }, { level: 0 })
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    header.setUint16(6, header.getUint16(6, true) | flag, true)
    // 同步打开和带进度回调的流式解包都要能打开，并记下来源的加密标记。
    for (const source of [SkinArchive.open(bytes, 'bdi'), await SkinArchive.openAsync(bytes, 'bdi', () => {})]) {
      assert.deepEqual(source.zipEncryptedPaths(), ['skin/port/py_26.ini'])
      // 原始字节带标记，导出必须按已解包的内容重新压缩成干净 ZIP。
      for (const output of [source.toBytes('bds'), await source.toBytesAsync('bds')]) {
        assert.deepEqual(parseZip(output).entries.filter(isZipEntryEncrypted), [])
        assert.equal(SkinArchive.open(output, 'bds').getText('light/skin/port/py_26.ini'), view)
      }
    }
  }
})

test('same-format save of a marked archive rebuilds instead of copying the markers', async () => {
  const view = '[PANEL]\nSIZE=10,10\n'
  const bytes = zipSync({ 'skin/port/py_26.ini': strToU8(view) }, { level: 0 })
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  header.setUint16(6, header.getUint16(6, true) | 1, true)
  const source = SkinArchive.open(bytes, 'bdi')
  for (const output of [source.toBytes('bdi'), await source.toBytesAsync('bdi')]) {
    assert.deepEqual(parseZip(output).entries.filter(isZipEntryEncrypted), [])
    assert.equal(SkinArchive.open(output, 'bdi').getText('light/skin/port/py_26.ini'), view)
  }
  source.setText('skin/port/py_26.ini', `${view}[KEY1]\nCENTER=a\n`)
  for (const output of [source.toBytes('bdi'), await source.toBytesAsync('bdi')]) {
    assert.deepEqual(parseZip(output).entries.filter(isZipEntryEncrypted), [])
    assert.equal(SkinArchive.open(output, 'bdi').getText('light/skin/port/py_26.ini'), `${view}[KEY1]\nCENTER=a\n`)
  }
})

test('clears decoy central encryption flags even when the EOCD per-disk count is broken', async () => {
  const bytes = sampleArchive()
  const header = dataView(bytes)
  const central = header.getUint32(bytes.length - 6, true)
  header.setUint16(central + 8, header.getUint16(central + 8, true) | 1, true)
  header.setUint32(bytes.length - 14, 0, true)
  const source = await SkinArchive.openAsync(bytes, 'bds', () => {})
  assert.deepEqual(source.zipEncryptedPaths(), [])
  const bdi = await source.toBytesAsync('bdi')
  assert.equal(parseZip(bdi).entries.filter(isZipEntryEncrypted).length, 0)
  assert.equal(SkinArchive.open(bdi, 'bdi').getText('light/skin/port/py_9.ini'), '[PANEL]\nSIZE=480,320')
})

test('exports a ZIP opened through directory repair instead of refusing to convert', async () => {
  const bytes = zipSync({ 'skin/port/py_26.ini': strToU8('[PANEL]\nSIZE=10,10\n') })
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint16(bytes.length - 14, 0, true)
  const source = await SkinArchive.openAsync(bytes, 'bdi')
  const bds = await source.toBytesAsync('bds')
  assert.equal(SkinArchive.open(bds, 'bds').getText('light/skin/port/py_26.ini'), '[PANEL]\nSIZE=10,10\n')
  // 同格式保存也按解包内容重新压缩，修好的 EOCD 计数不会丢。
  const saved = source.toBytes('bdi')
  assert.equal(parseZip(saved).entries.length, 1)
  assert.equal(SkinArchive.open(saved, 'bdi').getText('light/skin/port/py_26.ini'), '[PANEL]\nSIZE=10,10\n')
})

test('BDS → BDI writes .til slices in IMG order, since iOS numbers them by position', async () => {
  const source = await SkinArchive.openAsync(zipSync({
    'Info.txt': strToU8('AtomSkinName=test'),
    'light/port/gen.ini': strToU8('[PANEL]\nSIZE=480,320'),
    'light/res/back.til': strToU8('[GLOBAL]\nTILE_NUM=3\n\n[IMG3]\nSOURCE_RECT=0,2,1,1\n\n[IMG10]\nSOURCE_RECT=0,9,1,1\n\n[IMG1]\nSOURCE_RECT=0,0,1,1'),
  }))
  const bdi = SkinArchive.open(await source.toBytesAsync('bdi'), 'bdi')
  assert.equal(bdi.getText('light/skin/res/back.til'),
    '[GLOBAL]\nTILE_NUM=3\n\n[IMG1]\nSOURCE_RECT=0,0,1,1\n[IMG3]\nSOURCE_RECT=0,2,1,1\n\n[IMG10]\nSOURCE_RECT=0,9,1,1\n\n')
})

test('BDS → BDI makes empty key offsets explicit without changing actions or nonempty offsets', async () => {
  const layout = '[PANEL]\nKEY_NUM=3\n[KEY1]\nFORE_STYLE=101\nPOS_TYPE=\nSHOW=2\nCENTER=b\n[KEY2]\nFORE_STYLE=102,103\nPOS_TYPE=4,\n[KEY3]\nFORE_STYLE=104\n'
  const source = SkinArchive.open(zipSync({
    'Info.txt': strToU8('Name=offsets'),
    'light/port/py_9.ini': strToU8(layout),
    'dark/land/py_9.ini': strToU8(layout),
  }))
  for (const bytes of [source.toBytes('bdi'), await source.toBytesAsync('bdi')]) {
    const bdi = SkinArchive.open(bytes)
    for (const path of ['light/skin/port/py_9.ini', 'dark/skin/land/py_9.ini']) {
      assert.equal(bdi.getText(path), layout.replace('POS_TYPE=\n', 'POS_TYPE=0\n').replace('POS_TYPE=4,\n', 'POS_TYPE=4,0\n'))
    }
  }
  assert.equal(source.getText('light/skin/port/py_9.ini'), layout)
  assert.equal(SkinArchive.open(source.toBytes('bds')).getText('light/skin/port/py_9.ini'), layout)
})

test('editing a text file keeps its byte order mark, and undoing the edit leaves nothing unsaved', () => {
  const original = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8('[PANEL]\r\nSIZE=1,2\r\n')])
  const archive = SkinArchive.open(zipSync({
    'port/py_26.ini': original,
    'res/default.css': strToU8('[STYLE1]\n'),
  }), 'bds')
  const path = archive.names().find((name) => name.endsWith('py_26.ini'))
  const before = archive.getText(path)
  assert.equal(before, '[PANEL]\r\nSIZE=1,2\r\n')
  archive.setText(path, before.replace('1,2', '3,4'))
  assert.deepEqual([...archive.getBytes(path).subarray(0, 4)], [0xef, 0xbb, 0xbf, 0x5b])
  assert.equal(archive.getText(path), '[PANEL]\r\nSIZE=3,4\r\n')
  assert.ok(archive.changed.has(path))
  archive.setText(path, before)
  assert.deepEqual(archive.getBytes(path), original)
  assert.equal(archive.changed.size, 0)
  // A file without the mark does not gain one.
  const css = archive.names().find((name) => name.endsWith('default.css'))
  archive.setText(css, '[STYLE2]\n')
  assert.equal(archive.getBytes(css)[0], 0x5b)
})

test('保存期间删除文件后，恢复写入的版本会清除修改标记', () => {
  const archive = SkinArchive.open(sampleArchive(), 'bds')
  const path = 'light/skin/port/gen.ini'
  archive.setText(path, 'SIZE=640,480')
  const revision = archive.revision
  const bytes = archive.toBytes()
  archive.delete(path)
  archive.markSaved(bytes, 'bds', revision)
  assert.ok(archive.changed.has(path))
  archive.setText(path, 'SIZE=640,480')
  assert.equal(archive.changed.size, 0)
  archive.delete(path)
  assert.ok(archive.changed.has(path))
  assert.equal(SkinArchive.open(archive.toBytes(), 'bds').hasFile(path), false)
})

test('BDS 与 BDI 互转按源格式解析重复样式，保留其他字段和注释', async () => {
  const css = '[STYLE7]\r\nSHOW=q\r\nFONT_SIZE=20\r\n; note\r\n[STYLE7]\r\nFONT_SIZE=30\r\nHL_COLOR=FFFFFFFF\r\n'
  const path = 'light/skin/res/default.css'
  for (const [from, to] of [['bds', 'bdi'], ['bdi', 'bds']]) {
    const source = SkinArchive.open(zipSync({ [from === 'bds' ? 'res/default.css' : 'skin/res/default.css']: strToU8(css) }), from)
    const expected = source.readIni(path).get('STYLE7', 'FONT_SIZE')
    for (const bytes of [source.toBytes(to), await source.toBytesAsync(to)]) {
      const output = SkinArchive.open(bytes, to).readIni(path)
      assert.equal(output.get('STYLE7', 'FONT_SIZE'), expected)
      assert.equal(output.get('STYLE7', 'SHOW'), 'q')
      assert.equal(output.get('STYLE7', 'HL_COLOR'), 'FFFFFFFF')
      assert.match(output.toString(), /; note\r\n/)
    }
    assert.equal(source.getText(path), css)
  }
})

test('BDS 转 BDI 后跳号和从零开始的图集仍引用原来的常态、按下切片', async () => {
  const source = SkinArchive.open(zipSync({
    'res/default.css': strToU8('[STYLE1]\nNM_IMG=keys,10\nHL_IMG=keys,0\n'),
    'res/keys.png': new Uint8Array(),
    'res/keys.til': strToU8('[IMG10]\nSOURCE_RECT=10,0,10,10\n[IMG0]\nSOURCE_RECT=0,0,10,10\n'),
    'land/res/default.css': strToU8('[STYLE1]\nNM_IMG=keys,10\nHL_IMG=keys,0\n'),
    'port/res/keys.png': new Uint8Array(),
    'port/res/keys.til': strToU8('[IMG0]\nSOURCE_RECT=0,0,10,10\n[IMG5]\nSOURCE_RECT=5,0,10,10\n[IMG10]\nSOURCE_RECT=10日,0,10,10\n'),
  }), 'bds')
  for (const bytes of [source.toBytes('bdi'), await source.toBytesAsync('bdi'), await source.packagedBytesAsync('bdi')]) {
    const target = SkinArchive.open(bytes, 'bdi')
    for (const orientation of ['port', 'land']) {
      const resolver = new AtlasResolver(target, 'light', orientation)
      assert.deepEqual(resolver.sourceRect('1', false), [10, 0, 10, 10])
      assert.deepEqual(resolver.sourceRect('1', true), [0, 0, 10, 10])
    }
  }
  assert.equal(source.changed.size, 0)
})

test('EOCD 计数与长度同时丢失时，读取、直接另存和编辑保存均保留原文件', async () => {
  for (const level of [0, 6]) {
    const zip = sampleArchive(level)
    const original = SkinArchive.open(zip)
    zip.fill(0, zip.length - 14, zip.length - 6)
    const damaged = zip.slice()
    for (const archive of [SkinArchive.open(zip), await SkinArchive.openAsync(zip), await SkinArchive.openAsync(zip, 'bds', () => {})]) {
      assert.deepEqual(archive.names(), original.names())
      assert.equal(parseZip(archive.toBytes()).entries.length, original.names().length)
      archive.setText('Info.txt', 'Name=changed')
      const saved = SkinArchive.open(await archive.toBytesAsync('bds'))
      assert.deepEqual(saved.names(), original.names())
      for (const name of original.names()) {
        if (name !== 'Info.txt') assert.deepEqual(saved.getBytes(name), original.getBytes(name))
      }
    }
    assert.deepEqual(zip, damaged)
  }
})

test('CRC 校验覆盖计数清零、头不一致、仅本地头、假描述符和进度回调', async () => {
  for (const damage of ['counts', 'central-crc', 'method', 'local-only', 'descriptor']) {
    const bytes = zipSync({ 'Info.txt': strToU8('Name=hello'), 'port/gen.ini': strToU8('[PANEL]') }, { level: 0 })
    const view = dataView(bytes)
    const central = view.getUint32(bytes.length - 6, true)
    bytes[Buffer.from(bytes).indexOf('hello')] = 88
    assert.equal(readArchiveEntry(bytes, name => name === 'Info.txt'), undefined)
    if (damage === 'counts') bytes.fill(0, bytes.length - 14, bytes.length - 10)
    if (damage === 'central-crc') view.setUint32(central + 16, 123, true)
    if (damage === 'method') breakCentralMethods(bytes)
    if (damage === 'local-only') bytes.fill(0, bytes.length - 14, bytes.length - 2)
    if (damage === 'descriptor') {
      view.setUint16(6, 8, true)
      view.setUint32(14, 0, true)
      view.setUint32(central + 16, 0, true)
    }
    assert.throws(() => SkinArchive.open(bytes).infoField('Name'), /CRC-32/, damage)
    for (const progress of [undefined, () => {}]) {
      await assert.rejects(async () => (await SkinArchive.openAsync(bytes, 'bds', progress)).infoField('Name'), /CRC-32/, damage)
    }
  }
})

test('单主题根布局与嵌套副本独立，删除重开及恢复不受条目顺序影响', async () => {
  const layout = 'light/skin/port/gen.ini'
  const files = [[layout, 'nested'], ['port/gen.ini', 'flat'], ['port/other.ini', 'other']]
  for (const order of [files, [...files].reverse()]) {
    const zip = zipSync(Object.fromEntries(order.map(([name, value]) => [name, strToU8(value)])))
    const archive = await SkinArchive.openAsync(zip, 'bds')
    assert.equal(archive.getText(layout), 'flat')
    const copy = archive.canonicalSourcePath(layout)
    assert.notEqual(copy, layout)
    assert.equal(archive.getText(copy), 'nested')
    archive.delete(layout)
    const reopened = SkinArchive.open(archive.toBytes(), 'bds')
    assert.ok(!reopened.names().includes(layout))
    assert.equal(reopened.hasFile(layout), false)
    assert.equal(reopened.getBytes(layout), undefined)
    reopened.setText(layout, 'restored')
    assert.equal(reopened.getText(copy), 'nested')
    assert.equal(reopened.getText(layout), 'restored')
  }
})

test('单主题 BDS 转 BDI 时根信息和预览图优先，缺失时使用主题副本', async () => {
  for (const root of [true, false]) {
    const archive = SkinArchive.open(zipSync({
      'port/gen.ini': strToU8('[PANEL]'),
      ...(root ? { 'Info.txt': strToU8('Name=root'), 'demo.png': Uint8Array.of(1) } : {}),
    }), 'bds')
    archive.setText('light/skin/Info.txt', 'Name=theme')
    archive.setBytes('light/skin/demo.png', Uint8Array.of(2))
    for (const bytes of [archive.toBytes('bdi'), await archive.toBytesAsync('bdi')]) {
      const saved = SkinArchive.open(bytes, 'bdi')
      assert.equal(saved.infoField('Name'), root ? 'root' : 'theme')
      assert.equal(saved.getBytes('demo.png')[0], root ? 1 : 2)
    }
  }
})

test('平铺 BDA 重开后保留根信息和独立的主题副本', () => {
  const archive = SkinArchive.fromFiles(new Map([
    ['port/appearanceConfig', new Uint8Array()], ['Info.txt', strToU8('Name=root')],
  ]), 'bda')
  archive.setText('light/skin/Info.txt', 'Name=theme')
  archive.setBytes('light/skin/demo.png', Uint8Array.of(1))
  const saved = SkinArchive.open(archive.toBytes(), 'bda')
  assert.deepEqual(saved.names(), archive.names())
  for (const name of archive.names()) assert.deepEqual(saved.getBytes(name), archive.getBytes(name))
})

test('目录少报条目、偏移清零或压缩方法损坏时，直接另存与编辑保存都能用标准 ZIP 读取', async () => {
  const files = { 'Info.txt': strToU8('Name=root'), 'port/gen.ini': strToU8('[PANEL]'), 'res/test.txt': strToU8('x') }
  for (const damage of ['partial', 'no-offset', 'bad-local-offset', 'method']) {
    const bytes = zipSync(files)
    if (damage === 'partial') {
      for (const field of [14, 12]) dataView(bytes).setUint16(bytes.length - field, 1, true)
    } else if (damage === 'no-offset') bytes.fill(0, bytes.length - 14, bytes.length - 2)
    else if (damage === 'bad-local-offset') dataView(parseZip(bytes).entries[0].central).setUint32(42, 1, true)
    else breakCentralMethods(bytes)
    for (const archive of [SkinArchive.open(bytes, 'bds'), await SkinArchive.openAsync(bytes, 'bds', () => {})]) {
      assert.deepEqual(unzipSync(archive.toBytes()), files, damage)
      assert.deepEqual(unzipSync(await archive.toBytesAsync()), files, damage)
      archive.setText('Info.txt', 'Name=changed')
      assert.deepEqual(unzipSync(await archive.toBytesAsync()), { ...files, 'Info.txt': strToU8('Name=changed') }, damage)
    }
  }
})

test('平铺 BDA 删除布局后嵌套文件不会接管原路径', () => {
  const path = 'light/skin/port/page.ini'
  const archive = SkinArchive.open(zipSync({
    'port/appearanceConfig': new Uint8Array(), 'port/page.ini': strToU8('root'), [path]: strToU8('copy'),
  }), 'bda')
  assert.equal(archive.getText(path), 'root')
  archive.delete(path)
  const saved = SkinArchive.open(archive.toBytes(), 'bda')
  assert.equal(saved.hasFile(path), false)
  assert.equal(saved.getText(saved.canonicalSourcePath(path)), 'copy')
})
