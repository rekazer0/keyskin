import { readFile } from "node:fs/promises"
import { openEditorTemplate } from "../tests/helpers/open-editor-template.mjs"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41868, strictPort: false, hmr: false } })
await server.listen()
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ bypassCSP: true })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.waitForSelector(".template-card")
  await openEditorTemplate(page, 'official-android-bds')
  await page.waitForFunction(() => !document.querySelector("#open").disabled)
  const share = page.locator("#share-dialog")
  const dialog = page.locator("#file-operation-dialog")
  const close = page.locator("#file-operation-close")
  const log = page.locator("#file-operation-log")
  if (await dialog.isVisible()) await close.click()

  const progressSamples = await page.evaluate(async () => {
    const progress = document.querySelector("#file-operation-progress")
    progress.value = 0
    const { updateFileOperationProgress } = await import("/src/app/file-operations.ts")
    updateFileOperationProgress(80, "测试进度")
    const samples = []
    for (let index = 0; index < 5; index += 1) {
      await new Promise(requestAnimationFrame)
      samples.push(progress.value)
    }
    return samples
  })
  assert.ok(progressSamples[0] > 0 && progressSamples[0] < 100, "progress animates between reported values")
  assert.ok(progressSamples.every((value, index) => index === 0 || value >= progressSamples[index - 1]), "progress moves monotonically")
  await page.evaluate(async () => {
    const { updateFileOperationProgress } = await import("/src/app/file-operations.ts")
    updateFileOperationProgress(100, "测试完成")
  })
  await page.waitForFunction(() => document.querySelector("#file-operation-progress").value === 100)

  // Keep the real archive writer; control when the browser confirms the write.
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      name: "保存反馈.bds",
      createWritable: async () => ({
        write: async (bytes) => { window.writtenSize = bytes.byteLength },
        close: () => new Promise((resolve, reject) => { window.finishWrite = resolve; window.failWrite = reject }),
      }),
    })
  })
  await page.locator("#workspace-export").click()
  await share.locator("#save").click()
  await page.waitForFunction(() => typeof window.finishWrite === "function")
  assert.equal(await dialog.isVisible(), true, "show progress until writable.close resolves")
  await page.waitForFunction(() => document.querySelector("#file-operation-progress").value === 90)
  assert.equal(await page.locator("#file-operation-progress").evaluate((meter) => meter.value), 90)
  assert.equal(await page.locator("#file-operation-detail").textContent(), "正在写入文件…")
  assert.ok(await page.evaluate(() => window.writtenSize > 0))
  await page.evaluate(() => window.finishWrite())
  await page.waitForFunction(() => document.querySelector("#file-operation-dialog").dataset.outcome === "success")
  assert.equal(await share.isVisible(), true, "save completion stays inside the share/export dialog")
  assert.equal(await dialog.isVisible(), true, "save completion shows inline feedback")
  assert.equal(await page.locator("#file-operation-title").textContent(), "保存完成")
  assert.match(await page.locator("#file-operation-result").textContent(), /保存反馈\.bds/)
  assert.equal(await close.textContent(), "完成")
  await page.waitForFunction(() => document.querySelector("#file-operation-progress").value === 100)
  assert.equal(await page.locator("#event-log").textContent(), "保存完成")
  assert.equal(await page.locator("#document-name").textContent(), "保存反馈.bds", "use the name actually chosen in the save picker")
  await close.click()
  await dialog.waitFor({ state: "hidden" })
  assert.equal(await share.isVisible(), true, "dismissing save result returns to the share/export dialog")
  await log.locator("summary").click()
  const savedLog = (await log.locator("[role=log] > div").allTextContents()).join("\n")
  assert.match(savedLog, /T\d{2}:\d{2}:\d{2}\.\d{3}Z \[INFO\] 开始保存/)
  assert.match(savedLog, /格式：BDS → BDS/)
  assert.match(savedLog, /最终皮肤包：\d+ bytes/)
  assert.match(savedLog, /正在提交（close）[\s\S]*浏览器已确认写入[\s\S]*保存完成 · \d+ ms/)

  // Verify Save As success and failure feedback inside the same export dialog.
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      name: "另存反馈.bds",
      createWritable: async () => ({
        write: async () => {},
        close: async () => {},
      }),
    })
  })
  await share.locator("#share-export").click()
  await page.waitForFunction(() => document.querySelector("#file-operation-dialog").dataset.outcome === "success")
  assert.equal(await share.isVisible(), true)
  assert.equal(await dialog.isVisible(), true)
  assert.equal(await page.locator("#file-operation-title").textContent(), "另存为完成")
  assert.match(await page.locator("#file-operation-result").textContent(), /另存反馈\.bds/)
  assert.equal(await close.textContent(), "完成")
  await close.click()
  await dialog.waitFor({ state: "hidden" })

  for (const [buttonSelector, actionLabel] of [["#save", "保存"], ["#share-export", "另存为"]]) {
    await page.evaluate(() => {
      window.showSaveFilePicker = async () => ({
        name: "失败.bds",
        createWritable: async () => ({
          write: async () => {},
          close: async () => { throw new Error("写入权限不足") },
        }),
      })
    })
    await share.locator(buttonSelector).click()
    await page.waitForFunction(() => document.querySelector("#file-operation-dialog").dataset.outcome === "error")
    assert.equal(await share.isVisible(), true, `${actionLabel} failure stays inside the export dialog`)
    assert.equal(await dialog.isVisible(), true, `${actionLabel} failure shows inline feedback`)
    assert.equal(await page.locator("#file-operation-title").textContent(), `${actionLabel}未完成`)
    assert.match(await page.locator("#file-operation-result").textContent(), /写入权限不足/)
    assert.equal(await close.textContent(), "关闭", "error button resets from 完成 back to 关闭")
    assert.equal(await log.evaluate(el => el.open), true, `${actionLabel} failure expands the log`)
    await close.click()
    await dialog.waitFor({ state: "hidden" })
  }
  await page.keyboard.press("Escape")
  await share.waitFor({ state: "hidden" })

  for (const outcome of ["cancel", "error"]) {
    await page.evaluate(async (outcome) => {
      window.showSaveFilePicker = async () => {
        if (outcome === "cancel") throw new DOMException("已取消", "AbortError")
        return { name: "失败.bds", createWritable: async () => ({
          write: async () => {}, close: async () => { throw new Error("磁盘已满 access_token=fake-secret", { cause: new DOMException("No space left on device", "QuotaExceededError") }) },
        }) }
      }
      const { runFileOperation } = await import("/src/app/file-operations.ts")
      const { saveArchive } = await import("/src/app/archive-io.ts")
      await runFileOperation("导出", () => saveArchive(true, "bds"))
    }, outcome)
    if (outcome === "error") {
      assert.equal(await dialog.getAttribute("data-outcome"), "error")
      assert.equal(await dialog.isVisible(), true, "write failure stays visible")
      assert.equal(await log.evaluate(el => el.open), true, "failure expands the developer log")
      const failedLog = await log.textContent()
      assert.match(failedLog, /\[ERROR\] Error: 磁盘已满 access_token=\[credential\]\n\s+at /)
      assert.match(failedLog, /Caused by: QuotaExceededError: No space left on device/)
      assert.doesNotMatch(failedLog, /开始保存/, "each new operation resets the log")
      const download = page.waitForEvent("download")
      await dialog.locator(".ui-dialog-footer").getByRole("button", { name: "导出日志", exact: true }).click()
      const exported = await download
      assert.match(exported.suggestedFilename(), /^keyskin-operation-.*\.txt$/)
      const text = await readFile(await exported.path(), "utf8")
      assert.match(text, /\[ERROR\] Error: 磁盘已满/)
      assert.match(text, /Caused by: QuotaExceededError: No space left on device/)
      assert.doesNotMatch(text, /fake-secret/)
      assert.equal(await dialog.getAttribute("data-outcome"), "error", "exporting the log must not change the operation result")
      await close.click()
    }
    await dialog.waitFor({ state: "hidden" })
    assert.match(await page.locator("#event-log").textContent(), outcome === "cancel" ? /已取消/ : /磁盘已满/)
  }

  for (const action of ["保存", "另存为", "导出", "导出日志", "下载文件", "下载图片", "下载按键音效"]) {
    for (const progress of [false, true]) {
      await page.evaluate(async ({ action, progress }) => {
        const { runFileOperation, showFileOperationProgress } = await import("/src/app/file-operations.ts")
        await runFileOperation(action, () => { if (progress) showFileOperationProgress(); return true })
      }, { action, progress })
      if (["保存", "另存为", "导出"].includes(action)) {
        assert.equal(await dialog.isVisible(), true, `${action} keeps its completion dialog`)
        assert.equal(await page.locator("#file-operation-title").textContent(), `${action}完成`)
        await page.waitForFunction(() => document.querySelector("#file-operation-progress").value === 100)
        assert.equal(await page.locator("#file-operation-result").isVisible(), false, 'a new operation clears the previous path')
        await close.click()
      }
      await dialog.waitFor({ state: "hidden" })
      assert.equal(await page.locator("#event-log").textContent(), `${action}完成`, `${action} with progress=${progress}`)
    }
  }
  console.log("PASS: save, Save As and export retain inline success/failure feedback and logs")
} finally {
  await browser?.close()
  await server.close()
}
