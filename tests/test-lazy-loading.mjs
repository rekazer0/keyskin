import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "./helpers/open-editor-template.mjs"
import { ssfFixture } from "./helpers/ssf-fixture.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41982, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch()
try {
  for (const entry of ["browser", "system", "web-template", "native-template"]) {
    const native = entry === "system" || entry === "native-template"
    const page = await browser.newPage()
    const requests = new Set()
    const errors = []
    page.on("request", request => requests.add(new URL(request.url()).pathname))
    page.on("pageerror", error => errors.push(error.stack ?? error.message))
    await page.addInitScript(native => {
      localStorage.setItem("keyskin-disclaimer-shown", "1")
      localStorage.setItem("onboarding-tour-v1", "done")
      localStorage.setItem("source-directory-enabled", "false")
      if (!native) return
      localStorage.setItem("recent-files", JSON.stringify([{ path: "template:xiaomi-unified-rounded-blur", name: "测试", at: Date.now() }]))
      const callbacks = new Map()
      const listeners = new Map()
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(callback) { const id = callbacks.size + 1; callbacks.set(id, callback); return id },
        async invoke(command, args) {
          if (command === "plugin:event|listen") { listeners.set(args.event, callbacks.get(args.handler)); return args.handler }
          if (command === "take_opened_files") { window.checkedStartup = true; return [] }
          if (command === "plugin:window|get_all_windows") return ["main"]
          if (command === "window_material_kind") return "none"
          if (command === "plugin:window|scale_factor") return 1
          if (command === "skin_file_size") return 0
          if (command === "read_skin_file") return (await fetch("/templates/xiaomi-unified-rounded-blur.bds")).arrayBuffer()
        },
      }
      window.openFromSystem = path => listeners.get("opened")({ payload: [path] })
    }, native)
    const fetched = path => requests.has(`/src/${path}.ts`)
    const absent = (...paths) => paths.forEach(path => assert.equal(fetched(path), false, `${path} loaded early (${native ? "client" : "web"})`))
    const open = async (file, format) => {
      const replacing = await page.locator(".canvas-wrap:not(.empty)").count()
      await page.locator("#browser-open").setInputFiles(file)
      if (replacing) await page.getByRole("button", { name: "不导出", exact: true }).click()
      await page.waitForFunction(format => document.documentElement.dataset.archiveFormat === format && !document.querySelector("#open").disabled, format)
    }
    await page.goto(url)
    await page.locator(".template-card img").first().waitFor()
    if (native) await page.waitForFunction(() => window.checkedStartup)
    absent("app/editor", "skin", "app/settings-page", "app/ai-panel", "model-settings")
    assert.ok(!requests.has("/src/inspector.css"), "home fetched inspector styles")
    assert.ok(![...requests].some(path => /\.(bds|ssf|sxi|bda)$/.test(path)), "file home fetched a skin archive")
    await page.locator('#workspace-navigation [data-settings-entry="settings"]').click()
    await page.locator("#settings-workspace").waitFor()
    absent("app/editor", "app/canvas-interaction", "skin", "app/ai-panel", "model-settings")
    await page.locator("#settings-cancel").click()
    if (entry.endsWith("template")) {
      await openEditorTemplate(page, "xiaomi-unified-rounded-blur")
      assert.deepEqual([...requests].filter(path => /\.(bda|bds|sxi)$/.test(path)), ["/templates/xiaomi-unified-rounded-blur.bds"])
    } else if (native) {
      await page.evaluate(() => window.openFromSystem("/test.bds"))
      await page.waitForFunction(() => document.documentElement.dataset.archiveFormat === "bds" && !document.querySelector("#open").disabled)
    } else await open("public/templates/xiaomi-unified-rounded-blur.bds", "bds")
    absent("bda-editor", "app/ssf-inspector", "app/sxi-inspector", "app/ai-panel", "model-settings", "app/panel-copy", "app/ios26-action")
    absent("app/mobile-export", "app/archive-export", "app/font-bake-export", "app/resource-inventory", "app/system-share", "skin-preflight", "bds-package", "ssf/ssf-convert", "app/ssf-preview")
    assert.equal(await page.locator(".raw-files").count(), 0, "source tree was built on keyboard entry")
    await page.locator('#workspace-navigation [data-workspace-page="source"]').click()
    await page.locator(".raw-files[role=tree]").waitFor({ state: "attached" })
    await page.locator('#workspace-navigation [data-workspace-page="overview"]').click()
    if (entry === "browser") {
      await open("public/templates/palm-harmony.sxi", "sxi")
      assert.ok(fetched("app/sxi-inspector"))
      absent("app/ssf-inspector", "app/ai-panel", "bda-editor")
      await open({ name: "test.ssf", mimeType: "application/octet-stream", buffer: Buffer.from(ssfFixture()) }, "ssf")
      assert.ok(fetched("app/ssf-inspector"))
      assert.ok(!requests.has("/default-template.bda"), "SSF preview fetched the BDA export template")
      absent("bda-editor", "model-settings", "app/ai-panel")
    }
    assert.deepEqual(errors, [], entry + ": " + errors.join("\n"))
    await page.close()
  }
  console.log("PASS lazy loading: web and native templates, file import, source tree, settings, OS open, BDS, SXI and SSF")
} finally {
  await browser.close()
  await server.close()
}
