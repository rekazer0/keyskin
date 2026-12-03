import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  await page.addInitScript(() => localStorage.setItem('onboarding-tour-v1', 'done'))
  const openSkin = async () => {
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    await page.locator('#browser-open').setInputFiles({ name: 'gestures.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(bdsFixture()) })
    await page.waitForFunction(() => document.querySelector('.canvas-wrap:not(.empty)') && !document.querySelector('#open').disabled && !document.querySelector('#file-operation-dialog').open)
  }
  await openSkin()
  const fit = page.locator('#preview-zoom-fit')
  const box = () => page.locator('#device-shell').boundingBox()
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const wheels = (events) => page.evaluate(events => {
    const wrap = document.querySelector('.canvas-wrap')
    return events.map(event => !wrap.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...event })))
  }, events)
  const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1, `${message}: ${actual} ≈ ${expected}`)
  const state = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return [appState.archive.revision, appState.selectedKeySections, appState.selectedToolbarSections]
  })
  const before = await state()
  const locked = await box()
  assert.deepEqual(await wheels([{ deltaX: 20, deltaY: -30 }, { ctrlKey: true, deltaY: -30 }]), [true, true])
  await nextPaint()
  assert.deepEqual(await box(), locked)
  await fit.dblclick()
  assert.equal(await fit.getAttribute('aria-pressed'), 'false')

  const start = await box()
  await wheels([{ deltaX: 12.25 }, { deltaX: 7.75 }])
  await nextPaint()
  const moved = await box()
  near(moved.x, start.x - 20, 'horizontal pan accumulates both deltas')
  near(moved.y, start.y, 'horizontal wheel does not change Y')
  assert.equal(moved.width, start.width)

  for (const device of ['canvas-checkerboard', 'iphone-17-pro']) {
    await page.locator('#device').selectOption(device)
    await fit.click()
    await nextPaint()
    const result = await page.evaluate(async () => {
      const shell = document.querySelector('#device-shell')
      const originalRect = shell.getBoundingClientRect
      const before = originalRect.call(shell)
      const anchor = { clientX: before.x + before.width * 0.31, clientY: before.y + before.height * 0.6 }
      let reads = 0
      shell.getBoundingClientRect = () => { reads++; return originalRect.call(shell) }
      try {
        for (let i = 0; i < 12; i++) shell.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, ctrlKey: i % 2 === 0, deltaY: -4, ...anchor,
        }))
        const synchronousReads = reads
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return { before: before.toJSON(), after: originalRect.call(shell).toJSON(), reads, synchronousReads, anchor }
      } finally {
        delete shell.getBoundingClientRect
      }
    })
    const { before, after, reads, synchronousReads, anchor } = result
    const ratio = Math.exp(12 * 4 * 0.002)
    assert.equal(synchronousReads, 0, `${device}: no layout reads in the wheel handler`)
    assert.ok(reads > 0 && reads <= (device === 'canvas-checkerboard' ? 2 : 1), `${device}: one viewport update per burst, measured ${reads} bounds reads`)
    near(after.width, before.width * ratio, `${device}: every zoom delta applies`)
    near(after.x, anchor.clientX + (before.x - anchor.clientX) * ratio, `${device}: zoom keeps its X anchor`)
    near(after.y, anchor.clientY + (before.y - anchor.clientY) * ratio, `${device}: zoom keeps its Y anchor`)
  }

  await page.locator('#device').selectOption('canvas-checkerboard')
  await fit.click()
  await nextPaint()
  const beforeWebKit = await box()
  await page.evaluate(() => {
    const shell = document.querySelector('#device-shell')
    const bounds = shell.getBoundingClientRect()
    const point = { clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 }
    const gesture = (type, scale) => shell.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, ...point,
    }), { scale }))
    gesture('gesturestart', 1)
    gesture('gesturechange', 1.1)
    const wheel = ctrlKey => shell.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: -20, ctrlKey, ...point,
    }))
    wheel(true)
    wheel(false)
    gesture('gesturechange', 1.2)
    gesture('gestureend', 1.2)
  })
  await nextPaint()
  near((await box()).width, beforeWebKit.width * 1.2 * Math.exp(20 * 0.002), 'WebKit pinch uses cumulative scale without double counting modified wheel or dropping plain wheel')
  await fit.click()
  await nextPaint()
  const beforePinch = await box()
  const x = Math.round(beforePinch.x + beforePinch.width / 2)
  const y = Math.round(beforePinch.y + beforePinch.height / 2)
  const fingers = (dx, spread) => [{ id: 1, x: x + dx - spread, y }, { id: 2, x: x + dx + spread, y }]
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(0, 40) })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(20, 50) })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await nextPaint()
  const afterPinch = await box()
  near(afterPinch.width, beforePinch.width * 1.25, 'touch pinch changes scale')
  near(afterPinch.x + afterPinch.width / 2, x + 20, 'touch pinch follows the moving midpoint')
  assert.deepEqual(await state(), before, 'gestures leave the document and selection alone')

  const openCanvasSettings = async () => {
    await page.locator('#workspace-navigation [data-settings-entry="settings"]').click()
    await page.locator('#settings-tab-canvas').click()
  }
  const lockSetting = page.locator('#default-canvas-locked')
  await openCanvasSettings()
  assert.equal(await lockSetting.isChecked(), true, 'canvas locking is enabled by default')
  await lockSetting.uncheck()
  await page.locator('#settings-cancel').click()
  await openCanvasSettings()
  assert.equal(await lockSetting.isChecked(), true, 'cancel restores the saved default')
  await lockSetting.uncheck()
  await page.locator('#settings-save').click()
  await page.locator('#settings-workspace').waitFor({ state: 'hidden' })
  await openSkin()
  assert.equal(await fit.getAttribute('aria-pressed'), 'false', 'opening a skin uses the saved canvas lock default')
  console.log('Canvas pan, wheel and pinch zoom, lock preference and settings draft passed')
} finally {
  await browser.close()
  await server.close()
}
