import assert from "node:assert/strict"
import { chromium } from "playwright"
import { createServer } from "vite"

const server = await createServer({
  logLevel: "error",
  server: { host: "127.0.0.1", port: 41921, strictPort: false, hmr: false },
})
await server.listen()
const browser = await chromium.launch()

function createSharedIndexBackend() {
  let entries = []
  let retentionLimit = null
  const indexPath = "/tmp/keyskin-shared/project-index.json"

  const trim = (limit) => {
    if (limit > 0 && entries.length > limit) entries = entries.slice(0, limit)
  }

  const snapshot = () => ({
    entries: entries.map((item) => ({ ...item })),
    retentionLimit,
    path: indexPath,
  })

  return {
    indexPath,
    handle(command, args = {}) {
      if (command === "load_project_index") {
        if (retentionLimit === null && typeof args.legacyLimit === "number") {
          retentionLimit = args.legacyLimit
        }
        if (Array.isArray(args.legacyEntries)) {
          for (const candidate of args.legacyEntries) {
            if (!candidate?.path || !candidate?.name) continue
            const existing = entries.find((item) => item.path === candidate.path)
            if (existing) {
              if (candidate.at > existing.at) {
                existing.at = candidate.at
                existing.name = candidate.name
                if (candidate.projectName) existing.projectName = candidate.projectName
                if (candidate.source) existing.source = candidate.source
              } else {
                if (!existing.source && candidate.source) existing.source = candidate.source
                if (!existing.projectName && candidate.projectName) existing.projectName = candidate.projectName
              }
            } else {
              entries.push({ ...candidate })
            }
          }
          entries.sort((a, b) => b.at - a.at)
          trim(retentionLimit ?? args.legacyLimit ?? 27)
        }
        return snapshot()
      }
      if (command === "upsert_project_index_entry") {
        const entry = { ...args.entry }
        const previous = entries.find((item) => item.path === entry.path)
        if (!entry.projectName && !args.replacedPath && entry.path.startsWith("template:")) {
          entry.projectName = previous?.projectName
        }
        if (!entry.source) entry.source = previous?.source
        if (entry.projectName) entry.name = entry.projectName
        entries = [entry, ...entries.filter((item) => item.path !== entry.path && item.path !== args.replacedPath)]
        if (retentionLimit === null && typeof args.limit === "number") retentionLimit = args.limit
        trim(args.limit ?? retentionLimit ?? 27)
        return snapshot()
      }
      if (command === "remove_project_index_entries") {
        const removeSet = new Set(args.paths || [])
        entries = entries.filter((item) => !removeSet.has(item.path))
        return snapshot()
      }
      if (command === "clear_project_index") {
        entries = []
        return snapshot()
      }
      if (command === "trim_project_index") {
        retentionLimit = args.limit
        trim(args.limit)
        return snapshot()
      }
      return undefined
    },
  }
}

async function openInstance(url, backend, legacyRecent) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  const errors = []
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message))
  await page.exposeFunction("sharedProjectIndex", (command, args) => backend.handle(command, args))
  await page.addInitScript((legacy) => {
    localStorage.setItem("keyskin-disclaimer-shown", "1")
    localStorage.setItem("onboarding-tour-v1", "done")
    localStorage.setItem("source-directory-enabled", "false")
    if (legacy) localStorage.setItem("recent-files", JSON.stringify(legacy))
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command, args = {}) => {
        if ([
          "load_project_index",
          "upsert_project_index_entry",
          "remove_project_index_entries",
          "clear_project_index",
          "trim_project_index",
        ].includes(command)) {
          return window.sharedProjectIndex(command, args)
        }
        if (["take_opened_files", "model_oauth_accounts", "plugin:window|get_all_windows"].includes(command)) return []
        if (command === "window_material_kind") return "none"
        if (command === "plugin:window|scale_factor") return 1
        if (command === "skin_file_stamp") return [1024, 1]
        if (command === "skin_file_size") return 1024
        if (command === "delete_skin_files") return args.skins.map(() => null)
        return null
      },
    }
  }, legacyRecent)
  await page.goto(url)
  await page.waitForSelector("#welcome-recent-grid")
  return { context, page, errors }
}

try {
  const url = `http://127.0.0.1:${server.httpServer.address().port}/`
  const backend = createSharedIndexBackend()

  // Instance A starts with legacy localStorage entries and migrates them to the unified index.
  const instanceA = await openInstance(url, backend, [
    { path: "/skins/release-a.bds", name: "正式版皮肤A.bds", at: 200, source: "/src/a" },
    { path: "/skins/shared.bds", name: "共享皮肤-旧.bds", at: 100, source: "/src/shared" },
  ])
  await instanceA.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 2)
  assert.equal(await instanceA.page.evaluate(() => localStorage.getItem("recent-files")), null, "migrated legacy localStorage is removed")
  assert.equal(await instanceA.page.evaluate(() => localStorage.getItem("recent-files-migrated")), "1")

  // Instance B has completely isolated localStorage with its own legacy entries; both merge into the unified index.
  const instanceB = await openInstance(url, backend, [
    { path: "/skins/dev-b.bds", name: "开发版皮肤B.bds", at: 300 },
    { path: "/skins/shared.bds", name: "共享皮肤-新.bds", at: 250 },
  ])
  await instanceB.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 3)
  assert.deepEqual(
    await instanceB.page.locator("#welcome-recent-grid .recent-card").evaluateAll((nodes) => nodes.map((n) => n.dataset.recent)),
    ["/skins/dev-b.bds", "/skins/shared.bds", "/skins/release-a.bds"],
  )
  assert.equal(await instanceB.page.evaluate(() => localStorage.getItem("recent-files")), null)

  // Instance A refreshes on window focus and sees Instance B's entries without relying on localStorage.
  await instanceA.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await instanceA.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 3)
  assert.deepEqual(
    await instanceA.page.locator("#welcome-recent-grid .recent-card").evaluateAll((nodes) => nodes.map((n) => n.dataset.recent)),
    ["/skins/dev-b.bds", "/skins/shared.bds", "/skins/release-a.bds"],
  )

  // Recording a new skin in Instance A updates the unified index (not localStorage) and syncs to Instance B.
  await instanceA.page.evaluate(async () => {
    const { recordRecentFile, waitForProjectIndex } = await import("/src/app/recent-files.ts")
    recordRecentFile("/skins/from-a.bds", "来自实例A.bds", "/src/from-a")
    await waitForProjectIndex()
  })
  assert.equal(await instanceA.page.evaluate(() => localStorage.getItem("recent-files")), null, "native writes do not fall back to localStorage")
  await instanceB.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await instanceB.page.waitForFunction(() => document.querySelector("#welcome-recent-grid .recent-card")?.dataset.recent === "/skins/from-a.bds")
  assert.equal(await instanceB.page.locator("#welcome-recent-grid .recent-card").count(), 4)

  // File settings displays the unified project index path and propagates retention limit across instances.
  await instanceA.page.locator('[data-settings-entry="settings"]').first().click()
  await instanceA.page.locator("#settings-tab-files").click()
  assert.equal(await instanceA.page.locator("#project-index-footnote").isVisible(), true)
  assert.equal(await instanceA.page.locator("#project-index-path").textContent(), backend.indexPath)
  await instanceA.page.locator("#recent-history-limit").fill("2")
  await instanceA.page.locator("#settings-save").click()
  await instanceA.page.locator("#settings-workspace").waitFor({ state: "hidden" })
  await instanceA.page.evaluate(async () => (await import("/src/app/recent-files.ts")).waitForProjectIndex())
  await instanceA.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 2)

  await instanceB.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await instanceB.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 2)
  assert.equal(await instanceB.page.locator("#recent-history-limit").inputValue(), "2")

  // Clearing in Instance B clears the unified index for Instance A too.
  await instanceB.page.locator("#recent-clear").click()
  await instanceB.page.evaluate(async () => (await import("/src/app/recent-files.ts")).waitForProjectIndex())
  await instanceB.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 0)
  await instanceA.page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await instanceA.page.waitForFunction(() => document.querySelectorAll("#welcome-recent-grid .recent-card").length === 0)

  assert.deepEqual(instanceA.errors, [])
  assert.deepEqual(instanceB.errors, [])
  await instanceA.context.close()
  await instanceB.context.close()
  console.log("PASS test-project-index.mjs: unified local project index migration, multi-instance sync, retention limit, clear")
} finally {
  await browser.close()
  await server.close()
}
