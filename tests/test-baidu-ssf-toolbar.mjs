import { startConversion, openConversionSkin, downloadConversion } from './helpers/conversion.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { SkinArchive } from '../src/skin.ts'
import { SsfPackage } from '../src/ssf/ssf-package.ts'
import { convertSsfToBaidu } from '../src/ssf/ssf-to-baidu.ts'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { solid, ssfFixture } from '../tests/helpers/ssf-fixture.mjs'

const files = unzipSync(ssfFixture())
for (const status of ['status1', 'status2']) {
  files[`1080/${status}/ime_function_voice.png`] = encodePng(solid(48, 54, [180, status === 'status1' ? 30 : 90, 210]))
}
// Avoid key-sound transcoding in this toolbar-only browser regression.
files['default/sound_android.ini'] = strToU8('')
const template = SkinArchive.open(new Uint8Array(readFileSync(new URL('../public/sogou-template.bds', import.meta.url))))
const source = process.env.BAIDU_SSF_SAMPLE
  ? SkinArchive.open(new Uint8Array(readFileSync(process.env.BAIDU_SSF_SAMPLE)))
  : convertSsfToBaidu(await SsfPackage.open(zipSync(files)), template).archive
const server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { host: '127.0.0.1', port: 41812, strictPort: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true, bypassCSP: true })
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const toolbar = async (theme) => {
  if (await page.locator("#theme").inputValue() !== theme) await page.locator('[data-mobile-choice="theme"]').click()
  return page.evaluate(async () => {
    const { toolbarPreview } = await import('/src/app/canvas-interaction.ts')
    await toolbarPreview.resolver.ready()
    await toolbarPreview.draw()
    await toolbarPreview.rendered()
    return toolbarPreview.canvas.toDataURL()
  })
}
try {
  await startConversion(page, server)
  for (const format of ['bds', 'bdi']) {
    await openConversionSkin(page, `toolbar.${format}`, await source.platformBytesAsync(format, []))
    const before = { light: await toolbar('light'), dark: await toolbar('dark') }
    const file = await downloadConversion(page, 'ssf')
    const downloaded = readFileSync(await file.path())
    await openConversionSkin(page, 'toolbar.ssf', downloaded)
    for (const theme of ['light', 'dark']) {
      assert.equal(await toolbar(theme), before[theme], `${format} → SSF ${theme}: every toolbar canvas pixel`)
    }
    if (process.env.BAIDU_SSF_SAMPLE) await page.screenshot({ path: `/tmp/bdi-toolbar-fixed-${format}.png` })
  }
  assert.deepEqual(errors, [])
  console.log('BDS/BDI → SSF: menu export, download and reopen preserve every toolbar pixel in light/dark themes')
} finally {
  await browser.close()
  await server.close()
}
