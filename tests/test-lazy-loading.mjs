import assert from "node:assert/strict"
import { strToU8, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "./helpers/open-editor-template.mjs"
import { ssfFixture } from "./helpers/ssf-fixture.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41982, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch()
const zipFile = (name, files) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(zipSync(
  Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])),
)) })
const formats = {
  bdi: zipFile("test.bdi", {
    "skin/port/gen.ini": "[PANEL]\nSIZE=320,200\n",
    "skin/port/py_9.ini": "[PANEL]\nSIZE=320,200\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=2\nBACK_STYLE=1\n",
    "skin/res/default.css": "[STYLE1]\nNM_COLOR=FFFFFF\n",
  }),
  bda: "public/default-template.bda",
  sxi: "public/templates/palm-harmony.sxi",
  ssf: { name: "test.ssf", mimeType: "application/octet-stream", buffer: Buffer.from(ssfFixture()) },
  it: zipFile("test.it", { "offset.ini": "[PANEL]\nW=120\nH=60\n" }),
  itx: zipFile("test.itx", { "offset.ini": "[PANEL]\nW=120\nH=60\n" }),
}
const formatCode = {
  bdi: /^\/src\/(?:ios-|bdi-)/,
  bda: /^(?:\/(?:default-template\.bda|bda-base\.bds)$|\/src\/(?:app\/)?bda(?:[.-]|$))/,
  sxi: /^\/src\/(?:app\/(?:sxi-|palm-preview)|palm\/)/,
  ssf: /^\/src\/(?:ssf\/|app\/(?:ssf-|sogou-preview))/,
  xunfei: /^\/src\/(?:app\/xunfei-preview|xunfei\/)/,
}

try {
  for (const entry of ["browser", "system", "native-uri", "web-template", "native-template", "mobile-template"]) {
    const native = entry === "system" || entry === "native-uri" || entry === "native-template"
    const mobile = entry === "mobile-template"
    const page = await browser.newPage(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {})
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
          if (command === "read_skin_file" || command === "plugin:fs|read_file") {
            return (await fetch("/templates/xiaomi-unified-rounded-blur.bds")).arrayBuffer()
          }
        },
      }
      window.openFromSystem = path => listeners.get("opened")({ payload: [path] })
    }, native)
    const fetched = path => requests.has(`/src/${path}.ts`)
    const absent = (...paths) => paths.forEach(path => assert.equal(fetched(path), false, `${path} loaded early (${native ? "client" : "web"})`))
    const noEditingTools = () => absent(
      "animation-inspector", "animation-player", "animation-presets", "app/legacy-animation-inspector",
      "app/sxi-animation-inspector", "app/ssf-animation-picker", "bda-animation-editor",
      "app/animation-drop", "app/legacy-animation-files", "app/canvas-layer-picker", "app/layout-overview",
      "app/style-reference-editor", "app/gesture-recording", "app/atlas-draft", "app/sound-library",
      "app/resource-image-preview", "app/layout-image-replace", "app/layout-image-dialog", "psd-design", "psd-skin-import", "psd-skin-metadata", "slice-picker-canvas",
      "app/exploded-preview", "app/opening-animation", "app/canvas-layers", "app/tile-editing",
      "app/tile-editing-wiring", "app/resource-inspector", "app/resource-wiring", "app/resource-page",
      "app/resource-gallery", "app/style-picker", "app/image-pickers", "app/font-picker", "app/skin-fonts",
      "sounds", "wav", "legacy-animation", "gif-frames",
      "app/source-file-menu", "app/toolbar-icon-inspector",
    )
    const onlyFormats = (...allowed) => {
      for (const [format, pattern] of Object.entries(formatCode)) {
        if (!allowed.includes(format)) assert.deepEqual([...requests].filter(path => pattern.test(path)), [], `${entry}: loaded unrelated ${format} modules`)
      }
    }
    const open = async (file, format) => {
      const replacing = await page.locator(".canvas-wrap:not(.empty)").count()
      await page.locator("#browser-open").setInputFiles(file)
      if (replacing) await page.getByRole("button", { name: "不导出", exact: true }).click()
      await page.waitForFunction(format => document.documentElement.dataset.archiveFormat === format && !document.querySelector("#open").disabled, format, { timeout: 8000 }).catch(async (error) => {
        throw new Error(`打开 ${format} 失败：${await page.locator("#file-operation-dialog").innerText()}\n${errors.join("\n")}`, { cause: error })
      })
    }
    await page.goto(url)
    await page.locator(mobile ? "#mobile-welcome-new" : ".template-card img").first().waitFor()
    if (native) await page.waitForFunction(() => window.checkedStartup)
    absent("app/editor", "skin", "app/ai-panel", "model-settings")
    assert.ok(!requests.has("/src/inspector.css"), "home fetched inspector styles")
    assert.ok(!requests.has("/src/settings.css"), "file home fetched settings styles")
    absent("app/editor", "app/settings-page", "settings", "skin", "app/ai-panel", "model-settings")
    assert.ok(![...requests].some(path => /\.(bds|ssf|sxi|bda)$/.test(path)), "file home fetched a skin archive")
    if (!mobile) {
      await page.locator('#workspace-navigation [data-settings-entry="settings"]').click()
      await page.locator("#settings-workspace").waitFor({ timeout: 5000 })
      await page.locator('[data-settings-panel="appearance"]').waitFor()
      assert.ok(fetched("app/settings-page"), "opening settings should fetch its module")
      assert.ok(requests.has("/src/settings.css"), "opening settings should fetch its styles")
      await page.context().setOffline(true)
      await page.locator("#settings-cancel").click()
      await page.locator("#settings-workspace").waitFor({ state: "hidden" })
      await page.context().setOffline(false)
      absent("app/editor", "app/canvas-interaction", "skin", "app/ai-panel", "model-settings")
    }
    if (entry.endsWith("template")) {
      await openEditorTemplate(page, "xiaomi-unified-rounded-blur")
      assert.deepEqual([...requests].filter(path => /\.(bda|bds|sxi)$/.test(path)), ["/templates/xiaomi-unified-rounded-blur.bds"])
    } else if (native) {
      await page.evaluate(path => window.openFromSystem(path), entry === "native-uri" ? "content://keyskin/test" : "/test.bds")
      await page.waitForFunction(() => document.documentElement.dataset.archiveFormat === "bds" && !document.querySelector("#open").disabled, null, { timeout: 8000 })
    } else await open("public/templates/xiaomi-unified-rounded-blur.bds", "bds")
    absent("bda-editor", "app/ssf-inspector", "app/sxi-inspector", "app/ai-panel", "model-settings", "app/panel-copy", "app/ios26-action")
    absent("app/mobile-export", "app/archive-export", "app/font-bake-export", "app/resource-inventory", "app/system-share", "skin-preflight", "bds-package", "ssf/ssf-convert", "app/ssf-preview")
    onlyFormats()
    noEditingTools()
    absent("preview-animation")
    if (!native) absent("app/source-directory")
    if (entry === "mobile-template" || entry === "web-template") {
      console.log(`  [${entry} initial BDS] total requests: ${requests.size}, /src/ modules: ${[...requests].filter(p => p.startsWith("/src/")).length}`)
    }
    if (mobile) {
      absent("app/workspace-navigation", "app/pinned-toolbar", "app/geometry-preview", "app/mobile-workbench", "app/mobile-direction-pad")
      await page.locator("#mobile-more").tap()
      await page.locator('#mobile-workbench [data-workbench-page="settings"]').tap()
      assert.ok(fetched("app/mobile-workbench"), "opening mobile workbench should fetch its module")
      await page.locator(".mobile-settings-overview").waitFor({ timeout: 5000 })
      await page.context().setOffline(true)
      await page.locator("#settings-save").tap()
      await page.locator("#settings-workspace").waitFor({ state: "hidden" })
      await page.context().setOffline(false)
      absent("app/ai-panel", "model-settings")
    } else {
      absent("app/mobile-studio", "app/mobile-workbench", "app/mobile-direction-pad", "app/mobile-key-preview")
    }
    assert.equal(await page.locator(".raw-files").count(), 0, "source tree was built on keyboard entry")
    if (!mobile) {
      await page.locator('#workspace-navigation [data-workspace-page="source"]').click()
      await page.locator(".raw-files[role=tree]").waitFor({ state: "attached" })
      await page.locator('#workspace-navigation [data-workspace-page="overview"]').click()
      onlyFormats()
    }
    if (entry === "browser") {
      await open(formats.sxi, "sxi")
      assert.ok(fetched("app/sxi-inspector"))
      noEditingTools()
      onlyFormats("sxi")
      absent("app/ssf-inspector", "app/ai-panel", "bda-editor")
      await open(formats.ssf, "ssf")
      for (const path of ["app/ssf-inspector", "app/ssf-documents", "ssf/ssf-scene", "ssf/ssf-motion", "ssf/ssf-labels"]) {
        assert.ok(fetched(path), `SSF project did not load ${path}`)
      }
      onlyFormats("sxi", "ssf")
      noEditingTools()
      absent("bda-editor", "model-settings", "app/ai-panel")
      for (const [format, file] of Object.entries(formats)) {
        requests.clear()
        await page.reload()
        await page.locator(".template-card").first().waitFor()
        await open(file, format)
        const active = format.startsWith("it") ? "xunfei" : format
        onlyFormats(active)
        if (active !== "bdi") assert.ok([...requests].some(path => formatCode[active].test(path)), `missing ${active} modules`)
        noEditingTools()
        if (active !== "sxi" && active !== "bda") absent("preview-animation")
        if (format === "ssf") {
          await page.reload()
          await page.locator(".template-card").first().waitFor()
          await open({ ...file, name: "test.mssf" }, "ssf")
          noEditingTools()
        if (active !== "sxi" && active !== "bda") absent("preview-animation")
        }
        absent("model-settings", "app/ai-panel", "app/archive-export")
      }
      requests.clear()
      await page.reload()
      await page.locator(".template-card").first().waitFor()
      await open("public/templates/xiaomi-unified-rounded-blur.bds", "bds")
      await page.locator('#workspace-navigation [data-workspace-page="animation"]').click()
      await page.locator("#animation-library").waitFor()
      assert.ok(fetched("app/legacy-animation-inspector"), "opening the animation workspace should fetch its editor")
      await page.locator('#workspace-navigation [data-workspace-page="overview"]').click()
      await page.locator(".ui-canvas-layer-status").click()
      await page.getByRole("dialog", { name: "图层", exact: true }).waitFor()
      assert.ok(fetched("app/canvas-layers"), "opening the layer chooser should fetch canvas-layers")
      assert.ok(fetched("app/canvas-layer-picker"), "opening the layer chooser should fetch its code")
      await page.keyboard.press("Escape")
      await page.getByRole("dialog", { name: "图层", exact: true }).waitFor({ state: "hidden" })
      await page.locator(".ui-style-ref-action:visible").first().click()
      await page.locator("#picker-dialog[open]").waitFor()
      assert.ok(fetched("app/style-picker"), "opening the style picker should fetch style-picker")
      assert.ok(fetched("app/image-pickers"), "opening the style picker should fetch image-pickers")
      await page.frameLocator("#picker-frame").locator("#picker-close").click()
      await page.locator("#picker-dialog").waitFor({ state: "hidden" })
      await page.locator('#workspace-navigation [data-workspace-page="resources"]').click()
      await page.locator(".workspace #resource-list-view").waitFor()
      assert.ok(fetched("app/resource-inspector"), "opening resources should fetch resource-inspector")
      assert.ok(fetched("app/resource-wiring"), "opening resources should fetch resource-wiring")
    }
    assert.deepEqual(errors, [], entry + ": " + errors.join("\n"))
    await page.close()
  }
  console.log("PASS lazy loading: web and native templates, file import, source tree, settings, OS open, mobile BDS and seven isolated skin formats")
} finally {
  await browser.close()
  await server.close()
}
