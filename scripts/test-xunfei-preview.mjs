import assert from "node:assert/strict"
import { strToU8, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { encodePng } from "../src/ssf/ssf-png.ts"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const server = await createServer({ logLevel: "error", server: { port: 0, hmr: false } })
await server.listen()
const browser = await chromium.launch()
try {
  for (const [format, folder] of [["it", "config/"], ["itx", ""]]) {
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    const bg = encodePng({ width: 1, height: 1, data: Uint8Array.of(36, 94, 172, 255) })
    const files = {
      [folder + "offset.ini"]: strToU8("[PANEL]\nW=120\nH=60\n"),
      [folder + "image.ini"]: strToU8("[BACKGROUND]\nSRC=res\\key.png\n"),
      [folder + "res/key.png"]: bg,
      "bg.png": encodePng({ width: 1, height: 1, data: Uint8Array.of(255, 10, 10, 255) }),
    }
    const input = page.locator("#browser-open")
    assert.ok((await input.getAttribute("accept")).split(",").includes(`.${format}`))
    await input.setInputFiles({ name: `预览.${format}`, mimeType: "application/octet-stream", buffer: Buffer.from(zipSync(files)) })
    await page.waitForFunction(() => !document.querySelector("#save").disabled && !document.querySelector("#file-operation-dialog").open)
    const result = await page.evaluate(async () => {
      const { preview } = await import("/src/app/canvas-interaction.ts")
      const { appState } = await import("/src/app/state.ts")
      await preview.whenDrawn()
      const canvas = preview.canvas
      const pixel = canvas.getContext("2d").getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
      return [appState.archive.format, preview.panelWidth, preview.panelHeight, [...pixel]]
    })
    assert.deepEqual(result, [format, 120, 60, [36, 94, 172, 255]])
    await page.close()
  }
  console.log("PASS IT and ITX background pixels, panel dimensions and format identity")
} finally {
  await browser.close()
  await server.close()
}
