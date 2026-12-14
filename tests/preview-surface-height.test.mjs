import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IniDocument } from '../src/ini.ts'
import { effectivePreviewItem, foregroundOffset, keyAnimationStyles, paddedRect, previewItems, previewSurfaceHeight } from "../src/preview-items.ts"

test('keys below PANEL.SIZE extend the preview surface (Xiaomi bottom bar)', () => {
  const document = IniDocument.parse([
    '[KEY1]', 'VIEW_RECT=187,1,230,135', 'CENTER=a',
    '[KEY50]', 'FORE_STYLE=695', 'VIEW_RECT=101,580,120,120', 'CENTER=F16',
    '[KEY51]', 'FORE_STYLE=696', 'VIEW_RECT=857,579,120,120', 'CENTER=F76',
  ].join('\n'))
  const items = previewItems(document, 1080, 585)
  assert.ok(items.some((item) => item.section === 'KEY50'))
  assert.equal(previewSurfaceHeight(items, 585), 700)
})

test('a layout inside the panel keeps the panel height', () => {
  const document = IniDocument.parse('[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\n')
  assert.equal(previewSurfaceHeight(previewItems(document, 1080, 585), 585), 585)
})

test('CAND VIEW_RECT does not hide ICON geometry; FIX_SIZE uses points', () => {
  const document = IniDocument.parse('[CAND]\nVIEW_RECT=0,0,1125,115\n[ICON1]\nFORE_STYLE=151\nSIZE=130,130\nFIX_SIZE=33,33\nANCHOR_TYPE=1\nPOS=30,0\nKEY=F31\n')
  const [bar, icon] = previewItems(document, 1125, 115)
  assert.equal(bar.editable, false, 'CAND is the background, not another icon')
  assert.equal(icon.editable, true)
  assert.deepEqual(icon.rect, { x: 30, y: 0, width: 130, height: 130 })
  assert.deepEqual(icon.foreRect, { x: 45.5, y: 15.5, width: 99, height: 99 })
})

test('key PADDING (left,top,right,bottom) insets where the key is painted, never below zero', () => {
  const document = IniDocument.parse('[KEY1]\nVIEW_RECT=688,155,250,143\nPADDING=10,20,30,40\nCENTER=a\n[KEY2]\nVIEW_RECT=0,0,250,143\nPADDING=0,230,0,0\nCENTER=b\n')
  const [first, second] = previewItems(document, 1125, 595)
  assert.deepEqual(first.rect, { x: 688, y: 155, width: 250, height: 143 })
  assert.deepEqual(paddedRect(first), { x: 698, y: 175, width: 210, height: 83 })
  assert.equal(paddedRect(second).height, 0)
})

// 按键的 PRESS_STYLE（如 STYLE1822 → PRESS_ANIM 粒子）在真机上按下即播放，和 ANIM_STYLE 系列一起算。
test('a key plays its PRESS_STYLE along with its animation styles', () => {
  const document = IniDocument.parse(['[KEY1]', 'VIEW_RECT=0,0,100,100', 'CENTER=a', 'BACK_ANIM_STYLE=820', 'FORE_ANIM_STYLE=821,822', 'PRESS_STYLE=1822'].join('\n'))
  assert.deepEqual(keyAnimationStyles(previewItems(document, 1080, 585)[0]), ['820', '821', '822', '1822'])
})

test('foreground animation empty slots keep their layer indices, including state overrides', () => {
  const document = IniDocument.parse('[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nFORE_STYLE=1,2,3\nFORE_ANIM_STYLE=,821,\nSTAT_STYLE=S11_4\n[TIP4]\nFORE_ANIM_STYLE=820,,822\n')
  const key = previewItems(document, 1080, 585)[0]
  assert.deepEqual(key.foreAnimStyles, ['0', '821', '0'])
  assert.deepEqual(effectivePreviewItem(document, key, 11).foreAnimStyles, ['820', '0', '822'])
})

test('多层按键、状态替换和工具栏图标保留前景空位及对应偏移', () => {
  const gen = IniDocument.parse('[OFFSET2]\nPOS=9,-6\n')
  const document = IniDocument.parse([
    '[KEY1]', 'VIEW_RECT=0,0,100,100', 'FORE_STYLE=1,,3', 'POS_TYPE=,,2', 'STAT_STYLE=S11_4',
    '[TIP4]', 'FORE_STYLE=,5,6', 'POS_TYPE=,2,', '[ICON1]', 'SIZE=60,50', 'POS=0,0',
    'FORE_STYLE=7,,9', 'POS_TYPE=,,2', 'FORE_OFFSET=1,2;;',
  ].join('\n'))
  const [key, icon] = previewItems(document)
  const tip = effectivePreviewItem(document, key, 11)
  const offsets = item => item.foreStyles.map((_, i) => foregroundOffset(gen, item, i, item.rect))
  assert.deepEqual(key.foreStyles, ['1', '0', '3'])
  assert.deepEqual(offsets(key), [[0, 0], [0, 0], [9, -6]])
  assert.deepEqual(offsets(tip), [[0, 0], [9, -6], [0, 0]])
  assert.deepEqual(offsets(icon), [[1, 2], [0, 0], [9, -6]])
})

test('候选栏继承 gen.ini 的完整区域时，左右工具栏图标不再挤占背景宽度', () => {
  const general = IniDocument.parse('[CAND]\nVIEW_RECT=0,0,1080,120\n')
  const document = IniDocument.parse([
    '[CAND]', '[ICON1]', 'SIZE=150,120', 'POS=0,0', 'ANCHOR_TYPE=1', 'KEY=F31',
    '[ICON2]', 'SIZE=150,120', 'POS=-150,0', 'ANCHOR_TYPE=3', 'KEY=F8',
  ].join('\n'))
  assert.equal(previewItems(document, 1080, 120)[0].rect.width, 780)
  const [bar, left, right] = previewItems(document, 1080, 120, general)
  assert.deepEqual(bar.rect, { x: 0, y: 0, width: 1080, height: 120 })
  assert.equal(left.rect.x, 0)
  assert.equal(right.rect.x, 930)
  document.set('CAND', 'VIEW_RECT', '150,0,780,120')
  assert.deepEqual(previewItems(document, 1080, 120, general)[0].rect, { x: 150, y: 0, width: 780, height: 120 })
})

test('gen.ini 的局部候选栏区域原样用于没有 VIEW_RECT 的 CAND', () => {
  const icons = [
    '[ICON1]', 'SIZE=150,120', 'POS=0,0', 'ANCHOR_TYPE=1', 'KEY=F31',
    '[ICON2]', 'SIZE=150,120', 'POS=-150,0', 'ANCHOR_TYPE=3', 'KEY=F8',
  ]
  const document = () => IniDocument.parse(['[CAND]', ...icons].join('\n'))
  const plain = document()
  assert.deepEqual(previewItems(plain, 1080, 120)[0].rect, { x: 0, y: 0, width: 780, height: 120 })
  assert.deepEqual(previewItems(plain, 1080, 120, IniDocument.parse('[PANEL]\nSIZE=1080,120\n'))[0].rect, { x: 0, y: 0, width: 780, height: 120 })

  const general = IniDocument.parse('[CAND]\nVIEW_RECT=150,0,780,120\n')
  const [bar, left, right] = previewItems(document(), 1080, 120, general)
  assert.deepEqual(bar.rect, { x: 150, y: 0, width: 780, height: 120 })
  assert.deepEqual(left.rect, { x: 0, y: 0, width: 150, height: 120 })
  assert.deepEqual(right.rect, { x: 930, y: 0, width: 150, height: 120 })
  assert.deepEqual(
    previewItems(document(), 1080, 120, IniDocument.parse('[CAND]\nVIEW_RECT=150,30,780,90\n'))[0].rect,
    { x: 150, y: 30, width: 780, height: 90 },
  )

  const own = document()
  own.set('CAND', 'VIEW_RECT', '10,20,400,60')
  assert.deepEqual(previewItems(own, 1080, 120, general)[0].rect, { x: 10, y: 20, width: 400, height: 60 })
})

test('图标自带 VIEW_RECT 时仍画出 gen.ini 的候选栏，其它工具栏段也不被丢掉', () => {
  const general = IniDocument.parse('[CAND]\nVIEW_RECT=150,0,780,120\n')
  const withIconRect = IniDocument.parse([
    '[ICON1]', 'VIEW_RECT=0,0,150,120', 'KEY=F31',
    '[CAND]',
    '[ICON2]', 'VIEW_RECT=930,0,150,120', 'KEY=F8',
  ].join('\n'))
  const items = previewItems(withIconRect, 1080, 120, general)
  const bar = items.find((item) => item.section === 'CAND')
  const left = items.find((item) => item.section === 'ICON1')
  assert.deepEqual(bar.rect, { x: 150, y: 0, width: 780, height: 120 })
  assert.deepEqual(left.rect, { x: 0, y: 0, width: 150, height: 120 })
  assert.deepEqual(items.find((item) => item.section === 'ICON2').rect, { x: 930, y: 0, width: 150, height: 120 })
  assert.ok(items.indexOf(bar) < items.indexOf(left))

  const toolbar = IniDocument.parse([
    '[SWITCH]', 'SIZE=40,40', 'BACK_STYLE=1', 'POS=0,0',
    '[CAND]',
    '[MORE]', 'SIZE=40,40', 'BACK_STYLE=2', 'POS=40,0',
    '[LIST]', 'SIZE=100,40', 'BACK_STYLE=3', 'POS=80,0',
    '[PANEL]', 'SIZE=1080,120', 'BACK_STYLE=4', 'POS=0,0',
    '[ICON1]', 'SIZE=150,120', 'POS=0,0', 'ANCHOR_TYPE=1', 'KEY=F31',
  ].join('\n'))
  assert.deepEqual(
    previewItems(toolbar, 1080, 120, general).map((item) => item.section),
    ['SWITCH', 'CAND', 'MORE', 'LIST', 'PANEL', 'ICON1'],
  )
})

test('键盘面板里的空 [CAND] 不继承 gen.ini 的候选栏矩形，而带 [PANEL] 的工具栏仍保留候选栏', () => {
  const general = IniDocument.parse('[CAND]\nVIEW_RECT=0,0,1080,102\n')
  const py9 = IniDocument.parse([
    '[CAND]', 'BACK_STYLE=1009884',
    '[PANEL]', 'KEY_NUM=1',
    '[KEY2]', 'VIEW_RECT=426,16,230,147', 'CENTER=b',
  ].join('\n'))
  const items = previewItems(py9, 1080, 641, general)
  assert.equal(items.some((item) => item.section === 'CAND'), false)
  assert.equal(items.length, 1)
  assert.equal(items[0].section, 'KEY2')

  const panelToolbar = IniDocument.parse([
    '[PANEL]', 'SIZE=1080,102', 'BACK_STYLE=4',
    '[CAND]',
    '[ICON1]', 'VIEW_RECT=0,0,150,102', 'KEY=F31',
  ].join('\n'))
  const toolbarItems = previewItems(panelToolbar, 1080, 102, general)
  assert.ok(toolbarItems.some((item) => item.section === 'CAND'), '不含按键的工具栏仍应继承 gen.ini 候选栏')

  const emptyKeyboard = IniDocument.parse('[PANEL]\nKEY_NUM=1\n[CAND]\n[KEY1]\nCENTER=a\n')
  assert.equal(previewItems(emptyKeyboard, 1080, 641, general).some((item) => item.section === 'CAND'), false)
})
