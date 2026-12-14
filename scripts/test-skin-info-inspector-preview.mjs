import assert from "node:assert/strict"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"
import { encodePng } from "../src/ssf/ssf-png.ts"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41897, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`

try {
  for (const [engine, mobile] of [[chromium, false], [webkit, true]]) {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        hasTouch: mobile,
        reducedMotion: "reduce",
      })
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      await page.goto(url)

      // 1. Skin WITH existing demo.png (xiaomi-unified-rounded-blur)
      await openEditorTemplate(page, "xiaomi-unified-rounded-blur")
      const layouts = page.locator("#preview-layout")
      const openSkinInfo = async () => {
        if (mobile) {
          await page.locator("#mobile-more").tap()
          await page.locator('#mobile-workbench button', { hasText: "画布选项" }).tap()
          await layouts.waitFor()
          await layouts.selectOption({ label: "皮肤信息" })
          const close = page.locator('dialog[open] .ui-dialog-header .ui-icon-button')
          while (await close.count()) {
            await close.last().tap()
            await page.waitForTimeout(50)
          }
          await page.evaluate(async () => {
            const { setMobilePane } = await import("/src/app/mobile-layout.ts")
            setMobilePane("inspector")
          })
        } else {
          await layouts.selectOption({ label: "皮肤信息" })
        }
      }
      await openSkinInfo()

      const previewCard = page.locator("#quick-inspector .ui-skin-preview")
      await previewCard.waitFor()
      const previewImg = previewCard.locator(".ui-skin-preview-stage > img")
      await previewImg.waitFor()
      const imgReady = await previewImg.evaluate(async img => {
        if (!img.complete) await img.decode()
        return { width: img.naturalWidth, height: img.naturalHeight, box: img.getBoundingClientRect().toJSON() }
      })
      assert.ok(imgReady.width > 0 && imgReady.height > 0, "检查器显示皮肤包里的已有预览图")
      // Check the image is fully contained inside the preview stage (not clipped)
      const stageFit = await previewCard.evaluate(card => {
        const stage = card.querySelector(".ui-skin-preview-stage").getBoundingClientRect()
        const img = card.querySelector(".ui-skin-preview-stage > img").getBoundingClientRect()
        return img.width <= stage.width + 1 && img.height <= stage.height + 1 && img.bottom <= stage.bottom + 1
      })
      assert.ok(stageFit, "预览图完整等比显示在预览框内，不裁切")

      const generateBtn = previewCard.locator('[data-action="generate-skin-preview"]')
      const uploadBtn = previewCard.locator('[data-action="upload-skin-preview"]')
      assert.equal(await generateBtn.textContent(), "一键生成预览图")
      assert.equal(await uploadBtn.textContent(), "替换")

      // Default mode after opening template is edit mode: buttons enabled
      assert.equal(await generateBtn.isDisabled(), false, "编辑模式下生成按钮可用")
      assert.equal(await uploadBtn.isDisabled(), false, "编辑模式下替换按钮可用")
      if (mobile) {
        const fieldsTop = await page.locator(".skin-fields").evaluate(node => node.getBoundingClientRect().top)
        const inspectorBottom = await page.locator("#quick-inspector").evaluate(node => node.getBoundingClientRect().bottom)
        assert.ok(fieldsTop < inspectorBottom, "手机检查器首屏仍显示皮肤信息")
      } else {
        // Switch to interactive preview mode: buttons disabled, clicking prompts edit mode
        await page.locator('[data-mode-choice="preview"]').click()
        assert.equal(await generateBtn.isDisabled(), true, "交互预览模式下生成按钮禁用")
        assert.equal(await uploadBtn.isDisabled(), true, "交互预览模式下替换按钮禁用")
        await page.locator('[data-mode-choice="edit"]').click()
        assert.equal(await generateBtn.isDisabled(), false, "切回编辑模式后生成按钮可用")
        assert.equal(await uploadBtn.isDisabled(), false, "切回编辑模式后替换按钮可用")
      }

      // 2. Skin WITHOUT demo.png (official-android-bds): empty state -> one-click generate -> undo -> redo -> upload replace
      await page.reload()
      await openEditorTemplate(page, "official-android-bds")
      await openSkinInfo()
      await previewCard.waitFor()
      await previewCard.locator(".ui-skin-preview-stage > .ui-empty").waitFor()
      assert.equal(await previewImg.count(), 0, "缺图时检查器显示空状态而非图片")
      assert.equal(await uploadBtn.textContent(), "上传")
      await page.getByRole("img", { name: "没有效果预览图" }).waitFor()

      const readState = () => page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        const bytes = appState.archive?.getBytes("demo.png")
        return {
          hasDemo: Boolean(bytes?.length),
          byteLength: bytes?.length ?? 0,
          isPng: Boolean(bytes && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47),
          undoSteps: appState.undoStack.length,
        }
      })
      const beforeGen = await readState()
      assert.equal(beforeGen.hasDemo, false)

      // One-click generate (keyboard Enter on desktop, tap on mobile)
      if (mobile) await generateBtn.tap()
      else {
        await generateBtn.focus()
        await page.keyboard.press("Enter")
      }

      await previewImg.waitFor()
      const generated = await readState()
      assert.equal(generated.hasDemo, true, "一键生成写入 demo.png")
      assert.equal(generated.isPng, true, "生成的是有效 PNG")
      assert.ok(generated.byteLength > 1000, `生成的预览图字节数合理 (${generated.byteLength})`)
      assert.equal(generated.undoSteps, beforeGen.undoSteps + 1, "一键生成记为一步撤销")
      assert.equal(await uploadBtn.textContent(), "替换", "生成后上传按钮切换为替换")

      const generatedDimensions = await previewImg.evaluate(async img => {
        if (!img.complete) await img.decode()
        return { width: img.naturalWidth, height: img.naturalHeight }
      })
      assert.ok(generatedDimensions.width > 100 && generatedDimensions.height > 100, "生成的预览图有真实键盘分辨率")

      // Center canvas also updated to show the generated demo.png
      await page.locator('#atlas-canvas[aria-label="效果预览"]').waitFor()

      if (!mobile) {
        const focusedAction = await page.evaluate(() => document.activeElement?.getAttribute("data-action"))
        assert.equal(focusedAction, "generate-skin-preview", "键盘触发生成后焦点保留在生成按钮")
      }

      // Undo removes demo.png and restores empty state
      await page.locator(mobile ? "#mobile-undo" : "#desktop-undo").click()
      await previewCard.locator(".ui-skin-preview-stage > .ui-empty").waitFor()
      assert.equal((await readState()).hasDemo, false, "撤销移除生成的预览图")
      assert.equal(await uploadBtn.textContent(), "上传")

      // Redo restores generated demo.png
      await page.locator(mobile ? "#mobile-redo" : "#desktop-redo").click()
      await previewImg.waitFor()
      assert.equal((await readState()).hasDemo, true, "重做恢复生成的预览图")

      // Upload replacement PNG via inspector button
      const customPng = encodePng({ width: 4, height: 2, data: new Uint8Array(4 * 2 * 4).fill(255) })
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        mobile ? uploadBtn.tap() : uploadBtn.click(),
      ])
      await chooser.setFiles({ name: "custom.png", mimeType: "image/png", buffer: Buffer.from(customPng) })
      await page.waitForFunction(() => {
        const img = document.querySelector("#quick-inspector .ui-skin-preview-stage > img")
        return Boolean(img && img.complete && img.naturalWidth === 4 && img.naturalHeight === 2)
      })
      assert.equal((await readState()).undoSteps, generated.undoSteps + 1, "上传替换记为一步撤销")

      // 3. SXI (palm-harmony) skin info inspector also displays preview and can generate preview.png
      await page.reload()
      await openEditorTemplate(page, "palm-harmony")
      await openSkinInfo()
      await previewCard.waitFor()
      if (mobile) await generateBtn.tap()
      else await generateBtn.click()
      await previewImg.waitFor()
      const palmDemo = await page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        const bytes = appState.archive?.getBytes("preview.png")
        return Boolean(bytes && bytes.length > 1000 && bytes[0] === 0x89)
      })
      assert.equal(palmDemo, true, "手心皮肤一键生成写入 preview.png")

      assert.deepEqual(errors, [], `不应产生未捕获异常：${errors.join("; ")}`)
      console.log(`${engine.name()} (${mobile ? "mobile" : "desktop"}): 皮肤信息检查器预览图展示、一键生成、替换与撤销重做全部通过`)
    } finally {
      await browser.close()
    }
  }
} finally {
  await server.close()
}
