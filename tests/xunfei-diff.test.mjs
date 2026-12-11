import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareScreenshots } from '../src/xunfei/xunfei-diff.ts'
import { XunfeiCanvasPreview } from '../src/xunfei/xunfei-preview.ts'
import { decodeGifRgbaFrames, encodeAnimatedGif } from '../src/gif-encode.ts'
import { bdaAnimationBindingsForKey } from '../src/preview-animation.ts'

function imageData(width, height, fill) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = fill(x, y)
      const o = (y * width + x) * 4
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a
    }
  }
  return { width, height, data }
}

test('xunfei-diff computes multi-channel RGB SSIM and does not wrap floodFill across row boundaries', () => {
  // Identical Red channel, completely different Green & Blue channels -> SSIM must drop below 1
  const green = imageData(24, 24, () => [128, 240, 20, 255])
  const blue = imageData(24, 24, () => [128, 20, 240, 255])
  const colorDiff = compareScreenshots(green, blue)
  assert.ok(colorDiff.ssim < 0.85, `Expected RGB SSIM < 0.85, got ${colorDiff.ssim}`)

  // Two separate 10×10 diff blocks at right edge of row y=0..9 and left edge of row y=10..19 must stay 2 hotspots
  const width = 40
  const height = 24
  const expected = imageData(width, height, () => [0, 0, 0, 255])
  const actual = imageData(width, height, (x, y) => {
    const rightBlock = x >= width - 10 && y >= 0 && y < 10
    const leftBlock = x >= 0 && x < 10 && y >= 10 && y < 20
    return rightBlock || leftBlock ? [255, 255, 255, 255] : [0, 0, 0, 255]
  })
  const wrapped = compareScreenshots(expected, actual)
  assert.equal(wrapped.hotspots.length, 2, `Expected 2 separate hotspots without row wrap, got ${wrapped.hotspots.length}`)
})

test('XunfeiCanvasPreview uses 1080x1920 portrait, 1920x1080 landscape, and disabled color state', async () => {
  const fills = []
  const fakeCtx = {
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    fillRect() { fills.push(this.fillStyle) },
    fillText() { fills.push(`text:${this.fillStyle}`) },
    getImageData(_x, _y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) } },
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
  }
  class FakeOffscreenCanvas {
    width = 0
    height = 0
    getContext() { return fakeCtx }
  }
  const prevOffscreen = globalThis.OffscreenCanvas
  const prevHtmlCanvas = globalThis.HTMLCanvasElement
  globalThis.OffscreenCanvas = FakeOffscreenCanvas
  globalThis.HTMLCanvasElement = class FakeHtmlCanvas {}
  try {
    const canvas = new FakeOffscreenCanvas()
    const config = {
      offset: { sections: new Map([['KEY_1', new Map([['x', '10'], ['y', '20'], ['w', '80'], ['h', '60'], ['style', 'STYLE_1'], ['label', 'A']])]]) },
      style: { sections: new Map([['STYLE_1', new Map([['NM_Color', '#FF112233'], ['PS_Color', '#FF445566'], ['DS_Color', '#FF778899'], ['F_Size', '20']])]]) },
      image: { sections: new Map() },
      resources: new Map(),
    }
    const preview = new XunfeiCanvasPreview(config, canvas)
    const port = await preview.renderPortrait()
    assert.deepEqual([port.width, port.height], [1080, 1920])
    const land = await preview.renderLandscape()
    assert.deepEqual([land.width, land.height], [1920, 1080])
    fills.length = 0
    await preview.renderKeyState('KEY_1', 'disabled')
    assert.ok(fills.includes('text:#778899FF'), `Expected disabled color #778899FF, got ${fills}`)
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen
    globalThis.HTMLCanvasElement = prevHtmlCanvas
  }
})

test('GIF codec handles corrupt bytes gracefully and clamps huge frame delays to 65535 cs', () => {
  assert.deepEqual(decodeGifRgbaFrames(new Uint8Array([1, 2, 3, 4])), [])
  assert.deepEqual(decodeGifRgbaFrames(new TextEncoder().encode('GIF89a\x02\x00\x02\x00\x80')), [])
  const frame = { width: 2, height: 2, data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]) }
  const gif = encodeAnimatedGif([
    { image: frame, delayMs: 9_000_000 },
    { image: frame, delayMs: 100 },
    { image: frame, delayMs: 100 },
  ])
  const decoded = decodeGifRgbaFrames(gif)
  assert.deepEqual(decoded.map((f) => f.delayMs), [655350, 100, 100])
})

test('BDA preview MAIN_KEY classification matches digits 0-9 and apostrophe consistently', () => {
  const anim = {
    targets: ['MAIN_KEY', 'FUNCTION_KEY'],
    sequences: new Map(),
    bindings: new Map(),
    effects: new Map(),
    targetBindings: new Map([
      ['MAIN_KEY', [{ kind: 'alpha', key: 'main', scope: 1, event: 1, isolated: false }]],
      ['FUNCTION_KEY', [{ kind: 'alpha', key: 'fn', scope: 1, event: 1, isolated: false }]],
    ]),
  }
  const makeItem = (center) => ({ section: 'KEY1', center, down: '' })
  assert.equal(bdaAnimationBindingsForKey(anim, makeItem('5'))[0]?.key, 'main')
  assert.equal(bdaAnimationBindingsForKey(anim, makeItem("'"))[0]?.key, 'main')
  assert.equal(bdaAnimationBindingsForKey(anim, makeItem('F36'))[0]?.key, 'fn')
})
