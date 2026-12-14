import test from 'node:test'
import assert from 'node:assert/strict'
import { Preview } from '../src/preview.ts'
import { IniDocument } from '../src/ini.ts'
import { keyAnimationStyles, previewItems } from '../src/preview-items.ts'
import { bdaEffectDuration, bdaTransforms, legacyParticleFrames, parseLegacyAnimation, parseLegacyParticleEmitter } from '../src/preview-animation.ts'
import { playAnimation } from '../src/preview-playback.ts'
import { pointerDown, pointerUp } from '../src/preview-pointer.ts'

const animations = IniDocument.parse('[ANIM1]\nPARTICLE_IMAGE=2\nTOTAL_NUMBER=3\nBIRTH_RATE=1\nLIFE=500,500\n[ANIM2]\nTYPE=3\nFROM=100,100\nTO=80,80\nDURATION=300')
const styles = IniDocument.parse('[STYLE7]\nPRESS_ANIM=1\n[STYLE8]\nSHOW_ANIM=1\n[STYLE9]\nPRESS_ANIM=2')
const layout = IniDocument.parse('[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=q\nBACK_ANIM_STYLE=7\n[KEY2]\nVIEW_RECT=100,0,100,100\nCENTER=w\nBACK_ANIM_STYLE=9')
const keys = previewItems(layout)
const emitter = parseLegacyParticleEmitter(animations, 'ANIM1')

function harness(t) {
  const oldWindow = globalThis.window
  const now = Date.now
  let time = 1000
  let id = 0
  const frames = new Map()
  const timers = new Map()
  globalThis.window = {
    requestAnimationFrame: (fn) => (frames.set(++id, fn), id),
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (fn) => (timers.set(++id, fn), id),
    clearTimeout: (id) => timers.delete(id),
  }
  Date.now = () => time
  t.after(() => { globalThis.window = oldWindow; Date.now = now })
  const preview = Object.assign(Object.create(Preview.prototype), {
    legacyAnimationStates: new Map(), animationPlayback: 0, keys, selected: new Set(),
    mode: 'preview', panelWidth: 200, panelHeight: 100, panelAnimationStyle: '7',
    legacyPanelAnimationStartedAt: 0, draw() {}, fitCanvas() {},
    cancelPointerInteraction() {}, layoutItems: () => keys, scenes: new Map(), builtScenes: new WeakSet(), visualCache: new Map(),
    canvas: { setPointerCapture() {} }, point: () => ({ x: 50, y: 50 }), hit: () => keys[0],
    onSelect() {}, onEvent() {},
  })
  return { preview, frames, timers, advance(ms) {
    time += ms
    const pending = [...frames.values()]
    frames.clear()
    pending.forEach((fn) => fn())
  } }
}

test('particle press begins immediately, observes birth rate and ends after the last particle', () => {
  assert.equal(legacyParticleFrames(emitter, -1, 100, 100).length, 0)
  assert.equal(legacyParticleFrames(emitter, 0, 100, 100).length, 1)
  assert.equal(legacyParticleFrames(emitter, 100, 100, 100).length, 1)
  assert.equal(legacyParticleFrames(emitter, 1000, 100, 100).length, 1)
  assert.equal(legacyParticleFrames(emitter, 2501, 100, 100).length, 0)
})

test('press bindings do not fall back to show; duplicate key styles emit only once', () => {
  assert.equal(parseLegacyAnimation(styles, animations).has('8'), false)
  assert.equal(parseLegacyAnimation(styles, animations, 'SHOW_ANIM').has('8'), true)
  assert.deepEqual(keyAnimationStyles({ ...keys[0], animStyle: '7', foreAnimStyle: '7', foreAnimStyles: ['7', '9'], pressStyle: '7' }), ['7', '9'])
  assert.deepEqual(keyAnimationStyles({ ...keys[0], pressStyle: '7' }, '7'), ['7'])
})

test('loading configuration stays idle; presses play panel and independent keys, replay and expire', async (t) => {
  const { preview, frames, advance } = harness(t)
  preview.setLegacyAnimation(parseLegacyAnimation(styles, animations))
  preview.setPanel('', 200, 100, '7')
  assert.equal(preview.legacyPanelAnimationStartedAt, 0)
  assert.equal(frames.size, 0)
  await playAnimation(preview, keys[0])
  assert.equal(preview.legacyPanelAnimationStartedAt, 0)
  advance(50)
  await playAnimation(preview, keys[1])
  assert.equal(preview.legacyAnimationStates.size, 2)
  advance(50)
  await playAnimation(preview, keys[0])
  assert.equal(preview.legacyAnimationStates.get('KEY1').startedAt, 1100)
  assert.equal(preview.legacyAnimationStates.get('KEY2').startedAt, 1050)
  advance(300)
  assert.equal(preview.legacyAnimationStates.has('KEY2'), true, 'panel particle outlives the key transform')
  advance(2300)
  assert.equal(preview.legacyAnimationStates.size, 0)
  assert.equal(preview.legacyPanelAnimationStartedAt, 0)
  assert.equal(frames.size, 0)
  await playAnimation(preview, keys[0])
  preview.setDocument(layout)
  assert.equal(preview.legacyAnimationStates.size, 0)
  assert.equal(preview.legacyPanelAnimationStartedAt, 0)
  assert.equal(frames.size, 0)
})

test('a key without particle bindings inherits panel particles at its own rectangle', async (t) => {
  const { preview } = harness(t)
  preview.setLegacyAnimation(parseLegacyAnimation(styles, animations))
  const key = { ...keys[1], backAnimStyle: undefined }
  await playAnimation(preview, key)
  assert.equal(preview.legacyPanelAnimationStartedAt, 0)
  assert.equal(preview.legacyAnimationStates.get('KEY2').key, key)
  assert.equal(preview.legacyAnimationStates.get('KEY2').duration, 2500)
  assert.deepEqual(keyAnimationStyles(key, preview.panelAnimationStyle), ['7'])
})

test('mouse edit click and touch tap both trigger animations; right click does not', (t) => {
  const { preview } = harness(t)
  preview.mode = 'edit'
  preview.editTool = 'select'
  const played = []
  preview.playAnimation = (key) => played.push(key.section)
  const event = { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0 }
  pointerDown(preview, event)
  assert.deepEqual(played, ['KEY1'])
  pointerDown(preview, { ...event, button: 2 })
  assert.equal(played.length, 1)
  pointerDown(preview, { ...event, pointerId: 2, pointerType: 'touch' })
  assert.equal(played.length, 1)
  pointerUp(preview, { ...event, pointerId: 2, pointerType: 'touch' })
  assert.deepEqual(played, ['KEY1', 'KEY1'])
})

test('a native scene without press effects paints before selection is committed on release', (t) => {
  const { preview } = harness(t)
  preview.mode = 'edit'
  preview.editTool = 'select'
  preview.drawnScene = { keys: [] }
  preview.scene = async () => preview.drawnScene
  const paints = []
  preview.draw = () => paints.push(preview.keyPressed(keys[0]))
  const event = { button: 0, pointerType: 'mouse', pointerId: 1, clientX: 0, clientY: 0 }
  pointerDown(preview, event)
  assert.deepEqual(paints, [true])
  assert.equal(preview.selected.size, 0)
  pointerUp(preview, event)
  assert.deepEqual([...preview.selected], ['KEY1'])
})

test('clearing an empty toolbar only repaints if its joined selection changes', (t) => {
  const { preview } = harness(t)
  let paints = 0
  preview.draw = () => paints++
  preview.setSelected([], true)
  preview.setSelected([])
  preview.mobileMultiSelect = true
  preview.setSelected([])
  assert.equal(preview.mobileMultiSelect, false)
  assert.equal(paints, 2)
})

test('late image decoding cannot replace a newer press or revive a reset animation', async (t) => {
  const { preview, timers } = harness(t)
  const pending = []
  preview.animation = { targets: [], bindings: new Map(), targetBindings: new Map(), sequences: new Map([['one', { frames: [{ resourceID: 'image', duration: 100 }] }]]) }
  preview.resolver = { resolveResource() {} }
  preview.resolveResource = () => new Promise((resolve) => pending.push(resolve))
  const first = playAnimation(preview, keys[0])
  const second = playAnimation(preview, keys[1])
  pending[1]({ imagePath: 'new' })
  await second
  pending[0]({ imagePath: 'old' })
  await first
  assert.equal(preview.animationVisual.key.section, 'KEY2')
  assert.equal(preview.animationVisual.visual.imagePath, 'new')
  assert.equal(timers.size, 1)
  const third = playAnimation(preview, keys[0])
  preview.setAnimation(undefined)
  pending[2]({ imagePath: 'stale' })
  await third
  assert.equal(preview.animationVisual, undefined)
  assert.equal(timers.size, 0)
})

test('canvas clicks release paused player particles and play the active TIP binding in edit mode', (t) => {
  const { preview } = harness(t)
  const document = IniDocument.parse(`${layout.toString()}\n[TIP4]\nBACK_ANIM_STYLE=9`)
  document.set('KEY1', 'STAT_STYLE', 'S11_4')
  const base = previewItems(document)[0]
  preview.document = document
  preview.skinState = 11
  preview.mode = 'edit'
  preview.editTool = 'select'
  preview.hit = () => base
  preview.playerParticles = { particles: [{ emitter, start: 0, duration: 2500 }], elapsed: 100, key: base }
  let played
  preview.playAnimation = (key) => { played = key }
  pointerDown(preview, { button: 0, pointerType: 'mouse' })
  assert.equal(preview.playerParticles, undefined)
  assert.equal(played.backAnimStyle, '9')
  assert.equal(base.backAnimStyle, '7', 'selection keeps the base item unchanged')
})

test('native layout identity clears old press only when changing boards', (t) => {
  const { preview } = harness(t)
  preview.setDocument(undefined, 'palm-a')
  const press = { section: 'KEY1', startedAt: 1000, seed: 1 }
  preview.nativePress = press
  preview.setNativeItems(() => keys)
  preview.setDocument(undefined, 'palm-a')
  assert.equal(preview.nativePress, press)
  preview.setDocument(undefined, 'palm-b')
  assert.equal(preview.nativePress, undefined)
})

test('a late native scene cannot replace the press on the new board', async (t) => {
  const { preview, frames, advance } = harness(t)
  const raf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = window.requestAnimationFrame
  t.after(() => { if (raf) globalThis.requestAnimationFrame = raf; else delete globalThis.requestAnimationFrame })
  const old = Promise.withResolvers()
  const animated = { effects: { pressDuration: () => 300 } }
  preview.setScene(() => old.promise)
  const stale = playAnimation(preview, keys[0])
  preview.setDocument(undefined, 'new-board')
  preview.setScene(async () => animated)
  await playAnimation(preview, keys[1])
  const current = preview.nativePress
  assert.equal(current.section, 'KEY2')
  old.resolve(animated)
  await stale
  assert.equal(preview.nativePress, current)
  assert.equal(frames.size, 1, 'only the current press ticks')
  advance(300)
  assert.equal(preview.nativePress, undefined)
  assert.equal(frames.size, 0)
})

test('two presses awaiting one scene only sample the most recent key', async (t) => {
  const { preview } = harness(t)
  const scene = Promise.withResolvers()
  preview.setScene(() => scene.promise)
  const presses = keys.map(key => playAnimation(preview, key))
  const sampled = []
  scene.resolve({ effects: { pressDuration(section) { sampled.push(section); return 0 } } })
  await Promise.all(presses)
  assert.deepEqual(sampled, ['KEY2'])
})

test('a quick tap plays the press animation after the native scene loads', async (t) => {
  const { preview } = harness(t)
  const scene = Promise.withResolvers()
  preview.setScene(() => scene.promise)
  const press = playAnimation(preview, keys[0])
  const release = playAnimation(preview, keys[0], 'release')
  const sampled = []
  scene.resolve({ effects: { pressDuration(section) { sampled.push(section); return 0 } } })
  await Promise.all([press, release])
  assert.deepEqual(sampled, ['KEY1'])
})

test('replacing a pending native scene without another press leaves playback idle', async (t) => {
  const { preview, frames } = harness(t)
  const old = Promise.withResolvers()
  preview.setScene(() => old.promise)
  const press = playAnimation(preview, keys[0])
  preview.setScene(async () => ({ keys: [] }))
  old.resolve({ effects: { pressDuration() { assert.fail('retired scene sampled') } } })
  await press
  assert.equal(preview.nativePress, undefined)
  assert.equal(frames.size, 0)
})

test('a panel SHOW_ANIM particle effect keeps playing across refreshes and key presses', async (t) => {
  const { preview, frames, advance } = harness(t)
  const show = parseLegacyAnimation(styles, animations, 'SHOW_ANIM')
  preview.setLegacyAnimation(parseLegacyAnimation(styles, animations))
  preview.setLegacyShowAnimation(show)
  assert.equal(preview.legacyPanelAnimationStartedAt, 0, '面板样式还是按下动画时不自动播放')
  preview.setPanel('', 200, 100, '8')
  assert.equal(preview.legacyPanelAnimationStartedAt, 1000, '面板出现就播放它的显示动画')
  assert.ok(frames.size > 0, '粒子的时间循环在跑')
  advance(120)
  const started = preview.legacyPanelAnimationStartedAt
  preview.setLegacyShowAnimation(parseLegacyAnimation(styles, animations, 'SHOW_ANIM'))
  assert.equal(preview.legacyPanelAnimationStartedAt, started, '预览刷新接着播，粒子不跳回开头')
  await playAnimation(preview, keys[1])
  assert.equal(preview.legacyPanelAnimationStartedAt, started, '按键动画不打断面板显示动画')
  assert.equal(preview.legacyAnimationStates.has('KEY2'), true)
  advance(300)
  assert.equal(preview.legacyAnimationStates.has('KEY2'), false)
  assert.equal(preview.legacyPanelAnimationStartedAt, started, '按键动画结束后面板粒子继续播放')
  preview.setPanel('', 200, 100, '9')
  assert.equal(preview.legacyPanelAnimationStartedAt, 0, '换成没有显示粒子的面板样式就停')
  assert.equal(frames.size, 0)
})

test('re-pressing a key clears its active GIF clip immediately and drops stale slower decodes without cancelling other keys', async (t) => {
  const { preview, frames } = harness(t)
  preview.legacyClipStates = []
  let draws = 0
  preview.draw = () => draws++
  const pending = new Map()
  class ControlledDecoder {
    constructor({ data }) {
      this.id = data[0]
      this.tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 1 } }
    }
    async decode() {
      const gate = Promise.withResolvers()
      pending.set(this.id, gate)
      const label = await gate.promise
      return { image: { label, duration: 200_000, close() {} } }
    }
    close() {}
  }
  for (const [name, value] of Object.entries({
    ImageDecoder: ControlledDecoder,
    createImageBitmap: async (image) => ({ label: image.label, width: 10, height: 10, close() {} }),
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else delete globalThis[name] })
  }

  const clipMap = new Map([
    ['7', { frames: [], particles: [], clips: [{ file: 'slow.gif', delay: 0, repeat: 1 }] }],
    ['9', { frames: [], particles: [], clips: [{ file: 'fast.gif', delay: 0, repeat: 1 }] }],
    ['10', { frames: [], particles: [], clips: [{ file: 'other.gif', delay: 0, repeat: 1 }] }],
  ])
  const bytesByFile = new Map([
    ['slow.gif', Uint8Array.of(1)],
    ['fast.gif', Uint8Array.of(2)],
    ['other.gif', Uint8Array.of(3)],
    ['stale.gif', Uint8Array.of(4)],
  ])
  preview.setLegacyAnimation(clipMap)
  preview.legacyClipResolver = (file) => bytesByFile.get(file)

  // First press on KEY1 starts slow decode, concurrent press on KEY2 starts its own decode.
  await playAnimation(preview, keys[0])
  await playAnimation(preview, { ...keys[1], backAnimStyle: '10' })
  assert.equal(pending.has(1), true)
  assert.equal(pending.has(3), true)

  // Re-press KEY1 with a faster clip before the first decode finishes.
  await playAnimation(preview, { ...keys[0], backAnimStyle: '9' })
  assert.equal(pending.has(2), true)

  // Resolve the newer KEY1 clip and KEY2 clip first, then resolve the stale first KEY1 decode.
  pending.get(2).resolve('newer-key1')
  pending.get(3).resolve('key2')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(
    preview.legacyClipStates.map((state) => [state.key.section, state.frames[0].visual.image.label]),
    [['KEY1', 'newer-key1'], ['KEY2', 'key2']],
  )

  pending.get(1).resolve('stale-key1')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(
    preview.legacyClipStates.map((state) => [state.key.section, state.frames[0].visual.image.label]),
    [['KEY1', 'newer-key1'], ['KEY2', 'key2']],
    'stale slower decode must not overwrite the newer press for KEY1',
  )

  // Re-pressing KEY1 immediately clears KEY1's active GIF even before any new decode completes (or when no clip is bound).
  const drawsBefore = draws
  await playAnimation(preview, { ...keys[0], backAnimStyle: undefined })
  assert.deepEqual(
    preview.legacyClipStates.map((state) => state.key.section),
    ['KEY2'],
    're-pressing KEY1 clears its running GIF immediately while preserving KEY2',
  )
  assert.ok(draws > drawsBefore)

  // Resetting animation invalidates an in-flight clip decode.
  clipMap.set('11', { frames: [], particles: [], clips: [{ file: 'stale.gif', delay: 0, repeat: 1 }] })
  await playAnimation(preview, { ...keys[0], backAnimStyle: '11' })
  assert.equal(pending.has(4), true)
  preview.setLegacyAnimation(undefined)
  assert.equal(preview.legacyClipStates.length, 0)
  assert.equal(frames.size, 0)
  pending.get(4).resolve('revived')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(preview.legacyClipStates.length, 0)
})

test('BDA sequential group animations sum child durations, play in order, and preserve pivot', () => {
  const effects = new Map([
    ['scale:down', { kind: 'scale', key: 'down', repeatCount: 1, repeatMode: 0, delay: 0, removeOnFinish: true, duration: 130, interpolation: 0, from: [[100, 100], [100, 100]], to: [[90, 90], [90, 90]], relative: true, pivot: [50, 50] }],
    ['scale:up', { kind: 'scale', key: 'up', repeatCount: 1, repeatMode: 0, delay: 0, removeOnFinish: true, duration: 130, interpolation: 0, from: [[90, 90], [90, 90]], to: [[100, 100], [100, 100]], relative: true, pivot: [50, 50] }],
    ['group:bounce', { kind: 'group', key: 'bounce', buildMode: 1, repeatCount: 1, repeatMode: 0, removeOnFinish: false, delay: 0, items: [{ kind: 'scale', key: 'down' }, { kind: 'scale', key: 'up' }] }],
  ])
  const animation = {
    targets: ['KEY_Q'],
    sequences: new Map(),
    effects,
    bindings: new Map(),
    targetBindings: new Map([['KEY_Q', [{ kind: 'group', key: 'bounce', scope: 1, event: 1, isolated: false }]]]),
  }
  assert.equal(bdaEffectDuration(effects.get('group:bounce'), animation), 260)
  const start = bdaTransforms(animation, keys[0], 0, 'back')
  const midDown = bdaTransforms(animation, keys[0], 65, 'back')
  const peak = bdaTransforms(animation, keys[0], 130, 'back')
  const midUp = bdaTransforms(animation, keys[0], 195, 'back')
  const end = bdaTransforms(animation, keys[0], 260, 'back')
  assert.deepEqual(start.scale, [1, 1])
  assert.deepEqual(midDown.scale, [0.95, 0.95])
  assert.deepEqual(peak.scale, [0.9, 0.9])
  assert.deepEqual(midUp.scale, [0.95, 0.95])
  assert.deepEqual(end.scale, [1, 1])
  assert.deepEqual(peak.pivot, [0.5, 0.5])

  // removeOnFinish=false holds finished scale across a delayed alpha child and is replaced (not multiplied) by a later scale child
  const holdEffects = new Map([
    ['scale:shrink', { kind: 'scale', key: 'shrink', repeatCount: 1, repeatMode: 0, delay: 0, removeOnFinish: false, duration: 100, interpolation: 0, from: [[100, 100], [100, 100]], to: [[80, 80], [80, 80]], relative: true, pivot: [0, 0] }],
    ['alpha:fade', { kind: 'alpha', key: 'fade', repeatCount: 1, repeatMode: 0, delay: 40, removeOnFinish: false, duration: 100, interpolation: 0, from: [[255, 255], [255, 255]], to: [[0, 0], [0, 0]], relative: false }],
    ['scale:grow', { kind: 'scale', key: 'grow', repeatCount: 1, repeatMode: 0, delay: 0, removeOnFinish: false, duration: 100, interpolation: 0, from: [[80, 80], [80, 80]], to: [[100, 100], [100, 100]], relative: true }],
    ['group:seq', { kind: 'group', key: 'seq', buildMode: 1, repeatCount: 1, repeatMode: 0, removeOnFinish: false, delay: 0, items: [{ kind: 'scale', key: 'shrink' }, { kind: 'alpha', key: 'fade' }, { kind: 'scale', key: 'grow' }] }],
  ])
  const holdAnim = {
    targets: ['KEY_Q'],
    sequences: new Map(),
    effects: holdEffects,
    bindings: new Map(),
    targetBindings: new Map([['KEY_Q', [{ kind: 'group', key: 'seq', scope: 1, event: 1, isolated: false }]]]),
  }
  const duringDelay = bdaTransforms(holdAnim, keys[0], 120, 'back')
  assert.deepEqual(duringDelay.scale, [0.8, 0.8])
  assert.deepEqual(duringDelay.pivot, [0, 0])
  assert.equal(duringDelay.opacity, undefined)
  const duringGrow = bdaTransforms(holdAnim, keys[0], 290, 'back')
  assert.deepEqual(duringGrow.scale, [0.9, 0.9])
  assert.equal(duringGrow.pivot, undefined)
  assert.equal(duringGrow.opacity, 0)
})
