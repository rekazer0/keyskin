import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { webkit } from 'playwright'
import { createServer } from 'vite'

const demoImages = ['default-android', 'official-android-bds'].map(name =>
  readFileSync(new URL(`../public/templates/${name}.png`, import.meta.url)))
const archives = demoImages.map(image => Buffer.from(zipSync({ 'demo.png': image })).toString('base64'))
const sourceImages = demoImages.map(image => image.toString('base64'))
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41912, strictPort: false, hmr: false } })
await server.listen()
const browser = await webkit.launch()

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  await page.addInitScript(() => localStorage.setItem('keyskin-disclaimer-shown', '1'))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.evaluate(async ({ archives, sourceImages }) => {
    const { recordRecentFile } = await import('/src/app/recent-files.ts')
    const bytes = archives.map(base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0)))
    const previews = sourceImages.map(base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0)))
    window.previewArchive = { version: 0, stamps: 0, reads: 0 }
    window.sourcePreview = { version: 0, enabled: true, stamps: 0, reads: 0, bytes: previews }
    const state = window.previewArchive
    const source = window.sourcePreview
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
      if (command === 'source_preview_stamp') {
        source.stamps++
        if (!source.enabled) return null
        const image = previews[source.version]
        return { relativePath: 'demo.png', size: image.length, modified: 1000 + source.version }
      }
      if (command === 'read_source_preview') {
        source.reads++
        if (!source.enabled) throw new Error('missing source preview')
        return previews[source.version].buffer
      }
      return null
    } }
    document.querySelector('.welcome-recent').removeAttribute('data-platform-hidden')
    recordRecentFile('/fixtures/preview.bds', '预览.bds')
  }, { archives, sourceImages })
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

  // 内置模板项目有关联源码目录时，应优先读取源码目录里的 demo.png，变更时刷新，无 demo 图时回退模板静态图。
  const templatePath = 'template:official-android-bds:demo-refresh-test'
  await page.evaluate(async (path) => {
    const { recordRecentFile } = await import('/src/app/recent-files.ts')
    recordRecentFile(path, '哆啦A梦·云朵口袋', '/fixtures/sources/doraemon', '', '哆啦A梦·云朵口袋')
  }, templatePath)
  const templateHost = page.locator(`#welcome-recent-grid [data-recent="${templatePath}"] [data-recent-preview]`)
  const templateImage = templateHost.locator('img')
  await page.waitForFunction(path => {
    const host = document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview]`)
    return host?.dataset.preview === 'rendered' && host.querySelector('img')?.getAttribute('src')?.startsWith('blob:')
  }, templatePath)
  const firstSourceSrc = await templateImage.getAttribute('src')
  const sourceBaseline = await page.evaluate(() => ({ stamps: window.sourcePreview.stamps, reads: window.sourcePreview.reads }))

  await files.click()
  await page.waitForFunction(stamps => window.sourcePreview.stamps > stamps, sourceBaseline.stamps)
  await page.waitForFunction(path => document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview]`)?.dataset.preview === 'rendered', templatePath)
  assert.equal(await page.evaluate(() => window.sourcePreview.reads), sourceBaseline.reads, 'unchanged source demo.png does not reread preview')
  assert.equal(await templateImage.getAttribute('src'), firstSourceSrc)

  await page.evaluate(() => { window.sourcePreview.version = 1 })
  await files.click()
  await page.waitForFunction(({ path, prevSrc }) => {
    const img = document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview] img`)
    return img?.naturalWidth > 0 && img.getAttribute('src')?.startsWith('blob:') && img.getAttribute('src') !== prevSrc
  }, { path: templatePath, prevSrc: firstSourceSrc })
  assert.equal(await page.evaluate(() => window.sourcePreview.reads), sourceBaseline.reads + 1, 'updated source demo.png rereads and swaps thumbnail')

  await page.evaluate(() => { window.sourcePreview.enabled = false })
  await files.click()
  await page.waitForFunction(path => {
    const img = document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview] img`)
    return img?.naturalWidth > 0 && img.getAttribute('src')?.includes('/templates/official-android-bds.png')
  }, templatePath)

  // 当前打开的模板项目在内存中更新 demo.png 时，即使没有磁盘源码预览也应直接用最新内存 demo 图刷新。
  await page.evaluate(async (path) => {
    const { SkinArchive } = await import('/src/skin.ts')
    const { appState } = await import('/src/app/state.ts')
    const { commitBytes } = await import('/src/app/edit-history.ts')
    const archive = SkinArchive.fromSourceFiles([
      { path: 'Info.txt', data: new TextEncoder().encode('Name=哆啦A梦·云朵口袋\n') },
    ], 'bds')
    appState.archive = archive
    appState.currentTemplatePath = path
    commitBytes('demo.png', undefined, window.sourcePreview.bytes[0])
  }, templatePath)
  await page.waitForFunction(path => {
    const img = document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview] img`)
    return img?.naturalWidth > 0 && img.getAttribute('src')?.startsWith('blob:')
  }, templatePath)
  const firstMemorySrc = await templateImage.getAttribute('src')
  await page.evaluate(async () => {
    const { commitBytes } = await import('/src/app/edit-history.ts')
    commitBytes('demo.png', window.sourcePreview.bytes[0], window.sourcePreview.bytes[1])
  })
  await page.waitForFunction(({ path, prevSrc }) => {
    const img = document.querySelector(`#welcome-recent-grid [data-recent="${path}"] [data-recent-preview] img`)
    return img?.naturalWidth > 0 && img.getAttribute('src')?.startsWith('blob:') && img.getAttribute('src') !== prevSrc
  }, { path: templatePath, prevSrc: firstMemorySrc })

  console.log('PASS recent previews: archive, template source demo.png, fallback, and live in-memory demo.png updates')
} finally {
  await browser.close()
  await server.close()
}
