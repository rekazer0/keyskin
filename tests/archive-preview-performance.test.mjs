import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { SkinArchive } from '../src/skin.ts'
import { AtlasResolver } from '../src/atlas.ts'
import { declaredSkinPlatform } from '../src/export.ts'
import { IniDocument } from '../src/ini.ts'
import { availableSkinStates, availableSkinStatesFromTexts } from '../src/panel-tools.ts'
import { bdaPlatform, convertBdaPlatform } from '../src/bda-platform.ts'
import { decodeBdaAppearance, decodeBdaSoundConfig } from '../src/bda-decode.ts'
import { encodedField, encodeVarint, join } from '../src/bda-encode.ts'
import { documentPackage, ssfDocumentBytes } from '../src/ssf/ssf-convert.ts'
import { indexSkinFiles, fileBytes } from '../src/skin-file-index.ts'
import { crc32 } from '../src/zip-write.ts'
import { ssfFixture, skinContainer } from './helpers/ssf-fixture.mjs'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const ast = path => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)
const field = (number, value) => encodedField(number, 0, encodeVarint(value))
const text = (number, value) => encodedField(number, 2, strToU8(value))
const message = (number, value) => encodedField(number, 2, value)
const appearance = join([field(6, 1080), message(4, join([
  text(1, 'py_9'), message(2, message(10, new Uint8Array([8, 1]))),
]))])
const sound = message(1, join([text(1, 'click'), message(2, join([field(1, 4), text(2, 'Click.WAV')]))]))
const source = (root = '') => SkinArchive.open(zipSync({
  'INFO.TXT': strToU8('Name=Original\r\nSupportPlatform=A\r\nAtomSkinName=light,dark\r\n'),
  [`${root}port/appearanceConfig`]: appearance,
  [`${root}port/soundConfig`]: sound,
  [`${root}port/switchConfig`]: Uint8Array.of(8, 1),
  [`${root}res/Click.WAV`]: Uint8Array.of(1, 2, 3),
  [`${root}res/Empty.BIN`]: new Uint8Array(),
  [`${root}res/`]: new Uint8Array(),
  'Extras/MixedCase.BIN': Uint8Array.of(9, 8),
  'Extras/': new Uint8Array(),
  'skin/Legacy.INI': strToU8('legacy'),
  'SKIN/Legacy2.INI': strToU8('legacy'),
  'skinny/Keep.BIN': Uint8Array.of(4),
}), 'bda')

for (const root of ['', 'light/']) test(`BDA Android → iOS → Android retains raw paths and never mutates source (${root || 'flat'})`, () => {
  const original = source(root)
  original.setBytes('Extras/MixedCase.BIN', Uint8Array.of(7, 6, 5))
  const before = original.normalizedBytes()
  const revision = original.revision
  const changed = [...original.changed]
  const ios = convertBdaPlatform(original, 'ios')
  assert.equal(bdaPlatform(ios), 'ios')
  assert.deepEqual(original.normalizedBytes(), before)
  assert.equal(original.revision, revision)
  assert.deepEqual([...original.changed], changed)
  const iosBefore = ios.normalizedBytes()
  const iosRoot = root ? 'skin_light/' : ''
  const files = unzipSync(iosBefore)
  assert.ok(files['INFO.TXT'])
  assert.equal(files['Info.txt'], undefined)
  assert.match(strFromU8(files['INFO.TXT']), /SupportPlatform=I\r\n/)
  assert.match(strFromU8(files['INFO.TXT']), /AtomSkinName=skin_light,skin_dark/)
  assert.equal(files[`${iosRoot}port/switchConfig`], undefined)
  assert.equal(files['skin/Legacy.INI'], undefined)
  assert.equal(files['SKIN/Legacy2.INI'], undefined)
  assert.deepEqual(files['skinny/Keep.BIN'], Uint8Array.of(4))
  assert.deepEqual(files['Extras/MixedCase.BIN'], Uint8Array.of(7, 6, 5))
  assert.ok(files['Extras/'])
  assert.ok(files[`${iosRoot}res/`])
  assert.ok(files[`${iosRoot}res/Empty.BIN`])
  assert.equal(decodeBdaAppearance(files[`${iosRoot}port/appearanceConfig`]).designWidth, 1242)
  assert.equal(decodeBdaSoundConfig(files[`${iosRoot}port/soundConfig`]).iosKeySounds.size, 1)

  const android = convertBdaPlatform(ios, 'android')
  assert.equal(bdaPlatform(android), 'android')
  assert.deepEqual(ios.normalizedBytes(), iosBefore)
  assert.equal(ios.revision, 0)
  const roundtrip = unzipSync(android.normalizedBytes())
  assert.match(strFromU8(roundtrip['INFO.TXT']), /SupportPlatform=A\r\n/)
  assert.match(strFromU8(roundtrip['INFO.TXT']), /AtomSkinName=light,dark/)
  assert.equal(decodeBdaAppearance(roundtrip[`${root}port/appearanceConfig`]).designWidth, 1080)
  assert.equal(decodeBdaSoundConfig(roundtrip[`${root}port/soundConfig`]).keySounds.size, 1)
  for (const path of [`${root}res/Click.WAV`, `${root}res/Empty.BIN`, `${root}res/`, 'Extras/', 'Extras/MixedCase.BIN', 'skinny/Keep.BIN']) {
    assert.deepEqual(roundtrip[path], unzipSync(before)[path], path)
  }
})

test('BDA conversion creates its result without an intermediate ZIP round trip', () => {
  let packs = 0
  let opens = 0
  const exports = {}
  const context = vm.createContext({ exports, require: name => {
    if (name === 'fflate') return { strFromU8, strToU8, zipSync: (...args) => { packs++; return zipSync(...args) } }
    if (name === './export.ts') return { declaredSkinPlatform }
    if (name === './skin.ts') return { SkinArchive: {
      open: (...args) => { opens++; return SkinArchive.open(...args) },
      fromFiles: (...args) => SkinArchive.fromFiles(...args),
    } }
    if (name === './bda-encode.ts') return { convertBdaAppearancePlatform: encode.convertBdaAppearancePlatform, convertBdaSoundPlatform: encode.convertBdaSoundPlatform, IOS_BDA_PANELS: encode.IOS_BDA_PANELS }
    if (name === './bda-decode.ts') return { decodeBdaAppearance, decodeBdaSoundConfig }
    throw new Error(name)
  } })
  vm.runInContext(ts.transpile(read('src/bda-platform.ts'), { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }), context)
  const archive = source('light/')
  archive.normalizedBytes = () => { throw new Error('must not repack source') }
  const converted = exports.convertBdaPlatform(archive, 'ios')
  assert.equal(bdaPlatform(converted), 'ios')
  assert.equal(packs, 0)
  assert.equal(opens, 0)
})
import * as encode from '../src/bda-encode.ts'

test('Atlas exact file lookups do not enumerate names, including empty files and missing images', async () => {
  const archive = SkinArchive.open(zipSync({
    'light/res/default.css': strToU8('[STYLE1]\nNM_IMG=key,1\n[STYLE2]\nNM_IMG=missing,1\n'),
    'light/res/key.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,12,24\n'),
    'light/res/key.png': new Uint8Array(),
  }))
  const names = archive.names.bind(archive)
  let scans = 0
  archive.names = () => { scans++; return names() }
  const resolver = new AtlasResolver(archive, 'light', 'port')
  const baseline = scans // Font references may legitimately enumerate the archive.
  assert.deepEqual(resolver.sourceSize('1', false), { width: 12, height: 24 })
  assert.equal(resolver.sourceSize('2', false), undefined)
  resolver.bitmap = () => undefined
  await resolver.resolve('1', false)
  await resolver.resolve('2', false)
  assert.equal(scans, baseline)
})

test('large style tables use the section index for image and text lookups', () => {
  const archive = SkinArchive.open(zipSync({
    'light/res/default.css': strToU8(Array.from({ length: 6240 }, (_, id) => `[STYLE${id}]\nNM_IMG=key,0\nFONT_SIZE=24\n`).join('')),
    'light/res/key.til': strToU8('[IMG0]\nSOURCE_RECT=0,0,2,2\n'),
    'light/res/key.png': new Uint8Array(),
  }), 'bds')
  const resolver = new AtlasResolver(archive, 'light', 'port')
  const sections = IniDocument.prototype.sections
  let copies = 0
  IniDocument.prototype.sections = function () { copies++; return sections.call(this) }
  try {
    for (let id = 0; id < 6240; id++) {
      assert.equal(resolver.imagePath(String(id), false), 'light/skin/res/key.png')
      assert.deepEqual(resolver.sourceSize(String(id), true), { width: 2, height: 2 })
      assert.equal(resolver.resolveText(String(id), false).fontSize, 24)
    }
    assert.equal(resolver.imagePath('99999', false), undefined)
    assert.ok(copies <= 1, 'only building the shared section index may copy section names')
  } finally { IniDocument.prototype.sections = sections }
})

const declarations = (path, names) => ast(path).statements
  .filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
  .map(node => node.getText().replace(/^export /, '')).join('\n')

test('SSF document and preview share the same package, invalidating by revision and archive identity', () => {
  const archive = SkinArchive.open(ssfFixture(), 'ssf')
  const appState = { archive }
  let parses = 0
  const context = vm.createContext({ appState, documentPackage: archive => { parses++; return documentPackage(archive) } })
  vm.runInContext(ts.transpile(declarations('src/app/ssf-documents.ts', ['ssfDocumentPackage', 'ssfPackage']), { target: ts.ScriptTarget.ES2022 }), context)
  const first = context.ssfPackage()
  assert.equal(context.ssfDocumentPackage(archive), first)
  assert.equal(context.ssfPackage(), first)
  assert.equal(parses, 1)
  archive.setText('phoneTheme.ini', `${archive.getText('phoneTheme.ini')}\n; edit`)
  const next = context.ssfDocumentPackage(archive)
  assert.notEqual(next, first)
  assert.equal(context.ssfPackage(), next)
  assert.equal(parses, 2)
  appState.archive = SkinArchive.open(ssfFixture(), 'ssf')
  assert.notEqual(context.ssfPackage(), next)
  assert.equal(parses, 3)
  appState.archive = { format: 'bda' }
  assert.equal(context.ssfPackage(), undefined)
  appState.archive = SkinArchive.open(zipSync({ 'phoneTheme.ini': new Uint8Array() }), 'ssf')
  assert.equal(context.ssfPackage(), undefined)
  assert.throws(() => context.ssfDocumentPackage(appState.archive))
  assert.match(read('src/app/ssf-preview.ts'), /export \{ ssfDocumentPackage \} from "\.\/ssf-documents"/)
})

test('preview refresh reuses decoded BDA animations and preserves playback until bytes actually change', () => {
  const source = ast('src/app/preview-render.ts')
  const refresh = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'refreshPreview')
  const statements = [...refresh.body.statements]
  const start = statements.findIndex(node => node.getText(source).startsWith('const animationPath ='))
  const end = statements.findIndex(node => node.getText(source).startsWith('const layouts ='))
  const cache = source.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(decl => decl.name.getText(source) === 'previewAnimations'))
  let decodes = 0
  let sets = 0
  const preview = { animation: undefined, startedAt: 42, setAnimation(value) { sets++; this.animation = value; this.startedAt = 0 } }
  const archive = SkinArchive.open(zipSync({
    'port/appearanceConfig': appearance,
    'port/animationConfig': new Uint8Array(),
    'land/animationConfig': Uint8Array.of(8, 0),
  }), 'bda')
  const appState = { archive }
  let selectedPath = 'light/skin/port/animationConfig'
  const context = vm.createContext({ appState, preview, theme: { value: 'light' }, orientation: { value: 'port' }, bdaEditor: { bdaConfigPath: () => selectedPath,
      decodeBdaAnimation: bytes => { decodes++; return { bytes } } } })
  vm.runInContext(ts.transpile(`${cache.getText(source)}\nfunction update() { ${statements.slice(start, end).map(node => node.getText(source)).join('\n')} }`, { target: ts.ScriptTarget.ES2022 }), context)
  context.update()
  preview.startedAt = 42
  context.update()
  archive.setText('Info.txt', 'Name=unrelated edit')
  context.update()
  assert.equal(decodes, 1)
  assert.equal(sets, 1)
  assert.equal(preview.startedAt, 42)
  archive.setBytes(selectedPath, Uint8Array.of(8, 1))
  context.update()
  assert.equal(decodes, 2)
  assert.equal(sets, 2)
  selectedPath = 'light/skin/land/animationConfig'
  context.update()
  assert.equal(decodes, 3)
  selectedPath = 'light/skin/port/animationConfig'
  context.update()
  assert.equal(decodes, 3)
  assert.equal(sets, 4)
  archive.delete(selectedPath)
  context.update()
  assert.equal(preview.animation, undefined)
  assert.equal(sets, 5)
  context.update()
  assert.equal(sets, 5)
  preview.animation = {} // Another native preview may replace animation state.
  context.update()
  assert.equal(sets, 6)
})

test('indexSkinFiles lazily indexes streaming-ZIP data-descriptor entries and rejects tampered descriptors', async () => {
  const payload = strToU8('hello streaming zip')
  const base = zipSync({ 'light/port/py_9.ini': payload }, { level: 0 })
  const dv = new DataView(base.buffer, base.byteOffset, base.byteLength)
  const nameLen = dv.getUint16(26, true)
  const extraLen = dv.getUint16(28, true)
  const compSize = dv.getUint32(18, true)
  const uncompSize = dv.getUint32(22, true)
  const crc = crc32(payload)
  const localEnd = 30 + nameLen + extraLen + compSize
  const eocdOffset = base.length - 22
  const cdOffset = dv.getUint32(eocdOffset + 16, true)
  for (const withSignature of [false, true]) {
    const descLen = withSignature ? 16 : 12
    const out = new Uint8Array(base.length + descLen)
    out.set(base.subarray(0, localEnd), 0)
    const outView = new DataView(out.buffer)
    // Set bit 3 (data descriptor) and zero out local CRC/sizes like streaming ZipOutputStream.
    outView.setUint16(6, outView.getUint16(6, true) | 8, true)
    outView.setUint32(14, 0, true)
    outView.setUint32(18, 0, true)
    outView.setUint32(22, 0, true)
    let pos = localEnd
    if (withSignature) { outView.setUint32(pos, 0x08074b50, true); pos += 4 }
    outView.setUint32(pos, crc, true)
    outView.setUint32(pos + 4, compSize, true)
    outView.setUint32(pos + 8, uncompSize, true)
    out.set(base.subarray(localEnd), localEnd + descLen)
    const newCd = cdOffset + descLen
    outView.setUint16(newCd + 8, outView.getUint16(newCd + 8, true) | 8, true)
    outView.setUint32(out.length - 22 + 16, newCd, true)

    const indexed = indexSkinFiles(out)
    assert.ok(indexed, `expected lazy index for ${descLen}-byte descriptor`)
    assert.equal(strFromU8(fileBytes(indexed.files.get('light/port/py_9.ini'))), 'hello streaming zip')

    // Editing and saving through SkinArchive.openAsync -> patchZip must round-trip losslessly.
    const opened = await SkinArchive.openAsync(out, 'bds')
    opened.setText('Info.txt', 'Name=dd-saved\n')
    const saved = SkinArchive.open(await opened.toBytesAsync('bds'), 'bds')
    assert.equal(saved.getText('light/skin/port/py_9.ini'), 'hello streaming zip')
    assert.equal(saved.getText('Info.txt'), 'Name=dd-saved\n')

    // Tampering descriptor CRC must fall back instead of indexing.
    outView.setUint32(pos, (crc ^ 1) >>> 0, true)
    assert.equal(indexSkinFiles(out), undefined)
  }
})

test('availableSkinStatesFromTexts matches IniDocument-based availableSkinStates on real archives and edge cases', () => {
  for (const file of ['../public/default-template.bds', '../public/bda-base.bds']) {
    const archive = SkinArchive.open(new Uint8Array(readFileSync(new URL(file, import.meta.url))))
    const texts = archive.names().filter((name) => name.endsWith('.ini') && archive.isText(name)).map((name) => archive.getText(name))
    assert.deepEqual(
      availableSkinStatesFromTexts(texts),
      availableSkinStates(...texts.map((t) => IniDocument.parse(t))),
      file,
    )
  }
  const tricky = [
    '\uFEFF[KEY1]\rSTAT_STYLE = S12_1|S34_2\rCENTER=S45_3\r;STAT_STYLE=S99_1\r#DOWN=S98\r[KEY2=S97]\rDOWN=S123\rUP=S0\r',
    '  STAT_STYLE=S7_1\n  KEY = S8 \n',
  ]
  assert.deepEqual(
    availableSkinStatesFromTexts(tricky),
    availableSkinStates(...tricky.map((t) => IniDocument.parse(t))),
  )
})

test('SSF documentPackage and ssfDocumentBytes avoid eagerly decompressing unrelated binary entries', async () => {
  const files = unzipSync(ssfFixture())
  files['default/unused.wav'] = new Uint8Array(64 * 1024).fill(7)
  const zip = zipSync(files, { level: 6 })
  const validated = await ssfDocumentBytes(zip)
  assert.equal(validated, zip)

  const archive = await SkinArchive.openAsync(zip, 'ssf')
  const reads = []
  const origGetBytes = archive.getBytes.bind(archive)
  archive.getBytes = (path) => { reads.push(path); return origGetBytes(path) }
  const pkg = documentPackage(archive)
  assert.equal(pkg.files.has('default/unused.wav'), true)
  assert.equal(reads.includes('default/unused.wav'), false, 'unused binary entry must not be inflated on open')
  assert.equal(pkg.files.get('default/unused.wav')?.byteLength, 64 * 1024)
  assert.equal(reads.includes('default/unused.wav'), true)

  const encDoc = await ssfDocumentBytes(await skinContainer(files))
  const encArchive = await SkinArchive.openAsync(encDoc, 'ssf')
  assert.equal(encArchive.format, 'ssf')
  assert.equal(encArchive.getBytes('default/unused.wav')?.byteLength, 64 * 1024)
})

test('AtlasResolver.imagePath checks existence without decompressing image bytes', async () => {
  const archive = await SkinArchive.openAsync(zipSync({
    'light/res/default.css': strToU8('[STYLE1]\nNM_IMG=key,1\n'),
    'light/res/key.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,12,24\n'),
    'light/res/key.png': new Uint8Array([137, 80, 78, 71]),
  }, { level: 6 }))
  const reads = []
  const origGetBytes = archive.getBytes.bind(archive)
  archive.getBytes = (path) => { reads.push(path); return origGetBytes(path) }
  const resolver = new AtlasResolver(archive, 'light', 'port')
  assert.equal(resolver.imagePath('1', false), 'light/skin/res/key.png')
  assert.equal(reads.includes('light/skin/res/key.png'), false)
})
