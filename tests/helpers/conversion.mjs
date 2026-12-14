import assert from 'node:assert/strict'
import { acceptAskDialogs } from './ask-dialogs.mjs'
import { exportSkin } from './export-skin.mjs'

const timeout = 180_000

/** 在隔离的测试页面保留导出时生成的图片，切换样本时直接打开下一份。 */
export async function startConversion(page, server) {
  await acceptAskDialogs(page)
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined
    new MutationObserver(() => {
      document.querySelector('dialog[open]:not([id]):has(button[value="restore"]) button[value="cancel"]')?.click()
      document.querySelector('dialog[open]:not([id]):has(button[value="export"]) button[value="discard"]')?.click()
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
}

async function finishOperation(page) {
  await page.waitForFunction(() => !document.querySelector('#open').disabled, null, { timeout })
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) {
    await close.click()
    await page.locator('#file-operation-dialog').waitFor({ state: 'hidden', timeout })
  }
  const shareClose = page.locator('#share-dialog[open] > .ui-share-content > .ui-dialog-header button')
  if (await shareClose.isVisible()) {
    await shareClose.click()
    await page.locator('#share-dialog').waitFor({ state: 'hidden', timeout })
  }
}

export async function openConversionSkin(page, name, bytes) {
  // 同名文件也会连续打开，不能仅靠文件名判断新文档是否已加载。
  const previous = await page.evaluateHandle(async () => (await import('/src/app/state.ts')).appState.archive)
  try {
    await page.locator('#browser-open').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) })
    await page.waitForFunction(async old => {
      const { appState } = await import('/src/app/state.ts')
      return appState.archive && appState.archive !== old && !appState.fileOperationRunning
    }, previous, { timeout })
  } finally {
    await previous.dispose()
  }
  await finishOperation(page)
  const title = await page.locator('#document-name').textContent()
  assert.ok(title.includes(name.replace(/\.[^.]+$/, '')), `打开 ${name} 后显示的文档名为 ${title}`)
}

export function downloadConversion(page, format, platform) {
  const selector = `#share-dialog [data-export-format="${format}"]` + (platform ? `[data-bda-platform="${platform}"]` : '')
  return downloadFile(page, () => exportSkin(page, page.locator(selector)))
}

/** 浏览器可能直接下载，也可能因转换耗时而要求再次点按。下载开始时文件操作尚未结束。 */
export async function downloadFile(page, trigger) {
  const pending = page.waitForEvent('download', { timeout })
  pending.catch(() => {})
  await trigger()
  const tap = page.locator('#file-operation-dialog[open] button[data-variant="primary"]', { hasText: '下载' })
  const ready = tap.waitFor({ state: 'visible', timeout }).then(() => 'tap')
  if (await Promise.race([pending, ready]) === 'tap') await tap.click()
  const file = await pending
  await finishOperation(page)
  return file
}
