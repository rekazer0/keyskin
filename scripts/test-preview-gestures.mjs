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
  const openSkin = async (target = page) => {
    await target.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(target)
    await target.locator('#browser-open').setInputFiles({ name: 'gestures.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(bdsFixture()) })
    await target.waitForFunction(() => document.querySelector('.canvas-wrap:not(.empty)') && !document.querySelector('#open').disabled && !document.querySelector('#file-operation-dialog').open)
    await target.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      const { selectFile } = await import('/src/app/navigation.ts')
      await selectFile(appState.archive.names().find(path => path.endsWith('/py_26.ini')))
    })
  }
  await openSkin()
  const fit = page.locator('#preview-zoom-fit')
  const box = () => page.locator('#device-shell').boundingBox()
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1440, height: 500 }]) {
    await page.setViewportSize(viewport)
    await fit.click()
    await page.waitForFunction(async () => {
      const { appState } = await import('/src/app/state.ts')
      const wrap = document.querySelector('.canvas-wrap')
      const style = getComputedStyle(wrap)
      const width = wrap.offsetWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) -
        parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
      const height = wrap.offsetHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) -
        parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth)
      const shell = document.querySelector('#device-shell').getBoundingClientRect()
      const size = appState.canvasLogicalSize
      const expectedWidth = Math.min(size.width, width * 0.8, height * 0.8 * size.width / size.height)
      return Math.abs(shell.width - expectedWidth) < 1
    })
    const centered = await page.locator('.canvas-wrap').evaluate(wrap => {
      const bounds = wrap.getBoundingClientRect()
      const shell = document.querySelector('#device-shell').getBoundingClientRect()
      return Math.abs(shell.x + shell.width / 2 - bounds.x - bounds.width / 2) < 1 &&
        Math.abs(shell.y + shell.height / 2 - bounds.y - bounds.height / 2) < 1
    })
    assert.equal(centered, true, 'desktop fit stays centered at 80% of the available canvas')
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await fit.click()
  await nextPaint()
  const coordinates = page.locator('#preview-coordinates')
  const crosshair = coordinates.locator('.preview-crosshair')
  const toggleCrosshair = () => page.locator('#editor-crosshair').evaluate(input => input.click())
  const moveOnCanvas = async () => {
    const { x, y, width, height } = await page.locator('#preview').boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await nextPaint()
  }
  await page.locator('#mode').selectOption('edit', { force: true })
  await moveOnCanvas()
  assert.equal(await crosshair.isVisible(), true)
  await toggleCrosshair()
  for (const mode of ['edit', 'preview']) {
    await page.locator('#mode').selectOption(mode, { force: true })
    await moveOnCanvas()
    assert.match(await coordinates.innerText(), /x:\s*\d+\s+y:\s*\d+/)
    assert.equal(await crosshair.isVisible(), false)
    const readout = await coordinates.boundingBox()
    const panel = await page.locator('#panel-status').boundingBox()
    const log = await page.locator('#event-log').boundingBox()
    const picker = await page.locator('#preview-mode-trigger').boundingBox()
    assert.ok(log.x + log.width <= readout.x && readout.x + readout.width <= panel.x, 'readout sits between the log and panel dimensions')
    assert.ok(readout.y >= panel.y && readout.y + readout.height <= panel.y + panel.height, 'readout shares the status row')
    assert.ok(readout.y >= picker.y + picker.height, 'readout clears the preview mode picker')
  }
  await toggleCrosshair()
  await page.locator('#mode').selectOption('edit', { force: true })
  await moveOnCanvas()
  assert.equal(await crosshair.isVisible(), true, 'crosshair returns to the canvas after re-enabling it')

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

  await checkMobileSwipes()
  console.log('Canvas pan, wheel and pinch zoom, lock preference, and mobile layer swipes passed')

  async function checkMobileSwipes() {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })
    await page.addInitScript(() => localStorage.setItem('onboarding-tour-v1', 'done'))
    await openSkin(page)
    await page.waitForFunction(async () => (await import('/src/app/canvas-interaction.ts')).preview.foregroundCount === 2)
    const touch = await page.context().newCDPSession(page)
    const state = () => page.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      return [appState.archive.revision, appState.selectedKeySections]
    })
    const layerName = page.locator('.ui-canvas-layer-status strong')
    const waitForLayer = name => page.waitForFunction(name =>
      document.querySelector('.ui-canvas-layer-status strong')?.textContent === name, name)
    const singleTouch = (type, point) => touch.send('Input.dispatchTouchEvent', {
      type, touchPoints: point ? [{ id: 1, ...point }] : [],
    })
    const canvasCenter = async () => {
      const { x, y, width, height } = await page.locator('#preview').boundingBox()
      return { x: x + width / 2, y: y + height / 2 }
    }
    const canvasMargin = dx => page.locator('.canvas-wrap').evaluate((wrap, dx) => {
      const { left, top, right, bottom } = wrap.getBoundingClientRect()
      const visibleBottom = Math.min(bottom, innerHeight)
      const inset = parseFloat(getComputedStyle(wrap).paddingTop) / 2
      const x = (left + right) / 2, y = (top + visibleBottom) / 2
      const starts = [{ x, y: top + inset }, { x, y: visibleBottom - inset }, { x: right - inset, y }, { x: left + inset, y }]
      const start = starts.find(({ x, y }) => x + dx > left && x + dx < right && document.elementFromPoint(x, y) === wrap)
      if (!start) throw new Error('Expected empty canvas at the swipe start')
      return start
    }, dx)
    const swipe = async (dx, dy, start) => {
      start ??= await canvasCenter()
      await singleTouch('touchStart', start)
      await singleTouch('touchMove', { x: start.x + dx, y: start.y + dy })
      await singleTouch('touchEnd')
    }
    const [revision] = await state()
    await swipe(60, 0, await canvasMargin(60))
    await waitForLayer('按键前景 2')
    for (const name of ['整体', '键盘背景', '按键背景', '按键前景 1']) {
      await swipe(-60, 0)
      await waitForLayer(name)
    }
    await swipe(-10, 0)
    await swipe(8, 55)
    assert.equal(await layerName.textContent(), '按键前景 1', 'short and vertical gestures keep the current layer')
    const start = await canvasCenter()
    const fingers = (first, second) => [{ id: 1, x: start.x + first, y: start.y }, { id: 2, x: start.x + second, y: start.y }]
    const beforePinch = (await page.locator('#preview').boundingBox()).width
    await singleTouch('touchStart', start)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(0, -50) })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(60, -60) })
    await singleTouch('touchEnd')
    await page.waitForFunction(before => document.querySelector('#preview').getBoundingClientRect().width > before, beforePinch)
    assert.equal(await layerName.textContent(), '按键前景 1', 'pinching does not switch layers')
    await page.locator('#mode').selectOption('preview', { force: true })
    await swipe(-60, 0)
    assert.equal(await layerName.textContent(), '按键前景 1', 'interactive preview keeps its native key gestures')
    await page.locator('#mode').selectOption('edit', { force: true })
    const choosePreview = async mode => {
      await page.locator('#mobile-canvas-options').tap()
      const dialog = page.getByRole('dialog', { name: '画布选项' })
      if (mode === 'flat') await dialog.getByRole('button', { name: '适配画布' }).tap()
      const name = { default: '默认', flat: '图层', '3d': '3D' }[mode]
      await dialog.getByRole('group', { name: '预览模式' }).getByRole('button', { name, exact: true }).tap()
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      await page.waitForFunction(mode => (document.querySelector('.canvas-wrap').dataset.explodedPreview ?? 'default') === mode, mode)
    }
    await choosePreview('flat')
    const flatKey = page.locator('#preview-layer-background button[data-section="KEY1"]')
    const flatBox = await flatKey.boundingBox()
    const flatStart = { x: flatBox.x + flatBox.width / 2, y: flatBox.y + flatBox.height / 2 }
    assert.ok(await flatKey.evaluate((key, { x, y }) => key.contains(document.elementFromPoint(x, y)), flatStart), 'the swipe starts on the background layer key')
    await swipe(60, 0, flatStart)
    await waitForLayer('按键背景')
    assert.deepEqual((await state())[1], [], 'a swipe starting on a layer key does not select that key')
    await flatKey.tap()
    assert.deepEqual((await state())[1], ['KEY1'], 'tapping still selects a key')

    await choosePreview('3d')
    const orbitStart = await page.locator('#preview-exploded').evaluate(surface => {
      const { left, top, width, height } = surface.getBoundingClientRect()
      const y = top + height / 4
      const x = [0.15, 0.5, 0.75].map(fraction => left + width * fraction)
        .find(x => document.elementFromPoint(x, y) === surface)
      if (x === undefined) throw new Error('Expected an empty area in the 3D preview')
      return { x, y }
    })
    const camera = () => page.locator('#preview-layer-background').evaluate(layer => getComputedStyle(layer).transform)
    const facing = await camera()
    await swipe(60, 0, orbitStart)
    await waitForLayer('键盘背景')
    assert.equal(await camera(), facing, 'a horizontal swipe switches the 3D layer without rotating')
    await singleTouch('touchStart', orbitStart)
    await singleTouch('touchMove', { x: orbitStart.x + 20, y: orbitStart.y + 42 })
    await page.waitForFunction(facing => getComputedStyle(document.querySelector('#preview-layer-background')).transform !== facing, facing)
    await singleTouch('touchEnd')
    assert.equal(await layerName.textContent(), '键盘背景')

    await choosePreview('default')
    await page.setViewportSize({ width: 844, height: 390 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await swipe(-60, 0, await canvasMargin(-60))
    await waitForLayer('按键背景')
    assert.equal((await state())[0], revision, 'layer swipes leave the document revision unchanged')
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
