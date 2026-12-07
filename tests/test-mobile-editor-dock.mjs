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
    await page.locator("#mobile-project-toggle").tap()
    await page.locator("#mobile-project-dialog").getByText("拼音 26 键", { exact: true }).tap()
    await page.locator("#mobile-project-dialog").waitFor({ state: "hidden" })
    await shell.waitFor()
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
    await page.locator("#mobile-canvas-options").tap()
    const options = page.getByRole("dialog", { name: "画布选项", exact: true })
    assert.equal(await options.getByRole("group", { name: "预览模式", exact: true }).isVisible(), true)
    const background = options.getByRole('combobox', { name: '设备与画布背景' })
    const backgroundBox = await background.boundingBox()
    assert.ok(backgroundBox.width >= 44 && backgroundBox.height >= 44, 'canvas background keeps its touch target in options')
    await background.selectOption('canvas-white')
    assert.equal(await page.locator('.canvas-wrap').getAttribute('data-background'), 'white')
    await background.selectOption('canvas-checkerboard')
    await options.getByRole("button", { name: "关闭", exact: true }).tap()
    assert.equal(await page.locator('.canvas-wrap').evaluate(node => {
      const style = getComputedStyle(node)
      const size = style.getPropertyValue('--checker-size').trim()
      return style.backgroundSize === `${size} ${size}`
    }), true, 'mobile uses the shared canvas checker size')
    assert.equal(await page.locator(".ui-canvas-layer-status").isVisible(), true)
    const guides = toolbar.getByRole('button', { name: '辅助线' })
    assert.equal(await toolbar.locator('#device-control').isVisible(), false)
    const guidesBefore = await guides.getAttribute('aria-pressed')
    await guides.tap()
    assert.notEqual(await guides.getAttribute('aria-pressed'), guidesBefore)
    await guides.tap()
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
      const dockBox = await dock.boundingBox()
      const navBox = await page.locator("#mobile-navigation").boundingBox()
      return navBox.y - dockBox.y
    }
    // Opening source in trial mode already expanded the dock.
    await handle.press("End")
    const peek = await verifyDetent("探出")
    assert.ok(peek >= 44 && peek <= 100, "peek leaves its object header reachable above navigation")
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
    const thumbnail = page.locator('#selected-key-preview canvas')
    await thumbnail.waitFor()
    assert.ok(await thumbnail.evaluate(canvas => {
      const box = canvas.parentElement, ratio = window.devicePixelRatio
      return canvas.width <= Math.ceil(box.clientWidth * ratio) && canvas.height <= Math.ceil(box.clientHeight * ratio)
    }), 'the key thumbnail uses only the pixels required by the inspector header')
    const displayWidth = await width.boundingBox()
    const padding = await page.locator('.key-layout-fields .inspector-padding-section').boundingBox()
    const commands = await page.locator('.mobile-key-layout-actions').boundingBox()
    assert.equal(await page.locator('.key-layout-fields .ui-geometry-preview').isVisible(), false)
    assert.ok(displayWidth.y + displayWidth.height <= commands.y && commands.y + commands.height <= padding.y,
      'size fields and touch commands come before padding')
    const nudgePad = page.getByRole('group', { name: '方向微调' })
    assert.equal(await page.getByRole('button', { name: '更多对象操作' }).count(), 0)
    const targets = await nudgePad.getByRole('button').evaluateAll(buttons => Object.fromEntries(
      buttons.map(button => [button.dataset.direction, button.getBoundingClientRect().toJSON()]),
    ))
    const { up, left, center: stick, right, down } = targets
    assert.equal(Object.keys(targets).length, 5)
    assert.ok(Object.values(targets).every(box => box.width >= 44 && box.height >= 44))
    assert.ok(up.x === stick.x && stick.x === down.x && up.y < stick.y && stick.y < down.y)
    assert.ok(left.y === stick.y && stick.y === right.y && left.x < stick.x && stick.x < right.x)
    const copy = await page.getByRole('button', { name: '复制按键' }).boundingBox()
    const remove = await page.getByRole('button', { name: '删除按键' }).boundingBox()
    assert.ok(copy.x >= commands.x && copy.y < remove.y && copy.x + copy.width <= left.x && remove.x + remove.width <= left.x)
    const xPosition = page.locator('[data-key-field="x"]')
    const yPosition = page.locator('[data-key-field="y"]')
    const originalX = Number(await xPosition.inputValue())
    const originalY = Number(await yPosition.inputValue())
    await page.getByRole('button', { name: '向右移动 1 像素' }).tap()
    assert.equal(Number(await xPosition.inputValue()), originalX + 1)
    await page.locator('#mobile-undo').tap()
    assert.equal(Number(await xPosition.inputValue()), originalX)
    const joystick = nudgePad.getByRole('button', { name: '拖动微调位置，也可使用方向键' })
    await page.getByRole('switch', { name: '跟随显示区域' }).tap()
    const readLayout = () => page.evaluate(async () => {
      const { appState } = await import('/src/app/state.ts')
      return { text: appState.archive.getText(appState.layoutPath), undo: appState.undoStack.length }
    })
    const beforeDrag = await readLayout()
    await canvas.evaluate(node => {
      const context = node.getContext('2d'), { fillText, strokeRect } = context
      context.fillText = function (text, x, y, ...rest) {
        if (text === 'Q') node.dataset.testKeyPosition = `${x},${y}`
        return fillText.call(this, text, x, y, ...rest)
      }
      context.strokeRect = function (x, y, width, height) {
        if (this.getLineDash().length) node.dataset.testTouchPosition = `${x},${y}`
        return strokeRect.call(this, x, y, width, height)
      }
    })
    await page.evaluate(async () => (await import('/src/app/canvas-interaction.ts')).preview.draw())
    await page.waitForFunction(() => document.querySelector('#preview').dataset.testTouchPosition)
    const [paintX, paintY] = (await canvas.getAttribute('data-test-key-position')).split(',').map(Number)
    const [guideX, guideY] = (await canvas.getAttribute('data-test-touch-position')).split(',').map(Number)
    const checkPaintedKey = (dx, dy) => page.waitForFunction(({ key, touch }) => {
      const { testKeyPosition, testTouchPosition } = document.querySelector('#preview').dataset
      return testKeyPosition === key && testTouchPosition === touch
    }, { key: `${paintX + dx},${paintY + dy}`, touch: `${guideX + dx},${guideY + dy}` }, { timeout: 3000 })
    const dragJoystick = async finish => {
      await joystick.scrollIntoViewIfNeeded()
      const box = await joystick.boundingBox()
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 8, y: y + 8 }] })
      await checkPaintedKey(2, 2)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 16, y: y - 12 }] })
      await checkPaintedKey(4, -3)
      assert.deepEqual(await readLayout(), beforeDrag, 'a held joystick paints the draft without writing to the layout or history')
      await cdp.send('Input.dispatchTouchEvent', { type: finish, touchPoints: [] })
      await (finish === 'touchEnd' ? checkPaintedKey(4, -3) : checkPaintedKey(0, 0))
      assert.equal(await joystick.evaluate(button => button.style.translate), '', 'the handle returns to center')
    }
    await dragJoystick('touchCancel')
    assert.equal(Number(await xPosition.inputValue()), originalX)
    assert.equal(Number(await yPosition.inputValue()), originalY)
    const stickBox = await joystick.boundingBox()
    const stickX = stickBox.x + stickBox.width / 2, stickY = stickBox.y + stickBox.height / 2
    await page.mouse.move(stickX, stickY)
    await page.mouse.down()
    await page.mouse.move(stickX + 16, stickY - 12)
    await checkPaintedKey(4, -3)
    await page.keyboard.press('Escape')
    await checkPaintedKey(0, 0)
    await page.mouse.up()
    assert.equal(await joystick.evaluate(button => button.style.translate), '')
    assert.equal(Number(await xPosition.inputValue()), originalX)
    assert.equal(Number(await yPosition.inputValue()), originalY)
    await dragJoystick('touchEnd')
    assert.equal(Number(await xPosition.inputValue()), originalX + 4)
    assert.equal(Number(await yPosition.inputValue()), originalY - 3)
    assert.equal((await readLayout()).undo, beforeDrag.undo + 1)
    await page.locator('#mobile-undo').tap()
    await checkPaintedKey(0, 0)
    assert.deepEqual(await readLayout(), beforeDrag)
    assert.equal(Number(await xPosition.inputValue()), originalX)
    assert.equal(Number(await yPosition.inputValue()), originalY)
    await joystick.press('ArrowDown')
    assert.equal(Number(await yPosition.inputValue()), originalY + 1)
    await page.locator('#mobile-undo').tap()
    assert.equal(Number(await yPosition.inputValue()), originalY)
    await page.locator('#mobile-undo').tap()
    await width.scrollIntoViewIfNeeded()
    const before = await readLayout()
    const value = Number(await width.inputValue())
    await width.fill(String(value + 1))
    await width.press("Tab")
    assert.notEqual((await readLayout()).text, before.text, "selected key writes back to the same layout document")
    await page.locator("#mobile-undo").tap()
    assert.equal(await width.inputValue(), String(value))
    assert.deepEqual(await readLayout(), before, "one undo restores the original layout")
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
    assert.equal(await page.getByRole('button', { name: '全选按键' }).count(), 0)
    const header = await page.locator('.source .key-inspector-title').boundingBox()
    assert.ok(header.y + header.height - (await handle.boundingBox()).y <= 50, 'the compact heading fits below the grip')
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
    await handle.press("End")
    const layerPicker = page.getByRole("dialog", { name: "图层" })
    const chooseLayer = async name => {
      await page.locator(".ui-canvas-layer-status").tap()
      await layerPicker.getByRole("option", { name, exact: true }).tap()
      await layerPicker.waitFor({ state: "detached" })
    }
    await chooseLayer("前景 1")
    const { section } = await keyPoint()
    const artworkFrame = page.locator(`.ui-canvas-layer-edit[data-section="${section}"]`)
    await page.waitForFunction(async () => {
      const { appState } = await import("/src/app/state.ts")
      return appState.previewLayerSelection?.sections.length > 1
    })
    await artworkFrame.waitFor()
    const artwork = await artworkFrame.boundingBox()
    await page.touchscreen.tap(artwork.x + artwork.width / 2, artwork.y + artwork.height / 2)
    await page.waitForFunction(async section => {
      const { appState } = await import("/src/app/state.ts")
      return JSON.stringify(appState.previewLayerSelection?.sections) === JSON.stringify([section])
    }, section)
    await handle.tap()
    await verifyDetent("半开")
    const styleJoystick = page.locator("#mobile-style-nudge").getByRole("button", { name: "拖动微调位置，也可使用方向键" })
    await styleJoystick.scrollIntoViewIfNeeded()
    const readStyle = () => page.evaluate(async section => {
      const { appState } = await import("/src/app/state.ts")
      const { preview } = await import("/src/app/canvas-interaction.ts")
      const { foregroundOffset, paddedRect } = await import("/src/preview-items.ts")
      const key = preview.keys.find(key => key.section === section)
      return { offset: foregroundOffset(preview.offsets, key, 0, paddedRect(key)), rect: key.rect,
        refs: key.foreStyles, undo: appState.undoStack.length }
    }, section)
    const beforeStyle = await readStyle()
    const frameLeft = () => artworkFrame.evaluate(frame => parseFloat(frame.style.left))
    const initialLeft = await frameLeft()
    const dragStyle = async finish => {
      const box = await styleJoystick.boundingBox()
      const x = box.x + box.width / 2, y = box.y + box.height / 2
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 16, y: y - 12 }] })
      await page.waitForFunction(async section => {
        const { preview } = await import("/src/app/canvas-interaction.ts")
        const draft = preview.layerMoveDraft?.get(section)
        return draft?.dx === 4 && draft.dy === -3
      }, section)
      assert.ok(await frameLeft() > initialLeft, "the artwork outline follows the joystick")
      assert.deepEqual(await readStyle(), beforeStyle, "moving artwork previews the offset without writing the layout")
      await cdp.send("Input.dispatchTouchEvent", { type: finish, touchPoints: [] })
      assert.equal(await styleJoystick.evaluate(button => button.style.translate), "")
    }
    await dragStyle("touchCancel")
    assert.equal(await frameLeft(), initialLeft)
    assert.deepEqual(await readStyle(), beforeStyle)
    await dragStyle("touchEnd")
    await page.waitForFunction(async undo => (await import("/src/app/state.ts")).appState.undoStack.length === undo, beforeStyle.undo + 1)
    assert.deepEqual(await readStyle(), { ...beforeStyle, offset: [beforeStyle.offset[0] + 4, beforeStyle.offset[1] - 3], undo: beforeStyle.undo + 1 })
    await page.locator("#mobile-undo").tap()
    assert.deepEqual(await readStyle(), beforeStyle, "undo restores the style position and preserves its owning key")
    await styleJoystick.press("ArrowRight")
    await page.waitForFunction(async undo => (await import("/src/app/state.ts")).appState.undoStack.length === undo, beforeStyle.undo + 1)
    assert.deepEqual(await readStyle(), { ...beforeStyle, offset: [beforeStyle.offset[0] + 1, beforeStyle.offset[1]], undo: beforeStyle.undo + 1 })
    await page.locator("#mobile-undo").tap()
    await chooseLayer("整体")
    await selectKey(0)
    await joystick.waitFor()
    assert.equal(await page.locator(".mobile-key-layout-actions .ui-direction-pad").count(), 1, "the same pad returns to the layout controls")
    assert.deepEqual(errors, [])
    await page.close()
  }
  console.log("PASS mobile dock, real touch canvas, key and style positioning, cancellation and undo")
} finally {
  await browser.close()
  await server.close()
}
