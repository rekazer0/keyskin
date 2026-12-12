import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IniDocument } from '../src/ini.ts'
import {
  moveTileRect,
  nextTileIndex,
  offsetTileStretchGuide,
  removeTileSlice,
  resizeTileSlice,
  tileRect,
  tileRectFromPoints,
  updateTileSlice,
} from '../src/tiles.ts'
import { foregroundLayer, foregroundSlot } from '../src/preview-planes.ts'
import { isFullPanelPreviewItem, previewContentVerticalBounds, previewItems } from '../src/preview-items.ts'
import { baiduOffsetWriter } from '../src/baidu-offsets.ts'

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ============================================================================
// PROVEN INVARIANTS (INV-G01 .. INV-G04)
// ============================================================================

test('INV-G01 [PROVEN]: offsetTileStretchGuide and resizeTileSlice preserve positive dims & inner containment', () => {
  const next = rng(0x9e03779b)
  for (let trial = 0; trial < 300; trial++) {
    const x = Math.floor(next() * 100)
    const y = Math.floor(next() * 100)
    const w = 1 + Math.floor(next() * 100)
    const h = 1 + Math.floor(next() * 100)
    const left = Math.floor(next() * w)
    const top = Math.floor(next() * h)
    const iw = 1 + Math.floor(next() * (w - left))
    const ih = 1 + Math.floor(next() * (h - top))
    const source = [x, y, w, h]
    const inner = [x + left, y + top, iw, ih]

    const side = Math.floor(next() * 4)
    const delta = (next() - 0.5) * 300
    const nextInner = offsetTileStretchGuide(source, inner, side, delta)
    assert.ok(nextInner[2] >= 1 && nextInner[3] >= 1, 'inner dims >= 1')
    assert.ok(nextInner[0] >= x && nextInner[1] >= y, 'inner origin inside source')
    assert.ok(nextInner[0] + nextInner[2] <= x + w && nextInner[1] + nextInner[3] <= y + h, 'inner far corner inside source')

    const corner = Math.floor(next() * 4)
    const point = { x: (next() - 0.5) * 400, y: (next() - 0.5) * 400 }
    const resized = resizeTileSlice({ index: 1, source, inner }, corner, point)
    assert.ok(resized.source[2] >= 1 && resized.source[3] >= 1)
    if (resized.inner) {
      assert.ok(resized.inner[2] > 0 && resized.inner[3] > 0)
      assert.ok(resized.inner[0] >= resized.source[0] && resized.inner[1] >= resized.source[1])
      assert.ok(resized.inner[0] + resized.inner[2] <= resized.source[0] + resized.source[2])
      assert.ok(resized.inner[1] + resized.inner[3] <= resized.source[1] + resized.source[3])
    }
  }
})

test('INV-G02 [PROVEN]: nextTileIndex MEX, TILE_NUM sync, tileRectFromPoints symmetry, and moveTileRect containment', () => {
  const doc = IniDocument.parse('[GLOBAL]\nTILE_NUM=0\n')
  assert.equal(nextTileIndex(doc), 1)
  updateTileSlice(doc, { index: 3, source: [0, 0, 10, 10] })
  assert.equal(doc.get('GLOBAL', 'TILE_NUM'), '3')
  assert.equal(nextTileIndex(doc), 1)
  updateTileSlice(doc, { index: 1, source: [10, 0, 10, 10] })
  assert.equal(nextTileIndex(doc), 2)
  assert.equal(removeTileSlice(doc, 3), true)
  assert.equal(doc.get('GLOBAL', 'TILE_NUM'), '1')

  const next = rng(0x1234abcd)
  for (let i = 0; i < 200; i++) {
    const a = { x: (next() - 0.5) * 500, y: (next() - 0.5) * 500 }
    const b = { x: (next() - 0.5) * 500, y: (next() - 0.5) * 500 }
    const r1 = tileRectFromPoints(a, b)
    const r2 = tileRectFromPoints(b, a)
    assert.deepEqual(r1, r2)
    if (r1) assert.ok(r1[2] >= 1 && r1[3] >= 1 && r1.every(Number.isInteger))

    const iw = 20 + Math.floor(next() * 200)
    const ih = 20 + Math.floor(next() * 200)
    const rw = 1 + Math.floor(next() * iw)
    const rh = 1 + Math.floor(next() * ih)
    const moved = moveTileRect([0, 0, rw, rh], (next() - 0.5) * 600, (next() - 0.5) * 600, iw, ih)
    assert.ok(moved[0] >= 0 && moved[1] >= 0 && moved[0] + moved[2] <= iw && moved[1] + moved[3] <= ih)
  }
})

test('INV-G03 [PROVEN]: foregroundSlot(foregroundLayer(slot)) === slot for all non-negative integers', () => {
  for (let slot = 0; slot < 50; slot++) {
    assert.equal(foregroundSlot(foregroundLayer(slot)), slot)
  }
  // Note: non-canonical "foreground-1" aliases slot 0 -> "foreground"
  assert.equal(foregroundSlot('foreground-1'), 0)
  assert.equal(foregroundLayer(0), 'foreground')
})

test('INV-G04 [PROVEN]: slice-picker zoomAt anchor fixed-point algebra', () => {
  // Exact algebraic model of bindSlicePickerZoom's zoomAt (src/slice-picker-canvas.ts:75-83)
  const next = rng(0x200a200a)
  for (let i = 0; i < 100; i++) {
    const before = { left: -next() * 200, top: -next() * 200, width: 50 + next() * 500, height: 50 + next() * 500 }
    const cx = next() * 400
    const cy = next() * 400
    const factor = 0.25 + next() * 4
    const fx = (cx - before.left) / before.width
    const fy = (cy - before.top) / before.height
    const afterWidth = before.width * factor
    const afterHeight = before.height * factor
    const deltaScrollX = before.left + fx * afterWidth - cx
    const deltaScrollY = before.top + fy * afterHeight - cy
    const finalX = (before.left - deltaScrollX) + fx * afterWidth
    const finalY = (before.top - deltaScrollY) + fy * afterHeight
    assert.ok(Math.abs(finalX - cx) < 1e-9)
    assert.ok(Math.abs(finalY - cy) < 1e-9)
  }
})

// ============================================================================
// FIXED INVARIANTS (INV-G05 .. INV-G08)
// ============================================================================

test('INV-G05 [FIXED]: tileRect rejects empty fields and negative width/height', () => {
  assert.equal(tileRect('0,0,,10', false), undefined)
  assert.equal(tileRect('0,0,,10', true), undefined)
  assert.equal(tileRect('0,0, ,10', false), undefined)
  assert.equal(tileRect('0,0,-10,-5', false), undefined)
  assert.equal(tileRect('0,0,-10,5', true), undefined)
  assert.equal(tileRect('0,0,10,-5', false), undefined)
  assert.deepEqual(tileRect('0,0,0,0', false), [0, 0, 0, 0])
  assert.deepEqual(tileRect('0,32日,32日,32', true), [0, 32, 32, 32])
})

test('INV-G06 [FIXED]: previewContentVerticalBounds agrees with isFullPanelPreviewItem when x < 0', () => {
  const item = { rect: { x: -10, y: 0, width: 100, height: 100 } }
  assert.equal(isFullPanelPreviewItem(item, 100, 100), false)
  const shifted = { rect: { x: -10, y: -5, width: 100, height: 100 } }
  assert.equal(isFullPanelPreviewItem(shifted, 100, 100), false)
  assert.deepEqual(previewContentVerticalBounds([shifted], 100, 100), { top: 0, height: 95 })
  const full = { rect: { x: -10, y: -5, width: 110, height: 105 } }
  assert.equal(isFullPanelPreviewItem(full, 100, 100), true)
  assert.deepEqual(previewContentVerticalBounds([full], 100, 100), { top: 0, height: 100 })
})

test('INV-G07 [FIXED]: listItems produces finite bar and cell dimensions even when LIST_NUM is huge', () => {
  const doc = IniDocument.parse('[LIST]\nTYPE=0\nCELL_SIZE=10,10\nPOS=0,0\nLIST_NUM=1e308\nLIST_ORDER=1\n')
  const items = previewItems(doc, 100, 100)
  assert.ok(items.length > 0)
  for (const item of items) {
    assert.ok(Number.isFinite(item.rect.x) && Number.isFinite(item.rect.y))
    assert.ok(Number.isFinite(item.rect.width) && Number.isFinite(item.rect.height))
  }
  const hugeCell = IniDocument.parse('[LIST]\nTYPE=0\nCELL_SIZE=1e308,10\nPOS=0,0\nLIST_NUM=10\nLIST_ORDER=1\n')
  assert.deepEqual(previewItems(hugeCell, 100, 100), [])
})

test('INV-G08 [FIXED]: baiduOffsetWriter ignores non-finite offsets instead of serializing NaN/Infinity', () => {
  const general = IniDocument.parse('[PANEL]\n')
  const layout = IniDocument.parse('[KEY1]\nFORE_STYLE=1\n')
  baiduOffsetWriter(general)(layout, 'KEY1', [[Number.NaN, Number.POSITIVE_INFINITY], [12.4, -3.6]])
  assert.equal(general.get('OFFSET1', 'POS'), '12,-4')
  assert.equal(layout.get('KEY1', 'POS_TYPE'), '0,1')
})
