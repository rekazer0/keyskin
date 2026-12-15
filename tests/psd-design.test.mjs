import assert from 'node:assert/strict'
import test from 'node:test'
import { initializeCanvas, readPsd } from 'ag-psd'
import { encodeDesignPsd, imageAssetLayer } from '../src/psd-design.ts'
import { designPixelBudget, maxProjectPixels } from '../src/raster-budget.ts'

test('PSD assets use compressed storage and preserve full-size RGBA channels', async t => {
  initializeCanvas(() => assert.fail('unexpected canvas allocation'),
    (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }))
  const width = 256, height = 128
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set([20, 70, 105, 128], i)
  data.set([240, 80, 50, 255], data.length - 4)
  const previous = globalThis.document
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  globalThis.document = { createElement: () => {
    const canvas = { getContext: () => ({ canvas, drawImage() {}, getImageData: () => ({ data }) }) }
    return canvas
  } }

  const reserve = designPixelBudget()
  // Simulate a project with room for the compressed channels, but not another RGBA copy.
  reserve(maxProjectPixels - 1024)
  const asset = await imageAssetLayer('original.png', { width, height }, reserve)
  assert.equal(asset.imageData, undefined)
  assert.throws(() => reserve(1024), /容量上限/)
  const bytes = await encodeDesignPsd([], [asset])
  const psd = readPsd(bytes, { useImageData: true })
  const layer = psd.children[0].children[0]
  assert.equal(layer.hidden, true)
  assert.deepEqual([psd.width, psd.height, layer.imageData.width, layer.imageData.height], [width, height, width, height])
  assert.deepEqual(layer.imageData.data, data)
})
