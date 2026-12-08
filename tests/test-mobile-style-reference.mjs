import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { bdsFixture } from './helpers/baidu-fixture.mjs'
import { dismissStartupDisclaimer } from './helpers/open-editor-template.mjs'

const root = new URL('..', import.meta.url).pathname
const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 41874, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' })
const errors = []
page.on('pageerror', error => errors.push(error.message))
const files = unzipSync(bdsFixture())
const layout = 'light/port/py_26.ini'
const styles = 'light/res/default.css'
files[layout] = strToU8(strFromU8(files[layout]).replace('[KEY1]', '[KEY1]\nANIM_STYLE=7\nSOUND_STYLE=8'))
files[styles] = strToU8(`${strFromU8(files[styles])}\n[STYLE7]\nPRESS_ANIM=1\n[STYLE8]\nPRESS_SOUND_PATH=a.wav\n`)
files['light/res/a.wav'] = new Uint8Array(44)
const dialog = page.locator('dialog[data-variant="style-reference"]')
const picker = page.frameLocator('#picker-frame')
const box = locator => locator.evaluate(node => node.getBoundingClientRect().toJSON())
const labels = '.ui-style-state-label'
const checkStateLabels = async () => {
  const preview = dialog.locator('.ui-style-ref-states')
  const frame = await box(preview)
  assert.deepEqual(await preview.locator(labels).allTextContents(), ['正常', '按下'])
  for (const state of ['normal', 'pressed']) {
    const cell = preview.locator(`[data-state="${state}"]`)
    const [art, label] = await Promise.all([box(cell.locator('canvas')), box(cell.locator(labels))])
    assert.ok(label.height > 0 && Math.abs(label.bottom - frame.bottom) <= 1, '状态文字在预览框内底部')
    assert.ok(Math.abs(label.top - art.bottom) <= 1 && label.left === art.left && label.right === art.right, '状态文字紧贴各自的预览')
  }
}
const checkCard = async (card, title) => {
  const trigger = card.getByRole('button', { name: new RegExp(title) })
  const cardBox = await box(card)
  const rowWidth = await card.evaluate(node => node.closest('.style-reference-field').getBoundingClientRect().width)
  assert.ok(Math.abs(cardBox.width - rowWidth) <= 1, '卡片占满属性行')
  assert.equal(await card.getByRole('button').count(), 1, '整卡是唯一入口')
  assert.equal(await card.locator('.ui-style-remove, :scope > .ui-icon-button').filter({ visible: true }).count(), 0, '没有移除按钮')
  const size = await box(trigger)
  assert.ok(Math.abs(size.width - cardBox.width) <= 2 && Math.abs(size.height - cardBox.height) <= 2)
  return trigger
}
const state = () => page.evaluate(async () => {
  const { appState } = await import('/src/app/state.ts')
  const { styleConfigDocument } = await import('/src/app/style-picker.ts')
  const doc = styleConfigDocument()
  return { undo: appState.undoStack.length, back: document.querySelector('#quick-inspector .ui-style-ref-list > [data-key-field="BACK_STYLE"]').value,
    normal: doc.get('STYLE2', 'NM_IMG'), pressed: doc.get('STYLE2', 'HL_IMG') }
})
try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'styles.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled && (!document.querySelector('#file-operation-dialog').open || !document.querySelector('#file-operation-close').disabled))
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.evaluate(async () => {
    const { selectChoice, setMobilePane } = await import('/src/app/mobile-layout.ts')
    const { selectFile } = await import('/src/app/navigation.ts')
    const { appState } = await import('/src/app/state.ts')
    const { populateKeyInspector } = await import('/src/app/key-inspector.ts')
    const { resizeMobileInspector } = await import('/src/app/mobile-inspector.ts')
    await selectChoice(document.querySelector('#mode'), 'edit')
    selectFile('light/skin/port/py_26.ini', 'overview')
    appState.selectedKeySections = ['KEY1']
    populateKeyInspector()
    setMobilePane('inspector')
    resizeMobileInspector(90)
  })
  const groups = page.locator('#mobile-inspector-groups')
  const cards = key => page.locator('#quick-inspector .ui-style-ref-list').filter({ has: page.locator(`:scope > input[data-key-field="${key}"]`) }).locator(':scope > .ui-style-ref')
  await groups.getByRole('button', { name: '样式', exact: true }).click()
  const image = await checkCard(cards('BACK_STYLE'), '图片样式')
  const text = await checkCard(cards('FORE_STYLE').first(), '文字样式')
  const layers = await cards('FORE_STYLE').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
  assert.ok(layers[1].top >= layers[0].bottom && layers[1].width === layers[0].width, '每个前景独占一行')
  const before = await state()
  for (const x of [8, (await box(image)).width - 8]) {
    await image.tap({ position: { x, y: 28 } })
    await dialog.waitFor({ state: 'visible' })
    assert.equal(await dialog.getAttribute('aria-label'), '图片样式')
    assert.equal(await dialog.locator('canvas').count(), 2, '弹窗保留正常与按下真实预览')
    await checkStateLabels()
    assert.equal(await dialog.getByRole('button', { name: '更换正常切片' }).isVisible(), true)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  assert.equal(await cards('BACK_STYLE').locator(labels).count(), 0, '关闭预览后不在引用卡上显示状态文字')
  assert.deepEqual(await state(), before, '打开和取消预览不写回')
  await text.press('Enter')
  assert.equal(await dialog.getAttribute('aria-label'), '文字样式')
  assert.equal(await dialog.locator('canvas').count(), 2)
  await checkStateLabels()
  assert.equal(await dialog.getByRole('button', { name: '更换样式', exact: true }).isVisible(), true)
  assert.equal(await dialog.getByRole('button', { name: /切片/ }).count(), 0)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })

  const output = `${root}.ui-current/mobile-style-reference`
  mkdirSync(output, { recursive: true })
  await page.screenshot({ path: `${output}/cards.png` })
  await image.tap()
  await page.screenshot({ path: `${output}/preview.png` })
  await dialog.getByRole('button', { name: '更换样式', exact: true }).tap()
  await picker.locator('.ui-style-card[data-style-id="6"]').tap()
  await picker.getByRole('button', { name: '更换', exact: true }).tap()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), { ...before, back: '6', undo: before.undo + 1 })
  await page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())
  await image.tap()
  await dialog.getByRole('button', { name: '更换按下切片', exact: true }).tap()
  await picker.locator('.ui-image-card[data-path$="/bg.png"]').tap()
  await picker.locator('#picker-canvas').tap({ position: { x: 1, y: 1 } })
  await picker.locator('#picker-apply').tap()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), { ...before, pressed: 'bg,0', undo: before.undo + 1 })

  await groups.getByRole('button', { name: /^(动效|动画)$/ }).tap()
  await (await checkCard(cards('ANIM_STYLE'), '动画样式')).tap()
  assert.equal(await dialog.getAttribute('aria-label'), '动画样式')
  assert.ok(await dialog.locator('.ui-animation-player').count())
  assert.equal(await dialog.locator(labels).count(), 0)
  await dialog.getByRole('button', { name: '更换动画样式', exact: true }).tap()
  await page.getByRole('dialog', { name: '选择动画', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '选择动画', exact: true }).waitFor({ state: 'hidden' })
  await groups.getByRole('button', { name: '音效', exact: true }).tap()
  await (await checkCard(cards('SOUND_STYLE'), '音效样式')).tap()
  assert.equal(await dialog.getAttribute('aria-label'), '音效样式')
  assert.equal(await dialog.locator(labels).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '试听', exact: true }).isVisible(), true)
  await dialog.getByRole('button', { name: '更换音效文件', exact: true }).tap()
  await page.getByRole('dialog', { name: '选择音效', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS mobile style references: full-row tap targets, shared previews, replace style/slice and undo, animation and sound pickers')
} finally {
  await browser.close()
  await server.close()
}
