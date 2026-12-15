import test from 'node:test'
import assert from 'node:assert/strict'
import { Preview } from '../src/preview.ts'
import { IniDocument } from '../src/ini.ts'
import { previewItems } from '../src/preview-items.ts'
import { paintPreview } from '../src/preview-paint.ts'
import { parseLegacyAnimation } from '../src/preview-animation.ts'

test('drag frames keep each key background and foreground when press animations reorder keys', async () => {
  const keys = previewItems(IniDocument.parse([
    '[KEY1]', 'VIEW_RECT=0,0,100,100', 'BACK_STYLE=1', 'FORE_STYLE=11',
    '[KEY2]', 'VIEW_RECT=120,0,100,100', 'BACK_STYLE=2', 'FORE_STYLE=12',
    '[KEY3]', 'VIEW_RECT=240,0,100,100', 'BACK_STYLE=3', 'FORE_STYLE=13',
  ].join('\n')))
  const backgrounds = [], foregrounds = []
  const context = {
    setTransform() {}, clearRect() {},
    fillRect(x, y, width, height) { backgrounds.push([x, y, width, height, this.fillStyle]) },
    fillText(text, x, y) { foregrounds.push([x, y, text]) },
  }
  let resolves = 0
  const preview = Object.assign(Object.create(Preview.prototype), {
    keys, drawID: 0, panelWidth: 340, panelHeight: 100, panelTopInset: 0,
    theme: 'light', transparent: true, mode: 'edit', selected: new Set(), draftSections: new Set(),
    legacyAnimationStates: new Map(), legacyClipStates: [], nativePressHistory: [], scenes: new Map(),
    canvas: { width: 340, height: 100, getContext: () => context },
    resolver: {
      resolve: async () => undefined,
      resolveText: () => undefined,
      resolveStyleText: (style) => ({ text: style }),
    },
    resolveVisual: async (style) => { resolves++; return { color: `#00000${style}` } },
    resolveToolbar: async () => [],
  })
  const frame = async () => {
    backgrounds.length = foregrounds.length = 0
    await paintPreview(preview)
    return { backgrounds: [...backgrounds].sort((a, b) => a[0] - b[0]), foregrounds: [...foregrounds].sort((a, b) => a[0] - b[0]) }
  }
  const baseline = await frame()
  const cachedResolves = resolves
  preview.editDrag = { original: new Map([[keys[0].section, { ...keys[0].rect }]]) }
  preview.legacyAnimationStates.set('KEY1', { key: keys[0], startedAt: Date.now(), duration: 1000, motionDuration: 1000 })
  assert.deepEqual(await frame(), baseline, 'clicking an animated key must not swap other keys styles')
  keys[0].rect.x += 10
  const moved = await frame()
  assert.deepEqual(moved.backgrounds.slice(1), baseline.backgrounds.slice(1), 'other backgrounds stay unchanged during movement')
  assert.deepEqual(moved.foregrounds.slice(1), baseline.foregrounds.slice(1), 'other foregrounds stay unchanged during movement')
  assert.equal(moved.backgrounds[0][0], 10)
  assert.equal(moved.foregrounds[0][0], 60)
  preview.legacyAnimationStates.clear()
  assert.deepEqual(await frame(), moved, 'animation expiry restores drawing order without swapping styles')
  assert.equal(resolves, cachedResolves, 'drag frames reuse the resolved visuals')
  preview.editDrag = undefined
  assert.deepEqual(await frame(), moved, 'releasing the pointer keeps the same styles')
})

test('BDS paints mixed foregrounds in slot order in normal and pressed previews', async () => {
  const keys = previewItems(IniDocument.parse([
    '[KEY9]', 'VIEW_RECT=0,0,100,100', 'FORE_STYLE=79,2,0,12,2988,46',
  ].join('\n')))
  const draws = []
  const context = {
    setTransform() {}, clearRect() {},
    drawImage(image) { draws.push(image.name) },
    fillText(text) { draws.push(text) },
  }
  const preview = Object.assign(Object.create(Preview.prototype), {
    keys, drawID: 0, panelWidth: 100, panelHeight: 100, panelTopInset: 0,
    theme: 'light', transparent: true, mode: 'edit', selected: new Set(), draftSections: new Set(),
    legacyAnimationStates: new Map(), legacyClipStates: [], nativePressHistory: [], scenes: new Map(),
    canvas: { width: 100, height: 100, getContext: () => context },
    resolver: {
      androidKeyLayers: true,
      resolve: async () => undefined,
      resolveText: () => undefined,
      resolveStyleText: (style) => ({ 79: { text: 'WXYZ' }, 2: { text: '清空' }, 46: { text: 'r' } })[style],
    },
    resolveVisual: async (style, pressed) => {
      if (style !== '12' && style !== '2988') return undefined
      return { image: { name: pressed ? `pressed-${style}` : style }, source: [0, 0, 40, 40] }
    },
    resolveToolbar: async () => [],
  })

  await paintPreview(preview)
  assert.deepEqual(draws, ['WXYZ', '清空', '12', '2988', 'r'])

  draws.length = 0
  preview.mode = 'preview'
  await paintPreview(preview)
  assert.deepEqual(draws, ['WXYZ', '清空', '12', '2988', 'r'])

  draws.length = 0
  preview.pressPreview = true
  await paintPreview(preview)
  assert.deepEqual(draws, ['WXYZ', '清空', 'pressed-12', 'pressed-2988', 'r'])

  const layers = new Map()
  await paintPreview(preview, { pressed: true, layer(name) {
    if (!layers.has(name)) layers.set(name, {
      drawImage(image) { this.draws.push(image.name) },
      fillText(text) { this.draws.push(text) },
      draws: [],
    })
    return layers.get(name)
  } })
  assert.deepEqual([...layers.values()].flatMap(layer => layer.draws), draws)
})

test('a short foreground fade stays faded while the other layers move and particles finish separately', async (t) => {
  const key = previewItems(IniDocument.parse(
    '[KEY1]\nVIEW_RECT=0,0,100,100\nFORE_STYLE=11,12\nFORE_ANIM_STYLE=21,22\nPRESS_STYLE=23',
  ))[0]
  const styles = IniDocument.parse('[STYLE21]\nPRESS_ANIM=1\n[STYLE22]\nPRESS_ANIM=2\n[STYLE23]\nPRESS_ANIM=3')
  const animations = IniDocument.parse(
    '[ANIM1]\nTYPE=0\nFROM=255\nTO=0\nDURATION=100\n' +
    '[ANIM2]\nTYPE=2\nFROM=0,0\nTO=10,0\nDURATION=400\n' +
    '[ANIM3]\nPARTICLE_IMAGE=9\nTOTAL_NUMBER=1\nBIRTH_RATE=1\nLIFE=800,800',
  )
  const originalWindow = globalThis.window, originalNow = Date.now
  let time = 1000
  Date.now = () => time
  globalThis.window = { requestAnimationFrame() { return 1 } }
  t.after(() => { Date.now = originalNow; globalThis.window = originalWindow })
  const draws = [], savedOpacity = []
  const context = {
    globalAlpha: 1,
    setTransform() {}, clearRect() {}, translate() {}, rotate() {},
    save() { savedOpacity.push(this.globalAlpha) },
    restore() { this.globalAlpha = savedOpacity.pop() },
    drawImage(image) { draws.push([image, this.globalAlpha]) },
  }
  const preview = Object.assign(Object.create(Preview.prototype), {
    keys: [key], drawID: 0, panelWidth: 100, panelHeight: 100, panelTopInset: 0,
    theme: 'light', transparent: true, mode: 'preview', selected: new Set(), draftSections: new Set(),
    legacyAnimationStates: new Map(), legacyClipStates: [], nativePressHistory: [], scenes: new Map(), draw() {},
    legacyAnimation: parseLegacyAnimation(styles, animations),
    canvas: { width: 100, height: 100, getContext: () => context },
    resolveVisual: async (style, pressed) => style && {
      image: pressed ? `pressed-${style}` : style, source: [0, 0, 40, 40],
    },
    resolveResource: async () => ({ image: 'particle', source: [0, 0, 10, 10] }),
    resolveToolbar: async () => [],
  })
  const frame = async (elapsed) => {
    time = 1000 + elapsed
    draws.length = 0
    await paintPreview(preview)
    return [...draws]
  }
  await preview.playAnimation(key)
  const initial = await frame(50)
  assert.ok(initial.find(([image]) => image === 'pressed-11')?.[1] > 0)
  const afterFade = await frame(200)
  assert.equal(afterFade.find(([image]) => image === 'pressed-11')?.[1], 0)
  assert.ok(afterFade.some(([image]) => image === 'pressed-12'))
  const afterMotion = await frame(500)
  assert.deepEqual(afterMotion.slice(0, 2), [['11', 1], ['12', 1]])
  assert.ok(afterMotion.some(([image]) => image === 'particle'))
})

test('Preview.destroy aborts listeners, cancels queued frames, ignores late scenes, and rendered settles cascades', async (t) => {
  const origRaf = globalThis.requestAnimationFrame
  const origCancel = globalThis.cancelAnimationFrame
  const origResizeObserver = globalThis.ResizeObserver
  const origWindow = globalThis.window
  const frames = new Map()
  const cancelled = []
  let nextId = 1
  globalThis.requestAnimationFrame = (cb) => { const id = nextId++; frames.set(id, cb); return id }
  globalThis.cancelAnimationFrame = (id) => { cancelled.push(id); frames.delete(id) }
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  globalThis.window = { clearTimeout() {}, cancelAnimationFrame(id) { cancelled.push(id); frames.delete(id) } }
  t.after(() => {
    globalThis.requestAnimationFrame = origRaf
    globalThis.cancelAnimationFrame = origCancel
    globalThis.ResizeObserver = origResizeObserver
    globalThis.window = origWindow
  })
  const signals = []
  const canvas = {
    dataset: {}, style: {}, width: 100, height: 100,
    addEventListener(_type, _fn, opts) { signals.push(opts?.signal) },
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
  }
  const preview = new Preview(canvas, () => {}, () => {})
  assert.equal(signals.length, 6)
  assert.ok(signals.every(signal => signal && !signal.aborted))

  // Cascaded redraws settle through rendered()
  let renders = 0
  preview.render = async () => {
    renders++
    if (renders < 3) preview.draw()
  }
  preview.draw()
  await preview.rendered()
  assert.equal(renders, 3, 'rendered() drains cascaded redraws')

  // Late scene resolution after destroy() does not schedule another draw
  let resolveScene
  preview.setScene(() => new Promise(resolve => { resolveScene = resolve }))
  preview.sceneForState()
  preview.destroy()
  assert.ok(signals.every(signal => signal.aborted), 'destroy() aborts all 6 canvas listeners')
  const countBefore = renders
  resolveScene(undefined)
  await Promise.resolve()
  for (const cb of [...frames.values()]) cb()
  assert.equal(renders, countBefore)
  await assert.rejects(() => preview.whenDrawn(), /已销毁/)

  // setScene(undefined) clears drawnScene and cancels pending nativeFrame timer
  let clearedTimers = 0
  let scheduledTimers = 0
  globalThis.window.clearTimeout = () => { clearedTimers++ }
  globalThis.window.setTimeout = () => { scheduledTimers++; return 99 }
  const preview2 = new Preview(canvas, () => {}, () => {})
  preview2.drawnScene = { keys: [], effects: { panel: () => [] } }
  preview2.nativeFrame = 42
  preview2.setScene(undefined)
  assert.equal(preview2.drawnScene, undefined)
  assert.equal(preview2.nativeFrame, 0)
  assert.ok(clearedTimers >= 1)
  preview2.destroy()
  assert.equal(preview2.destroyed, true)
  assert.equal(scheduledTimers, 0)
})

test('BDS paints cross-key foreground stickers unclipped with LIST behind keys and higher KEY numbers on top', async () => {
  const keys = previewItems(IniDocument.parse([
    '[LIST]', 'BACK_STYLE=1', 'CELL_SIZE=40,80', 'POS=0,0', 'LIST_NUM=1', 'NAMES=,',
    '[KEY6]', 'VIEW_RECT=50,0,50,50', 'FORE_STYLE=10', 'FORE_OFFSET=30,0',
    '[KEY7]', 'VIEW_RECT=50,50,50,50', 'FORE_STYLE=11', 'FORE_OFFSET=-35,0',
    '[KEY11]', 'VIEW_RECT=100,0,50,50', 'BACK_STYLE=2',
  ].join('\n')), 160, 110, undefined, false, true)
  const draws = []
  let clips = 0
  const context = {
    setTransform() {}, clearRect() {},
    save() {}, restore() {}, beginPath() {}, rect() {},
    clip() { clips++ },
    drawImage(image, _sx, _sy, _sw, _sh, dx, dy, dw, dh) { draws.push({ name: image.name, dx, dy, dw, dh }) },
    measureText: () => ({ width: 10 }),
    fillText() {},
  }
  const preview = Object.assign(Object.create(Preview.prototype), {
    keys, drawID: 0, panelWidth: 160, panelHeight: 110, panelTopInset: 0,
    theme: 'light', transparent: true, mode: 'preview', selected: new Set(), draftSections: new Set(),
    legacyAnimationStates: new Map(), legacyClipStates: [], nativePressHistory: [], scenes: new Map(),
    canvas: { width: 160, height: 110, getContext: () => context },
    resolver: {
      androidKeyLayers: true,
      resolve: async () => undefined,
      resolveText: () => undefined,
      resolveStyleText: () => undefined,
    },
    resolveVisual: async (style) => ({
      1: { image: { name: 'list-bg' }, source: [0, 0, 40, 80] },
      2: { image: { name: 'key11-bg' }, source: [0, 0, 50, 50] },
      10: { image: { name: 'bell-sticker' }, source: [0, 0, 40, 40] },
      11: { image: { name: 'door-sticker' }, source: [0, 0, 40, 40] },
    }[style]),
    resolveToolbar: async () => [],
  })

  await paintPreview(preview)
  assert.equal(clips, 0, 'Android BDS does not clip cross-key foreground stickers to key.rect')
  assert.deepEqual(draws.map(item => item.name), ['list-bg', 'bell-sticker', 'door-sticker', 'key11-bg'])
  const door = draws.find(item => item.name === 'door-sticker')
  assert.ok(door.dx < 40, 'door sticker overflows across LIST boundary without clipping')
})
