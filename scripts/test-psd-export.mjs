import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { chromium, devices } from 'playwright'
import { createServer } from 'vite'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { encodePng } from '../src/ssf/ssf-png.ts'

initializeCanvas(() => { throw new Error('Unexpected canvas allocation') },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }))

const files = unzipSync(bdsFixture())
for (const [path, bytes] of Object.entries(files)) {
  if (path.startsWith('light/port/') || path.startsWith('light/res/')) files[path.replace('light/', 'dark/')] = bytes
  if (path.startsWith('light/port/')) files[path.replace('/port/', '/land/')] = bytes
}
for (const path of ['light', 'dark']) {
  for (const name of ['btn', 'bg', 'list_cell']) files[`${path}/res/${name}.til`] = strToU8('[IMG0]\nSOURCE_RECT=0,0,2,2\n[IMG1]\nSOURCE_RECT=0,0,2,2')
}
files['dark/port/py_26.ini'] = strToU8(strFromU8(files['dark/port/py_26.ini']).replace('1080,600', '900,500'))
for (const name of ['py_9', 'num_9', 'symbol', 'num_26']) files[`light/port/${name}.ini`] = files['light/port/py_26.ini']
files['light/port/hint1.pop'] = strToU8('[HINT]\nBACK_ICON=0\n[BAR]\nBACK_ICON=1\nCELL_STYLE=120\n[ICON0]\nSIZE=80,100\nBACK_STYLE=2\nFORE_STYLE=3\n[ICON1]\nSIZE=200,100\nBACK_STYLE=2\nFORE_STYLE=3')
files['light/port/py_26.ini'] = strToU8(strFromU8(files['light/port/py_26.ini']).replace('CENTER=q', 'CENTER=q\nHOLDSYM=qQ'))
files['light/port/sel_ch.ini'] = strToU8(strFromU8(files['light/port/sel_ch.ini']).replace('BACK_STYLE=2', 'BACK_STYLE=7'))
files['light/res/default.css'] = strToU8(`${strFromU8(files['light/res/default.css'])}\n[STYLE7]\nNM_IMG=list-only,0`)
files['light/res/list-only.png'] = encodePng({ width: 2, height: 8000, data: new Uint8Array(64000).fill(255) })
files['light/res/list-only.til'] = strToU8('[IMG0]\nSOURCE_RECT=0,0,2,8000')
files['dark/res/btn.png'] = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) })
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41971, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  let edited
  for (const mobile of [false, true]) {
    const page = await browser.newPage({ ...(mobile ? devices['iPhone 13'] : { viewport: { width: 1440, height: 900 } }), acceptDownloads: true })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      window.showSaveFilePicker = undefined
      localStorage.setItem('onboarding-tour-v1', 'done')
      localStorage.setItem('keyskin-disclaimer-shown', '1')
      localStorage.setItem('hint-preview-enabled', 'off')
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await page.locator('#browser-open').setInputFiles({ name: '分层测试.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(zipSync(files)) })
    await page.waitForFunction(() => !document.querySelector('#open').disabled && !document.querySelector('#file-operation-dialog').open)
    const state = () => page.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      return { selected: appState.selectedPath, layout: appState.layoutPath, theme: document.querySelector('#theme').value,
        orientation: document.querySelector('#orientation').value, hints: document.querySelector('#hint-preview-enabled').checked, revision: appState.archive.revision,
        changed: [...appState.archive.changed], selectedKeys: appState.selectedKeySections }
    })
    const before = await state()
    if (mobile) {
      await page.locator('#mobile-app-more summary').click()
      await page.locator('[data-mobile-action="mobile-export-open"]').click()
    } else await page.locator('#workspace-export').click()
    const share = page.getByRole('dialog', { name: '分享与导出' })
    const exportButton = share.getByRole('button', { name: '导出 PSD 设计稿' })
    if (mobile) {
      await exportButton.tap()
      await share.locator('#file-operation-dialog').waitFor({ state: 'visible' })
      await share.locator('#file-operation-detail').filter({ hasText: /\.psd 已生成/ }).waitFor()
      await share.locator('#file-operation-dialog').getByRole('button', { name: '取消', exact: true }).click()
      await share.locator('#file-operation-dialog').waitFor({ state: 'hidden' })
      assert.deepEqual(await state(), before)
      await share.getByRole('button', { name: '关闭', exact: true }).click()
      await page.locator('#browser-open').setInputFiles({ name: 'Photoshop 修改稿.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: edited })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === 'Photoshop 修改稿.bds' && !document.querySelector('#open').disabled)
    } else {
      const downloadEvent = page.waitForEvent('download')
      await exportButton.focus()
      await exportButton.press('Enter')
      // Browsers can require a second tap after asynchronous rendering.
      const operation = share.locator('#file-operation-dialog')
      await Promise.race([downloadEvent, operation.getByRole('button', { name: '下载', exact: true }).click()])
      const download = await downloadEvent
      assert.equal(download.suggestedFilename(), '分层测试.psd')
      const psd = readPsd(await readFile(await download.path()), { useImageData: true })
      const layouts = psd.children.filter(group => group.name.endsWith('.ini)'))
      assert.deepEqual(layouts.map(group => group.name.match(/\(([^()]+)\)$/)[1]).sort(),
        ['num_9.ini', 'py_9.ini', 'py_26.ini', 'symbol.ini', 'py_26.ini', 'py_26.ini'].sort())
      assert.equal(layouts.filter(group => group.name.includes('横屏')).length, 1)
      assert.equal(layouts.filter(group => group.name.startsWith('深色')).length, 1)
      assert.equal(psd.children.some(group => group.name.includes('按键气泡')), false)
      assert.ok(psd.imageResources.xmpMetadata.includes('urn:keyskin:psd:1'))
      const first = layouts.find(group => group.name.startsWith('浅色 · 竖屏') && group.name.endsWith('(py_26.ini)'))
      assert.ok(first)
      const layers = first.children.find(group => group.name === '键盘面板').children
      assert.ok(layers.find(layer => layer.name === '背景'))
      assert.ok(layers.find(layer => layer.name === 'KEY1 · 背景' && layer.imageData.width === 100))
      assert.ok(layers.find(layer => layer.name === 'KEY1 · 前景 1' && layer.imageData.height > 0))
      assert.ok(first.children.find(group => group.name.startsWith('候选栏')))
      const assets = psd.children.find(group => group.name === '原始图片素材').children
      assert.equal(assets.length, 3)
      assert.ok(assets.every(layer => layer.hidden && layer.imageData.width === 2))
      assert.ok(assets.some(layer => layer.name.endsWith('/btn.png') && layer.imageData.data[3] === 255))
      assert.equal(assets.find(layer => layer.name.endsWith('/list-only.png')).imageData.height, 8000)
      assert.ok(psd.height < 8000, 'hidden asset does not expand the composite')
      assert.ok(psd.imageData.data.some((value, index) => index % 4 === 3 && value > 0))
      await page.waitForFunction(() => document.querySelector('#file-operation-dialog').dataset.outcome === 'success')
      assert.deepEqual(await state(), before)
      await operation.getByRole('button', { name: '完成', exact: true }).click()
      await share.getByRole('button', { name: '关闭', exact: true }).click()
      const key = layers.find(layer => layer.name === 'KEY1 · 背景')
      for (let i = 0; i < key.imageData.data.length; i += 4) key.imageData.data.set([255, 45, 90, 255], i)
      // Change a layer but leave the stale flattened preview intact: the skin must use the layer pixels.
      edited = Buffer.from(writePsdUint8Array(psd, { noBackground: true }))
      await page.locator('#browser-open').setInputFiles({ name: 'Photoshop 修改稿.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: edited })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === 'Photoshop 修改稿.bds' && !document.querySelector('#open').disabled)
      const imported = await page.evaluate(async () => {
        const { appState } = await import('/src/app/state.ts')
        const { IniDocument } = await import('/src/ini.ts')
        const { decodePng } = await import('/src/ssf/ssf-png.ts')
        const ini = path => IniDocument.parse(appState.archive.getText(path))
        const board = ini('light/skin/port/py_26.ini')
        const style = `STYLE${board.get('KEY1', 'BACK_STYLE')}`
        const base = ini('light/skin/res/default.css').get(style, 'NM_IMG').split(',')[0]
        const image = decodePng(appState.archive.getBytes(`light/skin/res/${base}.png`))
        return { path: appState.currentPath, unsaved: appState.unsavedNew, format: appState.archive.format,
          size: board.get('PANEL', 'SIZE'), rect: board.get('KEY1', 'VIEW_RECT'), center: board.get('KEY1', 'CENTER'),
          hold: board.get('KEY1', 'HOLDSYM'), color: Array.from(image.data.slice(0, 4)),
          layouts: appState.archive.names().filter(name => /\/(?:py_9|py_26|num_9|symbol|sel_ch)\.ini$/.test(name)).length,
          asset: appState.archive.names().some(name => name.endsWith('_list-only.png')) }
      })
      assert.deepEqual(imported, { path: '', unsaved: true, format: 'bds', size: '1080,600', rect: '10,0,100,120',
        center: 'q', hold: 'qQ', color: [255, 45, 90, 255], layouts: 6, asset: true })
      await page.locator('#workspace-export').click()
      const savedEvent = page.waitForEvent('download')
      await share.locator('#save').click()
      await Promise.race([savedEvent, operation.getByRole('button', { name: '下载', exact: true }).click()])
      const saved = await savedEvent
      assert.equal(saved.suggestedFilename(), 'Photoshop 修改稿.bds')
      const skin = await readFile(await saved.path())
      const packed = unzipSync(skin)
      assert.ok(packed['light/port/py_26.ini'])
      assert.ok(packed['light/res/default.css'])
      assert.ok(packed['dark/port/py_26.ini'])
      const gen = strFromU8(packed['light/port/gen.ini'])
      const candidate = gen.match(/LAYOUT_NAME=(.+)/)[1]
      assert.ok(packed[`light/port/${candidate}.cnd`])
      assert.match(gen, /\[OFFSET\d+\]\s+POS=-?\d+,-?\d+/)
      await operation.getByRole('button', { name: '完成', exact: true }).click()
      await share.getByRole('button', { name: '关闭', exact: true }).click()
      await page.locator('#browser-open').setInputFiles({ name: '重新打开.bds', mimeType: 'application/octet-stream', buffer: skin })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === '重新打开.bds' && !document.querySelector('#open').disabled)
      // PSDs without KeySkin's manifest cannot supply real key actions. They must not replace the current skin.
      await page.locator('#browser-open').setInputFiles({ name: '无键位.psd', mimeType: 'image/vnd.adobe.photoshop',
        buffer: Buffer.from(writePsdUint8Array({ width: 1, height: 1 })) })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.getByText('请选择由新版键设导出的 PSD 设计稿', { exact: false }).first().waitFor()
      assert.equal(await page.locator('#document-name').textContent(), '重新打开.bds')
    }
    assert.deepEqual(errors, [])
    console.log(`PASS ${mobile ? 'mobile PSD cancellation and import' : 'desktop PSD export, edited-layer import, BDS save and reopen'}`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
