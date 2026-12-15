import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { SkinArchive } from "../src/skin.ts"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41928, strictPort: false, hmr: false } })
await server.listen()

async function check(engine, viewport, template, format) {
  const browser = await engine.launch()
  const errors = []
  try {
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true, acceptDownloads: true })
    page.setDefaultTimeout(12000)
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem("keyskin-disclaimer-shown", "1")
      localStorage.setItem("onboarding-tour-v1", "done")
      window.showSaveFilePicker = undefined
    })
    if (format === "bda") await page.addInitScript(() => {
      localStorage.setItem("source-directory-enabled", "false")
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        invoke: async command => {
          if (["take_opened_files", "model_oauth_accounts", "plugin:window|get_all_windows"].includes(command)) return []
          if (command === "plugin:window|scale_factor") return 1
          return null
        },
      }
    })
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
    const portrait = viewport.width < viewport.height
    const checkKeyboard = async field => {
      const height = portrait ? Math.round(viewport.height / 2) : 200
      const overlap = pixels => page.evaluate(pixels => {
        document.documentElement.dispatchEvent(new CustomEvent("android-ime-overlap", { detail: pixels }))
      }, pixels)
      await field.evaluate(node => node.closest("dialog")?.getAnimations().map(animation => animation.finish()))
      await overlap(viewport.height - height)
      await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true")
      const box = await field.boundingBox()
      assert.ok(box.y >= 0 && box.y + box.height <= height, `${field} ${JSON.stringify(box)} outside ${height}px`)
      await overlap(0)
      await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "false")
    }
    const newName = page.locator("#mobile-new-name")
    if (portrait) {
      await page.locator("#mobile-welcome-new").tap()
      await newName.fill("取消的名字")
      await checkKeyboard(newName)
      await page.locator('#new-project-dialog button[value="cancel"]').tap()
      await page.locator("#new-project-dialog").waitFor({ state: "hidden" })
      await page.locator("#mobile-welcome-new").tap()
      assert.equal(await newName.inputValue(), "")
    }
    await newName.fill("  春日.1.bds  ")
    await newName.press("Enter")
    await page.locator(`#new-project-form [data-template="${template}"]`).tap()
    if (portrait) await page.locator('#new-project-dialog button[value="create"]').tap()
    await page.waitForFunction(() => document.documentElement.dataset.mobilePage === "edit" && !document.querySelector("#file-operation-dialog").open)
    const title = page.locator("#mobile-route-title")
    const input = page.locator(".mobile-route-copy input")
    const verify = async name => {
      await page.waitForFunction(name => document.querySelector("#mobile-route-title").textContent === name, name)
      assert.equal(await page.locator("#document-name").textContent(), `${name}.${format}`)
      const names = await page.evaluate(async () => {
        const { archive } = (await import("/src/app/state.ts")).appState
        if (archive.format === "sxi") return ["skin.json", "info.json"].filter(path => archive.hasFile(path)).map(path => {
          const doc = JSON.parse(archive.getText(path))
          return (doc.info ?? doc).name
        })
        return archive.names().filter(path => /^(?:(?:light|dark)\/skin\/)?Info\.txt$/.test(path))
          .map(path => archive.readIni(path).get("", "Name"))
      })
      assert.ok(names.length && names.every(value => value === name), JSON.stringify(names))
    }
    await verify("春日.1")
    await title.tap()
    assert.equal(await input.inputValue(), "春日.1")
    assert.ok(await input.evaluate(node => node === document.activeElement && node.getBoundingClientRect().right <= document.querySelector("#mobile-undo").getBoundingClientRect().left))
    await input.fill("取消改名")
    await input.press("Escape")
    await verify("春日.1")
    await title.tap()
    await input.fill("  夏日.bdi ")
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true })
    assert.ok(await input.isVisible())
    await input.press("Enter")
    await verify("夏日")
    await page.locator("#mobile-undo").tap()
    await verify("春日.1")
    await page.locator("#mobile-redo").tap()
    await verify("夏日")
    await title.tap()
    await input.fill("  ")
    await input.press("Enter")
    await verify("夏日")
    await page.locator("#mobile-more").tap()
    await page.locator("#mobile-workbench-export").tap()
    const share = page.locator("#share-dialog")
    const shareName = share.getByRole("textbox", { name: "皮肤名称" })
    await shareName.waitFor()
    assert.equal(await shareName.inputValue(), "夏日")
    await shareName.focus()
    await checkKeyboard(shareName)
    await shareName.fill("保留原名")
    await shareName.press("Escape")
    assert.equal(await shareName.inputValue(), "夏日")
    await shareName.fill("秋日.2.bds")
    if (format === "bds") {
      const pending = page.waitForEvent("download")
      await share.locator("#share-export").tap()
      const download = share.locator('#file-operation-dialog[open] button', { hasText: /^下载$/ })
      if (await Promise.race([pending.then(() => false), download.waitFor().then(() => true)])) await download.tap()
      const file = await pending
      assert.equal(file.suggestedFilename(), "秋日.2.bds")
      assert.equal(SkinArchive.open(readFileSync(await file.path()), "bds").infoField("Name"), "秋日.2")
    } else {
      await share.locator('label:has(input[value="bds"])').tap()
      await page.waitForFunction(() => document.querySelector("#share-export-name").textContent === "秋日.2.bds")
    }
    await verify("秋日.2")
    if (format === "bda") {
      await page.reload()
      const card = page.locator("#welcome-recent-grid .recent-card").first()
      await card.waitFor()
      assert.equal(await card.locator(".template-name").textContent(), "秋日.2")
      await card.tap()
      await verify("秋日.2")
    }
    assert.deepEqual(errors, [])
    console.log(engine.name(), format, viewport, "passed")
  } catch (error) {
    console.error(engine.name(), format, errors)
    throw error
  } finally {
    await browser.close()
  }
}

try {
  await check(chromium, { width: 320, height: 568 }, "official-android-bds", "bds")
  await check(webkit, { width: 393, height: 852 }, "default-android", "bda")
  await check(chromium, { width: 844, height: 390 }, "palm-harmony", "sxi")
} finally {
  await server.close()
}
