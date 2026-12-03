import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { encodePng } from "../src/ssf/ssf-png.ts"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41917, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const bytes = [...bdsFixture()]
const artwork = [...encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) })]
const fontBytes = [...readFileSync(new URL("../public/fonts/inter-latin.woff2", import.meta.url))]
try {
  for (const [engine, platform] of [[chromium], [webkit], [webkit, "Macintosh"], [chromium, "Windows"]]) {
    const native = Boolean(platform)
    const positionScale = platform === "Windows" ? 2 : 1
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 }, deviceScaleFactor: native ? 2 : 1,
        userAgent: platform,
      })
      await page.addInitScript(({ bytes, artwork, native }) => {
        localStorage.setItem("keyskin-disclaimer-shown", "1")
        localStorage.setItem("onboarding-tour-v1", "done")
        localStorage.setItem("source-directory-enabled", "false")
        if (!native) return
        const callbacks = new Map()
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          transformCallback(callback) {
            const id = callbacks.size + 1
            callbacks.set(id, callback)
            return id
          },
          invoke: async (command, args) => {
            if (command === "plugin:window|scale_factor") return 2
            if (command === "take_opened_files") return ["/test/current.bds"]
            if (command === "skin_file_size") return bytes.length
            if (command === "read_file" && args.path.endsWith(".png")) return Uint8Array.from(artwork).buffer
            if (command === "read_skin_file" || command === "read_file") return Uint8Array.from(bytes).buffer
            if (command === "plugin:event|listen" && args.event.startsWith("tauri://drag-")) {
              window.nativeDrag ??= {}
              window.nativeDrag[args.event.slice("tauri://drag-".length)] = payload => callbacks.get(args.handler)({ payload })
            }
            return null
          },
        }
      }, { bytes, artwork, native })
      await page.goto(url)
      if (!native) await page.locator("#browser-open").setInputFiles({
        name: "current.bds", mimeType: "application/octet-stream", buffer: Buffer.from(bytes),
      })
      await page.waitForFunction(async () => {
        const { appState } = await import("/src/app/state.ts")
        return appState.currentPath.endsWith("current.bds") && !appState.fileOperationRunning
      })
      await page.getByRole("button", { name: "编辑模式", exact: true }).click()
      if (native) {
        await page.waitForFunction(() => window.nativeDrag?.leave)
        await page.locator("#device").selectOption("canvas-checkerboard", { force: true })
        await page.evaluate(async () => (await import("/src/app/navigation.ts")).selectFile("light/port/py_26.ini"))
        await page.waitForFunction(async () => (await import("/src/app/canvas-interaction.ts")).preview.keys.some(key => key.section === "KEY2"))
        const positions = await page.evaluate(async () => {
          const { preview } = await import("/src/app/canvas-interaction.ts")
          const box = preview.canvas.getBoundingClientRect()
          return ["KEY1", "KEY2"].map(section => {
            const { x, y, width, height } = preview.keys.find(key => key.section === section).rect
            return { x: box.left + (x + width / 2) * box.width / preview.panelWidth,
              y: box.top + (y + height / 2) * box.height / preview.surfaceHeight }
          })
        })
        const drag = (type, point) => page.evaluate(({ type, point, positionScale }) => {
          window.nativeDrag[type]({ paths: ["/test/key.png"], position: {
            x: Math.round(point.x * positionScale), y: Math.round(point.y * positionScale),
          } })
        }, { type, point, positionScale })
        const ghost = page.locator(".ui-canvas-layer-overlay[data-drop]")
        const previewAt = point => page.waitForFunction(x => {
          const ghost = document.querySelector(".ui-canvas-layer-overlay[data-drop]")
          if (!ghost || ghost.getContext("2d").getImageData(0, 0, 1, 1).data[3] !== 255) return false
          const box = ghost.getBoundingClientRect()
          return Math.abs(box.left + box.width / 2 - x) < 2
        }, point.x, { timeout: 5000 })
        await drag("enter", positions[0])
        await previewAt(positions[0])
        await drag("over", positions[1])
        await previewAt(positions[1])
        await drag("drop", positions[1])
        await ghost.waitFor({ state: "detached" })
        await page.waitForFunction(async () => {
          const { layoutDocument } = (await import("/src/app/state.ts")).appState
          return Number(layoutDocument.get("KEY2", "BACK_STYLE")) > 2
        }, undefined, { timeout: 5000 })
        const firstStyle = await page.evaluate(async () => (await import("/src/app/state.ts")).appState.layoutDocument.get("KEY1", "BACK_STYLE"))
        assert.equal(firstStyle, "2", "dropping on the second key leaves the first key unchanged")
        await page.locator("#desktop-undo").click()
        await page.waitForFunction(async () => (await import("/src/app/state.ts")).appState.layoutDocument.get("KEY2", "BACK_STYLE") === "2")
        console.log(`${platform} (2×): image hover and drop target the correct key`)
      }
      await page.locator('[data-workspace-page="resources"]').click()
      await page.locator('[data-resource-page="image"]').click()
      const drop = () => page.locator("#resource-gallery .ui-image-card").first().evaluate((target, { bytes, native, positionScale }) => {
        if (native) {
          const { x, y, width, height } = target.getBoundingClientRect()
          window.nativeDrag.drop({ paths: ["/test/dropped.BDS"], position: { x: (x + width / 2) * positionScale, y: (y + height / 2) * positionScale } })
        } else {
          const dataTransfer = new DataTransfer()
          dataTransfer.items.add(new File([Uint8Array.from(bytes)], "dropped.BDS"))
          target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }))
        }
      }, { bytes, native, positionScale })
      const confirmation = page.getByRole("dialog").filter({ hasText: "是否导出当前皮肤？" })
      await drop()
      await confirmation.getByRole("button", { name: "取消", exact: true }).click()
      assert.ok(await page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        return appState.currentPath.endsWith("current.bds")
      }), "cancelling leaves the current skin open")
      await confirmation.waitFor({ state: "hidden" })
      if (!native) {
        const image = page.locator("#resource-gallery .ui-image-card").first()
        const png = await image.evaluate(async target => {
          const { appState } = await import("/src/app/state.ts")
          return [...appState.archive.getBytes(target.dataset.path)]
        })
        const dropResource = (target, name, bytes) => target.evaluate((el, { name, bytes }) => {
          const dataTransfer = new DataTransfer()
          dataTransfer.items.add(new File([Uint8Array.from(bytes)], name))
          el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }))
        }, { name, bytes })
        await dropResource(image, "dropped-font.TTF", fontBytes)
        const font = page.locator('#resource-catalog [data-catalog-id$="/dropped-font.ttf"]')
        await font.waitFor()
        await dropResource(font, "dropped-image.png", png)
        await page.locator('.ui-image-card[data-path$="/dropped-image.png"]').waitFor()
      }
      await drop()
      await confirmation.getByRole("button", { name: "不导出", exact: true }).click()
      await page.waitForFunction(async () => {
        const { appState } = await import("/src/app/state.ts")
        return appState.currentPath.endsWith("dropped.BDS") && !appState.fileOperationRunning
      })
      console.log(`${engine.name()} (${native ? "Tauri drop bridge" : "browser"}): skin dropped on resource gallery opens as a document`)
    } finally { await browser.close() }
  }
} finally { await server.close() }
