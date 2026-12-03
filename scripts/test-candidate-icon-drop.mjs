import assert from 'node:assert/strict'
import { writePsdUint8Array } from 'ag-psd'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { legacyToolbarFixture, nativeToolbarFixture } from '../tests/helpers/native-toolbar-fixture.mjs'
import { encodePng } from '../src/ssf/ssf-png.ts'

const rgba = [240, 50, 60, 255]
const pixels = Uint8Array.from({ length: 80 * 40 * 4 }, (_, i) => rgba[i % 4])
const png = [...encodePng({ width: 80, height: 40, data: pixels })]
const psd = [...writePsdUint8Array({ width: 80, height: 40, imageData: { width: 80, height: 40, data: pixels } })]
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41920, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const [format, legacy] of [['bds', false], ['bdi', false], ['bdi', true]]) {
    const fixture = legacy ? legacyToolbarFixture() : nativeToolbarFixture(format)
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    await page.addInitScript(() => {
      localStorage.setItem('keyskin-disclaimer-shown', '1')
      localStorage.setItem('onboarding-tour-v1', 'done')
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await page.locator('#browser-open').setInputFiles({ name: `toolbar.${format}`, mimeType: 'application/octet-stream', buffer: Buffer.from(fixture.toBytes()) })
    await page.waitForFunction(() => !document.querySelector('#open').disabled)
    const close = page.locator('#file-operation-dialog[open] #file-operation-close')
    if (await close.isVisible()) await close.click()
    await page.getByRole('button', { name: '编辑模式', exact: true }).click()
    const points = await page.evaluate(async () => {
      const { toolbarPreview: p } = await import('/src/app/canvas-interaction.ts')
      await p.whenDrawn()
      const box = p.canvas.getBoundingClientRect()
      return Object.fromEntries(p.keys.flatMap(key => {
        const { x, y, width, height } = p.editRect(key)
        if (!key.center || !width || !height) return []
        return [[key.center, { section: key.section, x: box.left + (x + width / 2) * box.width / p.panelWidth,
          y: box.top + (y + height / 2) * box.height / p.panelHeight }]]
      }))
    })
    const send = (type, point, name, bytes) => page.evaluate(({ type, point, name, bytes }) => {
      const target = document.elementFromPoint(point.x, point.y)
      if (!target?.closest('#candidate-area')) throw new Error(`Missed the candidate bar: ${JSON.stringify(point)}`)
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(bytes)], name))
      return !target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: point.x, clientY: point.y }))
    }, { type, point, name, bytes })
    const snapshot = () => page.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      const { toolbarConfigPath } = await import('/src/app/config-context.ts')
      return { cnd: appState.archive.getText(toolbarConfigPath()), revision: appState.archive.revision,
        undo: appState.undoStack.length, path: appState.currentPath, busy: appState.fileOperationRunning }
    })
    const before = await snapshot()
    const ghost = page.locator('#toolbar-strip canvas[data-drop]')
    for (const action of ['F31', 'F8']) {
      const point = points[action]
      const [name, bytes] = action === 'F31' ? ['left.png', png] : ['right.psd', psd]
      assert.equal(await send('dragover', point, name, bytes), true, `${action} accepts dragover`)
      await page.waitForFunction(color => {
        const canvas = document.querySelector('#toolbar-strip canvas[data-drop]')
        return canvas && Array.from(canvas.getContext('2d').getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data).join() === color.join()
      }, rgba, { timeout: 5000 })
      const box = await ghost.boundingBox()
      const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      assert.equal(center.x < points.F14.x, action === 'F31', 'the ghost follows the targeted side')
      assert.equal(await send('drop', point, name, bytes), true)
      await ghost.waitFor({ state: 'detached' })
      await page.waitForFunction(({ point, rgba }) => {
        const canvas = document.querySelector('#toolbar-preview')
        const box = canvas.getBoundingClientRect()
        const x = Math.floor((point.x - box.left) * canvas.width / box.width)
        const y = Math.floor((Math.min(point.y, box.bottom - 2) - box.top) * canvas.height / box.height)
        return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data).join() === rgba.join()
      }, { point: center, rgba }, { timeout: 5000 })
      const after = await snapshot()
      assert.equal(after.undo, before.undo + 1)
      const sections = text => Object.fromEntries([...text.matchAll(/^\[(\w+)\]([^[]*)/gm)].map(([, name, body]) => [name, body]))
      const old = sections(before.cnd), changed = sections(after.cnd)
      assert.notEqual(changed[point.section], old[point.section])
      assert.deepEqual({ ...changed, [point.section]: old[point.section] }, old, 'only the dropped icon is rebound')
      await page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())
      assert.equal((await snapshot()).cnd, before.cnd)
      assert.equal((await snapshot()).undo, before.undo)
    }
    const unchanged = await snapshot()
    await send('dragover', points.F14, 'center.psd', psd)
    assert.equal(await ghost.count(), 0)
    assert.equal(await send('drop', points.F14, 'center.psd', psd), true)
    assert.deepEqual(await snapshot(), unchanged, 'F14 does not change files or open the dropped PSD')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    console.log(`${format}${legacy ? ' legacy' : ''}: left and right CAND artwork, central exclusion and undo`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
