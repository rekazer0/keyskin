import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'
import { encodePng } from '../src/ssf/ssf-png.ts'

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  const png = (width, height, color) => pngWith(width, height, () => color)
  const pngWith = (width, height, color) => {
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4)
    return encodePng({ width, height, data })
  }
  const layoutPath = 'light/skin/port/py_26.ini'
  const skin = zipSync({
    'skin/port/gen.ini': strToU8('[PANEL]\nSIZE=420,200\n'),
    'skin/port/py_26.ini': strToU8('[PANEL]\nKEY_NUM=2\n[KEY1]\nVIEW_RECT=20,20,160,160\nCENTER=q\nBACK_STYLE=1\nFORE_STYLE=2,3,3,3\nFORE_OFFSET=-50,25;-50,-20;0,-20;50,-20\n[KEY2]\nVIEW_RECT=240,20,160,160\nCENTER=w\nBACK_STYLE=1\n'),
    'skin/res/default.css': strToU8('[STYLE1]\nNM_COLOR=2277BB\nHL_COLOR=662244\n[STYLE2]\nSHOW=Q\nFONT_SIZE=20\n[STYLE3]\nNM_IMG=marker,1\n'),
    'skin/res/marker.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,16,16\n'),
    'skin/res/marker.png': png(16, 16, [240, 20, 140, 255]),
  })
  const state = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return { revision: appState.archive.revision, selected: appState.selectedKeySections,
      layout: appState.archive.getText(appState.layoutPath), tiles: appState.archive.names().filter(path => /replace_image\d*\.til$/.test(path)).map(path => appState.archive.getText(path)) }
  })
  const nextChange = async (before) => page.waitForFunction(async revision => (await import('/src/app/state.ts')).appState.archive.revision > revision, before.revision)
  await page.locator('#browser-open').setInputFiles({ name: '图层.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(skin) })
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.locator('#mode').selectOption('edit', { force: true })
  await page.locator('#device').selectOption('canvas-checkerboard', { force: true })
  await page.evaluate(async path => (await import('/src/app/navigation.ts')).selectFile(path), layoutPath)
  assert.equal(await page.locator('#replace-layout-image, #layout-image-dialog, [data-workspace-tool="replace-layout-image"]').count(), 0)
  const preview = page.locator('#preview')
  const status = page.locator('.ui-canvas-layer-status')
  const layerName = status.locator('strong')
  const feedback = page.locator('#event-log')
  const edit = page.locator('.ui-canvas-layer-edit')
  const at = async (x, y) => {
    const box = await preview.boundingBox()
    return { x: box.x + x / 420 * box.width, y: box.y + y / 200 * box.height }
  }
  const click = async (x, y) => {
    const point = await at(x, y)
    await page.mouse.click(point.x, point.y)
  }
  const pixel = async (x, y) => preview.evaluate((canvas, [x, y]) =>
    [...canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / 420), Math.floor(y * canvas.height / 200), 1, 1).data], [x, y])
  const waitPixel = (x, y, rgba, matches = true) => page.waitForFunction(([x, y, rgba, matches]) => {
    const canvas = document.querySelector('#preview')
    const data = canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / 420), Math.floor(y * canvas.height / 200), 1, 1).data
    return rgba.every((value, index) => value === data[index]) === matches
  }, [x, y, rgba, matches])
  const tab = async label => {
    await page.keyboard.press('Tab')
    assert.equal(await layerName.textContent(), label)
    assert.ok(await status.isVisible())
  }
  await status.waitFor()
  assert.equal(await layerName.textContent(), '整体')
  await click(90, 90)
  await preview.focus()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await tab('键盘背景')
  await tab('按键背景')
  const artworkCue = page.locator('#panel-viewport > [data-flash="layer"]')
  await page.waitForFunction(() => {
    const artwork = document.querySelector('#panel-viewport > [data-flash="layer"]')
    return artwork && Number(getComputedStyle(artwork).opacity) === 1 && Number(getComputedStyle(document.querySelector('#preview')).opacity) <= 0.28
  })
  const colors = await artworkCue.evaluate(canvas => {
    const ctx = canvas.getContext('2d')
    return [[55, 40], [0, 0]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data])
  })
  assert.deepEqual(colors, [[34, 119, 187, 255], [0, 0, 0, 0]], 'default preview highlights only the selected artwork in its original colors')
  await artworkCue.waitFor({ state: 'detached' })
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#preview')).opacity === '1')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await edit.locator('[data-grip="se"]').waitFor()
  assert.equal(await edit.locator('[data-guide]:visible').count(), 0, 'solid color has no stretch guides')
  await tab('按键前景 1')
  await edit.locator('[data-grip="se"]').waitFor()
  assert.equal(await edit.locator('[data-guide]:visible').count(), 0, 'lettering has no stretch guides')
  assert.equal(await page.locator('[data-flash]').count(), 0, 'system reduced motion skips layer animation')
  await tab('按键前景 2')
  await edit.locator('[data-guide="x"]:visible').first().waitFor()
  await page.keyboard.press('Control+c')
  await feedback.filter({ hasText: /^已复制 · 按键前景 2$/ }).waitFor({ state: 'attached' })
  await tab('按键前景 3')
  await page.keyboard.press('Control+v')
  assert.equal(await feedback.textContent(), '剪贴板中没有按键前景 3素材')
  await tab('按键前景 4')
  const foreCut = await state()
  const slots = ({ layout }) => layout.split('[KEY1]')[1].split('[KEY2]')[0].match(/^FORE_STYLE=(.*)$/m)[1].split(',')
  await page.keyboard.press('Control+x')
  await feedback.filter({ hasText: /^已剪切 · 按键前景 4$/ }).waitFor({ state: 'attached' })
  const originalSlots = slots(foreCut), cutSlots = slots(await state())
  assert.deepEqual(cutSlots.slice(0, 3), originalSlots.slice(0, 3), 'cut leaves the earlier foreground slots in place')
  assert.notEqual(cutSlots[3], originalSlots[3], 'cut changes only foreground 4')
  await page.locator('#desktop-undo').click()
  await page.waitForFunction(async expected => (await import('/src/app/state.ts')).appState.layoutDocument.get('KEY1', 'FORE_STYLE') === expected, originalSlots.join(','))
  await preview.focus()
  await tab('整体')
  const dragDrop = async (bytes, x, y, expectedWidth) => {
    const p = await at(x, y)
    const dataTransfer = await page.evaluateHandle(bytes => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], '素材.png', { type: 'image/png' }))
      return transfer
    }, [...bytes])
    const init = { clientX: p.x, clientY: p.y, dataTransfer }
    await preview.dispatchEvent('dragover', init)
    const ghost = page.locator('.ui-canvas-layer-overlay[data-drop]')
    await page.waitForFunction(() => document.querySelector('.ui-canvas-layer-overlay[data-drop]')?.getContext('2d')
      .getImageData(30, 25, 1, 1).data[0] === 25)
    assert.equal(await ghost.evaluate(canvas => canvas.width), expectedWidth)
    assert.ok(Number(await ghost.evaluate(el => getComputedStyle(el).opacity)) < 1)
    const before = await state()
    await preview.dispatchEvent('drop', init)
    await nextChange(before)
    assert.equal(await ghost.count(), 0)
    await dataTransfer.dispose()
    return before
  }
  const blue = [34, 119, 187, 255], green = [25, 140, 88, 255]
  await waitPixel(55, 40, blue)
  const untouched = await dragDrop(png(120, 120, green), 90, 90, 160)
  await waitPixel(55, 40, green)
  assert.deepEqual(await pixel(250, 40), blue)
  assert.equal((await state()).layout.split('[KEY2]')[1], untouched.layout.split('[KEY2]')[1])
  await click(90, 90)
  await tab('键盘背景')
  await tab('按键背景')
  await edit.locator('[data-grip="left"]').waitFor()
  const vertical = edit.locator('[data-grip="left"]')
  const horizontal = edit.locator('[data-grip="top"]')
  const top = await horizontal.boundingBox()
  await page.mouse.move(top.x + top.width / 8, top.y + top.height / 2)
  assert.equal(await horizontal.evaluate(line => line.matches(':hover') && getComputedStyle(line).cursor), 'ns-resize')
  const left = await vertical.boundingBox()
  const x = left.x + left.width / 2, y = left.y + left.height / 8
  await page.mouse.move(x, y)
  assert.equal(await vertical.evaluate(line => line.matches(':hover') && getComputedStyle(line).cursor), 'ew-resize')
  const crosshair = page.locator('#preview-coordinates .preview-crosshair')
  assert.equal(await crosshair.evaluate(line => getComputedStyle(line).display), 'none')
  const beforeStretch = await state()
  await page.mouse.down()
  await page.mouse.move(x + 10, y)
  assert.equal(await page.locator('.canvas-wrap').getAttribute('data-layer-guide-drag'), 'x')
  await page.mouse.up()
  await nextChange(beforeStretch)
  assert.equal(await status.locator('output').count(), 1, 'stretch leaves only the active layer indicator')
  assert.ok((await state()).tiles.some(tile => /INNER_RECT=/.test(tile)), 'stretch writes the native tile band')
  const move = await state()
  const start = await at(42, 40), end = await at(68, 70)
  await page.keyboard.down('Control')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y)
  await page.mouse.up()
  await page.keyboard.up('Control')
  await nextChange(move)
  assert.equal(await status.locator('output').count(), 1, 'moving artwork does not add an adjustment pill')
  assert.ok((await state()).layout.includes('VIEW_RECT=20,20,160,160'), 'moving the layer does not move the key')
  await waitPixel(25, 25, green, false)
  await preview.focus()
  await page.keyboard.press('Control+c')
  await feedback.filter({ hasText: /^已复制 · 按键背景$/ }).waitFor({ state: 'attached' })
  assert.equal(await layerName.textContent(), '按键背景')
  await click(290, 90)
  const second = await state()
  await page.keyboard.press('Control+v')
  await nextChange(second)
  assert.deepEqual((await state()).layout.match(/VIEW_RECT=.*$/gm), second.layout.match(/VIEW_RECT=.*$/gm))
  await waitPixel(290, 55, green)
  const cut = await state()
  await page.keyboard.press('Control+x')
  await nextChange(cut)
  await waitPixel(290, 55, green, false)
  await page.locator('#desktop-undo').click()
  await waitPixel(290, 55, green)
  await preview.focus()
  for (let index = 1; index <= 4; index++) await tab(`按键前景 ${index}`)
  await tab('整体')
  const panel = pngWith(420, 200, (x, y) => (x < 180 || x > 240) && (y < 65 || y > 83) ? green : [0, 0, 0, 0])
  await dragDrop(panel, 85, 45, 420)
  await waitPixel(55, 40, green)
  await waitPixel(270, 40, green)
  await click(85, 45)
  const beforeResize = await state()
  const corner = await edit.locator('[data-grip="se"]').boundingBox()
  await page.keyboard.down('Shift')
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + corner.width / 2 + 18, corner.y + corner.height / 2 + 5)
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await nextChange(beforeResize)
  const [, width, height] = (await state()).layout.match(/VIEW_RECT=20,20,(\d+),(\d+)/)
  assert.equal(width, height, 'Shift constrains resizing to the original aspect ratio')
  assert.ok(Number(width) > 160)
  await page.locator('#desktop-undo').click()
  await page.locator('#preview-mode-trigger').hover()
  await page.locator('[data-preview-mode="3d"]').click()
  await page.waitForSelector('[data-exploded-preview="3d"]')
  await page.locator('#preview-exploded').focus()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const fore4 = page.locator('#preview-layer-foreground-4')
  const fore4Visibility = page.locator('[aria-controls="preview-layer-foreground-4"]')
  await fore4Visibility.click()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#preview-layer-foreground-4')).opacity === '0')
  await page.locator('#preview-exploded').focus()
  await tab('键盘背景')
  await page.locator('#preview-layer-keyboard[data-layer-flash]').waitFor()
  await tab('按键背景')
  const highlighted = page.locator('#preview-layer-background[data-layer-flash]')
  await highlighted.waitFor()
  assert.equal(await page.locator('#preview-layer-keyboard[data-layer-flash]').count(), 0)
  const planes = page.locator('#preview-exploded > [data-layer]:not([inert])')
  await page.waitForFunction(() => {
    const visible = [...document.querySelectorAll('#preview-exploded > [data-layer]:not([inert])')]
    return visible.length > 1 && visible.every(plane => {
      const opacity = Number(getComputedStyle(plane).opacity)
      return plane.hasAttribute('data-layer-flash') ? opacity === 1 : opacity <= 0.28
    })
  }, null, { timeout: 3000 })
  assert.equal(await fore4.evaluate(plane => getComputedStyle(plane).opacity), '0', 'manual layer visibility takes precedence')
  const { duration, lifted } = await highlighted.evaluate(plane => {
    const lift = plane.getAnimations().find(animation => animation.animationName === 'canvas-layer-lift')
    const { duration } = lift.effect.getTiming()
    lift.pause()
    lift.currentTime = duration / 2
    const lifted = getComputedStyle(plane).translate
    lift.play()
    return { duration, lifted }
  })
  assert.ok(duration >= 900 && lifted.startsWith('0px -'), '3D lift is sustained before settling')
  await highlighted.waitFor({ state: 'detached' })
  assert.ok(await status.isVisible(), 'layer name remains after the highlight finishes')
  assert.equal(await layerName.textContent(), '按键背景')
  await planes.evaluateAll(planes => Promise.all(planes.flatMap(plane => plane.getAnimations().map(animation => animation.finished))))
  assert.ok(await planes.evaluateAll(planes => planes.every(plane => getComputedStyle(plane).opacity === '1')), 'visible planes return to full opacity')
  assert.ok(await fore4.getAttribute('inert') !== null, 'the hidden layer stays hidden')
  await fore4Visibility.click()
  await page.locator('#preview-exploded').focus()
  for (let index = 1; index <= 4; index++) {
    await tab(`按键前景 ${index}`)
    const plane = index === 1 ? '#preview-layer-foreground' : `#preview-layer-foreground-${index}`
    await page.locator(`${plane}[data-layer-flash]`).waitFor()
    assert.equal(await page.locator('[data-layer-flash]').count(), 1, 'only the active foreground is lifted')
  }
  await tab('整体')
  assert.equal(await page.locator('[data-flash="layer"], [data-layer-flash]').count(), 0, 'overall has no dimming focus')
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true' })
  await tab('键盘背景')
  assert.equal(await page.locator('[data-flash], [data-layer-flash]').count(), 0, 'app reduced motion skips layer animation')
  await page.evaluate(() => { delete document.documentElement.dataset.reducedMotion })
  await page.locator('#preview-layer-foreground-2 [data-preview-source="preview"] [data-section="KEY1"]').press('Enter')
  assert.equal(await layerName.textContent(), '按键前景 2', 'picking a 3D key syncs the active layer')
  assert.equal(await page.locator('#preview-layer-foreground-2[data-layer-flash]').count(), 1, 'picking a different 3D layer also highlights it')
  await tab('按键前景 3')
  console.log('Canvas layer cycle, single-key and whole-layer previews and drops, stretch, move, clipboard and undo passed')
} finally {
  await browser.close()
  await server.close()
}
