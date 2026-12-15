import { dismissStartupDisclaimer } from "./helpers/open-editor-template.mjs"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { chromium } from "playwright"
import { createServer } from "vite"

const config = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"))
const server = await createServer({
  logLevel: "error",
  server: {
    host: "127.0.0.1",
    port: 41849,
    strictPort: false,
    headers: { "Content-Security-Policy": config.app.security.csp },
  },
})
await server.listen()

let browser
try {
  browser = await chromium.launch()
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`

  // 1. Web browser (even on 127.0.0.1) and mobile Tauri must NEVER show MCP settings.
  for (const [label, userAgent, native, touch, expectedVisible] of [
    ["web-desktop-mac", "Macintosh", false, 0, false],
    ["web-desktop-win", "Windows NT", false, 0, false],
    ["tauri-android", "Android", true, 5, false],
    ["tauri-ipad", "Macintosh", true, 5, false],
    ["tauri-macos", "Macintosh", true, 0, true],
    ["tauri-windows", "Windows NT", true, 0, true],
  ]) {
    const context = await browser.newContext({ userAgent })
    const page = await context.newPage()
    await page.addInitScript((points) => {
      Object.defineProperty(navigator, "maxTouchPoints", { value: points })
    }, touch)
    await page.goto(url)
    await dismissStartupDisclaimer(page)
    await page.waitForSelector(".template-card")

    // Always hidden before desktop wiring
    assert.equal(await page.locator("#settings-mcp-nav").evaluate((el) => el.hidden), true, `${label}: hidden on web`)
    assert.equal(await page.locator("#settings-panel-mcp").getAttribute("data-platform-hidden"), "", `${label}: panel hidden on web`)

    if (!native) {
      await page.locator('[data-settings-entry="settings"]').first().click()
      await page.locator("#settings-workspace").waitFor({ state: "visible" })
      assert.equal(await page.locator("#settings-mcp-nav").isVisible(), false, `${label}: nav stays hidden in settings`)
      assert.equal(await page.locator("#settings-panel-mcp").isVisible(), false, `${label}: panel stays hidden in settings`)
      await context.close()
      continue
    }

    // Install Tauri mock and run wireMcpHost()
    const initialScope = await page.evaluate(async () => {
      window.mcpCalls = []
      window.mcpListeners = new Map()
      window.mcpState = {
        settings: { enabled: false, port: 23579, allowWrite: true, defaultScope: "panel" },
        keys: [],
        status: { running: false, endpoint: null, port: null, error: null },
        configPath: "/tmp/keyskin-test/mcp-config.json",
      }
      window.__TAURI_INTERNALS__ = {
        transformCallback: (fn) => {
          const id = Math.floor(Math.random() * 1_000_000) + 1
          window.mcpListeners.set(id, fn)
          return id
        },
        invoke: async (cmd, args = {}) => {
          window.mcpCalls.push({ cmd, args })
          if (cmd === "plugin:event|listen") {
            window.mcpEventHandlerId = args.handler
            return args.handler
          }
          if (cmd === "load_mcp_state") return structuredClone(window.mcpState)
          if (cmd === "save_mcp_settings") {
            const next = args.settings
            window.mcpState.settings = { ...next }
            window.mcpState.status = next.enabled
              ? { running: true, endpoint: `http://127.0.0.1:${next.port}/mcp`, port: next.port, error: null }
              : { running: false, endpoint: null, port: null, error: null }
            return structuredClone(window.mcpState)
          }
          if (cmd === "create_mcp_api_key") {
            const id = `key-${window.mcpState.keys.length + 1}`
            const secret = `ks_mcp_testsecret_${id}_abcdef123456`
            const key = {
              id,
              name: args.name,
              prefix: secret.slice(0, 15),
              createdAt: Date.now(),
              lastUsedAt: null,
              enabled: true,
            }
            window.mcpState.keys.unshift(key)
            return { key, secret, state: structuredClone(window.mcpState) }
          }
          if (cmd === "toggle_mcp_api_key") {
            const found = window.mcpState.keys.find((k) => k.id === args.id)
            if (found) found.enabled = args.enabled
            return structuredClone(window.mcpState)
          }
          if (cmd === "delete_mcp_api_key") {
            window.mcpState.keys = window.mcpState.keys.filter((k) => k.id !== args.id)
            return structuredClone(window.mcpState)
          }
          if (cmd === "model_oauth_accounts") return []
          if (cmd === "load_model_configuration") {
            return {
              path: "/tmp/keyskin-test/models.json",
              configurations: [{
                kind: "image",
                provider: "openai-image",
                protocol: "openai-completions",
                apiUrl: "https://api.openai.com/v1",
                model: "gpt-image-1",
                apiKey: "sk-test-image",
              }],
            }
          }
          if (cmd === "mcp_respond") {
            window.lastMcpResponse = args
            return null
          }
          return null
        },
      }
      const { wireMcpHost } = await import("/src/app/mcp-host.ts")
      wireMcpHost()
      return document.querySelector("#mcp-default-scope").value
    })

    assert.equal(await page.locator("#settings-mcp-nav").evaluate((el) => !el.hidden), expectedVisible, `${label}: nav visibility`)

    if (expectedVisible && label === "tauri-macos") {
      assert.equal(initialScope, "project", "MCP defaults to the whole skin before loading saved settings")
      await page.evaluate(() => {
        window.copiedTexts = []
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => { window.copiedTexts.push(text) },
          },
        })
      })

      // Open Settings -> MCP 服务
      await page.locator('[data-settings-entry="settings"]').first().click()
      await page.locator("#settings-workspace").waitFor({ state: "visible" })
      await page.locator("#settings-mcp-nav").click()
      await page.locator("#settings-panel-mcp").waitFor({ state: "visible" })
      assert.equal(await page.locator("#settings-category-title").textContent(), "MCP 服务")
      assert.equal(await page.locator("#mcp-default-scope").inputValue(), "panel", "saved panel scope takes precedence")
      assert.match(await page.locator("#mcp-configuration-path").textContent(), /mcp-config\.json/)
      assert.match(await page.locator("#mcp-keys-list").textContent(), /尚未创建访问密钥/)
      assert.equal(await page.locator("#mcp-ai-prompt").count(), 0)

      // Validation on empty key name
      await page.locator("#mcp-key-create-button").click()
      assert.match(await page.locator("#mcp-keys-status").textContent(), /请先填写密钥名称/)

      // Create key -> shows one-time secret banner with concise AI prompt copy button
      await page.locator("#mcp-key-name").fill("Claude Desktop")
      await page.locator("#mcp-key-create-button").click()
      await page.locator("#mcp-created-secret").waitFor({ state: "visible" })
      const secretText = await page.locator("#mcp-created-secret-value").textContent()
      assert.match(secretText, /^ks_mcp_testsecret_key-1_/)
      assert.match(await page.locator("#mcp-keys-list").textContent(), /Claude Desktop/)
      assert.match(await page.locator("#mcp-keys-list").textContent(), /ks_mcp_testsecr…/)
      assert.match(await page.locator("#mcp-keys-list").textContent(), /已启用/)

      await page.locator("#mcp-copy-secret-prompt").click()
      assert.equal(await page.locator("#mcp-copy-secret-prompt").textContent(), "已复制提示词")
      const copiedPrompt = await page.evaluate(() => window.copiedTexts.at(-1))
      assert.match(copiedPrompt, /http:\/\/127\.0\.0\.1:23579\/mcp/)
      assert.ok(copiedPrompt.includes(`Authorization: Bearer ${secretText}`), "AI prompt includes real secret")
      assert.match(copiedPrompt, /Streamable HTTP/)

      // Close secret banner
      await page.locator("#mcp-created-secret-close").click()
      assert.equal(await page.locator("#mcp-created-secret").isVisible(), false)

      // Toggle key off -> on
      await page.locator(".mcp-key-item button", { hasText: "停用" }).click()
      await page.waitForFunction(() => document.querySelector(".mcp-key-item")?.dataset.enabled === "false")
      await page.locator(".mcp-key-item button", { hasText: "启用" }).click()
      await page.waitForFunction(() => document.querySelector(".mcp-key-item")?.dataset.enabled === "true")

      // Change service config -> marks settings dirty -> Cancel reverts without saving
      await page.locator("#mcp-enabled").click()
      await page.locator("#mcp-port").fill("24567")
      await page.locator("#mcp-default-scope").selectOption("project")
      await page.waitForFunction(() => document.querySelector("#settings-save-state")?.dataset.dirty === "true")
      await page.locator("#settings-cancel").click()
      await page.locator("#settings-workspace").waitFor({ state: "hidden" })

      // Re-open -> reverted to original values
      await page.locator('[data-settings-entry="settings"]').first().click()
      await page.locator("#settings-workspace").waitFor({ state: "visible" })
      await page.locator("#settings-mcp-nav").click()
      assert.equal(await page.locator("#mcp-enabled").isChecked(), false)
      assert.equal(await page.locator("#mcp-port").inputValue(), "23579")

      // Edit again and Save -> calls save_mcp_settings and updates running status
      await page.locator("#mcp-enabled").click()
      await page.locator("#mcp-port").fill("24567")
      await page.locator("#mcp-allow-write").click()
      await page.locator("#mcp-default-scope").selectOption("project")
      await page.locator("#settings-save").click()
      await page.locator("#settings-workspace").waitFor({ state: "hidden" })

      const savedCall = await page.evaluate(() => window.mcpCalls.findLast((c) => c.cmd === "save_mcp_settings"))
      assert.deepEqual(savedCall.args.settings, {
        enabled: true,
        port: 24567,
        allowWrite: false,
        defaultScope: "project",
      })

      // Re-open -> running status shown
      await page.locator('[data-settings-entry="settings"]').first().click()
      await page.locator("#settings-workspace").waitFor({ state: "visible" })
      await page.locator("#settings-mcp-nav").click()
      assert.match(await page.locator("#mcp-status-text").textContent(), /运行中 · http:\/\/127\.0\.0\.1:24567\/mcp/)
      assert.equal(await page.locator("#mcp-copy-endpoint").isDisabled(), false)

      // Delete key with confirmation dialog
      await page.locator(".mcp-key-item button", { hasText: "删除" }).click()
      await page.locator("dialog[open] button", { hasText: "删除密钥" }).click()
      await page.waitForFunction(() => document.querySelector("#mcp-keys-list")?.textContent?.includes("尚未创建访问密钥"))

      // Close settings, disable native source-dir sync for the mock stub, open a template skin, and test live mcp-request bridge!
      await page.locator("#settings-cancel").click()
      await page.locator("#settings-workspace").waitFor({ state: "hidden" })
      // Verify tools/list exposes generate_image even BEFORE opening any skin or AI panel
      await page.evaluate(() => {
        const handler = window.mcpListeners.get(window.mcpEventHandlerId)
        handler({
          event: "mcp-request",
          payload: {
            requestId: "req-e2e-list",
            method: "tools/list",
            params: {},
            allowWrite: true,
            defaultScope: "panel",
          },
        })
      })
      await page.waitForFunction(() => window.lastMcpResponse?.requestId === "req-e2e-list")
      const listResult = await page.evaluate(() => window.lastMcpResponse)
      assert.equal(listResult.response.ok, true)
      assert.ok(listResult.response.result.tools.some((t) => t.name === "generate_image"), "tools/list exposes generate_image before opening a skin")

      await page.evaluate(() => localStorage.setItem("source-directory-enabled", "false"))
      await page.locator('#new-project-form [data-template="default-android"]').click()
      await page.waitForSelector(".canvas-wrap:not(.empty)")
      await page.waitForFunction(() => document.querySelector("#preview")?.width > 0)

      await page.evaluate(() => {
        const handler = window.mcpListeners.get(window.mcpEventHandlerId)
        handler({
          event: "mcp-request",
          payload: {
            requestId: "req-e2e-1",
            method: "tools/call",
            params: { name: "get_skin_context", arguments: {} },
            allowWrite: true,
            defaultScope: "panel",
          },
        })
      })
      await page.waitForFunction(() => window.lastMcpResponse?.requestId === "req-e2e-1")
      const bridgeResult = await page.evaluate(() => window.lastMcpResponse)
      assert.equal(bridgeResult.response.ok, true)
      const parsedContext = JSON.parse(bridgeResult.response.result.content[0].text)
      assert.ok(parsedContext.format, "context includes skin format")
      assert.ok(parsedContext.files.length > 0, "context includes authorized files")
      assert.equal(parsedContext.hasImageModel, true, "context resolves saved image model without opening AI panel")

      // Verify list_json_keys works on real BDA template (project scope > 2MB)
      const configPath = parsedContext.files[0].path
      await page.evaluate((path) => {
        const handler = window.mcpListeners.get(window.mcpEventHandlerId)
        handler({
          event: "mcp-request",
          payload: {
            requestId: "req-e2e-2",
            method: "tools/call",
            params: { name: "list_json_keys", arguments: { path, scope: "project" } },
            allowWrite: true,
            defaultScope: "project",
          },
        })
      }, configPath)
      await page.waitForFunction(() => window.lastMcpResponse?.requestId === "req-e2e-2")
      const keysResult = await page.evaluate(() => window.lastMcpResponse)
      assert.equal(keysResult.response.ok, true)
      assert.equal(keysResult.response.result.isError, undefined)
      const parsedKeys = JSON.parse(keysResult.response.result.content[0].text)
      assert.equal(parsedKeys.type, "object")
      assert.ok(parsedKeys.keys.length > 0)
    }

    await context.close()
  }

  console.log("test-mcp-settings.mjs passed")
} finally {
  if (browser) await browser.close()
  await server.close()
}
