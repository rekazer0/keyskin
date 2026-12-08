export async function dismissStartupDisclaimer(page) {
  const dialog = page.getByRole('dialog', { name: '免责声明' })
  if (!await dialog.isVisible()) return
  await dialog.getByRole('button', { name: '我知道了' }).click()
  await dialog.waitFor({ state: 'detached' })
}

// Drive the real single-click template entry on each layout.
export async function openEditorTemplate(page, template = 'default-android', { preview = false } = {}) {
  await page.waitForSelector('.template-card', { state: 'attached' })
  await dismissStartupDisclaimer(page)
  if (await page.locator('#mobile-welcome-new').isVisible()) {
    await page.locator('#mobile-welcome-new').click()
    await page.locator(`#new-project-dialog [data-template="${template}"]`).click()
    const create = page.locator('#new-project-dialog button[value="create"]')
    if (await create.isVisible()) await create.click()
  } else {
    await page.locator(`#new-project-form [data-template="${template}"]`).click()
  }
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled && (!document.querySelector('#file-operation-dialog').open || !document.querySelector('#file-operation-close').disabled))
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  if (!preview && await page.locator('#mobile-back').isVisible()) {
    await page.evaluate(async () => {
      const { selectChoice } = await import('/src/app/mobile-layout.ts')
      await selectChoice(document.querySelector('#mode'), 'edit')
    })
  }
}

// 手机默认只露出拖柄；检查字段之前要展开属性面板。
export function expandMobileInspector(page) {
  return page.evaluate(async () => {
    const { setMobilePane } = await import('/src/app/mobile-layout.ts')
    const { resizeMobileInspector } = await import('/src/app/mobile-inspector.ts')
    setMobilePane('inspector')
    resizeMobileInspector(50)
  })
}
