import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { expandMobileInspector, openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41943, strictPort: false } })
await server.listen()
const browser = await chromium.launch()
const url = server.resolvedUrls.local[0]

async function selectKey(page, mobile = false) {
  await openEditorTemplate(page, "official-android-bds")
  if (await page.locator("#mode").inputValue() !== "edit") {
    await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  }
  const canvas = await page.locator("#preview").boundingBox()
  const point = { x: canvas.x + canvas.width * 0.45, y: canvas.y + canvas.height * 0.45 }
  if (mobile) {
    await page.touchscreen.tap(point.x, point.y)
    await expandMobileInspector(page)
  } else await page.mouse.click(point.x, point.y)
  await page.locator("#mobile-inspector-groups").getByRole("button", { name: "布局", exact: true }).waitFor()
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  await page.goto(url)
  await selectKey(page)
  const layout = page.locator(".key-layout-fields")
  const styles = page.locator(".key-appearance-fields")
  const rail = page.locator("#mobile-inspector-groups")
  const styleGroup = rail.getByRole("button", { name: "样式", exact: true })
  assert.equal(await layout.isVisible(), true)
  assert.equal(await styles.isVisible(), false)
  await rail.getByRole("button", { name: "布局", exact: true }).press("ArrowDown")
  assert.equal(await styleGroup.getAttribute("aria-pressed"), "true")
  assert.equal(await styles.isVisible(), true)
  assert.equal(await layout.isVisible(), false)

  await page.locator(".inspector-filter-open").click()
  const search = page.getByRole("searchbox", { name: "筛选属性" })
  await search.fill("布局")
  assert.equal(await layout.isVisible(), true, "search finds inactive groups")
  await search.fill("")
  assert.equal(await layout.isVisible(), false)
  assert.equal(await styles.isVisible(), true)
  await search.press("Escape")

  const settings = page.locator("#workspace-navigation [data-settings-entry='settings']")
  const toggle = page.locator("#inspector-grouped-display")
  await settings.click()
  assert.equal(await toggle.isChecked(), true)
  await toggle.uncheck()
  await page.locator("#settings-cancel").click()
  assert.equal(await layout.isVisible(), false, "cancel restores the grouped view")
  await settings.click()
  assert.equal(await toggle.isChecked(), true)
  await toggle.uncheck()
  await page.locator("#settings-save").click()
  await layout.waitFor()
  assert.equal(await styles.isVisible(), true, "continuous mode shows both groups")
  await styleGroup.click()
  assert.equal(await styleGroup.getAttribute("aria-pressed"), "true")
  assert.ok(await page.locator("#quick-inspector").evaluate(el => el.scrollTop > 0), "continuous mode scrolls to the chosen group")
  await page.reload()
  await settings.click()
  assert.equal(await toggle.isChecked(), false, "continuous mode persists after reload")

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await phone.goto(url)
  await selectKey(phone, true)
  assert.equal(await phone.locator(".key-appearance-fields").isVisible(), false)
  await phone.locator("#mobile-inspector-groups").getByRole("button", { name: "样式", exact: true }).tap()
  assert.equal(await phone.locator(".key-appearance-fields").isVisible(), true)
  assert.equal(await phone.locator(".key-layout-fields").isVisible(), false)
  console.log("Inspector grouped display: desktop keyboard, cross-group search, settings cancel/save/reload, mobile touch passed")
} finally {
  await browser.close()
  await server.close()
}
