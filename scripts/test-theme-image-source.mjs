import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41941, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const template of ["default-android", "official-android-bds"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await openEditorTemplate(page, template)
    const changeTheme = () => page.locator('.preview-toolbar [data-mobile-choice="theme"]').click()
    const layouts = page.locator("#preview-layout")
    assert.equal(await page.locator("#theme").inputValue(), "light")
    await layouts.selectOption("light/skin/port/bh.ini")
    await changeTheme()
    const createTheme = page.getByRole("dialog", { name: "创建深色目录？" })
    await createTheme.getByRole("button", { name: "创建并切换" }).click()
    await createTheme.waitFor({ state: "hidden" })
    assert.equal(await layouts.inputValue(), "dark/skin/port/bh.ini", template)
    const archiveChanges = () => page.evaluate(async () => [...(await import("/src/app/state.ts")).appState.archive.changed])
    const initial = await archiveChanges()
    await changeTheme()
    assert.equal(await layouts.inputValue(), "light/skin/port/bh.ini", template)
    await page.locator('#inspector-source-toggle').press("Enter")
    assert.match(await page.locator('#source-context').textContent(), /^浅色 · .*笔画/)
    await changeTheme()
    assert.match(await page.locator('#source-context').textContent(), /^深色 · .*笔画/)
    await page.locator('[data-workspace-page="resources"]').click()
    await page.locator('[data-resource-page="image"]').click()
    const cards = page.locator('#resource-gallery [role="option"]')
    await cards.first().waitFor()
    const usedImage = await page.evaluate(async () => {
      const { resourceImageSlices } = await import("/src/app/tile-editing.ts")
      return [...document.querySelectorAll('#resource-gallery [role="option"][data-path]')]
        .map(card => card.dataset.path).find(path => path.startsWith("dark/") && resourceImageSlices(path).length > 1)
    })
    assert.ok(usedImage, `${template}: dark image with multiple parameter targets`)
    await page.locator(`#resource-gallery [data-path=${JSON.stringify(usedImage)}]`).click()
    const slices = page.getByRole("listbox", { name: "图片切片" }).getByRole("option")
    await slices.nth(1).click()
    const selection = await slices.nth(1).textContent()
    assert.equal(await slices.nth(1).getAttribute("aria-selected"), "true")
    await slices.nth(1).press("Enter")
    const openParameters = page.locator("#atlas-editor-dialog").getByRole("button", { name: "编辑图片参数" })
    await openParameters.press("Enter")
    await page.locator("#source-editor .cm-source-selected").first().waitFor()
    assert.equal(await page.locator("#source-context").textContent(), "深色 · 图片参数")
    const target = await page.evaluate(async () => {
      const { appState } = await import("/src/app/state.ts")
      const { sourceImageRange } = await import("/src/app/config-context.ts")
      const { source } = await import("/src/app/canvas-interaction.ts")
      const range = sourceImageRange(source.value)
      return { ...appState.sourceImageTarget, text: range && source.value.slice(...range), layout: appState.layoutPath, changed: [...appState.archive.changed] }
    })
    assert.equal(target.layout, "dark/skin/port/bh.ini")
    assert.match(target.path, /^dark\//)
    assert.deepEqual(target.changed, initial, "view changes do not edit files")
    if (template === "default-android") {
      const [, key, state] = /STYLE (\d+) · (正常|按下)/.exec(selection)
      assert.deepEqual(target.fragment, ["imageStyles", String(Number(key) - 1000000), state === "按下" ? "highlightImage" : "normalImage"])
      assert.ok(target.text.includes(usedImage.split("/").pop().replace(/\.png$/i, "")))
    } else {
      assert.equal(target.fragment, selection.match(/IMG\d+/)[0])
      assert.ok(target.text.trimStart().startsWith(`[${target.fragment}]`))
    }
    if (template === "default-android") {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator("#mobile-more").tap()
      await page.locator('#mobile-workbench [data-workbench-page="resources"]').tap()
      await page.locator('[data-mobile-resource-choice="image"]').tap()
      await page.locator(`#resource-gallery [data-path=${JSON.stringify(usedImage)}]`).tap()
      await openParameters.tap()
      await page.locator('#source-editor:visible .cm-source-selected').first().waitFor()
      assert.equal(await page.locator("#source-context").textContent(), "深色 · 图片参数")
      assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false)
    } else {
      await page.locator('[data-workspace-page="overview"]').click()
      await changeTheme()
      await page.evaluate(async () => (await import("/src/app/state.ts")).appState.archive.delete("dark/skin/port/bh.ini"))
      await changeTheme()
      const missing = page.getByRole("dialog", { name: "深色外观没有当前布局" })
      await missing.getByRole("button", { name: "知道了" }).click()
      assert.equal(await layouts.inputValue(), "light/skin/port/bh.ini")
      assert.equal(await page.locator("#theme").inputValue(), "light")
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log("PASS theme keeps stroke layout and image parameters open in the matching source")
} finally {
  await browser.close()
  await server.close()
}
