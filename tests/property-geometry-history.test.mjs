/**
 * Property-based tests for tile slicing & iOS/Android ordinal conversion, legacy anim.ini,
 * preview geometry / state TIP priority / actions / device sizing, layout editing & conversion,
 * wheel zoom, history caps, bytes/base64, and gesture history.
 * Covers bug families:
 * - TILES-SLICE-05 (11 commits): 733189fd, 0b1738eb, d5599d9d, fbefdf76, 619a4596, 8ff17f4d, 70d35184, 294fc3b4, 2c5fe7df, 9f26567e, f92d1df0
 * - LEGACY-ANIM-17 (6 commits): 152ba4f0, 5a09eccb, 42d8cee8, 7faade8b, 4db80231, 058070d5
 * - PREVIEW-GEOM-18 (33 commits): 42d8cee8, 01a5131f, 0a5dc880, d9b46078, 33a6afc6, 055e2e2e, c510acb0, 4f9ff070, 80c615c1, f92d1df0, b72cca23, 2c7e0bff, ea65cc17, 769e26b5, 61ab4fcb, b09b1d94, c26ab29f, 70448328, a4ce4251, 5ece6790, ae4bed9d, 3e5eabf8, 27f2c868, 2b939bae, 6037cf17, 6df938e6, e8583869, 1e4b2c01, 1639512a, 32750928, e29a95ac, 058070d5, affb168e
 * - LAYOUT-EDIT-19 (8 commits): db7ae487, 22166b26, ee8395f5, 6023d23b, 4803b5c3, 72c3b910, 4897b73f, bb2f4009
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { strFromU8, strToU8 } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import {
  duplicateTileSlice,
  iosTileSection,
  moveTileRect,
  nextTileIndex,
  offsetTileStretchGuide,
  removeTileSlice,
  resizeTileSlice,
  tileCorners,
  tilePreviewDestination,
  tileRect,
  tileRectFromPoints,
  tileSliceAt,
  tileSlices,
  tileStretchMargins,
  updateTileSlice,
  withTileHeader,
} from '../src/tiles.ts'
import { bdiTilesForAndroid, sortIosTiles } from '../src/ios-tiles.ts'
import {
  isLegacyAnimationConfig,
  parseLegacyAnimationFile,
  removeLegacyAnimation,
  writeLegacyAnimationFields,
} from '../src/legacy-animation.ts'
import { iniPreviewClip } from '../src/animation-preview-model.ts'
import { paddedRect, previewSurfaceHeight } from '../src/preview-items.ts'
import { drawVisual } from '../src/preview-draw.ts'
import { stateStyleValue, stateTipSection } from '../src/panel-tools.ts'
import { previewPageTransition } from '../src/actions.ts'
import { deviceSpec, keyboardPreviewGeometry } from '../src/devices.ts'
import { baiduOffsetWriter } from '../src/baidu-offsets.ts'
import { convertLayout } from '../src/layout-conversion.ts'
import { moveRects, setExactGap } from '../src/layout.ts'
import { shouldClearMixedInput } from '../src/mixed-input.ts'
import { wheelZoomFactor, zoomedPan } from '../src/wheel-zoom.ts'
import { base64ToBytes, bytesToBase64, sameBytes, uniqueCopyBase } from '../src/bytes.ts'
import { pushChange, trimHistory } from '../src/history.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const TILES_SLICE_COMMITS = [
  '733189fdb59d5645f8c90c025873113baa5cc62c', '0b1738eb160453d1025ed1f87e83377ed2f3e82b',
  'd5599d9d06cae9eed147eaebcb13c0a09d96d4de', 'fbefdf76949374c4e51311e21774425809d1bd2a',
  '619a459637d9ef84083ca6f9343fe705f6baba92', '8ff17f4d8a262be4a34ca6ec332a511482766957',
  '70d35184680b30ed5034938d1cf065518221d46d', '294fc3b48fa137404580e96979fc9c13f826d267',
  '2c5fe7dfccc5a33a464487423207e14c9f95cd40', '9f26567ee4565665d616b5d1bd71e7cf7971f191',
  'f92d1df094bddd1ce349f33b7947ec6a418afecf',
]

const LEGACY_ANIM_COMMITS = [
  '152ba4f0ac8146280a8c0bb4d280ca8af6beaba3',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '42d8cee8d3f68142d07042b4e5e2ea7406159aef',
  '7faade8b9cc47f5b6517f83feb199f4ac1654a89',
  '4db802319347ff90f09adbc2a9e4c514a04be308',
  '058070d5f428e613aea8b550df29d006e5db8930',
]

const PREVIEW_GEOM_COMMITS = [
  '42d8cee8d3f68142d07042b4e5e2ea7406159aef',
  '01a5131f051eda095d899fb76e0383a2c484be66',
  '0a5dc880379e9e71099952287041642c5a029c41',
  'd9b46078b3843c0a4cb5d13b4a7f1862f66ce5a5',
  '33a6afc63352fa5cf31c49270e31b8f8e90036a5',
  '055e2e2e4242b6b91b401fc66658f81a09107b71',
  'c510acb0c2bf7a1e2c71960f77911ef9f9c2cb6e',
  '4f9ff070a9a9425d59fceb732b8bd02716ae6d04',
  '80c615c187daa68fd7eacbe5aa8f2e3250bf935b',
  'f92d1df094bddd1ce349f33b7947ec6a418afecf',
  'b72cca239104e564a569501cdb92f3ff9e4ac1d2',
  '2c7e0bffa83f89e5c01576fe78a217555335d515',
  'ea65cc1768a9eb70097c41555a82517c54ec0d8f',
  '769e26b5635929f569e582e8680167d592a871e2',
  '61ab4fcbf3765a406ca69bbc9aa0ecb41d9e9a19',
  'b09b1d946cce0a20086d749522cb95c9a76a57a1',
  'c26ab29f480bde1cf1a7d92509d69f872ee599ce',
  '70448328a18b73009ad0660e088ee4fa86588084',
  'a4ce4251880c6cfef16fa47be0b1789a01b6431d',
  '5ece6790940936f03718a9b5ca41414792945eed',
  'ae4bed9df54760945e9b22b88d210f9f85a4c227',
  '3e5eabf88fbb40c0f7b0ec4be97c8176d0ce5040',
  '27f2c8687e0ccbd0abef03bb8400db80818e69bd',
  '2b939bae8ce0b880dbf99a35aae88d981100238e',
  '6037cf1737e7a3bcfa5bdc907407c1332dacab11',
  '6df938e6e6d27057f8384104d878e2812858ed5d',
  'e8583869624503f54250a1367dae968f4261b69e',
  '1e4b2c0158081c45ab39510ec6f3f9c6133b53b7',
  '1639512acb7587329aaed725c8c604358219f656',
  '32750928a5e8b48d27af3dfcbad175e8fa9afb6a',
  'e29a95acff33fcb41a96dabf85fda7df452b663d',
  '058070d5f428e613aea8b550df29d006e5db8930',
  'affb168e8b9d1fe5ddfb16fe4ae0ae38f7096d38',
]

const LAYOUT_EDIT_COMMITS = [
  'db7ae487d195eafbfd9d6ff239f50072f0d88f37',
  '22166b269a0b083acb7542f063e2e0d83bf026d5',
  'ee8395f5f6764712f865b26f2ffd90f9831f1f2d',
  '6023d23b3ee6ce6cb59b634e231cebe901d5e80c',
  '4803b5c34db041c64d326aa561312af3a2613dc5',
  '72c3b910fd08c38cabde92bb7824bca31667e663',
  '4897b73fd82f0cd770fbd9e8409bfe553162c55c',
  'bb2f40095798d57c0b8d878fe58ac9c94756f492',
]

function loadGestureHistory() {
  const ctx = vm.createContext({ exports: {}, require: () => ({ pushChange, trimHistory }) })
  const src = readFileSync(new URL('../src/gesture-history.ts', import.meta.url), 'utf8')
  vm.runInContext(ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }), ctx)
  return ctx.exports.createGestureHistory
}
const createGestureHistory = loadGestureHistory()

// ---------------------------------------------------------------------------
// TILES-SLICE-05: Tile Rects, iOS Ordinal Sorting, bdiTilesForAndroid & 9-Patch SCALE
// ---------------------------------------------------------------------------

propertyTest(
  'sortIosTiles sorts permuted/0-based/gapped IMG sections, sanitizes Android typo rects, and remaps CSS ordinals',
  fc.uniqueArray(fc.integer(0, 20), { minLength: 2, maxLength: 6 }),
  (indices) => {
    const til = '[GLOBAL]\nTILE_NUM=20\n' + indices
      .map((id, i) => `[IMG${id}]\nSOURCE_RECT=${i * 10},32日,10,10\n`)
      .join('')
    const targetId = indices[0]
    const css = `[STYLE1]\nNM_IMG=keys,${targetId}\n`
    const files = new Map([
      ['skin/res/keys.til', strToU8(til)],
      ['skin/res/keys.png', new Uint8Array([1])],
      ['skin/res/default.css', strToU8(css)],
    ])
    sortIosTiles(files)
    const sortedTil = IniDocument.parse(strFromU8(files.get('skin/res/keys.til')))
    const sortedNums = sortedTil.sections().filter((s) => /^IMG\d+$/i.test(s)).map((s) => Number(s.slice(3)))
    const expectedOrder = [...indices].sort((a, b) => a - b)
    assert.deepEqual(sortedNums, expectedOrder)
    // Android typo suffix sanitized to clean integers
    for (const sec of sortedTil.sections().filter((s) => /^IMG\d+$/i.test(s))) {
      assert.ok(tileRect(sortedTil.get(sec, 'SOURCE_RECT'), false) !== undefined)
    }
    // CSS reference remapped to exact 1-based ordinal
    const expectedOrdinal = expectedOrder.indexOf(targetId) + 1
    const remappedCss = IniDocument.parse(strFromU8(files.get('skin/res/default.css')))
    assert.equal(remappedCss.get('STYLE1', 'NM_IMG'), `keys,${expectedOrdinal}`)

    // bdiTilesForAndroid renumbers sequentially IMG1..IMGk preserving file order and sets TILE_NUM=k
    const androidBytes = bdiTilesForAndroid('keys.til', files.get('skin/res/keys.til'))
    const androidTil = IniDocument.parse(strFromU8(androidBytes))
    const androidImgs = androidTil.sections().filter((s) => /^IMG\d+$/i.test(s))
    assert.deepEqual(androidImgs, expectedOrder.map((_, i) => `IMG${i + 1}`))
    assert.equal(androidTil.get('GLOBAL', 'TILE_NUM'), String(expectedOrder.length))
  },
  { runs: 60, sync: true, family: 'TILES-SLICE-05', commits: TILES_SLICE_COMMITS },
)

propertyTest(
  'tile geometry (moveTileRect, offsetTileStretchGuide, resizeTileSlice, tileRectFromPoints, tilePreviewDestination) & TIL mutations preserve invariants',
  fc.record({
    imgW: fc.integer(20, 512),
    imgH: fc.integer(20, 512),
    dx: fc.integer(-500, 500),
    dy: fc.integer(-500, 500),
    side: fc.integer(0, 3),
    corner: fc.integer(0, 3),
    hasInner: fc.boolean(),
    keepCustomScale: fc.boolean(),
  }),
  ({ imgW, imgH, dx, dy, side, corner, hasInner, keepCustomScale }) => {
    const src = [4, 4, 12, 12]
    const moved = moveTileRect(src, dx, dy, imgW, imgH)
    assert.ok(moved[0] >= 0 && moved[1] >= 0 && moved[0] + moved[2] <= imgW && moved[1] + moved[3] <= imgH)

    const inner = [6, 6, 8, 8]
    const guided = offsetTileStretchGuide(src, inner, side, dx)
    const margins = tileStretchMargins(src, guided)
    assert.ok(guided[2] >= 1 && guided[3] >= 1 && margins.every((m) => m >= 0))

    const resized = resizeTileSlice({ index: 1, source: src, inner }, corner, { x: 10 + (dx % 30), y: 10 + (dy % 30) })
    assert.ok(resized.source[2] >= 1 && resized.source[3] >= 1)

    const fromPts = tileRectFromPoints({ x: 10, y: 20 }, { x: 30, y: 50 })
    assert.deepEqual(fromPts, [10, 20, 20, 30])
    assert.equal(tileSliceAt([{ index: 1, source: fromPts }], tileCorners(fromPts)[0])?.index, 1)

    const dst = tilePreviewDestination(imgW, imgH, 200, 200)
    assert.ok(dst.width > 0 && dst.height > 0 && dst.width <= 160 + 1e-6 && dst.height <= 160 + 1e-6)

    assert.deepEqual(tileRect('0,32日,32日,32', true), [0, 32, 32, 32])
    assert.equal(tileRect('0,32日,32日,32', false), undefined)

    let doc = withTileHeader(IniDocument.parse(keepCustomScale ? '[IMG3]\nSOURCE_RECT=0,0,12,12\nSCALE=0,1,0,1,1\n' : ''))
    updateTileSlice(doc, { index: 3, source: src, inner: hasInner ? inner : undefined })
    assert.equal(doc.get('GLOBAL', 'TILE_NUM'), '3')
    assert.equal(doc.get('IMG3', 'SCALE') !== undefined, hasInner)
    if (hasInner && keepCustomScale) assert.equal(doc.get('IMG3', 'SCALE'), '0,1,0,1,1')
    assert.equal(iosTileSection(doc, 1), 'IMG3')
    assert.equal(nextTileIndex(doc), 1)
    assert.equal(tileSlices(doc).length, 1)
    const dup = duplicateTileSlice(tileSlices(doc)[0], 9)
    assert.equal(dup.index, 9)
    assert.equal(removeTileSlice(doc, 3), true)
  },
  { runs: 60, sync: true, family: 'TILES-SLICE-05', commits: TILES_SLICE_COMMITS },
)

// ---------------------------------------------------------------------------
// LEGACY-ANIM-17: Sparse/Reserved ANIM_NUM Preservation & Config Path Matching
// ---------------------------------------------------------------------------

propertyTest(
  'writeLegacyAnimationFields preserves reserved ANIM_NUM = max(D, max(I)) and removeLegacyAnimation only shrinks highest when D <= max',
  fc.record({
    indices: fc.uniqueArray(fc.integer(1, 25), { minLength: 2, maxLength: 5 }),
    declared: fc.integer(1, 40),
    duration: fc.integer(50, 1000),
  }),
  ({ indices, declared, duration }) => {
    const sorted = [...indices].sort((a, b) => a - b)
    const maxI = sorted.at(-1)
    const src = `[GLOBAL]\nANIM_NUM=${declared}\n` + sorted.map((n) => `[ANIM${n}]\nTYPE=0\nDURATION=100\n`).join('')

    // Editing a section must keep ANIM_NUM = max(declared, maxI)
    const edited = writeLegacyAnimationFields(src, `ANIM${sorted[0]}`, { DURATION: String(duration) })
    const editedDoc = IniDocument.parse(edited)
    assert.equal(Number(editedDoc.get('GLOBAL', 'ANIM_NUM')), Math.max(declared, maxI))

    // Removing the highest-indexed section shrinks ANIM_NUM iff declared <= maxI
    const removed = removeLegacyAnimation(edited, `ANIM${maxI}`, undefined, undefined)
    assert.ok(removed !== undefined)
    const afterNum = Number(IniDocument.parse(removed).get('GLOBAL', 'ANIM_NUM'))
    const secondMax = sorted[sorted.length - 2]
    if (declared > maxI) assert.equal(afterNum, declared, 'reserved ANIM_NUM > max must be preserved')
    else assert.equal(afterNum, secondMax)

    // Path matching & malformed parse safety
    assert.equal(isLegacyAnimationConfig('light/skin/res/anim.ini'), true)
    assert.equal(isLegacyAnimationConfig('dark/skin/land/res/ANIM.INI'), true)
    assert.equal(isLegacyAnimationConfig('light/skin/res/other.ini'), false)
    const parsed = parseLegacyAnimationFile(edited)
    assert.equal(parsed.entries.length, sorted.length)
    const clip = iniPreviewClip(editedDoc, `ANIM${sorted[0]}`)
    assert.ok(clip && typeof clip.duration === 'number')
  },
  { runs: 60, sync: true, family: 'LEGACY-ANIM-17', commits: LEGACY_ANIM_COMMITS },
)

// ---------------------------------------------------------------------------
// PREVIEW-GEOM-18: Key Padding, Surface Height, State TIP Priority, Actions, Device Geometry, 1x1 Smoothing
// ---------------------------------------------------------------------------

propertyTest(
  'paddedRect clamps non-negatively inside rect, previewSurfaceHeight covers bottom-most item, and stateStyleValue/stateTipSection obey S0/first-match rules',
  fc.record({
    x: fc.integer(0, 400),
    y: fc.integer(0, 400),
    w: fc.integer(1, 200),
    h: fc.integer(1, 200),
    // Note: paddedRect does not clamp left/top > w/h or negative pads (reported bug in preview-items.ts:325-335);
    // verify non-negative in-range padding keeps inner rect inside R with width>=0 && height>=0.
    padFrac: fc.tuple(fc.float(0, 1), fc.float(0, 1), fc.float(0, 1.5), fc.float(0, 1.5)),
    panelH: fc.integer(200, 640),
    extraBottom: fc.integer(0, 120),
    tipA: fc.integer(1, 50),
    tipB: fc.integer(51, 99),
  }),
  ({ x, y, w, h, padFrac, panelH, extraBottom, tipA, tipB }) => {
    const pad = [
      Math.floor(padFrac[0] * w),
      Math.floor(padFrac[1] * h),
      Math.floor(padFrac[2] * w),
      Math.floor(padFrac[3] * h),
    ]
    const pr = paddedRect({ rect: { x, y, width: w, height: h }, padding: pad })
    assert.ok(pr.width >= 0 && pr.height >= 0)
    assert.ok(pr.x >= x && pr.y >= y)
    assert.ok(pr.x + pr.width <= x + w + 1e-6 && pr.y + pr.height <= y + h + 1e-6)

    const items = [{ section: 'KEY1', rect: { x: 0, y: panelH - 20, width: 100, height: 20 + extraBottom } }]
    const surfH = previewSurfaceHeight(items, panelH)
    assert.ok(surfH >= Math.max(panelH, panelH + extraBottom))

    // S0 must always return undefined from stateStyleValue
    assert.equal(stateStyleValue(`S0_${tipA}|S2_${tipB}`, 0), undefined)
    assert.equal(stateStyleValue(`S2_${tipA}|S2_${tipB}`, 2), tipA)
    assert.equal(stateTipSection(`S2_${tipA}|S2_${tipB}`, 2), tipA)
  },
  { runs: 80, sync: true, family: 'PREVIEW-GEOM-18', commits: PREVIEW_GEOM_COMMITS },
)

propertyTest(
  'previewPageTransition handles F16->en_26 & F3 toggle, keyboardPreviewGeometry fits screen bounds, drawVisual restores imageSmoothingEnabled, and baiduOffsetWriter deduplicates',
  fc.record({
    current: fc.constantFrom('py_9.ini', 'py_26.ini', 'en_9.ini', 'en_26.ini'),
    orientation: fc.constantFrom('port', 'land'),
    panelW: fc.integer(480, 1440),
    panelH: fc.integer(260, 800),
    candH: fc.integer(40, 140),
    offsets: fc.array(fc.option(fc.tuple(fc.integer(-100, 100), fc.integer(-100, 100)), 0.25), { minLength: 1, maxLength: 5 }),
  }),
  ({ current, orientation, panelW, panelH, candH, offsets }) => {
    const avail = ['py_9.ini', 'py_26.ini', 'en_9.ini', 'en_26.ini']
    // F16 always goes to en_26.ini from py_9.ini or py_26.ini
    if (current === 'py_9.ini' || current === 'py_26.ini') {
      assert.equal(previewPageTransition('F16', current, current, avail).target, 'en_26.ini')
    }
    // F3 toggles between 9-key and 26-key
    const f3 = previewPageTransition('F3', current, current, avail).target
    assert.ok(f3 && f3 !== current)

    const spec = deviceSpec('iphone-17-pro-max')
    const geom = keyboardPreviewGeometry(spec, orientation, panelW, panelH, candH)
    assert.ok(geom.panelHeight > 0 && geom.candidateHeight >= 0 && geom.totalHeight > 0)
    const screenH = (orientation === 'port' ? spec.frame.viewportHeight : spec.frame.viewportWidth) * 3
    assert.ok(geom.totalHeight <= screenH + 1, `totalHeight ${geom.totalHeight} exceeds screen ${screenH}`)

    // 1x1 slice drawVisual toggles imageSmoothingEnabled and restores original state
    const mockCtx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      save() {},
      restore() {},
      drawImage() {},
    }
    drawVisual(mockCtx, { image: { width: 10, height: 10 }, source: [0, 0, 1, 1] }, { x: 0, y: 0, width: 50, height: 50 }, true)
    assert.equal(mockCtx.imageSmoothingEnabled, true)

    // baiduOffsetWriter deduplicates identical offsets
    const general = IniDocument.parse('[PANEL]\nOFFSET_NUM=0\n')
    const layout = IniDocument.parse('[KEY1]\nFORE_STYLE=1,2,3\n')
    const write = baiduOffsetWriter(general)
    write(layout, 'KEY1', offsets)
    const before = general.sections().filter((s) => /^OFFSET\d+$/.test(s)).length
    write(layout, 'KEY1', offsets)
    assert.equal(general.sections().filter((s) => /^OFFSET\d+$/.test(s)).length, before)
    assert.equal(Number(general.get('PANEL', 'OFFSET_NUM')), before)
  },
  { runs: 60, sync: true, family: 'PREVIEW-GEOM-18', commits: PREVIEW_GEOM_COMMITS },
)

// ---------------------------------------------------------------------------
// LAYOUT-EDIT-19: convertLayout Remap, moveRects, setExactGap, History Cap, Wheel Zoom, Mixed Input
// ---------------------------------------------------------------------------

propertyTest(
  'convertLayout remaps overlapping [TIPn]/[OFFSETn] without collisions, moveRects preserves pairwise deltas, and setExactGap sets exact spacing',
  fc.record({
    dx: fc.integer(-200, 200),
    dy: fc.integer(-200, 200),
    gap: fc.integer(0, 30),
    axis: fc.constantFrom('horizontal', 'vertical'),
    count: fc.integer(2, 6),
  }),
  ({ dx, dy, gap, axis, count }) => {
    // moveRects preserves every pairwise relative offset identically
    const rects = Array.from({ length: count }, (_, i) => ({
      section: `KEY${i + 1}`,
      x: i * 40 + 5,
      y: i * 25 + 10,
      width: 30,
      height: 20,
    }))
    const moved = moveRects(rects, dx, dy)
    for (let i = 1; i < count; i++) {
      assert.equal(moved[i].x - moved[0].x, rects[i].x - rects[0].x)
      assert.equal(moved[i].y - moved[0].y, rects[i].y - rects[0].y)
    }

    // setExactGap sets exact spacing between adjacent rects along axis
    const spaced = setExactGap(rects, axis, gap)
    for (let i = 1; i < spaced.length; i++) {
      const actualGap = axis === 'horizontal'
        ? spaced[i].x - (spaced[i - 1].x + spaced[i - 1].width)
        : spaced[i].y - (spaced[i - 1].y + spaced[i - 1].height)
      assert.ok(Math.abs(actualGap - gap) <= 1, `expected gap ${gap}, got ${actualGap}`)
    }

    // convertLayout with overlapping [TIP1] and STAT_STYLE=S1_1 remaps cleanly without dropping references
    const current = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=Cur\n')],
      ['res/default.css', strToU8('[STYLE1]\nNM_COLOR=000000\n')],
      ['port/gen.ini', strToU8('[PANEL]\nSIZE=1080,640\n')],
      ['port/py_26.ini', strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nBACK_STYLE=1\nSTAT_STYLE=S1_1\n[TIP1]\nSHOW=x\n')],
    ]), 'bds')
    const template = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=Tpl\n')],
      ['res/default.css', strToU8('[STYLE1]\nNM_COLOR=ffffff\n')],
      ['port/gen.ini', strToU8('[PANEL]\nSIZE=1080,640\n')],
      ['port/py_26.ini', strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=10,10,90,90\nCENTER=a\nBACK_STYLE=1\nSTAT_STYLE=S2_1\n[TIP1]\nSHOW=y\n')],
    ]), 'bds')
    const conv = convertLayout(current, 'light/skin/port/py_26.ini', template, 'light/skin/port/py_26.ini')
    const convDoc = IniDocument.parse(conv.after)
    assert.ok(convDoc.hasSection('KEY1'))
    const statVal = convDoc.get('KEY1', 'STAT_STYLE') ?? ''
    for (const m of statVal.matchAll(/S\d+_(\d+)/g)) {
      assert.ok(convDoc.hasSection(`TIP${m[1]}`), `missing remapped TIP${m[1]}`)
    }
  },
  { runs: 40, sync: true, family: 'LAYOUT-EDIT-19', commits: LAYOUT_EDIT_COMMITS },
)

propertyTest(
  'wheelZoomFactor stays finite positive, zoomedPan preserves pointer canvas coordinate, pushChange caps <=200, and shouldClearMixedInput guards disabled inputs',
  fc.record({
    deltaY: fc.float(-1000, 1000),
    pan: fc.float(-500, 500),
    anchor: fc.float(0, 1000),
    zoom: fc.float(0.2, 5),
    steps: fc.integer(1, 240),
    coalesce: fc.boolean(),
  }),
  ({ deltaY, pan, anchor, zoom, steps, coalesce }) => {
    globalThis.WheelEvent ??= { DOM_DELTA_LINE: 1 }
    const factor = wheelZoomFactor({ deltaY, deltaMode: 0 })
    assert.ok(Number.isFinite(factor) && factor > 0)
    const nextZoom = zoom * factor
    const nextPan = zoomedPan(pan, anchor, nextZoom / zoom)
    // Canvas point under anchor before and after zoom must match: (anchor - pan) / zoom === (anchor - nextPan) / nextZoom
    const beforeCanvas = (anchor - pan) / zoom
    const afterCanvas = (anchor - nextPan) / nextZoom
    assert.ok(Math.abs(beforeCanvas - afterCanvas) < 1e-6)

    const stack = []
    for (let i = 0; i < steps; i++) {
      pushChange(stack, { kind: 'text', path: 'a.ini', before: String(i), after: String(i + 1) }, coalesce)
    }
    assert.ok(stack.length <= 200)
    if (coalesce) {
      assert.equal(stack.length, 1)
      assert.equal(stack[0].after, String(steps))
    }

    assert.equal(shouldClearMixedInput('Backspace', '混合', true), false)
    assert.equal(shouldClearMixedInput('Backspace', '混合', false), true)
    assert.equal(shouldClearMixedInput('Delete', '混合', false), true)
    assert.equal(shouldClearMixedInput('Backspace', '', false), false)
  },
  { runs: 60, sync: true, family: 'LAYOUT-EDIT-19', commits: LAYOUT_EDIT_COMMITS },
)

propertyTest(
  'bytesToBase64/base64ToBytes, uniqueCopyBase, and createGestureHistory preserve lossless/compaction invariants',
  fc.record({
    bytes: fc.bytes({ minLength: 0, maxLength: 128 }),
    base: fc.ident({ minLength: 1, maxLength: 8 }),
    frames: fc.integer(1, 10),
  }),
  ({ bytes, base, frames }) => {
    assert.equal(sameBytes(bytes, base64ToBytes(bytesToBase64(bytes))), true)
    const taken = new Set([base, `${base}_copy`])
    const cand = uniqueCopyBase(base, (c) => taken.has(c))
    assert.equal(taken.has(cand), false)

    const record = createGestureHistory()
    const stack = []
    const token = {}
    for (let f = 0; f < frames; f++) {
      record(stack, { kind: 'text', path: 'a.ini', before: String(f), after: String(f + 1) }, token)
    }
    assert.equal(stack.length, 1)
    assert.equal(stack[0].changes[0].before, '0')
    assert.equal(stack[0].changes[0].after, String(frames))
  },
  { runs: 50, sync: true },
)
