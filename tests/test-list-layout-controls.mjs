import assert from "node:assert/strict"
import { strToU8, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { dismissStartupDisclaimer } from "./helpers/open-editor-template.mjs"

const skin = zipSync({
  "Info.txt": strToU8("Name=List layout controls\nSupportPlatform=A"),
  "port/gen.ini": strToU8("[PANEL]\nSIZE=360,258\n[LIST]\nPOS=3,70\n"),
  "port/py_9.ini": strToU8("[PANEL]\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=3,4,90,62\nCENTER=a\n[LIST]\nTYPE=0\nLIST_NUM=2\nCELL_SIZE=90,54\n"),
  "res/default.css": strToU8("[STYLE1]\nFONT_SIZE=25\n"),
})
const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41958, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark", reducedMotion: "reduce" })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator("#browser-open").setInputFiles({ name: "list.bds", mimeType: "application/octet-stream", buffer: Buffer.from(skin) })
  await page.waitForFunction(() => !document.querySelector("#open").disabled &&
    (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled))
  const close = page.locator("#file-operation-dialog[open] #file-operation-close")
  if (await close.isVisible()) await close.click()
  await page.waitForFunction(async () => (await import("/src/app/canvas-interaction.ts")).preview.keys.some(key => key.section === "LIST"))
  const select = section => page.evaluate(async section => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    preview.onSelect([section])
  }, section)
  await select("KEY1")
  await page.locator("#mobile-inspector-resize").press("End")
  const pad = page.getByRole("group", { name: "方向微调" })
  const copy = page.getByRole("button", { name: "复制按键" })
  await pad.waitFor()
  assert.equal(await copy.isVisible(), true)
  await select("LIST")
  await pad.waitFor()
  await copy.waitFor({ state: "hidden" })
  assert.equal(await page.getByRole("button", { name: "删除按键" }).isVisible(), false)
  assert.equal(await page.getByText("显示区域", { exact: true }).isVisible(), true)
  assert.equal(await page.locator(".inspector-padding-section").isVisible(), false)
  assert.equal(await page.locator("[data-key-touch]").count(), 0)
  const field = name => page.locator(`[data-key-field="${name}"]`)
  assert.equal(await field("x").inputValue(), "3")
  assert.equal(await field("height").inputValue(), "108")
  const state = () => page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const { genConfigPath } = await import("/src/app/config-context.ts")
    return {
      gen: appState.archive.getText(genConfigPath()),
      layout: appState.layoutDocument.toString(),
      undo: appState.undoStack.length,
      draft: [...(preview.keyGeometryDraft?.keys() ?? [])],
    }
  })
  await page.evaluate(async () => {
    const { resizeSelectedKeys } = await import("/src/app/key-editing.ts")
    resizeSelectedKeys([{ section: "LIST", x: 3, y: 70, width: 90, height: 138 }])
  })
  assert.match((await state()).layout, /CELL_SIZE=90,\d+/)
  assert.doesNotMatch((await state()).layout, /\[LIST\][^[]*VIEW_RECT=/, "LIST geometry does not get written as a key rectangle")
  assert.equal(await field("height").inputValue(), "138", "canvas resize updates the visible list height")
  const initial = await state()
  await pad.getByRole("button", { name: "向右移动 1 像素" }).tap()
  assert.equal(await field("x").inputValue(), "4")
  const handle = pad.getByRole("button", { name: /拖动微调位置/ })
  await handle.press("ArrowDown")
  assert.equal(await field("y").inputValue(), "71")
  const { x, y, width, height } = await handle.boundingBox()
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + 12, y + height / 2 + 8)
  assert.deepEqual((await state()).draft, ["LIST", "LIST:1", "LIST:2"])
  assert.equal((await state()).undo, initial.undo + 2)
  await page.mouse.up()
  assert.deepEqual(await state(), { ...initial, gen: initial.gen.replace("POS=3,70", "POS=7,73"), undo: initial.undo + 3 })
  await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
  assert.equal(await field("x").inputValue(), "4")
  assert.equal(await field("y").inputValue(), "71")
  const beforeHold = await state()
  const touch = await page.context().newCDPSession(page)
  const center = { x: x + width / 2, y: y + height / 2 }
  const edge = { ...center, x: center.x - width }
  const sendTouch = (type, point) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] })
  const draftX = () => page.evaluate(async () => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    return preview.keyGeometryDraft?.get("LIST")?.rect.x
  })
  await page.clock.install()
  await sendTouch("touchStart", center)
  await sendTouch("touchMove", edge)
  const edgeX = await draftX()
  assert.ok(edgeX < 4)
  await page.clock.runFor(250)
  assert.ok(await draftX() < edgeX, "holding at the edge keeps moving without touch events")
  await sendTouch("touchMove", center)
  const centerX = await draftX()
  assert.ok(centerX < 4, "returning to center retains the accumulated movement")
  await page.clock.runFor(250)
  assert.equal(await draftX(), centerX, "returning to center stops continuous movement")
  await sendTouch("touchEnd")
  assert.deepEqual(await state(), { ...beforeHold, gen: beforeHold.gen.replace("POS=4,71", `POS=${centerX},71`), undo: beforeHold.undo + 1 })
  await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
  const beforeCancel = await state()
  await sendTouch("touchStart", center)
  await sendTouch("touchMove", edge)
  await page.clock.runFor(250)
  await sendTouch("touchCancel")
  await page.clock.runFor(250)
  assert.deepEqual(await state(), beforeCancel, "cancel restores position and stops continuous movement")
  await field("height").fill("100")
  assert.match((await state()).layout, /CELL_SIZE=90,50/)
  assert.match((await state()).gen, /POS=4,71/)
  await page.evaluate(async () => (await import("/src/app/mobile-layout.ts")).selectChoice(document.querySelector("#mode"), "preview"))
  assert.equal(await pad.isVisible(), false)
  assert.equal(await field("x").isDisabled(), true)
  console.log("PASS mobile LIST layout: shared controls, tap/keyboard/drag, inherited POS, local CELL_SIZE, undo and read-only")
} finally {
  await browser.close()
  await server.close()
}
