import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { strToU8, zipSync } from 'fflate'
import { dismissStartupDisclaimer } from './helpers/open-editor-template.mjs'

const files = {
  'skin/port/gen.ini': '[PANEL]\nSIZE=320,200\n',
  'skin/port/py_26.ini': '[PANEL]\nKEY_NUM=4\n[KEY1]\nVIEW_RECT=0,0,160,200\nCENTER=q\nBACK_STYLE=1\nSTAT_STYLE=S0_1\n[KEY2]\nVIEW_RECT=0,0,160,200\nCENTER=q\nBACK_STYLE=1\n[KEY3]\nVIEW_RECT=160,0,160,200\nCENTER=F39\nBACK_STYLE=2\nSTAT_STYLE=S27_2 | S21_3 | S0_1\n[KEY4]\nVIEW_RECT=160,0,160,200\nCENTER=F39\nBACK_STYLE=2\n[TIP1]\nCENTER=F39\nBACK_STYLE=3\n[TIP2]\nCENTER=F39\nBACK_STYLE=4\n[TIP3]\nCENTER=F39\nBACK_STYLE=5\nFORE_STYLE=6\n',
  'skin/res/default.css': '[STYLE1]\nNM_COLOR=00FF00\nHL_COLOR=00FF00\n[STYLE2]\nNM_COLOR=0000FF\nHL_COLOR=0000FF\n[STYLE3]\nNM_COLOR=FF0000\n[STYLE4]\nNM_COLOR=FFFF00\nHL_COLOR=FFFF00\n[STYLE5]\nNM_COLOR=0084FF\nHL_COLOR=0084FF\n[STYLE6]\nSHOW=搜索\nNM_COLOR=FFFFFF\nFONT_SIZE=24\n',
}
const server = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 's0-layers.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])))) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('.canvas-wrap').classList.contains('empty'))
  await page.locator('#file-operation-dialog').waitFor({ state: 'hidden' })
  await page.evaluate(async () => (await import('/src/app/navigation.ts')).selectFile('light/skin/port/py_26.ini'))
  const inspect = () => page.evaluate(async () => {
    const { preview } = await import('/src/app/canvas-interaction.ts')
    const { appState } = await import('/src/app/state.ts')
    await preview.whenDrawn()
    const canvas = preview.canvas
    const pixel = x => Array.from(canvas.getContext('2d').getImageData(Math.floor(x * canvas.width / preview.panelWidth), Math.floor((40 + preview.panelTopInset) * canvas.height / preview.surfaceHeight), 1, 1).data)
    const box = canvas.getBoundingClientRect()
    return {
      colors: [pixel(80), pixel(240)], revision: appState.archive.revision,
      point: { x: box.left + 80 * box.width / preview.panelWidth, y: box.top + (100 + preview.panelTopInset) * box.height / preview.surfaceHeight },
      enterX: box.left + 240 * box.width / preview.panelWidth,
    }
  })
  const idle = await inspect()
  assert.deepEqual(idle.colors, [[0, 255, 0, 255], [0, 0, 255, 255]], 'S0 layers retain their own backgrounds instead of the red enter TIP')
  await page.getByRole('button', { name: '交互预览', exact: true }).click()
  await page.mouse.click(idle.point.x, idle.point.y)
  await page.waitForFunction(() => document.querySelector('#event-log').textContent.includes('CENTER · q'))
  const statePicker = page.locator('#skin-state')
  assert.deepEqual(await statePicker.locator('optgroup[label="输入场景"] option').allTextContents(), ['搜索（S21）', '发送（S27）'])
  await statePicker.selectOption({ label: '搜索（S21）' })
  assert.equal(await page.locator('.skin-state-value').textContent(), '搜索')
  const searching = await inspect()
  assert.deepEqual(searching.colors, [[0, 255, 0, 255], [0, 132, 255, 255]], 'S21 uses the search TIP background')
  await page.mouse.click(searching.point.x, searching.point.y)
  assert.equal(await statePicker.inputValue(), '21', 'typing preserves the search scene')
  await page.mouse.click(searching.enterX, searching.point.y)
  assert.match(await page.locator('#event-log').textContent(), /F39 → 搜索/)
  assert.equal(await page.locator('#simulated-output').inputValue(), '', 'search does not insert a newline')
  for (const [state, color] of [['27', [255, 255, 0, 255]], ['0', [0, 0, 255, 255]], ['', [0, 0, 255, 255]]]) {
    await statePicker.selectOption(state, { force: true })
    const current = await inspect()
    assert.deepEqual(current.colors, [[0, 255, 0, 255], color], `state ${state || 'default'} changes only the enter key`)
    assert.equal(current.revision, idle.revision, 'previewing states leaves the archive unchanged')
  }
  const normal = await inspect()
  await page.mouse.click(normal.enterX, normal.point.y)
  assert.equal(await page.locator('#simulated-output').inputValue(), '\n')
  assert.deepEqual(errors, [])
  console.log('S0 layers, S21 search, S27 send and default return checks passed')
} finally {
  await browser.close()
  await server.close()
}
