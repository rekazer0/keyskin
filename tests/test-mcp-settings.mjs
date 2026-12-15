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

async function callTool(page, name, args = {}, decision) {
  const requestId = await page.evaluate(({ name, args }) => {
    const requestId = crypto.randomUUID()
    window.mcpListeners.get(window.mcpEventHandlerId)({
      event: "mcp-request",
      payload: {
        requestId,
        method: "tools/call",
        params: { name, arguments: args },
        allowWrite: true,
        defaultScope: "panel",
        instance: window.mcpState?.instance,
      },
    })
    return requestId
  }, { name, args })
  if (decision) {
    await page.getByRole("dialog", { name: "是否导出当前皮肤？" }).getByRole("button", { name: decision, exact: true }).click()
  }
  await page.waitForFunction(id => window.lastMcpResponse?.requestId === id, requestId)
  const response = await page.evaluate(() => window.lastMcpResponse.response)
  assert.equal(response.ok, true, response.message)
  return response.result
}

function toolData(result) {
  assert.ok(!result.isError, result.content[0].text)
  return JSON.parse(result.content[0].text)
}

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
        instance: {
          instanceId: "ks-9527-test",
          appName: "键设 KeySkin",
          version: "2.10.162",
          mode: "dev",
          pid: 9527,
          executablePath: "/tmp/keyskin-dev/keyskin",
          webviewOrigin: location.origin,
          windowTitle: document.title,
          endpoint: null,
          port: null,
          label: "键设 KeySkin v2.10.162（开发版 · PID 9527）",
        },
        activeInstance: null,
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
            if (args.event === "mcp-request") window.mcpEventHandlerId = args.handler
            return args.handler
          }
          if (cmd === "plugin:dialog|open") return window.pickedSkin ?? null
          if (cmd === "skin_file_size") return window.testSkin?.byteLength
          if (cmd === "read_skin_file") return window.testSkin
          if (cmd === "load_mcp_state") return structuredClone(window.mcpState)
          if (cmd === "save_mcp_settings") {
            const next = args.settings
            window.mcpState.settings = { ...next }
            window.mcpState.status = next.enabled
              ? { running: true, endpoint: `http://127.0.0.1:${next.port}/mcp`, port: next.port, error: null }
              : { running: false, endpoint: null, port: null, error: null }
            window.mcpState.instance.endpoint = window.mcpState.status.endpoint
            window.mcpState.instance.port = window.mcpState.status.port
            window.mcpState.activeInstance = next.enabled ? structuredClone(window.mcpState.instance) : null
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

    if (expectedVisible) {
      await page.evaluate(() => localStorage.setItem("source-directory-enabled", "false"))
      const empty = await callTool(page, "get_skin_context")
      assert.equal(empty.isError, true)
      assert.match(empty.content[0].text, /选择一个内置皮肤.*自行上传/)
      const { templates } = toolData(await callTool(page, "list_project_templates"))
      assert.equal(templates.length, await page.locator("#new-project-form [data-template]").count())
      assert.ok(templates.some(t => t.templateId === "celadon-dew" && t.name.includes("青瓷玉露") && t.format === "bds"))
      assert.ok(!templates.some(t => t.templateId === "official-sogou"))
      assert.equal(await page.locator(".canvas-wrap.empty").count(), 1)
    }
    if (label === "tauri-windows") {
      await page.evaluate(async () => { window.testSkin = await (await fetch("/default-template.bds")).arrayBuffer() })
      const imported = toolData(await callTool(page, "import_skin", { path: "D:\\Skins\\星光.bds" }))
      assert.equal(imported.skinName, "星光.bds")
      assert.equal(imported.skinPath, "")
      assert.equal(imported.format, "bds")
      assert.equal(await page.locator("#document-name").textContent(), "星光.bds")
      await page.waitForSelector(".canvas-wrap:not(.empty)")
      const preview = await callTool(page, "get_skin_preview")
      assert.ok(preview.content.some(item => item.type === "image" && item.data.length > 1000))
      const cancelled = await callTool(page, "create_project", { templateId: "default-android" }, "取消")
      assert.equal(cancelled.isError, true)
      assert.match(cancelled.content[0].text, /已取消/)
      assert.equal(toolData(await callTool(page, "get_skin_context")).skinName, "星光.bds")
      const picker = await callTool(page, "import_skin")
      assert.equal(picker.isError, true)
      assert.ok(await page.evaluate(() => window.mcpCalls.some(c => c.cmd === "plugin:dialog|open")))
      assert.equal(await page.locator("#document-name").textContent(), "星光.bds")
      await page.evaluate(() => { window.pickedSkin = "D:\\Skins\\薄荷.bds" })
      const picked = toolData(await callTool(page, "import_skin", {}, "不导出"))
      assert.equal(picked.skinName, "薄荷.bds")
      assert.equal(picked.skinPath, "")
      const broken = await callTool(page, "import_skin", { fileName: "损坏.bds", skinBase64: "UEs=" }, "不导出")
      assert.equal(broken.isError, true)
      assert.doesNotMatch(broken.content[0].text, /已取消/)
      assert.equal(toolData(await callTool(page, "get_skin_context")).skinName, "薄荷.bds")
    }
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
      assert.match(await page.locator("#mcp-instance-text").textContent(), /当前应用实例：键设 KeySkin v2\.10\.162（开发版 · PID 9527）/)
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
      assert.match(copiedPrompt, /list_project_templates.*自行上传/)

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
      assert.match(await page.locator("#mcp-instance-text").textContent(), /当前连接实例：键设 KeySkin v2\.10\.162（开发版 · PID 9527）/)
      assert.equal(await page.locator("#mcp-copy-endpoint").isDisabled(), false)

      // Occupied port by another instance displays both current window and occupying instance
      await page.evaluate(async () => {
        window.mcpState.status = {
          running: false,
          endpoint: null,
          port: null,
          error: "端口 24567 已被另一键设实例占用：键设 KeySkin v2.10.162（正式版 · PID 1001） · /Applications/键设 KeySkin.app",
        }
        window.mcpState.activeInstance = {
          instanceId: "ks-1001-release",
          appName: "键设 KeySkin",
          version: "2.10.162",
          mode: "release",
          pid: 1001,
          executablePath: "/Applications/键设 KeySkin.app/Contents/MacOS/键设 KeySkin",
          bundlePath: "/Applications/键设 KeySkin.app",
          webviewOrigin: "tauri://localhost",
          endpoint: "http://127.0.0.1:24567/mcp",
          port: 24567,
          label: "键设 KeySkin v2.10.162（正式版 · PID 1001）",
        }
        const { loadMcpPreferences } = await import("/src/app/mcp-preferences.ts")
        await loadMcpPreferences()
      })
      assert.match(await page.locator("#mcp-status-text").textContent(), /已被另一键设实例占用/)
      assert.match(await page.locator("#mcp-instance-text").textContent(), /当前 MCP 连接实例：键设 KeySkin v2\.10\.162（正式版 · PID 1001）/)
      assert.equal(await page.locator("#mcp-instance-text").getAttribute("data-state"), "warning")
      await page.evaluate(async () => {
        window.mcpState.status = { running: true, endpoint: "http://127.0.0.1:24567/mcp", port: 24567, error: null }
        window.mcpState.activeInstance = structuredClone(window.mcpState.instance)
        const { loadMcpPreferences } = await import("/src/app/mcp-preferences.ts")
        await loadMcpPreferences()
      })

      // Delete key with confirmation dialog
      await page.locator(".mcp-key-item button", { hasText: "删除" }).click()
      await page.locator("dialog[open] button", { hasText: "删除密钥" }).click()
      await page.waitForFunction(() => document.querySelector("#mcp-keys-list")?.textContent?.includes("尚未创建访问密钥"))

      // Use the same event bridge as the desktop service, starting on the welcome screen.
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

      const created = toolData(await callTool(page, "create_project", { templateId: "default-android", name: "杏花雨" }))
      assert.equal(created.skinName, "杏花雨.bda")
      assert.equal(created.format, "bda")
      assert.ok(created.availableLayouts.length > 0, "lazy BDA module provides layouts after MCP startup")
      assert.equal(created.hasImageModel, true)
      assert.equal(created.editing, true)
      assert.equal(await page.locator("#document-name").textContent(), "杏花雨.bda")
      await page.waitForSelector(".canvas-wrap:not(.empty)")
      await page.waitForFunction(() => document.querySelector("#preview")?.width > 0)

      const parsedContext = toolData(await callTool(page, "get_skin_context"))
      assert.ok(parsedContext.format, "context includes skin format")
      assert.ok(parsedContext.files.length > 0, "context includes authorized files")
      assert.equal(parsedContext.hasImageModel, true, "context resolves saved image model without opening AI panel")
      assert.equal(parsedContext.appInstance.instanceId, "ks-9527-test")
      assert.equal(parsedContext.appInstance.pid, 9527)

      // Verify list_json_keys works on real BDA template (project scope > 2MB)
      const configPath = parsedContext.files[0].path
      const parsedKeys = toolData(await callTool(page, "list_json_keys", { path: configPath, scope: "project" }))
      assert.equal(parsedKeys.type, "object")
      assert.ok(parsedKeys.keys.length > 0)

      const skinBase64 = (await readFile(new URL("../public/default-template.bds", import.meta.url))).toString("base64")
      const upload = toolData(await callTool(page, "import_skin", { fileName: "夏日.bds", skinBase64 }, "不导出"))
      assert.equal(upload.skinName, "夏日.bds")
      assert.equal(upload.skinPath, "")
      assert.equal(upload.format, "bds")
      assert.ok(upload.files.length > 0)
      assert.equal(await page.locator("#document-name").textContent(), "夏日.bds")
      assert.equal(await page.evaluate(async () => (await import("/src/app/state.ts")).appState.unsavedNew), true)
    }

    await context.close()
  }

  console.log("test-mcp-settings.mjs passed")
} finally {
  if (browser) await browser.close()
  await server.close()
}
