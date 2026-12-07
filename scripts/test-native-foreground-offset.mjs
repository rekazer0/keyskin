import assert from 'node:assert/strict'
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { buildSxiZip } from '../src/palm/palm-export.ts'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { ssfFixture } from '../tests/helpers/ssf-fixture.mjs'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'

const bds = bdsFixture()
const bdi = zipSync(Object.fromEntries(Object.entries(unzipSync(bds)).map(([path, bytes]) => [path.replace(/^light\//, 'skin/'), bytes])))
const baidu = SkinArchive.open(bds)
const files = unzipSync(ssfFixture())
for (const [path, bytes] of Object.entries(files)) if (path.startsWith('1080/status1/')) files[path.replace('1080/', '720/')] = bytes
files['time.ini'] = strToU8(strFromU8(files['time.ini']).replace('SUPPORT_SCREEN=1080', 'SUPPORT_SCREEN=1080,720'))
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const [format, fixture, layoutPath] of [
    ['bdi', bdi, 'light/skin/port/py_26.ini'],
    ['bds', bds, 'light/skin/port/py_26.ini'],
    ['ssf', zipSync(files), 'light/skin/port/py_26.ini'],
    ['sxi', buildSxiZip(baidu).bytes, 'skin.json/default/port_layout/b/full26Pinyin'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    await page.addInitScript(() => {
      localStorage.setItem('onboarding-tour-v1', 'done')
      localStorage.setItem('keyskin-disclaimer-shown', '1')
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    await page.locator('#browser-open').setInputFiles({ name: `fixture.${format}`, mimeType: 'application/octet-stream', buffer: Buffer.from(fixture) })
    await page.waitForSelector('.canvas-wrap:not(.empty)')
    await page.waitForFunction(() => !document.querySelector('#open').disabled)
    const close = page.locator('#file-operation-dialog[open] #file-operation-close')
    if (await close.isVisible()) await close.click()
    await page.locator('#mode').selectOption('edit', { force: true })
    await page.locator('#device').selectOption('canvas-checkerboard', { force: true })
    await page.evaluate(async path => (await import('/src/app/navigation.ts')).selectFile(path), layoutPath)
    const canvas = page.locator('#preview')
    const history = () => page.evaluate(async () => (await import('/src/app/state.ts')).appState.undoStack.length)
    const savedFiles = () => page.evaluate(async () => [...(await import('/src/app/state.ts')).appState.archive.toBytes()])
      .then(bytes => unzipSync(Uint8Array.from(bytes)))
    const { rect, section, size } = await page.evaluate(async () => {
      const { preview } = await import('/src/app/canvas-interaction.ts')
      await preview.whenDrawn()
      const key = preview.keys.find(({ center }) => center === 'q')
      return { rect: key.rect, section: key.section, size: preview.logicalSize() }
    })
    const canvasBox = await canvas.boundingBox()
    const scaleX = canvasBox.width / size.width, scaleY = canvasBox.height / size.height
    const x = canvasBox.x + (rect.x + rect.width / 2) * scaleX
    const y = canvasBox.y + (rect.y + rect.height / 2) * scaleY
    const dragX = 10, dragY = 6
    const [dx, dy] = format === 'ssf' ? [10, -1] : [16, 0]
    await page.mouse.click(x, y)
    await canvas.focus()
    for (const label of ['键盘背景', '按键背景', '按键前景 1']) {
      await page.keyboard.press('Tab')
      assert.equal(await page.locator('.ui-canvas-layer-status strong').textContent(), label)
    }
    await page.mouse.click(x, y)
    const overlay = page.locator(`.ui-canvas-layer-edit[data-section="${section}"]`).filter({ has: page.locator('[data-grip="nw"]') })
    await overlay.waitFor()
    const beforeBox = await overlay.boundingBox(), before = await savedFiles(), depth = await history()
    await page.keyboard.down('Control')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dragX * scaleX, y + dragY * scaleY)
    const draft = await page.waitForFunction(async section =>
      (await import('/src/app/canvas-interaction.ts')).preview.layerMoveDraft?.get(section), section).then(handle => handle.jsonValue())
    assert.deepEqual([draft.dx, draft.dy], [dx, dy], 'the native offset uses the snapped preview position')
    assert.equal(await history(), depth, 'moving only drafts the offset')
    await page.mouse.up()
    await page.keyboard.up('Control')
    await page.waitForFunction(async depth => (await import('/src/app/state.ts')).appState.undoStack.length === depth + 1, depth)
    await page.waitForFunction(({ section, x, y }) => {
      const box = document.querySelector(`.ui-canvas-layer-edit[data-section="${section}"]`)?.getBoundingClientRect()
      return box && Math.abs(box.x - x) < 1 && Math.abs(box.y - y) < 1
    }, { section, x: beforeBox.x + dx * scaleX, y: beforeBox.y + dy * scaleY })

    const after = await savedFiles()
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), 'no new images or other files')
    const changed = Object.keys(after).filter(path => !Buffer.from(after[path]).equals(before[path])).sort()
    if (format === 'bdi' || format === 'bds') {
      const layoutPath = changed.find(path => path.endsWith('/py_26.ini'))
      const genPath = changed.find(path => path.endsWith('/gen.ini'))
      assert.equal(changed.length, 2)
      const gen = IniDocument.parse(strFromU8(after[genPath]))
      const layout = IniDocument.parse(strFromU8(after[layoutPath]))
      const position = layout.get(section, 'POS_TYPE').split(',')[0]
      assert.equal(gen.get(`OFFSET${position}`, 'POS'), `${dx},${dy}`)
      const oldPosition = IniDocument.parse(strFromU8(before[layoutPath])).get(section, 'POS_TYPE')
      layout.set(section, 'POS_TYPE', oldPosition)
      assert.equal(layout.toString(), strFromU8(before[layoutPath]), 'moving text leaves other slots, styles and geometry intact')
    } else if (format === 'ssf') {
      assert.deepEqual(changed, ['1080/status1/keys.ini', '720/status1/keys.ini'])
      for (const path of changed) {
        const doc = IniDocument.parse(strFromU8(after[path]))
        const expected = [0, .25, 1, .75].map((n, i) => n + (i % 2 ? dy / rect.height : dx / rect.width))
        assert.equal(doc.get('Key_Q', 'FG_RECT'), expected.map(n => Number(n.toFixed(8))).join(','))
        doc.set('Key_Q', 'FG_RECT', '0,0.25,1,0.75')
        assert.equal(doc.toString(), strFromU8(before[path]), 'all style and image refs stay intact')
      }
    } else {
      assert.deepEqual(changed, ['skin.json'])
      const original = JSON.parse(strFromU8(before['skin.json'])), moved = JSON.parse(strFromU8(after['skin.json']))
      const select = skin => skin.default.port_layout.b.full26Pinyin
      const board = select(moved), key = board.keys.find(({ id }) => `KEY${id}` === section)
      const oldBoard = select(original), oldKey = oldBoard.keys.find(({ id }) => `KEY${id}` === section)
      assert.deepEqual(board.offset[key.b.base_o[0]].p, [dx, dy])
      key.b.base_o = oldKey.b.base_o
      delete board.offset[Object.keys(board.offset).find(id => !oldBoard.offset?.[id])]
      if (!oldBoard.offset) delete board.offset
      assert.deepEqual(moved, original, 'everything but this slot position is unchanged')
    }
    await page.locator('#desktop-undo').click()
    assert.equal(await history(), depth)
    assert.deepEqual(await savedFiles(), before)
    console.log(`${format}: native foreground offset, unchanged artwork and undo passed`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
