import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "./helpers/open-editor-template.mjs"
import { confirmDeletion } from "./helpers/ask-dialogs.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41878, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const session = await page.context().newCDPSession(page)
  const touch = async (type, element) => {
    const box = await element?.boundingBox()
    const touchPoints = box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : []
    await session.send("Input.dispatchTouchEvent", { type, touchPoints })
  }
  const hold = async row => {
    await row.scrollIntoViewIfNeeded()
    await touch("touchStart", row)
    const menu = page.getByRole("menu", { name: "源文件操作", exact: true })
    await menu.waitFor({ timeout: 3000 })
    await touch("touchEnd")
    return menu
  }
  const drag = async (from, to) => {
    await touch("touchStart", from)
    await touch("touchMove", to)
    await page.waitForTimeout(150)
    await touch("touchEnd")
  }
  const checkCanvas = async () => {
    const changed = await page.evaluate(async () => {
      const { canvasBackgroundValues } = await import("/src/canvas-background.ts")
      const root = document.documentElement
      const canvas = document.querySelector(".canvas-wrap")
      const initial = [root.dataset.appTheme, canvas.dataset.background]
      const colors = theme => {
        root.dataset.appTheme = theme
        const css = getComputedStyle(canvas)
        return [css.backgroundColor, css.backgroundImage, css.getPropertyValue("--preview-panel-background")].join()
      }
      const result = canvasBackgroundValues.filter(background => {
        canvas.dataset.background = background
        return colors("light") !== colors("dark")
      })
      ;[root.dataset.appTheme, canvas.dataset.background] = initial
      return result
    })
    assert.deepEqual(changed, [], "editor theme must not recolor any canvas background")
  }
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  const open = () => openEditorTemplate(page, "official-android-bds")
  await open()
  await checkCanvas()
  const bounds = await page.locator("main > .source").boundingBox()
  assert.equal(Math.round(bounds.y + bounds.height), 852)
  await page.locator('#mobile-editor-toolbar [data-sidebar-view="source"]').tap()
  const info = page.locator('.source-file-row[data-path="Info.txt"]')
  const folder = page.locator('.source-folder-row[data-folder-path="light/skin"]')
  const remove = menu => menu.getByRole("menuitem", { name: "删除", exact: true }).tap()
  // The first touch must work without a preceding toolbar click or contextmenu.
  await remove(await hold(info))
  await confirmDeletion(page)
  await info.waitFor({ state: "detached" })
  await page.locator("#mobile-undo").tap()
  await info.waitFor()
  const before = await folder.getAttribute("aria-expanded")
  await folder.locator(".nav-label").tap()
  await page.waitForFunction(value => document.querySelector('.source-folder-row[data-folder-path="light/skin"]').ariaExpanded !== value, before)
  await page.locator("#source-multiselect").tap()
  const expanded = await folder.getAttribute("aria-expanded")
  await folder.tap()
  assert.equal(await folder.getAttribute("aria-expanded"), expanded)
  await page.locator("#source-multiselect").tap()
  assert.equal(await folder.evaluate(el => getComputedStyle(el, "::after").content), "none")
  if (expanded !== "true") await folder.tap()
  const thumb = page.locator(".source-tree-scrollbar:visible")
  const port = page.locator('.source-folder-row[data-folder-path="light/skin/port"]')
  if (await port.getAttribute("aria-expanded") !== "true") await port.tap()
  await page.locator("#files").evaluate(el => { el.scrollTop = 0 })
  await thumb.waitFor()
  const files = page.locator("#files")
  await drag(thumb, files)
  assert.ok(await files.evaluate(el => el.scrollTop > 0))
  await files.evaluate(el => { el.scrollTop = 0 })
  await remove(await hold(folder))
  await confirmDeletion(page)
  await folder.waitFor({ state: "detached" })
  assert.equal(await page.evaluate(async () => (await import("/src/app/state.ts")).appState.layoutPath), "")
  await page.locator("#mobile-undo").tap()
  await folder.waitFor()
  assert.ok(await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    return appState.archive.hasFile(appState.layoutPath)
  }))
  await page.locator("#source-file-search-toggle").tap()
  await page.locator("#source-file-search").fill("bh.ini")
  const matches = page.locator('.source-file-row[data-path$="/bh.ini"]:visible')
  assert.equal(await matches.count(), 2)
  await remove(await hold(matches.first()))
  await confirmDeletion(page)
  await matches.nth(1).waitFor({ state: "hidden" })
  assert.equal(await matches.count(), 1, "a long press deletes only the chosen search result")
  await page.locator("#mobile-undo").tap()
  await matches.nth(1).waitFor()
  await page.locator("#source-file-search-toggle").tap()
  const showTools = async () => {
    await page.locator("#mobile-more").tap()
    await page.locator('[data-workbench-page="tools"]').tap()
    await page.locator("#workspace-tools-dialog #pinned-toolbar").waitFor()
  }
  await showTools()
  const bar = page.locator("#pinned-toolbar")
  const tool = page.locator('[data-workspace-tool="save"]')
  const pin = bar.locator('[data-toolbar-action="save"]')
  await drag(tool, bar)
  await pin.waitFor()
  await page.locator("#workspace-tools-dialog .ui-dialog-header .ui-icon-button").tap()
  await page.locator(".titlebar #pinned-toolbar").waitFor()
  const name = await page.locator("#mobile-route-title").boundingBox()
  assert.ok((await pin.boundingBox()).x >= name.x + name.width)
  await page.reload()
  await open()
  await page.locator(".titlebar #pinned-toolbar").waitFor()
  assert.equal(await pin.locator("button").first().isEnabled(), true)
  await page.setViewportSize({ width: 320, height: 568 })
  await showTools()
  assert.ok((await bar.boundingBox()).width >= 44)
  assert.ok(await tool.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
  await drag(pin, tool)
  await pin.waitFor({ state: "detached" })
  await page.keyboard.press("Escape")
  await page.locator("#workspace-tools-dialog").waitFor({ state: "hidden" })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.locator("#workspace-tools-open").click()
  await tool.dragTo(bar)
  await pin.waitFor()
  await pin.dragTo(tool)
  await pin.waitFor({ state: "detached" })
  await page.keyboard.press("Escape")
  await page.locator('[data-workspace-page="source"]').click()
  await folder.waitFor()
  assert.equal(await folder.evaluate(el => getComputedStyle(el, "::after").content), "none")
  const previous = await folder.getAttribute("aria-expanded")
  await folder.click()
  assert.equal(await folder.getAttribute("aria-expanded"), previous)
  await folder.dblclick()
  await page.waitForFunction(value => document.querySelector('.source-folder-row[data-folder-path="light/skin"]').ariaExpanded !== value, previous)
  await checkCanvas()
  assert.deepEqual(errors, [])
  console.log("PASS source gestures, deletion and undo, scrolling, toolbar drag and persistence, canvas colors and mobile layout")
} finally {
  await browser.close()
  await server.close()
}
