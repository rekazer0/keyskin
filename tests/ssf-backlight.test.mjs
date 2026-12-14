import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { decodeBdaAnimation } from '../src/bda-decode.ts'
import { convertBdaArchive } from '../src/bda-convert.ts'
import { decodeGifRgbaFrames, encodeAnimatedGif } from '../src/gif-encode.ts'
import { decodePng } from '../src/png-codec.ts'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { convertSsfSxi } from '../src/palm/ssf-sxi-convert.ts'
import {
  compareFrameNames,
  createSsfBacklightClip,
  deleteSsfBacklightClip,
  duplicateSsfBacklightClip,
  parseSsfBacklight,
  parseSsfOpeningAnimation,
  parseSsfPopAnim,
  setSsfBacklightClipDelay,
  setSsfBacklightClipFrames,
  setSsfKeyBacklight,
  setSsfOpeningEnabled,
  setSsfOpeningImage,
  ssfBacklightBoardKind,
  ssfBacklightKeyCode,
  ssfBacklightKeyLabel,
} from '../src/ssf/ssf-backlight.ts'
import { convertBaiduToSsf } from '../src/ssf/baidu-to-ssf.ts'
import { convertSsfDocument, exportSsf, ssfDocumentBytes } from '../src/ssf/ssf-convert.ts'
import { SsfPackage } from '../src/ssf/ssf-package.ts'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { solid, ssfFixture } from './helpers/ssf-fixture.mjs'

const read = (path) => new Uint8Array(readFileSync(new URL(path, import.meta.url)))
const bdaTemplate = SkinArchive.open(read('../public/default-template.bda'), 'bda')
const bdaBase = SkinArchive.open(read('../public/bda-base.bds'))
const templates = { sogou: SkinArchive.open(read('../public/sogou-template.bds')), bda: bdaTemplate }

function backlightFixture() {
  const baseZip = unzipSync(ssfFixture())
  const pink1 = encodePng(solid(32, 32, [255, 120, 180], 180))
  const pink2 = encodePng(solid(32, 32, [255, 160, 210], 240))
  const blue1 = encodePng(solid(32, 32, [110, 140, 255], 180))
  const blue2 = encodePng(solid(32, 32, [150, 180, 255], 240))
  const empty = encodePng(solid(10, 10, [0, 0, 0], 0))
  const op = [
    '[General]',
    'theme_bg_type=4',
    '[OpInfo]',
    'pop_start_times=2',
    'pop_start_item=StartItem1,StartItem2',
    '[StartItem1]',
    'pic_path=day_keyboard_start.webp',
    'time_status=status1',
    '[StartItem2]',
    'pic_path=night_keyboard_start.webp',
    'time_status=status2',
    '[PopAnimItem1]',
    'pic_path=fuceng_1.webp',
    'loop_count=-1',
    'time_status=status1',
    '[KeyBackgroundAnimationInfo]',
    'key_bg_animation_item=KeyBgAnimationDay,KeyBgAnimationNight',
    '[KeyBgAnimationDay]',
    'key_bg_animation_data=DayKeyBgAnimiation1,DayKeyBgAnimiation2,DayKeyBgAnimiation5',
    'pop_anim_item=PopAnimItem1',
    'keyboard_bg=bg.png',
    'time_status=status1',
    'key_info_9key=Day9KeyBgAnimationInfo',
    'key_info_14key=Day14KeyBgAnimationInfo',
    'key_info_26key=Day26KeyBgAnimationInfo',
    '[DayKeyBgAnimiation1]',
    'time_delay=28',
    'image_list=effects3_1.png,effects3_2.png',
    '[DayKeyBgAnimiation2]',
    'time_delay=30',
    // Extensionless last entry mirrors real Sogou skins (`effects4_28`).
    'image_list=effects4_1.png,effects4_2',
    '[DayKeyBgAnimiation5]',
    'time_delay=1',
    'image_list=transparent.png',
    '[Day9KeyBgAnimationInfo]',
    'animation_key_49=DayKeyBgAnimiation2',
    'animation_key_50=DayKeyBgAnimiation1',
    'animation_key_51=DayKeyBgAnimiation2',
    'animation_key_52=DayKeyBgAnimiation2',
    'animation_key_53=DayKeyBgAnimiation2',
    'animation_key_54=DayKeyBgAnimiation2',
    'animation_key_55=DayKeyBgAnimiation2',
    'animation_key_56=DayKeyBgAnimiation2',
    'animation_key_57=DayKeyBgAnimiation2',
    'animation_key_-5=DayKeyBgAnimiation5',
    '[Day14KeyBgAnimationInfo]',
    'animation_key_113=DayKeyBgAnimiation2',
    '[Day26KeyBgAnimationInfo]',
    ...Array.from({ length: 26 }, (_, i) => `animation_key_${97 + i}=${97 + i === 119 ? 'DayKeyBgAnimiation1' : 'DayKeyBgAnimiation2'}`),
    'animation_key_32=DayKeyBgAnimiation5',
    '[KeyBgAnimationNight]',
    'key_bg_animation_data=NightKeyBgAnimiation1',
    'keyboard_bg=bg.png',
    'time_status=status2',
    'key_info_26key=Night26KeyBgAnimationInfo',
    '[NightKeyBgAnimiation1]',
    'time_delay=32',
    'image_list=missing_1.png,effects3_2.png',
    '[Night26KeyBgAnimationInfo]',
    ...Array.from({ length: 26 }, (_, i) => `animation_key_${97 + i}=NightKeyBgAnimiation1`),
    '',
  ].join('\r\n')
  const files = {
    ...baseZip,
    'op.ini': strToU8(op),
    '1080/status1/effects3_1.png': pink1,
    '1080/status1/effects3_2.png': pink2,
    '1080/status1/effects4_1.png': blue1,
    '1080/status1/effects4_2.png': blue2,
    '1080/status1/transparent.png': empty,
    '1080/status2/effects3_2.png': pink2,
    'default/res/night_keyboard_start.webp': strToU8('RIFF0000WEBP'),
    'default/res/fuceng_1.webp': strToU8('RIFF0000WEBP'),
  }
  return zipSync(files)
}

test('parses op.ini backlight clips, extensionless frames, noop placeholders, opening and pop anims', async () => {
  const pkg = await SsfPackage.open(backlightFixture())
  const light = parseSsfBacklight(pkg, 'light')
  assert.ok(light)
  assert.equal(light.itemSection, 'KeyBgAnimationDay')
  assert.deepEqual(light.clipOrder, ['DayKeyBgAnimiation1', 'DayKeyBgAnimiation2', 'DayKeyBgAnimiation5'])
  assert.deepEqual(light.clips.get('DayKeyBgAnimiation1')?.framePaths, ['1080/status1/effects3_1.png', '1080/status1/effects3_2.png'])
  assert.deepEqual(light.clips.get('DayKeyBgAnimiation2')?.framePaths, ['1080/status1/effects4_1.png', '1080/status1/effects4_2.png'])
  assert.equal(light.clips.get('DayKeyBgAnimiation5')?.noop, true)
  assert.equal(light.keyMaps['26key'].get(113), 'DayKeyBgAnimiation2')
  assert.equal(light.keyMaps['9key'].get(52), 'DayKeyBgAnimiation2')

  const dark = parseSsfBacklight(pkg, 'dark')
  assert.ok(dark)
  assert.equal(dark.itemSection, 'KeyBgAnimationNight')
  // Missing frame skipped without leaking status1 assets.
  assert.deepEqual(dark.clips.get('NightKeyBgAnimiation1')?.framePaths, ['1080/status2/effects3_2.png'])

  const opening = parseSsfOpeningAnimation(pkg, 'light')
  assert.equal(opening?.resolvedPath, 'default/res/day_keyboard_start.webp')
  const pop = parseSsfPopAnim(pkg, 'light')
  assert.equal(pop?.resolvedPath, 'default/res/fuceng_1.webp')
  assert.equal(pop?.loopCount, -1)
})

test('maps 9-key, 14-key, and 26-key actions to Sogou animation_key codes and Chinese labels', () => {
  assert.equal(ssfBacklightBoardKind('py_9.ini'), '9key')
  assert.equal(ssfBacklightBoardKind('def_9.ini'), '9key')
  assert.equal(ssfBacklightBoardKind('py_14.ini'), '14key')
  assert.equal(ssfBacklightBoardKind('py_26.ini'), '26key')
  assert.equal(ssfBacklightKeyCode('py_26', 'q'), 113)
  assert.equal(ssfBacklightKeyCode('py_26', 'F36'), -5)
  assert.equal(ssfBacklightKeyCode('py_26', '，'), -10001)
  assert.equal(ssfBacklightKeyCode('py_26', '。'), -10002)
  assert.equal(ssfBacklightKeyCode('py_9', 'h', 'Key_GHI'), 52)
  assert.equal(ssfBacklightKeyCode('py_9', 'F40'), -105)
  assert.equal(ssfBacklightKeyLabel(113, '26key'), '按键 Q')
  assert.equal(ssfBacklightKeyLabel(52, '9key'), '按键 4 / GHI')
  assert.equal(ssfBacklightKeyLabel(-5), '删除')
  assert.deepEqual(['effects3_10.png', 'effects3_2.png', 'effects3_1.png'].sort(compareFrameNames), [
    'effects3_1.png', 'effects3_2.png', 'effects3_10.png',
  ])
})

test('SSF opening toggle preserves both themes and edits while disabled through a saved package', async () => {
  const archive = SkinArchive.open(backlightFixture(), 'ssf')
  const pkg = await SsfPackage.open(backlightFixture())
  const op = pkg.ini('op.ini')
  setSsfOpeningEnabled(op, false)
  setSsfOpeningImage(pkg, 'light', op, 'new-opening.gif')
  archive.setText('op.ini', op.toString())
  const reopened = await SsfPackage.open(await archive.toBytesAsync('ssf'))
  const disabled = reopened.ini('op.ini')
  assert.equal(disabled.get('OpInfo', 'pop_start_item'), undefined)
  assert.equal(parseSsfOpeningAnimation(reopened, 'light'), undefined)
  assert.equal(parseSsfOpeningAnimation(reopened, 'dark'), undefined)
  assert.equal(parseSsfOpeningAnimation(reopened, 'light', disabled, true)?.picPath, 'new-opening.gif')
  setSsfOpeningEnabled(disabled, true)
  assert.equal(disabled.get('OpInfo', 'pop_start_item'), 'StartItem1,StartItem2')
  assert.equal(disabled.get('OpInfo', 'pop_start_times'), '2')
  assert.equal(parseSsfOpeningAnimation(reopened, 'light')?.picPath, 'new-opening.gif')
  assert.equal(parseSsfOpeningAnimation(reopened, 'dark')?.picPath, 'night_keyboard_start.webp')
  assert.equal(parseSsfPopAnim(reopened, 'light')?.picPath, 'fuceng_1.webp')

  const empty = IniDocument.parse('')
  setSsfOpeningImage(pkg, 'light', empty, 'new-opening.gif')
  assert.equal(parseSsfOpeningAnimation(pkg, 'light', empty), undefined)
  setSsfOpeningEnabled(empty, true)
  setSsfOpeningImage(pkg, 'dark', empty, 'night_keyboard_start.webp')
  assert.equal(parseSsfOpeningAnimation(pkg, 'light', empty)?.picPath, 'new-opening.gif')
  assert.equal(parseSsfOpeningAnimation(pkg, 'dark', empty)?.picPath, 'night_keyboard_start.webp')
})

test('op.ini backlight editing helpers create, bind, duplicate, update and delete cleanly', () => {
  const op = IniDocument.parse('')
  const clip = createSsfBacklightClip(op, 'light', { statusName: 'status1', timeDelay: 25, frames: ['a_1.png', 'a_2.png'] })
  assert.equal(clip, 'DayKeyBgAnimation1')
  assert.equal(op.get('General', 'theme_bg_type'), '4')
  assert.equal(op.get('KeyBgAnimationDay', 'key_bg_animation_data'), 'DayKeyBgAnimation1')

  setSsfKeyBacklight(op, 'light', '26key', 113, clip, 'status1')
  assert.equal(op.get('Day26KeyBgAnimationInfo', 'animation_key_113'), clip)

  setSsfBacklightClipDelay(op, clip, 40)
  setSsfBacklightClipFrames(op, clip, ['a_1.png', 'a_2.png', 'a_3.png'])
  assert.equal(op.get(clip, 'time_delay'), '40')
  assert.equal(op.get(clip, 'image_list'), 'a_1.png,a_2.png,a_3.png')

  const copy = duplicateSsfBacklightClip(op, 'light', clip, 'status1')
  assert.equal(copy, 'DayKeyBgAnimation2')
  assert.equal(op.get(copy, 'image_list'), 'a_1.png,a_2.png,a_3.png')

  deleteSsfBacklightClip(op, clip)
  assert.equal(op.hasSection(clip), false)
  assert.equal(op.get('Day26KeyBgAnimationInfo', 'animation_key_113'), undefined)
  assert.equal(op.get('KeyBgAnimationDay', 'key_bg_animation_data'), copy)
})

test('pure-TS GIF89a encoder and headless RGBA decoder round-trip multi-frame transparent glow', () => {
  const f1 = solid(24, 24, [255, 100, 180], 0)
  const f2 = solid(24, 24, [100, 140, 255], 0)
  // Paint opaque center pixels on both frames with distinct colors.
  for (let y = 8; y < 16; y++) {
    for (let x = 8; x < 16; x++) {
      const o = (y * 24 + x) * 4
      f1.data.set([255, 100, 180, 255], o)
      f2.data.set([100, 140, 255, 255], o)
    }
  }
  const gif = encodeAnimatedGif([{ image: f1, delayMs: 30 }, { image: f2, delayMs: 40 }])
  assert.equal(new TextDecoder().decode(gif.subarray(0, 6)), 'GIF89a')
  const decoded = decodeGifRgbaFrames(gif)
  assert.equal(decoded.length, 2)
  assert.equal(decoded[0].image.width, 24)
  assert.equal(decoded[0].delayMs, 30)
  assert.equal(decoded[1].delayMs, 40)
  // Corner stays transparent, center preserves pink vs blue.
  assert.equal(decoded[0].image.data[3], 0)
  const center = (12 * 24 + 12) * 4
  assert.ok(decoded[0].image.data[center] > 200 && decoded[0].image.data[center + 3] === 255)
  assert.ok(decoded[1].image.data[center + 2] > 200 && decoded[1].image.data[center + 3] === 255)
})

test('SSF backlight converts to BDS/BDI (GIF + SHOW_ANIM), BDA (native ImageAnimation), SXI (af2), and round-trips back to SSF', async () => {
  const ssfArchive = SkinArchive.open(await ssfDocumentBytes(backlightFixture()), 'ssf')

  // 1. SSF → BDS
  const bdsResult = await convertSsfDocument(ssfArchive, 'bds', templates)
  const bds = SkinArchive.open(bdsResult.bytes, 'bds')
  const bdsGifs = bds.names().filter((name) => /ssf_bg_.*\.gif$/i.test(name))
  assert.ok(bdsGifs.length >= 2, `Expected backlight GIFs in BDS, got ${bdsGifs}`)
  const bdsAnim = IniDocument.parse(bds.getText('light/skin/res/anim.ini'))
  assert.ok(bdsAnim.sections().some((s) => bdsAnim.get(s, 'CATEGORY') === undefined && /ssf_bg_.*\.gif$/i.test(bdsAnim.get(s, 'ANIM_PATH') ?? '')))
  assert.ok(bdsAnim.sections().some((s) => bdsAnim.get(s, 'CATEGORY') === '2' && bdsAnim.get(s, 'SOURCE_FILE') === 'day_keyboard_start.webp'))
  const gen = IniDocument.parse(bds.getText('light/skin/port/gen.ini'))
  assert.ok(gen.get('PANEL', 'ANIM_STYLE'), 'Opening animation bound to [PANEL] ANIM_STYLE')
  const py26 = IniDocument.parse(bds.getText('light/skin/port/py_26.ini'))
  const keyQ = py26.sections().find((s) => py26.get(s, 'CENTER') === 'q')
  assert.ok(keyQ && py26.get(keyQ, 'BACK_ANIM_STYLE'), 'Key Q carries BACK_ANIM_STYLE for backlight GIF')
  for (const direction of ['port', 'land']) {
    const local = `light/skin/${direction}/res/`
    const anim = bds.readIni(`${local}anim.ini`)
    const css = bds.readIni(`${local}default.css`)
    const layout = bds.readIni(`light/skin/${direction}/py_26.ini`)
    const q = layout.sections().find((section) => layout.get(section, 'CENTER') === 'q')
    const press = css.get(`STYLE${layout.get(q, 'BACK_ANIM_STYLE')}`, 'PRESS_ANIM')
    const file = anim.get(`ANIM${press}`, 'ANIM_PATH')
    const [frame] = decodeGifRgbaFrames(bds.getBytes(`light/skin/res/${file}`))
    const [, , width, height] = layout.get(q, 'VIEW_RECT').split(',').map(Number)
    assert.ok(Math.abs(frame.image.width * height / width - frame.image.height) <= 1, 'key frame keeps the key aspect ratio')
  }

  const bdiResult = await convertSsfDocument(ssfArchive, 'bdi', templates)
  const bdi = SkinArchive.open(bdiResult.bytes, 'bdi')
  const bdiLayout = bdi.readIni('light/skin/port/py_26.ini')
  const bdiKey = bdiLayout.sections().find((s) => bdiLayout.get(s, 'CENTER') === 'q')
  const bdiStyle = bdiLayout.get(bdiKey, 'BACK_ANIM_STYLE')
  const bdiPress = bdi.readIni('light/skin/res/default.css').get(`STYLE${bdiStyle}`, 'PRESS_ANIM')
  const bdiFrame = bdi.readIni('light/skin/res/anim.ini').entries(`ANIM${bdiPress}`)
  assert.deepEqual(bdiFrame.map(({ key }) => key), ['ANIM_PATH'])
  assert.ok(decodeGifRgbaFrames(bdi.getBytes(`light/skin/res/${bdiFrame[0].value}`)).length > 1)

  // 2. SSF → BDA (lossless native ImageAnimation field 9!)
  const bdaResult = await convertSsfDocument(ssfArchive, 'bda', templates)
  const bda = SkinArchive.open(bdaResult.bytes, 'bda')
  const animBytes = bda.getBytes('light/skin/port/animationConfig')
  assert.ok(animBytes && animBytes.length > 0, 'BDA animationConfig written')
  const decodedBda = decodeBdaAnimation(animBytes)
  assert.ok(decodedBda.sequences.size >= 2, `Expected native BDA image sequences, got ${decodedBda.sequences.size}`)
  for (const sequence of decodedBda.sequences.values()) {
    assert.ok(sequence.frames.length > 0)
    for (const frame of sequence.frames) {
      assert.ok(frame.resourceID && !/\.png$/i.test(frame.resourceID), `BDA PNG resourceID must be extensionless, got ${frame.resourceID}`)
      assert.ok(bda.getBytes(`light/skin/res/${frame.resourceID}.png`), `Missing PNG asset for ${frame.resourceID}`)
    }
  }
  const qBindings = decodedBda.targetBindings.get('KEY_Q') ?? []
  assert.ok(qBindings.some((b) => b.kind === 'image' && b.scope === 1 && b.event === 1), 'KEY_Q bound to native image sequence on background press')
  const mainBindings = decodedBda.targetBindings.get('MAIN_KEY') ?? []
  assert.ok(mainBindings.some((b) => b.kind === 'image' && b.scope === 1 && b.event === 1), 'MAIN_KEY bound to native image sequence for Baidu Android clients')
  const fnBindings = decodedBda.targetBindings.get('FUNCTION_KEY') ?? []
  assert.ok(!fnBindings.some((b) => b.kind === 'image'), 'FUNCTION_KEY must not receive backlight when function keys are noop')
  const darkBda = decodeBdaAnimation(bda.getBytes('dark/skin/port/animationConfig'))
  assert.ok((darkBda.targetBindings.get('MAIN_KEY') ?? []).some((b) => b.kind === 'image' && b.scope === 1 && b.event === 1), 'Dark theme MAIN_KEY bound to backlight')

  // 3. SSF → SXI (Palm af2)
  const sxiResult = await convertSsfSxi(ssfArchive, templates)
  const sxiFiles = unzipSync(sxiResult.bytes)
  assert.ok(Object.keys(sxiFiles).some((name) => /ssf_bg_.*\.gif$/i.test(name)), 'Backlight GIF packaged in SXI')
  const skinJson = JSON.parse(new TextDecoder().decode(sxiFiles['skin.json']))
  const animValues = Object.values(skinJson.default?.s_info?.ss_2 ?? {})
  assert.ok(animValues.some((entry) => entry?.af2?.file && /ssf_bg_.*\.gif$/i.test(entry.af2.file)), 'Palm af2 references backlight GIF')

  // 4. Reverse: BDS → SSF restores op.ini [KeyBackgroundAnimationInfo] + [OpInfo]
  const backSsf = await convertBaiduToSsf(bds)
  const backPkg = await SsfPackage.open(backSsf.bytes)
  const backLight = parseSsfBacklight(backPkg, 'light')
  assert.ok(backLight && backLight.clipOrder.length >= 2, 'BDS → SSF restored op.ini backlight clips')
  assert.ok(backLight.keyMaps['26key'].get(113), 'BDS → SSF restored Key Q backlight mapping')
  assert.ok(parseSsfOpeningAnimation(backPkg, 'light')?.resolvedPath, 'BDS → SSF restored opening animation')

  // 5. Reverse: BDA → BDS → SSF preserves native BDA image sequences into SSF op.ini
  const bdaToBds = convertBdaArchive(bda, bdaBase)
  assert.ok(bdaToBds.archive.names().some((name) => /bda_seq_.*\.gif$/i.test(name)), 'BDA → BDS encoded image sequence to GIF')
  const bdaToSsf = await exportSsf(bda, bdaBase, templates.sogou)
  const bdaSsfPkg = await SsfPackage.open(bdaToSsf.bytes)
  const bdaSsfLight = parseSsfBacklight(bdaSsfPkg, 'light')
  assert.ok(bdaSsfLight && bdaSsfLight.clipOrder.length >= 1, 'BDA → SSF preserved native image sequence as op.ini backlight')
})

test('sparse unmapped SSF backlight keys do not falsely promote FUNCTION_KEY or MAIN_KEY', async () => {
  const baseZip = unzipSync(ssfFixture())
  const glow = encodePng(solid(16, 16, [255, 120, 180], 200))
  const op = [
    '[General]', 'theme_bg_type=4',
    '[KeyBackgroundAnimationInfo]', 'key_bg_animation_item=KeyBgAnimationDay',
    '[KeyBgAnimationDay]', 'key_bg_animation_data=Clip1', 'time_status=status1', 'key_info_26key=Day26',
    '[Clip1]', 'time_delay=30', 'image_list=glow.png',
    '[Day26]', 'animation_key_113=Clip1', 'animation_key_-5=Clip1', '',
  ].join('\r\n')
  const pkg = await SsfPackage.open(zipSync({ ...baseZip, 'op.ini': strToU8(op), '1080/status1/glow.png': glow }))
  const bda = SkinArchive.open(read('../public/default-template.bda'), 'bda')
  const { applySsfBacklightToBda } = await import('../src/ssf/ssf-backlight-to-bda.ts')
  applySsfBacklightToBda(pkg, bda, [])
  const decoded = decodeBdaAnimation(bda.getBytes('light/skin/port/animationConfig'))
  assert.ok((decoded.targetBindings.get('KEY_Q') ?? []).some((b) => b.kind === 'image'))
  assert.ok((decoded.targetBindings.get('KEY_F36') ?? []).some((b) => b.kind === 'image'))
  assert.ok(!(decoded.targetBindings.get('MAIN_KEY') ?? []).some((b) => b.kind === 'image'), '1 of 26 letters must not promote MAIN_KEY')
  assert.ok(!(decoded.targetBindings.get('FUNCTION_KEY') ?? []).some((b) => b.kind === 'image'), '1 active + unmapped function keys must not promote FUNCTION_KEY')
})

test('SSF backlight prioritizes py_9 over py_26 for shared targets like KEY_B across port and land', async () => {
  const baseZip = unzipSync(ssfFixture())
  const pink = encodePng(solid(80, 80, [255, 110, 170], 220))
  const blue = encodePng(solid(80, 80, [90, 130, 255], 220))
  const op = [
    '[General]', 'theme_bg_type=4',
    '[KeyBackgroundAnimationInfo]', 'key_bg_animation_item=KeyBgAnimationDay',
    '[KeyBgAnimationDay]', 'key_bg_animation_data=ClipPink,ClipBlue', 'time_status=status1',
    'key_info_9key=Day9', 'key_info_26key=Day26',
    '[ClipPink]', 'time_delay=28', 'image_list=pink.png',
    '[ClipBlue]', 'time_delay=28', 'image_list=blue.png',
    '[Day9]', 'animation_key_50=ClipPink',
    '[Day26]', 'animation_key_98=ClipBlue', 'animation_key_113=ClipBlue', '',
  ].join('\r\n')
  const pkg = await SsfPackage.open(zipSync({
    ...baseZip,
    'op.ini': strToU8(op),
    '1080/status1/9key.png': encodePng(solid(64, 48, [255, 255, 255], 204)),
    '1080/status1/pink.png': pink,
    '1080/status1/blue.png': blue,
  }))
  const bda = SkinArchive.open(read('../public/default-template.bda'), 'bda')
  const { applySsfBacklightToBda } = await import('../src/ssf/ssf-backlight-to-bda.ts')
  applySsfBacklightToBda(pkg, bda, [])
  for (const orientation of ['port', 'land']) {
    const decoded = decodeBdaAnimation(bda.getBytes(`light/skin/${orientation}/animationConfig`))
    const keyB = (decoded.targetBindings.get('KEY_B') ?? []).find((b) => b.kind === 'image' && b.scope === 1)
    assert.ok(keyB && keyB.key.includes('ClipPink'), `${orientation} KEY_B should follow py_9 ClipPink, got ${keyB?.key}`)
    const frameId = decoded.sequences.get(keyB.key).frames[0].resourceID
    const png = decodePng(bda.getBytes(`light/skin/res/${frameId}.png`))
    const center = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * 4
    assert.ok(png.data[center + 3] > 40 && png.data[center + 3] < 160, `${orientation} backlight alpha should be frosted-attenuated, got ${png.data[center + 3]}`)
  }
})

test('SSF→BDA isolates port/land sequences, skips corrupt py_9 clips, and namespaces video placeholders', async () => {
  const baseZip = unzipSync(ssfFixture())
  const validPng = encodePng(solid(80, 80, [90, 130, 255], 220))
  const placeholderPng = encodePng(solid(64, 64, [40, 50, 80], 255))
  const op = [
    '[General]', 'theme_bg_type=4',
    '[VideoInfo]', 'video_item=VideoItem1',
    '[VideoItem1]', 'video_path=day_bg.mp4', 'keyboard_bg=day_bg.png', 'time_status=status1',
    '[KeyBackgroundAnimationInfo]', 'key_bg_animation_item=KeyBgAnimationDay',
    '[KeyBgAnimationDay]', 'key_bg_animation_data=ClipBroken,ClipValid', 'time_status=status1',
    'key_info_9key=Day9', 'key_info_26key=Day26',
    '[ClipBroken]', 'time_delay=28', 'image_list=broken.png',
    '[ClipValid]', 'time_delay=28', 'image_list=valid.png',
    '[Day9]', 'animation_key_50=ClipBroken',
    '[Day26]', 'animation_key_98=ClipValid', 'animation_key_113=ClipValid', '',
  ].join('\r\n')
  const pkg = await SsfPackage.open(zipSync({
    ...baseZip,
    'op.ini': strToU8(op),
    '1080/status1/broken.png': strToU8('not-a-png'),
    '1080/status1/valid.png': validPng,
    '1080/status1/day_bg.png': placeholderPng,
    '1080/status1/day_bg.mp4': Uint8Array.of(0, 0, 0, 8, 102, 116, 121, 112),
  }))
  const bda = SkinArchive.open(read('../public/default-template.bda'), 'bda')
  const { applySsfBacklightToBda } = await import('../src/ssf/ssf-backlight-to-bda.ts')
  applySsfBacklightToBda(pkg, bda, [])

  const portAnim = decodeBdaAnimation(bda.getBytes('light/skin/port/animationConfig'))
  const landAnim = decodeBdaAnimation(bda.getBytes('light/skin/land/animationConfig'))
  const portB = (portAnim.targetBindings.get('KEY_B') ?? []).find((b) => b.kind === 'image')
  const landB = (landAnim.targetBindings.get('KEY_B') ?? []).find((b) => b.kind === 'image')
  assert.ok(portB && portB.key.includes('ClipValid'), 'corrupt py_9 clip must fall back to valid py_26 clip')
  assert.ok(landB && landB.key !== portB.key, 'land and port sequence keys must stay isolated')
  const portFrame = decodePng(bda.getBytes(`light/skin/res/${portAnim.sequences.get(portB.key).frames[0].resourceID}.png`))
  const landFrame = decodePng(bda.getBytes(`light/skin/res/${landAnim.sequences.get(landB.key).frames[0].resourceID}.png`))
  assert.deepEqual([portFrame.width, portFrame.height], [150, 136])
  assert.deepEqual([landFrame.width, landFrame.height], [180, 116])
  const videoEffect = [...portAnim.effects.values()].find((e) => e.kind === 'video')
  assert.ok(videoEffect?.placeholder?.resourceID && !videoEffect.placeholder.resourceID.startsWith('ssf_bg_'))
  assert.ok(bda.getBytes(`light/skin/res/${videoEffect.placeholder.resourceID}.png`), 'video placeholder PNG exists')
})
