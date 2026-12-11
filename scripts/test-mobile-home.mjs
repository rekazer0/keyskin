import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { webkit } from 'playwright'
import { createServer } from 'vite'

const archives = ['default-android', 'official-android-bds'].map(name => Buffer.from(zipSync({
  'demo.png': readFileSync(new URL(`../public/templates/${name}.png`, import.meta.url)),
})).toString('base64'))
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 41913, strictPort: false, hmr: false } })
await server.listen()
const browser = await webkit.launch()

try {
  const phone = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
  await phone.addInitScript(fixtures => {
    const bytes = fixtures.map(base64 => Uint8Array.from(atob(base64), char => char.charCodeAt(0)))
    const at = Date.now()
    localStorage.setItem('keyskin-disclaimer-shown', '1')
    localStorage.setItem('onboarding-tour-v1', 'done')
    localStorage.setItem('source-directory-enabled', 'false')
    localStorage.setItem('recent-files', JSON.stringify([
      { path: 'template:official-android-bds', name: '百度 BDS 旧版', at },
      ...Array.from({ length: 10 }, (_, index) => ({ path: `/fixtures/${index}.bds`, name: `皮肤 ${index}.bds`, at: at - index - 1 })),
    ]))
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (command, { path } = {}) => {
        if (command === 'take_opened_files') return []
        if (command === 'plugin:window|scale_factor') return 1
        if (command === 'plugin:dialog|open') window.skinImportPickerOpened = true
        if (!['skin_file_stamp', 'skin_file_size', 'read_file'].includes(command)) return null
        const archive = bytes[Number(path.match(/(\d+)\.bds$/)[1]) % bytes.length]
        if (command === 'skin_file_stamp') return [archive.length, 1]
        if (command === 'skin_file_size') return archive.length
        return archive.buffer
      },
    }
  }, archives)
  await phone.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  const cards = phone.locator('#welcome-recent-grid .recent-card')
  await cards.first().waitFor()
  assert.equal(await cards.count(), 11, 'mobile shows every retained record')
  for (const selector of ['.mobile-supported', '#mobile-current-card', '#mobile-home-empty', '#recent-pagination']) {
    assert.equal(await phone.locator(selector).isVisible(), false, selector)
  }
  await phone.getByRole('button', { name: '导入皮肤', exact: true }).tap()
  await phone.waitForFunction(() => window.skinImportPickerOpened)
  await phone.getByRole('button', { name: '内置模板', exact: true }).tap()
  const chooser = phone.getByRole('dialog', { name: '内置模板' })
  await chooser.getByRole('button', { name: '取消', exact: true }).tap()
  await chooser.waitFor({ state: 'hidden' })
  await cards.nth(1).locator('img').waitFor()
  const layout = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
  assert.equal(new Set(layout.map(card => card.left)).size, 2, 'recent skins use two columns')
  assert.equal(layout[0].top, layout[1].top, 'the two most recent skins start the two columns')
  assert.notEqual(layout[0].height, layout[1].height, 'thumbnails keep their different aspect ratios')
  assert.ok(layout.every((card, index) => layout.slice(0, index).every(previous => previous.left !== card.left || previous.bottom < card.top)),
    'cards stack with a gap in each column')
  await cards.first().focus()
  await phone.keyboard.press('End')
  assert.ok(await cards.last().evaluate(node => node === document.activeElement))
  assert.ok(await phone.locator('.welcome-main').evaluate(node => node.scrollTop > 0), 'the oldest retained skin is reachable by scrolling')

  await cards.first().tap()
  await phone.waitForFunction(() => document.documentElement.dataset.mobilePage === 'edit')
  await phone.waitForFunction(() => !document.querySelector('#file-operation-dialog').open)
  await phone.evaluate(async () => {
    window.openArchive = (await import('/src/app/state.ts')).appState.archive
  })
  await phone.locator('#mobile-back').tap()
  await cards.first().waitFor()
  assert.equal(await phone.locator('#mobile-current-card').isVisible(), false, 'the active skin reuses its recent card')
  await cards.first().tap()
  await phone.waitForFunction(() => document.documentElement.dataset.mobilePage === 'edit')
  assert.ok(await phone.evaluate(async () => window.openArchive === (await import('/src/app/state.ts')).appState.archive))
  console.log('PASS mobile recent skins: two columns, all records reachable, current skin reopens in place')
} finally {
  await browser.close()
  await server.close()
}
