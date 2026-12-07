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
      const state = () => page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        return [appState.layoutPath, appState.archive.revision, appState.undoStack.length]
      })
      const initial = await state()
      const openInfo = async () => {
        if (mobile) {
          await page.locator("#mobile-project-toggle").tap()
          await page.locator(".skin-card-info").tap()
        } else {
          await layouts.selectOption({ label: "皮肤信息" })
        }
      }
      await openInfo()
      const artwork = page.locator('#atlas-canvas[aria-label="效果预览"]')
      await artwork.waitFor()
      await page.waitForFunction(() => {
        const image = document.querySelector(".skin-card-preview img")
        const canvas = document.querySelector("#atlas-canvas")
        return image?.naturalWidth > 0 && canvas.width === image.naturalWidth && canvas.height === image.naturalHeight
      })
      const difference = await artwork.evaluate(canvas => {
        const expected = document.createElement("canvas")
        expected.width = canvas.width
        expected.height = canvas.height
        const context = expected.getContext("2d")
        context.drawImage(document.querySelector(".skin-card-preview img"), 0, 0)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        const actual = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
        return actual.reduce((max, value, index) => Math.max(max, Math.abs(value - pixels[index])), 0)
      })
      assert.ok(difference <= 1, `画布显示皮肤包里的真实预览图，像素最大分量差 ${difference}`)
      assert.equal(await page.locator(".skin-fields").isVisible(), true)
      assert.equal(await keyboard.isVisible(), false)
      const fit = await artwork.evaluate(canvas => {
        const box = canvas.getBoundingClientRect()
        const figure = canvas.parentElement.getBoundingClientRect()
        return box.width <= figure.width && box.height <= figure.height && Math.abs(box.height * canvas.width / canvas.height - box.width) < 1
      })
      assert.ok(fit, "预览图在可用空间内等比显示")
      if (mobile) await page.getByRole("button", { name: "返回编辑", exact: true }).tap()
      else await layouts.selectOption(layoutBefore)
      await keyboard.waitFor()
      await artwork.waitFor({ state: "hidden" })
      assert.deepEqual(await state(), initial, "查看和返回均不写入皮肤")

      await page.reload()
      await openEditorTemplate(page, "official-android-bds")
      await openInfo()
      await page.getByRole("img", { name: "没有效果预览图" }).waitFor()
      assert.equal(await keyboard.isVisible(), false)
      assert.equal(await artwork.isVisible(), false)
      console.log(`${engine.name()}: 皮肤信息显示包内预览图、缺图状态和返回布局正常`)
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
