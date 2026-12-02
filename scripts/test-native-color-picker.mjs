import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, devices } from 'playwright'
import { createServer } from 'vite'
import { SkinArchive } from '../src/skin.ts'
import { bdsFixture } from '../tests/helpers/baidu-fixture.mjs'
import { dismissStartupDisclaimer, expandMobileInspector } from '../tests/helpers/open-editor-template.mjs'

let server, browser
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } })
  await server.listen()
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  await server?.close()
})

async function openCandidate(t, device, tauri = false) {
  const page = await browser.newPage(devices[device])
  t.after(() => page.close())
  await page.addInitScript(() => localStorage.setItem('onboarding-tour-v1', 'done'))
  if (tauri) {
    await page.addInitScript(() => {
      localStorage.setItem('source-directory-enabled', 'false')
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        invoke: async command => {
          if (command === 'take_opened_files' || command === 'model_oauth_accounts') return []
          if (command === 'plugin:window|scale_factor') return 1
          return null
        },
      }
    })
  }
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)

  const archive = SkinArchive.open(bdsFixture())
  const candidate = 'light/skin/port/cand1.cnd'
  const styles = 'light/skin/res/default.css'
  archive.setText(candidate, archive.getText(candidate).replace('[CAND]', '[CAND]\nFORE_STYLE=7'))
  archive.setText(styles, `${archive.getText(styles)}\n[STYLE7]\nFONT_SIZE=40\nNM_COLOR=FF36383C\nHL_COLOR=80448FFF\n`)
  await page.locator('#browser-open').setInputFiles({ name: 'color.bds', mimeType: 'application/octet-stream', buffer: Buffer.from(archive.toBytes('bds')) })
  await page.waitForFunction(() => !document.querySelector('#open').disabled)
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  await page.locator('.mobile-preview-return').click()
  await page.evaluate(async path => (await import('/src/app/navigation.ts')).selectFile(path), candidate)
  await expandMobileInspector(page)

  const snapshot = () => page.evaluate(async path => {
    const { appState } = await import('/src/app/state.ts')
    return { text: appState.archive.getText(path), undo: appState.undoStack.length }
  }, styles)
  const picker = page.locator('#text-style-rows .ui-color-field').nth(1).locator('input[type=color]')
  await picker.waitFor()
  assert.equal(await picker.inputValue(), '#448fff')
  const undo = () => page.evaluate(async () => (await import('/src/app/edit-history.ts')).undo())
  return { picker, snapshot, undo }
}

// Replay events delivered to the page; Playwright cannot drive the OS dialog.
function adjust(input, value, change = true) {
  return input.evaluate((node, { value, change }) => {
    node.value = value
    node.dispatchEvent(new Event('input', { bubbles: true }))
    if (change) node.dispatchEvent(new Event('change', { bubbles: true }))
    return node.isConnected && document.activeElement === node
  }, { value, change })
}

test('iPhone candidate color picker writes only after closing', async t => {
  const { picker, snapshot, undo } = await openCandidate(t, 'iPhone 13')
  const before = await snapshot()
  const input = await picker.elementHandle()
  await input.focus()
  for (const value of ['#458fff', '#469fff', '#aabbcc']) {
    assert.equal(await adjust(input, value), true)
    assert.deepEqual(await snapshot(), before)
  }
  await input.evaluate(node => node.blur())
  const after = await snapshot()
  assert.equal(after.text, before.text.replace('HL_COLOR=80448FFF', 'HL_COLOR=80AABBCC'))
  assert.equal(after.undo, before.undo + 1)
  assert.equal(await picker.inputValue(), '#aabbcc')
  const reopened = await picker.elementHandle()
  await reopened.focus()
  assert.equal(await adjust(reopened, '#123456'), true)
  assert.equal(await adjust(reopened, '#aabbcc'), true)
  await reopened.evaluate(node => node.blur())
  assert.deepEqual(await snapshot(), after)
  await undo()
  assert.deepEqual(await snapshot(), before)
})

for (const tauri of [false, true]) {
  test(`Android ${tauri ? 'Tauri' : 'web'} candidate color picker commits on change without waiting for blur`, async t => {
    const { picker, snapshot, undo } = await openCandidate(t, 'Pixel 7', tauri)
    const before = await snapshot()
    const input = await picker.elementHandle()
    await input.focus()
    assert.equal(await adjust(input, '#458fff', false), true)
    assert.deepEqual(await snapshot(), before)
    await adjust(input, '#aabbcc')
    assert.deepEqual(await snapshot(), {
      text: before.text.replace('HL_COLOR=80448FFF', 'HL_COLOR=80AABBCC'),
      undo: before.undo + 1,
    })
    assert.equal(await picker.inputValue(), '#aabbcc')
    await undo()
    assert.deepEqual(await snapshot(), before)
  })
}
