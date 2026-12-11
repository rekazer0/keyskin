import assert from "node:assert/strict"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41894, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
try {
  for (const [engine, mobile] of [[chromium, false], [webkit, true]]) {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        hasTouch: mobile, reducedMotion: "reduce",
      })
      await page.goto(url)
      await openEditorTemplate(page, "xiaomi-unified-rounded-blur")
      const layouts = page.locator("#preview-layout")
      const keyboard = page.locator("#device-shell")
      const layoutBefore = await layouts.inputValue()
      const outline = () => layouts.evaluate(node => getComputedStyle(node.parentElement).outlineStyle)
      if (mobile) await layouts.tap()
      else await layouts.click()
      assert.equal(await outline(), "none", "点按布局下拉时不显示黑色焦点外框")
      await page.keyboard.press("Escape")
      if (!mobile) {
        await layouts.press("Shift+Tab")
        await page.keyboard.press("Tab")
        assert.ok(await layouts.evaluate(node => node.matches(":focus-visible") && getComputedStyle(node.parentElement).boxShadow !== "none"),
          "键盘导航保留可见焦点")
      }
      const state = () => page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        return [appState.layoutPath, appState.archive.revision, appState.undoStack.length]
      })
      const initial = await state()
      // 手机与桌面都从画布工具行的布局下拉进入皮肤信息。
      const openInfo = () => layouts.selectOption({ label: "皮肤信息" })
      await openInfo()
      const artwork = page.locator('#atlas-canvas[aria-label="效果预览"]')
      await artwork.waitFor()
      const difference = await artwork.evaluate(async canvas => {
        const { appState } = await import("/src/app/state.ts")
        const previewPath = document.querySelector(".skin-card-preview")?.dataset.path
        const bytes = previewPath && appState.archive?.getBytes(previewPath)
        if (!bytes) return Infinity
        const image = await createImageBitmap(new Blob([bytes]))
        if (canvas.width !== image.width || canvas.height !== image.height) return Infinity
        const expected = document.createElement("canvas")
        expected.width = image.width
        expected.height = image.height
        const context = expected.getContext("2d")
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        const actual = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
        return actual.reduce((max, value, index) => Math.max(max, Math.abs(value - pixels[index])), 0)
      })
      assert.ok(difference <= 1, `画布显示皮肤包里的真实预览图，像素最大分量差 ${difference}`)
      assert.equal(await page.locator(".skin-fields").isVisible(), true)
      assert.equal(await keyboard.isVisible(), false)
      if (mobile) {
        assert.ok(await artwork.evaluate(canvas => !!canvas.closest(".canvas-wrap")), "手机效果预览画在画布区，而不是塞进检查器")
        const fieldsTop = await page.locator(".skin-fields").evaluate(node => node.getBoundingClientRect().top)
        const inspectorBottom = await page.locator("#quick-inspector").evaluate(node => node.getBoundingClientRect().bottom)
        assert.ok(fieldsTop < inspectorBottom, "手机检查器首屏即显示皮肤信息字段")
      }
      const fit = await artwork.evaluate(canvas => {
        const box = canvas.getBoundingClientRect()
        const figure = canvas.parentElement.getBoundingClientRect()
        const scale = Math.min(1, figure.width / canvas.width, figure.height / canvas.height)
        return Math.abs(box.width - canvas.width * scale) < 1 && Math.abs(box.height - canvas.height * scale) < 1
      })
      assert.ok(fit, "预览图在可用空间内等比显示")
      await layouts.selectOption(layoutBefore)
      await keyboard.waitFor()
      await artwork.waitFor({ state: "hidden" })
      assert.deepEqual(await state(), initial, "查看和返回均不写入皮肤")

      await page.reload()
      await openEditorTemplate(page, "official-android-bds")
      const defaultLayout = await layouts.inputValue()
      const defaultState = await state()
      await openInfo()
      await page.getByRole("img", { name: "没有效果预览图" }).waitFor()
      assert.equal(await keyboard.isVisible(), false)
      assert.equal(await artwork.isVisible(), false)
      const openGeneral = async (suffix) => {
        const [path] = await layouts.selectOption({ label: "通用配置" })
        assert.ok(path.endsWith(suffix))
        assert.equal(await layouts.inputValue(), path)
        assert.equal(await page.evaluate(async () => (await import("/src/app/state.ts")).appState.selectedPath), path)
        await keyboard.waitFor()
        await page.locator("#document-fields .ui-field").first().waitFor()
      }
      await openGeneral("/gen.ini")
      assert.deepEqual(await state(), defaultState, "查看通用配置保留当前键盘，且不写入皮肤")
      const components = layouts.locator('optgroup[label="键盘组件"] option')
      const entries = await components.evaluateAll(nodes => nodes.map(node => [node.label, node.value]))
      assert.deepEqual(entries, await page.locator('[data-overview-group="键盘组件"] .nav-item[data-path]').evaluateAll(rows =>
        rows.map(row => [row.querySelector(".nav-label").textContent, row.dataset.path])))
      assert.ok(entries.length > 0, "下拉显示当前皮肤实际提供的键盘组件")
      for (const [label, path] of entries) {
        await layouts.selectOption(path)
        assert.equal(await layouts.inputValue(), path, `下拉保留所选组件：${label}`)
        assert.equal(await page.evaluate(async () => (await import("/src/app/state.ts")).appState.selectedPath), path)
        await keyboard.waitFor()
      }
      await layouts.selectOption(defaultLayout)
      await keyboard.waitFor()
      assert.equal(await layouts.inputValue(), defaultLayout)
      assert.deepEqual(await state(), defaultState, "查看组件和返回布局均不写入皮肤")

      await page.reload()
      await openEditorTemplate(page, "palm-harmony")
      const palmLayout = await layouts.inputValue()
      const palmState = await state()
      await openGeneral("/b/defaultGlobal")
      assert.equal(await page.locator("#selected-key").textContent(), "通用配置")
      await layouts.selectOption(palmLayout)
      assert.equal(await layouts.inputValue(), palmLayout)
      assert.deepEqual(await state(), palmState, "查看手心通用配置和返回布局均不写入皮肤")
      console.log(`${engine.name()}: 下拉焦点、皮肤信息预览、通用配置、键盘组件和返回布局正常`)
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
