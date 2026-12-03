import assert from "node:assert/strict"
import { strToU8, unzipSync, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const files = unzipSync(bdsFixture())
files["light/port/py_26.ini"] = strToU8([
  "[PANEL]", "SIZE=400,220", "KEY_NUM=5",
  "[KEY1]", "VIEW_RECT=20,30,50,45", "CENTER=1",
  "[KEY2]", "VIEW_RECT=97,30,50,45", "TOUCH_RECT=99,32,46,41", "CENTER=2",
  "[KEY3]", "VIEW_RECT=167,30,50,35", "CENTER=3",
  "[KEY4]", "VIEW_RECT=250,30,50,45", "CENTER=4",
  "[KEY5]", "VIEW_RECT=360,250,30,30", "CENTER=5",
].join("\n"))

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41984, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator("#browser-open").setInputFiles({ name: "arrange.bds", mimeType: "application/octet-stream", buffer: Buffer.from(zipSync(files)) })
  await page.waitForFunction(() => !document.querySelector("#open").disabled && !document.querySelector("#file-operation-dialog").open)
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  const layouts = page.getByRole("combobox", { name: "皮肤布局" })
  await layouts.selectOption(await layouts.locator('option[value$="/py_26.ini"]').getAttribute("value"))
  const canvas = page.locator("#preview")
  const point = ([x, y]) => canvas.evaluate(async (element, [x, y]) => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const bounds = element.getBoundingClientRect()
    return [bounds.x + x * bounds.width / preview.panelWidth, bounds.y + y * bounds.height / preview.surfaceHeight]
  }, [x, y])
  const state = () => page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const doc = appState.layoutDocument
    return {
      rects: ["KEY2", "KEY3"].map(section => doc.get(section, "VIEW_RECT")),
      touch: doc.get("KEY2", "TOUCH_RECT"),
      selected: appState.selectedKeySections,
      undo: appState.undoStack.length,
      guides: preview.editDrag?.guides ?? [],
    }
  })
  const hasGuidePaint = () => {
    const canvas = document.querySelector("#preview")
    const color = getComputedStyle(canvas).getPropertyValue("--guide-drag").trim()
    const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16))
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2] && pixels[i + 3] === 255) return true
    }
    return false
  }
  await page.mouse.click(...await point([122, 52]))
  const singleFrame = page.locator(".ui-canvas-layer-edit")
  await singleFrame.waitFor()
  const singleWidth = await singleFrame.evaluate(frame => parseFloat(getComputedStyle(frame).outlineWidth))
  assert.ok(singleWidth > 1, "the single selection does not use a hairline")
  await page.keyboard.down("Control")
  await page.mouse.click(...await point([192, 52]))
  await page.keyboard.up("Control")
  const initial = await state()
  assert.deepEqual(initial.selected, ["KEY2", "KEY3"])
  await singleFrame.waitFor({ state: "detached" })
  const waitForMatchingStroke = () => page.waitForFunction(async width => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const canvas = preview.canvas
    const style = getComputedStyle(canvas)
    const color = style.getPropertyValue("--canvas-resize").trim()
    const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16))
    const x = Math.floor(167 * canvas.width / preview.panelWidth)
    const y = Math.floor(50 * canvas.height / preview.surfaceHeight)
    const ratio = canvas.width / parseFloat(style.width)
    const pixels = canvas.getContext("2d").getImageData(x, y, Math.ceil((width + 3) * ratio), 1).data
    let blue = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (rgb.every((value, channel) => value === pixels[i + channel]) && pixels[i + 3] === 255) blue++
    }
    return blue > 0 && Math.abs(blue - width * ratio) < 1.5 // Allow for antialiasing at the two edges.
  }, singleWidth)
  const zoomTo = zoom => page.evaluate(async zoom => (await import("/src/app/preview-render.ts")).applyPreviewZoom(zoom), zoom)
  await waitForMatchingStroke()
  await zoomTo(0.65)
  await waitForMatchingStroke()
  await zoomTo(1)
  await waitForMatchingStroke()
  await page.keyboard.down("Control")
  await page.waitForFunction(hasGuidePaint)
  await page.keyboard.up("Control")
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#preview")
    const color = getComputedStyle(canvas).getPropertyValue("--guide-drag").trim()
    const rgb = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16))
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2] && pixels[i + 3] === 255) return false
    return true
  })
  const inspector = page.locator("#inspector-multi-layout")
  await inspector.waitFor()
  const group = inspector.getByRole("group", { name: "对齐与分布" })
  const [groupBox, first, last] = await Promise.all([
    group.boundingBox(), group.getByRole("button").first().boundingBox(), group.getByRole("button").last().boundingBox(),
  ])
  assert.ok(Math.abs(first.x - groupBox.x - (groupBox.x + groupBox.width - last.x - last.width)) < 1, "arrangement tools are visually centered")

  const horizontal = inspector.getByRole("button", { name: "整体横向居中" })
  const vertical = inspector.getByRole("button", { name: "整体竖向居中" })
  const [horizontalBox, verticalBox] = await Promise.all([horizontal.boundingBox(), vertical.boundingBox()])
  assert.ok(Math.abs(horizontalBox.width - verticalBox.width) < 1 && horizontalBox.y === verticalBox.y, "centering buttons have equal widths in one row")
  await horizontal.click()
  const centered = await state()
  assert.deepEqual(centered.rects, ["140,30,50,45", "210,30,50,35"])
  assert.equal(centered.touch, "142,32,46,41")
  assert.equal(centered.undo, initial.undo + 1)
  await page.keyboard.press("Control+z")
  assert.deepEqual((await state()).rects, initial.rects)

  await vertical.press("Enter")
  const verticallyCentered = await state()
  assert.deepEqual(verticallyCentered.rects, ["97,88,50,45", "167,88,50,35"], "the group centers in the keyboard panel, not the taller preview surface")
  assert.equal(verticallyCentered.touch, "99,90,46,41")
  assert.equal(verticallyCentered.undo, initial.undo + 1)
  const floatingVertical = page.locator("#canvas-multi-toolbar").getByRole("button", { name: "整体竖向居中" })
  await floatingVertical.click()
  assert.deepEqual(await state(), verticallyCentered, "an already-centered group produces no extra undo step")
  await page.keyboard.press("Control+z")
  await floatingVertical.click()
  assert.deepEqual(await state(), verticallyCentered, "both entry points run the same command")
  await page.keyboard.press("Control+z")
  assert.deepEqual(await state(), initial)

  const startDrag = async () => {
    await page.mouse.move(...await point([122, 52]))
    await page.keyboard.down("Control")
    await page.mouse.down()
    await page.mouse.move(...await point([127, 53]), { steps: 4 })
    await page.waitForFunction(hasGuidePaint)
  }
  await startDrag()
  const dragging = await state()
  assert.deepEqual(dragging.rects, initial.rects, "drag previews without writing")
  assert.deepEqual(dragging.guides.filter(guide => guide.axis === "x" && guide.kind === "distance").map(guide => guide.end - guide.start).filter(gap => gap === 30), [30],
    "a repeated gap in the same row has one guide while dragging")
  assert.ok(dragging.guides.some(guide => guide.axis === "y" && guide.kind === "alignment" && guide.low === 20 && guide.high === 300))
  assert.equal(await page.locator("#preview-coordinates").isVisible(), false, "coordinate guides do not obscure the drag guides")
  if (process.env.KEYSKIN_ARRANGEMENT_CAPTURE) await page.screenshot({ path: process.env.KEYSKIN_ARRANGEMENT_CAPTURE })
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await page.keyboard.up("Control")
  assert.deepEqual(await state(), initial, "Escape clears guides without moving keys or losing selection")
  await page.waitForFunction(async () => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    await preview.rendered()
    return !preview.editDrag
  })
  assert.equal(await page.evaluate(hasGuidePaint), false, "no guides remain painted after cancellation")

  await startDrag()
  await page.mouse.up()
  await page.keyboard.up("Control")
  const moved = await state()
  assert.deepEqual(moved.rects, ["100,30,50,45", "170,30,50,35"], "drop commits the exact snapped positions")
  assert.equal(moved.touch, "102,32,46,41")
  assert.deepEqual(moved.guides, [])
  assert.equal(moved.undo, initial.undo + 1)
  await page.keyboard.press("Control+z")
  assert.deepEqual(await state(), initial)
  await page.setViewportSize({ width: 320, height: 700 })
  // On a phone the selection opens the inspector sheet, so drive the selection directly.
  await page.evaluate(async () => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const { setMobilePane } = await import("/src/app/mobile-layout.ts")
    preview.selected = new Set(["KEY2", "KEY3"])
    preview.onSelect([...preview.selected])
    setMobilePane("inspector")
  })
  // The rail auto-selects the arrange group only when the selected object changed.
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("#mobile-inspector-groups button")]
      .find(candidate => candidate.textContent?.trim().startsWith("排列"))
    button?.click()
  })
  await vertical.waitFor({ timeout: 4000 })
  const mobileButtons = await inspector.locator("[data-layout-action]").evaluateAll(buttons =>
    buttons.map(button => ({ height: button.getBoundingClientRect().height, fits: button.scrollWidth <= button.clientWidth + 1 })))
  assert.ok(mobileButtons.every(({ height, fits }) => height >= 44 && fits), "mobile buttons are readable and have 44px touch targets")
  await vertical.tap()
  assert.deepEqual(await state(), verticallyCentered)
  await page.locator("#mobile-undo").tap()
  assert.deepEqual(await state(), initial)
  console.log("PASS: equal-width tools, both centering axes, mobile touch, drag guides, cancel, drop and undo")
} finally {
  await browser.close()
  await server.close()
}
