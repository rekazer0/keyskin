import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { dismissStartupDisclaimer } from "./helpers/open-editor-template.mjs"
import { bdaAnimatedSkinBytes } from "./helpers/bda-animation-fixture.mjs"

const bda = bdaAnimatedSkinBytes()
const server = await createServer({ root: new URL("..", import.meta.url).pathname, logLevel: "error", server: { port: 41963, strictPort: false, host: "127.0.0.1", hmr: false } })
await server.listen()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on("pageerror", (error) => errors.push(error.message))

const railLabels = () => page.locator("#mobile-inspector-groups button:visible").allTextContents()
const openGroup = async (label) => {
  const button = page.locator("#mobile-inspector-groups").getByRole("button", { name: label, exact: true })
  await button.click()
  assert.equal(await button.getAttribute("aria-pressed"), "true")
}
const snapshot = () => page.evaluate(async () => {
  const { appState } = await import("/src/app/state.ts")
  const path = "light/skin/port/animationConfig"
  return {
    undo: appState.undoStack.length,
    bytes: [...(appState.archive.getBytes(path) ?? [])],
  }
})

try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  await page.locator("#browser-open").setInputFiles({ name: "anim.bda", mimeType: "application/octet-stream", buffer: Buffer.from(bda) })
  await page.waitForFunction(() => !document.querySelector("#open")?.disabled)
  const close = page.locator("#file-operation-dialog[open] #file-operation-close")
  if (await close.isVisible().catch(() => false)) await close.click()
  await page.getByRole("button", { name: "编辑模式", exact: true }).click()

  const baseline = await snapshot()

  // 1. 整体布局：面板动画使用 .ui-style-ref 样式预览卡片
  assert.deepEqual(await railLabels(), ["面板", "面板动画", "图层样式"])
  await openGroup("面板动画")
  const panelAnim = page.locator('#bda-config-fields > .ui-section[data-inspector-group-label="面板动画"]')
  await panelAnim.locator('.ui-style-ref[data-bda-animation-id="frame:gif"] .ui-animation-player[data-variant="thumbnail"]').waitFor()
  assert.equal(await panelAnim.locator(".ui-style-ref-name").inputValue(), "gif")

  // 2. 候选栏：候选栏动画使用 .ui-style-ref 样式预览卡片
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    appState.selectedCandidate = true
    appState.selectedKeySections = []
    ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
  })
  assert.ok((await railLabels()).includes("候选栏动画"))
  await openGroup("候选栏动画")
  const candAnim = page.locator('#bda-config-fields > .ui-section[data-inspector-group-label="候选栏动画"]')
  await candAnim.locator('.ui-style-ref[data-bda-animation-id="alpha:press"] .ui-animation-player[data-variant="thumbnail"]').waitFor()

  // 3. 选中九宫格主按键：留在按键检查器内显示「动画」分组，且不重复出现跳转按钮
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    appState.selectedCandidate = false
    const main = preview.keys.find((item) => /^[A-Z0-9']$/i.test(item.center.trim()))
    appState.selectedKeySections = [main.section]
    ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
  })
  const keyRail = await railLabels()
  assert.deepEqual(keyRail, ["样式", "动画", "音效", "文字", "面板"])
  await openGroup("动画")
  assert.match(await page.locator("#selected-key").textContent(), /^按键 \d+/, "点击动画保持选中当前按键，不跳离对象")
  const keyAnim = page.locator('#bda-config-fields > .ui-section[data-inspector-group-label="动画"]')
  await keyAnim.locator('.ui-style-ref[data-bda-animation-id="group:combo"] .ui-animation-player[data-variant="thumbnail"]').waitFor()
  assert.equal(await keyAnim.locator(".ui-style-ref-name").inputValue(), "combo")
  assert.match(await keyAnim.locator(".ui-field-note").textContent(), /MAIN_KEY/)

  // 4. 多选不同动画绑定的按键（主键 + 功能键）：显示「混合」样式引用卡
  await page.evaluate(async () => {
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const main = preview.keys.find((item) => /^[A-Z0-9']$/i.test(item.center.trim()))
    const func = preview.keys.find((item) => !/^[A-Z0-9']$/i.test(item.center.trim()) && item.editable)
    appState.selectedKeySections = [main.section, func.section]
    ;(await import("/src/app/key-inspector.ts")).populateKeyInspector()
  })
  assert.equal(await keyAnim.locator(".ui-style-ref-name").getAttribute("placeholder"), "混合")
  assert.equal(await keyAnim.locator(".ui-style-state").textContent(), "混合")

  // 5. 切到 py_26 选中 KEY_A（精确目标，多事件/多范围）与功能键（粒子效果）
  await page.evaluate(async () => {
    const { selectFile } = await import("/src/app/navigation.ts")
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const { populateKeyInspector } = await import("/src/app/key-inspector.ts")
    await selectFile("light/skin/port/py_26.ini", "overview")
    const keyA = preview.keys.find((item) => item.center.toUpperCase() === "A")
    appState.selectedKeySections = [keyA.section]
    populateKeyInspector()
  })
  await keyAnim.locator('.ui-style-ref[data-bda-animation-id="alpha:press"] .ui-animation-player[data-variant="thumbnail"]').waitFor()
  assert.deepEqual(
    await keyAnim.locator(".ui-style-ref").evaluateAll((nodes) => nodes.map((node) => node.dataset.bdaAnimationId)),
    ["alpha:press", "shift:pixel", "scale:enter", "shift:slide"],
  )
  assert.equal(await keyAnim.locator(".ui-field-note").count(), 0, "精确目标不显示继承提示")

  // 响应式与深浅主题无溢出
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme })
    assert.equal(await keyAnim.locator(".ui-style-ref").evaluateAll((cards) => cards.some((card) => card.scrollWidth > card.clientWidth + 1)), false)
  }
  await page.emulateMedia({ colorScheme: "light" })

  // 仅查看不写文件、不进撤销栈
  assert.deepEqual(await snapshot(), baseline)

  // 6. 点击动效卡片进入动效设计并选中对应效果
  await keyAnim.locator('.ui-style-ref[data-bda-animation-id="alpha:press"] .ui-style-state').click()
  await page.waitForFunction(async () => {
    const { appState } = await import("/src/app/state.ts")
    return appState.animationDesignMode === "motion"
      && appState.selectedAnimations[`${appState.selectedPath}|motion`] === "alpha:press"
  })

  // 7. 返回选中功能键并点击粒子卡片，进入粒子设计并选中 emitter:spark
  await page.evaluate(async () => {
    const { selectFile } = await import("/src/app/navigation.ts")
    const { appState } = await import("/src/app/state.ts")
    const { preview } = await import("/src/app/canvas-interaction.ts")
    const { populateKeyInspector } = await import("/src/app/key-inspector.ts")
    await selectFile("light/skin/port/py_26.ini", "overview")
    const func = preview.keys.find((item) => !/^[A-Z0-9']$/i.test(item.center.trim()) && item.editable)
    appState.selectedKeySections = [func.section]
    populateKeyInspector()
  })
  await openGroup("动画")
  await keyAnim.locator('.ui-style-ref[data-bda-animation-id="emitter:spark"] .ui-style-state').click()
  await page.waitForFunction(async () => {
    const { appState } = await import("/src/app/state.ts")
    return appState.animationDesignMode === "particle"
      && appState.selectedAnimations[`${appState.selectedPath}|particle`] === "emitter:spark"
  })

  assert.deepEqual(errors, [])
  console.log("BDA animation inspector: key, panel, candidate, multi-select mixed, .ui-style-ref cards and animation workspace navigation passed")
} finally {
  await browser.close()
  await server.close()
}
