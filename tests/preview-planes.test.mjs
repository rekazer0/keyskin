import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IniDocument } from '../src/ini.ts'
import { previewDrawOrder, previewHitItem, previewItems, visiblePreviewItems } from '../src/preview-items.ts'

test('S0 keys are independent slices and ordinary state aliases in the same position stay grouped', () => {
  const keys = previewItems(IniDocument.parse(`
[KEY10]
VIEW_RECT=0,0,10,10
TOUCH_RECT=0,0,0,0
CENTER=q
STAT_STYLE=S0
[KEY1]
VIEW_RECT=0,0,10,10
CENTER=q
STAT_STYLE=S0_1
[KEY2]
VIEW_RECT=0,0,10,10
CENTER=q
STAT_STYLE=S27_1
[KEY3]
VIEW_RECT=0,0,10,10
CENTER=q`))
  const visible = visiblePreviewItems(keys, 27, true)
  assert.deepEqual(visible.map(({ sections }) => sections), [['KEY10'], ['KEY1'], ['KEY2'], ['KEY3']])
  assert.deepEqual(previewDrawOrder(visible, 20, 10, undefined, true).map(({ section }) => section), ['KEY3', 'KEY10', 'KEY2', 'KEY1'])
  assert.equal(previewHitItem(keys, { x: 5, y: 5 }, 'edit', 20, 10, 27, true).section, 'KEY1')
  assert.equal(previewHitItem(keys, { x: 5, y: 5 }, 'preview', 20, 10, 27, true).section, 'KEY1')
})

test('BDS draws ordinary keys first and places STAT_STYLE keys on top in reverse numerical order', () => {
  const keys = previewItems(IniDocument.parse(`
[KEY1]
VIEW_RECT=0,0,10,10
CENTER=q
[KEY2]
VIEW_RECT=0,0,20,10
STAT_STYLE=S0
BACK_STYLE=2
[KEY3]
VIEW_RECT=0,0,20,10
FORE_STYLE=3
[KEY4]
VIEW_RECT=0,0,20,10
BACK_STYLE=4
[KEY5]
VIEW_RECT=0,0,20,10
BACK_STYLE=5
CENTER=F38
[KEY10]
VIEW_RECT=0,0,10,10
STAT_STYLE=S27_1|S0
BACK_STYLE=10`))
  const order = top => previewDrawOrder(keys, 20, 10, top, true).map(key => key.section)
  assert.deepEqual(order(), ['KEY1', 'KEY3', 'KEY4', 'KEY5', 'KEY10', 'KEY2'])
  assert.deepEqual(order('KEY3'), ['KEY1', 'KEY4', 'KEY5', 'KEY10', 'KEY2', 'KEY3'])
})
