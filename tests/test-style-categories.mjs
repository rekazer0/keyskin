import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { bdaAnimatedSkinBytes } from './helpers/bda-animation-fixture.mjs'
import { bdsFixture } from './helpers/baidu-fixture.mjs'
import { sxiAnimationFixture } from './helpers/sxi-animation-fixture.mjs'
import { dismissStartupDisclaimer } from './helpers/open-editor-template.mjs'

const bds = unzipSync(bdsFixture())
const css = 'light/res/default.css'
bds[css] = strToU8(strFromU8(bds[css]) + `
[STYLE7]
NM_IMG=btn,0
SHOW=旧文字
PRESS_SOUND_PATH=old.wav
[STYLE8]
PRESS_SOUND_PATH=tap.wav
[STYLE9]
INFO=字形预览
FONT_SIZE=32
NM_COLOR=FF3A5060
PRESS_SOUND_PATH=old.wav
[STYLE10]
PRESS_ANIM=1
NM_IMG=btn,0
SHOW=旧文字
PRESS_SOUND_PATH=old.wav
`)
const sxi = unzipSync(sxiAnimationFixture())
const palm = JSON.parse(strFromU8(sxi['skin.json']))
Object.assign(palm.default.s_info.ss_1, {
  9010: { id: 'STYLE9010', s_2: { normal: 'btn,0', hl: 'btn,1' }, s_1: { text: '旧文字' }, s_4: { path_1: 'old.wav' } },
  9011: { id: 'STYLE9011', s_4: { path_1: 'tap.wav', path_2: 'hold.wav', path_3: 'release.wav' } },
  9012: { id: 'STYLE9012', s_1: { text: '测试', c_normal: 'FF3A5060', f_s: 32 }, s_4: { path_1: 'old.wav' } },
  9013: { id: 'STYLE9013', s_5: { 1: 100 }, s_2: { normal: 'btn,0' }, s_1: { text: '旧文字' }, s_4: { path_1: 'old.wav' } },
})
sxi['skin.json'] = strToU8(JSON.stringify(palm))

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const [format, bytes] of [['bds', zipSync(bds)], ['sxi', zipSync(sxi)], ['bda', bdaAnimatedSkinBytes()]]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`)
    await dismissStartupDisclaimer(page)
    await page.locator('#browser-open').setInputFiles({ name: `styles.${format}`, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) })
    await page.waitForFunction(() => !document.querySelector('#open').disabled)
    const close = page.locator('#file-operation-dialog[open] #file-operation-close')
    if (await close.isVisible()) await close.click()
    const snapshot = () => page.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      return { changed: [...appState.archive.changed], undo: appState.undoStack.length }
    })
    const before = await snapshot()
    await page.locator('[data-workspace-page="resources"]').click()
    assert.equal(await page.locator('[data-resource-style-type="color"], #mobile-resource-category option[value="style:color"]').count(), 0)
    const category = kind => page.locator(`[data-resource-style-type="${kind}"]`).click()
    const gallery = page.locator('#resource-gallery')
    const detail = page.locator('#style-detail-fields')
    const choose = async id => {
      await page.locator('#resource-search').fill(String(id))
      await gallery.locator(`[data-style-id="${id}"]`).click()
    }
    const keys = () => detail.locator('[data-document-key]').evaluateAll(rows => rows.map(row => row.dataset.documentKey))
    if (format === 'bda') {
      await category('text')
      const color = gallery.locator('[role="option"][data-style-kind="color"]').first()
      await color.click()
      assert.equal(await color.getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('#resource-meta').textContent(), 'colorStyles')
      assert.ok((await keys()).every(key => key !== 'CONTENT_TEXT'))
      await page.locator('#resource-source-toggle').click()
      await page.locator('#source-editor .cm-source-selected').first().waitFor()
    } else {
      const [image, sound, text] = format === 'bds' ? [7, 8, 9] : [9010, 9011, 9012]
      await category('image')
      await choose(image)
      await page.locator('#style-detail-previews').waitFor()
      for (const button of await page.locator('#style-detail-previews button').all()) assert.ok(await button.isDisabled())
      if (format === 'sxi') await detail.locator('[data-document-key="hl"]').waitFor({ state: 'attached' })
      assert.deepEqual(await keys(), format === 'bds' ? [] : ['normal', 'hl'])
      await page.getByRole('button', { name: '编辑模式', exact: true }).click()
      for (const button of await page.locator('#style-detail-previews button').all()) assert.ok(await button.isEnabled())
      await category('sound')
      assert.equal(await gallery.locator(`[data-style-id="${image}"]`).count(), 0, '旧图片中的音效不使它进入音效分类')
      await choose(sound)
      assert.equal(await page.locator('#style-detail-previews').isVisible(), false)
      assert.deepEqual(await keys(), format === 'bds' ? ['PRESS_SOUND_PATH'] : ['path_1', 'path_2', 'path_3'])
      await category('text')
      if (format === 'bds') {
        await choose(1)
        assert.equal(await detail.locator('[data-typography="color"]').count(), 1, '纯颜色进入文字分类')
      }
      await choose(text)
      assert.deepEqual((await keys()).slice(0, format === 'bds' ? 2 : 1), format === 'bds' ? ['SHOW', 'INFO'] : ['text'])
      assert.ok((await keys()).every(key => key !== 'PRESS_SOUND_PATH' && !key.startsWith('path_')))
      await detail.locator(`canvas[aria-label$="：${format === 'bds' ? '键设 Aa' : '测试'}"]`).last().waitFor()
      await category('anim')
      await choose(format === 'bds' ? 10 : 9013)
      assert.equal(await page.locator('#style-detail-previews').isVisible(), false)
      assert.deepEqual(await detail.locator('[data-inspector-group-label]').evaluateAll(groups => groups.map(group => group.dataset.inspectorGroupLabel)), ['动画'])
    }
    assert.deepEqual(await snapshot(), before, '筛选、查看与切换模式不写回')
    assert.deepEqual(errors, [])
    await page.close()
    console.log(`${format}: 样式分类、专属配置及原始数据保留通过`)
  }
} finally {
  await browser.close()
  await server.close()
}
