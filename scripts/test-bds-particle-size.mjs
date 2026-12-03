import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'
import { encodePng } from '../src/ssf/ssf-png.ts'

const files = unzipSync(bdsFixture())
const cssPath = 'light/res/default.css'
const layoutPath = 'light/port/py_26.ini'
files[cssPath] = strToU8(`${strFromU8(files[cssPath])}
[STYLE351]
SHOW_ANIM=25
[STYLE383]
NM_IMG=stars,1
`)
files[layoutPath] = strToU8(strFromU8(files[layoutPath]).replace('KEY_NUM=2', 'KEY_NUM=2\nANIM_STYLE=351'))
files['light/res/anim.ini'] = strToU8('[ANIM25]\nCATEGORY=3\nPARTICLE_IMAGE=383\nTOTAL_NUMBER=30\nBIRTH_RATE=20\nLIFE=5000,5000\nEMIT_REGION=0,0,1,1\nINIT_SCALE=0.5,0.5')
files['light/res/stars.til'] = strToU8('[IMG1]\nSOURCE_RECT=0,0,24,20\n')
files['light/res/stars.png'] = encodePng({ width: 24, height: 20, data: new Uint8Array(24 * 20 * 4).fill(255) })

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'particle-size.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.evaluate(async () => {
    const { selectFile } = await import('/src/app/navigation.ts')
    selectFile('light/skin/port/py_26.ini')
  })

  const sampleParticle = () => page.evaluate(async () => {
    const { preview } = await import('/src/app/canvas-interaction.ts')
    const sprite = await preview.resolveVisual('383', false)
    const context = preview.canvas.getContext('2d')
    const drawImage = context.drawImage
    let draw
    context.drawImage = function (image, ...args) {
      if (sprite?.image && image === sprite.image) {
        const transform = this.getTransform()
        draw = {
          source: args.slice(0, 4),
          size: [args[6] * transform.a / this.canvas.width, args[7] * transform.d / this.canvas.height],
        }
      }
      return drawImage.call(this, image, ...args)
    }
    try {
      await preview.whenDrawn()
      return { draw, panelWidth: preview.panelWidth, surfaceHeight: preview.surfaceHeight, cssWidth: preview.canvas.getBoundingClientRect().width }
    } finally { context.drawImage = drawImage }
  })
  const fitted = await sampleParticle()
  await page.locator('#preview-zoom-out').click()
  const zoomed = await sampleParticle()
  assert.ok(zoomed.cssWidth < fitted.cssWidth, 'canvas zoom changes the displayed width')
  for (const { draw, panelWidth, surfaceHeight } of [fitted, zoomed]) {
    assert.ok(draw, 'panel SHOW_ANIM draws particles without pressing a key')
    assert.deepEqual(draw.source, [0, 0, 24, 20], 'the atlas crop stays the same')
    assert.ok(Math.abs(draw.size[0] * panelWidth - 6) < 0.001, 'bitmap width is 24 × INIT_SCALE × BDS factor')
    assert.ok(Math.abs(draw.size[1] * surfaceHeight - 5) < 0.001, 'bitmap height uses the same factor')
  }

  await page.locator('[data-workspace-page="animation"]').click()
  await page.locator('#animation-library [data-animation-mode="particle"]').click()
  await page.locator('#animation-library [data-animation-id="ANIM25"]').click()
  const stage = page.locator('#animation-stage .ui-animation-player')
  await stage.locator('.ui-animation-transport button:enabled').first().waitFor()
  const stageParticle = await stage.evaluate(player => {
    const context = player.querySelector('canvas').getContext('2d')
    const slider = player.querySelector('input[type="range"]')
    const drawImage = context.drawImage
    let size
    context.drawImage = function (image, ...args) {
      if (args[2] === 24 && args[3] === 20) size = args.slice(6, 8)
      return drawImage.call(this, image, ...args)
    }
    try {
      slider.value = '150'
      slider.dispatchEvent(new Event('input', { bubbles: true }))
      return size
    } finally { context.drawImage = drawImage }
  })
  assert.ok(stageParticle, 'the animation stage draws the same sprite')
  assert.ok(Math.abs(stageParticle[0] * 108 / 64 - 6) < 0.001, 'the stage uses the same bitmap scale')
  assert.ok(Math.abs(stageParticle[1] * 108 / 64 - 5) < 0.001)
  assert.deepEqual(errors, [])
  console.log('BDS particle size: keyboard at two zoom levels and animation stage')
} finally {
  await browser.close()
  await server.close()
}
