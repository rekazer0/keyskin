import { loadEditor } from "./editor-loader"
import { type RecentFile, type RecentThumb } from "./types"
import { appState } from "./state"
import { builtInProjectTemplateExtension } from "../operations"
import { symbolSpan } from "../icons"
import { isTauri, mobilePortraitQuery, LAST_SOURCE_WORKSPACE_KEY, sourceDirectoryEnabledBySettings } from "./platform"
import { $, canvasWrap, settingsWorkspace, welcomeScroller } from "./dom"
import { bindListActionKeys, bindListboxKeys, bindLongPress, iconButton } from "../dom-element"
import { ask, confirmDeletion } from "./ask"
import { openActionMenu } from "./context-menu"
import { playPageSlide } from "../motion"
import { renderBlobPreview, archiveDemoImage, archiveDemoImageBytes, demoImageBlob, MissingPreviewImageError, renderBuiltInTemplatePreview, releaseArchivePreview, showMissingPreview } from "../template-preview"
import { syncDesktopCurrentCard, syncMobileHome } from "./mobile-home"
import {
  clearProjectIndexEntries,
  currentProjectIndexPath,
  projectIndexRetentionLimit,
  readProjectIndexEntries,
  refreshProjectIndex,
  removeProjectIndexEntries,
  saveProjectIndexRetentionLimit,
  setProjectIndexObserver,
  trimLocalProjectIndexIfNeeded,
  upsertProjectIndexEntry,
  waitForProjectIndex,
} from "./project-index"

export { waitForProjectIndex }

const templatePrefix = "template:"

export function recentTemplateId(path: string): string | undefined {
  return path.startsWith(templatePrefix) ? path.slice(templatePrefix.length).split(":", 1)[0] : undefined
}

const desktopRecentRows = 3
const fileRetentionLimitKey = "recent-history-limit"

export function fileRetentionLimit(): number {
  return projectIndexRetentionLimit()
}

export function saveFileRetentionLimit(limit: number): void {
  if (saveProjectIndexRetentionLimit(limit)) renderRecentFiles()
}

function readRecentFiles(): RecentFile[] {
  return readProjectIndexEntries()
}

function syncProjectIndexUi(): void {
  const path = currentProjectIndexPath()
  const footnote = document.querySelector<HTMLElement>("#project-index-footnote")
  const pathEl = document.querySelector<HTMLElement>("#project-index-path")
  if (footnote && pathEl) {
    pathEl.textContent = path
    footnote.hidden = !path
  }
  if (settingsWorkspace.hidden) {
    const input = document.querySelector<HTMLInputElement>("#recent-history-limit")
    const limit = String(fileRetentionLimit())
    if (input && input.value !== limit) input.value = limit
  }
}

export function refreshRecentFiles(): Promise<void> {
  return refreshProjectIndex()
}

export function recentSourceForPath(path: string): string | undefined {
  return readRecentFiles().find(item => item.path === path)?.source
}

export function recentTemplateForSource(source: string): RecentFile | undefined {
  return readRecentFiles().find(item => item.source === source && recentTemplateId(item.path) !== undefined)
}

export function recordRecentTemplate(id: string, name: string, withSource: boolean, replacedPath = templatePrefix + id, projectName?: string): string {
  const base = templatePrefix + id
  const path = withSource ? `${base}:${crypto.randomUUID()}` : base
  recordRecentFile(path, name, "", replacedPath, projectName)
  return path
}

export function recordRecentFile(path: string, name: string, source = "", replacedPath = "", projectName?: string): void {
  if (!path) return
  upsertProjectIndexEntry(path, name, source, replacedPath, projectName)
  appState.recentPage = 0
  renderRecentFiles()
}

function formatRecentTime(at: number): string {
  const minute = 60_000
  const diff = Date.now() - at
  if (diff < minute) return "刚刚"
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`
  const days = Math.floor(diff / (24 * 60 * minute))
  if (days === 1) return "昨天"
  if (days < 7) return `${days} 天前`
  if (days < 30) return `${Math.floor(days / 7)} 周前`
  return new Date(at).toLocaleDateString("zh-CN")
}

async function openRecentFile(item: RecentFile): Promise<void> {
  try {
    const [, actions] = await Promise.all([loadEditor(), import("./recent-actions")])
    actions.openRecentFile(item)
  } catch (error) {
    await ask({ title: "打开文件失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] })
  }
}

function recentFolderLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  if (parts.length < 2) return ""
  const folder = parts.slice(0, -1)
  return folder.length > 2 ? `…/${folder.slice(-2).join("/")}` : folder.join("/")
}

function recentFileExtension(item: RecentFile): string {
  const template = recentTemplateId(item.path)
  if (template !== undefined) return builtInProjectTemplateExtension(template)
  const name = item.path.startsWith("content://") ? item.name : item.path
  return name.match(/\.(bdi|bds|bda|m?ssf|sxi|it|itx)$/i)?.[0]?.toLowerCase() ?? ""
}

function recentCard(item: RecentFile, previousPreview?: Element | null): HTMLButtonElement {
  const card = document.createElement("button")
  card.type = "button"
  card.className = "ui-project-card template-card recent-card"
  card.dataset.variant = "recent"
  card.dataset.recent = item.path
  const template = recentTemplateId(item.path)
  if (template === undefined || item.source) card.title = `打开 ${item.name}${template === undefined ? `\n${item.path}` : ""}${item.source ? `\n源码目录：${item.source}` : ""}`
  const preview = document.createElement("span")
  preview.className = "template-preview"
  preview.dataset.recentPreview = ""
  preview.ariaHidden = "true"
  // 保留已经显示的缩略图，后台校验文件戳时不会退回骨架。
  const cached = recentPreviewCache.get(item.path)?.image
  const thumbnail = cached && (!(previousPreview instanceof HTMLImageElement) || previousPreview.src !== cached.src)
    ? cached.cloneNode(true) : previousPreview
  if (thumbnail) preview.append(thumbnail)
  const foot = document.createElement("span")
  foot.className = "template-foot"
  const nameRow = document.createElement("span")
  nameRow.className = "template-name-row"
  const name = document.createElement("span")
  name.className = "template-name"
  name.textContent = item.name
  const go = symbolSpan("arrow-right")
  go.classList.add("icon", "template-go")
  nameRow.append(name, go)
  const meta = document.createElement("span")
  meta.className = "template-meta"
  const format = document.createElement("em")
  format.textContent = recentFileExtension(item) || "皮肤"
  const time = document.createElement("span")
  const elapsed = formatRecentTime(item.at)
  time.textContent = elapsed
  meta.append(time)
  const folder = template !== undefined ? "内置模板" : item.path.startsWith("content://") ? "" : recentFolderLabel(item.path)
  if (folder) {
    const place = document.createElement("span")
    place.className = "recent-card-folder"
    place.textContent = `· ${folder}`
    meta.append(place)
  }
  meta.append(format)
  foot.append(nameRow, meta)
  const mobileMeta = document.createElement("span")
  mobileMeta.className = "recent-mobile-meta"
  const extension = format.textContent.replace(/^\./, "").toUpperCase()
  mobileMeta.textContent = [elapsed, extension, template === undefined ? "" : "内置模板"].filter(Boolean).join(" · ")
  foot.append(mobileMeta)
  card.append(preview, foot)
  return card
}

const recentPreviewCache = new Map<string, { stamp: string; image: HTMLImageElement }>()

// 预览只取包里的 demo 图，不需要解整包；上限与后端可读的整包上限保持一致。
const recentPreviewMaxBytes = 64 * 1024 * 1024

async function readRecentPreviewBytes(path: string): Promise<Uint8Array> {
  if (!isTauri()) throw new Error("仅在桌面应用中生成本地预览")
  const { invoke } = await import("@tauri-apps/api/core")
  const size = path.startsWith("content://")
    ? (await invoke<number[]>("skin_file_stamp", { path }))[0]!
    : await invoke<number>("skin_file_size", { path })
  if (size > recentPreviewMaxBytes) {
    throw new Error("皮肤文件过大，暂不生成预览")
  }
  return path.startsWith("content://") ? (await import("@tauri-apps/plugin-fs")).readFile(path) : new Uint8Array(await invoke<ArrayBuffer>("read_file", { path }))
}

function welcomeVisible(): boolean {
  return canvasWrap.classList.contains("empty")
}

function waitForPreviewFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

// 逐个串行取图，避免同时读多份皮肤阻塞 UI。
const recentPreviewQueue: HTMLButtonElement[] = []

const recentPreviewQueued = new Set<HTMLButtonElement>()

function recentThumbRequest<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  appState.recentThumbDb ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("recent-previews", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("previews")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return appState.recentThumbDb.then((db) => new Promise<T>((resolve, reject) => {
    const request = run(db.transaction("previews", mode).objectStore("previews"))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }))
}

interface SourcePreviewStamp {
  relativePath: string
  size: number
  modified: number
}

function memoryDemoStamp(bytes: Uint8Array): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!
    hash = Math.imul(hash, 0x01000193)
  }
  return `memory:${bytes.length}:${(hash >>> 0).toString(16)}`
}

async function readSourcePreviewBlob(sourceDir: string): Promise<Blob> {
  const { invoke } = await import("@tauri-apps/api/core")
  const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_source_preview", { path: sourceDir }))
  if (!bytes.length) throw new MissingPreviewImageError("源码目录中的预览图为空")
  return demoImageBlob(bytes)
}

async function renderCachedPreview(
  path: string,
  stamp: string,
  host: HTMLElement,
  loadBlob: () => Promise<Blob>,
): Promise<HTMLImageElement> {
  const stored = await recentThumbRequest<RecentThumb | undefined>("readonly", (store) => store.get(path))
    .catch(() => undefined)
  if (stored?.stamp === stamp && stored.bytes) {
    try {
      return await renderBlobPreview(new Blob([stored.bytes], { type: stored.type }), host)
    } catch {
      // 缓存的图解码失败就当没缓存，重新读取。
    }
  }
  const blob = await loadBlob()
  const image = await renderBlobPreview(blob, host)
  void blob.arrayBuffer()
    .then((bytes) => recentThumbRequest("readwrite", (store) => store.put({ stamp, bytes, type: blob.type } satisfies RecentThumb, path)))
    .catch(() => undefined)
  return image
}

async function readDemoImageWithRetry(path: string): Promise<Blob> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await archiveDemoImage(await readRecentPreviewBytes(path))
    } catch (error) {
      lastError = error
      // 没有 demo 图是稳定结果，重试只会把整包再读一遍。
      if (attempt || error instanceof MissingPreviewImageError) break
      await new Promise((resolve) => window.setTimeout(resolve, 120))
    }
  }
  throw lastError
}

async function drainRecentPreviews(): Promise<void> {
  if (appState.recentPreviewRunning) return
  appState.recentPreviewRunning = true
  try {
    for (;;) {
      // Let the welcome page paint between archive reads so the first interaction is immediate.
      await waitForPreviewFrame()
      const card = recentPreviewQueue.shift()
      if (!card) return
      recentPreviewQueued.delete(card)
      if (!welcomeVisible()) {
        recentPreviewQueue.length = 0
        recentPreviewQueued.clear()
        return
      }
      if (!card.isConnected) continue
      const path = card.dataset.recent
      const host = card.querySelector<HTMLElement>("[data-recent-preview]")
      if (!path || !host || host.dataset.preview) continue
      host.dataset.preview = "loading"
      const template = recentTemplateId(path)
      const item = readRecentFiles().find((entry) => entry.path === path)
      const cached = recentPreviewCache.get(path)
      let stamp = ""
      let image: HTMLImageElement | undefined
      let reused = false
      const reuseCached = () => {
        if (cached && host.querySelector("img")?.src !== cached.image.src) host.replaceChildren(cached.image.cloneNode(true))
        host.dataset.preview = "rendered"
        reused = true
      }
      try {
        const isCurrent = Boolean(appState.archive) && (template !== undefined
          ? path === appState.currentTemplatePath
          : !appState.unsavedNew && path === appState.currentPath)
        const currentDemo = isCurrent && appState.archive ? archiveDemoImageBytes(appState.archive) : undefined
        if (currentDemo) {
          stamp = memoryDemoStamp(currentDemo)
          if (cached?.stamp === stamp) reuseCached()
          else image = await renderBlobPreview(demoImageBlob(currentDemo), host)
        }
        const sourceDir = !reused && !image && item?.source && !item.source.startsWith("content://")
          && (template !== undefined || sourceDirectoryEnabledBySettings())
          ? item.source
          : ""
        if (isTauri() && sourceDir) {
          const { invoke } = await import("@tauri-apps/api/core")
          const sourceStamp = await invoke<SourcePreviewStamp | null>("source_preview_stamp", { path: sourceDir })
            .catch(() => null)
          if (sourceStamp && typeof sourceStamp.relativePath === "string") {
            stamp = `source:${sourceDir}:${sourceStamp.relativePath}:${sourceStamp.size}:${sourceStamp.modified}`
            if (cached?.stamp === stamp) reuseCached()
            else {
              try {
                image = await renderCachedPreview(path, stamp, host, () => readSourcePreviewBlob(sourceDir))
              } catch {
                // 源码预览读取或解码失败时退回皮肤包或内置模板预览。
                stamp = ""
              }
            }
          }
        }
        if (!reused && !image) {
          if (template === undefined) {
            const { invoke } = await import("@tauri-apps/api/core")
            const fileStamp = await invoke<number[]>("skin_file_stamp", { path })
            stamp = fileStamp.join(":")
            const meta = card.querySelector<HTMLElement>(".recent-mobile-meta")
            if (meta) meta.textContent += ` · ${(fileStamp[0] / 1024 / 1024).toFixed(1)} MB`
            if (cached?.stamp === stamp) reuseCached()
            else image = await renderCachedPreview(path, stamp, host, () => readDemoImageWithRetry(path))
          } else {
            stamp = `template:${template}`
            if (cached?.stamp === stamp) reuseCached()
            else image = await renderBuiltInTemplatePreview(template, host)
          }
        }
      } catch {
        showMissingPreview(host)
      } finally {
        host.removeAttribute("aria-busy")
      }
      if (reused) continue
      if (cached) {
        releaseArchivePreview(cached.image)
        recentPreviewCache.delete(path)
      }
      if (!image) continue
      if (readRecentFiles().some((entry) => entry.path === path)) recentPreviewCache.set(path, { stamp, image })
      else releaseArchivePreview(image)
    }
  } finally {
    appState.recentPreviewRunning = false
    if (recentPreviewQueue.length && welcomeVisible()) void drainRecentPreviews()
  }
}

export function refreshVisibleRecentPreviews(): void {
  if (!welcomeVisible() || appState.recentDeleting || appState.recentSelection) return
  renderRecentFiles()
}

function queueRecentPreview(card: HTMLButtonElement): void {
  if (recentPreviewQueued.has(card)) return
  recentPreviewQueued.add(card)
  recentPreviewQueue.push(card)
  void drainRecentPreviews()
}

const recentPreviewObserver = welcomeScroller && "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      recentPreviewObserver?.unobserve(entry.target)
      queueRecentPreview(entry.target as HTMLButtonElement)
    }
  }, { root: welcomeScroller, rootMargin: "240px 0px" })
  : undefined

function observeRecentPreviews(): void {
  if (!welcomeVisible()) return
  recentPreviewObserver?.disconnect()
  const pending = [...document.querySelectorAll<HTMLButtonElement>(".recent-card[data-recent]")].filter((card) => {
    const host = card.querySelector<HTMLElement>("[data-recent-preview]")
    return Boolean(host) && !host!.dataset.preview
  })
  for (const card of pending) {
    if (recentPreviewObserver) recentPreviewObserver.observe(card)
    else queueRecentPreview(card)
  }
}

// 预览图加载后只调整卡片占用的行数，保留卡片节点和焦点。
const recentCardSizes = new ResizeObserver((entries) => {
  const card = entries[0]?.target
  if (!card?.parentElement) return
  const { gridAutoRows, columnGap } = getComputedStyle(card.parentElement)
  const rowHeight = parseFloat(gridAutoRows)
  const gap = parseFloat(columnGap)
  if (!rowHeight) return
  for (const entry of entries) {
    const rows = Math.ceil((entry.borderBoxSize[0]!.blockSize + gap) / rowHeight)
    ;(entry.target as HTMLElement).style.gridRowEnd = `span ${rows}`
  }
})

function renderRecentPage(items: RecentFile[]): void {
  recentPreviewObserver?.disconnect()
  recentCardSizes.disconnect()
  recentPreviewQueue.length = 0
  recentPreviewQueued.clear()
  const mobile = mobilePortraitQuery.matches
  const { recentPageSize } = appState
  const pageCount = mobile ? 1 : Math.ceil(items.length / recentPageSize)
  if (!mobile) appState.recentPage = Math.min(appState.recentPage, Math.max(0, pageCount - 1))
  const index = mobile ? 0 : appState.recentPage
  const start = index * recentPageSize
  const grid = $("#welcome-recent-grid")
  const previews = new Map([...grid.querySelectorAll<HTMLButtonElement>(".recent-card")].map(card => [
    card.dataset.recent, card.querySelector("[data-recent-preview]")?.firstElementChild,
  ]))
  const visibleItems = mobile ? items : items.slice(start, start + recentPageSize)
  const cards = visibleItems.map((item, position) => {
    const card = recentCard(item, previews.get(item.path))
    card.role = "option"
    card.tabIndex = position === 0 ? 0 : -1
    return card
  })
  grid.replaceChildren(...cards)
  if (mobile) for (const card of cards) recentCardSizes.observe(card, { box: "border-box" })
  $("#recent-viewport").hidden = !items.length
  $("#welcome-recent-empty").hidden = Boolean(items.length)
  syncRecentSelection()
  $("#welcome-recent-hint").textContent = items.length ? `${items.length} 条` : ""
  $("#recent-pagination").hidden = pageCount <= 1
  $("#recent-page-number").textContent = pageCount > 1 ? `${index + 1} / ${pageCount}` : ""
  $("#recent-prev").toggleAttribute("disabled", index === 0)
  $("#recent-next").toggleAttribute("disabled", index + 1 >= pageCount)
}

function syncRecentSelection(): void {
  const { recentSelection, recentDeleting } = appState
  const grid = $("#welcome-recent-grid")
  grid.setAttribute("aria-multiselectable", String(Boolean(recentSelection)))
  for (const card of grid.querySelectorAll<HTMLElement>("[data-recent]")) {
    card.setAttribute("aria-selected", String(recentSelection?.has(card.dataset.recent!) ?? false))
  }
  $("#recent-selection").hidden = !recentSelection
  $("#recent-clear").hidden = Boolean(recentSelection) || !grid.childElementCount
  const remove = $<HTMLButtonElement>("#recent-delete")
  remove.disabled = !recentSelection?.size || recentDeleting
  remove.textContent = recentSelection?.size ? `删除 (${recentSelection.size})` : "删除"
  $<HTMLButtonElement>("#recent-cancel-selection").disabled = recentDeleting
}

async function deleteRecentFiles(paths: ReadonlySet<string>, trigger: HTMLElement): Promise<void> {
  if (!isTauri() || appState.recentDeleting || appState.fileOperationRunning) return
  appState.recentDeleting = true
  let deleted = 0
  const failures: string[] = []
  try {
    // A newly opened or saved skin may still be creating its source directory.
    await appState.sourceWorkspaceCreation
    const recent = readRecentFiles()
    const items = recent.filter(item => paths.has(item.path))
    if (!items.length) return
    const files = items.filter(item => recentTemplateId(item.path) === undefined)
    const skins = files.map(({ path, source }) => ({
      path,
      source: source && !recent.some(other => other.path !== path && other.source === source) ? source : undefined,
    }))
    const scope = files.length ? `删除皮肤文件${skins.some(item => item.source) ? "、关联的编辑器源码目录" : ""}及其记录${files.length < items.length ? "；内置模板只移除记录" : ""}`
      : "仅移除打开记录，不删除内置模板或本地源码目录"
    const targets = items.flatMap(item => {
      const source = skins.find(skin => skin.path === item.path)?.source
      const label = recentTemplateId(item.path) !== undefined || item.path.startsWith("content://") ? item.name : item.path
      return source ? [label, `源码目录：${source}`] : [label]
    })
    const detail = `${scope}。此操作不可撤销。${files.some(item => item.path === appState.currentPath) ? "当前文档保留在编辑器中，下次保存需选择位置。" : ""}\n\n${targets.join("\n")}`
    if (!await confirmDeletion(items.length === 1 ? `删除「${items[0]!.name}」？` : `删除 ${items.length} 项皮肤？`, detail)) return
    syncRecentSelection()
    let results: (string | null)[] | null = files.length ? null : []
    if (files.length) await (await import("./file-operations")).runFileOperation("删除皮肤", async () => {
      const workspace = appState.sourceWorkspacePath
      const prefix = appState.sourceWorkspacePrefix
      const active = skins.findIndex(item => item.source && item.source === workspace)
      if (active >= 0) {
        await (await import("./source-workspace")).flushSourceAutosave()
        await (await import("./source-workspace")).activateSourceWorkspace("")
      }
      try {
        const { invoke } = await import("@tauri-apps/api/core")
        results = await invoke<(string | null)[] | null>("delete_skin_files", { skins })
        return results !== null
      } finally {
        if (active >= 0 && results?.[active] !== null) await (await import("./source-workspace")).activateSourceWorkspace(workspace, prefix)
      }
    })
    if (!results) return
    const status = results
    const errors = new Map(files.map((item, index) => [item.path, index < status.length ? status[index] : "未收到文件删除结果"]))
    const removed = new Set<string>()
    for (const item of items) {
      const error = errors.get(item.path)
      if (error) {
        failures.push(`${item.name}：${error}`)
        continue
      }
      if (item.source && item.source === localStorage.getItem(LAST_SOURCE_WORKSPACE_KEY)
          && skins.some(skin => skin.source === item.source)) localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
      if (appState.currentPath === item.path) {
        appState.currentPath = ""
        appState.unsavedNew = true
        ;(await import("./edit-history")).updateDirty()
      }
      removed.add(item.path)
      appState.recentSelection?.delete(item.path)
    }
    deleted = removed.size
    if (deleted) {
      removeProjectIndexEntries(removed)
      if (!appState.recentSelection?.size) appState.recentSelection = undefined
      renderRecentFiles()
    }
  } catch (error) {
    failures.push(String(error))
  } finally {
    appState.recentDeleting = false
    syncRecentSelection()
    const focus = trigger.isConnected && !trigger.closest("[hidden]") ? trigger
      : document.querySelector<HTMLElement>('.recent-card[tabindex="0"]')
        ?? $(mobilePortraitQuery.matches ? "#mobile-welcome-open" : "#welcome-recent-open")
    focus.focus({ preventScroll: true })
  }
  if (failures.length) (await import("./file-operations")).showError(`${deleted ? `已删除 ${deleted} 项。` : ""}${failures.join("；")}`, "删除皮肤")
  else if (deleted) (await import("./file-operations")).showStatus(`已删除 ${deleted} 项`)
}

function wireRecentSelection(grid: HTMLElement): void {
  const toolbar = $("#recent-selection")
  const remove = $<HTMLButtonElement>("#recent-delete")
  const cardAt = (event: Event) => (event.target as Element)?.closest<HTMLButtonElement>("[data-recent]")
  const toggle = (card: HTMLElement) => {
    const selection = appState.recentSelection ??= new Set<string>()
    const path = card.dataset.recent!
    if (!selection.delete(path)) selection.add(path)
    for (const item of grid.querySelectorAll<HTMLElement>("[data-recent]")) item.tabIndex = item === card ? 0 : -1
    syncRecentSelection()
  }
  const cancel = () => {
    if (appState.recentDeleting) return
    appState.recentSelection = undefined
    syncRecentSelection()
    grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })
  }
  $("#recent-cancel-selection").addEventListener("click", cancel)
  remove.addEventListener("click", () => void deleteRecentFiles(appState.recentSelection ?? new Set(), remove))
  bindListActionKeys(grid, toolbar)
  $("#recent-clear").addEventListener("click", () => {
    clearProjectIndexEntries()
    renderRecentFiles()
  })

  const longPress = bindLongPress(grid, {
    target: cardAt,
    canStart: () => !appState.recentDeleting,
    canTrigger: () => welcomeVisible() && !appState.fileOperationRunning && !appState.recentDeleting,
    onTrigger: card => toggle(card),
    onCancelOnDrag: true,
  })
  grid.addEventListener("click", event => {
    const card = cardAt(event)
    if (!card || appState.recentDeleting || longPress.consumeHeld(card, event.detail)) return
    if (appState.recentSelection || event.shiftKey) toggle(card)
    else {
      const item = readRecentFiles().find(item => item.path === card.dataset.recent)
      if (item) openRecentFile(item)
    }
  })
  const context = (card: HTMLButtonElement, x: number, y: number) => {
    if (appState.recentDeleting || appState.fileOperationRunning) return
    const action = iconButton("trash-2", "删除…", () => void deleteRecentFiles(new Set([card.dataset.recent!]), card))
    openActionMenu(card, x, y, "皮肤操作", [action])
  }
  grid.addEventListener("contextmenu", event => {
    const card = cardAt(event)
    if (!card) return
    event.preventDefault()
    if (event.button === 2 && (event as PointerEvent).pointerType !== "touch") {
      longPress.stop()
      context(card, event.clientX, event.clientY)
    }
  })
  grid.addEventListener("keydown", event => {
    const card = cardAt(event)
    if (!card || appState.recentDeleting) return
    if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") {
      event.preventDefault()
      const rect = card.getBoundingClientRect()
      context(card, rect.left, rect.bottom)
    } else if (!appState.recentSelection && event.key === "Delete" && !event.repeat) {
      event.preventDefault()
      void deleteRecentFiles(new Set([card.dataset.recent!]), card)
    }
  })
  grid.closest<HTMLElement>(".welcome-recent")!.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !appState.recentSelection) return
    event.preventDefault()
    cancel()
  })
}

export function wireRecentPage(): void {
  // 已关闭旧源码清理的用户保持不限量，避免升级后自动删除目录。
  if (localStorage.getItem("source-auto-delete") === "false") localStorage.setItem(fileRetentionLimitKey, "0")
  localStorage.removeItem("source-auto-delete")
  $<HTMLInputElement>("#recent-history-limit").value = String(fileRetentionLimit())
  setProjectIndexObserver(() => {
    syncProjectIndexUi()
    renderRecentFiles()
  })
  const refreshIfWelcomeActive = () => {
    if (document.visibilityState === "hidden" || !welcomeVisible() || appState.recentDeleting || appState.recentSelection) return
    void refreshRecentFiles()
  }
  window.addEventListener("focus", refreshIfWelcomeActive)
  document.addEventListener("visibilitychange", refreshIfWelcomeActive)
  void refreshRecentFiles()
  const grid = $("#welcome-recent-grid")
  wireRecentSelection(grid)
  bindListboxKeys(grid, (option) => {
    for (const card of grid.querySelectorAll<HTMLElement>('[role="option"]')) {
      if (!appState.recentSelection) card.setAttribute("aria-selected", String(card === option))
      card.tabIndex = card === option ? 0 : -1
    }
    option.focus()
  })
  const previous = $<HTMLButtonElement>("#recent-prev")
  const next = $<HTMLButtonElement>("#recent-next")
  const turnPage = (direction: -1 | 1, button: HTMLButtonElement, fallback: HTMLButtonElement) => {
    appState.recentPage += direction
    const focused = document.activeElement === button
    renderRecentPage(readRecentFiles())
    if (focused && button.disabled) fallback.focus({ preventScroll: true })
    playPageSlide(grid, direction)
    observeRecentPreviews()
  }
  previous.addEventListener("click", () => turnPage(-1, previous, next))
  next.addEventListener("click", () => turnPage(1, next, previous))
  const desktopGridSize = new ResizeObserver(([entry]) => {
    if (!entry?.contentRect.width) return
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length
    const size = columns * desktopRecentRows
    if (size === appState.recentPageSize) return
    const focused = document.activeElement
    const cards = [...grid.querySelectorAll<HTMLButtonElement>(".recent-card")]
    const focusedIndex = cards.findIndex((card) => card === focused)
    const offset = appState.recentPage * appState.recentPageSize + Math.max(0, focusedIndex)
    const items = readRecentFiles()
    appState.recentPageSize = size
    appState.recentPage = Math.floor(offset / size)
    renderRecentPage(items)
    const current = grid.querySelectorAll<HTMLButtonElement>(".recent-card")
    const focusedButton = [previous, next].find((button) => button === focused)
    if (focusedIndex >= 0) {
      const card = current[offset % size]
      if (card) {
        current[0]!.tabIndex = -1
        card.tabIndex = 0
        if (!appState.recentSelection) card.setAttribute("aria-selected", cards[focusedIndex]!.getAttribute("aria-selected") ?? "false")
        card.focus({ preventScroll: true })
      }
    } else if (focusedButton?.disabled) {
      const alternate = focusedButton === previous ? next : previous
      const fallback = alternate.disabled ? current[0] : alternate
      fallback?.focus({ preventScroll: true })
    }
    observeRecentPreviews()
  })
  // 手机卡片按内容调整行高，避免同时监听父网格引起 ResizeObserver 循环。
  const syncGridObserver = () => {
    if (mobilePortraitQuery.matches) desktopGridSize.disconnect()
    else desktopGridSize.observe(grid)
  }
  syncGridObserver()
  mobilePortraitQuery.addEventListener("change", () => {
    syncGridObserver()
    renderRecentFiles()
  })
}

export function renderRecentFiles(): void {
  const limit = fileRetentionLimit()
  const saved = readRecentFiles()
  const items = trimLocalProjectIndexIfNeeded(saved, limit)
  if (appState.recentSelection) {
    const listed = new Set(items.map(item => item.path))
    for (const path of appState.recentSelection) if (!listed.has(path)) appState.recentSelection.delete(path)
    if (!items.length) appState.recentSelection = undefined
  }
  renderRecentPage(items)
  if (mobilePortraitQuery.matches && welcomeVisible()) syncMobileHome()
  else if (welcomeVisible()) syncDesktopCurrentCard()
  // 预览图按路径缓存，这里裁掉已不在列表里的条目并释放它们占用的 blob URL
  const listed = new Set(items.map((item) => item.path))
  for (const [path, cached] of [...recentPreviewCache]) {
    if (listed.has(path)) continue
    releaseArchivePreview(cached.image)
    recentPreviewCache.delete(path)
  }
  void recentThumbRequest("readonly", (store) => store.getAllKeys())
    .then((keys) => Promise.all(keys.filter((key) => !listed.has(String(key)))
      .map((key) => recentThumbRequest("readwrite", (store) => store.delete(key)))))
    .catch(() => undefined)
  if (items.length) observeRecentPreviews()
}
