import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { ssfFixture } from '../tests/helpers/ssf-fixture.mjs'

function solidPng(width, height, rgba) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i)
  return encodePng({ width, height, data })
}

function gridPng(width, height, cells, rgba) {
  const data = new Uint8Array(width * height * 4)
  for (const [cx, cy, cw, ch] of cells) {
    for (let y = cy; y < cy + ch; y++) {
      for (let x = cx; x < cx + cw; x++) {
        data.set(rgba, (y * width + x) * 4)
      }
    }
  }
  return encodePng({ width, height, data })
}

const skin = zipSync({
  'skin/port/gen.ini': strToU8('[PANEL]\nSIZE=420,200\n[CAND]\nVIEW_RECT=0,0,420,60\n'),
  'skin/port/py_26.ini': strToU8(
    '[PANEL]\nSIZE=420,200\nBACK_STYLE=4\nKEY_NUM=2\n'
    + '[KEY1]\nVIEW_RECT=20,20,160,160\nCENTER=q\nBACK_STYLE=1\nFORE_STYLE=2,3\n'
    + '[KEY2]\nVIEW_RECT=220,20,160,160\nCENTER=w\nBACK_STYLE=1\nFORE_STYLE=2,3\n',
  ),
  'skin/port/cand.ini': strToU8('[CAND]\nVIEW_RECT=0,0,420,60\nBACK_STYLE=4\n'),
  'skin/res/default.css': strToU8(
    '[STYLE1]\nNM_COLOR=2277BB\nHL_COLOR=AA2233\n'
    + '[STYLE2]\nSHOW=Q\nFONT_SIZE=20\n'
    + '[STYLE3]\nNM_IMG=marker,1\n'
    + '[STYLE4]\nNM_COLOR=007733\n',
  ),
  'skin/res/marker.til': strToU8('[IMG1]\nSOURCE_RECT=0,0,16,16\n'),
  'skin/res/marker.png': solidPng(16, 16, [240, 20, 140, 255]),
})

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41896, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  await page.addInitScript(() => {
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('keyskin-disclaimer-shown', '1')
    localStorage.setItem('source-directory-enabled', 'false')
  })

  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.locator('#browser-open').setInputFiles({ name: '样式融合.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(skin) })
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const closeOp = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await closeOp.isVisible()) await closeOp.click()
  await page.locator('#mode').selectOption('edit', { force: true })
  await page.locator('#device').selectOption('canvas-checkerboard', { force: true })
  await page.evaluate(async () => (await import('/src/app/navigation.ts')).selectFile('light/skin/port/py_26.ini'))

  const readLayout = () => page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    return {
      layout: appState.archive.getText(appState.layoutPath),
      revision: appState.archive.revision,
      undo: appState.undoStack.length,
    }
  })

  // 1. 工具菜单入口打开 + 自动同步当前画布前景层（前景 2）
  const preview = page.locator('#preview')
  const layerName = page.locator('.ui-canvas-layer-status strong')
  const tabTo = async label => {
    await page.keyboard.press('Tab')
    await layerName.filter({ hasText: new RegExp(`^${label}$`) }).waitFor()
  }
  await preview.focus()
  await tabTo('键盘背景')
  await tabTo('按键背景')
  await tabTo('按键前景 1')
  await tabTo('按键前景 2')

  await page.locator('#workspace-tools-open').click()
  const toolButton = page.locator('[data-workspace-tool="replace-layout-image"]')
  await toolButton.waitFor({ state: 'visible' })
  await toolButton.click()

  const dialog = page.locator('#layout-image-dialog')
  await dialog.waitFor({ state: 'visible' })
  assert.equal(await dialog.locator('input[name="layout-image-target"][value="fore-normal"]').isChecked(), true, 'syncs active foreground layer target')
  assert.equal(await dialog.locator('#layout-image-foreground-slot').inputValue(), '1', 'syncs active foreground slot 2')

  // 上传单键素材图 -> 自动识别为单键平铺模式
  const tile = solidPng(48, 48, [20, 200, 120, 255])
  await dialog.locator('#layout-image-open').setInputFiles({ name: 'single-key.png', mimeType: 'image/png', buffer: Buffer.from(tile) })
  await page.waitForFunction(() => !document.querySelector('#layout-image-apply')?.disabled)
  assert.equal(await dialog.locator('[data-layout-image-config="single"]').getAttribute('aria-pressed'), 'true', 'auto-selects single-key tiling for single artwork')
  assert.match(await dialog.locator('#layout-image-size').textContent(), /48 × 48 · 单键素材/)

  // 切到按键背景 + 布局跟随图片（2 格变 3 格），验证预览识别与布局改写 + 一步撤销
  await dialog.locator('label:has(input[value="key-normal"])').click()
  const threeCells = gridPng(320, 120, [[10, 10, 80, 90], [110, 10, 80, 90], [210, 10, 80, 90]], [230, 80, 40, 255])
  await dialog.locator('#layout-image-open').setInputFiles({ name: 'three-keys.png', mimeType: 'image/png', buffer: Buffer.from(threeCells) })
  await page.waitForFunction(() => /320 × 120 · 识别到 3 个按键区域/.test(document.querySelector('#layout-image-size')?.textContent ?? ''))
  await dialog.locator('[data-layout-image-config="layout-follows-image"]').click()
  assert.equal(await dialog.locator('[data-layout-image-config="layout-follows-image"]').getAttribute('aria-pressed'), 'true')
  const beforeFollow = await readLayout()
  await dialog.locator('#layout-image-apply').click()
  await dialog.waitFor({ state: 'hidden' })
  const afterFollow = await readLayout()
  assert.match(afterFollow.layout, /SIZE=320,120/)
  assert.match(afterFollow.layout, /\[KEY3\]/)
  assert.equal(afterFollow.undo, beforeFollow.undo + 1)

  // 一步撤销还原 2 键和 420,200 尺寸
  await page.locator('#desktop-undo').click()
  const afterUndo = await readLayout()
  assert.match(afterUndo.layout, /SIZE=420,200/)
  assert.doesNotMatch(afterUndo.layout, /\[KEY3\]/)

  // 2. 按住 Alt 拖入画布 -> 携带图片和目标直接打开融合工具弹窗
  await preview.focus()
  await page.keyboard.press('Tab') // 回到整体
  await page.locator('.ui-canvas-layer-status strong').filter({ hasText: '整体' }).waitFor()
  const box = await preview.boundingBox()
  await page.evaluate(({ bytes, x, y }) => {
    const file = new File([new Uint8Array(bytes)], 'alt-drop.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const target = document.elementFromPoint(x, y)
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, altKey: true, dataTransfer: dt }))
  }, { bytes: [...threeCells], x: box.x + box.width * 0.25, y: box.y + box.height * 0.5 })

  await dialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => /320 × 120 · 识别到 3 个按键区域/.test(document.querySelector('#layout-image-size')?.textContent ?? ''))
  assert.equal(await dialog.locator('input[name="layout-image-target"][value="key-normal"]').isChecked(), true)
  await dialog.locator('[data-layout-image-config="image-follows-layout"]').click()
  await dialog.locator('#layout-image-apply').click()
  await dialog.waitFor({ state: 'hidden' })
  const afterAltDrop = await readLayout()
  assert.match(afterAltDrop.layout, /SIZE=420,200/, 'image-follows-layout keeps layout size')
  assert.doesNotMatch(afterAltDrop.layout, /\[KEY3\]/, 'image-follows-layout keeps key count')

  // 3. 图层选择器右键菜单「替换样式…」-> 直接带对应图层打开弹窗
  await page.locator('.ui-canvas-layer-status').click()
  const layerDialog = page.getByRole('dialog', { name: '图层', exact: true })
  await layerDialog.waitFor({ state: 'visible' })
  await layerDialog.getByRole('option', { name: '键盘背景' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '替换样式…' }).click()
  await dialog.waitFor({ state: 'visible' })
  assert.equal(await dialog.locator('input[name="layout-image-target"][value="panel"]').isChecked(), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // 3.5 检查器「图层样式」预览弹窗里的「替换样式…」-> 带当前层和按下状态打开弹窗
  await page.locator('#mobile-inspector-groups').getByRole('button', { name: '图层样式', exact: true }).click()
  await page.locator('#panel-layer-styles').getByRole('button', { name: '按键背景 · 按下', exact: true }).click()
  const layerPreviewDialog = page.getByRole('dialog', { name: '按键背景 · 按下' })
  await layerPreviewDialog.waitFor({ state: 'visible' })
  await layerPreviewDialog.getByRole('button', { name: '替换样式…' }).click()
  await dialog.waitFor({ state: 'visible' })
  assert.equal(await dialog.locator('input[name="layout-image-target"][value="key-highlight"]').isChecked(), true, 'layer preview entry preselects pressed key background')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  // 4. 固定布局格式（SSF）隐藏「布局跟随图片」
  await page.locator('#browser-open').setInputFiles({ name: 'fixed.ssf', mimeType: 'application/octet-stream', buffer: Buffer.from(ssfFixture()) })
  await page.getByRole('button', { name: '不导出', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.dataset.archiveFormat === 'ssf' && !document.querySelector('#open').disabled)
  await page.locator('#mode').selectOption('edit', { force: true })
  await page.locator('#workspace-tools-open').click()
  await page.locator('[data-workspace-tool="replace-layout-image"]').click()
  await dialog.waitFor({ state: 'visible' })
  await dialog.locator('label:has(input[value="key-normal"])').click()
  assert.equal(await dialog.locator('[data-layout-image-config="layout-follows-image"]').isVisible(), false, 'SSF hides layout-follows-image')
  assert.equal(await dialog.locator('[data-layout-image-config="image-follows-layout"]').isVisible(), true, 'SSF keeps image-follows-layout')
  assert.equal(await dialog.locator('[data-layout-image-config="single"]').isVisible(), true, 'SSF keeps single-key tiling')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })

  assert.deepEqual(errors, [])
  console.log('PASS layout-image fusion: tools dialog, layer sync, single-key tiling, layout/image follow, Alt-drop, layer picker entry, SSF fixed layout')
} finally {
  await browser.close()
  await server.close()
}
