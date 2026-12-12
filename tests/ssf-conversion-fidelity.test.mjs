import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { AtlasResolver } from '../src/atlas.ts'
import { offsetFromSection } from '../src/preview-items.ts'
import { parseLegacyAnimation } from '../src/preview-animation.ts'
import { convertBaiduToSsf } from '../src/ssf/baidu-to-ssf.ts'
import { convertSsfToBaidu } from '../src/ssf/ssf-to-baidu.ts'
import { convertSsfToBda } from '../src/ssf/ssf-to-bda.ts'
import { decodeBdaAppearance } from '../src/bda-decode.ts'
import { SsfPackage } from '../src/ssf/ssf-package.ts'
import { SsfLook } from '../src/ssf/ssf-look.ts'
import { decodePng, encodePng } from '../src/ssf/ssf-png.ts'
import { ssfFixture, solid } from './helpers/ssf-fixture.mjs'

const templateBytes = new Uint8Array(readFileSync(new URL('../public/default-template.bds', import.meta.url)))
const template = SkinArchive.open(templateBytes)
const pixel = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
const parse = (files, path) => IniDocument.parse(new TextDecoder().decode(files[path]))
const keySection = (document, action) => document.sections().find((name) => /^KEY\d+$/.test(name) && document.get(name, 'CENTER') === action)

function styleImage(archive, styleID) {
  const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
  const [name] = css.get(`STYLE${styleID}`, 'NM_IMG').split(',')
  return decodePng(archive.getBytes(`light/skin/res/${name}.png`))
}

test('Baidu R_POS uses percentages of the key; POS stays in pixels', () => {
  const document = IniDocument.parse('[OFFSET1]\nR_POS=25,-25\n[OFFSET2]\nPOS=4,-3\nR_POS=99,99\n')
  assert.deepEqual(offsetFromSection(document, 'OFFSET1', { width: 80, height: 40 }), [20, -10])
  assert.deepEqual(offsetFromSection(document, 'OFFSET2', { width: 80, height: 40 }), [4, -3])
})

test('Baidu → SSF places R_POS foregrounds relative to the key and respects explicit offsets', async () => {
  for (const explicit of [undefined, '1,2']) {
    const files = unzipSync(templateBytes)
    const layout = parse(files, 'port/py_26.ini')
    const q = keySection(layout, 'q')
    const [, , width, height] = layout.get(q, 'VIEW_RECT').split(',').map(Number)
    layout.set(q, 'FORE_STYLE', '99002')
    layout.set(q, 'POS_TYPE', '1')
    layout.remove(q, 'FORE_OFFSET')
    if (explicit) layout.set(q, 'FORE_OFFSET', explicit)
    const gen = parse(files, 'port/gen.ini')
    gen.removeSections(['OFFSET1'])
    gen.appendSection('OFFSET1', [{ key: 'R_POS', value: '25,-25' }])
    const css = parse(files, 'res/default.css')
    css.appendSection('STYLE99002', [{ key: 'NM_IMG', value: 'offset_glyph,1' }])
    files['res/offset_glyph.png'] = encodePng(solid(6, 6, [12, 34, 56]))
    files['res/offset_glyph.til'] = strToU8('[IMG1]\nSOURCE_RECT=0,0,6,6\n')
    files['port/py_26.ini'] = strToU8(layout.toString())
    files['port/gen.ini'] = strToU8(gen.toString())
    files['res/default.css'] = strToU8(css.toString())
    const { bytes } = await convertBaiduToSsf(SkinArchive.open(zipSync(files)))
    const pkg = await SsfPackage.open(bytes)
    const rect = pkg.keys('light').get('Key_Q', 'FG_RECT').split(',').map(Number)
    const [dx, dy] = explicit ? [1, 2] : [Math.trunc(width / 4), Math.trunc(-height / 4)]
    const left = Math.round((width - 6) / 2 + dx)
    const top = Math.round((height - 6) / 2 + dy)
    const expected = [left / width, top / height, (left + 6) / width, (top + 6) / height]
    rect.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.001, `${explicit ?? 'R_POS'}: ${rect}`))
  }
})

test('SSF foreground replaces template offsets and fills its FG_RECT in the target key', async () => {
  const files = unzipSync(templateBytes)
  const layout = parse(files, 'port/py_26.ini')
  const q = keySection(layout, 'q')
  layout.set(q, 'POS_TYPE', '1')
  files['port/py_26.ini'] = strToU8(layout.toString())
  const { archive } = convertSsfToBaidu(await SsfPackage.open(ssfFixture()), SkinArchive.open(zipSync(files)))
  const result = IniDocument.parse(archive.getText('light/skin/port/py_26.ini'))
  assert.equal(result.get(q, 'POS_TYPE'), undefined)
  assert.equal(result.get(q, 'FORE_OFFSET'), undefined)
  const [, , width, height] = result.get(q, 'VIEW_RECT').split(',').map(Number)
  const image = styleImage(archive, result.get(q, 'FORE_STYLE'))
  assert.deepEqual([image.width, image.height], [width, height])
  assert.equal(pixel(image, width >> 1, Math.floor(height * 0.1))[3], 0)
  assert.ok(pixel(image, width >> 1, Math.floor(height * 0.5))[3] > 0)
})

test('SSF explicit transparent function icon also hides the Baidu template icon', async () => {
  const files = unzipSync(ssfFixture())
  const skin = parse(files, '1080/status1/phoneSkin.ini')
  skin.appendSection('Key_Enter_Qwerty', [{ key: 'ICON', value: 'transparent.png' }])
  files['1080/status1/phoneSkin.ini'] = strToU8(skin.toString())
  files['1080/status1/transparent.png'] = encodePng(solid(1, 1, [0, 0, 0], 0))
  const { archive } = convertSsfToBaidu(await SsfPackage.open(zipSync(files)), template)
  const layout = IniDocument.parse(archive.getText('light/skin/port/py_26.ini'))
  const image = styleImage(archive, layout.get(keySection(layout, 'F39'), 'FORE_STYLE'))
  assert.ok(image.data.every((value, index) => index % 4 !== 3 || value === 0))
})

test('SSF FG_RECT uses right/bottom edges and fits the glyph without stretching in landscape', async () => {
  const pkg = await SsfPackage.open(ssfFixture())
  pkg.keys('light').set('Key_Q', 'FG_RECT', '0.25,0.1,0.75,0.9')
  const image = decodePng(new SsfLook(pkg, 'light', [], 1080).key('py_26', 'q', true, [200, 100]).fore.normal.bytes)
  const points = []
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (pixel(image, x, y)[3]) points.push([x, y])
  assert.deepEqual([
    Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y)),
    Math.max(...points.map(([x]) => x)) + 1, Math.max(...points.map(([, y]) => y)) + 1,
  ], [57, 10, 144, 90])
})

test('Baidu → SSF → Baidu applies a translucent candidate background only once', async () => {
  const files = unzipSync(templateBytes)
  const gen = parse(files, 'port/gen.ini')
  const candPath = `port/${gen.get('CAND', 'LAYOUT_NAME')}.cnd`
  const cand = parse(files, candPath)
  const css = parse(files, 'res/default.css')
  css.appendSection('STYLE99001', [{ key: 'NM_COLOR', value: '80406080' }])
  cand.set('CAND', 'BACK_STYLE', '99001')
  files[candPath] = strToU8(cand.toString())
  files['res/default.css'] = strToU8(css.toString())
  const { bytes } = await convertBaiduToSsf(SkinArchive.open(zipSync(files)))
  const pkg = await SsfPackage.open(bytes)
  const look = new SsfLook(pkg, 'light', [], 1080)
  const image = decodePng(look.keyboard().cand.bytes)
  assert.deepEqual(pixel(image, image.width >> 1, image.height >> 1), [64, 96, 128, 128])
})

test('SSF RootView BG_STYLE=2 uses BG_COLOR ahead of an inactive BG_IMAGE', async () => {
  const files = unzipSync(ssfFixture())
  const skin = parse(files, '1080/status1/phoneSkin.ini')
  skin.set('RootView', 'BG_STYLE', '2')
  skin.set('RootView', 'BG_COLOR', '0xFF123456')
  skin.appendSection('WALLPAPER', [{ key: 'BG_IMAGE', value: 'bg.png' }])
  files['1080/status1/phoneSkin.ini'] = strToU8(skin.toString())
  const look = new SsfLook(await SsfPackage.open(zipSync(files)), 'light', [])
  assert.equal(Boolean(look.keyboard().panel), false)
  assert.equal(look.keyboard().panelColor, 'FF123456')
  const pkg = await SsfPackage.open(zipSync(files))
  const { archive } = convertSsfToBaidu(pkg, template)
  const gen = IniDocument.parse(archive.getText('light/skin/port/gen.ini'))
  const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
  assert.equal(css.get(`STYLE${gen.get('PANEL', 'BACK_STYLE')}`, 'NM_COLOR'), 'FF123456')
  const bda = SkinArchive.open(new Uint8Array(readFileSync(new URL('../public/default-template.bda', import.meta.url))), 'bda')
  const converted = convertSsfToBda(pkg, bda)
  assert.ok(!converted.warnings.some((warning) => warning.includes('纯色背景')))
  for (const orientation of ['port', 'land']) {
    const appearance = decodeBdaAppearance(converted.archive.getBytes(`light/skin/${orientation}/appearanceConfig`))
    const ref = appearance.panels.get('py_26').backStyle
    assert.equal(ref.type, 'color')
    assert.equal(appearance.colorStyles.get(ref.key).normalColor, 0xFF123456)
  }
})

const SOGOU_ANIM = `[Anim_Style_Key_Qwertys]
BG_ANIM=Animation_fun
DECO_ANIM=Animation_1
DECO_ANIM_NUMBER=-1
[Animation_fun]
DOWN_ANIM_OBJ=Anim_Obj_fun
[Anim_Obj_fun]
ANIM=Anim_fun_scale
[Anim_fun_scale]
TYPE=2
DURATION=260
KEYFRAME=Keyframe_fun,Keyframe_fun
[Keyframe_fun]
TIME=0,0.5,1
VALUE=1,0.9,1
[Animation_1]
DOWN_ANIM_OBJ=Anim_Obj_1
[Anim_Obj_1]
IMG=01.png
POS_ANCHOR=0
NEW_POS_X=0,0
NEW_POS_Y=-0.15,-0.15
RATE_KEY_W=0.5
RATE_KEY_H=0.5
RELATETO=1,1
ANIM=Anim_1
[Anim_1]
ANIM_SET=Anim_throw,Anim_fade
PLAY_METHOD=0
[Anim_throw]
TYPE=1
DURATION=600
START_VALUE=0,0
VELOCITY=0,-500
ACCELERATION=0,1500
[Anim_fade]
TYPE=4
DURATION=600
KEYFRAME=Keyframe_fade
[Keyframe_fade]
TIME=0,1
VALUE=255,150
`

test('SSF key animations become Baidu press animations: key layer bounce and thrown decorations', async () => {
  const files = unzipSync(ssfFixture())
  files['1080/status1/anim.ini'] = strToU8(SOGOU_ANIM)
  files['1080/status1/01.png'] = encodePng(solid(40, 40, [9, 8, 7]))
  const { archive, warnings } = convertSsfToBaidu(await SsfPackage.open(zipSync(files)), template)
  assert.ok(!warnings.some((warning) => /anim\.ini/.test(warning)))
  const layout = IniDocument.parse(archive.getText('light/skin/port/py_26.ini'))
  const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
  const anim = IniDocument.parse(archive.getText('light/skin/res/anim.ini'))
  const q = keySection(layout, 'q')
  const backAnim = `ANIM${css.get(`STYLE${layout.get(q, 'BACK_ANIM_STYLE')}`, 'PRESS_ANIM')}`
  // 1 → 0.9 → 1 plays as two scale segments in turn on BACK_ANIM_STYLE (BUILD_LIST only accepts basic transforms).
  assert.equal(anim.get(backAnim, 'BUILD_METHOD'), '1')
  const segments = anim.get(backAnim, 'BUILD_LIST').split(',').map((id) => `ANIM${id.trim()}`)
  assert.deepEqual(segments.map((part) => [anim.get(part, 'TYPE'), anim.get(part, 'FROM'), anim.get(part, 'TO'), anim.get(part, 'DURATION')]),
    [['4', '100,100', '90,90', '130'], ['4', '90,90', '100,100', '130']])
  // The decoration flies up from above the key centre and fades from 255 to 150 in 0.6 s on FORE_ANIM_STYLE (never inside BUILD_LIST).
  const particle = `ANIM${css.get(`STYLE${layout.get(q, 'FORE_ANIM_STYLE')}`, 'PRESS_ANIM')}`
  assert.equal(anim.get(particle, 'CATEGORY'), '3')
  assert.equal(anim.get(particle, 'TYPE'), undefined)
  assert.equal(anim.get(particle, 'EMIT_REGION'), '0.5,0.35,0,0')
  assert.equal(anim.get(particle, 'VELOCITY_DIRECTION'), '-90,-90')
  assert.equal(anim.get(particle, 'ACCELERATION_DIRECTION'), '90,90')
  assert.equal(anim.get(particle, 'ALPHA_SPEED'), '-175,-175')
  assert.equal(anim.get(particle, 'LIFE'), '600,600')
  assert.ok(css.get(`STYLE${anim.get(particle, 'PARTICLE_IMAGE')}`, 'NM_IMG'))
  // The 9-key board has no ANIM_STYLE of its own and plays nothing (the fixture has no Anim_Style_Key).
  const nine = IniDocument.parse(archive.getText('light/skin/port/py_9.ini'))
  assert.ok(keySection(nine, 'b'))
  assert.equal(nine.get(keySection(nine, 'b'), 'BACK_ANIM_STYLE'), undefined)
  // The editor previews what it wrote.
  const preview = parseLegacyAnimation(css, anim).get(layout.get(q, 'FORE_ANIM_STYLE'))
  assert.equal(preview.particles.length, 1)
})

test('SSF → BDI puts the Sogou pinyin bar in the iOS input row above the candidate bar', async () => {
  const files = unzipSync(ssfFixture())
  const skin = parse(files, '1080/status1/phoneSkin.ini')
  skin.appendSection('VPA_Bar', [{ key: 'BG_IMAGE', value: 'vpabg.png' }, { key: 'COMPOSING_TEXT_COLOR', value: '0xFF123456' }])
  files['1080/status1/phoneSkin.ini'] = strToU8(skin.toString())
  files['1080/status1/vpabg.png'] = encodePng(solid(1080, 84, [200, 10, 10]))
  const pkg = await SsfPackage.open(zipSync(files))
  const bds = convertSsfToBaidu(pkg, template).archive
  assert.ok(!IniDocument.parse(bds.getText('light/skin/port/gen.ini')).sections().includes('SCAND'))

  const { archive } = convertSsfToBaidu(pkg, template, undefined, 'bdi')
  const gen = IniDocument.parse(archive.getText('light/skin/port/gen.ini'))
  // Full panel width (480 here), so iOS takes the row height from it: 84 Sogou pixels × 480/1080.
  const row = styleImage(archive, gen.get('SCAND', 'BACK_STYLE'))
  assert.deepEqual([row.width, row.height], [480, 37])
  assert.deepEqual(pixel(row, 10, 10), [200, 10, 10, 255])
  const candidates = IniDocument.parse(archive.getText(`light/skin/port/${gen.get('CAND', 'LAYOUT_NAME')}.cnd`))
  const bar = styleImage(archive, candidates.get('CAND', 'BACK_STYLE'))
  const bdsBar = styleImage(bds, IniDocument.parse(bds.getText(`light/skin/port/${gen.get('CAND', 'LAYOUT_NAME')}.cnd`)).get('CAND', 'BACK_STYLE'))
  assert.deepEqual(bar, bdsBar, 'the pinyin row never changes the candidate artwork dimensions or pixels')
  assert.equal(gen.get('SCAND', 'INPUT_STYLE'), gen.get('INPUT', 'FORE_STYLE'))
  const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
  assert.equal(css.get(`STYLE${gen.get('INPUT', 'FORE_STYLE')}`, 'NM_COLOR'), 'FF123456')
})

test('SSF toolbar embedded in the root background is split by layout geometry, not placeholder artwork', async () => {
  const files = unzipSync(ssfFixture())
  const gen = IniDocument.parse(template.getText('light/skin/port/gen.ini'))
  const height = Number(gen.get('PANEL', 'SIZE').split(',')[1])
  const barHeight = Number(gen.get('CAND', 'VIEW_RECT').split(',')[3])
  const background = solid(20, height + barHeight, [20, 40, 60])
  background.data.set(solid(20, barHeight, [180, 90, 30]).data)
  for (const folder of ['status1', 'status2']) {
    const path = `1080/${folder}/phoneSkin.ini`
    const skin = parse(files, path)
    skin.set('RootView', 'BG_IMAGE', 'toolbar-background.png')
    skin.set('CandidateView', 'BG_IMAGE', 'ToolbarPlaceholder')
    skin.appendSection('ToolbarPlaceholder', [{ key: 'NORMAL', value: 'toolbar-placeholder.png' }])
    files[path] = strToU8(skin.toString())
    files[`1080/${folder}/toolbar-background.png`] = encodePng(background)
    files[`1080/${folder}/toolbar-placeholder.png`] = encodePng(solid(1, 1, [0, 0, 0], 0))
  }
  const { archive } = convertSsfToBaidu(await SsfPackage.open(zipSync(files)), template, 1080)
  for (const theme of ['light', 'dark']) {
    const converted = IniDocument.parse(archive.getText(`${theme}/skin/port/gen.ini`))
    const cand = IniDocument.parse(archive.getText(`${theme}/skin/port/${converted.get('CAND', 'LAYOUT_NAME')}.cnd`))
    const css = IniDocument.parse(archive.getText(`${theme}/skin/res/default.css`))
    const image = (style) => decodePng(archive.getBytes(`${theme}/skin/res/${css.get(`STYLE${style}`, 'NM_IMG').split(',')[0]}.png`))
    const panelImage = image(converted.get('PANEL', 'BACK_STYLE'))
    const barImage = image(cand.get('CAND', 'BACK_STYLE'))
    assert.deepEqual([panelImage.height, barImage.height], [height, barHeight])
    assert.deepEqual(pixel(panelImage, 0, 0), [20, 40, 60, 255])
    assert.deepEqual(pixel(barImage, 0, barHeight - 1), [180, 90, 30, 255])
  }
})

test('SSF transparent VPA placeholders do not define the input row height', async () => {
  const files = unzipSync(ssfFixture())
  const skin = parse(files, '1080/status1/phoneSkin.ini')
  skin.appendSection('VPA_Bar', [{ key: 'BG_IMAGE', value: 'placeholder.png' }])
  files['1080/status1/phoneSkin.ini'] = strToU8(skin.toString())
  for (const size of [1, 10]) {
    files['1080/status1/placeholder.png'] = encodePng(solid(size, size, [20, 40, 60], 0))
    const pkg = await SsfPackage.open(zipSync(files))
    for (const width of [480, 1080]) {
      assert.equal(new SsfLook(pkg, 'light', [], width).inputBar(), undefined)
    }
    const { archive } = convertSsfToBaidu(pkg, template, undefined, 'bdi')
    const gen = IniDocument.parse(archive.getText('light/skin/port/gen.ini'))
    const row = styleImage(archive, gen.get('SCAND', 'BACK_STYLE'))
    assert.equal(row.height, Math.round(row.width * 70 / 1080))
    assert.equal(pixel(row, 0, 0)[3], 255)
    assert.deepEqual(pixel(row, 0, 0), pixel(row, row.width - 1, row.height - 1))
  }
  files['1080/status1/placeholder.png'] = encodePng(solid(1080, 78, [0, 0, 0], 0))
  const pkg = await SsfPackage.open(zipSync(files))
  const row = decodePng(new SsfLook(pkg, 'light', [], 1080).inputBar().bytes)
  assert.equal(row.height, 78, 'full-width artwork still defines the authored row height')
})

test('SSF input backgrounds survive transparent VPA artwork and templates without INPUT BACK_STYLE', async () => {
  const files = unzipSync(ssfFixture())
  const skin = parse(files, '1080/status1/phoneSkin.ini')
  skin.appendSection('VPA_Bar', [{ key: 'BG_IMAGE', value: 'vpabg.png' }, { key: 'BG_COLOR', value: '0xFF123456' }])
  files['1080/status1/phoneSkin.ini'] = strToU8(skin.toString())
  const artwork = solid(1080, 78, [0, 0, 0], 0)
  artwork.data.set([200, 10, 20, 255], (20 * 1080 + 20) * 4)
  files['1080/status1/vpabg.png'] = encodePng(artwork)
  const pkg = await SsfPackage.open(zipSync(files))
  const look = new SsfLook(pkg, 'light', [], 1080)
  const image = decodePng(look.inputBar().bytes)
  assert.deepEqual(pixel(image, 0, 0), [18, 52, 86, 255])
  assert.deepEqual(pixel(image, 20, 20), [200, 10, 20, 255], 'decoration is kept over its configured base colour')
  const base = SkinArchive.open(templateBytes)
  for (const path of base.names().filter(path => path.endsWith('/gen.ini'))) {
    const gen = IniDocument.parse(base.getText(path))
    gen.remove('INPUT', 'BACK_STYLE')
    base.setText(path, gen.toString())
  }
  const { archive } = convertSsfToBaidu(pkg, base)
  for (const orientation of ['port', 'land']) {
    const gen = IniDocument.parse(archive.getText(`light/skin/${orientation}/gen.ini`))
    const popup = styleImage(archive, gen.get('INPUT', 'BACK_STYLE'))
    assert.deepEqual(pixel(popup, 0, 0), [18, 52, 86, 255])
  }
})


test('BDS → SSF → BDS preserves the active board’s pinyin background image and general color fallback', async () => {
  const source = SkinArchive.open(templateBytes)
  const root = 'light/skin/'
  const styles = IniDocument.parse(source.getText(`${root}res/default.css`))
  styles.appendSection('STYLE99991', [{ key: 'NM_IMG', value: 'input-band,1' }])
  styles.appendSection('STYLE99992', [{ key: 'NM_COLOR', value: 'AA112233' }])
  source.setText(`${root}res/default.css`, styles.toString())
  source.setBytes(`${root}res/input-band.png`, encodePng(solid(40, 20, [190, 80, 35])))
  source.setText(`${root}res/input-band.til`, '[IMG1]\nSOURCE_RECT=0,0,40,20\n')
  const genPath = `${root}port/gen.ini`
  const gen = IniDocument.parse(source.getText(genPath))
  gen.set('INPUT', 'BACK_STYLE', '99992')
  source.setText(genPath, gen.toString())
  const layoutPath = `${root}port/py_26.ini`
  const layout = IniDocument.parse(source.getText(layoutPath))
  layout.appendSection('INPUT', [{ key: 'BACK_STYLE', value: '99991' }])
  source.setText(layoutPath, layout.toString())

  const pkg = await SsfPackage.open((await convertBaiduToSsf(source)).bytes)
  assert.ok(pkg.skin('light').get('VPA_Bar', 'BG_IMAGE'))
  const { archive } = convertSsfToBaidu(pkg, template, 1080, 'bds')
  const result = IniDocument.parse(archive.getText(genPath))
  const image = styleImage(archive, result.get('INPUT', 'BACK_STYLE'))
  assert.deepEqual(pixel(image, 10, 10), [190, 80, 35, 255])
  assert.equal(result.get('SCAND', 'BACK_STYLE'), undefined, 'Android keeps a separate popup')

  const bda = SkinArchive.open(readFileSync(new URL('../public/default-template.bda', import.meta.url)), 'bda')
  const bdaOutput = convertSsfToBda(pkg, bda).archive
  const appearance = decodeBdaAppearance(bdaOutput.getBytes(`${root}port/appearanceConfig`))
  assert.equal(appearance.panels.get('py_26').input.backStyle.type, 'image')

  layout.remove('INPUT', 'BACK_STYLE')
  source.setText(layoutPath, layout.toString())
  const colorPkg = await SsfPackage.open((await convertBaiduToSsf(source)).bytes)
  assert.equal(colorPkg.skin('light').get('ComposingView', 'BG_COLOR'), '0xAA112233')
})

test('SSF crossing FG_RECT stays extended on BDI and reaches the adjacent key on BDS', async () => {
  const files = unzipSync(ssfFixture({ single: true }))
  const keys = parse(files, '1080/keys.ini')
  keys.set('Key_Q', 'FG_RECT', '0,0,2,1')
  files['1080/keys.ini'] = strToU8(keys.toString())
  files['1080/26q_x.png'] = encodePng(solid(200, 100, [123, 45, 67], 192))
  const pkg = await SsfPackage.open(zipSync(files))
  for (const format of ['bdi', 'bds']) {
    const { archive, warnings } = convertSsfToBaidu(pkg, template, 1080, format)
    const layout = IniDocument.parse(archive.getText('light/skin/port/py_26.ini'))
    const q = keySection(layout, 'q'), w = keySection(layout, 'w')
    const [, , width] = layout.get(q, 'VIEW_RECT').split(',').map(Number)
    assert.ok(styleImage(archive, layout.get(q, 'FORE_STYLE')).width > width)
    const last = layout.get(w, 'FORE_STYLE').split(',').at(-1)
    const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
    assert.equal(css.get(`STYLE${last}`, 'NM_IMG')?.startsWith('keyskin_overlay') ?? false, format === 'bds')
    assert.equal(warnings.some(note => note.includes('跨键前景')), format === 'bds')
    if (format === 'bds') assert.ok(styleImage(archive, last).data.some((byte, i) => i % 4 === 3 && byte === 192))
  }
})

test('Baidu to SSF preserves cross-key pixels on a neighbour without its own background', async () => {
  const source = SkinArchive.open(templateBytes)
  const bdi = SkinArchive.open(await source.platformBytesAsync('bdi'), 'bdi')
  const root = 'light/skin/'
  const path = `${root}port/py_26.ini`
  bdi.setText(path, '[PANEL]\nSIZE=1080,600\n[KEY1]\nVIEW_RECT=0,0,50,50\nCENTER=q\nFORE_STYLE=29999\n[KEY2]\nVIEW_RECT=50,0,50,50\nCENTER=w\n')
  bdi.setText(`${root}res/default.css`, `${bdi.getText(`${root}res/default.css`)}\n[STYLE29999]\nNM_IMG=cross_key,1\n`)
  bdi.setBytes(`${root}res/cross_key.png`, encodePng(solid(80, 50, [123, 45, 67], 192)))
  bdi.setText(`${root}res/cross_key.til`, '[IMG1]\nSOURCE_RECT=0,0,80,50\n')
  const result = await SsfPackage.open((await convertBaiduToSsf(bdi, { animations: false })).bytes)
  const keys = result.keys('light')
  const normal = keys.get(keys.get('Key_W', 'FG_IMAGES'), 'NORMAL')
  const image = decodePng(result.file('light', normal))
  assert.deepEqual(pixel(image, 0, 0), [123, 45, 67, 192])
})

test('SSF → BDS/BDI: the focused candidate keeps Sogou\'s highlight colour through FIRST_FORE', async () => {
  const pkg = await SsfPackage.open(ssfFixture())
  for (const format of ['bds', 'bdi']) {
    const { archive } = convertSsfToBaidu(pkg, template, 1080, format)
    for (const [theme, color] of [['light', 'FFAA0000'], ['dark', 'FFFF8080']]) {
      const gen = IniDocument.parse(archive.getText(`${theme}/skin/port/gen.ini`))
      const cand = IniDocument.parse(archive.getText(`${theme}/skin/port/${gen.get('CAND', 'LAYOUT_NAME')}.cnd`))
      const css = IniDocument.parse(archive.getText(`${theme}/skin/res/default.css`))
      const first = cand.get('CAND', 'FIRST_FORE')
      assert.ok(first, `${format} ${theme}: FIRST_FORE`)
      assert.equal(css.get(`STYLE${first}`, 'NM_COLOR'), color)
      assert.equal(css.get(`STYLE${first}`, 'FONT_SIZE'), css.get(`STYLE${cand.get('CAND', 'FORE_STYLE')}`, 'FONT_SIZE'))
    }
  }
})

test('backlight GIF dithers a soft glow instead of a hard opaque disc', async () => {
  const { encodeAnimatedGif, decodeGifRgbaFrames } = await import('../src/gif-encode.ts')
  const glow = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const alpha = Math.max(0, Math.round(255 * (1 - Math.hypot(x - 31.5, y - 31.5) / 32)))
    glow.data.set([100, 120, 240, alpha], (y * 64 + x) * 4)
  }
  const shown = (gif, from, to) => {
    const [{ image }] = decodeGifRgbaFrames(gif)
    let count = 0, total = 0
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const distance = Math.hypot(x - 31.5, y - 31.5)
      if (distance < from || distance >= to) continue
      total++
      if (image.data[(y * 64 + x) * 4 + 3]) count++
    }
    return count / total
  }
  const hard = encodeAnimatedGif([{ image: glow, delayMs: 30 }])
  const soft = encodeAnimatedGif([{ image: glow, delayMs: 30 }], { ditherAlpha: true })
  assert.equal(shown(hard, 24, 30), 1, 'the plain encoder keeps every faint pixel opaque')
  assert.ok(shown(soft, 24, 30) < 0.35, 'the faint rim is mostly transparent')
  assert.ok(shown(soft, 0, 4) > 0.85, 'the bright core stays mostly opaque')
})

test('SSF → BDS/BDI: BUILD_LIST never contains frame/particle clips and CATEGORY=3 particles omit TYPE', async () => {
  const files = unzipSync(ssfFixture({ single: true }))
  files['op.ini'] = strToU8([
    '[OpInfo]', 'pop_start_item=StartItem1',
    '[StartItem1]', 'pic_path=day_keyboard_start.webp', 'time_status=status1',
    '[PopAnimItem1]', 'pic_path=fuceng_1.webp', 'loop_count=-1', 'time_status=status1',
    '[KeyBackgroundAnimationInfo]', 'key_bg_animation_item=KeyBgAnimationDay',
    '[KeyBgAnimationDay]', 'key_bg_animation_data=Glow', 'pop_anim_item=PopAnimItem1', 'time_status=status1', 'key_info_26key=Day26',
    '[Glow]', 'time_delay=30', 'image_list=g1.png,g2.png',
    '[Day26]', 'animation_key_113=Glow',
  ].join('\n'))
  files['1080/g1.png'] = encodePng(solid(24, 24, [100, 120, 255], 160))
  files['1080/g2.png'] = encodePng(solid(24, 24, [100, 120, 255], 80))
  files['default/res/fuceng_1.webp'] = strToU8('RIFF0000WEBP')
  files['1080/effects.webp'] = strToU8('RIFF0000WEBP')
  files['1080/anim.ini'] = strToU8([
    '[Anim_Style_Key_Qwertys]', 'BG_ANIM=ScaleAnim', 'FG_ANIM=ScaleAnim', 'DECO_ANIM=WebpDeco', 'DECO_ANIM_NUMBER=-1',
    '[Anim_Style_Key]', 'BG_ANIM=ScaleAnim', 'DECO_ANIM=PngDeco', 'DECO_ANIM_NUMBER=-1',
    '[ScaleAnim]', 'DOWN_ANIM_OBJ=ScaleObj',
    '[ScaleObj]', 'ANIM=ScaleTrack',
    '[ScaleTrack]', 'TYPE=2', 'DURATION=200', 'KEYFRAME=Track,Track',
    '[Track]', 'TIME=0,0.5,1', 'VALUE=1,0.9,1',
    '[WebpDeco]', 'DOWN_ANIM_OBJ=WebpObj',
    '[WebpObj]', 'IMG=effects.webp', 'ANIM=Fade',
    '[PngDeco]', 'DOWN_ANIM_OBJ=PngObj',
    '[PngObj]', 'IMG=26key.png', 'ANIM=Fade',
    '[Fade]', 'TYPE=4', 'DURATION=200', 'KEYFRAME=Alpha',
    '[Alpha]', 'TIME=0,1', 'VALUE=255,0',
  ].join('\n'))
  const pkg = await SsfPackage.open(zipSync(files))
  for (const format of ['bds', 'bdi']) {
    const { archive } = convertSsfToBaidu(pkg, template, 1080, format)
    const anim = IniDocument.parse(archive.getText('light/skin/res/anim.ini'))
    for (const section of anim.sections().filter((name) => /^ANIM\d+$/.test(name))) {
      if (anim.get(section, 'CATEGORY') === '3') {
        assert.equal(anim.get(section, 'TYPE'), undefined, `${format} ${section}: CATEGORY=3 must not write TYPE`)
      }
      const list = anim.get(section, 'BUILD_LIST')
      if (list) {
        for (const childId of list.split(',').map((v) => v.trim()).filter(Boolean)) {
          const cat = anim.get(`ANIM${childId}`, 'CATEGORY')
          assert.ok(cat !== '2' && cat !== '3' && !anim.get(`ANIM${childId}`, 'ANIM_PATH'),
            `${format} ${section}: BUILD_LIST must not include frame or particle child ANIM${childId}`)
        }
      }
    }
    // Key Q gets its backlight GIF directly on BACK_ANIM_STYLE and scale on FORE_ANIM_STYLE.
    const css = IniDocument.parse(archive.getText('light/skin/res/default.css'))
    const py26 = IniDocument.parse(archive.getText('light/skin/port/py_26.ini'))
    const keyQ = keySection(py26, 'q')
    const backAnimId = css.get(`STYLE${py26.get(keyQ, 'BACK_ANIM_STYLE')}`, 'PRESS_ANIM')
    const backlight = `ANIM${backAnimId}`
    assert.match(anim.get(backlight, 'ANIM_PATH'), /^ssf_bg_.*\.gif$/)
    assert.deepEqual(anim.entries(backlight).map(({ key }) => key), ['ANIM_PATH'],
      `${format}: Key Q uses the native press GIF syntax`)
    assert.ok(css.get(`STYLE${py26.get(keyQ, 'FORE_ANIM_STYLE')}`, 'PRESS_ANIM'), `${format}: Key Q FORE_ANIM_STYLE keeps scale animation`)
    // Key W (no backlight, has effects.webp deco) keeps its scale on BACK_ANIM_STYLE instead of being poisoned by webp.
    const keyW = keySection(py26, 'w')
    const wBackAnimId = css.get(`STYLE${py26.get(keyW, 'BACK_ANIM_STYLE')}`, 'PRESS_ANIM')
    assert.ok(anim.get(`ANIM${wBackAnimId}`, 'BUILD_LIST'), `${format}: Key W BACK_ANIM_STYLE keeps pure scale group`)
  }
})

test('SSF duplicate phoneSkin sections use last-wins and num_9 F38 keeps its own space icon', async () => {
  const files = unzipSync(ssfFixture({ single: true }))
  const skin = new TextDecoder().decode(files['1080/phoneSkin.ini']) + '\n' + [
    '[Key_Space_Digit]', 'BG_IMAGES=SMA_Key9Bg_Space_Digit',
    '[SMA_Key9Bg_Space_Digit]', 'NORMAL=old_digit_space.png', 'PRESSED=old_digit_space.png',
    '[SMA_Key9Bg_Space_Digit]', 'NORMAL=new_digit_space.png', 'PRESSED=new_digit_space.png',
  ].join('\n')
  files['1080/phoneSkin.ini'] = strToU8(skin)
  files['1080/old_digit_space.png'] = encodePng(solid(24, 24, [255, 0, 0], 255))
  files['1080/new_digit_space.png'] = encodePng(solid(24, 24, [0, 200, 100], 255))
  const pkg = await SsfPackage.open(zipSync(files))
  for (const format of ['bds', 'bdi']) {
    const { archive } = convertSsfToBaidu(pkg, template, 1080, format)
    const num9 = IniDocument.parse(archive.getText('light/skin/port/num_9.ini'))
    const space = keySection(num9, 'F38')
    const backImage = styleImage(archive, num9.get(space, 'BACK_STYLE'))
    assert.deepEqual(pixel(backImage, 1, 1), [0, 200, 100, 255], `${format}: duplicate section uses last definition`)
    const foreImage = styleImage(archive, num9.get(space, 'FORE_STYLE'))
    assert.ok(foreImage.data.some((v, i) => i % 4 === 3 && v > 0), `${format}: num_9 F38 keeps visible space icon instead of Key_Space transparent.png`)
  }
})

test('百度转搜狗使用预览生效的图片样式和原始图层索引', async () => {
  const source = SkinArchive.open(zipSync({
    'Info.txt': strToU8('Name=layers\n'),
    'port/gen.ini': strToU8('[PANEL]\nSIZE=1080,720\n[OFFSET2]\nPOS=10,-5\n'),
    'port/py_26.ini': strToU8('[KEY1]\nCENTER=q\nVIEW_RECT=0,0,100,100\nFORE_STYLE=,3\nPOS_TYPE=,2\n'),
    'res/default.css': strToU8('[STYLE3]\nNM_IMG=old,1\n[STYLE3]\nNM_IMG=new,1\n'),
    'res/old.png': encodePng(solid(4, 4, [10, 20, 30])),
    'port/res/new.png': encodePng(solid(2, 2, [10, 20, 30])),
    'res/new.png': encodePng(solid(10, 10, [30, 20, 10])),
    'res/new.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,10,10\n'),
  }), 'bds')
  const pkg = await SsfPackage.open((await convertBaiduToSsf(source)).bytes)
  assert.deepEqual(pkg.keys('light').get('Key_Q', 'FG_RECT').split(',').map(Number), [0.55, 0.4, 0.65, 0.5])
})

test('百度转搜狗与预览取同一切片，iOS 按文件顺序，Android 按编号读取旧坐标', async () => {
  for (const format of ['bdi', 'bds']) {
    const prefix = format === 'bdi' ? 'skin/' : ''
    const source = SkinArchive.open(zipSync({
      [prefix + 'Info.txt']: strToU8('Name=atlas\n'),
      [prefix + 'port/gen.ini']: strToU8('[PANEL]\nSIZE=1080,720\n'),
      [prefix + 'port/py_26.ini']: strToU8('[KEY1]\nCENTER=q\nVIEW_RECT=0,0,100,100\nFORE_STYLE=3\n'),
      [prefix + 'res/default.css']: strToU8('[STYLE3]\nNM_IMG=keys,1\n'),
      [prefix + 'res/keys.png']: encodePng(solid(20, 10, [30, 20, 10])),
      [prefix + 'res/keys.til']: strToU8('[IMG7]\nSOURCE_RECT=0,0,10,10\n[IMG1]\nSOURCE_RECT=10,0,6' + (format === 'bds' ? '日' : '') + ',4\n'),
    }), format)
    const resolver = new AtlasResolver(source, 'light', 'port')
    const [,, w, h] = resolver.sourceRect('3', false)
    const pkg = await SsfPackage.open((await convertBaiduToSsf(source)).bytes)
    assert.deepEqual(pkg.keys('light').get('Key_Q', 'FG_RECT').split(',').map(Number),
      [(100 - w) / 200, (100 - h) / 200, (100 + w) / 200, (100 + h) / 200], format)
  }
})
