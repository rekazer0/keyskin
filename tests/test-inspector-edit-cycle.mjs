import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"
import assert from "node:assert/strict"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"
import { ssfFixture } from "../tests/helpers/ssf-fixture.mjs"
import { SkinArchive } from "../src/skin.ts"
import { readFileSync } from "node:fs"
import { chromium } from "playwright"
import { createServer } from "vite"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41943, strictPort: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = []
page.on("pageerror", (error) => errors.push(error.message))
const layoutPath = "light/skin/port/py_26.ini"
const stylePath = "light/skin/res/default.css"
const fixture = SkinArchive.open(bdsFixture())
fixture.setText(layoutPath, fixture.getText(layoutPath).replace("KEY_NUM=2", "KEY_NUM=4") +
  "\n[KEY3]\nFORE_STYLE=121,122\nVIEW_RECT=230,0,100,120\nCENTER=w\n[KEY4]\nFORE_STYLE=121,122\nVIEW_RECT=340,0,100,120\nCENTER=e\n")
fixture.setText(stylePath, fixture.getText(stylePath) + "\n[STYLE121]\nSHOW=Q\nFONT_SIZE=40\n[STYLE122]\nSHOW=!\nFONT_SIZE=30\n")
const baidu = fixture.toBytes("bds")
async function open(format, bytes) {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.locator(".template-card").first().waitFor({ state: "attached" })
  await dismissStartupDisclaimer(page)
  await page.locator("#browser-open").setInputFiles({ name: `test.${format}`, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) })
  await page.waitForFunction(async format => (await import("/src/app/state.ts")).appState.archive?.format === format && !document.querySelector("#open").disabled, format)
  const close = page.locator("#file-operation-dialog[open] #file-operation-close")
  if (await close.isVisible()) await close.click()
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()
}
const selectKey = key => page.evaluate(async key => {
  const { appState } = await import("/src/app/state.ts")
  await (await import("/src/app/navigation.ts")).selectFile("light/skin/port/py_26.ini", "overview")
  appState.selectedKeySections = [key]
  ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
}, key)
try {
  await open("bds", baidu)
  await selectKey("KEY2")
  const width = page.locator('[data-key-field="width"]')
  const originalWidth = await width.inputValue()
  await width.fill(String(Number(originalWidth) + 1))
  await width.press("Enter")
  const widthRow = width.locator('xpath=ancestor::div[@class="ui-field"][1]')
  const history = action => page.evaluate(async action => (await import("/src/app/edit-history.ts"))[action](), action)
  await history("undo")
  assert.equal(await widthRow.getAttribute("data-modified"), null)
  await history("redo")
  assert.equal(await widthRow.getAttribute("data-modified"), "", "redo marks a static field as changed again")
  await page.locator(".inspector-reset").click()
  assert.equal(await width.inputValue(), originalWidth)
  await selectKey("KEY3")
  const groupButton = name => page.locator("#mobile-inspector-groups").getByRole("button", { name, exact: true })
  assert.equal(await groupButton("文字").count(), 0, "key text is now edited on the style")
  await groupButton("样式").click()
  const dialog = page.locator("#style-reference-editor[open]")
  const openText = () => page.getByRole("button", { name: "编辑文字样式", exact: true }).first().click()
  const show = dialog.getByRole("textbox", { name: "显示文字", exact: true })
  const readCss = () => page.evaluate(async path => (await import("/src/app/state.ts")).appState.archive.getText(path), stylePath)
  const drawn = () => page.evaluate(async () => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const context = preview.canvas.getContext("2d")
    const fillText = context.fillText
    const labels = []
    context.fillText = function (text, ...args) {
      if (["Q", "w", "!"].includes(text)) labels.push(text)
      return fillText.call(this, text, ...args)
    }
    try {
      await preview.whenDrawn()
      return labels
    } finally {
      context.fillText = fillText
    }
  })
  assert.deepEqual(await drawn(), ["Q", "!", "Q", "!"])
  const sharedCss = await readCss()
  await openText()
  assert.equal(await show.inputValue(), "Q")
  await show.fill("w")
  await show.press("Tab")
  assert.equal(await readCss(), sharedCss, "the edit remains a draft until saved")
  await dialog.getByRole("button", { name: "另存为新样式", exact: true }).click()
  await dialog.waitFor({ state: "hidden" })
  assert.deepEqual(await drawn(), ["w", "!", "Q", "!"], "only the selected key's first layer changes on the canvas")
  assert.ok((await readCss()).startsWith(sharedCss), "the original styles remain untouched")
  await history("undo")
  assert.deepEqual(await drawn(), ["Q", "!", "Q", "!"])
  assert.equal(await readCss(), sharedCss, "one undo removes the private style and restores the layout reference")
  await history("redo")
  assert.deepEqual(await drawn(), ["w", "!", "Q", "!"])
  await history("undo")
  assert.deepEqual(await drawn(), ["Q", "!", "Q", "!"])
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    ;(await import("/src/app/navigation.ts")).selectFile("light/skin/port/cand1.cnd", "overview")
    appState.selectedCandidate = "parts"
    appState.selectedToolbarSections = ["ICON1"]
    ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
  })
  const iconWidth = page.locator('#document-fields [data-document-key="SIZE"] input[type="number"]:visible').first()
  const beforeIcon = await iconWidth.inputValue()
  await iconWidth.fill(String(Number(beforeIcon) + 2))
  await iconWidth.press("Tab")
  await history("undo")
  await history("redo")
  await page.locator(".inspector-reset").click()
  assert.equal(await iconWidth.inputValue(), beforeIcon, "history refresh keeps the toolbar selection and its reset baseline")
  const asset = path => readFileSync(new URL(`../public/${path}`, import.meta.url))
  for (const [format, bytes] of [["bds"], ["bdi", SkinArchive.open(baidu).toBytes("bdi")],
    ["bda", asset("default-template.bda")], ["sxi", asset("templates/palm-harmony.sxi")], ["ssf", ssfFixture()]]) {
    if (bytes) await open(format, bytes)
    const state = () => page.evaluate(async () => {
      const { appState } = await import("/src/app/state.ts")
      return [appState.archive.revision, appState.undoStack.length]
    })
    const initial = await state()
    const filterButton = page.locator(".inspector-filter-open")
    await filterButton.click()
    assert.equal(await filterButton.getAttribute("aria-expanded"), "true")
    const filter = page.locator("#inspector-filter")
    await filter.fill("未匹配的属性名")
    await page.locator(".inspector-filter-empty").waitFor()
    const rewrites = await page.locator(".inspector-filter-empty").evaluate(async el => {
      let count = 0
      const observer = new MutationObserver(() => count++)
      observer.observe(el, { childList: true })
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame)
      observer.disconnect()
      return count
    })
    assert.equal(rewrites, 0, "an idle filter must not trigger another decoration frame")
    await filter.press("Tab")
    await page.keyboard.press("Enter")
    assert.equal(await filter.inputValue(), "", "the clear button works from the keyboard")
    assert.equal(await filter.evaluate(el => el === document.activeElement), true)
    await filter.press("Escape")
    assert.equal(await filterButton.getAttribute("aria-expanded"), "false")
    assert.deepEqual(await state(), initial, `${format}: searching must not edit the skin`)
  }
  assert.deepEqual(errors, [])
  console.log("Inspector: redo/reset, rebuilt empty fields and idle/keyboard filtering passed")
} finally {
  await browser.close()
  await server.close()
}
