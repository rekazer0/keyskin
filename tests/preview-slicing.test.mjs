import { test } from 'node:test'
import assert from 'node:assert/strict'
import { constrainedCanvasSize, drawNineSliceImage, drawVisual, isNativeAtlasSample, nineSliceRegion } from "../src/preview-draw.ts"

// Model the shared scratch canvas: resizing or clearing wipes it and drawing replaces pixels.
function setup() {
  let width = 0
  let height = 0
  let slices = []
  const clears = []
  const buffer = {
    get width() { return width },
    set width(value) { width = value; slices = [] },
    get height() { return height },
    set height(value) { height = value; slices = [] },
    getContext: () => ({ drawImage: (...args) => slices.push(args), clearRect: (...args) => { clears.push(args); slices = [] } }),
  }
  const frames = []
  const context = {
    drawImage(canvas, ...args) {
      frames.push({ slices: [...slices], args })
    },
  }
  return {
    frames,
    clears,
    draw(image, width, height, nineSlicePixelScale = 1, sample = false) {
      drawNineSliceImage(context, {
        image, source: [10, 20, 106, 151], inner: [52, 64, 2, 17], nineSlicePixelScale,
      }, { x: 13, y: 12, width, height }, () => buffer, sample)
    },
  }
}

test('nine-slice backgrounds remain complete after alternating sizes', () => {
  const { draw, frames, clears } = setup()
  const image = {}
  draw(image, 110, 143)
  draw(image, 160, 400)
  draw(image, 110, 143)
  assert.deepEqual(frames[2], frames[0])
  assert.equal(frames[0].slices.length, 9)
  assert.deepEqual(frames[0].args, [0, 0, 110, 143, 13, 12, 110, 143])
  assert.deepEqual(clears[0], [0, 0, 112, 145], 'the first draw also has a transparent filtering margin')
  assert.deepEqual(clears[2], [0, 0, 162, 402], 'filtering must not sample dirty pixels outside the smaller source crop')
})

test('different bitmap objects and repeated frames keep their own background', () => {
  const { draw, frames } = setup()
  const first = {}
  const second = {}
  draw(first, 110, 143)
  draw(second, 110, 143)
  draw(first, 110, 143)
  for (const [index, image] of [first, second, first].entries()) {
    assert.equal(frames[index].slices.length, 9)
    for (const slice of frames[index].slices) assert.equal(slice[0], image)
  }
})

test('device pixels stretch a narrow band even when source and layout sizes match', () => {
  const { draw, frames } = setup()
  draw({}, 106, 151)
  draw({}, 106, 151, 2)
  const centre = (frame) => frame.slices[4].slice(1)
  assert.deepEqual(centre(frames[0]), [62, 84, 2, 17, 52, 64, 2, 17])
  assert.deepEqual(centre(frames[1]), [62, 84, 2, 17, 52, 64, 108, 168])
  assert.deepEqual(frames[1].args, [0, 0, 212, 302, 13, 12, 106, 151])
})

test('the editing guides use the same fixed borders as the rendered slices', () => {
  const visual = { source: [10, 20, 106, 151], inner: [52, 64, 2, 17], nineSlicePixelScale: 2 }
  assert.deepEqual(nineSliceRegion(visual, { x: 13, y: 12, width: 106, height: 151 }), [26, 32, 54, 84])
  assert.deepEqual(nineSliceRegion(visual, { x: 13, y: 12, width: 10, height: 10 }), [5, 5, 0, 0])
})

test('the canvas uses the stretch sample when device pixels match the atlas slice', () => {
  const visual = { atlasTile: { index: 1, imageName: 'keycap' }, source: [0, 0, 106, 150], nineSlicePixelScale: 2 }
  const frame = { x: 10, y: 20, width: 106, height: 150 }
  const destination = { ...frame, width: 53, height: 75 }
  assert.equal(isNativeAtlasSample(visual, destination, frame), true)
  assert.equal(isNativeAtlasSample(visual, frame, frame), false)
  assert.equal(isNativeAtlasSample(visual, { ...destination, x: 9 }, frame), false)
})

test('the slice sample visibly stretches inside a fixed destination and projects the same guides', () => {
  const { draw, frames } = setup()
  const image = {}
  draw(image, 106, 151)
  draw(image, 106, 151, 1, true)
  assert.deepEqual(frames[0].args, frames[1].args, 'only internal patches get stretched')
  const centre = frames[1].slices[4].slice(5)
  assert.deepEqual(centre, [30, 51, 46, 44])
  const visual = { source: [10, 20, 106, 151], inner: [52, 64, 2, 17] }
  assert.deepEqual(nineSliceRegion(visual, { x: 13, y: 12, width: 106, height: 151 }, true), centre)
})

test('reuses a raster at different positions but not after its pixels change', (t) => {
  let painted = 0
  const previousDocument = globalThis.document
  globalThis.document = { createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({ drawImage: () => painted++, clearRect() {} }),
  }) }
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  })
  const drawn = []
  const context = { drawImage: (buffer, ...args) => drawn.push({ buffer, args }) }
  const visual = { image: {}, source: [10, 20, 106, 151], inner: [52, 64, 2, 17] }
  const destination = { x: 0, y: 0, width: 120, height: 150 }
  drawVisual(context, visual, destination, true)
  drawVisual(context, { ...visual }, { ...destination, x: 140 }, true)
  assert.equal(painted, 9)
  assert.equal(drawn[0].buffer, drawn[1].buffer)
  assert.equal(drawn[1].args[4], 140)
  for (const change of [
    { image: {} }, { source: [4, 8, 106, 151] }, { inner: [12, 64, 2, 17] }, { nineSlicePixelScale: 2 },
  ]) drawVisual(context, { ...visual, ...change }, destination, true)
  drawVisual(context, visual, { ...destination, width: 121 }, true)
  assert.equal(painted, 54)
  assert.equal(new Set(drawn.map(({ buffer }) => buffer)).size, 6)
  drawVisual(context, visual, destination, true, true)
  drawVisual(context, visual, { ...destination, x: 140 }, true, true)
  assert.equal(painted, 63, 'the stretch sample is cached separately from normal rendering')
  assert.notEqual(drawn[0].buffer, drawn[7].buffer)
  assert.equal(drawn[7].buffer, drawn[8].buffer)
})

test('thumbnail backing size stays within its pixel budget', () => {
  assert.deepEqual(constrainedCanvasSize(1206, 2622, 560, 320), { width: 147, height: 320 })
  assert.deepEqual(constrainedCanvasSize(280, 160, 560, 320), { width: 280, height: 160 })
})

test('九宫格插值只采样当前图块，合图后不混入相邻切片颜色', t => {
  const previous = globalThis.document
  const copies = []
  const source = { drawImage: (...args) => copies.push(args) }
  const canvas = { width: 0, height: 0, getContext: () => source }
  globalThis.document = { createElement: () => canvas }
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  const atlas = { width: 1080, height: 720 }
  const { draw, frames } = setup()
  draw(atlas, 106, 151, 1, true)
  assert.deepEqual(copies, [[atlas, 10, 20, 106, 151, 0, 0, 106, 151]])
  assert.equal(source.imageSmoothingEnabled, false)
  assert.deepEqual([canvas.width, canvas.height], [106, 151])
  assert.equal(frames[0].slices.length, 9)
  for (const [image, x, y, w, h] of frames[0].slices) {
    assert.equal(image, canvas)
    assert.ok(x >= 0 && y >= 0 && x + w <= canvas.width && y + h <= canvas.height)
  }
})
