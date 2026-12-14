// 同一会话里连续保存 BDS：第二次保存必须和第一次一样完整。写出的文件里有切好的文字图片和图集，
// 它们不属于文档；以前保存后把写出的包当成文档的来源，再保存时这些图片被丢掉而样式仍然引用它们。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { dismissStartupDisclaimer } from './helpers/open-editor-template.mjs'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { BAKED_IMAGE, bakeableStyles, keyForegroundStyleIDs } from '../src/font-bake.ts'

// 模板默认用系统字体。在内存中给一个实际被按键引用的文字样式加粗，确保保存会生成文字图集。
function skinWithWeightedLabel() {
  const archive = SkinArchive.open(readFileSync(new URL('../public/sogou-template.bds', import.meta.url)), 'bds')
  const path = 'light/skin/res/default.css'
  const ids = keyForegroundStyleIDs([archive.getText('light/skin/port/py_26.ini')])
  const [label] = bakeableStyles(archive.getText(path), ids)
  assert.ok(label, '模板拼音 26 键应包含文字前景')
  const css = archive.readIni(path)
  css.set(`STYLE${label.id}`, 'FONT_WEIGHT', '700')
  archive.setText(path, css.toString())
  return Buffer.from(archive.toBytes())
}

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41873, strictPort: false } })
await server.listen()
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.savedFiles = []
    window.showSaveFilePicker = async () => ({ name: '连续保存.bds', createWritable: async () => ({
      write: async bytes => { window.savedFiles.push(Array.from(bytes)) },
      close: async () => {},
    }) })
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: '连续保存.bds', mimeType: 'application/octet-stream', buffer: skinWithWeightedLabel() })
  await page.waitForFunction(() => !document.querySelector('#save').disabled)
  await page.waitForFunction(() => !document.querySelector('#file-operation-dialog').open)
  await page.getByRole('button', { name: '编辑模式', exact: true }).click()
  const canvas = await page.locator('#preview').boundingBox()
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  const width = page.locator('.ui-input:visible', { hasText: /^W/ }).locator('input:visible').first()
  await width.waitFor()

  const dialog = page.locator('#file-operation-dialog')
  const save = async (value) => {
    if (value) {
      await width.fill(value)
      await width.press('Enter')
      await page.locator('.ui-badge:visible', { hasText: '未保存' }).waitFor()
    }
    const writes = await page.evaluate(() => window.savedFiles.length)
    await page.keyboard.press('ControlOrMeta+s')
    await page.locator('#share-dialog').waitFor()
    assert.equal(await dialog.isVisible(), false, '⌘/Ctrl+S only opens sharing')
    assert.equal(await page.evaluate(() => window.savedFiles.length), writes)
    if (value) assert.ok(await page.locator('.ui-badge:visible', { hasText: '未保存' }).count())
    await page.locator('#save').click()
    await page.waitForFunction(() => document.querySelector('#file-operation-dialog').dataset.outcome === 'success')
    assert.equal(await page.locator('#share-dialog').isVisible(), true)
    assert.equal(await dialog.isVisible(), true)
    assert.equal(await page.locator('#file-operation-title').textContent(), '保存完成')
    assert.equal(await page.locator('#event-log').textContent(), '保存完成')
    await page.locator('#file-operation-close').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.keyboard.press('Escape')
    await page.locator('#share-dialog').waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => window.savedFiles.length), writes + 1)
    return unzipSync(new Uint8Array(await page.evaluate(() => window.savedFiles.at(-1))))
  }
  const first = await save()
  const second = await save('301')
  const third = await save('302')
  assert.equal(await page.locator('.ui-badge:visible', { hasText: '未保存' }).count(), 0, 'explicit save clears the unsaved mark')

  const dangling = (files) => {
    const missing = []
    for (const path of Object.keys(files).filter(name => name.endsWith('default.css'))) {
      const css = IniDocument.parse(strFromU8(files[path]))
      const roots = [path.replace(/default\.css$/, ''), path.replace(/(?:port|land)\/res\/default\.css$/, 'res/')]
      for (const { key, value } of css.entries()) {
        if (key !== 'NM_IMG' && key !== 'HL_IMG') continue
        const name = value.split(',')[0].trim()
        if (!roots.some(root => files[`${root}${name}.til`] && files[`${root}${name}.png`])) missing.push(`${path} ${key}=${value}`)
      }
    }
    return missing
  }
  for (const [label, files] of [['first', first], ['second', second], ['third', third]]) {
    assert.ok(files[`res/${BAKED_IMAGE}.png`]?.length, `${label} save carries the baked images`)
    assert.ok(files[`res/${BAKED_IMAGE}.til`]?.length, `${label} save carries the tile table`)
    assert.ok(strFromU8(files['res/default.css']).includes(`NM_IMG=${BAKED_IMAGE},`), `${label} save references the generated atlas`)
    assert.deepEqual(dangling(files), [], `${label} save: every style image exists`)
  }
  assert.deepEqual(errors, [])
  console.log(`PASS: three saves in one session each write a complete package (${Object.keys(third).length} files, every style image present)`)
} finally {
  await browser?.close()
  await server.close()
}
