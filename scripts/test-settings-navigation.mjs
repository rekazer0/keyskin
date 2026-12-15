import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41843, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, userAgent: "Windows NT", hasTouch: true, reducedMotion: "reduce" })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.setDefaultTimeout(6000)
  await page.addInitScript(() => {
    localStorage.setItem("onboarding-tour-v1", "done")
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      metadata: { currentWebview: { label: "main" }, currentWindow: { label: "main" } },
      invoke: async command => {
        if (command === "window_material_kind") return "glass"
        if (["take_opened_files", "plugin:window|get_all_windows", "model_oauth_accounts"].includes(command)) return []
        if (command === "load_model_configuration") return {
          path: "/test/models.json",
          configurations: ["openai", "deepseek"].map(provider => ({
            provider, protocol: "openai-chat", apiUrl: `https://api.${provider}.com/v1`, apiKey: "test-value", model: `${provider}-test`,
          })),
        }
        if (command === "load_mcp_state") return {
          settings: { enabled: false, port: 23579, allowWrite: true, defaultScope: "project" },
          keys: [], status: { running: false }, configPath: "/test/mcp.json",
        }
        if (command === "prepare_source_directory") return "/test/KeySkin"
      },
    }
  })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await dismissStartupDisclaimer(page)
  const tab = name => page.locator(`[data-settings-page="${name}"]`)
  const settings = page.locator("#settings-workspace")
  const enter = page.locator('#workspace-navigation [data-settings-entry="settings"]')
  const search = page.getByRole("searchbox", { name: "搜索设置" })
  await enter.click()
  await search.waitFor()
  await page.locator(".settings-preview-actions:visible").first().getByRole("button", { name: "向右浏览" }).click()
  assert.ok(await page.locator("#settings-theme-list").evaluate(list => list.scrollLeft > 0))
  assert.equal(await page.locator("#interface-theme").inputValue(), "default")
  await page.keyboard.press("Control+f")
  assert.equal(await search.evaluate(input => input === document.activeElement), true)
  await search.fill("test-value")
  assert.equal(await page.locator("#settings-results").innerText(), "没有匹配的设置")
  await search.press("Escape")
  await search.fill("辅助")
  await search.press("ArrowDown")
  assert.equal(await page.locator('#settings-results [aria-selected="true"]').count(), 1)
  await search.fill("字号")
  await search.press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement.id), "source-font-size")
  await page.locator("#source-font-size").fill("18")
  assert.equal(await page.locator("#settings-code-preview").evaluate(node => getComputedStyle(node).fontSize), "18px")
  await tab("mcp").click()
  await page.locator("#mcp-port").fill("24567")
  await tab("model").click()
  const providers = page.locator("#model-profiles [role=option]")
  await page.locator("#toggle-model-api-key").click()
  const chatView = page.locator("#model-chat-title")
  const imageView = page.locator("#model-image-title")
  const address = page.locator("#model-api-url")
  assert.equal(await address.isVisible(), false)
  await imageView.click()
  assert.ok(await page.locator("#image-model-provider").isVisible())
  await search.fill("API 地址")
  await search.press("Enter")
  assert.equal(await page.evaluate(() => document.activeElement.id), "model-api-url")
  assert.equal(await page.locator("#model-api-key").getAttribute("type"), "password")
  await address.fill("bad URL")
  await page.locator("#model-advanced summary").click()
  await imageView.click()
  await page.locator("#settings-save").click()
  assert.equal(await page.evaluate(() => document.activeElement.id), "model-api-url")
  await address.fill("https://api.openai.com/v1")
  await page.locator("#model-thinking-override").fill("invalid")
  await imageView.click()
  await page.locator("#settings-save").click()
  await page.locator("#model-thinking-override").waitFor()
  assert.equal(await chatView.getAttribute("aria-pressed"), "true")
  await page.locator("#model-thinking-override").fill("")
  await page.locator("#toggle-model-api-key").click()
  await providers.first().press("ArrowRight")
  assert.equal(await page.locator("#model-editor-title").innerText(), "DeepSeek")
  assert.equal(await page.locator("#model-api-key").getAttribute("type"), "password")
  await page.locator("#model-profile-default").click()
  assert.match(await providers.first().innerText(), /DeepSeek/)
  await page.locator("#model-profile-remove").click()
  assert.equal(await providers.count(), 1)
  await tab("mcp").click()
  await page.waitForLoadState("networkidle")
  assert.equal(await page.locator("#mcp-port").inputValue(), "24567")
  assert.deepEqual(await settings.locator(".settings-nav-item[data-dirty]").evaluateAll(tabs => tabs.map(tab => tab.dataset.settingsPage)), ["source", "model", "mcp"])
  await tab("files").click()
  await page.locator("#recent-history-limit").fill("-1")
  await tab("canvas").click()
  await page.locator("#settings-save").click()
  assert.equal(await page.evaluate(() => document.activeElement.id), "recent-history-limit")
  await page.locator("#settings-cancel").click()
  await enter.click()
  await tab("model").click()
  assert.equal(await providers.count(), 2)
  assert.equal(await settings.locator(".settings-nav-item[data-dirty]").count(), 0)
  assert.equal(await page.locator("#source-font-size").inputValue(), "11")
  for (const width of [1440, 1024, 800, 690]) {
    await page.setViewportSize({ width, height: 600 })
    if (width === 690) {
      const tabs = await settings.locator(".settings-nav-item:visible").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))
      assert.ok(tabs.every(box => box.width < 160 && box.top === tabs[0].top))
    }
    for (const button of await settings.locator(".settings-nav-item:visible").all()) {
      await button.click()
      assert.equal(await settings.locator(".settings-page:visible").count(), 1)
      assert.ok(await settings.locator(".settings-content").evaluate(node => node.scrollWidth <= node.clientWidth), `${width} ${await button.textContent()}`)
    }
  }
  await tab("canvas").click()
  await page.locator("#default-canvas-locked").click()
  await page.locator("#settings-save").click()
  await settings.waitFor({ state: "hidden" })
  assert.equal(await page.evaluate(() => localStorage.getItem("default-canvas-locked")), "false")
  await page.setViewportSize({ width: 1440, height: 900 })
  await enter.click()
  await page.setViewportSize({ width: 390, height: 844 })
  const index = page.locator(".mobile-settings-overview")
  await index.getByRole("button", { name: /材质不透明度/ }).tap()
  assert.ok(await page.locator("#window-material-opacity").isVisible())
  await page.locator(".mobile-settings-back").tap()
  await index.getByRole("button", { name: /界面主题/ }).tap()
  for (const theme of ["refined", "workbench", "paper", "industrial", "aurora", "terminal", "rose-quartz", "deep-sea"]) {
    await page.locator(`#settings-theme-list [data-value="${theme}"]`).tap()
    assert.equal(await page.locator("html").getAttribute("data-interface-theme"), theme)
    assert.equal(await page.evaluate(() => localStorage.getItem("interface-theme")), null)
  }
  await page.locator(".mobile-settings-back").tap()
  assert.match(await index.innerText(), /深海蓝/)
  await page.locator("#settings-save").tap()
  await settings.waitFor({ state: "hidden" })
  assert.equal(await page.evaluate(() => localStorage.getItem("interface-theme")), "deep-sea")
  assert.deepEqual(errors, [])
  console.log("PASS settings search, drafts, validation, model controls, responsive pages and mobile navigation")
} finally {
  await browser.close()
  await server.close()
}
