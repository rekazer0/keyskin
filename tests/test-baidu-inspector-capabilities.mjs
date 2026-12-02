import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { SkinArchive } from "../src/skin.ts"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"

const archive = SkinArchive.open(bdsFixture())
const GEN = "light/skin/port/gen.ini"
const CAND = "light/skin/port/cand1.cnd"
const LAYOUT = "light/skin/port/py_26.ini"
archive.setText(GEN, "[PANEL]\nSIZE=1080,600\nBACK_STYLE=1\n[MORE]\nBACK_STYLE=1\nBACK_ANIM_STYLE=2\n")
archive.setText(CAND, `[CAND]\n${Array.from({ length: 5 }, (_, index) => `[ICON${index + 1}]\nKEY=F${index === 0 ? 14 : index + 1}\n`).join("")}[SWITCH]\n`)
archive.setText(LAYOUT, "[PANEL]\nSIZE=1080,600\n[LIST]\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\n[MORE]\nBACK_STYLE=1\nBACK_ANIM_STYLE=2\n[SCAND]\nBACK_STYLE=1\n[HINT]\nBACK_STYLE=1\n[LOGO]\nBACK_STYLE=1\n[EMOJI]\nBACK_STYLE=1\n[GLOBAL]\nVERSION=1\n")
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { host: "127.0.0.1", port: 41944, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = []
page.on("pageerror", (error) => errors.push(error.message))
const select = (path) => page.evaluate(async (path) => { await (await import("/src/app/navigation.ts")).selectFile(path) }, path)
const source = (path) => page.evaluate(async (path) => (await import("/src/app/state.ts")).appState.archive.getText(path), path)
const history = () => page.evaluate(async () => (await import("/src/app/state.ts")).appState.undoStack.length)
const value = (section, key) => page.evaluate(async ({ section, key }) => (await import("/src/app/state.ts")).appState.selectedDocument.get(section, key), { section, key })
const group = (code) => page.locator(`#document-fields :is(section, .ui-subsection):has(> :is(h3, h4) > .document-section-code:text-is("${code}"))`)
const sectionCodes = () => page.locator("#document-fields > section .document-section-code").evaluateAll((nodes) => [...new Set(nodes.map((node) => node.textContent.trim()))])
const railTitles = () => page.locator("#mobile-inspector-groups button").evaluateAll((nodes) => nodes.map((node) => node.title))
const row = (code, key) => group(code).locator(`[data-document-key="${key}"]`)
const edit = async (input, next) => { await input.fill(next); await input.press("Tab") }
try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.locator("#browser-open").setInputFiles({ name: "sparse.bds", mimeType: "application/octet-stream", buffer: Buffer.from(archive.toBytes("bds")) })
  await page.waitForFunction(() => !document.querySelector("#open").disabled)
  const close = page.locator("#file-operation-dialog[open] #file-operation-close")
  if (await close.isVisible()) await close.click()
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()
  await select(GEN)
  const before = await source(GEN), undo = await history()
  assert.equal(await group("MORE").count(), 0, "更多面板及其动画不再显示属性分组")
  assert.equal((await railTitles()).some((title) => title.includes("更多面板")), false)
  assert.equal(await value("MORE", "BACK_STYLE"), "1")
  assert.equal(await value("MORE", "BACK_ANIM_STYLE"), "2")
  assert.equal(await row("INPUT", "POS").locator("input[type=number]").count(), 2)
  assert.equal(await row("LIST", "CELL_SIZE").locator("input[type=number]").count(), 2)
  assert.equal(await row("CAND", "CELL_W").locator("input[type=number]").count(), 1)
  assert.equal(await row("CAND", "VIEW_RECT").count(), 2)
  assert.equal(await row("CAND", "LAYOUT_NAME").locator("input").count(), 1)
  assert.equal(await row("GLOBAL", "SYMBOL_FULL_SCREEN").getByRole("switch").count(), 1)
  assert.equal(await row("EMOJI", "PANEL_BACK_STYLE_INDEX").locator(".ui-style-ref-append").count(), 1)
  assert.equal(await row("PANEL", "NO_BLUR").getByRole("switch").count(), 1)
  assert.equal(await source(GEN), before, "discovering capabilities does not write defaults")
  assert.equal(await history(), undo)
  await edit(row("INPUT", "POS").getByRole("spinbutton", { name: "位置Y", exact: true }), "18")
  assert.equal(await value("INPUT", "POS"), "0,18")
  assert.equal(await history(), undo + 1)
  await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
  assert.equal(await source(GEN), before, "undo removes a newly created input section")
  await page.evaluate(async () => (await import("/src/app/edit-history.ts")).redo())
  assert.equal(await value("INPUT", "POS"), "0,18")
  await select(LAYOUT)
  const layoutBefore = await source(LAYOUT)
  // 整体布局只列这个布局自己的分区：候选栏和输入区由候选栏文件提供。
  assert.deepEqual(await sectionCodes(), ["PANEL"])
  assert.equal((await railTitles()).some((title) => title.includes("更多面板")), false)
  assert.equal(await value("MORE", "BACK_STYLE"), "1")
  assert.equal(await value("MORE", "BACK_ANIM_STYLE"), "2")
  // 动画分组按分区命名，不出现「动画 2」「动画 3」这类重名编号。
  assert.deepEqual(await railTitles(), ["面板（PANEL）", "面板动画（PANEL）"])
  assert.equal(await page.locator(".text-style-fields").isVisible(), false)
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    appState.selectedKeySections = ["LIST"]
    ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
  })
  assert.deepEqual(await sectionCodes(), ["LIST"])
  assert.equal(await row("LIST", "CELL_SIZE").locator("input[type=number]").count(), 2)
  assert.equal(await row("LIST", "LIST_NUM").getByRole("spinbutton").count(), 1)
  await row("LIST", "LIST_ORDER").getByRole("button", { name: "横排", exact: true }).click()
  assert.equal(await value("LIST", "LIST_ORDER"), "1")
  await edit(row("LIST", "CELL_SIZE").getByRole("spinbutton", { name: "单元格尺寸W", exact: true }), "100")
  assert.equal(await value("LIST", "CELL_SIZE"), "100,0")
  await page.evaluate(async () => { const history = await import("/src/app/edit-history.ts"); history.undo(); history.undo() })
  assert.equal(await source(LAYOUT), layoutBefore)
  await select(CAND)
  const candBefore = await source(CAND), candUndo = await history()
  assert.equal(await row("CAND", "MORE_W").getByRole("spinbutton").count(), 1)
  assert.equal(await row("SWITCH", "NML_FONT_STYLE").locator(".ui-style-ref-append").count(), 1)
  assert.equal(await row("SWITCH", "PADDING").getByRole("spinbutton").count(), 1)
  // 整条选中时，按钮数量不会增加分类栏的入口，原字段仍按所属对象显示。
  assert.equal(await row("INPUT", "FORE_STYLE").locator(".ui-style-ref-append").count(), 1)
  assert.deepEqual(await sectionCodes(), ["CAND", "INPUT", "SWITCH", "ICON1", "ICON2", "ICON3", "ICON4", "ICON5"])
  assert.deepEqual((await railTitles()).filter(title => title.startsWith("工具按钮") || title.includes("动画")), ["工具按钮", "动画"])
  // 点画布上的输入码区域时，分类栏停在它的「输入区」分组。
  await page.locator("#candidate-input-box").dispatchEvent("click")
  await page.waitForFunction(() => (document.querySelector('#mobile-inspector-groups button[aria-pressed="true"]')?.textContent ?? "").includes("输入区"))
  assert.equal(await source(CAND), candBefore)
  assert.equal(await history(), candUndo)
  // 单独选中工具按钮时，仍可编辑它的属性，查看不修改源文件。
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const { populateKeyInspector } = await import("/src/app/key-inspector.ts")
    appState.selectedCandidate = false
    appState.selectedToolbarSections = ["ICON1"]
    populateKeyInspector()
  })
  assert.deepEqual(await sectionCodes(), ["ICON1", "SWITCH"])
  assert.deepEqual(await group("ICON1").locator(".document-section-title").allTextContents(), ["布局", "按钮动画"])
  assert.equal(await page.locator('#document-fields > [data-inspector-group-label="样式"]').locator('.ui-subsection h4 .document-section-code').textContent(), "SWITCH")
  const rail = page.locator("#mobile-inspector-groups")
  for (const [label, icon] of [["图标", "images"], ["布局", "frame"], ["按钮动画", "clapperboard"], ["样式", "palette"]]) {
    assert.equal(await rail.getByRole("button", { name: label, exact: true }).locator("svg").getAttribute("data-pen-icon"), icon)
  }
  await rail.getByRole("button", { name: "布局", exact: true }).click()
  assert.equal(await row("ICON1", "SIZE").getByRole("spinbutton").count(), 2)
  assert.equal(await row("ICON1", "PERSIST").getByRole("button", { name: "始终", exact: true }).count(), 1)
  assert.equal(await source(CAND), candBefore)
  assert.equal(await history(), candUndo)
  await edit(row("ICON1", "SIZE").getByRole("spinbutton", { name: "尺寸W", exact: true }), "80")
  assert.equal(await value("ICON1", "SIZE"), "80,0")
  await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
  assert.equal(await source(CAND), candBefore)
  await page.getByRole("button", { name: "交互预览", exact: true }).click()
  assert.equal(await row("ICON1", "SIZE").getByRole("spinbutton").first().isDisabled(), true)
  assert.deepEqual(errors, [])
  console.log("Baidu sparse inspector: complete panel/candidate/input/list/icon controls, first edit, no view writes, undo/redo and read-only passed")
} finally {
  await browser.close()
  await server.close()
}
