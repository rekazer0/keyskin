/**
 * Property-based tests for SSF (Sogou), SSF Animations, Palm (SXI), and Xunfei Diff/Preview.
 * Covers bug families:
 * - SSF-CONVERT-14 (21 commits): f059fe82, 5a09eccb, df2f26c9, 3db9d1a2, 19ce12bd, 48af7b17, 689e0740, 5c0ec0b0, 2f6e792e, d988f041, 4123d2d5, 789be489, 8d7b692e, 9a32f31a, ac0bc97d, 5774c79e, 4cb27945, 6b00938c, a149391a, e057df2d, 6c514694
 * - SSF-ANIM-15 (4 commits): bd32faba, 4cd4ab47, 5a09eccb, 6c514694
 * - PALM-SXI-16 (17 commits): 733189fd, 5a09eccb, c663baac, c75e2e9f, e4c1c996, 19114726, 2d4c66ea, 19a1db0f, cd5ea9da, 1d94d57f, 67a54efa, eafebcf7, 3c6b1e7c, 882ca30a, 1cb9686e, 4df0d767, dec10e74
 * - XUNFEI-DIFF-22 (3 commits): 5a09eccb, db7ae487, 179f6bb2
 */
import assert from 'node:assert/strict'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { encodePng } from '../src/png-codec.ts'
import { pngSize } from '../src/png-size.ts'
import { parseXmlPlist } from '../src/xml-plist.ts'
import { SsfArtwork } from '../src/ssf/ssf-artwork.ts'
import { SsfPackage, decodeSsfText, parseSsfImage, ssfColor } from '../src/ssf/ssf-package.ts'
import { mirrorSsfEdit, scaleSsfLook, ssfResolutionOf, ssfResolutionTwins } from '../src/ssf/ssf-resolutions.ts'
import { isSkinContainer, unpackSkinContainer } from '../src/ssf/ssf-container.ts'
import { ssfToBaiduFiles } from '../src/ssf/ssf-to-baidu.ts'
import { compareFrameNames, isNoopBacklightFrames, readSsfBacklightDelay, splitSsfList } from '../src/ssf/ssf-backlight.ts'
import { BaiduSsfMotion, collectBaiduBacklightOp } from '../src/ssf/baidu-anim-to-ssf.ts'
import { PALM_INT_MAX, compactPalmJSON, encodePalmJSON } from '../src/palm/palm-json.ts'
import { parseIniSections, stripSpaces, toBool, toDouble, toInt, toPoint, toRect } from '../src/palm/palm-ini.ts'
import { PalmVirtualRoot, normalizePalmPath, palmBaseName, palmJoinPath } from '../src/palm/palm-vfs.ts'
import { fixTouchRects } from '../src/palm/palm-touch-rect.ts'
import { baseModel } from '../src/palm/palm-models.ts'
import { palmStyleKindOf } from '../src/palm/palm-style-edit.ts'
import { removeMissingAnimationKeys } from '../src/palm/palm-export-layout.ts'
import { sxiDirectEdit } from '../src/palm/sxi-animation-direct.ts'
import { sxiBaiduFiles } from '../src/palm/sxi-to-baidu.ts'
import { buildSxiZip } from '../src/palm/palm-export.ts'
import { emptyClip } from '../src/animation-preview-model.ts'
import { compareScreenshots } from '../src/xunfei/xunfei-diff.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const SSF_CONVERT_COMMITS = [
  'f059fe8233b80fb2ca863c522442ce34a30422b9',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'df2f26c9b4bdde29aaaf2621dc22f964c0924036',
  '3db9d1a22d40b15d21b89e3b3af890030c70e194',
  '19ce12bdb1800d4c951ff3ed8ae156796d4e38fa',
  '48af7b171320bcd6ae6d54148deecf1fc0467175',
  '689e07401985d47a65a6a358837351851b386f1f',
  '5c0ec0b0f88811ebda53e963da615ff74cb461b2',
  '2f6e792ed7226c4d5acd6df6c4a0182b5212de03',
  'd988f041e10906cbc93c476cfa60d10b456ef7c8',
  '4123d2d5f63bc1d6a75a02a9441695f6c347fa06',
  '789be489af5bc85d9062c8a82088f807c715fc2a',
  '8d7b692ea2173e7adb4aba10dc609e214bdee721',
  '9a32f31a5ff78febeb8e3e362486215a19a842ec',
  'ac0bc97da359e9fa9bd524d35c1d157c25fd4a9c',
  '5774c79e6c36bfe0e234e6bb9cda4a43b24b472e',
  '4cb27945d9d4948333192bd0059138b1fc323270',
  '6b00938ce2b6193fc9cdefc1159cd98513cd2870',
  'a149391a905ecf7f717a5d6566be64e3e975a807',
  'e057df2d0e92e21ae6e9bb670791b5c4c115fe13',
  '6c5146944d4b8754eb1476eca3c6af8729629d55',
]

const SSF_ANIM_COMMITS = [
  'bd32faba8365f4d566d9aca61bb94a5e63789b40',
  '4cd4ab470309115411c78bf13d66a686bf531ebf',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '6c5146944d4b8754eb1476eca3c6af8729629d55',
]

const PALM_SXI_COMMITS = [
  '733189fdb59d5645f8c90c025873113baa5cc62c',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'c663baac4e087466b2143d34fa849977094fdbae',
  'c75e2e9fc3403008e878da2204457b2643fa07bb',
  'e4c1c9960da6272b0ad8fd7504519a80784abb85',
  '19114726d199e766d33bf4be5d38daf50390a7dc',
  '2d4c66ea0b229c5d1e035002b705ec8352ba474f',
  '19a1db0f67cfb570b26cf78008d74459c1a06225',
  'cd5ea9da1a50cd2331d9c6b447fc8fdd3302ff47',
  '1d94d57f8e9f479805026fa06e5c4f29cb17b7ee',
  '67a54efa3074d0846361f38ae6c92b61b4e74de9',
  'eafebcf7e3b8ed22ffd1077bc69a2b2793edef5d',
  '3c6b1e7cacead416478f787fffcae6d60c695828',
  '882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1',
  '1cb9686ede7af8ba4d643445d8549bcc7d83392b',
  '4df0d76713e9f4636931cc4849ff2a5ac16382db',
  'dec10e740f2d9a4f95d3e43ac1ab891c58dc5f91',
]

const XUNFEI_DIFF_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'db7ae487d195eafbfd9d6ff239f50072f0d88f37',
  '179f6bb23bb516092223106b27a1ea824dbc090a',
]

const tinyPng = encodePng({ width: 8, height: 8, data: new Uint8Array(256).fill(220) })

// ---------------------------------------------------------------------------
// SSF-CONVERT-14: Sogou Text Decoding, Twin Scaling & Cross-Format Conversion
// ---------------------------------------------------------------------------

propertyTest(
  'decodeSsfText round-trips UTF-8, UTF-16LE (BOM), UTF-16BE (BOM) and tolerates GBK bytes',
  fc.unicode({ minLength: 0, maxLength: 32, noControl: true }),
  (text) => {
    assert.equal(decodeSsfText(strToU8(text)), text)
    const le = new Uint8Array(2 + text.length * 2)
    le[0] = 0xff; le[1] = 0xfe
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      le[2 + i * 2] = code & 0xff
      le[3 + i * 2] = code >> 8
    }
    assert.equal(decodeSsfText(le), text)
    const be = new Uint8Array(2 + text.length * 2)
    be[0] = 0xfe; be[1] = 0xff
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      be[2 + i * 2] = code >> 8
      be[3 + i * 2] = code & 0xff
    }
    assert.equal(decodeSsfText(be), text)
    // GBK bytes for "中文" (D6 D0 CE C4)
    assert.equal(decodeSsfText(Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4])), '中文')
  },
  { runs: 60, sync: true, family: 'SSF-CONVERT-14', commits: SSF_CONVERT_COMMITS },
)

propertyTest(
  'parseSsfImage, ssfColor, scaleSsfLook, ssfResolutionTwins, and mirrorSsfEdit preserve pixel scaling & non-pixel fidelity',
  fc.record({
    l: fc.integer(0, 40),
    w: fc.integer(1, 40),
    t: fc.integer(0, 40),
    h: fc.integer(1, 40),
    col: fc.color(),
    scale: fc.constantFrom(0.5, 2 / 3, 1, 1.5, 2),
    fontSize: fc.integer(16, 60),
  }),
  ({ l, w, t, h, col, scale, fontSize }) => {
    const parsed = parseSsfImage(`btn.png,${l},${l + w},${t},${t + h}`)
    assert.deepEqual(parsed?.stretch, [l, l + w, t, t + h])
    assert.equal(parseSsfImage('bad.txt,1,2,3,4'), undefined)

    const normColor = ssfColor(col)
    assert.ok(normColor && /^[0-9A-F]{8}$/.test(normColor))
    assert.equal(ssfColor(normColor), normColor)

    const before = `[KEY]\nTEXT_SIZE=10\nTEXT_COLOR=#112233\nBACK_IMG=local.png\n`
    const after = `[KEY]\nTEXT_SIZE=${fontSize}\nTEXT_COLOR=#${normColor}\nBACK_IMG=changed.png\n`
    const twin = `[KEY]\nTEXT_SIZE=10\nTEXT_COLOR=#112233\nBACK_IMG=twin_local.png\n`
    const mirrored = IniDocument.parse(mirrorSsfEdit(before, after, twin, { scale, sharedImage: () => false }))
    assert.equal(mirrored.get('KEY', 'TEXT_COLOR'), `#${normColor}`)
    assert.equal(mirrored.get('KEY', 'BACK_IMG'), 'twin_local.png', 'non-shared twin image must stay untouched')
    assert.equal(Number(mirrored.get('KEY', 'TEXT_SIZE')), Math.max(2, Math.round(fontSize * scale)))

    const scaled = scaleSsfLook(`[KEY]\nBACK_IMG=btn.png,${l},${l + w},${t},${t + h}\nTEXT_SIZE=${fontSize}\n`, scale, scale)
    const scaledImg = parseSsfImage(/BACK_IMG=(.+)/.exec(scaled)[1])
    assert.ok(scaledImg?.stretch && scaledImg.stretch[0] < scaledImg.stretch[1] && scaledImg.stretch[2] < scaledImg.stretch[3])

    assert.equal(ssfResolutionOf('1080/status1/phoneSkin.ini'), 1080)
    const twins = ssfResolutionTwins(['1080/status1/phoneSkin.ini', '720/status1/phoneSkin.ini'], '1080/status1/phoneSkin.ini', 'status1')
    assert.deepEqual(twins, ['720/status1/phoneSkin.ini'])
  },
  { runs: 60, sync: true, family: 'SSF-CONVERT-14', commits: SSF_CONVERT_COMMITS },
)

propertyTest(
  'ssfToBaiduFiles tolerates corrupt PNGs, maintains STYLE_NUM >= maxStyleID, and unpackSkinContainer rejects garbage',
  fc.record({
    corruptPng: fc.boolean(),
    colorHex: fc.color({ format: 'bare6' }),
    garbage: fc.bytes({ minLength: 0, maxLength: 32 }),
  }),
  async ({ corruptPng, colorHex, garbage }) => {
    assert.equal(typeof isSkinContainer(garbage), 'boolean')
    await assert.rejects(() => unpackSkinContainer(garbage))

    const ssfZip = zipSync({
      'phoneTheme.ini': strToU8('[General]\nskin_name=PropSsf\n'),
      '1080/phoneSkin.ini': strToU8(
        `[BACKGROUND]\nBACK_IMG=bg.png\n[CAND_BG]\nBACK_IMG=cand.png\n[KEY_GENERAL]\nBACK_IMG=key.png\nTEXT_COLOR=#${colorHex}\n`,
      ),
      '1080/bg.png': corruptPng ? strToU8('not-a-png') : tinyPng,
      '1080/cand.png': tinyPng,
      '1080/key.png': tinyPng,
    })
    const pkg = await SsfPackage.open(ssfZip)
    const base = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=Base\n')],
      ['res/default.css', strToU8('[GLOBAL]\nSTYLE_NUM=2\n[STYLE1]\nNM_COLOR=000000\n[STYLE2]\nNM_COLOR=ffffff\n')],
      ['port/gen.ini', strToU8('[PANEL]\nSIZE=1080,640\n[CAND]\nBACK_STYLE=1\n[SCAND]\nBACK_STYLE=2\n')],
      ['port/py_26.ini', strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nBACK_STYLE=1\n')],
    ]), 'bds')
    const { files } = await ssfToBaiduFiles(pkg, base, 1080, 'bds')
    const cssEntry = [...files.entries()].find(([k]) => /default\.css$/i.test(k))
    assert.ok(cssEntry, 'converted files must include default.css')
    const css = IniDocument.parse(decodeSsfText(cssEntry[1]))
    const maxId = Math.max(0, ...css.sections().map((s) => Number(/^STYLE(\d+)$/.exec(s)?.[1] ?? 0)))
    const styleNum = Number(css.get('GLOBAL', 'STYLE_NUM') ?? 0)
    assert.ok(styleNum >= maxId, `STYLE_NUM (${styleNum}) must be >= max style id (${maxId})`)
  },
  { runs: 15, family: 'SSF-CONVERT-14', commits: SSF_CONVERT_COMMITS },
)

// ---------------------------------------------------------------------------
// SSF-ANIM-15: Natural Frame Order, REPEAT_COUNT Guard, Comma PRESS_ANIM & Corrupt GIF Catch
// ---------------------------------------------------------------------------

propertyTest(
  'compareFrameNames defines a strict total natural order where numeric suffixes sort numerically',
  fc.record({
    prefix: fc.constantFrom('frame', 'a', 'glow_', 'key'),
    a: fc.integer(0, 120),
    b: fc.integer(0, 120),
  }),
  ({ prefix, a, b }) => {
    const left = `${prefix}${a}.png`
    const right = `${prefix}${b}.png`
    const cmp = compareFrameNames(left, right)
    assert.equal(Math.sign(cmp), Math.sign(a - b))
    assert.equal(compareFrameNames(left, left), 0)
    assert.equal(Math.sign(compareFrameNames(right, left)), cmp === 0 ? 0 : -Math.sign(cmp))
    assert.deepEqual(splitSsfList(`${left},${right}`), [left, right])
    assert.equal(isNoopBacklightFrames([]), true)
    const op = IniDocument.parse('[C]\ntime_delay=40\n')
    assert.equal(readSsfBacklightDelay(op, 'C'), 40)
  },
  { runs: 80, sync: true, family: 'SSF-ANIM-15', commits: SSF_ANIM_COMMITS },
)

propertyTest(
  'BaiduSsfMotion never emits NaN REPEAT_COUNT, processes comma-separated PRESS_ANIM, and collectBaiduBacklightOp catches corrupt GIFs',
  fc.record({
    repeatCnt: fc.constantFrom('inf', 'INF', '0', '-5', '1', '3', 'abc', '', 'NaN', 'Infinity'),
    repeatMode: fc.constantFrom('0', '1'),
    pressAnim: fc.constantFrom('1', '1,2', ' 1 , , 2 '),
    badGif: fc.bytes({ minLength: 1, maxLength: 32 }),
  }),
  ({ repeatCnt, repeatMode, pressAnim, badGif }) => {
    const anims = IniDocument.parse(
      `[ANIM1]\nTYPE=0\nDURATION=120\nFROM=255\nTO=100\nREPEAT_CNT=${repeatCnt}\nREPEAT_MODE=${repeatMode}\n` +
      `[ANIM2]\nTYPE=1\nDURATION=100\nFROM=0\nTO=45\n`,
    )
    const styles = IniDocument.parse(`[STYLE1]\nPRESS_ANIM=${pressAnim}\n`)
    const layout = IniDocument.parse('[KEY1]\nBACK_STYLE=1\n')
    const out = IniDocument.parse('')
    const warnings = []
    const motion = new BaiduSsfMotion(anims, styles, warnings, 1, () => undefined, out)
    const animStyle = motion.press(layout, 'KEY1', { width: 100, height: 100 }, { width: 1080, height: 640 })
    assert.ok(animStyle)
    for (const e of out.entries()) {
      if (e.key === 'REPEAT_COUNT') {
        assert.notEqual(e.value, 'NaN')
        assert.ok(e.value === '-1' || /^\d+$/.test(e.value), `invalid REPEAT_COUNT: ${e.value}`)
      }
    }

    // Corrupt GIF in CATEGORY=2 must be caught cleanly with a warning
    const archive = SkinArchive.fromFiles(new Map([
      ['res/anim.ini', strToU8('[ANIM1]\nCATEGORY=2\nANIM_PATH=broken.gif\n')],
      ['res/default.css', strToU8('[STYLE1]\nPRESS_ANIM=1\n')],
      ['res/broken.gif', badGif],
      ['port/py_26.ini', strToU8('[KEY1]\nCENTER=a\nBACK_STYLE=1\n')],
    ]), 'bds')
    const op = IniDocument.parse('')
    const gifWarnings = []
    const handled = collectBaiduBacklightOp(archive, 'light', '1080/', undefined, new Map(), op, gifWarnings)
    assert.equal(handled.has('broken.gif'), false)
    assert.equal(op.sections().length, 0, 'corrupt GIF must not emit bogus op.ini clip')
  },
  { runs: 45, sync: true, family: 'SSF-ANIM-15', commits: SSF_ANIM_COMMITS },
)

// ---------------------------------------------------------------------------
// PALM-SXI-16: Models, Style Classification, Plist Escaping, Placeholder Filtering & 88x88 Toolbar Icons
// ---------------------------------------------------------------------------

propertyTest(
  'baseModel preserves layerSlots alignment, palmStyleKindOf obeys classification precedence, and sxiDirectEdit guards type 5',
  fc.record({
    fore: fc.constantFrom('1,,3', ',2,', '5,6'),
    hasAnim: fc.boolean(),
    hasImg: fc.boolean(),
    hasText: fc.boolean(),
    hasColor: fc.boolean(),
    hasSound: fc.boolean(),
  }),
  ({ fore, hasAnim, hasImg, hasText, hasColor, hasSound }) => {
    const model = baseModel({ FORE_STYLE: fore, POS_TYPE: ',2,', FORE_ANIM_STYLE: '7,,' })
    assert.equal(model.base_f.length, fore.split(',').length)
    assert.equal(model.base_o.length, fore.split(',').length)
    assert.equal(model.base_fa.length, 3)

    const style = {}
    if (hasAnim) style.s_5 = { p: 1 }
    if (hasImg) style.s_2 = { normal: 'keys,1' }
    if (hasText) style.s_1 = { text: 'A', ...(hasColor ? { c_normal: '#ffffff' } : {}) }
    else if (hasColor) style.s_1 = { c_normal: '#ffffff', for_back: true }
    if (hasSound) style.s_4 = { path_1: 'click.wav' }

    const kind = palmStyleKindOf(style)
    if (hasAnim) assert.equal(kind, 'anim')
    else if (hasImg) assert.equal(kind, 'image')
    else if (hasText) assert.equal(kind, 'text')
    else if (hasColor) assert.equal(kind, 'color')
    else if (hasSound) assert.equal(kind, 'sound')
    else assert.equal(kind, 'empty')

    // sxiDirectEdit must reject type-5 animation models
    const clip = { ...emptyClip(), tracks: [{ kind: 'opacity', from: 255, to: 0, duration: 100 }] }
    const type5Table = { '1': { a1: { b: { t: 5 }, to: 100, duration: 100 } } }
    assert.equal(sxiDirectEdit(type5Table, '1', clip, () => {}), undefined)
  },
  { runs: 60, sync: true, family: 'PALM-SXI-16', commits: PALM_SXI_COMMITS },
)

propertyTest(
  'sxiBaiduFiles escapes XML special chars & strips NaN/Infinity in menu plists, and removeMissingAnimationKeys preserves real keys',
  fc.record({
    label: fc.constantFrom('A<B>&"C\'', '符号<1>', 'plain'),
    missingAnimId: fc.integer(10, 99),
  }),
  ({ label, missingAnimId }) => {
    // XML plist escaping via sxiBaiduFiles
    const skin = {
      default: {
        s_info: { ss_1: {}, ss_2: {} },
        port_layout: {
          b: {},
          menu: [[{ id: label, title: label, count: 1, badNum: NaN, badInf: Infinity, ok: true }]],
        },
      },
    }
    const files = sxiBaiduFiles(skin)
    for (const [path, text] of files) {
      if (path.endsWith('.plist')) {
        assert.ok(!text.includes('NaN'), 'plist must never contain NaN')
        assert.ok(!text.includes('Infinity'), 'plist must never contain Infinity')
        assert.ok(parseXmlPlist(strToU8(text)) !== undefined, `plist ${path} must parse cleanly`)
      }
    }

    // removeMissingAnimationKeys removes ONLY pure placeholder keys referencing missing animations
    const theme = {
      s_info: {
        ss_1: {
          '1': { s_5: { p: missingAnimId } },
          '2': { s_5: { p: 1 } },
        },
        ss_2: { '1': { a1: { t: 0, duration: 100 } } },
      },
      port_layout: {
        b: {
          full26Pinyin: {
            keys: [
              { id: 'placeholder', b: { asi: 1 }, values: [], rect: [[0, 0], [50, 50]] },
              { id: 'real_action', b: { asi: 1 }, values: [4, 'a'], rect: [[50, 0], [50, 50]] },
              { id: 'valid_anim', b: { asi: 2 }, values: [], rect: [[100, 0], [50, 50]] },
            ],
          },
        },
      },
    }
    const warnings = []
    removeMissingAnimationKeys(theme, warnings)
    const remainingIds = theme.port_layout.b.full26Pinyin.keys.map((k) => k.id)
    assert.deepEqual(remainingIds, ['real_action', 'valid_anim'])
    assert.ok(warnings.length === 1)
  },
  { runs: 40, sync: true, family: 'PALM-SXI-16', commits: PALM_SXI_COMMITS },
)

propertyTest(
  'buildSxiZip emits 88x88 PNGs for _iphone@3x, _ipad, and _ipad@2x toolbar icon variants',
  fc.record({
    w: fc.constantFrom(32, 64, 80, 120),
    h: fc.constantFrom(32, 64, 80, 60),
  }),
  ({ w, h }) => {
    const iconPng = encodePng({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(180) })
    const bdi = SkinArchive.open(zipSync({
      'skin/Info.txt': strToU8('SkinName=ToolbarTest\n'),
      'skin/res/default.css': strToU8('[STYLE1]\nNM_COLOR=ffffff\n'),
      'skin/port/gen.ini': strToU8('[PANEL]\nSIZE=1080,640\n'),
      'skin/port/py_26.ini': strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nBACK_STYLE=1\n'),
      'skin/res/logo/tool_a_iphone@3x.png': iconPng,
    }), 'bdi')
    const { bytes } = buildSxiZip(bdi)
    const entries = unzipSync(bytes)
    for (const suffix of ['_iphone@3x.png', '_ipad.png', '_ipad@2x.png']) {
      const matchKey = Object.keys(entries).find((k) => k.endsWith(`tool_a${suffix}`))
      assert.ok(matchKey, `missing toolbar variant tool_a${suffix}`)
      assert.deepEqual(pngSize(entries[matchKey]), [88, 88])
    }
  },
  { runs: 10, sync: true, family: 'PALM-SXI-16', commits: PALM_SXI_COMMITS },
)

propertyTest(
  'Palm JSON, INI, VFS, and fixTouchRects preserve round-trip & geometry invariants',
  fc.record({
    n: fc.integer(-50000, 50000),
    b: fc.boolean(),
    rect: fc.rect({ minCoord: 0, maxCoord: 400, minDim: 10, maxDim: 100 }),
    boardWidth: fc.integer(300, 1080),
    keyCount: fc.integer(3, 6),
  }),
  ({ n, b, rect, boardWidth, keyCount }) => {
    const obj = { num: n, flag: b, path: 'a/b/c.png' }
    assert.deepEqual(JSON.parse(encodePalmJSON(obj)), obj)
    assert.deepEqual(JSON.parse(compactPalmJSON(obj)), obj)
    assert.ok(encodePalmJSON(obj).includes('\\/'))

    assert.equal(toInt(String(n)), n)
    assert.equal(toInt('inf'), PALM_INT_MAX)
    assert.equal(toDouble(String(n)), n)
    assert.equal(toBool(b ? 'true' : 'false'), b)
    assert.deepEqual(toPoint(`${rect[0]},${rect[1]}`), [rect[0], rect[1]])
    assert.deepEqual(toRect(rect.join(',')), [[rect[0], rect[1]], [rect[2], rect[3]]])
    assert.equal(stripSpaces('a b c'), 'abc')
    assert.equal(parseIniSections(`[S]\nK = ${n}\n`)[0].entries.K, String(n))

    const root = new PalmVirtualRoot([{ path: 'a/b/c.json', bytes: strToU8('{}') }])
    assert.equal(root.exists(normalizePalmPath('a/b/c.json')), true)
    assert.equal(palmBaseName('a/b/c.json'), 'c.json')
    assert.equal(palmJoinPath('a/b', 'c.json'), 'a/b/c.json')

    const spacing = Math.floor(boardWidth / (keyCount + 1))
    const keyW = Math.max(10, Math.floor(spacing * 0.6))
    const keys = Array.from({ length: keyCount }, (_, i) => {
      const x = Math.floor((i + 0.5) * spacing)
      return { rect: [[x, 10], [keyW, 40]], hit_rect: [[x, 10], [keyW, 40]] }
    })
    const maps = { defaultGlobal: { board: { size: [boardWidth, 300] } }, full26Pinyin: { board: { size: [boardWidth, 300] }, keys } }
    fixTouchRects(maps)
    assert.equal(maps.full26Pinyin.keys[0].hit_rect[0][0], 0)
  },
  { runs: 50, sync: true, family: 'PALM-SXI-16', commits: PALM_SXI_COMMITS },
)

// ---------------------------------------------------------------------------
// XUNFEI-DIFF-22: 3-Channel RGB SSIM Sensitivity, Symmetry & Zero-Variance Stability
// ---------------------------------------------------------------------------

propertyTest(
  'compareScreenshots satisfies reflexivity, symmetry, zero-variance stability, and 3-channel (G/B) SSIM sensitivity',
  fc.record({
    w: fc.integer(1, 20),
    h: fc.integer(1, 20),
    baseR: fc.integer(40, 180),
    baseG: fc.integer(40, 180),
    baseB: fc.integer(40, 180),
    channel: fc.constantFrom(1, 2), // Green-only or Blue-only perturbation
    delta: fc.integer(40, 70),
  }),
  ({ w, h, baseR, baseG, baseB, channel, delta }) => {
    const dataA = new Uint8ClampedArray(w * h * 4)
    const dataB = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < dataA.length; i += 4) {
      dataA[i] = baseR
      dataA[i + 1] = baseG
      dataA[i + 2] = baseB
      dataA[i + 3] = 255
      dataB[i] = baseR
      dataB[i + 1] = baseG
      dataB[i + 2] = baseB
      dataB[i + 3] = 255
      dataB[i + channel] = Math.min(255, dataB[i + channel] + delta)
    }
    const imgA = { width: w, height: h, data: dataA }
    const imgB = { width: w, height: h, data: dataB }

    // Reflexivity & zero-variance solid image stability (no 0/0 NaN)
    const self = compareScreenshots(imgA, imgA)
    assert.equal(self.similarity, 100)
    assert.equal(self.diffPixelCount, 0)
    assert.equal(self.mse, 0)
    assert.equal(self.ssim, 1)

    // Symmetry & G/B-only channel sensitivity
    const ab = compareScreenshots(imgA, imgB)
    const ba = compareScreenshots(imgB, imgA)
    assert.equal(ab.diffPixelCount, ba.diffPixelCount)
    assert.equal(ab.mse, ba.mse)
    assert.equal(ab.similarity, ba.similarity)
    assert.ok(Math.abs(ab.ssim - ba.ssim) <= 1e-4)
    assert.ok(Number.isFinite(ab.ssim) && ab.ssim >= 0 && ab.ssim < 1, `G/B-only change must reduce SSIM < 1, got ${ab.ssim}`)
    assert.ok(ab.diffPixelCount > 0, 'G/B-only change exceeding tolerance must increase diffPixelCount > 0')
  },
  { runs: 40, sync: true, family: 'XUNFEI-DIFF-22', commits: XUNFEI_DIFF_COMMITS },
)

propertyTest(
  'SSF interns identical PNG bytes for all array view alignments',
  fc.bytes({ minLength: 4, maxLength: 4 }),
  (data) => {
    const bytes = encodePng({ width: 1, height: 1, data })
    const images = new SsfArtwork()
    const original = images.artwork({ id: 'original', bytes })
    for (let offset = 1; offset <= 4; offset++) {
      const view = new Uint8Array(bytes.length + offset).subarray(offset)
      view.set(bytes)
      assert.equal(images.artwork({ id: String(offset), bytes: view }), original)
    }
  },
  { runs: 30, sync: true, family: 'SSF-CONVERT-14', commits: SSF_CONVERT_COMMITS },
)
