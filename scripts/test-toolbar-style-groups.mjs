import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { SkinArchive } from '../src/skin.ts'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { dismissStartupDisclaimer, expandMobileInspector } from '../tests/helpers/open-editor-template.mjs'

const path = 'light/skin/port/cand1.cnd'
const source = '[CAND]\n[ICON2]\nKEY=F14\nSIZE=772,120\nBACK_STYLE=2990\n[SWITCH]\nNML_BACK_STYLE=2990\nNML_FONT_STYLE=267\nSEL_FONT_STYLE=3\n'
const archive = SkinArchive.open(bdsFixture())
archive.setText(path, source)
const cssPath = 'light/skin/res/default.css'
const css = `${archive.getText(cssPath)}\n[STYLE267]\nFONT_SIZE=42\nFONT_WEIGHT=450\nNM_COLOR=4A4A4B\nHL_COLOR=0097FF\n`
archive.setText(cssPath, css)
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41957, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, hasTouch: true })
  await page.goto(server.resolvedUrls.local[0])
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'toolbar.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(archive.toBytes('bds')) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.getByRole('button', { name: '编辑模式', exact: true }).click()
  await page.evaluate(async path => {
    const { selectFile } = await import('/src/app/navigation.ts')
    const { appState } = await import('/src/app/state.ts')
    const { populateKeyInspector } = await import('/src/app/key-inspector.ts')
    selectFile(path)
    appState.selectedCandidate = 'parts'
    appState.selectedToolbarSections = ['ICON2']
    populateKeyInspector()
  }, path)

  const rail = page.locator('#mobile-inspector-groups')
  const tab = label => rail.getByRole('button', { name: label, exact: true })
  const group = label => page.locator(`#document-fields > section[data-inspector-group-label="${label}"]`)
  const row = (label, key) => group(label).locator(`[data-document-key="${key}"]`)
  await tab('布局').press('Enter')
  for (const key of ['SIZE', 'POS', 'FIX_SIZE', 'PADDING', 'STAT_STYLE']) assert.equal(await row('布局', key).isVisible(), true)
  await tab('样式').press('Enter')
  for (const key of ['BACK_STYLE', 'FORE_STYLE', 'SOUND_STYLE', 'TEXT_STYLE']) {
    assert.equal(await row('布局', key).count(), 0)
    assert.equal(await row('样式', key).isVisible(), true)
  }
  assert.equal(await row('样式', 'NML_BACK_STYLE').isVisible(), true)
  for (const [key, text] of [['NML_FONT_STYLE', '键设 Aa'], ['SEL_FONT_STYLE', '中']]) {
    for (const state of ['正常', '按下']) {
      const sample = row('样式', key).locator(`canvas[aria-label="${state}文字示例：${text}"]`)
      await sample.scrollIntoViewIfNeeded()
      assert.equal(await sample.evaluate(canvas => {
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
        return pixels.some((channel, index) => index % 4 === 3 && channel !== 0)
      }), true)
    }
  }
  assert.equal(await page.evaluate(async path => (await import('/src/app/state.ts')).appState.archive.getText(path), cssPath), css)
  assert.equal(await row('按钮动画', 'PRESS_STYLE').count(), 1)
  const style = row('样式', 'BACK_STYLE').getByRole('textbox', { name: '样式 1 编号', exact: true })
  const read = () => page.evaluate(async path => (await import('/src/app/state.ts')).appState.archive.getText(path), path)
  assert.equal(await read(), source)
  await style.fill('2991')
  await style.press('Tab')
  assert.equal(await read(), source.replace('BACK_STYLE=2990', 'BACK_STYLE=2991'), 'editing the moved card writes only ICON2')
  await page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())
  assert.equal(await read(), source)

  await page.setViewportSize({ width: 390, height: 844 })
  await expandMobileInspector(page)
  await tab('布局').tap()
  assert.equal(await row('布局', 'SIZE').isVisible(), true)
  assert.equal(await row('样式', 'BACK_STYLE').isVisible(), false)
  await tab('样式').tap()
  assert.equal(await row('样式', 'BACK_STYLE').isVisible(), true)
  assert.equal(await row('布局', 'SIZE').isVisible(), false)
  console.log('Toolbar style groups: keyboard and touch navigation, field ownership, writeback and undo passed')
} finally {
  await browser.close()
  await server.close()
}
