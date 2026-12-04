import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { mobilePenFixture } from "../tests/helpers/mobile-pen-fixture.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41769, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const viewport of [{ width: 320, height: 668 }, { width: 393, height: 852 }]) {
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    await page.locator("#browser-open").setInputFiles({ name: "Dock.bds", mimeType: "application/octet-stream", buffer: Buffer.from(mobilePenFixture()) })
    await page.waitForFunction(() => !document.querySelector("#open").disabled && !document.querySelector("#save").disabled)
    const close = page.locator("#file-operation-dialog[open] #file-operation-close")
    if (await close.count()) await close.click()
    const toolbar = page.locator('.preview-toolbar')
    assert.equal(await toolbar.isVisible(), false, 'trial mode keeps the canvas toolbar hidden')
    for (const selector of [".simulation", ".ui-canvas-layer-status", "#preview-mode-trigger"]) {
      assert.equal(await page.locator(selector).isVisible(), false, `trial mode hides ${selector}`)
    }
    const canvas = page.locator("#preview")
    const canvasWidth = () => canvas.evaluate(node => node.getBoundingClientRect().width)
    const canvasCommand = async name => {
      await page.locator("#mobile-app-more > summary").tap()
      await page.getByRole("menuitem", { name, exact: true }).tap()
    }
    const startEditing = page.getByRole("button", { name: "开始编辑", exact: true })
    const shell = page.locator("#device-shell")
    const fitted = await shell.boundingBox()
    assert.ok(fitted.width > viewport.width * 0.9 && fitted.x >= 0 && fitted.x + fitted.width <= viewport.width,
      "mobile starts with the whole keyboard fitted across the screen")
    assert.ok(fitted.y + fitted.height < (await startEditing.boundingBox()).y, "keyboard clears the start editing button")
    const cdp = await page.context().newCDPSession(page)
    const center = fitted.x + fitted.width / 2, touchY = fitted.y + fitted.height / 2
    const fingers = (type, x, distance) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [-1, 1].map((sign, id) => ({ x: x + sign * distance, y: touchY, id })),
    })
    await fingers("touchStart", center, 40)
    await fingers("touchMove", center + 12, 50)
    await fingers("touchEnd")
    await page.waitForFunction(width => Math.abs(document.querySelector("#device-shell").getBoundingClientRect().width - width * 1.25) <= 1, fitted.width)
    const zoomed = await shell.boundingBox()
    assert.ok(Math.abs(zoomed.x + zoomed.width / 2 - center - 12) <= 1, "pinch follows the moving midpoint")
    assert.ok(await startEditing.isVisible(), "start editing stays available after zooming")
    await canvasCommand("恢复到 100%")
    assert.equal(await canvasWidth(), 1080)
    await canvasCommand("适配画布")
    assert.deepEqual(await shell.boundingBox(), fitted, "fit restores the initial size and position")
    const openSource = async () => {
      await page.locator("#mobile-app-more > summary").tap()
      await page.locator('#mobile-app-more [data-mobile-action="mobile-source-view"]').tap()
      await page.locator("html[data-mobile-source]").waitFor({ state: "attached" })
      await page.locator("#source-editor").getByRole("textbox").waitFor()
    }
    const returnToProperties = async () => {
      await page.locator(".mobile-source-return").tap()
      await page.locator("html[data-mobile-source]").waitFor({ state: "detached" })
    }
    await openSource()
    assert.equal(await page.locator("#preview").isVisible(), true, "source keeps the real canvas in trial mode")
    await returnToProperties()
    assert.equal(await page.locator("#mode").inputValue(), "preview")
    await startEditing.tap()
    await page.locator("#mobile-project-toggle").tap()
    await page.locator("#mobile-project-dialog").getByText("拼音 26 键", { exact: true }).tap()
    await page.waitForFunction(() => document.documentElement.dataset.mobileDock === "true")
    await toolbar.waitFor()
    assert.equal(await page.locator("#preview-mode-trigger").isVisible(), true)
    assert.equal(await page.locator(".ui-canvas-layer-status").isVisible(), true)
    const guides = toolbar.getByRole('button', { name: '辅助线' })
    const background = await toolbar.locator('#device').boundingBox()
    assert.ok(background.width >= 44 && background.height >= 44, 'canvas background keeps its touch target')
    const guidesBefore = await guides.getAttribute('aria-pressed')
    await guides.tap()
    assert.notEqual(await guides.getAttribute('aria-pressed'), guidesBefore)
    await guides.tap()
    await toolbar.locator('#device').selectOption('canvas-white')
    assert.equal(await page.locator('.canvas-wrap').getAttribute('data-background'), 'white')
    await toolbar.locator('#device').selectOption('canvas-checkerboard')
    const handle = page.getByRole("slider", { name: "调整画布与属性高度" })
    const dock = page.locator("main > .source")
    async function verifyDetent(label) {
      await page.waitForFunction(text => document.querySelector("#mobile-inspector-resize").getAttribute("aria-valuetext") === text, label)
      await page.waitForFunction(() => {
        const stage = document.querySelector("main > .workspace").getBoundingClientRect()
        const keyboard = document.querySelector("#preview").getBoundingClientRect()
        return keyboard.height > 20 && keyboard.top >= stage.top - 1 && keyboard.bottom <= stage.bottom + 1
      }, null, { timeout: 3000 })
      const boxes = await page.evaluate(() => Object.fromEntries(["main > .workspace", "main > .source", "#preview", "#mobile-inspector-resize"].map(selector => [selector, document.querySelector(selector).getBoundingClientRect().toJSON()])))
      const stage = boxes["main > .workspace"]
      const real = boxes["#preview"]
      assert.equal(await canvas.isVisible(), true)
      assert.ok(real.width > 20 && real.height > 20 && real.top >= stage.top - 1 && real.bottom <= stage.bottom + 1, "real keyboard stays within the visible stage")
      const layer = await page.locator('.ui-canvas-layer-status').boundingBox()
      if (layer) assert.ok(real.top >= layer.y + layer.height - 1, 'layer picker stays above the keyboard')
      assert.ok(Math.abs(stage.bottom - boxes["main > .source"].top) <= 1)
      assert.ok(boxes["#mobile-inspector-resize"].height >= 44)
      return (await dock.boundingBox()).height
    }
    // Opening source in trial mode already expanded the dock.
    await handle.press("End")
    const peek = await verifyDetent("探出")
    assert.ok(Math.abs(peek - 72) <= 1)
    assert.equal(await page.locator("#quick-inspector").isVisible(), false)
    await handle.tap()
    const half = await verifyDetent("半开")
    await handle.press("Home")
    const full = await verifyDetent("全开")
    assert.ok(peek < half && half < full)
    // Drag back down one detent, then collapse before selecting a real key.
    const grip = await handle.boundingBox()
    const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 50 }] })
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await verifyDetent("半开")
    await handle.press("End")
    await verifyDetent("探出")
    const keyPoint = (index = 0) => page.evaluate(async index => {
      const { preview } = await import("/src/app/canvas-interaction.ts")
      const { rect, section } = preview.keys.filter(item => item.editable && item.section.startsWith("KEY"))[index]
      const box = preview.canvas.getBoundingClientRect(), size = preview.logicalSize()
      return { x: box.left + (rect.x + rect.width / 2) * box.width / size.width, y: box.top + (rect.y + rect.height / 2) * box.height / size.height, section }
    }, index)
    const selectKey = async index => {
      const key = await keyPoint(index)
      await page.touchscreen.tap(key.x, key.y)
      await page.waitForFunction(section => document.querySelector("#quick-inspector").dataset.selectionNames === JSON.stringify([section]), key.section)
    }
    await selectKey(0)
    assert.equal(await handle.getAttribute("aria-valuetext"), "探出", "selecting a key keeps the dock collapsed")
    assert.equal(await page.locator("#quick-inspector").isVisible(), false)
    await handle.tap()
    await verifyDetent("半开")
    const width = page.locator('#quick-inspector [data-key-field="width"]')
    await width.waitFor()
    const geometry = await page.locator('.key-layout-fields .ui-geometry-preview').boundingBox()
    const displayWidth = await width.boundingBox()
    const padding = await page.locator('.key-layout-fields .inspector-padding-section').boundingBox()
    assert.ok(displayWidth.y + displayWidth.height <= geometry.y && geometry.y + geometry.height <= padding.y,
      'size fields come before the diagram, followed by padding')
    const snapshot = () => page.evaluate(async () => {
      const { appState } = await import("/src/app/state.ts")
      return appState.archive.getText(appState.layoutPath)
    })
    const before = await snapshot()
    const value = Number(await width.inputValue())
    await width.fill(String(value + 1))
    await width.press("Tab")
    assert.notEqual(await snapshot(), before, "selected key writes back to the same layout document")
    await page.locator("#mobile-undo").tap()
    assert.equal(await width.inputValue(), String(value))
    assert.equal(await snapshot(), before, "one undo restores the original layout")
    await handle.dblclick()
    await verifyDetent("全开")
    await selectKey(9)
    assert.equal(await handle.getAttribute("aria-valuetext"), "全开", "switching keys keeps the dock fully open")
    await page.locator("#inspector-source-toggle").tap()
    await page.locator("#source-editor").waitFor()
    await verifyDetent("全开")
    await page.locator("#inspector-source-toggle").tap()
    const surface = await page.locator('.canvas-wrap').boundingBox()
    await page.touchscreen.tap(surface.x + 4, surface.y + surface.height / 2)
    await page.waitForFunction(() => document.querySelector("#quick-inspector").dataset.selectionNames === "[]")
    await verifyDetent("全开")
    await handle.press("End")
    await verifyDetent('探出')
    await page.getByRole('button', { name: '全选按键' }).tap()
    await page.locator('#selected-key').filter({ hasText: /已选 \d+ 个按键/ }).waitFor()
    await verifyDetent('探出')
    const header = await page.locator('.source .key-inspector-title').boundingBox()
    assert.ok(header.y + header.height - (await handle.boundingBox()).y <= 73, 'multi-select heading fits below the grip')
    await openSource()
    await toolbar.waitFor()
    await verifyDetent("半开")
    const sourceKey = await keyPoint()
    await page.touchscreen.tap(sourceKey.x, sourceKey.y)
    await page.waitForFunction(async section => {
      const { appState } = await import("/src/app/state.ts")
      return appState.selectedKeySections.length === 1 && appState.selectedKeySections[0] === section
    }, sourceKey.section)
    assert.equal(await page.locator("#source-editor").isVisible(), true)
    await handle.press("Home")
    await verifyDetent("全开")
    await page.locator("#mobile-project-toggle").tap()
    await page.locator("#mobile-project-dialog .raw-files").waitFor()
    await page.locator("#mobile-files-close").tap()
    await returnToProperties()
    assert.equal(await page.locator("#source-editor").isVisible(), false)
    assert.equal(await canvas.isVisible(), true)
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log("PASS mobile three-detent dock, real touch canvas, key write-back and undo")
} finally {
  await browser.close()
  await server.close()
}
