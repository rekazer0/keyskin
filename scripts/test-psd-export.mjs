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
files['light/res/logo/pop_menu_icons.png'] = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(180) })
files['light/res/logo/pop_menu_icons.til'] = strToU8('[GLOBAL]\nTILE_NUM=27\n[IMG26]\nSOURCE_RECT=0,0,2,2')
files['light/port/gen.ini'] = strToU8(`${strFromU8(files['light/port/gen.ini'])}\n[OFFSET5]\nPOS=16,12`)
files['light/port/py_26.ini'] = strToU8(strFromU8(files['light/port/py_26.ini']).replace('CENTER=q', 'CENTER=q\nHOLDSYM=qQ'))
files['light/port/sel_ch.ini'] = strToU8(strFromU8(files['light/port/sel_ch.ini']).replace('BACK_STYLE=2', 'BACK_STYLE=7'))
files['light/res/default.css'] = strToU8(`${strFromU8(files['light/res/default.css'])}\n[STYLE7]\nNM_IMG=list-only,0`.replace("[STYLE4]\nNM_COLOR=FF000000", "[STYLE4]\nNM_IMG=btn,0"))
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
      await page.locator('#mobile-more').tap()
      await page.locator('#mobile-workbench-export').tap()
    } else await page.locator('#workspace-export').click()
    const share = page.getByRole('dialog', { name: '分享与导出' })
    const exportButton = share.getByRole('button', { name: '导出 PSD 设计稿' })
    const settings = page.getByRole('dialog', { name: '导出 PSD 设计稿', exact: true })
    const layoutsToExport = settings.getByRole('checkbox')
    const submit = settings.getByRole('button', { name: '导出', exact: true })
    const operation = share.locator('#file-operation-dialog')
    if (mobile) {
      await exportButton.tap()
      await settings.waitFor()
      assert.ok(await submit.evaluate(button => button.getBoundingClientRect().bottom <= window.innerHeight))
      assert.ok(await layoutsToExport.first().evaluate(input => input.closest('label').getBoundingClientRect().height >= 44))
      await layoutsToExport.nth(1).locator('..').locator('span').tap()
      assert.equal(await settings.getByRole('checkbox', { checked: true }).count(), 2)
      await settings.getByRole('button', { name: '取消', exact: true }).tap()
      await settings.waitFor({ state: 'hidden' })
      assert.deepEqual(await state(), before)
      await exportButton.tap()
      await settings.waitFor()
      assert.equal(await settings.getByRole('checkbox', { checked: true }).count(), 1)
      await submit.tap()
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
      await page.setViewportSize({ width: 900, height: 650 })
      await exportButton.focus()
      await exportButton.press('Enter')
      assert.equal(await settings.getByRole('combobox', { name: '导出方式' }).inputValue(), 'merged')
      const checkedRows = () => layoutsToExport.evaluateAll(inputs => inputs.flatMap((input, index) => input.checked ? [index] : []))
      assert.deepEqual(await checkedRows(), [0])
      await layoutsToExport.nth(2).locator('..').locator('span').click({ modifiers: ['Shift'] })
      assert.deepEqual(await checkedRows(), [0, 1, 2])
      assert.equal(await page.evaluate(() => window.getSelection().toString()), '')
      await layoutsToExport.nth(1).click({ modifiers: ['Control'] })
      assert.deepEqual(await checkedRows(), [0, 2])
      await layoutsToExport.nth(4).locator('..').locator('span').click({ modifiers: ['Meta'] })
      assert.deepEqual(await checkedRows(), [0, 2, 4])
      await layoutsToExport.nth(2).click({ modifiers: ['Shift'] })
      assert.deepEqual(await checkedRows(), [0, 2, 3, 4])
      await settings.getByRole('combobox', { name: '导出方式' }).selectOption('split')
      assert.match(await settings.getByRole('status').textContent(), /已选 4 个布局.*ZIP/)
      await settings.getByRole('combobox', { name: '导出方式' }).selectOption('merged')

      await settings.getByRole('button', { name: '取消', exact: true }).press('Control+a')
      assert.equal((await checkedRows()).length, await layoutsToExport.count())
      await settings.getByRole('button', { name: '取消全选' }).click()
      assert.equal(await submit.isDisabled(), true)
      await layoutsToExport.first().press('Space')
      assert.deepEqual(await checkedRows(), [0])
      await page.keyboard.press('Meta+a')
      assert.equal((await checkedRows()).length, await layoutsToExport.count())
      await page.setViewportSize({ width: 1440, height: 900 })
      const downloadEvent = page.waitForEvent('download')
      await submit.press('Enter')
      // Browsers can require a second tap after asynchronous rendering.
      await Promise.race([downloadEvent, operation.getByRole('button', { name: '下载', exact: true }).click()])
      const download = await downloadEvent
      assert.equal(download.suggestedFilename(), '分层测试.psd')
      const psd = readPsd(await readFile(await download.path()), { useImageData: true })
      const layouts = psd.children.filter(group => group.name.endsWith('.ini)'))
      assert.deepEqual(layouts.map(group => group.name.match(/\(([^()]+)\)$/)[1]).sort(),
        ['num_9.ini', 'num_26.ini', 'py_9.ini', 'py_26.ini', 'symbol.ini', 'py_26.ini', 'py_26.ini', 'sel_ch.ini', 'sel_ch.ini', 'sel_ch.ini'].sort())
      assert.equal(layouts.filter(group => group.name.includes('横屏')).length, 2)
      assert.equal(layouts.filter(group => group.name.startsWith('深色')).length, 2)
      assert.ok(psd.children.find(group => group.name.startsWith('浅色 · 竖屏 · 按键气泡')).children[0].children.some(layer => layer.name === 'ICON0 · 背景'))
      const toolbar = psd.children.find(group => group.name === '浅色 · 工具栏图标')
      assert.ok(toolbar.children[0].children.find(layer => layer.name.endsWith(' · 表情')).imageData.width <= 2)
      assert.ok(psd.imageResources.xmpMetadata.includes('urn:keyskin:psd:1'))
      const first = layouts.find(group => group.name.startsWith('浅色 · 竖屏') && group.name.endsWith('(py_26.ini)'))
      assert.ok(first)
      const planes = first.children.find(group => group.name === '键盘面板').children
      assert.deepEqual(planes.map(layer => layer.name), ['键盘背景', '按键背景', '前景 1', '前景 2'])
      const layers = planes.flatMap(group => group.children)
      assert.ok(layers.find(layer => layer.name === '背景'))
      assert.ok(layers.find(layer => layer.name === 'KEY1 · 背景' && layer.imageData.width === 100))
      assert.ok(layers.find(layer => layer.name === 'KEY1 · 前景 1' && layer.imageData.height > 0))
      assert.ok(first.children.find(group => group.name.startsWith('候选栏')))
      const assets = psd.children.find(group => group.name === '原始图片素材').children
      assert.equal(assets.length, 4)
      assert.ok(assets.every(layer => layer.hidden && layer.imageData.width === 2))
      assert.ok(assets.some(layer => layer.name.endsWith('/btn.png') && layer.imageData.data[3] === 255))
      assert.equal(assets.find(layer => layer.name.endsWith('/list-only.png')).imageData.height, 8000)
      assert.ok(psd.height < 8000, 'hidden asset does not expand the composite')
      assert.ok(psd.imageData.data.some((value, index) => index % 4 === 3 && value > 0))
      await page.waitForFunction(() => document.querySelector('#file-operation-dialog').dataset.outcome === 'success')
      assert.deepEqual(await state(), before)
      await operation.getByRole('button', { name: '完成', exact: true }).click()
      await exportButton.click()
      await settings.getByRole('button', { name: '全选布局' }).click()
      await settings.getByRole('button', { name: '取消全选' }).click()
      await settings.getByRole('checkbox', { name: '浅色 · 竖屏 · 拼音 26 键 (py_26.ini)', exact: true }).check()
      await settings.getByRole('checkbox', { name: '浅色 · 竖屏 · 按键气泡 (hint1.pop)', exact: true }).check()
      await settings.getByRole('checkbox', { name: '浅色 · 工具栏图标', exact: true }).check()
      await settings.getByRole('combobox', { name: '导出方式' }).selectOption('split')
      const zipEvent = page.waitForEvent('download')
      await submit.click()
      await Promise.race([zipEvent, operation.getByRole('button', { name: '下载', exact: true }).click()])
      const zipDownload = await zipEvent
      assert.equal(zipDownload.suggestedFilename(), '分层测试.psd.zip')
      const zip = await readFile(await zipDownload.path())
      const pieces = Object.entries(unzipSync(zip)).filter(([name]) => name.endsWith('.psd'))
      assert.equal(pieces.length, 3)
      const separate = pieces.map(([, bytes]) => readPsd(bytes, { useImageData: true, skipCompositeImageData: true }))
      const manifests = separate.map(psd => JSON.parse(psd.imageResources.xmpMetadata.match(/<ks:boards>(.*?)<\/ks:boards>/)[1]))
      assert.ok(manifests.every(boards => boards.length === 1 && boards[0].panel[0] === 0))
      assert.deepEqual(manifests.map(([board]) => board.kind).sort(), ['bubble', 'keyboard', 'toolbar'])
      await operation.getByRole('button', { name: '完成', exact: true }).click()
      assert.deepEqual(await state(), before)
      await share.getByRole('button', { name: '关闭', exact: true }).click()
      await page.locator('#browser-open').setInputFiles({ name: '分开设计稿.psd.zip', mimeType: 'application/zip', buffer: zip })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === '分开设计稿.bds' && !document.querySelector('#open').disabled)
      const splitSkin = await page.evaluate(async () => {
        const { appState } = await import('/src/app/state.ts')
        return appState.archive.names().filter(name => /\/(py_26\.ini|hint1\.pop|pop_menu_icons\.til|num_26\.ini)$/.test(name))
      })
      assert.deepEqual(splitSkin, ['light/skin/port/hint1.pop', 'light/skin/port/py_26.ini', 'light/skin/res/logo/pop_menu_icons.til'])
      const [, bubblePsd] = pieces[manifests.findIndex(([board]) => board.kind === 'bubble')]
      await page.locator('#browser-open').setInputFiles({ name: '气泡.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(bubblePsd) })
      await page.getByRole('button', { name: '不导出', exact: true }).click()
      await page.waitForFunction(() => document.querySelector('#document-name').textContent === '气泡.bds' && !document.querySelector('#open').disabled)
      assert.equal(await page.evaluate(async () => {
        const { appState } = await import('/src/app/state.ts')
        return appState.archive.isText('light/skin/port/hint1.pop')
      }), true)
      const key = layers.find(layer => layer.name === 'KEY1 · 背景')
      for (let i = 0; i < key.imageData.data.length; i += 4) key.imageData.data.set([255, 45, 90, 255], i)
      // Change a layer but leave the stale flattened preview intact: the skin must use the layer pixels.
      const bubble = psd.children.find(group => group.name.startsWith('浅色 · 竖屏 · 按键气泡')).children[0].children.find(layer => layer.name === 'ICON0 · 背景')
      for (let i = 0; i < bubble.imageData.data.length; i += 4) bubble.imageData.data.set([220, 20, 30, 255], i)
      const icon = toolbar.children[0].children.find(layer => layer.name.endsWith(' · 表情'))
      for (let i = 0; i < icon.imageData.data.length; i += 4) icon.imageData.data.set([20, 100, 240, 255], i)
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
        const pixel = (style) => {
          const base = ini('light/skin/res/default.css').get(`STYLE${style}`, 'NM_IMG').split(',')[0]
          return Array.from(decodePng(appState.archive.getBytes(`light/skin/res/${base}.png`)).data.slice(0, 4))
        }
        const bubble = ini('light/skin/port/hint1.pop')
        const atlasPath = 'light/skin/res/logo/pop_menu_icons'
        const [x, y] = ini(`${atlasPath}.til`).get('IMG26', 'SOURCE_RECT').split(',').map(Number)
        const atlas = decodePng(appState.archive.getBytes(`${atlasPath}.png`))
        const icon = Array.from(atlas.data.slice((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 4))
        return { path: appState.currentPath, unsaved: appState.unsavedNew, format: appState.archive.format,
          size: board.get('PANEL', 'SIZE'), rect: board.get('KEY1', 'VIEW_RECT'), center: board.get('KEY1', 'CENTER'),
          hold: board.get('KEY1', 'HOLDSYM'), color: pixel(board.get('KEY1', 'BACK_STYLE')),
          bubble: pixel(bubble.get(`ICON${bubble.get('HINT', 'BACK_ICON')}`, 'BACK_STYLE')), icon,
          slots: board.get('KEY1', 'FORE_STYLE').split(',').length,
          layouts: appState.archive.names().filter(name => /\/(?:py_9|py_26|num_9|num_26|symbol|sel_ch)\.ini$/.test(name)).length,
          asset: appState.archive.names().some(name => name.endsWith('_list-only.png')) }
      })
      assert.deepEqual(imported, { path: '', unsaved: true, format: 'bds', size: '1080,600', rect: '10,0,100,120',
        center: 'q', hold: 'qQ', color: [255, 45, 90, 255], bubble: [220, 20, 30, 255], icon: [20, 100, 240, 255], slots: 2, layouts: 10, asset: true })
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
      await page.waitForFunction(() => document.querySelector('#file-operation-dialog').dataset.outcome === 'success')
      assert.equal(await share.isVisible(), true)
      assert.equal(await operation.isVisible(), true)
      await operation.getByRole('button', { name: '完成', exact: true }).click()
      await operation.waitFor({ state: 'hidden' })
      await share.getByRole('button', { name: '关闭', exact: true }).click()
      await share.waitFor({ state: 'hidden' })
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
    console.log(`PASS ${mobile ? 'mobile PSD cancellation and import' : 'desktop merged and split PSD export, edited-layer import, BDS save and reopen'}`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
