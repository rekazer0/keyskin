/**
 * Property-based tests for BDS package completion, iOS/Android toolbar geometry & iOS 26 transparency,
 * and export-time font baking / atlas packing / lossless restore.
 * Covers bug families:
 * - BDS-PACKAGE-11 (7 commits): 300aaa94, 3ccff6b9, 733189fd, 281e6641, 882ca30a, 5a09eccb, 4309f4a3
 * - IOS-TOOLBAR-12 (15 commits): 733189fd, 5fae1d22, d49977a7, 882ca30a, 1cb9686e, 4df0d767, 87a712bd, c9ba3f4e, d3474309, 1aeb9229, 3d4c38e2, e8e8d4f6, bb4f752b, 629af701, ba18ea70
 * - FONT-BAKE-13 (6 commits): d2070ca4, 4ad3c3da, 956573ff, 72fdca4e, 6c4ae15d, 80c615c1
 */
import assert from 'node:assert/strict'
import { strFromU8, strToU8 } from 'fflate'
import { IniDocument, layerSlots } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { composeAtlasPng, encodePng } from '../src/png-codec.ts'
import {
  completeBdsPackage,
  globalFirst,
  symbolLayoutFrom,
  withInheritedSections,
  withMoreDefaults,
} from '../src/bds-package.ts'
import { addForeground } from '../src/bdi-panel-export.ts'
import {
  adaptIosToolbarGeometry,
  fixedToolbarIconRect,
  iosToolbarScale,
} from '../src/ios-toolbar-geometry.ts'
import {
  fillIosToolbarEdgeSizes,
  logoImageConfig,
  logoLayout,
  plist,
  refreshIosLogo,
  toolbarMenuItem,
} from '../src/ios-toolbar.ts'
import { adaptIos26KeyboardLayout, adaptIos26Variant, isIos26KeyboardLayout } from '../src/ios26.ts'
import { parseXmlPlist } from '../src/xml-plist.ts'
import {
  BAKED_IMAGE,
  bakeableStyles,
  bakedTileText,
  keyForegroundStyleIDs,
  packTiles,
  usesBakedFontImage,
  withBakedStyles,
  withoutBakedStyles,
} from '../src/font-bake.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const BDS_PACKAGE_COMMITS = [
  '300aaa9478d5a7a7e7aab17c9e6500c0b509d6ba',
  '3ccff6b9a44ab2440af17b219456973d6559ebe3',
  '733189fdb59d5645f8c90c025873113baa5cc62c',
  '281e6641f6abdac063b78af128ec0c16ea513afb',
  '882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '4309f4a35dfcbad74a6092dcea1e02c4466a4000',
]

const IOS_TOOLBAR_COMMITS = [
  '733189fdb59d5645f8c90c025873113baa5cc62c',
  '5fae1d22256c7501b034841f945ee80ea2eff996',
  'd49977a78ae4f2ba688cce30e4015728f0612912',
  '882ca30a6927c7b0bf9fcf6aa5cb59849e1adad1',
  '1cb9686ede7af8ba4d643445d8549bcc7d83392b',
  '4df0d76713e9f4636931cc4849ff2a5ac16382db',
  '87a712bdfd55c0358c2649285a42899ad8d76983',
  'c9ba3f4e7cac28a74ecd2a2cdb7cd7c0e78589d2',
  'd3474309a36fd51b80b6866ef482012db316f33c',
  '1aeb9229e48660a0a69f94cdf619b8365fb3dcfe',
  '3d4c38e230322b1e02b77141474dd2c5a0ab6298',
  'e8e8d4f60316c78b80b2d04ed551f5125a21851f',
  'bb4f752b80b0de37cc7e81a7fec8406452454962',
  '629af70161f43c48121ee1b7aca6d3120bfaa398',
  'ba18ea7085b48dfddd791030981ded54986e8235',
]

const FONT_BAKE_COMMITS = [
  'd2070ca4f3eab30fc59162db3a35c193d80913c7',
  '4ad3c3da7de13105bce26f215114fc9ba2341690',
  '956573ff279db5b555aca2863fd497728771ae4d',
  '72fdca4e2ab3b796c0834926fdef10009752c3be',
  '6c4ae15dae3fc6bf2bdb5e261fb5568ec90c9f8e',
  '80c615c187daa68fd7eacbe5aa8f2e3250bf935b',
]

const tinyPng = encodePng({ width: 8, height: 8, data: new Uint8Array(256).fill(255) })

// ---------------------------------------------------------------------------
// BDS-PACKAGE-11: CRLF Info.txt, globalFirst, symbolLayoutFrom, broken logo .til, addForeground
// ---------------------------------------------------------------------------

propertyTest(
  'globalFirst moves [GLOBAL] to first section without losing any section or key-value pair',
  fc.record({
    beforeCount: fc.integer(0, 4),
    afterCount: fc.integer(0, 4),
    hasGlobal: fc.boolean(),
    hasBom: fc.boolean(),
  }),
  ({ beforeCount, afterCount, hasGlobal, hasBom }) => {
    const parts = []
    for (let i = 1; i <= beforeCount; i++) parts.push(`[STYLE${i}]\nNM_COLOR=112233\n`)
    if (hasGlobal) parts.push('[GLOBAL]\nSTYLE_NUM=10\n')
    for (let i = 1; i <= afterCount; i++) parts.push(`[STYLE${beforeCount + i}]\nHL_COLOR=445566\n`)
    const src = (hasBom ? '\uFEFF' : '') + parts.join('')
    const orig = IniDocument.parse(src)
    const out = globalFirst(src)
    const parsed = IniDocument.parse(out)
    if (hasGlobal) {
      assert.equal(parsed.sections()[0], 'GLOBAL')
    }
    assert.equal(parsed.sections().length, orig.sections().length)
    for (const sec of orig.sections()) {
      for (const e of orig.entries(sec)) {
        assert.equal(parsed.get(sec, e.key), e.value)
      }
    }
  },
  { runs: 60, sync: true, family: 'BDS-PACKAGE-11', commits: BDS_PACKAGE_COMMITS },
)

propertyTest(
  'completeBdsPackage enforces CRLF Info.txt, adds [INPUT]/[CAND]/[MORE], builds symbol.ini, and deletes broken pop_menu_icons.til',
  fc.record({
    corruptMenuTil: fc.boolean(),
    hasSymbolIni: fc.boolean(),
  }),
  async ({ corruptMenuTil, hasSymbolIni }) => {
    const files = new Map([
      ['Info.txt', strToU8('SkinName=BdsTest\nSupportPlatform=A\n')],
      ['res/default.css', strToU8('[STYLE1]\nNM_COLOR=000000\n[GLOBAL]\nSTYLE_NUM=1\n')],
      ['port/gen.ini', strToU8('[PANEL]\nSIZE=1080,640\n')],
      ['port/py_9.ini', strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\n[LIST]\nFORE_STYLE=1\n')],
      ['res/logo/pop_menu_icons.png', tinyPng],
      ['res/logo/pop_menu_icons.til', strToU8(corruptMenuTil ? 'TILE_NUM=4[IMG1]\nSOURCE_RECT=0,0,8,8\n' : '[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,8,8\n')],
    ])
    if (hasSymbolIni) files.set('port/symbol.ini', strToU8('[PANEL]\nSIZE=1080,640\n'))
    const archive = SkinArchive.fromFiles(files, 'bds')
    await completeBdsPackage(archive, composeAtlasPng)

    // Info.txt must use CRLF everywhere
    const infoText = archive.getText('Info.txt')
    assert.ok(!/(?<!\r)\n/.test(infoText), 'Info.txt must use CRLF')

    // [GLOBAL] must be first in default.css
    assert.equal(archive.readIni('light/skin/res/default.css').sections()[0], 'GLOBAL')

    // [INPUT], [CAND], [MORE] exist in py_9.ini and [MORE] in gen.ini
    const py9 = archive.readIni('light/skin/port/py_9.ini')
    for (const sec of ['INPUT', 'CAND', 'MORE']) assert.equal(py9.hasSection(sec), true)
    assert.equal(archive.readIni('light/skin/port/gen.ini').hasSection('MORE'), true)

    // symbol.ini exists
    assert.ok(archive.hasFile('light/skin/port/symbol.ini'))
    assert.ok(symbolLayoutFrom(py9))
    assert.ok(IniDocument.parse(withInheritedSections('[PANEL]\nSIZE=1080,640\n')).hasSection('CAND'))
    assert.ok(IniDocument.parse(withMoreDefaults('[PANEL]\nSIZE=1080,640\n', '1')).hasSection('MORE'))

    // Corrupted pop_menu_icons.til and paired .png are removed; valid ones stay
    assert.equal(archive.hasFile('light/skin/res/logo/pop_menu_icons.til'), !corruptMenuTil)
    assert.equal(archive.hasFile('light/skin/res/logo/pop_menu_icons.png'), !corruptMenuTil)
  },
  { runs: 25, family: 'BDS-PACKAGE-11', commits: BDS_PACKAGE_COMMITS },
)

propertyTest(
  'addForeground preserves 1-to-1 slot length alignment across FORE_STYLE, POS_TYPE, and FORE_ANIM_STYLE',
  fc.record({
    fore: fc.constantFrom('', '1', '1,,3', '1,2,3'),
    pos: fc.option(fc.constantFrom('2', '2,0', ',4'), 0.3),
    anim: fc.option(fc.constantFrom('9', ',9', '0,0,7'), 0.3),
    newId: fc.integer(10, 99).map(String),
    newAnim: fc.constantFrom('0', '5'),
  }),
  ({ fore, pos, anim, newId, newAnim }) => {
    const lines = ['[KEY1]', ...(fore ? [`FORE_STYLE=${fore}`] : []), ...(pos !== undefined ? [`POS_TYPE=${pos}`] : []), ...(anim !== undefined ? [`FORE_ANIM_STYLE=${anim}`] : [])]
    const doc = IniDocument.parse(lines.join('\n') + '\n')
    addForeground(doc, 'KEY1', newId, newAnim)
    const foreSlots = layerSlots(doc.get('KEY1', 'FORE_STYLE'))
    assert.equal(foreSlots.at(-1), newId)
    if (doc.get('KEY1', 'POS_TYPE') !== undefined) {
      assert.equal(layerSlots(doc.get('KEY1', 'POS_TYPE')).length, foreSlots.length)
    }
    if (doc.get('KEY1', 'FORE_ANIM_STYLE') !== undefined) {
      assert.equal(layerSlots(doc.get('KEY1', 'FORE_ANIM_STYLE')).length, foreSlots.length)
    }
  },
  { runs: 60, sync: true, family: 'BDS-PACKAGE-11', commits: BDS_PACKAGE_COMMITS },
)

// ---------------------------------------------------------------------------
// IOS-TOOLBAR-12: Toolbar Integer POS/SIZE, Edge Sizes, XML Plist & iOS 26 Layouts
// ---------------------------------------------------------------------------

propertyTest(
  'adaptIosToolbarGeometry writes integer POS and positive integer SIZE>=1 for all panel widths, and fixedToolbarIconRect stays in-bounds',
  fc.record({
    panelWidth: fc.constantFrom(480, 750, 1080, 1125, 1170, 1242),
    candHeight: fc.integer(60, 160),
    iconX: fc.integer(0, 400),
    iconW: fc.integer(20, 120),
  }),
  ({ panelWidth, candHeight, iconX, iconW }) => {
    const scale = iosToolbarScale(panelWidth, 430)
    assert.ok(Number.isFinite(scale) && scale > 0)
    const rect = fixedToolbarIconRect({ x: iconX, y: 10, width: iconW, height: 60 }, { width: 40, height: 40 }, panelWidth, candHeight)
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= panelWidth && rect.y + rect.height <= candHeight)

    const files = new Map([
      ['port/gen.ini', strToU8(`[PANEL]\nSIZE=${panelWidth},640\n[CAND]\nLAYOUT_NAME=cand\nVIEW_RECT=0,0,${panelWidth},${candHeight}\n[LOGO]\nLAYOUT_NAME=logo\n`)],
      ['port/cand.cnd', strToU8(`[CAND]\nTYPE=4\nVIEW_RECT=0,0,${panelWidth},${candHeight}\nICON_NUM=1\n[ICON1]\nPOS=${iconX},10\nSIZE=${iconW},60\nFIX_SIZE=40,40\nKEY=F31\n`)],
      ['res/default.css', strToU8('[STYLE1]\nNM_COLOR=ffffff\n')],
    ])
    adaptIosToolbarGeometry(files, 'bdi')
    const candOut = IniDocument.parse(strFromU8(files.get('port/cand.cnd')))
    const posParts = candOut.get('ICON1', 'POS')?.split(',').map(Number)
    const sizeParts = candOut.get('ICON1', 'SIZE')?.split(',').map(Number)
    if (posParts) {
      assert.ok(posParts.every(Number.isInteger), `POS must be integers: ${posParts}`)
    }
    if (sizeParts) {
      assert.ok(sizeParts.every((n) => Number.isInteger(n) && n >= 1), `SIZE must be integers >= 1: ${sizeParts}`)
    }
    fillIosToolbarEdgeSizes(files)
  },
  { runs: 50, sync: true, family: 'IOS-TOOLBAR-12', commits: IOS_TOOLBAR_COMMITS },
)

propertyTest(
  'plist/logoImageConfig/toolbarMenuItem/logoLayout emit valid well-formed XML plists and refreshIosLogo stays consistent',
  fc.record({
    id: fc.ident({ minLength: 1, maxLength: 8 }),
    title: fc.ident({ minLength: 1, maxLength: 8 }),
    normal: fc.ident({ minLength: 1, maxLength: 8 }),
    highlight: fc.ident({ minLength: 1, maxLength: 8 }),
  }),
  ({ id, title, normal, highlight }) => {
    const menuXml = plist([toolbarMenuItem(id, title, '0', normal, highlight)])
    const parsedMenu = parseXmlPlist(strToU8(menuXml))
    assert.ok(Array.isArray(parsedMenu) && parsedMenu.length === 1)

    const imgCfg = logoImageConfig(normal, highlight)
    assert.ok(parseXmlPlist(strToU8(imgCfg)) !== undefined)
    assert.ok(logoLayout('1', '2').includes('[PANEL]'))

    const archive = SkinArchive.fromFiles(new Map([
      ['skin/Info.txt', strToU8('SkinName=Logo\n')],
      ['skin/res/default.css', strToU8('[STYLE1]\nNM_COLOR=ffffff\n')],
    ]), 'bdi')
    refreshIosLogo(archive)
  },
  { runs: 40, sync: true, family: 'IOS-TOOLBAR-12', commits: IOS_TOOLBAR_COMMITS },
)

propertyTest(
  'adaptIos26KeyboardLayout adapts primary keyboard layouts while leaving auxiliary screens (sym_*, gen, cand) untouched',
  fc.record({
    layoutName: fc.constantFrom(
      'py_9.ini', 'py_26.ini', 'en_26.ini', 'en_9.ini', 'bh.ini', 'hw_full.ini', 'symbol.ini',
      'sym_1.ini', 'gen.ini', 'cand.cnd', 'emoji.ini', 'clipboard.ini',
    ),
    origStyle: fc.integer(1, 50).map(String),
  }),
  ({ layoutName, origStyle }) => {
    const variant = adaptIos26Variant('[CAND]\nBACK_STYLE=1\n', '[SCAND]\nBACK_STYLE=1\n', '[STYLE1]\nNM_COLOR=ffffff\n')
    assert.ok(variant.panelStyle)
    const src = `[PANEL]\nSIZE=1080,640\nBACK_STYLE=${origStyle}\n`
    const adapted = adaptIos26KeyboardLayout(layoutName, src, variant.panelStyle)
    const isPrimary = isIos26KeyboardLayout(layoutName)
    if (isPrimary) {
      assert.equal(IniDocument.parse(adapted).get('PANEL', 'BACK_STYLE'), variant.panelStyle)
    } else {
      assert.equal(adapted, src, `auxiliary layout ${layoutName} must remain unchanged`)
    }
  },
  { runs: 50, sync: true, family: 'IOS-TOOLBAR-12', commits: IOS_TOOLBAR_COMMITS },
)

// ---------------------------------------------------------------------------
// FONT-BAKE-13: Atlas Tile Packing & Lossless Bake/Restore Preserving Manual Images
// ---------------------------------------------------------------------------

propertyTest(
  'packTiles produces pairwise non-overlapping rectangles strictly inside [0, width] x [0, height] preserving exact sizes',
  fc.array(
    fc.record({ width: fc.integer(1, 300), height: fc.integer(1, 200) }),
    { minLength: 0, maxLength: 30 },
  ),
  (sizes) => {
    const packed = packTiles(sizes)
    assert.equal(packed.rects.length, sizes.length)
    assert.ok(packed.width >= 1 && packed.height >= 1)
    for (let i = 0; i < sizes.length; i++) {
      const [x, y, w, h] = packed.rects[i]
      assert.equal(w, sizes[i].width)
      assert.equal(h, sizes[i].height)
      assert.ok(x >= 0 && y >= 0 && x + w <= packed.width && y + h <= packed.height)
      for (let j = i + 1; j < sizes.length; j++) {
        const [x2, y2, w2, h2] = packed.rects[j]
        const overlap = x < x2 + w2 && x2 < x + w && y < y2 + h2 && y2 < y + h
        assert.equal(overlap, false, `packed tiles ${i} and ${j} overlap`)
      }
    }
    const tilText = bakedTileText(packed.rects)
    assert.equal(IniDocument.parse(tilText).get('GLOBAL', 'TILE_NUM'), String(sizes.length))
  },
  { runs: 70, sync: true, family: 'FONT-BAKE-13', commits: FONT_BAKE_COMMITS },
)

propertyTest(
  'withoutBakedStyles(withBakedStyles(css)) restores unmodified text styles while preserving manually replaced NM_IMG/HL_IMG',
  fc.record({
    show1: fc.constantFrom('A', '中', '确定', '123', '😀'),
    show2: fc.constantFrom('B', '英', '空格', '?!'),
    replaceManual: fc.boolean(),
  }),
  ({ show1, show2, replaceManual }) => {
    const layout = '[KEY1]\nFORE_STYLE=1,2\n'
    const fgIds = keyForegroundStyleIDs([layout])
    assert.ok(fgIds.has('1') && fgIds.has('2'))

    const css = `[STYLE1]\nSHOW=${show1}\nFONT_SIZE=28\nNM_COLOR=112233\n[STYLE2]\nSHOW=${show2}\nFONT_SIZE=24\nNM_COLOR=445566\n`
    const bakeable = bakeableStyles(css, fgIds)
    assert.equal(bakeable.length, 2)

    let baked = withBakedStyles(css, [
      { id: '1', normal: 1, highlight: 2 },
      { id: '2', normal: 3, highlight: 4 },
    ])
    assert.equal(usesBakedFontImage(baked), true)

    if (replaceManual) {
      const doc = IniDocument.parse(baked)
      doc.set('STYLE2', 'NM_IMG', 'custom_art,1')
      baked = doc.toString()
    }

    const restored = withoutBakedStyles(baked)
    assert.ok(restored !== undefined)
    const doc = IniDocument.parse(restored)
    // STYLE1 was unmodified -> fully restored
    assert.equal(doc.get('STYLE1', 'SHOW'), show1)
    assert.equal(doc.get('STYLE1', 'FONT_SIZE'), '28')
    assert.equal(doc.get('STYLE1', 'BAKED_SHOW'), undefined)
    assert.equal(doc.get('STYLE1', 'NM_IMG'), undefined)

    if (replaceManual) {
      // STYLE2's manual NM_IMG must survive restore untouched!
      assert.equal(doc.get('STYLE2', 'NM_IMG'), 'custom_art,1')
    } else {
      assert.equal(doc.get('STYLE2', 'SHOW'), show2)
      assert.equal(usesBakedFontImage(restored), false)
      assert.equal(BAKED_IMAGE, 'keyskin_font')
    }
  },
  { runs: 60, sync: true, family: 'FONT-BAKE-13', commits: FONT_BAKE_COMMITS },
)
