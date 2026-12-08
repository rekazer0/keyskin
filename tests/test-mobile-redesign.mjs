import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { chromium } from "playwright"
import { createServer } from "vite"
import { dismissStartupDisclaimer, openEditorTemplate } from "./helpers/open-editor-template.mjs"

// 移动端只有一套界面：首页 → 编辑 → 工作台。这里覆盖入口、编辑停靠面板、二级页面与横屏。
const root = new URL("..", import.meta.url).pathname
const output = join(root, ".ui-current/mobile-redesign")
mkdirSync(output, { recursive: true })
const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 41775, strictPort: false, hmr: false } })
await server.listen()
const baseURL = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch()
const errors = []

const isVisible = async (page, selector) => page.locator(selector).isVisible().catch(() => false)
const rect = (page, selector) => page.locator(selector).evaluate(node => node.getBoundingClientRect().toJSON())
const noOverflow = async (page, label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: horizontal overflow`)

async function phone(viewport, colorScheme = "light") {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 1, colorScheme })
  const page = await context.newPage()
  page.on("pageerror", error => errors.push(error.message))
  await page.goto(baseURL)
  await page.waitForSelector(".template-card", { state: "attached" })
  await dismissStartupDisclaimer(page)
  return { context, page }
}

async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(output, `${name}.png`), animations: "disabled" })
}

async function openEditor(page) {
  await openEditorTemplate(page, "official-android-bds")
  await page.waitForFunction(() => !document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled)
  const close = page.locator("#file-operation-dialog[open] #file-operation-close")
  if (await close.isVisible().catch(() => false)) await close.click()
  await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit")
}

try {
  for (const [width, height] of [[320, 568], [393, 852], [430, 932]]) {
    const { context, page } = await phone({ width, height })
    try {
      assert.equal(await page.locator("#mobile-navigation").count(), 0, "旧的底部导航已移除")
      assert.equal(await page.locator("#mobile-project-dialog").count(), 0, "旧的项目抽屉已移除")
      assert.equal(await page.locator("#mobile-app-more").count(), 0, "旧的更多菜单已移除")
      assert.ok(await isVisible(page, ".mobile-home-header"), "首页显示品牌栏")
      assert.ok(await isVisible(page, "#mobile-home-empty"), "没有皮肤时显示空状态")
      assert.ok(await isVisible(page, ".mobile-supported"), "空状态列出支持的文件")
      assert.ok(await isVisible(page, "#mobile-welcome-example"), "空状态显示内置模板")
      await noOverflow(page, `${width}: home`)

      await page.locator("#mobile-welcome-new").click()
      await page.waitForSelector("#new-project-dialog[open]")
      await page.locator('#new-project-dialog button[value="cancel"]').click()
      await page.waitForSelector("#new-project-dialog[open]", { state: "hidden" })
      assert.ok(await isVisible(page, "#mobile-welcome-new"), "取消新建后仍停留在首页")
      await page.locator("#mobile-welcome-new").click()
      await page.waitForSelector("#new-project-dialog[open]")
      const sheet = await rect(page, "#new-project-dialog")
      assert.ok(sheet.top > height * 0.05 && sheet.height <= height * 0.92, "新建皮肤是底部面板")
      assert.equal(await page.locator("#new-project-dialog .ui-mobile-back").count(), 0, "新建面板只有关闭，没有返回")
      assert.match(await page.locator("#mobile-new-format").textContent(), /bda|bds/i, "面板显示当前模板格式")
      await page.locator('#new-project-dialog [data-template="official-android-bds"]').click()
      assert.match(await page.locator("#mobile-new-format").textContent(), /bds/i)
      await page.locator('#new-project-dialog button[value="create"]').click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit")
      await page.waitForFunction(() => document.querySelector("#file-operation-dialog")?.open ? !document.querySelector("#file-operation-close").disabled : true)
      const close = page.locator("#file-operation-dialog[open] #file-operation-close")
      if (await close.isVisible().catch(() => false)) await close.click()
      await page.waitForTimeout(400)

      assert.ok(await isVisible(page, ".titlebar"), "编辑页显示顶栏")
      assert.match(await page.locator("#mobile-route-title").textContent(), /未命名/)
      assert.match(await page.locator("#mobile-route-subtitle").textContent(), /BDS/)
      assert.ok(await isVisible(page, ".preview-toolbar"), "编辑页显示画布工具行")
      assert.ok(await isVisible(page, "#mobile-canvas-options"))
      assert.ok(await isVisible(page, "#mobile-inspector-groups"))
      const workspace = await rect(page, "main > .workspace")
      const inspector = await rect(page, "main > .source")
      assert.ok(workspace.height >= 180 && inspector.height >= 220, "画布与检查器同屏")
      assert.ok(Math.abs(workspace.bottom - inspector.top) < 2, "画布和检查器共用同一条分隔线")
      await noOverflow(page, `${width}: edit`)

      const canvas = await page.locator("#preview").boundingBox()
      await page.mouse.click(canvas.x + canvas.width * 0.45, canvas.y + canvas.height * 0.45)
      await page.waitForTimeout(400)
      const services = await page.locator("#mobile-inspector-groups > button").allTextContents()
      assert.ok(services.length >= 3, "选中对象后有分组栏")
      assert.ok(await page.locator('#mobile-inspector-groups > button[aria-pressed="true"]').count(), "分组栏有当前分组")
      assert.ok(await isVisible(page, "#mobile-inspector-resize"), "检查器有拖动手柄")
      const handle = page.locator("#mobile-inspector-resize")
      await handle.press("ArrowDown")
      assert.equal(await page.evaluate(() => document.documentElement.dataset.mobilePanel), "expanded")
      await handle.press("ArrowUp")
      assert.equal(await page.evaluate(() => document.documentElement.dataset.mobilePanel), "normal")

      await page.locator("#mobile-more").click()
      await page.waitForSelector("#mobile-workbench[open]")
      assert.ok(await page.locator("#mobile-workbench [data-workbench-page]").count() >= 6, "工作台列出二级入口")
      assert.ok(await isVisible(page, "#mobile-workbench-export"))
      await page.locator("[data-workbench-close]").click()
      await page.waitForSelector("#mobile-workbench[open]", { state: "hidden" })
      await page.locator("#mobile-canvas-options").click()
      await page.waitForSelector('dialog[data-variant="canvas-options"][open]')
      assert.equal(await page.locator('dialog[data-variant="canvas-options"][open]').count(), 1, "画布选项只打开一个面板")
      assert.equal(await page.locator('dialog[data-variant="canvas-options"][open] .ui-dialog-header > .ui-icon-button').count(), 1, "画布选项只有一个关闭入口")
      assert.deepEqual(await page.locator('dialog[data-variant="canvas-options"][open] .ui-segmented[aria-label="模式"] button').allTextContents(), ["编辑", "试打"])
      await page.keyboard.press("Escape")
      await page.waitForTimeout(250)

      await page.locator("#mobile-more").click()
      await page.locator('#mobile-workbench [data-workbench-page="resources"]').click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "resources")
      await page.waitForSelector("#resource-gallery .ui-style-card")
      assert.ok(await isVisible(page, "#resource-search"), "资源页有搜索")
      assert.ok(await isVisible(page, "#resource-create-style"), "资源页有新建入口")
      assert.ok(await page.locator(".mobile-resource-categories button").count() >= 4, "资源页有类型页签")
      const columns = await page.locator("#resource-gallery").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)
      assert.equal(columns, 2, "资源卡两列排列")
      await page.locator("#mobile-back").click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit")

      await page.locator("#mobile-more").click()
      await page.locator('#mobile-workbench [data-workbench-page="source"]').click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "source")
      assert.ok(await isVisible(page, "#source-editor"))
      await page.locator("#mobile-back").click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit")

      await page.locator("#mobile-more").click()
      await page.locator('#mobile-workbench [data-workbench-page="settings"]').click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "settings")
      await page.waitForSelector(".mobile-settings-overview", { state: "visible" })
      const index = await page.locator(".mobile-settings-overview").textContent()
      for (const label of ["界面主题", "材质不透明度", "默认设备", "更多设置", "关于键设"]) assert.ok(index.includes(label), `设置首页包含 ${label}`)
      assert.equal(await page.locator("#settings-save").textContent(), "完成")
      await shot(page, `${width}-settings`)

      await page.locator('[data-settings-entry="settings"]').first().click().catch(() => {})
      await page.waitForTimeout(300)
      if (await isVisible(page, "#settings-workspace")) await page.keyboard.press("Escape")
      await page.waitForTimeout(300)

      if (await isVisible(page, "#mobile-more")) {
        await page.locator("#mobile-more").click()
        await page.locator("#mobile-workbench-export").click()
        await page.waitForSelector("#share-dialog[open]")
        assert.equal(await page.locator("#share-dialog .ui-dialog-header .ui-mobile-back").count(), 0, "分享面板只有关闭")
        assert.equal(await page.locator("#share-dialog .ui-share-formats .ui-list-item").count(), 6, "分享面板列出六种格式")
        assert.ok(await isVisible(page, "#save"), "分享面板可保存")
        await page.keyboard.press("Escape")
      }
      await page.keyboard.press("Escape")
      await page.waitForTimeout(250)
      await page.locator("#mobile-back").click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "home")
      assert.ok(await isVisible(page, "#mobile-current-card"), "返回首页保留当前皮肤")
      assert.ok(await isVisible(page, "#mobile-welcome-current"), "当前皮肤卡可继续编辑")
      await page.locator("#mobile-welcome-current").click()
      await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit")
      await shot(page, `${width}-edit`)
    } finally {
      await context.close()
    }
  }

  const { context, page } = await phone({ width: 393, height: 852 }, "dark")
  try {
    await openEditor(page)
    await page.waitForTimeout(300)
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(14, 15, 18)", "深色使用移动端深色底")
    await shot(page, "393-dark-edit")
  } finally {
    await context.close()
  }

  const landscape = await phone({ width: 852, height: 393 })
  try {
    await openEditor(landscape.page)
    const workspace = await rect(landscape.page, "main > .workspace")
    const inspector = await rect(landscape.page, "main > .source")
    assert.ok(workspace.width > 400 && inspector.width >= 260, "横屏画布与检查器并排")
    assert.ok(Math.abs(workspace.right - inspector.left) < 2, "横屏共用一条分隔线")
    assert.ok(await isVisible(landscape.page, "#mobile-route-title"))
    await noOverflow(landscape.page, "landscape")
    await shot(landscape.page, "852-landscape")
  } finally {
    await landscape.context.close()
  }

  assert.deepEqual(errors, [], "没有页面错误")
  console.log(`PASS mobile redesign (${output})`)
} finally {
  await browser.close()
  await server.close()
}
