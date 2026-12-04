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
[STYLE3]
NM_IMG=btn,0
[STYLE351]
SHOW_ANIM=
[STYLE351]
SHOW_ANIM=25
[STYLE383]
NM_IMG=stars,1
[STYLE388]
NM_IMG=btn,0
[STYLE388]
NM_IMG=space,1
[STYLE346]
[STYLE382]
HL_IMG=stars,1
`)
files[layoutPath] = strToU8(strFromU8(files[layoutPath])
  .replace('KEY_NUM=2', 'KEY_NUM=2\nANIM_STYLE=351')
  .replace('FORE_STYLE=3,4', 'FORE_STYLE=388,344,345,346,382')
  .replace('CENTER=q', 'CENTER=F38'))
files['light/res/anim.ini'] = strToU8('[ANIM25]\nCATEGORY=3\nPARTICLE_IMAGE=383\nTOTAL_NUMBER=30\nBIRTH_RATE=20\nLIFE=5000,5000\nEMIT_REGION=0,0,1,1')
for (const name of ['stars', 'space']) {
  files[`light/res/${name}.til`] = strToU8('[IMG1]\nSOURCE_RECT=0,0,12,12\n')
  files[`light/res/${name}.png`] = encodePng({ width: 12, height: 12, data: new Uint8Array(12 * 12 * 4).fill(255) })
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41919, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'legacy-preview.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  const actual = await page.evaluate(async () => {
    const { selectFile } = await import('/src/app/navigation.ts')
    const { preview } = await import('/src/app/canvas-interaction.ts')
    selectFile('light/skin/port/py_26.ini')
    const key = preview.keys.find(key => key.center === 'F38')
    const normal = await preview.resolveVisual(key.foreStyles[0], false)
    const sprite = await preview.resolveVisual('383', false)
    const context = preview.canvas.getContext('2d')
    const drawImage = context.drawImage
    let draws = 0
    context.drawImage = function (image, ...args) {
      if (sprite?.image && image === sprite.image) draws++
      return drawImage.call(this, image, ...args)
    }
    try {
      await preview.whenDrawn()
      return { space: normal?.imagePath, draws }
    } finally { context.drawImage = drawImage }
  })
  assert.match(actual.space, /\/space\.png$/, 'space uses the later BDS definition')
  assert.ok(actual.draws > 0, 'panel SHOW_ANIM draws particles without pressing a key')

  await page.getByRole('button', { name: '编辑模式', exact: true }).click()
  const point = await page.evaluate(async () => {
    const { preview } = await import('/src/app/canvas-interaction.ts')
    const { rect } = preview.keys.find(key => key.center === 'F38')
    const canvas = preview.canvas.getBoundingClientRect()
    return { x: canvas.x + (rect.x + rect.width / 2) / preview.panelWidth * canvas.width,
      y: canvas.y + (rect.y + rect.height / 2) / preview.surfaceHeight * canvas.height }
  })
  await page.mouse.click(point.x, point.y)
  await page.locator('.inspector-rail').getByRole('button', { name: '样式', exact: true }).click()
  const visibleCard = async (id) => {
    const input = page.locator('#quick-inspector .ui-style-ref:visible input:visible')
    const index = (await input.evaluateAll(inputs => inputs.map(input => input.value))).indexOf(id)
    assert.notEqual(index, -1, `style ${id} is retained in the inspector`)
    return input.nth(index).locator('xpath=ancestor::div[contains(@class,"ui-style-ref")]')
  }
  for (const id of ['344', '345']) {
    const missing = await visibleCard(id)
    assert.equal(await missing.getByRole('img', { name: '引用缺失' }).count(), 1)
    assert.equal(await missing.locator('canvas').count(), 0)
  }
  assert.equal(await (await visibleCard('346')).getByRole('img', { name: '空' }).count(), 1)
  assert.equal(await (await visibleCard('382')).getByRole('img', { name: '图片' }).count(), 1)
  assert.deepEqual(errors, [])
  console.log('BDS preview: duplicate space style, automatic particles, missing versus empty styles')
} finally {
  await browser.close()
  await server.close()
}
