import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'

const files = unzipSync(bdsFixture())
const cand = 'light/port/cand1.cnd'
const css = 'light/res/default.css'
files[cand] = strToU8(`${strFromU8(files[cand])}\n[ICON2]\nKEY=F14\nBACK_STYLE=7\nANCHOR_TYPE=5\nPOS=-374,-46\nSIZE=749,92\n`)
files[css] = strToU8(`${strFromU8(files[css])}\n[STYLE7]\nNM_IMG=toolbar,1\n`)
files['light/res/toolbar.til'] = strToU8('[IMG1]\nSOURCE_RECT=1,1,1,1\n')
files['light/res/toolbar.png'] = encodePng({ width: 3, height: 2, data: Uint8Array.of(
  0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
  0, 0, 0, 255, 0, 0, 0,   0, 0, 0, 0, 255,
) })

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41929, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 430, height: 820 } })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'candidate-atlas.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
  await page.waitForFunction(() => document.getElementById('toolbar-strip').dataset.path?.endsWith('/cand1.cnd'))
  const result = await page.evaluate(async () => {
    const { toolbarPreview } = await import('/src/app/canvas-interaction.ts')
    await toolbarPreview.whenDrawn()
    const { canvas, panelWidth, panelHeight } = toolbarPreview
    const { rect } = toolbarPreview.keys.find(key => key.center === 'F14')
    const ctx = canvas.getContext('2d')
    const sample = (x, y) => ctx.getImageData(x * canvas.width / panelWidth, y * canvas.height / panelHeight, 1, 1).data[3]
    return {
      alpha: sample(rect.x + rect.width * 0.1, rect.y + rect.height * 0.2),
      smoothing: ctx.imageSmoothingEnabled,
    }
  })
  assert.equal(result.alpha, 0, 'a stretched transparent F14 tile must not sample its opaque neighbors')
  assert.equal(result.smoothing, true, 'the next image still uses smoothing')
  console.log('candidate toolbar atlas sampling: ok')
} finally {
  await browser.close()
  await server.close()
}
