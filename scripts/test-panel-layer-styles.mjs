import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { decodePng, encodePng } from '../src/ssf/ssf-png.ts'

const layoutPath = 'light/skin/port/py_26.ini'
const marker = new Uint8Array(16 * 16 * 4)
for (let i = 0; i < marker.length; i += 4) marker.set([240, 20, 140, 255], i)
const skin = zipSync({
  'skin/port/gen.ini': strToU8('[PANEL]\nBACK_STYLE=5\nSIZE=420,200\n'),
  'skin/port/py_26.ini': strToU8('[PANEL]\nBACK_STYLE=4\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=20,20,160,160\nCENTER=q\nBACK_STYLE=1\nFORE_STYLE=2,3,0,3\nFORE_OFFSET=-50,25;-50,-20;0,-20;50,-20\n'),
  'skin/port/py_9.ini': strToU8('[PANEL]\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=20,20,160,160\nCENTER=q\nBACK_STYLE=1\n'),
  'skin/res/default.css': strToU8('[STYLE1]\nNM_COLOR=2277BB\nHL_COLOR=AA2233\n[STYLE2]\nSHOW=Q\nFONT_SIZE=20\n[STYLE3]\nNM_IMG=marker,1\n[STYLE4]\nNM_COLOR=007733\n[STYLE5]\nNM_COLOR=770033\n'),
  'skin/res/marker.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,16,16\n'),
  'skin/res/marker.png': encodePng({ width: 16, height: 16, data: marker }),
})
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41810, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.locator('#browser-open').setInputFiles({ name: '图层样式.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(skin) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('.canvas-wrap').classList.contains('empty'))
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  const selectLayout = path => page.locator('#preview-layout').selectOption(path)
  await selectLayout(layoutPath)
  const group = page.locator('#panel-layer-styles')
  const rail = page.locator('#mobile-inspector-groups')
  const layersTab = rail.getByRole('button', { name: '图层样式', exact: true })
  const rows = group.locator('.ui-layer-preview-row')
  const normalCanvases = rows.locator('button:first-of-type canvas')
  const pressedCanvases = rows.locator('button:nth-of-type(2) canvas')
  const normal = group.getByRole('button', { name: '按键背景 · 正常', exact: true })
  const pressed = group.getByRole('button', { name: '按键背景 · 按下', exact: true })
  const assertRowLayout = async () => {
    const [keyboardBox, normalBox, pressedBox] = await Promise.all([rows.first().boundingBox(), normal.boundingBox(), pressed.boundingBox()])
    assert.ok(normalBox.y >= keyboardBox.y + keyboardBox.height, 'each layer occupies its own row')
    assert.equal(normalBox.y, pressedBox.y, 'both states are visible on the same line')
    assert.ok(pressedBox.x >= normalBox.x + normalBox.width, 'pressed preview is to the right of normal')
  }
  const history = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return [appState.archive.revision, appState.undoStack.length]
  })
  const before = await history()
  await layersTab.focus()
  await page.keyboard.press('Enter')
  await normalCanvases.nth(4).waitFor()
  const captions = () => rows.locator(':scope > span').allTextContents()
  assert.deepEqual(await captions(), ['键盘背景', '按键背景', '前景 1', '前景 2', '前景 4'])
  const pixel = (layer, x, y) => normalCanvases.nth(layer).evaluate((canvas, [x, y]) =>
    [...canvas.getContext('2d').getImageData(x, y, 1, 1).data], [x, y])
  const waitPressedPixel = color => page.waitForFunction(expected => {
    const rgba = document.querySelector('#panel-layer-preview-background-pressed canvas')?.getContext('2d').getImageData(90, 90, 1, 1).data
    return rgba && expected.every((value, index) => value === rgba[index])
  }, color)
  assert.equal(await rows.first().getByRole('button').count(), 1, 'keyboard background has one shared state')
  assert.equal(await pressedCanvases.count(), 4)
  await assertRowLayout()
  assert.deepEqual(await pixel(0, 90, 90), [0, 119, 51, 255], 'keyboard background excludes keys')
  assert.deepEqual(await pixel(1, 90, 90), [34, 119, 187, 255], 'key layer includes key backgrounds')
  assert.equal((await pixel(1, 10, 10))[3], 0, 'outside the key is transparent')
  assert.deepEqual(await pixel(3, 50, 80), [240, 20, 140, 255], 'foreground 2 retains its placement')
  assert.deepEqual(await pixel(4, 150, 80), [240, 20, 140, 255], 'foreground 4 retains its placement')
  assert.deepEqual(await history(), before, 'viewing the layer group does not edit the skin')
  assert.equal(await page.locator('.canvas-wrap[data-exploded-preview]').count(), 0)
  if (process.env.PANEL_LAYER_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_LAYER_SCREENSHOT })

  const preview = page.locator('#preview')
  const currentLayer = page.locator('.ui-canvas-layer-status strong')
  const switchLayer = async (shortcut, name) => {
    await preview.press(shortcut)
    await currentLayer.filter({ hasText: name }).waitFor()
  }
  const assertOnlyLayer = async name => {
    await layersTab.waitFor()
    if (!await group.isVisible()) await layersTab.click()
    await page.waitForFunction(expected => {
      const labels = document.querySelectorAll('#panel-layer-styles .ui-layer-preview-row > span')
      return labels.length === 1 && labels[0].textContent === expected
    }, name)
  }
  await switchLayer('Tab', '键盘背景')
  await assertOnlyLayer('键盘背景')
  await switchLayer('Tab', '按键背景')
  await assertOnlyLayer('按键背景')
  await switchLayer('Tab', '按键前景 1')
  await assertOnlyLayer('前景 1')
  await switchLayer('Tab', '按键前景 2')
  await assertOnlyLayer('前景 2')
  await switchLayer('Shift+Tab', '按键前景 1')
  await switchLayer('Shift+Tab', '按键背景')
  await switchLayer('Shift+Tab', '键盘背景')
  await switchLayer('Shift+Tab', '整体')
  if (!await group.isVisible()) await layersTab.click()
  await normalCanvases.nth(4).waitFor()
  assert.deepEqual(await captions(), ['键盘背景', '按键背景', '前景 1', '前景 2', '前景 4'])
  assert.deepEqual(await history(), before, 'switching inspector layers does not edit the skin')

  await waitPressedPixel([170, 34, 51, 255])
  await normal.focus()
  await page.keyboard.press('Tab')
  assert.ok(await pressed.evaluate(button => button === document.activeElement))
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '按键背景 · 按下' })
  const stage = dialog.locator('.ui-layer-preview-stage')
  await stage.locator('canvas').waitFor()
  assert.ok((await stage.boundingBox()).width > (await normalCanvases.nth(1).boundingBox()).width)
  if (process.env.PANEL_LAYER_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_LAYER_SCREENSHOT.replace('.png', '-dialog.png') })
  const waitStagePixel = color => page.waitForFunction(expected => {
    const canvas = document.querySelector('dialog[data-variant="layer-preview"] canvas')
    const rgba = canvas?.getContext('2d').getImageData(90, 90, 1, 1).data
    return rgba && expected.every((value, index) => value === rgba[index])
  }, color)
  const replacement = [22, 125, 87, 255]
  const rgba = new Uint8Array(420 * 200 * 4)
  for (let i = 0; i < rgba.length; i += 4) rgba.set(replacement, i)
  const transfer = await page.evaluateHandle(bytes => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], '按下.png', { type: 'image/png' }))
    return data
  }, [...encodePng({ width: 420, height: 200, data: rgba })])
  await stage.dispatchEvent('drop', { dataTransfer: transfer })
  await page.getByRole('dialog', { name: '交互预览中无法编辑' }).getByRole('button', { name: '切换至编辑模式' }).click()
  assert.deepEqual(await history(), before, 'read-only drop only offers to switch mode')
  await page.waitForFunction(() => document.querySelector('#mode').value === 'edit')
  await stage.dispatchEvent('dragover', { dataTransfer: transfer })
  assert.equal(await stage.getAttribute('data-layer-drop'), '')
  await stage.dispatchEvent('drop', { dataTransfer: transfer })
  await transfer.dispose()
  await waitStagePixel(replacement)
  const updated = await history()
  assert.equal(updated[1], before[1] + 1)
  const downloaded = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '下载 PNG…' }).click()
  const result = await downloaded
  assert.match(result.suggestedFilename(), /按键背景 · 按下\.png$/)
  const png = decodePng(await readFile(await result.path()))
  assert.deepEqual([png.width, png.height], [420, 200])
  assert.deepEqual([...png.data.slice(0, 4)], [0, 0, 0, 0])
  assert.deepEqual([...png.data.slice((90 * 420 + 90) * 4, (90 * 420 + 91) * 4)], replacement)
  await page.locator('#file-operation-dialog #file-operation-close').click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.id === 'panel-layer-preview-background-pressed')
  await waitPressedPixel(replacement)
  assert.deepEqual(await pixel(1, 90, 90), [34, 119, 187, 255], 'replacing pressed leaves normal unchanged')
  await page.locator('#desktop-undo').click()
  await waitPressedPixel([170, 34, 51, 255])

  await selectLayout('light/skin/port/py_9.ini')
  await normalCanvases.nth(3).waitFor({ state: 'detached' })
  await normalCanvases.nth(2).waitFor()
  assert.deepEqual(await captions(), ['键盘背景', '按键背景', '前景 1'])
  assert.deepEqual(await pixel(0, 90, 90), [119, 0, 51, 255])
  await rail.getByRole('button', { name: '面板', exact: true }).click()
  const panelStyle = page.locator('#document-fields [data-inspector-group-label="面板"] [data-document-key="BACK_STYLE"]')
  assert.equal(await panelStyle.getByRole('textbox').inputValue(), '5')
  await switchLayer('Tab', '键盘背景')
  await rail.getByRole('button', { name: '键盘背景', exact: true }).click()
  const background = page.locator('#document-fields [data-inspector-group-label="键盘背景"] [data-document-key="BACK_STYLE"]')
  const reference = background.getByRole('textbox')
  const panelReferences = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    const { genConfigPath } = await import('/src/app/config-context.ts')
    return [
      appState.layoutDocument.get('PANEL', 'BACK_STYLE') ?? null,
      appState.archive.readIni(genConfigPath()).get('PANEL', 'BACK_STYLE'),
    ]
  })
  const inherited = await history()
  assert.equal(await reference.inputValue(), '5')
  assert.deepEqual(await panelReferences(), [null, '5'])
  assert.deepEqual(await history(), inherited)
  await reference.fill('4')
  await reference.press('Tab')
  assert.deepEqual(await panelReferences(), ['4', '5'])
  await page.locator('#desktop-undo').click()
  assert.equal(await reference.inputValue(), '5')
  assert.deepEqual(await panelReferences(), [null, '5'])
  await background.hover()
  await background.getByRole('button', { name: '移除', exact: true }).click()
  assert.deepEqual(await panelReferences(), ['0', '5'])
  await page.locator('.inspector-reset').click()
  assert.equal(await reference.inputValue(), '5')
  assert.deepEqual(await panelReferences(), [null, '5'])
  await switchLayer('Shift+Tab', '整体')
  await page.getByRole('button', { name: '筛选属性', exact: true }).click()
  await page.getByRole('searchbox', { name: '筛选属性' }).fill('图层样式')
  await group.waitFor()
  assert.equal(await page.locator('#quick-inspector .inspector-filter-empty').isVisible(), false)
  await page.getByRole('searchbox', { name: '筛选属性' }).press('Escape')
  await selectLayout(layoutPath)
  const bounds = await preview.boundingBox()
  await preview.click({ position: { x: bounds.width * 90 / 420, y: bounds.height * 90 / 200 } })
  await page.locator('#selected-key').filter({ hasText: /^按键 1$/ }).waitFor()
  await switchLayer('Tab', '键盘背景')
  await switchLayer('Tab', '按键背景')
  const backgroundTab = rail.getByRole('button', { name: '按键背景', exact: true })
  await backgroundTab.click()
  const keyStyles = page.locator('#quick-inspector .key-appearance-fields')
  await keyStyles.waitFor()
  await keyStyles.locator('.style-ref-row:visible').filter({ has: page.locator('input[data-key-field="BACK_STYLE"]') }).waitFor()
  assert.equal(await keyStyles.locator('.style-ref-row:visible').count(), 1)
  assert.equal(await rail.getByRole('button', { name: '布局', exact: true }).count(), 0)
  await switchLayer('Shift+Tab', '键盘背景')
  await switchLayer('Shift+Tab', '整体')
  const setPreviewMode = async mode => {
    await page.locator('#preview-mode-trigger').hover()
    await page.locator(`#preview-modes [data-preview-mode="${mode}"]`).click()
  }
  await setPreviewMode('flat')
  await page.locator('#preview-layer-foreground-2 [data-preview-source="preview"] [data-section="KEY1"]').click()
  await currentLayer.filter({ hasText: /^按键前景 2$/ }).waitFor()
  await rail.getByRole('button', { name: '前景 2', exact: true }).waitFor()
  assert.deepEqual(await rail.locator('.inspector-group-label').allTextContents(), ['前景 2'])
  await keyStyles.locator('input[data-style-reference-index="1"]').waitFor()
  assert.deepEqual(await keyStyles.locator('.ui-style-ref input[data-style-reference-index]').evaluateAll(inputs =>
    inputs.filter(input => input.getClientRects().length).map(input => input.dataset.styleReferenceIndex)), ['1'])
  await setPreviewMode('default')
  await currentLayer.filter({ hasText: /^整体$/ }).waitFor()
  await rail.getByRole('button', { name: '布局', exact: true }).waitFor()
  await page.locator('#selected-key').filter({ hasText: /^按键 1$/ }).waitFor()

  await preview.press('Escape')
  await page.setViewportSize({ width: 393, height: 852 })
  const handle = page.locator('#mobile-inspector-resize')
  await handle.press('Home')
  await layersTab.click()
  await normalCanvases.nth(4).waitFor()
  await assertRowLayout()
  if (process.env.PANEL_LAYER_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_LAYER_SCREENSHOT.replace('.png', '-mobile-list.png') })
  await normal.click()
  const mobileDialog = page.getByRole('dialog', { name: '按键背景 · 正常' })
  await mobileDialog.locator('canvas').waitFor()
  const closeButton = mobileDialog.getByRole('button', { name: '关闭', exact: true })
  assert.ok(await closeButton.isVisible())
  assert.ok(await mobileDialog.getByRole('button', { name: '下载 PNG…' }).isVisible())
  if (process.env.PANEL_LAYER_SCREENSHOT) await page.screenshot({ path: process.env.PANEL_LAYER_SCREENSHOT.replace('.png', '-mobile.png') })
  await closeButton.click()
  await mobileDialog.waitFor({ state: 'detached' })
  await page.locator('.ui-canvas-layer-status').click()
  await page.locator('dialog[data-variant="canvas-layers"]').getByRole('option', { name: '前景 2', exact: true }).click()
  await assertOnlyLayer('前景 2')
  assert.deepEqual(errors, [])

  const bda = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  await bda.addInitScript(() => {
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
  })
  await bda.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await bda.locator('#browser-open').setInputFiles({ name: '文字层.bda', mimeType: 'application/octet-stream',
    buffer: await readFile(new URL('../public/default-template.bda', import.meta.url)) })
  await bda.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('.canvas-wrap').classList.contains('empty'))
  const closeBda = bda.locator('#file-operation-dialog[open] #file-operation-close')
  if (await closeBda.isVisible()) await closeBda.click()
  await bda.locator('#mode').selectOption('edit', { force: true })
  const { section, slot, text } = await bda.evaluate(async () => {
    const { preview } = await import('/src/app/canvas-interaction.ts')
    const { appearance } = (await import('/src/app/bda-documents.ts')).currentBdaAppearance()
    const fore = appearance.panels.get('py_9').keys.get('KEY_B').foreStyles
    const slot = fore.findLastIndex(ref => ref.type === 'text')
    return { section: preview.keys.find(key => key.center === 'b').section, slot, text: appearance.textStyles.get(fore[slot].key).contentText }
  })
  await bda.locator('#preview-mode-trigger').hover()
  await bda.locator('[data-preview-mode="flat"]').click()
  await bda.locator(`#preview-layer-foreground-${slot + 1} [data-preview-source="preview"] [data-section="${section}"]`).click()
  const bdaRail = bda.locator('#mobile-inspector-groups')
  await bdaRail.getByRole('button', { name: '文字', exact: true }).click()
  const content = bda.locator('.key-typography-fields [data-style-field="CONTENT_TEXT"]')
  await content.waitFor()
  assert.equal(await content.inputValue(), text)
  assert.deepEqual(await bdaRail.locator('.inspector-group-label').allTextContents(), [`前景 ${slot + 1}`, '文字'])
  console.log('Panel layer previews, BDA foreground text, state isolation, replacement, undo, download and mobile dialog passed')
} finally {
  await browser.close()
  await server.close()
}
