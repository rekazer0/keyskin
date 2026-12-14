import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AiSkinImages, parseHexColor, tintPixels } from '../src/ai-skin-images.ts'

test('tintPixels turns a blue key orange but keeps its white glyph, shading and alpha', () => {
  // blue, darker blue, white glyph, transparent
  const data = new Uint8ClampedArray([0, 120, 255, 255, 0, 80, 200, 255, 255, 255, 255, 255, 0, 0, 255, 0])
  assert.equal(tintPixels(data, parseHexColor('FF7A00')), 2)
  assert.ok(data[0] > data[2] && data[0] > 200, 'first pixel is orange')
  assert.ok(data[4] < data[0], 'darker pixel stays darker')
  assert.deepEqual([...data.slice(8, 16)], [255, 255, 255, 255, 0, 0, 255, 0])
})

test('tintPixels recolors solid black and dark-to-light neutral assets without clipping highlights', () => {
  // Solid black pixel with preserveNeutral=false should actually become target color (not stay #000000).
  const black = new Uint8ClampedArray([0, 0, 0, 255])
  assert.equal(tintPixels(black, parseHexColor('FF6B9D'), false), 1)
  assert.ok(black[0] > 230 && black[1] > 80 && black[2] > 130, `expected pink, got ${[...black]}`)

  // Dark grey with subtle highlight recolored to bright pastel should preserve shading without blowing out to white.
  const dark = new Uint8ClampedArray([30, 30, 30, 255, 70, 70, 70, 255])
  assert.equal(tintPixels(dark, parseHexColor('A8D8FF'), false), 2)
  assert.ok(dark[4] < 250 && dark[5] < 255, 'highlight should not clip completely to white')
  assert.ok(dark[4] > dark[0] && dark[5] > dark[1], 'shading order is preserved')
})

test('parseHexColor accepts AARRGGBB and rejects junk', () => {
  assert.deepEqual(parseHexColor('#80FF7A00'), [255, 122, 0])
  assert.throws(() => parseHexColor('orange'))
})

test('AiSkinImages closes decoded ImageBitmaps across view, recolor, recolorMany, paint and errors', async (t) => {
  const origCreate = globalThis.createImageBitmap
  const origCanvas = globalThis.OffscreenCanvas
  let opened = 0, closed = 0
  globalThis.createImageBitmap = async () => {
    opened++
    return { width: 4, height: 4, close() { closed++ } }
  }
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height }
    getContext() {
      const data = new Uint8ClampedArray(this.width * this.height * 4)
      for (let i = 0; i < data.length; i += 4) { data[i] = 20; data[i + 1] = 100; data[i + 2] = 220; data[i + 3] = 255 }
      return {
        globalCompositeOperation: 'source-over',
        drawImage() {},
        clearRect() {},
        getImageData: () => ({ data }),
        putImageData() {},
      }
    }
    async convertToBlob() { return new Blob([new Uint8Array([137, 80, 78, 71])]) }
  }
  t.after(() => {
    globalThis.createImageBitmap = origCreate
    globalThis.OffscreenCanvas = origCanvas
  })
  const images = new AiSkinImages([{ path: 'key.png', bytes: new Uint8Array([1, 2, 3]) }])
  await images.view('key.png')
  await images.recolor('key.png', '#FF6600')
  await images.recolorMany('key.png', [{ color: '#00AAFF' }])
  await images.paint('key.png', new Uint8Array([4, 5, 6]))
  await assert.rejects(() => images.view('key.png', 99), /没有切片/)
  assert.equal(opened, 6)
  assert.equal(closed, opened, 'every decoded ImageBitmap is closed')
})
