import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { strToU8, unzipSync, zipSync } from "fflate"
import { chromium } from "playwright"
import { createServer } from "vite"
import { ssfFixture } from "../tests/helpers/ssf-fixture.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const gif = fileURLToPath(new URL("../tests/fixtures/animation-media/two-colors.gif", import.meta.url))
const skin = zipSync({
  ...unzipSync(ssfFixture()),
  "op.ini": strToU8("[OpInfo]\npop_start_item=StartItem1\n[StartItem1]\npic_path=opening.gif\ntime_status=status1\n"),
  "default/res/opening.gif": readFileSync(gif),
})
const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false } })
await server.listen()
try {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => localStorage.setItem("onboarding-tour-v1", "done"))
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    await dismissStartupDisclaimer(page)
    await page.locator("#browser-open").setInputFiles({ name: "opening.ssf", mimeType: "application/octet-stream", buffer: Buffer.from(skin) })
    await page.waitForSelector(".canvas-wrap:not(.empty)")
    await page.waitForFunction(() => !document.querySelector("#open").disabled &&
      (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled))
    const fileOperationClose = page.locator("#file-operation-dialog[open] #file-operation-close")
    if (await fileOperationClose.isVisible()) await fileOperationClose.click()

    const config = () => page.evaluate(async () => {
      const { ssfDocument, ssfPackage } = await import("/src/app/ssf-documents.ts")
      const op = ssfDocument("op.ini")
      return [op.get("OpInfo", "pop_start_item"), op.get("StartItem1", "pic_path"), ssfPackage().files.has("default/res/two-colors.gif")]
    })
    const picker = page.locator("#preview-layout")
    await picker.selectOption({ label: "开场动画" })
    const editor = page.locator("#quick-inspector [data-opening-settings]")
    await editor.waitFor()
    assert.equal(await page.getByRole("dialog", { name: "开场动画", exact: true }).count(), 0)
    const enabled = editor.getByRole("switch", { name: "启用开场动画" })
    const play = editor.getByRole("button", { name: "在键盘上播放" })
    await enabled.uncheck()
    assert.deepEqual(await config(), [undefined, "opening.gif", false])
    assert.equal(await play.isDisabled(), true)

    const chosen = page.waitForEvent("filechooser")
    await editor.getByRole("button", { name: "更换动画文件" }).click()
    await (await chosen).setFiles(gif)
    await editor.getByText("two-colors.gif", { exact: true }).waitFor()
    assert.deepEqual(await config(), [undefined, "two-colors.gif", true])
    await page.evaluate(async () => (await import("/src/app/edit-history.ts")).undo())
    await editor.getByText("opening.gif", { exact: true }).waitFor()
    assert.deepEqual(await config(), [undefined, "opening.gif", false])
    await page.evaluate(async () => (await import("/src/app/edit-history.ts")).redo())
    await editor.getByText("two-colors.gif", { exact: true }).waitFor()

    const setMode = value => page.evaluate(async (mode) => {
      const { selectChoice } = await import("/src/app/mobile-layout.ts")
      await selectChoice(document.querySelector("#mode"), mode)
    }, value)
    await setMode("preview")
    assert.equal(await picker.locator('option[value="opening-animation"]').count(), 0)
    assert.equal(await enabled.isDisabled(), true)
    await setMode("edit")
    await picker.selectOption({ label: "开场动画" })
    assert.equal(await enabled.isChecked(), false)
    await enabled.check()
    assert.deepEqual(await config(), ["StartItem1", "two-colors.gif", true])
    assert.deepEqual(await page.evaluate(async () => {
      const { appState } = await import("/src/app/state.ts")
      const { SkinArchive } = await import("/src/skin.ts")
      const archive = SkinArchive.open(await appState.archive.toBytesAsync("ssf"), "ssf")
      return [archive.readIni("op.ini").get("StartItem1", "pic_path"), archive.hasFile("default/res/two-colors.gif")]
    }), ["two-colors.gif", true])
    await play.click()
    assert.equal(await editor.isVisible(), true)
    await page.waitForFunction(async () => Boolean((await import("/src/app/canvas-interaction.ts")).preview.openingSprites?.length))

    await page.setViewportSize({ width: 390, height: 844 })
    await picker.selectOption({ label: "开场动画" })
    assert.equal(await enabled.isChecked(), true)
    await enabled.uncheck()
    assert.deepEqual(await config(), [undefined, "two-colors.gif", true])
    assert.deepEqual(errors, [])
    console.log("搜狗开场动画的开关、素材更换、撤销重做和键盘播放通过")
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
