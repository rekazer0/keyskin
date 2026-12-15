import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { appSource, declarations, run } from "./helpers/app-source.mjs"

const main = appSource()
const previews = readFileSync(new URL("../src/template-preview.ts", import.meta.url), "utf8")

test("startup welcome screen pages desktop skins, lists all mobile skins and keeps previews lazy", () => {
  assert.match(main, /const desktopRecentRows = 3/)
  assert.match(main, /mobile \? items : items\.slice\(start, start \+ recentPageSize\)/)
  assert.match(readFileSync(new URL("../src/project-chooser.ts", import.meta.url), "utf8"), /hydrateTemplateCardPreviews\(body, \{ lazy: true \}\)/)
  assert.match(main, /await waitForPreviewFrame\(\)/)
  assert.match(previews, /new IntersectionObserver/)
  assert.match(previews, /const staticURL = builtInProjectTemplatePreviewURL\(id\)/)
})

test("recent skins reopen from their stored source workspace", () => {
  assert.match(main, /recordRecentFile\(path, name, workspace\)/)
  assert.match(main, /const workspace = sourceDirectoryEnabledBySettings\(\) \? recentSourceForPath\(path\) : undefined/)
  assert.match(main, /return await loadSourceWorkspace\(workspace, path\)/)
  assert.match(main, /sourceLimit: fileRetentionLimit\(\)/)
})

test("recording a recent skin preserves its workspace until a new one is supplied", async () => {
  const path = "/skins/test.bds"
  const opened = []
  const storage = new Map()
  const context = run(declarations(
    "recordRecentFile", "upsertProjectIndexEntry", "recentSourceForPath", "readRecentFiles",
    "readProjectIndexEntries", "shouldUseLocalStorage", "cachedEntries", "nativeIndexAvailable",
    "readLocalRecentFiles", "writeLocalRecentFiles", "recentFilesKey", "parseEntries",
    "loadNativePath", "isSupportedSkinPath", "UNSUPPORTED_SKIN_MESSAGE",
  ), {
    isTauri: () => false,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    projectIndexRetentionLimit: () => 27,
    renderRecentFiles() {},
    refreshRecentFiles: async () => {},
    sourceDirectoryEnabledBySettings: () => true,
    loadSourceWorkspace: async (workspace, file) => { opened.push([workspace, file]); return true },
  })
  context.recordRecentFile(path, "test.bds", "/source/original")
  context.recordRecentFile("/skins/other.bds", "other.bds", "/source/other")
  context.recordRecentFile(path, "test.bds")
  assert.equal(await context.loadNativePath(path), true)
  context.recordRecentFile(path, "test.bds", "/source/new")
  assert.equal(await context.loadNativePath(path), true)
  assert.deepEqual(opened, [["/source/original", path], ["/source/new", path]])
})
