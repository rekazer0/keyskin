import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { decodeBdaAnimation } from '../src/bda-decode.ts'
import { IniDocument } from '../src/ini.ts'
import { frameAt } from '../src/native-motion.ts'
import { PalmBoard } from '../src/palm/palm-board.ts'
import { convertSsfSxi } from '../src/palm/ssf-sxi-convert.ts'
import { PalmMotion } from '../src/palm/palm-motion.ts'
import { palmPreviewClip } from '../src/palm/palm-preview-clip.ts'
import { palmSpecialNativePreview } from '../src/palm/palm-special-motion.ts'
import { encodePng } from '../src/png-codec.ts'
import { SkinArchive } from '../src/skin.ts'
import { convertBaiduToSsf } from '../src/ssf/baidu-to-ssf.ts'
import { parseSsfVideoBackground } from '../src/ssf/ssf-backlight.ts'
import { convertSsfDocument } from '../src/ssf/ssf-convert.ts'
import { SSF_ANIM_CHOICES, ssfFieldLabel } from '../src/ssf/ssf-labels.ts'
import { SsfMotion } from '../src/ssf/ssf-motion.ts'
import { SsfPackage } from '../src/ssf/ssf-package.ts'
import { ssfFixture } from './helpers/ssf-fixture.mjs'

function solidPng(w, h, r, g, b, a = 255) {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a
  }
  return encodePng({ width: w, height: h, data })
}

function loadTemplates() {
  const bda = SkinArchive.open(new Uint8Array(readFileSync('public/default-template.bda')), 'bda')
  const sogou = SkinArchive.open(new Uint8Array(readFileSync('public/sogou-template.bds')), 'bds')
  return { bda, sogou }
}

function makeSyntheticSsf(extraFiles = {}) {
  const baseZip = unzipSync(ssfFixture())
  for (const [name, bytes] of Object.entries(extraFiles)) baseZip[name] = bytes
  return SkinArchive.open(zipSync(baseZip, { level: 0 }), 'ssf')
}

test('SSF UP_ANIM_OBJ previews release animations and round-trips through BDS, SXI, and BDA', async () => {
  const animIni = [
    '[Anim_Style_Key]',
    'BG_ANIM=Animation_Key',
    '[Animation_Key]',
    'DOWN_ANIM_OBJ=Obj_Down',
    'UP_ANIM_OBJ=Obj_Up',
    'ANCHOR=0',
    '[Obj_Down]',
    'ANIM=Anim_Down',
    '[Obj_Up]',
    'ANIM=Anim_Up',
    '[Anim_Down]',
    'TYPE=2',
    'DURATION=120',
    'KEYFRAME=Kf_Down',
    '[Kf_Down]',
    'TIME=0,1',
    'VALUE=1,0.85',
    '[Anim_Up]',
    'TYPE=2',
    'DURATION=160',
    'KEYFRAME=Kf_Up',
    '[Kf_Up]',
    'TIME=0,1',
    'VALUE=0.85,1',
  ].join('\n')
  const archive = makeSyntheticSsf({ '1080/status1/anim.ini': strToU8(animIni) })
  const pkg = await SsfPackage.open(archive.toBytes())

  // 1. Live SsfMotion preview supports both press and release
  const motion = await SsfMotion.fromDocument(
    { sogouWidth: 1080, skin: pkg.skin('light'), keys: pkg.keys('light'), file: async () => undefined, pkg, theme: 'light' },
    { width: 480, height: 240 },
    IniDocument.parse(animIni),
    480,
  )
  const key = { section: 'KEY1', rect: { x: 10, y: 10, width: 40, height: 40 }, binding: { sections: ['Key_A'], defaults: [], keyClass: 'char' } }
  const effects = motion.effects([key])
  assert.ok(effects?.releaseDuration && effects?.release, 'UP_ANIM_OBJ exposes releaseDuration and release')
  assert.equal(effects.pressDuration('KEY1', 1), 120)
  assert.equal(effects.releaseDuration('KEY1', 1), 160)
  assert.ok(Math.abs(effects.release('KEY1', 80, 1).back.scale[0] - 0.925) < 1e-6)

  // Standalone override preview falls back to UP_ANIM_OBJ for release-only sections
  const missingOverride = motion.effects([key], { section: 'Animation_Missing', field: 'BG_ANIM' })
  assert.equal(missingOverride?.pressDuration('KEY1', 1), 0)
  const upOnlyDoc = IniDocument.parse(animIni.replace('DOWN_ANIM_OBJ=Obj_Down\n', ''))
  const upOnlyMotion = await SsfMotion.fromDocument(
    { sogouWidth: 1080, skin: pkg.skin('light'), keys: pkg.keys('light'), file: async () => undefined, pkg, theme: 'light' },
    { width: 480, height: 240 },
    upOnlyDoc,
    480,
  )
  const overrideFx = upOnlyMotion.effects([key], { section: 'Animation_Key', field: 'BG_ANIM' })
  assert.equal(overrideFx?.pressDuration('KEY1', 1), 160)

  // 2. SSF -> BDS -> SSF round-trip preserves RELEASE_ANIM <-> UP_ANIM_OBJ
  const templates = loadTemplates()
  const bdsResult = await convertSsfDocument(archive, 'bds', templates)
  const bdsArchive = SkinArchive.open(bdsResult.bytes, 'out.bds')
  const css = IniDocument.parse(bdsArchive.getText('light/skin/res/default.css'))
  const releaseStyles = css.sections().filter((s) => css.get(s, 'RELEASE_ANIM'))
  assert.ok(releaseStyles.length > 0, 'SSF UP_ANIM_OBJ becomes RELEASE_ANIM in BDS default.css')

  const roundTrip = await convertBaiduToSsf(bdsArchive)
  assert.ok(!roundTrip.warnings.some((w) => w.includes('RELEASE_ANIM')), 'RELEASE_ANIM converts cleanly without unsupported-event warning')
  const roundPkg = await SsfPackage.open(roundTrip.bytes)
  const roundAnimPath = roundPkg.path('light', 'anim.ini')
  assert.ok(roundAnimPath)
  const roundAnim = roundPkg.ini(roundAnimPath)
  assert.ok(roundAnim.sections().some((s) => roundAnim.get(s, 'UP_ANIM_OBJ')), 'RELEASE_ANIM writes back to UP_ANIM_OBJ')

  // 3. SSF -> SXI maps UP_ANIM_OBJ to s_5["2"]
  const sxiResult = await convertSsfSxi(archive, templates)
  const sxiArchive = SkinArchive.open(sxiResult.bytes, 'out.sxi')
  const skinJson = JSON.parse(sxiArchive.getText('skin.json'))
  const styles = Object.values(skinJson.default.s_info.ss_1 ?? {})
  assert.ok(styles.some((st) => st?.s_5?.['2'] !== undefined), 'RELEASE_ANIM maps to Palm s_5["2"]')

  // 4. SSF -> BDA maps UP_ANIM_OBJ to event=2
  const bdaResult = await convertSsfDocument(archive, 'bda', templates)
  const bdaArchive = SkinArchive.open(bdaResult.bytes, 'out.bda')
  const bdaAnim = decodeBdaAnimation(bdaArchive.getBytes('light/skin/port/animationConfig'))
  const allBindings = [...bdaAnim.targetBindings.values()].flat()
  assert.ok(allBindings.some((b) => b.event === 2), 'SSF UP_ANIM_OBJ maps to BDA event=2 (release)')
})

test('SSF op.ini VideoItem parses, previews as underlay, and converts to BDA field-13 video; PopAnimItem converts to looping SHOW_ANIM', async () => {
  const fakeMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
  const fakeWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x0c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
  const opIni = [
    '[General]',
    'theme_bg_type=2',
    '[VideoInfo]',
    'video_item=VideoItem1',
    '[VideoItem1]',
    'video_path=day_bg.mp4',
    'keyboard_bg=bg.png',
    '[PopAnimItem1]',
    'pic_path=fuceng_1.webp',
    'loop_count=-1',
  ].join('\n')
  const archive = makeSyntheticSsf({
    'op.ini': strToU8(opIni),
    '1080/status1/day_bg.mp4': fakeMp4,
    '1080/status1/fuceng_1.webp': fakeWebp,
  })
  const pkg = await SsfPackage.open(archive.toBytes())
  const video = parseSsfVideoBackground(pkg, 'light')
  assert.equal(video?.videoPath, 'day_bg.mp4')
  assert.equal(video?.resolvedPath, '1080/status1/day_bg.mp4')
  assert.equal(video?.keyboardBgPath, '1080/status1/bg.png')

  // Live SsfMotion emits underlay paint sprite for video background
  const motion = await SsfMotion.load(
    { sogouWidth: 1080, skin: pkg.skin('light'), keys: pkg.keys('light'), file: async () => undefined, pkg, theme: 'light' },
    { width: 480, height: 240 },
  )
  const fx = motion?.effects([])
  assert.ok(fx?.panel, 'video background provides panel underlay effect')
  const sprites = fx.panel(100)
  assert.equal(sprites.length, 1)
  assert.equal(sprites[0].underlay, true)
  assert.equal(typeof sprites[0].paint, 'function')

  // SSF -> BDA encodes native video animation (field 13) bound to keyboard panels
  const templates = loadTemplates()
  const bdaResult = await convertSsfDocument(archive, 'bda', templates)
  assert.ok(bdaResult.warnings.some((w) => w.includes('动态视频背景')))
  const bdaArchive = SkinArchive.open(bdaResult.bytes, 'out.bda')
  const bdaAnim = decodeBdaAnimation(bdaArchive.getBytes('light/skin/port/animationConfig'))
  const videoEffects = [...bdaAnim.effects.values()].filter((e) => e.kind === 'video')
  assert.equal(videoEffects.length, 1, 'BDA animationConfig contains encoded video effect')
  assert.ok(bdaArchive.getBytes(`light/skin/res/${videoEffects[0].resource.resourceID}`), 'video bytes copied to BDA res/')
  const videoBindings = [...bdaAnim.targetBindings.values()].flat().filter((b) => b.kind === 'video' && b.event === 3)
  assert.ok(videoBindings.length > 0, 'video effect is bound to keyboard panels on SHOW (event=3)')

  // SSF -> BDS converts PopAnimItem to looping SHOW_ANIM
  const bdsResult = await convertSsfDocument(archive, 'bds', templates)
  assert.ok(bdsResult.warnings.some((w) => w.includes('浮层动画')))
  const bdsArchive = SkinArchive.open(bdsResult.bytes, 'out.bds')
  const animDoc = IniDocument.parse(bdsArchive.getText('light/skin/res/anim.ini'))
  const popSection = animDoc.sections().find((s) => animDoc.get(s, 'SOURCE_FILE') === 'fuceng_1.webp')
  assert.ok(popSection, 'PopAnimItem written into anim.ini')
  assert.equal(animDoc.get(popSection, 'REPEAT_CNT'), 'inf')

  // Chinese labels & choice tables for anim.ini
  assert.equal(ssfFieldLabel('UP_ANIM_OBJ'), '抬起动画对象')
  assert.equal(ssfFieldLabel('video_path'), '动态背景视频')
  assert.ok(SSF_ANIM_CHOICES.INTERPOLATOR.length >= 9)
})

test('SXI PalmMotion supports af2 underlay & ping-pong, RELEASE/HOLD events, and a1 3D rotation', async (t) => {
  const prevBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 16, height: 16, close() {} }) })
  t.after(() => { if (prevBitmap) Object.defineProperty(globalThis, 'createImageBitmap', prevBitmap); else delete globalThis.createImageBitmap })
  const v1 = { image: {}, source: [0, 0, 10, 10] }
  const v2 = { image: {}, source: [0, 0, 10, 10] }
  const v3 = { image: {}, source: [0, 0, 10, 10] }
  const frames = [{ visual: v1, duration: 100 }, { visual: v2, duration: 100 }, { visual: v3, duration: 100 }]
  assert.equal(frameAt(frames, 50, 2, true), v1)
  assert.equal(frameAt(frames, 250, 2, true), v3)
  assert.equal(frameAt(frames, 350, 2, true), v3, 'odd pass plays backwards with alternate=true')
  assert.equal(frameAt(frames, 550, 2, true), v1, 'end of reverse pass returns to first frame')

  const skin = {
    default: {
      s_info: {
        ss_1: {
          10: { s_5: { 1: 1, 2: 2, 5: 3 } },
          20: { s_5: { 3: 4 } },
        },
        ss_2: {
          1: { a1: { b: { t: 5, count: 1, clear: true }, duration: 200, from: 0, to: 180 } },
          2: { a1: { b: { t: 4, count: 1, clear: true }, duration: 150, from_p: [80, 80], to_p: [100, 100] } },
          3: { a1: { b: { t: 0, count: 1, clear: true }, duration: 180, from: 255, to: 128 } },
          4: { af2: { b: { c: 2, count: 2, back: true }, file: 'underlay.png', l: 0, d: 200 } },
        },
      },
      port_layout: {
        b: {
          defaultGlobal: { board: { size: [500, 300], b: { base_pa: 20 } } },
          t9Pinyin: { board: {}, keys: [{ id: '1', rect: [[40, 40], [80, 60]], b: { asi: 10 }, values: [4, 'a'] }] },
        },
      },
    },
  }
  const board = new PalmBoard(skin, 'default', 'port', 't9Pinyin')
  const pngBytes = solidPng(16, 16, 255, 0, 0)
  const motion = await PalmMotion.load(skin, 'default', 'port', board, {
    bytes: (file) => file === 'underlay.png' ? pngBytes : undefined,
    paint: async () => undefined,
  })
  const effects = motion.effects(board.keys())
  assert.ok(effects?.releaseDuration && effects?.release, 's_5["2"] wires release')
  assert.ok(effects?.holdDuration && effects?.hold, 's_5["5"] wires hold')
  assert.equal(effects.pressDuration('KEY1', 1), 200)
  assert.equal(effects.releaseDuration('KEY1', 1), 150)
  assert.equal(effects.holdDuration('KEY1', 1), 180)
  // 3D rotation at 90° foreshortens X near 0.05
  assert.ok(effects.press('KEY1', 100, 1).back.scale[0] <= 0.06, '3D rotation foreshortens X at 90 degrees')
  assert.ok(Math.abs(effects.release('KEY1', 75, 1).back.scale[0] - 0.9) < 1e-6)
  assert.ok(Math.abs(effects.hold('KEY1', 90, 1).back.opacity - (191.5 / 255)) < 1e-3)
  assert.equal(effects.panel(50)[0].underlay, true, 'af2 with l=0 renders as underlay')

  // palmPreviewClip also supports a1 type=5 (3D rotation)
  const clip3d = palmPreviewClip(skin.default.s_info.ss_2, '1')
  assert.equal(clip3d.tracks.length, 1)
  assert.equal(clip3d.lanes[0].label, '3D 旋转')
})

test('SXI PalmMotion and palmSpecialNativePreview render live a11, a12, a13, and a14 effects', async () => {
  const skin = {
    default: {
      s_info: {
        ss_1: {
          101: { s_5: { 3: 12 } },
          102: { s_5: { 3: 13 } },
          103: { s_5: { 3: 14 } },
          104: { s_5: { 1: 11 } },
        },
        ss_2: {
          11: { a11: { b: { c: 11, count: 1, clear: true }, duration: 1000, g: 980, v: [120, -200], a_vel: 180, file: 'ball.png', l: 0, collision_rect: [[0, 0], [1, 1]] } },
          12: { a12: { b: { c: 12 }, fill: 0.4, body_alpha: 0.8, l: 0, floaters: [{ file: 'duck.png', mode: 1, swim_range: [0.1, 0.9] }] } },
          13: { a13: { b: { c: 13 }, count: 5, waveDelayMs: 60, jumpDurationMs: 500, jumpHeightRatio: 0.4, l: 1 } },
          14: { a14: { b: { c: 14 }, typingWindowMs: 1000, crazyThreshold: 3, stopToBrakeDelayMs: 600, brakeDurationMs: 400, fallingCount: 4 } },
        },
      },
      port_layout: {
        b: {
          defaultGlobal: { board: { size: [500, 300], b: { base_pa: 101 } } },
          t9Pinyin: { board: {}, keys: [{ id: '1', rect: [[40, 40], [80, 60]], b: { asi: 104 }, values: [4, 'a'] }] },
        },
      },
    },
  }
  const board = new PalmBoard(skin, 'default', 'port', 't9Pinyin')
  const motion = await PalmMotion.load(skin, 'default', 'port', board, { bytes: () => undefined, paint: async () => undefined })
  const fxWater = motion.effects(board.keys())
  assert.equal(fxWater.pressDuration('KEY1', 1), 1000, 'a11 exposes pressDuration')
  const waterSprites = fxWater.panel(500, { section: 'KEY1', elapsed: 100, seed: 1, now: 500, history: [{ section: 'KEY1', startedAt: 400, seed: 1 }] })
  assert.equal(waterSprites.length, 1)
  assert.equal(waterSprites[0].underlay, true, 'a12 respects l=0 underlay')
  assert.equal(typeof waterSprites[0].paint, 'function')

  // a13 carnival jumps visibly on keypress
  skin.default.port_layout.b.defaultGlobal.board.b.base_pa = 102
  const board13 = new PalmBoard(skin, 'default', 'port', 't9Pinyin')
  const motion13 = await PalmMotion.load(skin, 'default', 'port', board13, { bytes: () => undefined, paint: async () => undefined })
  const fx13 = motion13.effects(board13.keys())
  const idleY = fx13.panel(1000)[0].rect.y
  const jumpingY = fx13.panel(1000, { section: 'KEY1', elapsed: 250, seed: 1, now: 1000, history: [{ section: 'KEY1', startedAt: 750, seed: 1 }] })[0].rect.y
  assert.ok(jumpingY < idleY, `a13 character should jump upward on press (idleY=${idleY}, jumpingY=${jumpingY})`)

  // a14 space rabbit responds to typing cadence
  skin.default.port_layout.b.defaultGlobal.board.b.base_pa = 103
  const board14 = new PalmBoard(skin, 'default', 'port', 't9Pinyin')
  const motion14 = await PalmMotion.load(skin, 'default', 'port', board14, { bytes: () => undefined, paint: async () => undefined })
  const fx14 = motion14.effects(board14.keys())
  const rabbitSprites = fx14.panel(1200, {
    section: 'KEY1',
    elapsed: 100,
    seed: 1,
    now: 1200,
    history: [
      { section: 'KEY1', startedAt: 900, seed: 1 },
      { section: 'KEY1', startedAt: 1000, seed: 2 },
      { section: 'KEY1', startedAt: 1100, seed: 3 },
    ],
  })
  assert.ok(rabbitSprites.length >= 1)

  // Standalone native previews work for all three special families
  for (const id of ['12', '13', '14']) {
    const preview = await palmSpecialNativePreview(skin.default.s_info.ss_2[id])
    assert.ok(preview && preview.duration > 0 && preview.panel, `palmSpecialNativePreview builds scene for ${id}`)
    assert.ok(preview.effects.panel(1600).length > 0, `palmSpecialNativePreview produces sprites for ${id}`)
  }
})
