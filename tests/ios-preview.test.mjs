import { test } from 'node:test'
import assert from 'node:assert/strict'
import { iosCandidateBackground, iosToolbarImageScene } from '../src/ios-preview.ts'
import { hasIosToolbarGeometry, implicitIosToolbarRect, iosToolbarScale } from '../src/ios-toolbar-geometry.ts'
import { IniDocument } from '../src/ini.ts'
import { bdiPinyinListSymbols, previewItems } from '../src/preview-items.ts'

test('iOS point geometry comes from layout declarations, independently of menu artwork', () => {
  assert.equal(hasIosToolbarGeometry(undefined, undefined), false)
  assert.equal(hasIosToolbarGeometry(IniDocument.parse('[CAND]\nVIEW_RECT=0,0,360,50\n'), IniDocument.parse('[ICON1]\nKEY=F14\nSIZE=250,34\n')), false)
  assert.equal(hasIosToolbarGeometry(IniDocument.parse('[LOGO]\nLAYOUT_NAME=logo\n'), undefined), true)
  assert.equal(hasIosToolbarGeometry(undefined, IniDocument.parse('[ICON1]\nFIX_SIZE=50,52\n')), true)
})

test('native iOS toolbar keeps its point height while the keyboard stretches to the phone width', () => {
  const scale = iosToolbarScale(1125, 440)
  assert.ok(Math.abs(124 * scale - 105.681818) < 0.000001)
  assert.equal(124 * scale * 1320 / 1125, 124)
  assert.equal(iosToolbarScale(1125, undefined), 1)
  assert.equal(iosToolbarScale(1125, 0), 1)
})

test('fixed iOS edge artwork fits the visible bar, with its pressed state and authored hit boxes intact', async () => {
  const document = IniDocument.parse('[CAND]\n[ICON1]\nFORE_STYLE=1\nSIZE=229,186\nPOS=0,20\nANCHOR_TYPE=1\nFIX_SIZE=50,52\nKEY=F31\n[ICON2]\nFORE_STYLE=1\nSIZE=229,186\nPOS=-229,0\nANCHOR_TYPE=3\nFIX_SIZE=50,52\nKEY=F8\n[ICON3]\nFORE_STYLE=1\nSIZE=229,186\nPOS=0,-500\nANCHOR_TYPE=1\nFIX_SIZE=50,52\nKEY=F31\n')
  const height = 124 * iosToolbarScale(1125, 440)
  const items = previewItems(document, 1125, height)
  const before = structuredClone(items)
  const normal = { image: {}, source: [0, 0, 136, 110] }
  const pressed = { image: {}, source: [0, 110, 136, 110] }
  const scene = await iosToolbarImageScene({ resolve: async (id, down) => id === '1' ? down ? pressed : normal : undefined }, items, 1125, height, 440)
  assert.deepEqual(scene.keys.map(key => key.section), ['ICON1', 'ICON2'])
  for (const key of scene.keys) {
    const rect = key.layers(false).fore[0].rect
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 1125)
    assert.ok(rect.y >= 0 && rect.y + rect.height <= height)
    assert.ok(Math.abs(rect.width / rect.height - 136 / 110) < 0.000001)
    assert.ok(Math.abs(rect.x + rect.width / 2 - (key.rect.x + key.rect.width / 2)) < 0.000001)
    assert.deepEqual(key.layers(true).fore[0].visual.source, pressed.source)
    assert.deepEqual(key.rect, items.find(item => item.section === key.section).rect)
  }
  assert.deepEqual(items, before)
})

test('native functions centre in the bar and keep their point size despite a short F14 hit box', async () => {
  const document = IniDocument.parse('[CAND]\n[ICON1]\nSIZE=780,58\nPOS=-390,43\nANCHOR_TYPE=2\nKEY=F14\n')
  const image = { image: {}, imagePath: '/logo/function_iphone@3x.png', source: [0, 0, 80, 80] }
  const resolver = { resolve: async () => undefined, resolveToolbarImages: async () => [image, image] }
  const scale = iosToolbarScale(1125, 440)
  const height = 124 * scale
  const scene = await iosToolbarImageScene(resolver, previewItems(document, 1125, height), 1125, height, 440)
  const layers = scene.keys[0].layers(false).fore
  assert.equal(layers.length, 2)
  for (const { rect } of layers) {
    assert.equal(rect.height, 80 * scale)
    assert.equal(rect.y + rect.height / 2, height / 2)
  }
})

test('iOS candidate and panel share one picture, with the candidate style above it', async () => {
  const visuals = { panel: { image: {}, source: [0, 0, 1080, 713] }, candidate: { color: '#654321' }, pressed: { color: '#123456' } }
  const scene = await iosCandidateBackground({ resolve: async (id, down) => id === 'candidate' && down ? visuals.pressed : visuals[id] }, 'panel', 'candidate', 360, 258, 50, 24)
  assert.deepEqual(scene.panelUnderlay, { kind: 'image', visual: visuals.panel, rect: { x: 0, y: -24, width: 360, height: 332 } })
  assert.deepEqual(scene.background, [
    { kind: 'image', visual: visuals.candidate, rect: { x: 0, y: 0, width: 360, height: 50 } },
  ])
  assert.deepEqual(scene.pressedBackground, [{ ...scene.background[0], visual: visuals.pressed }])
  assert.deepEqual(scene.keys, [])
})

test('missing iOS candidate artwork lets the panel picture through', async () => {
  const panel = { image: {}, source: [0, 0, 1080, 713] }
  const scene = await iosCandidateBackground({ resolve: async id => id === 'panel' ? panel : undefined }, 'panel', '', 360, 258, 50, 0)
  assert.deepEqual(scene.background, [])
  assert.deepEqual(scene.panelUnderlay.rect, { x: 0, y: -0, width: 360, height: 308 })
})

test('a solid panel fill stays below the candidate bar', async () => {
  const scene = await iosCandidateBackground({ resolve: async id => id === 'candidate' ? { color: '#000000' } : { color: '#ffffff' } }, 'panel', 'candidate', 360, 258, 50, 0)
  assert.equal(scene.panelUnderlay, undefined, 'solid panel fills stay in the main canvas')
  assert.equal(scene.background.length, 1)
  assert.deepEqual(scene.background[0].rect, { x: 0, y: 0, width: 360, height: 50 })
})

test('fixed nine-key lists render cells without labels and use iOS punctuation only when not authored', () => {
  const layout = IniDocument.parse('[LIST]\nTYPE=0\nLIST_NUM=3\nPOS=3,8\nCELL_SIZE=217,163\nCELL_STYLE=401\n')
  const symbols = bdiPinyinListSymbols('light/skin/port/py_9.ini', layout)
  const defaults = IniDocument.parse(`[LIST]\nNAMES=${symbols}\n`)
  assert.deepEqual(previewItems(layout).slice(1).map(cell => cell.show), ['', '', ''])
  const cells = previewItems(layout, 1271, 652, defaults).slice(1)
  assert.deepEqual(cells.map(cell => [cell.show, cell.backStyle, cell.rect.y]), [['，', '401', 8], ['。', '401', 171], ['？', '401', 334]])
  assert.equal(bdiPinyinListSymbols('symbol.ini', layout), undefined)
  layout.set('LIST', 'VALUES', 'A B C')
  assert.equal(bdiPinyinListSymbols('py_9.ini', layout), undefined)
})

test('implicit iOS toolbar uses the authored edge hit boxes and draws native function artwork', async () => {
  const general = IniDocument.parse('[CAND]\nTYPE=4\n')
  const candidate = IniDocument.parse('[CAND]\nICON_NUM=4\n[ICON1]\nSIZE=201,201\nPOS=0,-59\nANCHOR_TYPE=4\nKEY=F31\n[ICON2]\nSIZE=201,201\nPOS=-201,-59\nANCHOR_TYPE=6\nKEY=F8\n')
  const rect = implicitIosToolbarRect(general, candidate, 1271, 113)
  assert.deepEqual(rect, { x: 201, y: 0, width: 869, height: 113 })
  const image = { image: {}, source: [0, 0, 67, 67] }
  const scene = await iosToolbarImageScene({ resolveToolbarImages: async (_, ids) => {
    assert.deepEqual(ids, ['17', '18', '35'])
    return ids.map(() => image)
  } }, [], 1271, 113, 440, 'currentColor', rect)
  assert.equal(scene.background.length, 3)
  assert.ok(scene.background.every((layer) => layer.visual === image && layer.rect.x > rect.x && layer.rect.x + layer.rect.width < rect.x + rect.width))
  candidate.appendSection('ICON3', [{ key: 'KEY', value: 'F14' }])
  assert.equal(implicitIosToolbarRect(general, candidate, 1271, 113), undefined)
})
