import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "./helpers/open-editor-template.mjs"

const root = new URL("..", import.meta.url).pathname
const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false } })
await server.listen()
const browser = await chromium.launch()

try {
  for (const [viewport, visibleHeight] of [[{ width: 390, height: 610 }, 200], [{ width: 700, height: 390 }, 180]]) {
    const portrait = viewport.width < viewport.height
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await openEditorTemplate(page, "official-android-bds")
    const inspector = page.locator("main > .source")
    const handle = page.locator("#mobile-inspector-resize")
    if (portrait) {
      await page.locator("#mobile-project-next").click()
      await handle.press("Home")
    }
    const resting = await inspector.boundingBox()
    const check = async () => {
      const field = page.locator('#quick-inspector .ui-field input:is([type="text"], [type="number"]):enabled:visible').last()
      await field.evaluate(input => {
        input.closest("#quick-inspector").scrollTop = 0
        input.focus({ preventScroll: true })
      })
      const setKeyboard = height => page.evaluate(({ height, portrait }) => {
        // Reproduce the two existing signals without resizing the layout viewport.
        if (portrait) {
          if (height) Object.defineProperty(visualViewport, "height", { configurable: true, value: height })
          else delete visualViewport.height
          visualViewport.dispatchEvent(new Event("resize"))
        } else {
          document.documentElement.dispatchEvent(new CustomEvent("android-ime-overlap", { detail: height ? innerHeight - height : 0 }))
        }
      }, { height, portrait })
      await setKeyboard(visibleHeight)
      await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true")
      assert.ok(await field.evaluate((input, height) => {
        const scroller = input.closest("#quick-inspector").getBoundingClientRect()
        const { top, bottom } = input.getBoundingClientRect()
        return document.activeElement === input && top >= scroller.top - 1 && bottom <= Math.min(scroller.bottom, height) + 1
      }, visibleHeight), `${portrait ? "竖屏网页" : "横屏原生"}：聚焦字段必须完整露在输入法上方`)
      await setKeyboard(0)
      await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "false")
    }
    await check()
    assert.deepEqual(await inspector.boundingBox(), resting, "输入法关闭后恢复面板的位置和尺寸")
    if (portrait) {
      assert.equal(await handle.getAttribute("aria-valuenow"), "32", "不改变用户拖动过的比例")
      await page.locator("#mobile-inspector-fullscreen").click()
      await check()
      assert.equal(await page.locator(".canvas-wrap").isVisible(), false, "输入法关闭后保留原全屏状态")
    }
    await page.close()
  }
  console.log("PASS mobile inspector IME")
} finally {
  await browser.close()
  await server.close()
}
