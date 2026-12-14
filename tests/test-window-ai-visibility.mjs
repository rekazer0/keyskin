import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41977, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, userAgent: "Windows NT 10.0", reducedMotion: "reduce" })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem("onboarding-tour-v1", "done")
    localStorage.setItem("keyskin-disclaimer-shown", "1")
    window.commands = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async cmd => {
        window.commands.push(cmd)
        if (cmd === "load_model_configuration") {
          const kind = localStorage.getItem("test-kind")
          const configurations = kind ? [{ model: "test", apiUrl: "https://example.com/v1", provider: "openai-compatible", protocol: "openai-chat", apiKey: "test", kind }] : []
          return { path: "test.json", configurations }
        }
        if (cmd === "model_oauth_accounts" || cmd === "take_opened_files") return []
        if (cmd === "plugin:window|is_maximized") return false
        if (cmd === "set_window_material") return "glass"
        return null
      },
    }
  })
  const entries = page.locator('[data-workspace-page="ai"], [data-workbench-page="ai"], [data-mobile-editor-page="ai"], [data-inspector-tab="ai"]')
  const check = async visible => {
    await page.evaluate(async () => { await (await (await import("/src/app/ai-workspace.ts")).loadModelPreferences()).modelSettings.ready })
    assert.deepEqual(await entries.evaluateAll(els => els.map(el => !el.hidden)), Array(4).fill(visible))
  }
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.locator("#window-close svg").waitFor()
  assert.equal(await page.locator(".window-controls svg:visible").count(), 3, "icons exist before opening a project")
  for (const action of ["minimize", "maximize", "close"]) await page.locator("#window-" + action).click()
  assert.deepEqual(await page.evaluate(() => window.commands.filter(c => ["plugin:window|minimize","plugin:window|toggle_maximize","plugin:window|close"].includes(c))), ["plugin:window|minimize","plugin:window|toggle_maximize","plugin:window|close"])
  await check(false)
  for (const kind of ["image", "chat"]) {
    await page.evaluate(kind => localStorage.setItem("test-kind", kind), kind)
    await page.reload()
    await page.waitForFunction(() => window.commands.includes("load_model_configuration"))
    await check(kind === "chat")
  }
  await page.locator('#workspace-navigation [data-settings-entry="settings"]').click()
  await page.locator("#settings-model-nav").click()
  await page.locator("#ai-design-enabled").uncheck()
  await page.locator("#settings-save").click()
  await page.locator("#settings-workspace").waitFor({state:"hidden"})
  await check(false)
  await page.reload()
  await check(false)
  assert.deepEqual(errors, [])
  console.log("PASS Windows controls on startup and AI visibility across model types, settings save and reload")
} finally {
  await browser.close()
  await server.close()
}
