import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { dismissStartupDisclaimer } from './helpers/open-editor-template.mjs'
import { ssfFixture } from '../tests/helpers/ssf-fixture.mjs'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { pngSize } from '../src/png-size.ts'

const path = '1080/status1/phoneSkin.ini'
const section = 'SMA_Key26Bg_Q'
const files = unzipSync(ssfFixture())
const data = new Uint8Array(98 * 142 * 4)
for (let y = 0; y < 142; y++) for (let x = 0; x < 98; x++) data.set([x * 2, y, (x + y) % 256, 255], (y * 98 + x) * 4)
files['1080/status1/26keyq.png'] = encodePng({ width: 98, height: 142, data })
files[path] = strToU8(strFromU8(files[path]).replace(`[${section}]\n`, `[${section}]\nDISABLED=26keyq.png,2,96,3,139\nNORMAL_ON=26fn.png,1,97,1,141\nPRESSED_ON=26keyq_press.png,2,96,3,139\n`))
for (const name of Object.keys(files)) if (name.startsWith('1080/status1/')) files[name.replace('1080/', '720/')] = files[name]

const server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { host: '127.0.0.1', port: 41967, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))

const atlas = page.locator('#atlas-editor-dialog[open]')
const button = (name) => atlas.getByRole('button', { name, exact: true })
const state = () => page.evaluate(async ({ path, section }) => {
  const { appState } = await import('/src/app/state.ts')
  const { ssfDocument } = await import('/src/app/ssf-documents.ts')
  const imgBytes = appState.archive.getBytes('1080/status1/26keyq.png')
  return {
    text: appState.archive.getText(path),
    undo: appState.undoStack.length,
    bgRef: ssfDocument(path).get('Key_Q', 'BG_IMAGES'),
    imgBytesLen: imgBytes?.length ?? 0,
    imgBytes: imgBytes ? Array.from(imgBytes.slice(0, 32)) : [],
    values: Object.fromEntries(['NORMAL', 'PRESSED', 'DISABLED', 'NORMAL_ON', 'PRESSED_ON'].map(key => [key, ssfDocument(path).get(section, key)])),
    twin: ssfDocument(path.replace('1080/', '720/')).get(section, 'NORMAL'),
    names: appState.archive.names(),
  }
}, { path, section })
const selectKeys = (actions, board = 'py_26') => page.evaluate(async ({ actions, board }) => {
  const { selectFile } = await import('/src/app/navigation.ts')
  const { appState } = await import('/src/app/state.ts')
  const { preview } = await import('/src/app/canvas-interaction.ts')
  selectFile(`light/skin/port/${board}.ini`)
  await preview.whenDrawn()
  appState.selectedKeySections = actions.map(action => preview.keys.find(key => key.center === action).section)
  ;(await import('/src/app/key-inspector.ts')).populateKeyInspector()
}, { actions, board })
const undo = () => page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())

try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'image-editor.ssf', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.getByRole('button', { name: '编辑模式', exact: true }).click()
  await selectKeys(['q'])

  // 1. Verify SSF key rail groups follow Baidu grouping & hide unsupported Layout / Baidu Gesture cross.
  const railLabels = await page.locator('#mobile-inspector-groups .inspector-group-label').allTextContents()
  assert.deepEqual(railLabels, ['样式', '文字', '动画', '音效', '手势'], 'SSF key groups reuse Baidu grouping without unsupported 布局/按键')
  assert.equal(await page.locator('.key-layout-fields').isHidden(), true, 'unsupported key layout is hidden for SSF')
  assert.equal(await page.locator('.key-gesture-fields').isHidden(), true, 'unsupported Baidu 6-way gesture cross is hidden for SSF')

  // 2. Verify stacked SSF style reference card layout: full-width Normal|Pressed previews with filenames underneath.
  const styleGroup = page.locator('#document-fields [data-inspector-group-label="样式"]')
  const bgRow = styleGroup.locator('[data-document-key="BG_IMAGES"]')
  const bgCard = bgRow.locator('.ui-style-ref[data-variant="stacked"]')
  assert.equal(await bgCard.count(), 1, 'SSF background uses stacked full-width card')
  const cardBox = await bgCard.boundingBox()
  const statesBox = await bgCard.locator('.ui-style-ref-states').boundingBox()
  const captionsBox = await bgCard.locator('.ui-style-ref-captions').boundingBox()
  assert.ok(statesBox.width >= cardBox.width - 16, `Normal+Pressed previews span full card width (${statesBox.width} / ${cardBox.width})`)
  assert.ok(captionsBox.y >= statesBox.y + statesBox.height - 2, 'filenames sit directly below the state previews')
  assert.deepEqual(await bgCard.locator('.ui-style-ref-captions input').evaluateAll(inputs => inputs.map(i => i.value)), ['26keyq.png', '26keyq_press.png'])
  assert.equal(await bgRow.locator('.ui-style-ref-meta[data-variant="inline"] input').inputValue(), section)

  const before = await state()

  // 3. Inline style switcher opens "全部样式" in shared picker.html and cancel leaves state untouched.
  await bgRow.locator('.ui-style-ref-action').click()
  const picker = page.frameLocator('#picker-frame')
  await picker.locator(`.ui-style-card[data-style-id="${section}"][aria-selected="true"]`).waitFor()
  await picker.locator('#picker-close').click()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), before)

  // 4. Cmd/Ctrl + click quickly replaces that state's image (same interaction as Baidu).
  await bgCard.locator('.ui-style-state[data-state="pressed"]').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  const resources = page.frameLocator('#picker-frame')
  await resources.locator('.ui-image-card[data-path$="/26fn.png"]').first().click()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  const replaced = await state()
  assert.equal(replaced.values.NORMAL, before.values.NORMAL)
  assert.match(replaced.values.PRESSED, /^26fn\.png,/)
  assert.equal(replaced.undo, before.undo + 1)
  await undo()
  assert.deepEqual(await state(), before)

  // 5. Normal click opens Baidu's shared "编辑切片" dialog!
  await bgCard.locator('.ui-style-state[data-state="normal"]').click()
  await atlas.locator('#atlas-canvas').waitFor()
  await page.waitForFunction(() => document.querySelector('#workspace-image')?.naturalWidth === 98)
  // Multi-slice tools are hidden for SSF whole images.
  assert.equal(await atlas.locator('#new-tile').isHidden(), true)
  assert.equal(await atlas.locator('#duplicate-tile').isHidden(), true)
  assert.equal(await atlas.locator('#delete-tile').isHidden(), true)
  assert.equal(await atlas.locator('#atlas-auto-slice').isHidden(), true)
  assert.equal(await atlas.locator('.mobile-atlas-slices').isHidden(), true)
  assert.equal(await atlas.locator('#atlas-upload').isVisible(), true)

  // Verify initial source size (98x142) and initial 9-slice margins (left=2, top=3, right=2, bottom=3).
  const srcInputs = atlas.locator('input[data-tile-source]')
  const innerInputs = atlas.locator('input[data-tile-inner]')
  assert.deepEqual(await srcInputs.evaluateAll(i => i.map(el => el.value)), ['0', '0', '98', '142'])
  assert.deepEqual(await innerInputs.evaluateAll(i => i.map(el => el.value)), ['2', '3', '2', '3'])
  const stretchToggle = atlas.getByRole('switch', { name: '按九宫格拉伸' })
  assert.equal(await stretchToggle.isChecked(), true)
  assert.equal(await atlas.locator('#tile-preview-guides').getByRole('slider').count(), 4)

  // 6. Test 9-slice stretch editing + undo/redo inside dialog + save (one undo step + linked states!).
  await innerInputs.nth(0).fill('10')
  await innerInputs.nth(0).press('Tab')
  assert.deepEqual(await state(), before, 'draft edits do not write to archive before save')
  await button('撤销').click()
  assert.equal(await innerInputs.nth(0).inputValue(), '2')
  await button('重做').click()
  assert.equal(await innerInputs.nth(0).inputValue(), '10')
  await button('保存').click()
  await atlas.waitFor({ state: 'hidden' })
  const stretched = await state()
  assert.equal(stretched.undo, before.undo + 1, 'saving stretch is one undo step')
  assert.equal(stretched.values.NORMAL, '26keyq.png,10,96,3,139')
  assert.equal(stretched.values.DISABLED, '26keyq.png,10,96,3,139', 'matching linked state follows')
  assert.equal(stretched.values.PRESSED, before.values.PRESSED)
  assert.equal(stretched.values.NORMAL_ON, before.values.NORMAL_ON)
  assert.equal(stretched.twin, before.twin, 'other resolution retains its own coordinates')
  await undo()
  assert.deepEqual(await state(), before)

  // 7. Test image resizing (crop/expand PNG!) via shared Baidu resize code + one-step undo!
  await bgCard.locator('.ui-style-state[data-state="normal"]').click()
  await atlas.locator('#atlas-canvas').waitFor()
  await page.waitForFunction(() => document.querySelector('#workspace-image')?.naturalWidth === 98)
  await srcInputs.nth(2).fill('120')
  await srcInputs.nth(2).press('Tab')
  assert.deepEqual(await srcInputs.evaluateAll(i => i.map(el => el.value)), ['0', '0', '120', '142'])
  assert.deepEqual(await state(), before, 'resizing stays staged in draft')
  await button('撤销').click()
  assert.deepEqual(await srcInputs.evaluateAll(i => i.map(el => el.value)), ['0', '0', '98', '142'])
  await button('重做').click()
  await button('保存').click()
  await atlas.waitFor({ state: 'hidden' })
  const resized = await state()
  assert.equal(resized.undo, before.undo + 1, 'image resize + stretch saves in one undo step')
  const newSize = await page.evaluate(async () => {
    const { appState } = await import('/src/app/state.ts')
    const { pngSize } = await import('/src/png-size.ts')
    return pngSize(appState.archive.getBytes('1080/status1/26keyq.png'))
  })
  assert.deepEqual(newSize, [120, 142], 'resized PNG bytes were written to archive')
  await undo()
  assert.deepEqual(await state(), before, 'undo restores original PNG bytes and INI')

  // 8. Test "另存为新样式" (Save As New Style) with modified image + stretch!
  await bgCard.locator('.ui-style-state[data-state="normal"]').click()
  await atlas.locator('#atlas-canvas').waitFor()
  await page.waitForFunction(() => document.querySelector('#workspace-image')?.naturalWidth === 98)
  await srcInputs.nth(2).fill('110')
  await srcInputs.nth(2).press('Tab')
  await innerInputs.nth(0).fill('8')
  await innerInputs.nth(0).press('Tab')
  await button('另存为新样式').click()
  await atlas.waitFor({ state: 'hidden' })
  const savedAs = await state()
  assert.equal(savedAs.undo, before.undo + 1)
  assert.equal(savedAs.bgRef, 'SMA_Key26Bg_Q_copy', 'Key_Q points to new section')
  assert.equal(savedAs.values.NORMAL, before.values.NORMAL, 'original section is untouched')
  assert.deepEqual(savedAs.imgBytes, before.imgBytes, 'original PNG is untouched')
  assert.ok(savedAs.names.includes('1080/status1/26keyq_copy.png'), 'copied resized PNG is saved')
  await undo()
  assert.deepEqual(await state(), before, 'one undo restores Save As New Style completely')

  // 9. Test toggling 9-slice OFF clears stretch band on save.
  await bgCard.locator('.ui-style-state[data-state="normal"]').click()
  await atlas.locator('#atlas-canvas').waitFor()
  await stretchToggle.uncheck()
  await button('保存').click()
  await atlas.waitFor({ state: 'hidden' })
  assert.equal((await state()).values.NORMAL, '26keyq.png')
  await undo()
  assert.deepEqual(await state(), before)

  // 10. Test ← "全部样式" returns to SSF style chooser without modifying state.
  await bgCard.locator('.ui-style-state[data-state="normal"]').click()
  await atlas.locator('#atlas-canvas').waitFor()
  await button('全部样式').click()
  await picker.locator(`.ui-style-card[data-style-id="${section}"][aria-selected="true"]`).waitFor()
  await picker.locator('#picker-close').click()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), before)

  // 11. Verify candidate bar has NO unsupported Layout group in SSF, and mobile 390px renders stacked card cleanly.
  await page.locator('#candidate-area').click()
  await page.locator('#mobile-inspector-groups .inspector-group-label', { hasText: '输入区' }).waitFor()
  const candLabels = await page.locator('#mobile-inspector-groups .inspector-group-label').allTextContents()
  assert.equal(candLabels.includes('布局'), false, 'SSF candidate bar hides unsupported 布局 group')
  assert.deepEqual(candLabels, ['样式', '文字', '输入区', '图标'])

  // Verify mobile 390px layout for SSF stacked style card (no horizontal overflow).
  await selectKeys(['q'])
  await page.setViewportSize({ width: 390, height: 844 })
  await bgCard.waitFor()
  assert.equal(await bgCard.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'stacked style card fits 390px mobile sheet')
  await page.setViewportSize({ width: 1440, height: 900 })

  assert.deepEqual(errors, [])
  console.log('PASS SSF unified inspector, stacked full-width cards, shared Baidu slice editor (stretch/resize/save/save-as/undo), and capability filtering!')
} catch (error) {
  await page.screenshot({ path: '/tmp/keyskin-ssf-image-editor-failure.png' }).catch(() => {})
  throw error
} finally {
  await browser.close()
  await server.close()
}
