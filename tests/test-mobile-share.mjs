import { dismissStartupDisclaimer } from "./helpers/open-editor-template.mjs"
// Exercise the real mobile menu and packaging flow with a gesture-gated Web Share stub.
// The operating-system share sheet and receiving Baidu app still require an iPhone.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'
import { SkinArchive } from '../src/skin.ts'

const root = new URL('..', import.meta.url).pathname
const server = await createServer({ root, logLevel: 'error', server: { hmr: false, host: '127.0.0.1', port: 41871, strictPort: false } })
await server.listen()
let browser
try {
  browser = await (process.env.BROWSER === 'webkit' ? webkit : chromium).launch()
  const source = SkinArchive.open(readFileSync(`${root}/public/default-template.bds`), 'bds').toBytes('bdi')
  for (const activation of ['missing', 'active']) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, bypassCSP: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Version/16.0 Mobile Safari/604.1',
    })
    try {
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript((activation) => {
        Object.defineProperty(navigator, 'userActivation', { value: activation === 'missing' ? undefined : { isActive: true } })
        globalThis.shareCalls = []
        globalThis.shareOutcome = 'success'
        let inClick = false
        document.addEventListener('click', () => {
          inClick = true
          setTimeout(() => { inClick = false }, 0)
        }, true)
        Object.defineProperty(navigator, 'canShare', { value: () => true })
        Object.defineProperty(navigator, 'share', { configurable: true, value: (data) => {
          if (!inClick) return Promise.reject(new DOMException('A fresh tap is required', 'NotAllowedError'))
          globalThis.shareCalls.push(data.files[0])
          return globalThis.shareOutcome === 'success' ? Promise.resolve()
            : Promise.reject(new DOMException(globalThis.shareOutcome === 'NotAllowedError' ? 'Permission denied' : 'Share failed', globalThis.shareOutcome))
        } })
      }, activation)
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
      await dismissStartupDisclaimer(page)
      await page.evaluate(async () => {
        const { SkinArchive } = await import('/src/skin.ts')
        const exportBytes = SkinArchive.prototype.toBytesAsync
        SkinArchive.prototype.toBytesAsync = async function (...args) {
          await new Promise((resolve) => setTimeout(resolve, 30))
          return exportBytes.apply(this, args)
        }
      })
      await page.locator('#browser-open').setInputFiles({ name: '分享回归.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(source) })
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === '分享回归.bdi' && !document.querySelector('#open').disabled)
      const close = page.locator('#file-operation-dialog[open] #file-operation-close')
      const log = page.locator('#file-operation-log')
      if (await close.isVisible()) await close.click()
      const openShare = async () => {
        if (!await page.locator('#share-dialog').isVisible()) {
          await page.locator('#mobile-app-more > summary').click()
          await page.getByRole('menuitem', { name: '分享与导出…', exact: true }).click()
        }
      }
      const share = async () => {
        await openShare()
        await page.locator('#mobile-share').click()
      }
      await share()
      const tap = page.locator('#file-operation-dialog[open] button', { hasText: /^分享$/ })
      await tap.waitFor({ state: 'visible' })
      assert.equal(await page.evaluate(() => shareCalls.length), 0, 'do not share automatically after asynchronous export')
      await tap.click()
      await page.locator('#share-dialog').waitFor({ state: 'hidden' })
      assert.equal(await page.locator('#file-operation-dialog[open]').count(), 0)
      assert.equal(await page.locator('#event-log').textContent(), '分享皮肤完成')
      await openShare()
      await log.locator('summary').click()
      assert.match(await log.textContent(), /Web Share API[\s\S]*系统已接收分享请求[\s\S]*分享皮肤完成 · \d+ ms/)
      const shared = await page.evaluate(async () => ({ name: shareCalls[0].name, bytes: [...new Uint8Array(await shareCalls[0].arrayBuffer())] }))
      assert.equal(shared.name, '分享回归.bdi')
      assert.equal(SkinArchive.open(Uint8Array.from(shared.bytes), 'bdi').format, 'bdi', 'share a real BDI archive')
      // 「系统分享」把「格式」里选中的格式交给系统分享面板：这里选 BDS，平台默认的 BDI 不再生效。
      await openShare()
      await page.locator('#share-dialog input[value="bds"]').check()
      await page.locator('#system-share').click()
      const confirm = page.locator('#file-operation-dialog[open] button', { hasText: /^确认并继续$/ })
      await Promise.race([tap.waitFor({ state: 'visible' }), confirm.waitFor({ state: 'visible' })])
      if (await confirm.isVisible()) {
        await confirm.click()
        await tap.waitFor({ state: 'visible' })
      }
      assert.equal(await page.evaluate(() => shareCalls.length), 1, 'system share waits for the tap as well')
      await tap.click()
      await page.locator('#share-dialog').waitFor({ state: 'hidden' })
      assert.equal(await page.locator('#event-log').textContent(), '系统分享完成')
      const systemShared = await page.evaluate(async () => {
        const file = shareCalls.at(-1)
        return { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] }
      })
      assert.equal(systemShared.name, '分享回归.bds')
      assert.equal(SkinArchive.open(Uint8Array.from(systemShared.bytes), 'bds').format, 'bds', 'system share follows the selected format')
      await page.evaluate(() => { globalThis.shareOutcome = 'NotAllowedError' })
      await openShare()
      await page.locator('#share-dialog input[value="bds"]').check()
      await page.locator('#system-share').click()
      await confirm.or(tap).first().waitFor({ state: 'visible' })
      if (await confirm.isVisible()) await confirm.click()
      await tap.tap()
      const fallback = page.locator('#file-operation-dialog').getByRole('link', { name: '下载', exact: true })
      await fallback.waitFor()
      assert.equal(await tap.count(), 0)
      assert.match(await log.textContent(), /\[WARN\] 浏览器拒绝分享[\s\S]*NotAllowedError: Permission denied/)
      const deniedBytes = await page.evaluate(async () => [...new Uint8Array(await shareCalls.at(-1).arrayBuffer())])
      const fallbackEvent = page.waitForEvent('download')
      await fallback.tap()
      const fallbackFile = await fallbackEvent
      assert.equal(fallbackFile.suggestedFilename(), '分享回归.bds')
      assert.deepEqual(readFileSync(await fallbackFile.path()), Buffer.from(deniedBytes))
      await page.locator('#share-dialog').waitFor({ state: 'hidden' })
      assert.equal(await page.locator('#event-log').textContent(), '已发起下载')
      for (const outcome of ['AbortError', 'DataError']) {
        await page.evaluate((outcome) => { globalThis.shareOutcome = outcome }, outcome)
        await share()
        await tap.waitFor({ state: 'visible' })
        await tap.click()
        if (outcome === 'AbortError') {
          await page.locator('#file-operation-dialog').waitFor({ state: 'hidden' })
          assert.match(await log.textContent(), /分享皮肤已取消/)
          assert.doesNotMatch(await log.textContent(), /\[ERROR\]/)
          continue
        }
        await page.waitForSelector('#file-operation-dialog[data-outcome="error"]')
        assert.equal(await tap.count(), 0, 'remove the completed action button')
        assert.equal(await log.evaluate(el => el.open), true)
        assert.match(await log.textContent(), /\[ERROR\] DataError: Share failed/)
        await close.click()
      }
      await page.locator('#share-dialog').getByRole('button', { name: '关闭', exact: true }).click()
      await page.locator('#share-dialog').waitFor({ state: 'hidden' })
      await page.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined }); window.showSaveFilePicker = undefined })
      await openShare()
      assert.equal(await page.locator('#mobile-share').isHidden(), true)
      assert.equal(await page.locator('#system-share').isHidden(), true, 'system share row hides without the share sheet')
      assert.ok(await page.getByText('当前环境不支持系统分享，可使用保存或另存为。').isVisible())
      const download = page.waitForEvent('download')
      await page.locator('#share-dialog #save').click()
      await page.getByRole('link', { name: '下载', exact: true }).click()
      const file = await download
      assert.equal(file.suggestedFilename(), '分享回归.bdi')
      assert.equal(SkinArchive.open(readFileSync(await file.path()), 'bdi').format, 'bdi')
      assert.deepEqual(errors, [])
      console.log(`PASS: iOS activation=${activation}: fresh tap, valid BDI and BDS, permission-denied download, cancellation, other share errors`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
