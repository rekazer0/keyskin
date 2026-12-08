import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { decodePng } from '../src/ssf/ssf-png.ts'
import { openEditorTemplate } from '../tests/helpers/open-editor-template.mjs'

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const [mobile, legacy] of [[false, false], [false, true], [true, false]]) {
    const page = await browser.newPage({ viewport: { width: mobile ? 390 : legacy ? 940 : 1440, height: 844 },
      isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', colorScheme: mobile ? 'dark' : 'light' })
    await page.addInitScript(() => {
      localStorage.setItem('onboarding-tour-v1', 'done')
      window.showSaveFilePicker = undefined
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    page.setDefaultTimeout(10000)
    await openEditorTemplate(page, legacy ? 'official-android-bds' : 'default-android', { preview: true })
    const mode = page.locator('#mode')
    const canvas = page.locator('#preview')
    const trigger = page.locator('.ui-canvas-layer-status')
    const picker = page.locator('dialog[data-variant="canvas-layers"]')
    const option = name => picker.getByRole('option', { name, exact: true })
    const add = picker.getByRole('button', { name: '新建图层' })
    const close = () => picker.waitFor({ state: 'detached' })
    const assertLayerBackground = panelOnly => picker.evaluate((dialog, panelOnly) => {
      const background = node => {
        const { backgroundColor, backgroundImage, backgroundSize } = getComputedStyle(node)
        return [backgroundColor, backgroundImage, backgroundSize].join('|')
      }
      const source = document.querySelector(panelOnly ? '#device-shell' : '.canvas-wrap')
      return [...dialog.querySelectorAll('.ui-layer-preview-stage')].every(stage => background(stage) === background(source))
    }, panelOnly).then(matches => assert.ok(matches, 'all layer stages reuse the editor background'))
    const revision = () => page.evaluate(async () => (await import('/src/app/state.ts')).appState.archive.revision)
    const unedited = await revision()
    const screenshot = async state => {
      const dir = process.env.LAYER_PICKER_SCREENSHOTS
      if (dir) await page.screenshot({ path: join(dir, `${mobile ? 'mobile' : legacy ? 'narrow' : 'desktop'}-${state}.png`) })
    }

    assert.equal(await trigger.evaluate(button => button.hidden), true, 'interactive preview hides the layer picker')
    for (const key of ['Tab', 'Shift+Tab']) {
      await canvas.press(key)
      assert.equal(await canvas.evaluate(element => element === document.activeElement), false, 'Tab moves focus in interactive preview')
    }
    if (mobile) {
      await page.locator('#mobile-canvas-options').tap()
      const options = page.getByRole('dialog', { name: '画布选项' })
      await options.getByRole('button', { name: '编辑', exact: true }).tap()
      await options.getByRole('button', { name: '关闭', exact: true }).tap()
    } else await mode.selectOption('edit', { force: true })
    await trigger.waitFor()
    assert.equal(await picker.count(), 0, 'no modal before activating the trigger')
    assert.equal(await trigger.locator('strong').textContent(), '整体')
    await screenshot('closed')
    if (mobile) await trigger.tap()
    else await trigger.press('Enter')
    await picker.waitFor()
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
    assert.equal(await picker.locator('.ui-dialog-footer').count(), 0)
    assert.equal(await option('整体').evaluate(button => button === document.activeElement), true)
    const names = await picker.getByRole('option').allTextContents()
    assert.deepEqual(names.slice(0, 3), ['整体', '键盘背景', '按键背景'])
    const next = `前景 ${names.filter(name => name.startsWith('前景 ')).length + 1}`
    await option('整体').locator('canvas').waitFor()
    assert.equal(await option('整体').locator('canvas').evaluate(canvas =>
      canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value)), true)
    const box = await picker.boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height)
    await assertLayerBackground(false)
    await screenshot('open')

    if (mobile) {
      assert.equal(await picker.evaluate(dialog => getComputedStyle(dialog).position), 'fixed')
      const heading = await picker.locator('.ui-dialog-title').boundingBox()
      assert.ok(Math.abs(heading.x + heading.width / 2 - width / 2) < 1, 'mobile layer menu heading is centered')
      assert.ok(await picker.locator('.ui-layer-strip').evaluate(strip => strip.scrollWidth > strip.clientWidth))
      await add.tap()
      await close()
      assert.equal(await trigger.locator('strong').textContent(), `按键${next}`)
      await trigger.tap()
      assert.equal(await option(next).getAttribute('aria-selected'), 'true')
      await option('整体').tap()
      await close()
      assert.equal(await trigger.locator('strong').textContent(), '整体')

      await trigger.evaluate(async button => {
        const { openCanvasLayerPicker } = await import('/src/app/canvas-layer-picker.ts')
        openCanvasLayerPicker(button, ['overall', 'keyboard'], 'overall', false, 0, () => {})
      })
      const first = await option('整体').boundingBox()
      const last = await add.boundingBox()
      assert.ok(Math.abs(first.x + last.x + last.width - width) < 2, 'layer cards and add button center together when they fit')
      await screenshot('centered')
      await picker.getByRole('button', { name: '关闭' }).tap()
      await close()
    } else {
      await option('整体').press('ArrowRight')
      assert.equal(await option('键盘背景').getAttribute('aria-selected'), 'true')
      assert.equal(await trigger.locator('strong').textContent(), '整体', 'changing cards stages the layer')
      await page.keyboard.press('Escape')
      await close()
      assert.equal(await trigger.evaluate(button => button === document.activeElement), true)
      await trigger.click()
      await option('整体').press('ArrowRight')
      await page.mouse.click(5, 5)
      await close()
      assert.equal(await trigger.locator('strong').textContent(), '整体', 'backdrop dismissal discards selection')
      await trigger.click()
      await option('前景 1').click()
      await close()
      assert.equal(await trigger.locator('strong').textContent(), '按键前景 1')
      await mode.selectOption('preview', { force: true })
      assert.equal(await trigger.isVisible(), false)
      assert.equal(await page.locator('.ui-canvas-layer-overlay[data-layer-focus]').count(), 0, 'interactive preview restores the complete artwork')
      await mode.selectOption('edit', { force: true })
      assert.equal(await trigger.locator('strong').textContent(), '按键前景 1', 'returning to edit mode restores the active layer')
      await trigger.click()
      await option('前景 1').press('Home')
      await page.keyboard.press('Enter')
      await close()
      assert.equal(await trigger.locator('strong').textContent(), '整体', 'Enter confirms the selected card')
    }
    if (!legacy) {
      for (const background of ['dark', 'checkerboard-soft', 'checkerboard-panel', 'checkerboard']) {
        if (mobile) {
          await page.locator('#mobile-canvas-options').tap()
          const options = page.getByRole('dialog', { name: '画布选项' })
          await options.getByRole('combobox', { name: '设备与画布背景' }).selectOption(`canvas-${background}`)
          await options.getByRole('button', { name: '关闭', exact: true }).tap()
          await trigger.tap()
        } else {
          await page.locator('#device').selectOption(`canvas-${background}`)
          await trigger.click()
        }
        assert.equal(await page.locator('.canvas-wrap').getAttribute('data-background'), background)
        await assertLayerBackground(background === 'checkerboard-panel')
        await picker.getByRole('button', { name: '关闭', exact: true }).click()
        await close()
      }
    }
    assert.equal(await revision(), unedited, 'layer selection and empty slots do not write skin data')
    if (!mobile) {
      await trigger.click()
      const front = option('前景 1')
      await front.click({ button: 'right' })
      const menu = picker.getByRole('menu', { name: '前景 1操作' })
      const downloaded = page.waitForEvent('download', { timeout: 10000 })
      await menu.getByRole('menuitem', { name: '导出为 PNG…' }).click()
      await Promise.race([downloaded, page.getByRole('button', { name: '下载', exact: true }).click()])
      const file = await downloaded
      assert.match(file.suggestedFilename(), /-前景 1\.png$/)
      const png = decodePng(await readFile(await file.path()))
      const size = await page.evaluate(async () => (await import('/src/app/canvas-interaction.ts')).preview.logicalSize())
      assert.deepEqual([png.width, png.height], [size.width, size.height])
      assert.ok(png.data.some((value, index) => index % 4 === 3 && value === 0), 'PNG keeps transparent pixels')
      await page.locator('#file-operation-close').click()

      await front.press('Shift+F10')
      await menu.getByRole('menuitem', { name: '删除图层…' }).click()
      const confirmation = page.getByRole('dialog', { name: '删除「前景 1」？' })
      await confirmation.getByRole('button', { name: '取消' }).click()
      assert.equal(await revision(), unedited)
      await front.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: '删除图层…' }).click()
      const layout = () => page.evaluate(async legacy => {
        if (legacy) {
          const { appState } = await import('/src/app/state.ts')
          return appState.archive.getText(appState.layoutPath)
        }
        const { currentBdaAppearance } = await import('/src/app/bda-documents.ts')
        return [...currentBdaAppearance().bytes]
      }, legacy)
      const before = await layout()
      await confirmation.getByRole('button', { name: '删除', exact: true }).click()
      await close()
      assert.notDeepEqual(await layout(), before, await page.locator('#event-log').textContent())
      await page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())
      assert.deepEqual(await layout(), before)
    }
    if (!mobile && !legacy) {
      await page.locator('#preview-mode-trigger').hover()
      await page.locator('[data-preview-mode="3d"]').click()
      const key = page.locator('#preview-layer-background [data-preview-source="preview"] [data-section]').first()
      await key.waitFor()
      await key.press('Enter')
      assert.equal(await trigger.locator('strong').textContent(), '按键背景')
      await mode.selectOption('preview', { force: true })
      await key.press('Enter')
      assert.equal(await page.locator('#preview-exploded [aria-selected="true"], #preview-exploded [data-layer-focus]').count(), 0,
        '3D layers can only be selected in edit mode')
    }
    await page.close()
  }
  console.log('Canvas layer picker: desktop PNG export, deletion and undo, keyboard and backdrop, mobile sheet and empty slots passed')
} finally {
  await browser.close()
  await server.close()
}
