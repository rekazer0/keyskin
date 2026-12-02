import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41796, strictPort: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await openEditorTemplate(page, "official-android-bds")
  const toolbar = page.locator(".preview-toolbar")
  const device = toolbar.getByRole("combobox", { name: "设备与画布背景" })
  const layouts = toolbar.getByRole("combobox", { name: "皮肤布局" })
  const originalLayout = await layouts.inputValue()
  const dirty = await page.locator("#dirty").isVisible()
  const nextLayout = await layouts.locator('option[value$="/py_26.ini"]').getAttribute("value")
  assert.ok(originalLayout && nextLayout && originalLayout !== nextLayout, "menu lists actual layouts from the skin")
  await device.selectOption("canvas-dark")
  assert.equal(await page.locator(".canvas-wrap").getAttribute("data-background"), "dark")
  assert.equal(await layouts.inputValue(), originalLayout, "background does not change the layout")
  const sidebar = page.locator("#project-sidebar")
  assert.equal(await sidebar.isVisible(), false)
  assert.equal(await page.locator("#desktop-project-toggle").count(), 0)
  await layouts.selectOption(nextLayout)
  const selection = () => page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    return { layout: appState.layoutPath, selected: appState.selectedPath }
  })
  assert.deepEqual(await selection(), { layout: nextLayout, selected: nextLayout })
  await layouts.focus()
  await layouts.press("Shift+Tab")
  await page.keyboard.press("Tab")
  assert.equal(await layouts.evaluate(node => document.activeElement === node), true, "the native picker is reachable by keyboard")
  const [infoPath] = await layouts.selectOption({ label: "皮肤信息" })
  assert.equal(await layouts.inputValue(), infoPath)
  assert.deepEqual(await selection(), { layout: nextLayout, selected: infoPath })
  assert.equal(await page.locator(".skin-fields").isVisible(), true)
  assert.equal(await sidebar.isVisible(), false)
  await layouts.selectOption(originalLayout)
  assert.deepEqual(await selection(), { layout: originalLayout, selected: originalLayout })
  assert.equal(await page.locator("#dirty").isVisible(), dirty, "preview switches do not edit the skin")
  for (const width of [1440, 1024, 800]) {
    await page.setViewportSize({ width, height: 900 })
    const { overlay, center, right, first } = await toolbar.evaluate(node => {
      const toolbar = node.getBoundingClientRect()
      const device = node.querySelector("#device-control").getBoundingClientRect()
      const canvas = node.nextElementSibling.getBoundingClientRect()
      const layout = node.querySelector("#preview-layout-control").getBoundingClientRect()
      const start = node.querySelector(".preview-toolbar-start").getBoundingClientRect()
      const end = node.querySelector(".preview-toolbar-end").getBoundingClientRect()
      return {
        overlay: device.top > canvas.top && device.bottom < canvas.bottom && device.left > canvas.left &&
          device.right < canvas.right && device.left - canvas.left < device.width &&
          document.elementFromPoint(device.left + device.width / 2, device.top + device.height / 2)?.id === "device",
        center: layout.left + layout.width / 2 - (toolbar.left + toolbar.width / 2),
        right: layout.right <= end.left,
        first: node.querySelector("#toggle-guides").getBoundingClientRect().left === start.left,
      }
    })
    assert.ok(overlay && right && first && Math.abs(center) < 1, `toolbar placement at ${width}px: ${JSON.stringify({ overlay, center, right, first })}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  const source = page.locator('[data-workspace-page="source"]')
  const overview = page.locator('[data-workspace-page="overview"]')
  await source.click()
  assert.equal(await sidebar.locator(".raw-files").isVisible(), true)
  await overview.click()
  assert.equal(await sidebar.isVisible(), false)
  await layouts.selectOption(infoPath)
  await page.screenshot({ path: "/tmp/keyskin-preview-skin-info.png" })
  await layouts.selectOption(originalLayout)
  await device.selectOption("iphone-17-pro")
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await layouts.isVisible(), false, "mobile still uses the project drawer")
  await page.locator("#mobile-project-toggle").tap()
  assert.equal(await sidebar.isVisible(), true)
  await sidebar.locator(".skin-card-info").tap()
  await sidebar.waitFor({ state: "hidden" })
  assert.deepEqual(await selection(), { layout: originalLayout, selected: infoPath })
  const mobileEdit = page.locator(".mobile-preview-return")
  if (await mobileEdit.isVisible()) await mobileEdit.tap()
  await toolbar.waitFor()
  assert.equal(await device.isVisible(), true, "device picker remains available in the mobile toolbar")
  assert.deepEqual(errors, [])
  console.log("PASS canvas background overlay, centered layout picker, skin information, and mobile drawer")
} finally {
  await browser.close()
  await server.close()
}
