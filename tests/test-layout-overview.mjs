// Real Playwright flow: the overview grid snapshots every layout, the selected cell is the live canvas in
// interactive preview, ⌘/Ctrl + arrows or a click move it, Space enters the layout and Esc comes back.
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { bdaAnimatedSkinBytes, bdsBaseArchive } from "../tests/helpers/bda-animation-fixture.mjs"
import { dismissStartupDisclaimer } from "./helpers/open-editor-template.mjs"
import { SkinArchive } from "../src/skin.ts"
import { convertBdaArchive } from "../src/bda-convert.ts"

const bds = await convertBdaArchive(SkinArchive.open(bdaAnimatedSkinBytes(), "bda"), bdsBaseArchive()).archive.platformBytesAsync("bds")
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 41841, strictPort: false, host: "127.0.0.1", hmr: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const errors = []
const open = async (page) => {
  await page.addInitScript(() => localStorage.setItem("keyskin-disclaimer-shown", "1"))
  page.on("pageerror", (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator("#browser-open").setInputFiles({ name: "overview.bds", mimeType: "application/octet-stream", buffer: Buffer.from(bds) })
  await page.waitForFunction(() => !document.querySelector("#open").disabled)
}
const layoutPath = () => page.evaluate(async () => (await import("/src/app/state.ts")).appState.layoutPath)
const selectedCell = () => page.locator('.layout-overview-cell[aria-selected="true"]').getAttribute("data-path")
const variantLayouts = () => page.evaluate(async () => (await import("/src/app/sidebar-layouts.ts")).previewLayoutRows()
  .map((row) => row.dataset.path))
const renderedLayouts = () => page.locator(".layout-overview-cell:has(.layout-overview-frame > canvas)")
  .evaluateAll((nodes) => nodes.map((node) => node.dataset.path))
const liveAt = async (path) => {
  await page.waitForFunction(path => document.querySelector("#device-shell")
    .closest('.layout-overview-frame[data-live="ready"]')?.closest(".layout-overview-cell")?.dataset.path === path, path)
  assert.equal(await layoutPath(), path)
}
const chooseMode = async (mode) => {
  await page.locator("#preview-mode-trigger").hover()
  await page.locator(`#preview-modes [data-preview-mode="${mode}"]`).click()
}
const closed = () => page.waitForFunction(() => document.querySelector("#layout-overview").hidden && document.querySelector("#device-shell").parentElement.classList.contains("canvas-wrap"))
try {
  await open(page)
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  await page.locator("#preview-zoom-fit").dblclick()
  assert.equal(await page.locator("#preview-zoom-fit").getAttribute("aria-pressed"), "false", "canvas gestures are unlocked")
  const layouts = await variantLayouts()
  assert.ok(layouts.length > 3, "the fixture has several layouts")
  const origin = await layoutPath()
  const at = (offset) => layouts[layouts.indexOf(origin) + offset]

  await chooseMode("overview")
  await page.waitForFunction((count) => document.querySelectorAll(".layout-overview-frame > canvas").length === count, layouts.length)
  assert.equal(await page.locator("#preview-mode-trigger [data-pen-icon='grid-2x2']").count(), 1)
  const columns = Math.ceil(Math.sqrt(layouts.length))
  const grid = await page.locator("#layout-overview-grid").evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(" ").length)
  assert.equal(grid, columns, "a square grid of ceil(√n) columns")
  await liveAt(origin)
  assert.equal(await page.getByText("双击布局或按空格进入", { exact: true }).isVisible(), true)
  assert.equal(await page.locator("#mode").inputValue(), "preview", "the live cell answers clicks like the interactive preview")
  if (process.env.OVERVIEW_SCREENSHOT) {
    await page.waitForTimeout(600)
    await page.screenshot({ path: process.env.OVERVIEW_SCREENSHOT })
  }

  await page.keyboard.press("ControlOrMeta+ArrowRight")
  assert.equal(await selectedCell(), at(1), "⌘/Ctrl + → moves to the next cell")
  await liveAt(at(1))
  await page.locator(".layout-overview-cell").nth(layouts.indexOf(at(2))).locator(".layout-overview-label").click()
  await liveAt(at(2))
  const liveCanvas = page.locator("#preview")
  await liveCanvas.click()
  assert.equal(await page.locator("#layout-overview").isHidden(), false, "clicking the live canvas stays in the overview")
  const bounds = await liveCanvas.boundingBox()
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 50, y + 35, { steps: 5 })
  await page.mouse.up()
  assert.deepEqual(await liveCanvas.boundingBox(), bounds, "dragging the live canvas leaves it in its overview cell")

  await page.keyboard.press("Space")
  await closed()
  assert.equal(await layoutPath(), at(2), "Space enters the selected layout")
  assert.equal(await page.locator("#mode").inputValue(), "edit", "entering restores the editing mode")
  assert.equal(await page.locator("#layout-overview-toggle").getAttribute("aria-checked"), "false")

  // Esc 回到全局预览；皮肤没改动，截图直接复用，不再逐个切换布局。
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => !document.querySelector("#layout-overview").hidden)
  assert.equal(await page.locator(".layout-overview-frame > canvas").count(), layouts.length, "an unchanged skin reopens from cached snapshots")
  await liveAt(at(2))
  await page.keyboard.press("Space")
  await closed()

  await page.keyboard.press("ControlOrMeta+ArrowLeft")
  await page.waitForFunction(async (path) => (await import("/src/app/state.ts")).appState.layoutPath === path, at(1))

  // 皮肤改过再打开：换下来的旧截图要立即清空位图，WebKit 不会及时回收画布显存，越用越卡。
  const oldSnapshots = await page.evaluateHandle(async () => {
    const { appState } = await import("/src/app/state.ts")
    appState.archive.revision++
    return [...appState.layoutOverviewCache.snapshots.values()]
  })
  await chooseMode("overview")
  await liveAt(at(1))
  const cell = page.locator(`.layout-overview-cell[data-path="${at(2)}"] .layout-overview-frame`)
  await cell.dblclick()
  await closed()
  assert.equal(await layoutPath(), at(2), "double-click enters even an unselected layout")
  assert.equal(await page.locator("#layout-overview-hint").isHidden(), true)
  assert.deepEqual(await oldSnapshots.evaluate((canvases) => [...new Set(canvases.map((canvas) => canvas.width))]), [0], "replaced snapshots release their bitmaps")

  await page.keyboard.press("Escape")
  await liveAt(at(2))
  const changeVariant = async (control, theme, direction) => {
    const selected = (await selectedCell()).split("/").at(-1)
    const targetPath = `${theme}/skin/${direction}/${selected}`
    await page.locator(`[data-mobile-choice="${control}"]`).click()
    await liveAt(targetPath)
    const expected = await variantLayouts()
    assert.ok(expected.every((path) => path.startsWith(`${theme}/skin/${direction}/`)), "the grid reads layouts from the new variant")
    assert.deepEqual(await renderedLayouts(), expected, "every layout in the variant has a snapshot")
    assert.equal(await selectedCell(), targetPath, "the matching layout stays selected")
  }
  await changeVariant("theme", "dark", "port")
  await changeVariant("orientation", "dark", "land")
  await changeVariant("orientation", "dark", "port")
  await changeVariant("theme", "light", "port")

  const press = page.locator("#preview-layer-press")
  const path = await selectedCell()
  const snapshotPixels = () => page.locator(`.layout-overview-cell:not([aria-selected="true"]) .layout-overview-frame > canvas`)
    .evaluateAll(nodes => nodes.map(canvas => canvas.toDataURL()))
  const normal = await snapshotPixels()
  await press.click()
  await liveAt(path)
  assert.notDeepEqual(await snapshotPixels(), normal, "press preview updates the pixels in unselected layouts")
  assert.equal(await press.getAttribute("aria-pressed"), "true")
  await press.click()
  await liveAt(path)
  assert.deepEqual(await snapshotPixels(), normal, "normal preview restores the snapshots in unselected layouts")
  await page.evaluate(() => {
    const press = document.querySelector("#preview-layer-press")
    press.click()
    press.click()
  })
  await liveAt(path)
  assert.deepEqual(await snapshotPixels(), normal, "a fast double toggle leaves the whole grid in the final state")

  await chooseMode("flat")
  await closed()
  await page.waitForSelector('[data-exploded-preview="flat"]')
  assert.equal(await layoutPath(), path, "switching to a layer preview keeps the selected layout")

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" })
  await open(mobile)
  await mobile.locator("#mobile-canvas-options").tap()
  const options = mobile.getByRole("dialog", { name: "画布选项" })
  await options.getByRole("button", { name: "全局", exact: true }).tap()
  await options.getByRole("button", { name: "关闭" }).tap()
  const mobileOverview = mobile.locator("#layout-overview")
  await mobileOverview.locator('.layout-overview-frame[data-live="ready"]').waitFor()
  const target = mobileOverview.locator(`.layout-overview-cell[data-path="${at(1)}"] .layout-overview-frame`)
  const targetBounds = await target.boundingBox()
  const tap = () => mobile.touchscreen.tap(targetBounds.x + targetBounds.width / 2, targetBounds.y + targetBounds.height / 2)
  await tap()
  await tap()
  await mobileOverview.waitFor({ state: "hidden" })
  assert.equal(await mobile.evaluate(async () => (await import("/src/app/state.ts")).appState.layoutPath), at(1), "two quick taps enter the touched layout")
  assert.deepEqual(errors, [])
  console.log(`layout overview: ${layouts.length} layouts in a ${columns}×${columns} grid`)
} finally {
  await browser.close()
  await server.close()
}
