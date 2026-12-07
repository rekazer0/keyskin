import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { webkit } from 'playwright'
import { createServer } from 'vite'

const archives = ['default-android', 'official-android-bds'].map(name => Buffer.from(zipSync({
  'demo.png': readFileSync(new URL(`../public/templates/${name}.png`, import.meta.url)),
})).toString('base64'))
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41912, strictPort: false, hmr: false } })
await server.listen()
const browser = await webkit.launch()

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  await page.addInitScript(() => localStorage.setItem('keyskin-disclaimer-shown', '1'))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.evaluate(async (fixtures) => {
    const { recordRecentFile } = await import('/src/app/recent-files.ts')
    const bytes = fixtures.map(base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0)))
    window.previewArchive = { version: 0, stamps: 0, reads: 0 }
    const state = window.previewArchive
    window.__TAURI_INTERNALS__ = { invoke: async command => {
      const archive = bytes[state.version]
      if (command === 'skin_file_stamp') {
        state.stamps++
        await state.stampGate
        return [archive.length, state.version]
      }
      if (command === 'skin_file_size') return archive.length
      if (command === 'read_file') {
        state.reads++
        await state.readGate
        return archive.buffer
      }
      return null
    } }
    document.querySelector('.welcome-recent').removeAttribute('data-platform-hidden')
    recordRecentFile('/fixtures/preview.bds', '预览.bds')
  }, archives)
  const host = page.locator('#welcome-recent-grid [data-recent-preview]')
  const image = host.locator('img')
  const files = page.locator('[data-workspace-page="files"]')
  await host.locator('img').waitFor()
  const originalSrc = await image.getAttribute('src')
  await image.evaluate(node => { window.originalRecentImage = node })
  const baseline = await page.evaluate(() => {
    const state = window.previewArchive
    state.stampGate = new Promise(resolve => { state.releaseStamp = resolve })
    return { stamps: state.stamps, reads: state.reads }
  })

  await files.click()
  await page.waitForFunction(stamps => window.previewArchive.stamps > stamps, baseline.stamps)
  assert.ok(await host.evaluate(node => node.firstElementChild === window.originalRecentImage && node.firstElementChild.naturalWidth > 0),
    'the decoded thumbnail stays visible while the file stamp is pending')
  await page.evaluate(() => window.previewArchive.releaseStamp())
  await page.waitForFunction(() => document.querySelector('#welcome-recent-grid [data-recent-preview]').dataset.preview === 'rendered')
  assert.ok(await image.evaluate(node => node === window.originalRecentImage), 'a matching stamp leaves the preview in place')
  assert.equal(await page.evaluate(() => window.previewArchive.reads), baseline.reads, 'a matching stamp does not reread the archive')

  await page.evaluate(() => {
    const state = window.previewArchive
    state.version = 1
    state.readGate = new Promise(resolve => { state.releaseRead = resolve })
  })
  await files.click()
  await page.waitForFunction(reads => window.previewArchive.reads > reads, baseline.reads)
  assert.ok(await image.evaluate(node => node === window.originalRecentImage && node.naturalWidth > 0),
    'the previous thumbnail stays visible while a changed archive is being read')
  await page.evaluate(() => window.previewArchive.releaseRead())
  await page.waitForFunction(src => {
    const image = document.querySelector('#welcome-recent-grid [data-recent-preview] img')
    return image?.naturalWidth > 0 && image.getAttribute('src') !== src
  }, originalSrc)
  assert.equal(await page.evaluate(() => window.previewArchive.reads), baseline.reads + 1)
  console.log('PASS recent previews: unchanged thumbnail stays in place, changed archive is read once and swaps the decoded image')
} finally {
  await browser.close()
  await server.close()
}
