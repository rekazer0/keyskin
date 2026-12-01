import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IniDocument } from '../src/ini.ts'
import { previewItems, visiblePreviewItems } from '../src/preview-items.ts'

test('3D preserves authored S0 sections but keeps state-only aliases grouped', () => {
  const keys = previewItems(IniDocument.parse(`
[KEY1]
VIEW_RECT=0,0,10,10
CENTER=q
STAT_STYLE=S0_1
[KEY2]
VIEW_RECT=0,0,10,10
CENTER=q
[KEY3]
VIEW_RECT=10,0,10,10
CENTER=w
STAT_STYLE=S27_1
[KEY4]
VIEW_RECT=10,0,10,10
CENTER=w`))
  assert.deepEqual(visiblePreviewItems(keys, 27).map(({ sections }) => sections), [['KEY1', 'KEY2'], ['KEY3', 'KEY4']])
  assert.deepEqual(visiblePreviewItems(keys, 27, true).map(({ sections }) => sections), [['KEY1'], ['KEY2'], ['KEY3', 'KEY4']])
})
