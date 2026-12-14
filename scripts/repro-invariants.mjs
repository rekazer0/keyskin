#!/usr/bin/env node
/**
 * Regression fixtures for 27 historical counterexamples. Each result covers the supplied inputs.
 *
 * Usage:
 *   node scripts/repro-invariants.mjs           # Prints every live violation; exits 0
 *   node scripts/repro-invariants.mjs --strict  # Exits 1 if any invariant is violated
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { strFromU8, strToU8, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { parseXmlPlist } from '../src/xml-plist.ts'
import { SkinArchive } from '../src/skin.ts'
import { MAX_FILES, safePath } from '../src/skin-zip.ts'
import { normalizeArchive } from '../src/skin-zip-repair.ts'
import { indexSkinFiles } from '../src/skin-file-index.ts'
import { encodePng, nineSliceImage, resizeImage } from '../src/png-codec.ts'
import { decodeGifRgbaFrames, encodeAnimatedGif } from '../src/gif-encode.ts'
import { decodeWav } from '../src/wav.ts'
import { decodeAiffPcm, soundAsWav } from '../src/sounds.ts'
import { encodeVarint, rawFields } from '../src/bda-encode.ts'
import { bdaStyleID, bdaStyleRef } from '../src/bda.ts'
import { comparePalmDirectoryPaths } from '../src/palm/palm-vfs.ts'
import { toPlaySpeedRates, toRectFromCorners } from '../src/palm/palm-ini.ts'
import { compareScreenshots } from '../src/xunfei/xunfei-diff.ts'
import { tileRect } from '../src/tiles.ts'
import { isFullPanelPreviewItem, previewContentVerticalBounds, previewItems } from '../src/preview-items.ts'
import { baiduOffsetWriter } from '../src/baidu-offsets.ts'
import * as historyMod from '../src/history.ts'
import { operationLogText } from '../src/operations.ts'
import { inspectSkin } from '../src/skin-preflight.ts'
import { imageRenameChanges } from '../src/image-rename.ts'

const strict = process.argv.includes('--strict')

function loadGestureHistory() {
  const ctx = vm.createContext({ exports: {}, require: () => historyMod })
  const src = readFileSync(new URL('../src/gesture-history.ts', import.meta.url), 'utf8')
  vm.runInContext(ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }), ctx)
  return ctx.exports.createGestureHistory
}
const createGestureHistory = loadGestureHistory()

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

const cases = [
  ['INV-P06', 'Medium', 'IniDocument.remove(s,k) => get(s,k)===undefined', () => {
    const doc = IniDocument.parse('[S]\nK=1\nK=2\n', 'first')
    doc.remove('S', 'K')
    const actual = doc.get('S', 'K')
    return { violated: actual !== undefined, expected: undefined, actual }
  }],
  ['INV-P07', 'Medium', 'IniDocument distinct (section,key) pairs never collide', () => {
    const doc = IniDocument.parse('[A]\nB\0C=1\n[A\0B]\nC=2\n')
    const actual = doc.get('A\0B', 'C')
    return { violated: actual !== '2', expected: '2', actual }
  }],
  ['INV-P08', 'High', 'INI rejects newlines atomically and preserves parsed value semantics', () => {
    const orig = '[S]\nA=1\n'
    const doc = IniDocument.parse(orig)
    let rejected = false
    try { doc.set('S', 'A', '1\nB=2') } catch (e) {
      if (!(e instanceof RangeError)) throw e
      rejected = doc.toString() === orig && doc.get('S', 'A') === '1' && doc.get('S', 'B') === undefined
    }
    doc.set('S', 'A', ' \thello ')
    const memory = doc.get('S', 'A')
    const parsed = IniDocument.parse(doc.toString()).get('S', 'A')
    return {
      violated: !rejected || memory !== 'hello ' || parsed !== memory,
      expected: { rejected: true, memory: 'hello ', parsed: 'hello ' },
      actual: { rejected, memory, parsed },
    }
  }],
  ['INV-P09', 'High', 'parseXmlPlist never throws and decodes XML hex entities', () => {
    let threw = null
    try { parseXmlPlist(strToU8('<plist><string>&#999999999;</string></plist>')) }
    catch (e) { threw = `${e.name}: ${e.message}` }
    const hex = parseXmlPlist(strToU8('<plist><string>&#x41;</string></plist>'))
    return { violated: threw !== null || hex !== 'A', expected: { threw: null, hex: 'A' }, actual: { threw, hex } }
  }],
  ['INV-P10', 'High', 'parseXmlPlist preserves siblings after <true></true> and avoids __proto__ mutation', () => {
    const truncated = parseXmlPlist(strToU8('<plist><dict><key>a</key><true></true><key>b</key><string>ok</string></dict></plist>'))
    const proto = parseXmlPlist(strToU8('<plist><dict><key>__proto__</key><dict><key>polluted</key><true/></dict></dict></plist>'))
    return {
      violated: truncated?.b !== 'ok' || !Object.hasOwn(proto, '__proto__'),
      expected: { b: 'ok', hasOwnProto: true },
      actual: { truncated, hasOwnProto: Object.hasOwn(proto, '__proto__'), polluted: proto.polluted },
    }
  }],
  ['INV-P11', 'High', 'normalizeArchive bounds-checks ZIP64 extra field size', () => {
    const base = zipSync({ 'a.txt': strToU8('hi') }, { level: 0 })
    const dv = new DataView(base.buffer, base.byteOffset, base.byteLength)
    const eocd = base.length - 22
    const cdOff = dv.getUint32(eocd + 16, true)
    const nameLen = dv.getUint16(cdOff + 28, true)
    const patched = new Uint8Array(base.length + 4)
    const cdInsert = cdOff + 46 + nameLen
    patched.set(base.subarray(0, cdInsert), 0)
    patched.set(new Uint8Array([0x01, 0x00, 0xff, 0xff]), cdInsert)
    patched.set(base.subarray(cdInsert), cdInsert + 4)
    const pv = new DataView(patched.buffer)
    pv.setUint32(cdOff + 24, 0xffffffff, true)
    pv.setUint16(cdOff + 30, 4, true)
    pv.setUint32(patched.length - 10, pv.getUint32(patched.length - 10, true) + 4, true)
    let threw = null
    try { normalizeArchive(patched) } catch (e) { threw = `${e.name}: ${e.message}` }
    return { violated: threw !== null, expected: 'returns Uint8Array without OOB throw', actual: threw }
  }],
  ['INV-P12', 'High', 'ZIP unpack verifies CRC-32 checksum of payloads', () => {
    const z = zipSync({ 'Info.txt': strToU8('Name=Ok\n'), 'res/a.txt': strToU8('hello') }, { level: 0 })
    const bad = z.slice()
    bad[Buffer.from(bad).indexOf('hello')] = 0x58
    let syncErr = null
    let syncRead = null
    try { syncRead = SkinArchive.open(bad).getText('res/a.txt') } catch (e) { syncErr = `${e.name}: ${e.message}` }
    let idxErr = null
    let idxRead = null
    try { idxRead = strFromU8(indexSkinFiles(bad).files.get('res/a.txt').read()) } catch (e) { idxErr = `${e.name}: ${e.message}` }
    return {
      violated: !/CRC-32/.test(syncErr) || !/CRC-32/.test(idxErr),
      expected: 'CRC error thrown',
      actual: { syncErr, syncRead, idxErr, idxRead },
    }
  }],
  ['INV-P13', 'Medium', 'SkinArchive.open and SkinArchive.openAsync agree on ZIP contents', async () => {
    const z = zipSync({ 'Info.txt': strToU8('Name=Test\nSupportPlatform=A\n'), 'port/gen.ini': strToU8('[PANEL]\n') }, { level: 0 })
    const expected = ['Info.txt', 'light/skin/port/gen.ini']
    const actual = []
    for (const clearLength of [false, true]) {
      const forged = z.slice()
      forged.fill(0, forged.length - 14, forged.length - (clearLength ? 6 : 10))
      actual.push(SkinArchive.open(forged).names().sort(), (await SkinArchive.openAsync(forged)).names().sort())
    }
    return { violated: actual.some(names => !isDeepStrictEqual(names, expected)), expected, actual }
  }],
  ['INV-P14', 'High', 'SkinArchive canonicalToRaw injectivity and names()<=>hasFile() coherence', () => {
    const z = zipSync({ 'Info.txt': strToU8('Name=Orig\nSupportPlatform=A\n'), 'port/gen.ini': strToU8('[PANEL]\n') }, { level: 0 })
    const arch = SkinArchive.open(z, 'bds')
    arch.setBytes('light/skin/Info.txt', strToU8('Name=Clobbered\n'))
    const clobbered = arch.getText('Info.txt')
    arch.delete('light/skin/Info.txt')
    const inNames = arch.names().includes('Info.txt')
    const hasFile = arch.hasFile('Info.txt')
    return { violated: !inNames || !hasFile || clobbered !== 'Name=Orig\nSupportPlatform=A\n', expected: { inNames: true, hasFile: true }, actual: { clobbered, inNames, hasFile } }
  }],
  ['INV-C07', 'High', 'resizeImage terminates without stack overflow on degenerate target dims', () => {
    let threw = null
    let stackOverflow = false
    try { resizeImage({ width: 2, height: 2, data: new Uint8Array(16) }, 0, 0) }
    catch (e) {
      threw = `${e.name}: ${e.message}`
      stackOverflow = e instanceof RangeError
    }
    return { violated: stackOverflow, expected: 'validation error or empty image', actual: threw }
  }],
  ['INV-C08', 'High', 'nineSliceImage enforces monotonic slices and buffer bounds when inner overflows source', () => {
    let threw = null
    try { nineSliceImage({ width: 10, height: 10, data: new Uint8Array(400) }, [0, 0, 10, 10], [2, 2, 12, 6], 20, 20) }
    catch (e) { threw = `${e.name}: ${e.message}` }
    return { violated: threw !== null, expected: 'clamped nine-slice without OOB write', actual: threw }
  }],
  ['INV-C09', 'High', 'encodeVarint preserves sign and bdaStyleID avoids cross-type collision', () => {
    const v = encodeVarint(-2147483649)
    const decoded = rawFields(new Uint8Array([0x08, ...v]))[0].varint
    const refBack = bdaStyleRef(bdaStyleID({ type: 'image', key: 1_000_005 }))
    return {
      violated: decoded > 0 || refBack?.type !== 'image',
      expected: { decoded: '< 0 or RangeError', refType: 'image' },
      actual: { decoded, refBack },
    }
  }],
  ['INV-C10', 'Medium', 'GIF palette includes sparse red with and without a sampled blue neighbor', () => {
    const data = new Uint8Array(256 * 256 * 4)
    data.set([255, 0, 0, 255], 4)
    const expected = []
    const actual = []
    for (const blue of [0, 255]) {
      data.set([0, 0, blue, blue])
      const gif = encodeAnimatedGif([{ image: { width: 256, height: 256, data }, delayMs: 50 }])
      actual.push([...decodeGifRgbaFrames(gif)[0].image.data.subarray(0, 8)])
      expected.push([...data.subarray(0, 8)])
    }
    return { violated: !isDeepStrictEqual(actual, expected), expected, actual }
  }],
  ['INV-C11', 'Medium', 'decodeAiffPcm rejects negative sampleRate and soundAsWav avoids -1 LSB bias', async () => {
    let negRate = 'threw'
    try {
      negRate = decodeAiffPcm(makeAiff({ signBit: true })).sampleRate
    } catch {
      negRate = 'threw'
    }
    const wav = await soundAsWav(makeAiff({ signBit: false, sample: 100 }))
    const roundTrip = decodeWav(wav).channelData[0][0] * 32768
    return { violated: negRate !== 'threw' || roundTrip !== 100, expected: { negRate: 'threw', roundTrip: 100 }, actual: { negRate, roundTrip } }
  }],
  ['INV-C12', 'High', 'comparePalmDirectoryPaths satisfies strict weak ordering (transitivity of equivalence)', () => {
    const c1 = comparePalmDirectoryPaths('a/b', 'a')
    const c2 = comparePalmDirectoryPaths('a', 'a/c')
    const c3 = comparePalmDirectoryPaths('a/b', 'a/c')
    return { violated: c1 === 0 && c2 === 0 && c3 !== 0, expected: 'prefix < child or c3 === 0', actual: { c1, c2, c3 } }
  }],
  ['INV-C13', 'Medium', 'Palm INI numeric parsers return only finite coordinates/rates', () => {
    const rates = toPlaySpeedRates('inf,1,1')
    const rect = toRectFromCorners('inf,0,inf,10')
    return {
      violated: Boolean(rates?.some((v) => !Number.isFinite(v))) || (rect !== undefined && !Number.isFinite(rect[1][0])),
      expected: 'undefined for non-finite values',
      actual: { rates, rect: rect?.map((p) => p.map(String)) },
    }
  }],
  ['INV-C14', 'Medium', 'compareScreenshots SSIM stays in [0, 1] and detects differences on <=11x11 images', () => {
    const a = makeImg(20, 20, (x, y) => (x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255])
    const b = makeImg(20, 20, (x, y) => (x + y) % 2 ? [0, 0, 0, 255] : [255, 255, 255, 255])
    const invSsim = compareScreenshots(a, b).ssim
    const small = compareScreenshots(makeImg(11, 11, () => [0, 0, 0, 255]), makeImg(11, 11, () => [255, 255, 255, 255]))
    const edge = compareScreenshots(makeImg(15, 15, () => [0, 0, 0, 255]),
      makeImg(15, 15, (x, y) => x >= 11 || y >= 11 ? [255, 255, 255, 255] : [0, 0, 0, 255]))
    const actual = { invSsim, smallSsim: small.ssim, edgeSsim: edge.ssim }
    return { violated: !Object.values(actual).every(v => v >= 0 && v < 1), expected: 'all in [0, 1)', actual }
  }],
  ['INV-G05', 'Medium', 'tileRect rejects empty fields and negative width/height', () => {
    const empty = tileRect('0,0,,10', false)
    const neg = tileRect('0,0,-10,-5', false)
    return { violated: empty !== undefined || neg !== undefined, expected: undefined, actual: { empty, neg } }
  }],
  ['INV-G06', 'Medium', 'previewContentVerticalBounds agrees with isFullPanelPreviewItem', () => {
    const item = { rect: { x: -10, y: -5, width: 100, height: 100 } }
    const isFull = isFullPanelPreviewItem(item, 100, 100)
    const bounds = previewContentVerticalBounds([item], 100, 100)
    return { violated: !isFull && bounds.height === 100, expected: { isFull: false, height: 95 }, actual: { isFull, bounds } }
  }],
  ['INV-G07', 'Medium', 'previewItems list bar width is always finite', () => {
    const doc = IniDocument.parse('[LIST]\nTYPE=0\nCELL_SIZE=10,10\nPOS=0,0\nLIST_NUM=1e308\nLIST_ORDER=1\n')
    const width = previewItems(doc, 100, 100)[0]?.rect.width
    return { violated: !Number.isFinite(width), expected: 'finite width', actual: String(width) }
  }],
  ['INV-G08', 'Medium', 'baiduOffsetWriter rejects non-finite offsets', () => {
    const gen = IniDocument.parse('[PANEL]\n')
    const lay = IniDocument.parse('[KEY1]\nFORE_STYLE=1\n')
    baiduOffsetWriter(gen)(lay, 'KEY1', [[Number.NaN, Number.POSITIVE_INFINITY]])
    const pos = gen.get('OFFSET1', 'POS')
    return { violated: pos === 'NaN,Infinity', expected: 'rejected / ignored', actual: pos }
  }],
  ['INV-S05', 'High', 'compactGestureChanges preserves final state across mixed text/bytes edits on same path', () => {
    const record = createGestureHistory()
    const stack = [], token = {}
    record(stack, { kind: 'text', path: 'p', before: 'A', after: 'B' }, token)
    record(stack, { kind: 'bytes', path: 'p', before: strToU8('B'), after: strToU8('C') }, token)
    record(stack, { kind: 'text', path: 'p', before: 'C', after: 'D' }, token)
    let state = 'A'
    for (const ch of stack[0].changes) state = ch.kind === 'text' ? ch.after : strFromU8(ch.after)
    return { violated: state !== 'D', expected: 'D', actual: state }
  }],
  ['INV-S06', 'High', 'safePath rejects NUL bytes and Windows trailing-space dot-dot', () => {
    const nul = safePath('a/b\0c.png')
    const dotSpace = safePath('a/.. /b.png')
    return { violated: nul || dotSpace, expected: { nul: false, dotSpace: false }, actual: { nul, dotSpace } }
  }],
  ['INV-S07', 'High', 'operationLogText redacts private paths after a colon or Chinese text', () => {
    const actual = ['ENOENT:/Users/alice/secret.bds', '无法打开C:\\Users\\alice\\secret.bds', '无法打开/home/alice/secret.bds'].map(operationLogText)
    const expected = ['ENOENT:[private path]', '无法打开[private path]', '无法打开[private path]']
    return { violated: !isDeepStrictEqual(actual, expected), expected, actual }
  }],
  ['INV-S08', 'Medium', 'inspectSkin flags non-numeric TILE_NUM even when IMG sections are non-contiguous', () => {
    const z = zipSync({
      'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
      'port/gen.ini': strToU8('[PANEL]\nKEY_NUM=abc\n[KEY0]\n[KEY2]\n'),
      'res/a.til': strToU8('[GLOBAL]\nTILE_NUM=abc\n[IMG1]\nSOURCE_RECT=0,0,10,10\n[IMG3]\nSOURCE_RECT=0,0,10,10\n'),
    }, { level: 0 })
    const issues = inspectSkin(SkinArchive.open(z, 'bds')).issues
    const expected = ['TILE_NUM', 'KEY_NUM']
    return { violated: expected.some(key => !issues.some(issue => issue.message.includes(key) && !issue.fixable)), expected, actual: issues }
  }],
  ['INV-S09', 'High', 'imageRenameChanges updates active BDS duplicate key without leaving dangling ref', () => {
    const z = zipSync({
      'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
      'port/gen.ini': strToU8('[PANEL]\n'),
      'res/old.png': encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }),
      'res/other.png': encodePng({ width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) }),
      'res/default.css': strToU8('[STYLE1]\nNM_IMG=other,1\nNM_IMG=old,1\n'),
    }, { level: 0 })
    const css = imageRenameChanges(SkinArchive.open(z, 'bds'), 'light/skin/res/old.png', 'renamed.png')
      .find((c) => c.path.endsWith('default.css'))?.after
    return { violated: css?.includes('old,1') || !css?.includes('other,1'), expected: '[STYLE1]\nNM_IMG=other,1\nNM_IMG=renamed,1\n', actual: css }
  }],
  ['INV-S10', 'Medium', 'TS MAX_FILES matches Rust MAX_SOURCE_FILES', () => {
    const libRs = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
    const rustMax = Number(libRs.match(/const MAX_SOURCE_FILES:\s*usize\s*=\s*(\d+);/)[1])
    return { violated: MAX_FILES !== rustMax, expected: { ts: rustMax, rust: rustMax }, actual: { ts: MAX_FILES, rust: rustMax } }
  }],
]

let violatedCount = 0
let highViolated = 0
let mediumViolated = 0
for (const [id, severity, desc, run] of cases) {
  const result = await run()
  if (result.violated) {
    violatedCount++
    if (severity === 'High') highViolated++
    else mediumViolated++
  }
  const tag = result.violated ? 'REFUTED' : 'HELD   '
  console.log(`[${tag}] ${id} (${severity}): ${desc}`)
  console.log(`          expected=${JSON.stringify(result.expected)} actual=${JSON.stringify(result.actual)}`)
}
console.log(`\nSummary: ${violatedCount}/${cases.length} counterexamples reproduced live (${highViolated} High, ${mediumViolated} Medium).`)
if (strict && violatedCount > 0) process.exit(1)
