import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const files = unzipSync(bdsFixture())
const gif = readFileSync(new URL("../tests/fixtures/animation-media/two-colors.gif", import.meta.url))
files["light/res/opening.gif"] = gif
files["light/res/anim.ini"] = strToU8(strFromU8(files["light/res/anim.ini"]) + "\n[ANIM2]\nANIM_PATH=opening.gif\n")
files["light/res/default.css"] = strToU8(strFromU8(files["light/res/default.css"]) + "\n[STYLE20]\nSHOW_ANIM=2\n")
for (const [path, section] of [["gen.ini", "PANEL"], ["cand1.cnd", "CAND"]]) {
  const file = `light/port/${path}`
  files[file] = strToU8(strFromU8(files[file]).replace(`[${section}]\n`, `[${section}]\nANIM_STYLE=20\n`))
}
files["light/port/py_9.ini"] = files["light/port/py_26.ini"]

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false } })
await server.listen()
try {
  for (const engine of [chromium, webkit]) {
    const mobile = engine === webkit
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1024, height: 900 },
        hasTouch: mobile,
        reducedMotion: mobile ? "reduce" : "no-preference",
      })
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
      await dismissStartupDisclaimer(page)
      const path = process.argv[2]
      await page.locator("#browser-open").setInputFiles(path ?? {
        name: "opening.bds", mimeType: "application/octet-stream", buffer: Buffer.from(zipSync(files)),
      })
      await page.waitForFunction(() => !document.querySelector("#open").disabled &&
        (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled))
      const close = page.locator("#file-operation-dialog[open] #file-operation-close")
      if (await close.isVisible()) await close.click()

      const picker = page.locator("#preview-layout")
      const options = await picker.locator("option").allTextContents()
      assert.equal(options[options.indexOf("皮肤信息") + 1], "开场动画")
      const state = () => page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        return [appState.layoutPath, appState.archive.revision, appState.undoStack.length]
      })
      const initial = await state()
      await page.evaluate(async () => {
        const { preview, toolbarPreview } = await import("/src/app/canvas-interaction.ts")
        window.openingSurfaces = [preview, toolbarPreview]
        await Promise.all(window.openingSurfaces.map(surface => surface.whenDrawn()))
      })
      const sample = () => page.evaluate(() => window.openingSurfaces.map(({ canvas }) =>
        [...canvas.getContext("2d").getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data]))
      const baselines = await sample()
      for (let replay = 0; replay < 2; replay++) {
        if (mobile) {
          await page.locator("#mobile-project-toggle").tap()
          assert.equal(await page.locator(".skin-card + [data-opening-animation]").isVisible(), true)
          await page.getByRole("button", { name: "开场动画" }).tap()
          await page.locator("#mobile-project-dialog").waitFor({ state: "hidden" })
        } else {
          if (!replay) await picker.selectOption({ label: "皮肤信息" })
          await picker.selectOption({ label: "开场动画" })
          assert.equal(await picker.inputValue(), initial[0])
        }
        await page.waitForFunction(() => window.openingSurfaces.every(surface => surface.openingSprites?.length))
        const differs = await page.evaluate(async ({ baselines, path }) => {
          const surfaces = window.openingSurfaces
          await Promise.all(surfaces.map(surface => surface.whenDrawn()))
          return surfaces.every(({ canvas }, index) => {
            const pixel = canvas.getContext("2d").getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data
            if (path) return pixel.some((value, channel) => Math.abs(value - baselines[index][channel]) > 2)
            return pixel[0] > pixel[2] + 80
          })
        }, { baselines, path })
        assert.ok(differs, "both frames are painted over their preview surfaces")
        await page.evaluate(() => {
          window.firstOpeningFrames = window.openingSurfaces.map(surface => surface.openingSprites[0].visual)
        })
        await page.waitForFunction(() => window.openingSurfaces.every((surface, index) =>
          surface.openingSprites?.[0].visual !== undefined && surface.openingSprites[0].visual !== window.firstOpeningFrames[index]))
        await page.waitForFunction(async () => {
          const { appState } = await import("/src/app/state.ts")
          return !appState.openingAnimation && window.openingSurfaces.every(surface => !surface.openingSprites)
        })
        await page.waitForFunction(baselines => window.openingSurfaces.every(({ canvas }, index) =>
          canvas.getContext("2d").getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data
            .every((value, channel) => value === baselines[index][channel])), baselines)
        assert.deepEqual(await state(), initial)
      }
      if (!mobile) {
        await picker.selectOption({ label: "开场动画" })
        await page.waitForFunction(() => window.openingSurfaces.every(surface => surface.openingSprites?.length))
        const next = await picker.locator('option[value$="/py_26.ini"]').getAttribute("value")
        assert.notEqual(next, initial[0])
        await picker.selectOption(next)
        assert.equal((await state())[0], next)
        assert.equal(await page.evaluate(() => window.openingSurfaces.some(surface => surface.openingSprites)), false)
      }
      assert.deepEqual(errors, [])
      console.log(`${engine.name()}: 开场动画入口、同步绘制、重播及还原通过`)
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
