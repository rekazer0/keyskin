import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { initializeCanvas, readPsd } from 'ag-psd'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'
import { encodePng, decodePng } from '../src/ssf/ssf-png.ts'

initializeCanvas(() => { throw new Error('Unexpected canvas allocation') },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }))
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41974, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, reducedMotion: 'reduce' })
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  const png = (width, height, color) => {
    const data = new Uint8Array(width * height * 4)
    for (let at = 0; at < data.length; at += 4) data.set(color, at)
    return encodePng({ width, height, data })
  }
  const skin = zipSync({
    'skin/port/gen.ini': strToU8('[PANEL]\nSIZE=420,200\n'),
    'skin/port/py_26.ini': strToU8('[PANEL]\nKEY_NUM=2\n[KEY1]\nVIEW_RECT=20,20,160,160\nPADDING=8,8,8,8\nCENTER=q\nBACK_STYLE=1\nFORE_STYLE=2,3\n[KEY2]\nVIEW_RECT=240,20,160,160\nCENTER=w\nBACK_STYLE=1\n'),
    'skin/res/default.css': strToU8('[STYLE1]\nNM_COLOR=2277BB\nHL_COLOR=AA2233\n[STYLE2]\nNM_IMG=icon,1\n[STYLE3]\nNM_IMG=icon,2\n'),
    'skin/res/icon.png': png(40, 20, [180, 90, 40, 255]),
    'skin/res/icon.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,20,20\n[IMG2]\nSOURCE_RECT=20,0,10,10\n'),
  })
  await page.locator('#browser-open').setInputFiles({ name: '素材.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(skin) })
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.locator('#mode').selectOption('edit', { force: true })
  await page.locator('#device').selectOption('canvas-checkerboard', { force: true })
  await page.evaluate(async () => (await import('/src/app/navigation.ts')).selectFile('light/skin/port/py_26.ini'))
  await page.waitForFunction(async () => (await import('/src/app/canvas-interaction.ts')).preview.lastRenderCache?.visuals.has('KEY1'))
  await page.locator('#preview-mode-trigger').hover()
  await page.locator('[data-preview-mode="flat"]').click()
  const operation = page.locator('#file-operation-dialog')
  const label = layer => page.locator(`[aria-controls="preview-layer-${layer}"]`)
  const plane = layer => page.locator(`#preview-layer-${layer}`)
  const key = (layer, section = 'KEY1') => plane(layer).locator(`[data-section="${section}"]`)
  const pixel = (layer, x, y) => plane(layer).locator('[data-preview-source="preview"] canvas').evaluate((canvas, [x, y]) =>
    [...canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / 420), Math.floor(y * canvas.height / 200), 1, 1).data], [x, y])
  const waitPixel = (layer, x, y, expected) => page.waitForFunction(({ layer, x, y, expected }) => {
    const canvas = document.querySelector(`#preview-layer-${layer} [data-preview-source="preview"] canvas`)
    if (!canvas) return false
    const data = canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / 420), Math.floor(y * canvas.height / 200), 1, 1).data
    return expected.every((value, index) => value === data[index])
  }, { layer, x, y, expected })
  const download = async (layer, format, keyboard = false) => {
    if (keyboard) {
      await label(layer).focus()
      await label(layer).press('Shift+F10')
    } else await key(layer).click({ button: 'right' })
    const event = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: `导出为 ${format}…` }).click()
    await Promise.race([event, operation.getByRole('button', { name: '下载', exact: true }).click()])
    const result = await event
    assert.ok(result.suggestedFilename().endsWith(`.${format.toLowerCase()}`))
    await operation.locator('#file-operation-close').click()
    return readFile(await result.path())
  }
  const drop = async (layer, name, bytes, hit = key(layer)) => {
    const transfer = await page.evaluateHandle(({ name, bytes }) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], name))
      return transfer
    }, { name, bytes: [...bytes] })
    await hit.dispatchEvent('dragover', { dataTransfer: transfer })
    assert.equal(await plane(layer).getAttribute('data-layer-drop'), '')
    await hit.dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    await page.waitForFunction(async () => !(await import('/src/app/state.ts')).appState.fileOperationRunning)
    assert.equal(await plane(layer).getAttribute('data-layer-drop'), null)
  }
  await key('background').click()
  const before = await pixel('background', 50, 50)
  const exported = decodePng(await download('background', 'PNG'))
  const at = (x, y) => [...exported.data.slice((y * exported.width + x) * 4, (y * exported.width + x) * 4 + 4)]
  assert.deepEqual([exported.width, exported.height], [420, 200])
  assert.deepEqual(at(50, 50), before)
  assert.deepEqual(at(22, 50), [0, 0, 0, 0], 'export excludes the selection outline and keeps the key padding')
  const psdBytes = await download('background', 'PSD', true)
  const psd = readPsd(psdBytes, { useImageData: true })
  assert.deepEqual([psd.width, psd.height], [420, 200])
  assert.equal(psd.children[0].children.length, 2)
  await drop('background', '替换.png', png(420, 200, [22, 125, 87, 255]))
  await waitPixel('background', 50, 50, [22, 125, 87, 255])
  assert.deepEqual(await pixel('background', 290, 50), [22, 125, 87, 255], 'the drop replaces the layer, not just the selected key')
  assert.deepEqual(await pixel('foreground', 100, 100), [180, 90, 40, 255])
  await page.locator('#preview-layer-press').click()
  await waitPixel('background', 50, 50, [170, 34, 51, 255])
  await page.locator('#preview-layer-press').click()
  await drop('background', '替换.psd', psdBytes)
  await waitPixel('background', 50, 50, before)
  await page.locator('#desktop-undo').click()
  await waitPixel('background', 50, 50, [22, 125, 87, 255])
  await page.locator('#desktop-undo').click()
  await waitPixel('background', 50, 50, before)
  const second = decodePng(await download('foreground-2', 'PNG'))
  const sample = (x, y) => [...second.data.slice((y * second.width + x) * 4, (y * second.width + x) * 4 + 4)]
  assert.deepEqual(sample(100, 100), [180, 90, 40, 255])
  assert.deepEqual(sample(92, 92), [0, 0, 0, 0], 'exporting the second slot excludes the larger first-slot image')
  await drop('foreground-2', '替换前景.png', png(420, 200, [25, 81, 120, 255]))
  await waitPixel('foreground-2', 100, 100, [25, 81, 120, 255])
  await waitPixel('foreground', 100, 100, [180, 90, 40, 255])
  await page.locator('#desktop-undo').click()
  await waitPixel('foreground-2', 100, 100, [180, 90, 40, 255])
  await drop('foreground', '透明.png', png(420, 200, [0, 0, 0, 0]))
  await waitPixel('foreground', 95, 95, [0, 0, 0, 0])
  await waitPixel('foreground-2', 100, 100, [180, 90, 40, 255])
  await page.locator('#preview-layer-press').click()
  await waitPixel('foreground', 95, 95, [180, 90, 40, 255])
  await page.locator('#preview-layer-press').click()
  await drop('keyboard', '底图.png', png(420, 200, [92, 44, 25, 255]), plane('keyboard').locator('[data-panel]'))
  await waitPixel('keyboard', 50, 50, [92, 44, 25, 255])
  await waitPixel('background', 50, 50, before)
  const revision = () => page.evaluate(async () => (await import('/src/app/state.ts')).appState.archive.revision)
  const unchanged = await revision()
  await drop('background', '坏图.psd', new Uint8Array([0]))
  await operation.getByText('PSD 文件无效或过大', { exact: true }).waitFor()
  assert.equal(await revision(), unchanged, 'a bad PSD neither mutates nor opens the skin')
  console.log('Layer PNG / layered PSD export, drop, state isolation and undo passed')
} finally {
  await browser.close()
  await server.close()
}
