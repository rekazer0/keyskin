import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { SkinArchive } from "../src/skin.ts"
import { buildSxiZip } from "../src/palm/palm-export.ts"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41881, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.addInitScript(() => {
    localStorage.setItem("onboarding-tour-v1", "done")
    window.saveWrites = 0
    window.showSaveFilePicker = async () => ({ name: "shortcuts.bds", createWritable: async () => ({
      write: async () => { window.saveWrites++ }, close: async () => {},
    }) })
  })
  const open = async (name, buffer) => {
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    await page.locator("#browser-open").setInputFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(buffer) })
    await page.waitForFunction(() => !document.querySelector("#open").disabled && !document.querySelector("#file-operation-dialog").open)
    await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  }
  await open("shortcuts.bds", bdsFixture())
  const layouts = page.getByRole("combobox", { name: "皮肤布局" })
  await layouts.selectOption(await layouts.locator('option[value$="/py_26.ini"]').getAttribute("value"))
  const point = section => page.locator("#preview").evaluate(async (canvas, section) => {
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const { rect } = preview.keys.find(key => key.section === section)
    const bounds = canvas.getBoundingClientRect()
    return [bounds.x + (rect.x + rect.width / 2) * bounds.width / preview.panelWidth,
      bounds.y + (rect.y + rect.height / 2) * bounds.height / preview.surfaceHeight]
  }, section)
  const state = () => page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const doc = appState.layoutDocument
    return {
      keys: doc.sections().filter(section => /^KEY\d+$/.test(section)).map(section =>
        Object.fromEntries(doc.entries(section).map(({ key, value }) => [key, value]))),
      selected: appState.selectedKeySections,
      undo: appState.undoStack.length,
    }
  })
  const drag = async (section, modifier) => {
    const [x, y] = await point(section)
    await page.mouse.move(x, y)
    if (modifier) await page.keyboard.down(modifier)
    await page.mouse.down()
    await page.mouse.move(x, y + 34, { steps: 5 })
    await page.mouse.up()
    if (modifier) await page.keyboard.up(modifier)
  }
  const initial = await state()
  assert.equal(await page.locator(".mobile-key-layout-actions").isVisible(), false)
  await drag("KEY1")
  assert.deepEqual((await state()).keys, initial.keys, "unmodified drag only selects")
  await page.mouse.click(...await point("KEY1"))
  await page.keyboard.down("Control")
  await page.mouse.click(...await point("KEY2"))
  await page.keyboard.up("Control")
  assert.deepEqual((await state()).selected, ["KEY1", "KEY2"], "Ctrl click still adds to the selection")
  await drag("KEY1", "Control")
  const moved = await state()
  const dy = (item, index) => Number(item.VIEW_RECT.split(",")[1]) - Number(initial.keys[index].VIEW_RECT.split(",")[1])
  assert.ok(dy(moved.keys[0], 0) > 0)
  assert.equal(dy(moved.keys[0], 0), dy(moved.keys[1], 1))
  assert.equal(moved.undo, initial.undo + 1)
  await page.keyboard.press("Control+z")
  assert.deepEqual((await state()).keys, initial.keys)

  await page.mouse.click(...await point("KEY1"))
  await page.waitForFunction(async () => !(await import("/src/app/state.ts")).appState.selectionInspectorSyncPending)
  assert.equal(await page.locator("#inspector-source-toggle").isVisible(), true)
  await page.locator("#mobile-inspector-groups").getByRole("button", { name: "布局", exact: true }).click()
  const field = page.locator('input[data-key-field="x"]')
  await field.click()
  assert.equal(await field.evaluate(node => node === document.activeElement), true)
  await page.keyboard.press("Control+d")
  assert.deepEqual((await state()).keys, initial.keys, "text fields keep their own shortcuts")
  await page.mouse.click(...await point("KEY1"))
  await page.keyboard.press("Control+c")
  assert.deepEqual((await state()).keys, initial.keys, "copy takes a snapshot without editing")
  await page.keyboard.press("Meta+d")
  const duplicated = await state()
  assert.equal(duplicated.keys.length, initial.keys.length + 1)
  assert.equal(duplicated.keys.at(-1).CENTER, initial.keys[0].CENTER)
  assert.equal(Number(duplicated.keys.at(-1).VIEW_RECT.split(",")[0]), Number(initial.keys[0].VIEW_RECT.split(",")[0]) + 18)
  await page.keyboard.press("Control+z")
  await page.keyboard.press("Control+v")
  assert.deepEqual((await state()).keys, duplicated.keys, "duplicate leaves the clipboard intact")
  await page.keyboard.press("Control+x")
  assert.deepEqual((await state()).keys, initial.keys, "cut removes the selected key")
  assert.deepEqual((await state()).selected, [])
  await page.keyboard.press("Control+v")
  assert.deepEqual((await state()).keys, duplicated.keys, "paste restores the cut key at its position")
  await page.keyboard.press("Delete")
  assert.deepEqual((await state()).keys, initial.keys)
  await page.getByRole("button", { name: "交互预览", exact: true }).click()
  await drag("KEY1", "Control")
  await page.keyboard.press("Control+v")
  assert.deepEqual((await state()).keys, initial.keys, "interactive preview never moves or pastes keys")
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  await page.mouse.click(...await point("KEY1"))
  await page.keyboard.press("Meta+d")
  await page.locator("#dirty").waitFor()
  const share = page.locator("#share-dialog")
  const operation = page.locator("#file-operation-dialog")
  await page.keyboard.press("Control+s")
  await share.waitFor()
  assert.equal(await operation.isVisible(), false)
  assert.equal(await page.evaluate(() => window.saveWrites), 0)
  assert.equal(await page.locator("#dirty").isVisible(), true)
  await page.keyboard.press("Escape")
  await share.waitFor({ state: "hidden" })
  await page.keyboard.press("Meta+s")
  await share.waitFor()
  assert.equal(await page.evaluate(() => window.saveWrites), 0)
  await share.locator("#save").click()
  await page.waitForFunction(() => window.saveWrites === 1 && document.querySelector("#file-operation-dialog").dataset.outcome === "success")
  assert.equal(await share.isVisible(), true)
  assert.equal(await operation.isVisible(), true)
  await operation.locator("#file-operation-close").click()
  await operation.waitFor({ state: "hidden" })
  await page.keyboard.press("Escape")
  await share.waitFor({ state: "hidden" })

  await open("shortcuts.sxi", buildSxiZip(SkinArchive.open(bdsFixture())).bytes)
  await layouts.selectOption(await layouts.locator('option[value$="/full26Pinyin"]').getAttribute("value"))
  const palmKeys = () => page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    return JSON.parse(appState.archive.getText("skin.json")).default.port_layout.b.full26Pinyin.keys
  })
  const palm = await palmKeys()
  await page.mouse.click(...await point(`KEY${palm[0].id}`))
  await page.keyboard.press("Meta+x")
  assert.deepEqual(await palmKeys(), palm.slice(1))
  await page.keyboard.press("Meta+v")
  const pasted = await palmKeys()
  assert.equal(pasted.length, palm.length)
  assert.deepEqual({ ...pasted.at(-1), id: palm[0].id }, palm[0])
  await page.keyboard.press("Meta+d")
  assert.equal((await palmKeys()).length, palm.length + 1)
  console.log("PASS: modifier drag, selection, BDS/SXI clipboard, undo, read-only preview and explicit save")
} finally {
  await browser.close()
  await server.close()
}
