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
      await page.locator(".mobile-brand-mark").evaluate(logo => logo.decode())
      assert.equal(await page.locator(".mobile-brand-mark").getAttribute("src"), await page.locator(".ui-workspace-navigation-brand img").getAttribute("src"), "手机首页复用桌面项目 Logo")
      for (const name of ["打开皮肤", "新建皮肤"]) {
        const button = await page.locator(".mobile-home-actions").getByRole("button", { name }).boundingBox()
        assert.ok(button && button.width === button.height && button.height >= 44, `${name}保留方形触控区`)
      }
      assert.ok(await isVisible(page, "#mobile-home-empty"), "没有皮肤时显示空状态")
      assert.ok(await isVisible(page, ".mobile-supported"), "空状态列出支持的文件")
      assert.ok(await isVisible(page, "#mobile-welcome-example"), "空状态显示内置模板")
      assert.equal(await page.locator("#mobile-welcome-example-preview").evaluate(node => getComputedStyle(node).height), "148px", "首页模板预览增加到当前皮肤预览的高度")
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

      assert.equal(await page.locator("#mode").inputValue(), "edit", "新建后直接进入编辑模式")
      assert.ok(await isVisible(page, ".titlebar"), "编辑页显示顶栏")
      assert.match(await page.locator("#mobile-route-title").textContent(), /未命名/)
      assert.equal(await page.locator("#mobile-route-title").evaluate(el => getComputedStyle(el).fontSize), "15px")
      assert.ok(!await isVisible(page, "#mobile-route-subtitle"), "编辑顶栏只显示文件名")
      assert.ok(await isVisible(page, ".preview-toolbar"), "编辑页显示画布工具行")
      assert.ok(await isVisible(page, "#mobile-canvas-options"))
      assert.ok(await isVisible(page, "#mobile-inspector-groups"))
      const heading = await rect(page, "#mobile-editor-toolbar")
      const rail = await rect(page, "main > .source .inspector-rail")
      const options = await rect(page, "#mobile-canvas-options")
      const toolbar = await rect(page, ".preview-toolbar")
      const layoutControl = await rect(page, "#preview-layout-control")
      const layoutSelect = await rect(page, "#preview-layout")
      assert.equal(layoutControl.left, toolbar.left, "布局下拉向左占满空白")
      assert.equal(options.right, toolbar.right, "画布选项右侧无多余留白")
      const direction = await rect(page, '.preview-toolbar [data-mobile-choice="orientation"]')
      const layerTrigger = await rect(page, ".preview-toolbar .ui-canvas-layer-status")
      const appearance = await rect(page, '.preview-toolbar [data-mobile-choice="theme"]')
      assert.ok(Math.abs(layoutControl.width - layerTrigger.width) < 1, "布局和图层等分剩余宽度")
      assert.deepEqual([layoutControl.right, layerTrigger.right, direction.right, appearance.right],
        [layerTrigger.left, direction.left, appearance.left, options.left], "布局、图层、方向、外观、画布选项依次占满工具行")
      if (width === 430) {
        await page.setViewportSize({ width: 844, height: 390 })
        const landscapeToolbar = await rect(page, ".preview-toolbar")
        const landscapeLayout = await rect(page, "#preview-layout-control")
        const landscapeLayer = await rect(page, ".preview-toolbar .ui-canvas-layer-status")
        const landscapeDirection = await rect(page, '.preview-toolbar [data-mobile-choice="orientation"]')
        const landscapeAppearance = await rect(page, '.preview-toolbar [data-mobile-choice="theme"]')
        const landscapeOptions = await rect(page, "#mobile-canvas-options")
        assert.equal(landscapeLayout.width, landscapeLayer.width, "横屏布局和图层等宽填充左侧")
        assert.deepEqual([landscapeLayout.right, landscapeLayer.right, landscapeDirection.right, landscapeAppearance.right],
          [landscapeLayer.left, landscapeDirection.left, landscapeAppearance.left, landscapeOptions.left], "横屏方向、外观和画布选项靠右排列")
        assert.equal(landscapeOptions.right, landscapeToolbar.right - 16, "横屏画布选项贴齐工具行内边距")
        await page.setViewportSize({ width, height })
      }
      for (const selector of ["#preview-layout", ".preview-toolbar .ui-canvas-layer-status strong"]) {
        assert.equal(await page.locator(selector).evaluate(node => getComputedStyle(node).fontSize), "11px", "操作栏使用紧凑字号")
      }
      const tabs = page.locator("#mobile-editor-tabs")
      const tab = name => tabs.getByRole("button", { name, exact: true })
      assert.equal(heading.height, 37, "页签栏高 36px，另加 1px 分隔线")
      assert.deepEqual(await tabs.getByRole("button").allTextContents(), ["属性", "资源", "动画", "AI 设计"])
      assert.ok(!await isVisible(page, "#selected-key") && !await isVisible(page, "#selected-key-context") && !await isVisible(page, "#selected-key-preview"))
      for (const button of await page.locator("#mobile-editor-toolbar button").all()) {
        const hit = await button.boundingBox()
        assert.ok(hit.width >= 44 && hit.height >= 44, "页签和图标按钮保留 44px 触控区")
      }
      const railButton = await rect(page, "#mobile-inspector-groups > button:first-child")
      const railLabel = await rect(page, "#mobile-inspector-groups > button:first-child .inspector-group-label")
      assert.equal(rail.width, 48, "分组栏只保留紧凑触控列")
      assert.equal(rail.right, width, "无右侧安全区时分组栏贴边，不保留额外留白")
      assert.equal(railButton.width, 44, "分组入口保留触控宽度")
      assert.equal(railLabel.width, 22, "分组标签只占两个汉字宽度")
      assert.ok(Math.abs((railLabel.left + railLabel.right) - (rail.left + rail.right)) < 2, "标签在分组栏内水平居中")
      assert.ok(options.width >= 44 && options.height >= 44 && layoutSelect.height >= 44, "紧凑工具行保留触控面积")
      const toolbarFillHeight = await page.locator("#mobile-canvas-options").evaluate(button => {
        const style = getComputedStyle(button)
        return button.offsetHeight - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth)
      })
      assert.equal(toolbarFillHeight, 32, "工具行按钮的可见底色更矮")
      assert.equal(toolbar.height, 40, "竖屏工具行收至 40px")
      for (const choice of ["orientation", "theme"]) {
        const { width: target, fill, hit } = await page.locator(`[data-mobile-choice="${choice}"].preview-choice`).evaluate(button => {
          const box = button.getBoundingClientRect()
          const css = getComputedStyle(button)
          return { width: box.width, fill: box.width - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth),
            hit: button.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 1)) }
        })
        assert.deepEqual({ target, fill, hit }, { target: 44, fill: 32, hit: true }, "方向与外观底色宽度固定，保留完整触控区")
      }
      const layer = page.locator(".preview-toolbar .ui-canvas-layer-status")
      const layerDialog = page.getByRole("dialog", { name: "图层", exact: true })
      for (const [option, label] of [["按键背景", "按键背景"], ["前景 1", "按键前景 1"], ["整体", "整体"]]) {
        await layer.click()
        await layerDialog.getByRole("option", { name: option, exact: true }).click()
        await layer.getByText(label, { exact: true }).waitFor()
        const { width: layerWidth, textWidth, textScrollWidth, inset } = await layer.evaluate(button => {
          const name = button.querySelector("strong")
          const nameLeft = name.getBoundingClientRect().left
          const { left, width } = button.getBoundingClientRect()
          return { width, textWidth: name.clientWidth, textScrollWidth: name.scrollWidth,
            inset: nameLeft - left }
        })
        assert.equal(layerWidth, layerTrigger.width, "切换图层后宽度保持稳定")
        assert.ok(textWidth > 0 && textScrollWidth <= textWidth, `${label} 完整显示 (${textWidth}/${textScrollWidth})`)
        assert.equal(inset, layoutSelect.left - layoutControl.left, `${label} 与布局下拉使用相同左内边距`)
        assert.ok(await layer.locator(".ui-icon:last-child").isVisible(), `${label} 显示下拉箭头`)
      }
      const canvasBackground = () => page.locator(".canvas-wrap").evaluate(node => getComputedStyle(node).backgroundImage)
      const checkerboard = await canvasBackground()
      assert.match(checkerboard, /gradient/, "手机画布默认显示棋盘格")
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
      const panelHeight = async () => Number(await handle.getAttribute("aria-valuenow"))
      await handle.press("ArrowUp")
      assert.equal(await panelHeight(), 51)
      await handle.press("ArrowDown")
      assert.equal(await panelHeight(), 50)

      const hitArea = await handle.boundingBox()
      assert.ok(hitArea.width >= 44 && hitArea.height === 24, "拖柄保留 44px 宽度并收起下方留白")
      const grip = await rect(page, "#mobile-inspector-resize > span")
      assert.ok(await page.locator("main > .source > #mobile-inspector-resize").count(), "拖柄内嵌在检查器中")
      assert.ok(hitArea.y >= inspector.top && hitArea.y + hitArea.height <= heading.top, "拖柄触控区不覆盖画布或页签")
      assert.ok(grip.top > inspector.top && grip.bottom < heading.top && Math.abs(grip.left + grip.right - inspector.left - inspector.right) < 1, "短横线在面板顶部居中")
      const available = inspector.bottom - (await rect(page, ".canvas-wrap")).top
      const minTop = inspector.bottom - available * 0.90
      const maxTop = inspector.bottom - available * 0.32
      const cdp = await context.newCDPSession(page)
      const dragHandle = async (delta, end = "touchEnd") => {
        const pane = await rect(page, "main > .source")
        const grip = await rect(page, "#mobile-inspector-resize > span")
        const x = grip.x + grip.width / 2
        const y = grip.y + grip.height / 2
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + delta }] })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const moved = await rect(page, "main > .source")
        const target = Math.max(minTop, Math.min(maxTop, pane.top + delta))
        assert.ok(Math.abs(moved.top - target) < 2, "拖动时面板跟随手指，不能跳动或越界")
        await cdp.send("Input.dispatchTouchEvent", { type: end, touchPoints: [] })
        const released = await rect(page, "main > .source")
        assert.ok(Math.abs(released.top - (end === "touchCancel" ? pane.top : moved.top)) < 1, "松手保持位置，手势取消时还原")
      }
      await dragHandle(-4)
      await dragHandle(7)
      assert.ok(await panelHeight() < 50 && await panelHeight() > 48, "小幅拖动停在任意高度")
      await dragHandle(-0.25 * available)
      const heightBeforeCancel = await panelHeight()
      await dragHandle(0.2 * available, "touchCancel")
      assert.equal(await panelHeight(), heightBeforeCancel)
      await handle.dblclick()
      assert.equal(await panelHeight(), heightBeforeCancel, "双击不跳档")
      await page.locator("#mobile-inspector-groups > button").nth(1).click()
      assert.equal(await panelHeight(), heightBeforeCancel, "切换属性分组不改变高度")
      await dragHandle(-0.22 * available)
      assert.equal(await panelHeight(), 90)
      await handle.press("Home")
      assert.equal(await panelHeight(), 32)
      await handle.press("End")
      assert.equal(await panelHeight(), 90)
      await handle.press("Home")
      await dragHandle(-0.21 * available)

      const splitTop = (await rect(page, "main > .source")).top
      const fullscreen = page.locator("#mobile-inspector-fullscreen")
      const sourceToggle = page.locator("#mobile-editor-source")
      await fullscreen.tap()
      assert.equal(await fullscreen.getAttribute("aria-label"), "退出全屏")
      assert.equal((await rect(page, "main > .source")).height, height)
      assert.ok(await isVisible(page, "#quick-inspector"))
      assert.ok(!await isVisible(page, ".canvas-wrap") && !await handle.isVisible())
      if (width === 393) await shot(page, "393-inspector-fullscreen")
      await fullscreen.tap()
      assert.equal((await rect(page, "main > .source")).top, splitTop)
      await fullscreen.press("Enter")
      await fullscreen.press("Escape")
      assert.equal((await rect(page, "main > .source")).top, splitTop)

      await sourceToggle.tap()
      assert.ok(await isVisible(page, "#source-editor") && await isVisible(page, ".canvas-wrap"))
      assert.equal((await rect(page, "main > .source")).top, splitTop)
      if (width === 393) await shot(page, "393-source-docked")
      await page.locator("#mobile-back").tap()
      assert.ok(await isVisible(page, "#quick-inspector") && !await isVisible(page, "#source-editor"))
      await fullscreen.tap()
      await sourceToggle.tap()
      assert.ok(await isVisible(page, "#source-editor") && await isVisible(page, ".canvas-wrap"))
      assert.equal((await rect(page, "main > .source")).top, splitTop)
      await fullscreen.tap()
      assert.ok(await isVisible(page, "#quick-inspector") && !await isVisible(page, ".canvas-wrap"))
      await fullscreen.tap()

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
      const modes = page.getByRole("group", { name: "模式", exact: true })
      assert.equal(await modes.getByRole("button", { name: "编辑", pressed: true }).count(), 1)
      await modes.getByRole("button", { name: "预览", exact: true }).tap()
      assert.equal(await page.locator("#mode").inputValue(), "preview")
      await modes.getByRole("button", { name: "编辑", exact: true }).tap()
      assert.equal(await page.locator("#mode").inputValue(), "edit")
      const backgrounds = page.getByRole("dialog", { name: "画布选项" }).getByRole("combobox", { name: "设备与画布背景" })
      await backgrounds.selectOption("canvas-dark")
      await page.waitForFunction(() => document.querySelector(".canvas-wrap").dataset.background === "dark")
      assert.equal(await canvasBackground(), "none", "手动选择的纯色背景仍生效")
      await backgrounds.selectOption("canvas-checkerboard")
      await page.waitForFunction(() => document.querySelector(".canvas-wrap").dataset.background === "checkerboard")
      assert.equal(await canvasBackground(), checkerboard)
      await page.keyboard.press("Escape")
      await page.waitForTimeout(250)

      const editorToolbar = page.locator("#mobile-editor-toolbar")
      const barLayout = () => editorToolbar.evaluate(bar => {
        const { top, left, width, height } = bar.getBoundingClientRect()
        return [top - bar.parentElement.getBoundingClientRect().top - bar.parentElement.clientTop,
          left, width, height, ...[...bar.querySelectorAll("button")].map(button => {
            const box = button.getBoundingClientRect()
            return [box.x - left, box.y - top, box.width, box.height]
          })]
      })
      const [editorBarTop, ...editorBarLayout] = await barLayout()
      assert.equal(editorBarTop, hitArea.height, "分屏操作栏紧接内嵌拖柄")
      const expectTab = async (route, label) => {
        await page.waitForFunction(route => document.documentElement.dataset.mobilePage === route, route)
        assert.ok(await tabs.isVisible() && await sourceToggle.isVisible() && await fullscreen.isVisible())
        const [barTop, ...layout] = await barLayout()
        const docked = route === "edit" && !await page.locator("html[data-mobile-inspector-fullscreen]").count()
        assert.equal(await handle.isVisible(), docked, `${route} 仅在属性分屏显示拖柄`)
        assert.equal(barTop, docked ? hitArea.height : 0, `${route} 没有拖柄时不留空行`)
        assert.deepEqual(layout, editorBarLayout, `${route} 复用同尺寸的顶部操作栏`)
        if (label) assert.equal(await tab(label).getAttribute("aria-pressed"), "true")
        else assert.equal(await sourceToggle.getAttribute("aria-pressed"), "true")
      }
      const swipeTabs = async dx => {
        const box = await tabs.boundingBox()
        const x = box.x + box.width / 2, y = box.y + 16
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y }] })
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      }
      await swipeTabs(-60)
      await expectTab("resources", "资源")
      await page.waitForSelector("#resource-gallery .ui-style-card")
      assert.ok(await isVisible(page, "#resource-search"), "资源页有搜索")
      assert.ok(await isVisible(page, "#resource-create-style"), "资源页有新建入口")
      assert.ok(await page.locator(".mobile-resource-categories button").count() >= 4, "资源页有类型页签")
      const columns = await page.locator("#resource-gallery").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)
      assert.equal(columns, 2, "资源卡两列排列")
      await swipeTabs(-65)
      await expectTab("animation", "动画")
      await tab("动画").press("ArrowRight")
      await expectTab("ai", "AI 设计")
      assert.ok(await isVisible(page, "#ai-design-panel"))
      await swipeTabs(65)
      await expectTab("animation", "动画")
      await fullscreen.tap()
      await expectTab("animation", "动画")
      const fullTop = (await rect(page, "#mobile-editor-toolbar")).top
      assert.ok(!await isVisible(page, ".canvas-wrap"), "动画页也能全屏")
      await tab("资源").tap()
      await expectTab("resources", "资源")
      assert.equal((await rect(page, "#mobile-editor-toolbar")).top, fullTop, "全屏切页时操作栏不跳动")
      await sourceToggle.tap()
      await expectTab("source")
      assert.ok(await isVisible(page, "#source-editor"))
      await tab("属性").tap()
      await expectTab("edit", "属性")
      await fullscreen.tap()
      assert.equal((await rect(page, "main > .source")).top, splitTop, "跨页签返回保留分屏高度")

      if (width === 393) {
        for (const preference of ["normal", "system", "app"]) {
          await page.emulateMedia({ reducedMotion: preference === "system" ? "reduce" : "no-preference" })
          const motion = await page.evaluate(async preference => {
            document.documentElement.dataset.reducedMotion = String(preference === "app")
            const open = async name => {
              document.querySelector(`[data-mobile-editor-page="${name}"]`).click()
              await Promise.resolve()
            }
            const fades = selector => document.querySelector(selector).getAnimations().filter(animation =>
              animation.effect.getKeyframes()[0]?.opacity === "0")
            await open("resources")
            const first = fades("#resource-inspector")[0]
            await open("ai")
            const ai = fades("#ai-design-panel").length
            await open("resources")
            const resource = fades("#resource-inspector").length
            const toolbar = fades("#mobile-editor-toolbar").length
            await open("edit")
            return { ai, resource, toolbar, replaced: !first || first.playState === "idle" }
          }, preference)
          const count = Number(preference === "normal")
          assert.deepEqual(motion, { ai: count, resource: count, toolbar: 0, replaced: true }, preference)
        }
        await page.evaluate(() => delete document.documentElement.dataset.reducedMotion)
      }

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
