import { bdaEditor, palmInspector, loadFormatModules, sogouPreview, sogouDocuments } from "./format-modules"
import { readBrowserSkinFile } from "./browser-skin"
import { preloadFormatForPath } from "./editor-loader"
import { isSupportedSkinPath } from "./skin-path"
export { isSupportedSkinPath } from "./skin-path"
import { resetPreviewViewport, setPreviewPanLocked } from "./preview-render"
import { clientLog, flushClientLogs } from "../client-log.ts"
import { showSkinLoadProgress, showFileOperationProgress, showFileOperationResult, waitForInterfacePaint, updateFileOperationProgress, showStatus, showError, runFileOperation, readNativeSkinFile, waitForTap, logShareExport } from "./file-operations"
import { flushSourceAutosave, activateSourceWorkspace } from "./source-workspace-entry"
import { ask } from "./ask.ts"
import { appState } from "./state"
import { mobilePortraitQuery, preview, toolbarPreview, candidateBackgroundPreview, releaseKeySound, keySoundBuffers, sourceDirectoryEnabledBySettings, isTauri, isAndroidTauri, exportTargets, LAST_SOURCE_WORKSPACE_KEY, isIOSWeb, isAndroidWeb, syncMobileShareLabel, LARGE_SKIN_BYTES } from "./canvas-interaction"
import { SkinArchive } from "../skin.ts"
import { parseZip } from "../skin-zip.ts"
import { psdBundleMarker } from "../psd-file.ts"
import { releaseEmbeddedFonts } from "../atlas.ts"
import { prefixedSourcePath } from "../source-tree.ts"
import { exportFormatFromPath, exportName, skinFileName, type ExportFormat } from "../export.ts"
import { type BdaPlatform } from "../bda-platform.ts"
import { releaseImagePreviewURL } from "../image-preview.ts"
import { clearImageSlicePicker } from "./picker-entry"
import { aiDesignStatus, aiDesignPanel, aiSessions, aiNewSession, theme, mode, device, canvasBackground, canvasWrap, documentName, saveButton, layout } from "./dom"
import { aiWorkspace } from "./ai-workspace"
import { applyModeState, syncSegmentedControls, setMobilePane } from "./mobile-layout"
import { canvasDeviceValue, type CanvasBackground } from "../canvas-background.ts"
import { packageArchive as exportArchive } from "./export-entry"
export { packageArchive as exportArchive } from "./export-entry"
import { updateHistoryButtons, updateDirty, prepareDocumentReplacement } from "./edit-history"
import { fileRetentionLimit, recentSourceForPath, recentTemplateForSource, recordRecentFile, refreshRecentFiles, waitForProjectIndex } from "./recent-files"
import { dismissLayoutOverview, openPreferredLayoutOverview } from "./layout-overview-entry"
import { renderFiles } from "./file-tree"
import { preferredPath } from "./document-context"
import { selectFile } from "./navigation"
import { type SourceFilePayload, type BrowserSaveFileHandle, type RecentFile } from "./types"
import { flushNumberInputWheel } from "../number-input-wheel.ts"
import { loadPreviewAnimation } from "../preview-animation-loader.ts"
import { loadBdaBase, operationErrorLog } from "../operations.ts"

import { loadSogouTemplate } from "./sogou-template"
import { availableSkinThemes } from "./config-context"

// 快速读取不显示一闪而过的进度窗，慢速磁盘和兼容解压仍提供进度。
const SKIN_PROGRESS_DELAY_MS = 150

async function loadPreviewTemplate(format: ExportFormat): Promise<void> {
  if (format === "bda" && !appState.bdaBase) {
    if (appState.fileOperationProgressVisible) updateFileOperationProgress(52, "正在加载 BDA 基础布局…")
    appState.bdaBase = await SkinArchive.openAsync(await loadBdaBase())
  } else if (format === "ssf" && !appState.sogouTemplate) {
    if (appState.fileOperationProgressVisible) updateFileOperationProgress(52, "正在生成搜狗皮肤预览…")
    await loadSogouTemplate()
  }
}

export async function loadArchive(
  bytes: Uint8Array | SkinArchive,
  path: string,
  isNew = false,
  existingSourceWorkspace = "",
  displayName = "",
  sourcePrefix = "",
): Promise<void> {
  const started = performance.now()
  const sizeBytes = bytes instanceof SkinArchive
    ? bytes.sourceByteLength()
    : bytes.byteLength
  clientLog.info("archive.load.start", {
    name: (displayName || path).split(/[\\/]/).pop() || (isNew ? "new-project" : "unnamed"),
    sizeBytes,
    sourceWorkspace: Boolean(existingSourceWorkspace),
  })
  dismissLayoutOverview()
  let nextArchive: SkinArchive
  try {
    if (appState.fileOperationProgressVisible) updateFileOperationProgress(18, "正在解析皮肤包…")
    nextArchive = bytes instanceof SkinArchive ? bytes : await SkinArchive.openAsync(
      bytes,
      exportFormatFromPath(displayName || path),
      appState.fileOperationProgressVisible || sizeBytes > LARGE_SKIN_BYTES
        ? (progress) => {
            if (!appState.fileOperationProgressVisible) {
              if (progress === 1 || performance.now() - started < SKIN_PROGRESS_DELAY_MS) return
              showSkinLoadProgress(sizeBytes)
            }
            updateFileOperationProgress(18 + progress * 32, `正在解析皮肤包… ${Math.round(progress * 100)}%`)
          }
        : undefined,
    )
  } catch (error) {
    clientLog.error("archive.parse.error", {
      name: (displayName || path).split(/[\\/]/).pop() || "unnamed",
      sizeBytes,
      durationMs: Math.round(performance.now() - started),
    }, error)
    void flushClientLogs()
    throw error
  }
  const names = nextArchive.names()
  const legacy = nextArchive.format === "bds" || nextArchive.format === "bdi"
  const hasBakedFonts = legacy && names.some((name) => name.endsWith("default.css") && nextArchive.getText(name).includes("BAKED_"))
  await Promise.all([
    loadFormatModules(nextArchive.format),
    loadPreviewTemplate(nextArchive.format),
    hasBakedFonts ? import("./font-restore").then(({ offerBakedFontRestore }) => offerBakedFontRestore(nextArchive)) : undefined,
    legacy && names.some((name) => /(?:^|\/)anim\.ini$/i.test(name)) ? loadPreviewAnimation() : undefined,
  ])
  // 复用打开时的 ZIP 索引，先校验手机皮肤，再替换当前文档。
  if (nextArchive.format === "ssf") sogouDocuments!.ssfDocumentPackage(nextArchive)
  const bdaWarnings = nextArchive.format === "bda" ? bdaEditor!.bdaCompatibilityWarnings(nextArchive) : []
  if (bdaWarnings.length) clientLog.info("bda.compatibility.warning", { warnings: bdaWarnings.join("；") })
  updateFileOperationProgress(55, "正在建立编辑工作区…")
  releaseKeySound()
  keySoundBuffers.clear()
  await flushSourceAutosave()
  await activateSourceWorkspace("", "")
  appState.sourceWorkspacePendingArchive = undefined
  appState.assetURL = releaseImagePreviewURL(appState.assetURL)
  clearImageSlicePicker()
  if (appState.archive?.format === "ssf") {
    preview.setScene(undefined)
    toolbarPreview.setScene(undefined)
    candidateBackgroundPreview.setScene(undefined)
    await Promise.all([preview.rendered(), toolbarPreview.rendered(), candidateBackgroundPreview.rendered()])
    const { releaseSsfBackgroundVideos } = await import("../ssf/ssf-motion.ts")
    releaseSsfBackgroundVideos()
  }
  if (appState.archive && appState.archive !== nextArchive) releaseEmbeddedFonts(appState.archive)
  appState.sourceImageTarget = undefined
  appState.archive = nextArchive
  appState.mobileStandaloneTab = undefined
  if (mobilePortraitQuery.matches) {
    appState.sidebarView = "overview"
    appState.inspectorTab = "properties"
  }
  appState.resourceStyleType = "all"
  appState.resourceUsageFilter = "all"
  appState.resourceCatalog = ""
  appState.selectedResourceCatalogItem = ""
  appState.resourcePageStatistics = undefined
  const ssfWarnings = nextArchive.format === "ssf" ? sogouPreview!.rebuildSsfPreview() : []
  if (ssfWarnings.length) clientLog.info("ssf.preview.warning", { warnings: ssfWarnings.join("；") })
  appState.aiDesignConversationTarget = nextArchive
  appState.aiSessions = []
  appState.aiSessionId = ""
  appState.aiDesignConversation = []
  aiDesignStatus.textContent = ""
  aiDesignPanel.dataset.state = "idle"
  aiWorkspace?.clearAiDesignVariants()
  appState.aiChatController?.clear()
  aiSessions.hidden = true
  aiNewSession.setAttribute("aria-expanded", "false")
  appState.sourceTransfer = undefined
  const availableThemes = availableSkinThemes()
  if (!availableThemes.includes(theme.value)) theme.value = availableThemes[0] ?? "light"
  mode.value = "edit"
  syncSegmentedControls()
  canvasWrap.dispatchEvent(new Event("preview-document-reset"))
  setPreviewPanLocked(localStorage.getItem("default-canvas-locked") !== "false")
  const preferredDevice = localStorage.getItem("default-device")
  const initialDevice = preferredDevice === "canvas" ? canvasDeviceValue(canvasBackground.value as CanvasBackground) : preferredDevice
  if (initialDevice && Array.from(device.options).some((option) => option.value === initialDevice)) device.value = initialDevice
  resetPreviewViewport(true)
  canvasWrap.classList.remove("empty")
  appState.currentPath = path
  appState.currentTemplatePath = ""
  appState.unsavedNew = isNew
  appState.undoStack = []
  appState.redoStack = []
  updateHistoryButtons()
  documentName.textContent = isNew
    ? exportName(displayName || "未命名", appState.archive.format)
    : displayName || documentNameForPath(path, nextArchive)
  aiWorkspace?.syncAiDesignContext()
  if (!isNew && isTauri() && path) recordRecentFile(path, documentName.textContent, existingSourceWorkspace)
  saveButton.disabled = false
  for (const button of exportTargets) button.disabled = false
  syncMobileShareLabel()
  updateFileOperationProgress(68, "正在生成文件列表…")
  if (appState.fileOperationProgressVisible) await waitForInterfacePaint()
  renderFiles()
  const bdaLayouts = bdaEditor?.bdaAvailableLayoutPaths() ?? []
  appState.layoutPath = appState.archive.format === "bda" && !bdaLayouts.includes(preferredPath())
    ? bdaLayouts[0] ?? preferredPath()
    : appState.archive.format === "sxi" ? palmInspector!.preferredPalmBoard() ?? preferredPath()
    : preferredPath()
  const palmBoard = palmInspector?.sxiPointer(appState.layoutPath)
  appState.previewReturnName = palmBoard ? palmInspector!.boardFileName(palmBoard[3]) : appState.layoutPath.split("/").pop() ?? layout.value
  const initial = appState.archive.format === "bda" && bdaEditor?.isBdaLayoutPath(appState.layoutPath)
    ? appState.layoutPath
    : appState.archive.hasFile(appState.layoutPath) || sogouDocuments?.isSsfBoardPath(appState.layoutPath) || palmInspector?.isSxiBoardAddress(appState.layoutPath)
      ? appState.layoutPath
      : (isNew ? nextArchive.names().find(name => /\/skin\/(?:port|land)\/(?!gen\.ini$)[^/]+\.ini$/i.test(name)) : undefined)
        ?? nextArchive.names().find(name => nextArchive.isText(name))
  if (initial) {
    appState.layoutPath = initial
    updateFileOperationProgress(82, "正在生成皮肤预览…")
    await selectFile(initial)
  }
  applyModeState()
  setMobilePane("canvas")
  updateFileOperationProgress(92, "正在连接源码工作区…")
  await activateSourceWorkspace(existingSourceWorkspace, sourcePrefix)
  if (!isNew && path && !existingSourceWorkspace) startSourceWorkspace(nextArchive, path, documentName.textContent)
  updateDirty()
  openPreferredLayoutOverview()
  clientLog.info("archive.load.finish", {
    format: nextArchive.format,
    fileCount: nextArchive.names().length,
    durationMs: Math.round(performance.now() - started),
  })
}
export function startSourceWorkspace(archive: SkinArchive, path: string, name: string): void {
  if (!isTauri() || !sourceDirectoryEnabledBySettings()) return
  const directory = localStorage.getItem("source-directory") || null
  if (isAndroidTauri() && !directory) return
  appState.sourceWorkspacePendingArchive = archive
  const stillPending = () => appState.archive === archive && appState.sourceWorkspacePendingArchive === archive
  const creation = (async () => {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    if (!stillPending()) return
    const [{ sourceFilesPayload }, { invoke }] = await Promise.all([
      import("./source-workspace"),
      import("@tauri-apps/api/core"),
    ])
    const files = sourceFilesPayload(archive)
    const create = (directory: string | null) => invoke<string>("create_source_workspace", {
      directory, name, files, sourceLimit: fileRetentionLimit(),
    })
    let workspace: string
    try {
      workspace = await create(directory)
    } catch (error) {
      if (isAndroidTauri() || !directory) throw error
      workspace = await create(null)
      showStatus("自定义源码目录不可用，本次已保存到内置目录")
    }
    recordRecentFile(path, name, workspace)
    if (!stillPending()) return
    await activateSourceWorkspace(workspace, "", true)
    if (!stillPending()) return
    await flushSourceAutosave()
    showStatus(isAndroidTauri() ? "源码已保存到授权目录" : "源码工作区已就绪")
  })().catch((error) => {
    if (!stillPending()) return
    showError(error, "保存源码到授权目录")
  }).finally(() => {
    if (stillPending()) appState.sourceWorkspacePendingArchive = undefined
    if (appState.sourceWorkspaceCreation === creation) appState.sourceWorkspaceCreation = undefined
  })
  appState.sourceWorkspaceCreation = creation
}

export async function openNative(pickedPath?: string): Promise<boolean> {
  const path = pickedPath ?? await (await import("./native-picker")).chooseSkinPath()
  if (typeof path !== "string" || !(await prepareDocumentReplacement("open"))) return false
  await loadNativePath(path)
  return true
}

function themeFolderPrefix(name: string, files: readonly { path: string }[]): string {
  if (name !== "light" && name !== "dark" || files.some(file => /^(light|dark)\//.test(file.path))) return ""
  return files.some(file => /^(?:skin\/)?(?:port|land)\//.test(file.path)) ? `${name}/` : ""
}
/** skinPath 非空时表示从最近皮肤打开：保存仍写回原皮肤文件，并沿用这个源码目录。 */
export async function loadSourceWorkspace(path: string, skinPath = "", template?: RecentFile): Promise<boolean> {
  const [{ decodeBase64Archive, sourceArchiveFromFiles }, { invoke }] = await Promise.all([
    import("./source-workspace"),
    import("@tauri-apps/api/core"),
  ])
  let files: Array<{ path: string; data: string | Uint8Array }>
  let name: string
  if (isAndroidTauri() && path.startsWith("content://")) {
    const result = await invoke<{ name: string; archive: string }>("open_source_workspace_archive", { path })
    files = (await SkinArchive.openAsync(decodeBase64Archive(result.archive))).sourceFiles()
    name = result.name || "皮肤源码"
  } else {
    if (skinPath && showSkinLoadProgress(await invoke<number>("skin_file_size", { path: skinPath }).catch(() => 0))) {
      updateFileOperationProgress(2, "正在读取源码目录…")
      await waitForInterfacePaint()
    }
    files = await invoke<SourceFilePayload[]>("open_source_workspace", { path })
    name = path.split(/[\\/]/).filter(Boolean).pop() || "皮肤源码"
  }
  const sourcePrefix = themeFolderPrefix(name.toLowerCase(), files)
  const sourceFiles = files
    .filter((file) => !file.path.endsWith("/.DS_Store") && file.path !== ".DS_Store")
    .filter((file) => file.path.includes("/") || !/\.(?:bdi|bds|bda|it|itx)$/i.test(file.path))
    .map((file) => ({
      path: prefixedSourcePath(file.path, sourcePrefix),
      data: typeof file.data === "string" ? decodeBase64Archive(file.data) : file.data,
    }))
  if (!sourceFiles.length) throw new Error("源码文件夹为空")
  const sourceArchive = await sourceArchiveFromFiles(sourceFiles, exportFormatFromPath(skinPath || name))
  const connected = !template || sourceDirectoryEnabledBySettings()
  const displayName = template?.projectName ? skinFileName(template.projectName, sourceArchive.format) : skinPath || template ? "" : name
  await loadArchive(sourceArchive, skinPath, Boolean(template), connected ? path : "", displayName, sourcePrefix)
  if (template) {
    appState.currentTemplatePath = template.path
    recordRecentFile(template.path, template.name, path)
  }
  return true
}

export async function restoreLastSourceWorkspace(): Promise<void> {
  if (!isAndroidTauri() || localStorage.getItem("source-directory-enabled") !== "true") return
  const lastSourceWorkspace = localStorage.getItem(LAST_SOURCE_WORKSPACE_KEY)
  if (!lastSourceWorkspace) return
  await waitForProjectIndex()
  await runFileOperation("恢复上次皮肤源码", async () => {
    try {
      return await loadSourceWorkspace(lastSourceWorkspace, "", recentTemplateForSource(lastSourceWorkspace))
    } catch (error) {
      localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
      throw error
    }
  })
}
export const UNSUPPORTED_SKIN_MESSAGE = "仅支持输入法皮肤文件或键设导出的 PSD 设计稿"
/** Opens a skin file's bytes; a Sogou skin is unpacked first when it uses the encrypted container. */
export async function openSkinBytes(bytes: Uint8Array, path: string, asNew = false): Promise<boolean> {
  // Android pickers return content:// URIs without the file name, so the bytes decide there.
  const uri = path.startsWith("content://")
  const psd = /\.psd$/i.test(path) || (uri && bytes.length >= 4 && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53)
  let bundle = /\.zip$/i.test(path)
  let ssf = exportFormatFromPath(path) === "ssf"
  if (uri && !psd) {
    try {
      const { entries } = parseZip(bytes)
      bundle = entries.some(({ name }) => name === psdBundleMarker)
      ssf = entries.some(({ name }) => name === "phoneTheme.ini")
    } catch {
      ssf = (await import("../ssf/ssf-package.ts")).looksLikeSsf(bytes)
    }
  }
  if (psd || bundle) {
    const { importSkinPsd } = await import("../psd-skin-import.ts")
    const name = uri ? "PSD 皮肤" : path.split(/[\\/]/).pop()!.replace(/(?:\.psd)?\.zip$|\.psd$/i, "")
    showFileOperationProgress()
    updateFileOperationProgress(6, "正在读取 PSD 图层…")
    await waitForInterfacePaint()
    const archive = await importSkinPsd(bytes, name, bundle, async (done, total) => {
      updateFileOperationProgress(8 + 8 * done / total, `正在生成皮肤布局：${done} / ${total}`)
      await waitForInterfacePaint()
    })
    await loadArchive(archive, "", true, "", name)
    return true
  }
  if (ssf) {
    const { isSkinContainer, ssfDocumentBytes } = await import("../ssf/ssf-package.ts")
    if (isSkinContainer(bytes)) bytes = await ssfDocumentBytes(bytes)
  }
  if (asNew) await loadArchive(bytes, "", true, "", path.split(/[\\/]/).pop())
  else await loadArchive(bytes, path)
  return true
}

export async function loadNativePath(path: string): Promise<boolean> {
  if (!isSupportedSkinPath(path)) throw new Error(UNSUPPORTED_SKIN_MESSAGE)
  await appState.sourceWorkspaceCreation
  await refreshRecentFiles()
  const workspace = sourceDirectoryEnabledBySettings() ? recentSourceForPath(path) : undefined
  if (workspace) {
    try {
      return await loadSourceWorkspace(workspace, path)
    } catch {
      // The source directory may have been moved or pruned; reopen the original skin.
    }
  }
  const bytes = path.startsWith("content://")
    ? await (await import("@tauri-apps/plugin-fs")).readFile(path)
    : await readNativeSkinFile(path)
  return openSkinBytes(bytes, path)
}

export async function loadDroppedFile(file: File, preReadBytes?: Uint8Array): Promise<boolean> {
  if (!isSupportedSkinPath(file.name)) throw new Error(UNSUPPORTED_SKIN_MESSAGE)
  if (!(await prepareDocumentReplacement("open"))) return false
  if (preReadBytes) return openSkinBytes(preReadBytes, file.name)
  preloadFormatForPath(file.name)
  if (file.size <= LARGE_SKIN_BYTES) return openSkinBytes(await readBrowserSkinFile(file), file.name)
  const timer = window.setTimeout(() => showSkinLoadProgress(file.size), SKIN_PROGRESS_DELAY_MS)
  let bytes: Uint8Array
  try {
    bytes = await readBrowserSkinFile(file, fraction => {
      if (appState.fileOperationProgressVisible) {
        updateFileOperationProgress(2 + fraction * 16, `正在读取皮肤文件… ${Math.round(fraction * 100)}%`)
      }
    })
  } finally {
    clearTimeout(timer)
  }
  return openSkinBytes(bytes, file.name)
}

export async function loadDroppedPath(path: string): Promise<boolean> {
  if (!isSupportedSkinPath(path)) return false
  if (!(await prepareDocumentReplacement("open"))) return false
  return loadNativePath(path)
}

export async function loadDroppedSourceWorkspace(path: string): Promise<boolean> {
  if (!(await prepareDocumentReplacement("open"))) return false
  return loadSourceWorkspace(path)
}

export function currentExportFormat(): ExportFormat {
  return exportFormatFromPath(appState.currentPath) ?? appState.archive?.format ?? "bdi"
}

export function mobileShareFormat(): ExportFormat {
  if (appState.archive?.format === "bda" || appState.archive?.format === "ssf" || appState.archive?.format === "sxi") return appState.archive.format
  if (isIOSWeb()) return "bdi"
  if (isAndroidTauri() || isAndroidWeb()) return "bds"
  return currentExportFormat()
}

// Save dialogs use each input method's name for its own package format.
export function exportTargetLabel(format: ExportFormat): string {
  return format === "sxi" ? "手心皮肤" : format === "ssf" ? "搜狗皮肤" : `${format.toUpperCase()} 皮肤`
}

async function exportForSave(format: ExportFormat) {
  const archive = appState.archive
  if (!archive) throw new Error("当前没有可保存的皮肤")
  const revision = archive.revision
  const result = await exportArchive(format)
  if (result && appState.archive === archive) return { ...result, archive, revision }
}

async function saveNative(saveAs: boolean, format: ExportFormat, suggestedName: string): Promise<boolean> {
  if (!appState.archive) throw new Error("当前没有可保存的皮肤")
  const archive = appState.archive
  const originalPath = appState.currentPath
  const stillCurrent = () => appState.archive === archive && appState.currentPath === originalPath
  await appState.sourceWorkspaceCreation
  if (!stillCurrent()) return false
  const exported = await exportForSave(format)
  if (!exported || !stillCurrent()) return false
  let path = originalPath
  if (saveAs || exported.converted || !path || (!path.startsWith("content://") && exportFormatFromPath(path) !== format)) {
    const written = await writeToChosenFile(suggestedName, exported.bytes, exportTargetLabel(format))
    if (!written) return false
    path = written
  } else {
    try {
      await writeNativePath(path, exported.bytes)
    } catch (error) {
      // 别的应用打开过来的文件只给了读权限，先请用户在系统选择器里授权写入原文件。
      if (!isAndroidTauri() || !path.startsWith("content://") || !/Permission Denial/i.test(String(error))) throw error
      logShareExport(`需要重新授权写入\n${operationErrorLog(error)}`, "WARN")
      const granted = await ask({
        title: "需要写入权限",
        detail: "系统只允许读取这个皮肤文件。请在接下来打开的文件选择器中再次选中它，授权后保存会写回原文件。",
        actions: [{ value: "cancel", label: "取消" }, { value: "grant", label: "去授权", variant: "primary" }],
      }) === "grant"
      const authorized = granted ? await (await import("./native-picker")).pickAndroidSkinFile(path) : undefined
      if (!authorized) return false
      await writeNativePath(authorized, exported.bytes)
      path = authorized
    }
  }
  if (!stillCurrent()) return false
  if (!exported.converted) {
    const firstSave = appState.unsavedNew
    const changedPath = appState.currentPath !== path
    if (changedPath && appState.sourceWorkspacePath) {
      await flushSourceAutosave()
      if (!stillCurrent()) return false
    }
    appState.currentPath = path
    appState.unsavedNew = false
    // The written file's baked images are not part of the document; the next save starts from the document again.
    exported.archive.markSaved(exported.document, format, exported.revision)
    documentName.textContent = documentNameForPath(path, exported.archive)
    if (firstSave || changedPath) {
      if (changedPath && !firstSave) {
        await activateSourceWorkspace("")
        if (appState.archive !== archive || appState.currentPath !== path) return false
      }
      recordRecentFile(path, documentName.textContent, appState.sourceWorkspacePath, appState.currentTemplatePath)
      if (!appState.sourceWorkspacePath) startSourceWorkspace(exported.archive, path, documentName.textContent)
    }
    appState.currentTemplatePath = ""
    updateDirty()
  }
  return true
}

// Android hands out content:// URIs whose last segment is an encoded document id, not a file name.
export function documentNameForPath(path: string, archive: SkinArchive): string {
  return path.startsWith("content://")
    ? skinFileName(archive.infoField("Name"), archive.format)
    : path.split(/[\\/]/).pop() || "未命名皮肤"
}

export async function writeNativePath(path: string, bytes: Uint8Array, report = true): Promise<void> {
  if (report) {
    updateFileOperationProgress(90, "正在写入文件…")
    logShareExport(`客户端写入：${bytes.byteLength} bytes · ${path.startsWith("content://") ? "SAF" : "本地文件"}`)
  }
  if (path.startsWith("content://")) {
    const { writeFile } = await import("@tauri-apps/plugin-fs")
    await writeFile(path, bytes)
  } else if (isAndroidTauri()) {
    const { invoke } = await import("@tauri-apps/api/core")
    await invoke("write_file", { path, data: bytes })
  } else {
    const { invokeBinary } = await import("../native-binary.ts")
    await invokeBinary("write_binary_file", bytes, { path })
  }
  if (report) {
    logShareExport("客户端已确认写入")
    showFileOperationResult(`保存位置：${path}`)
  }
}

export async function writeToChosenFile(
  filename: string,
  bytes: Uint8Array,
  description = "文件",
  downloadPrompt?: string,
): Promise<string | undefined> {
  logShareExport(`输出文件：${filename} · ${bytes.byteLength} bytes`)
  const extension = filename.match(/\.([^.\\/]+)$/)?.[1]
  if (isTauri()) {
    logShareExport("正在打开系统保存窗口")
    let path: string | null
    try {
      const { save } = await import("@tauri-apps/plugin-dialog")
      path = await save({
        title: "保存文件",
        defaultPath: filename,
        filters: extension ? [{ name: description, extensions: [extension] }] : undefined,
      })
    } catch (error) {
      // The Android picker rejects instead of resolving null when it is dismissed.
      if (/cancel/i.test(String(error))) return
      throw error
    }
    if (!path) return
    await writeNativePath(path, bytes)
    return path
  }
  const mobileWeb = isAndroidWeb() || isIOSWeb()
  const picker = !mobileWeb && (window as typeof window & {
    showSaveFilePicker?: (options: {
      suggestedName: string
      types?: Array<{ description: string; accept: Record<string, string[]> }>
    }) => Promise<BrowserSaveFileHandle>
  }).showSaveFilePicker
  const downloadBytes = async (retry = false) => {
    updateFileOperationProgress(downloadPrompt ? 92 : 90, "正在准备下载…")
    logShareExport("输出方式：浏览器下载")
    const link = document.createElement("a")
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "application/octet-stream" }))
    link.href = url
    link.download = filename
    if (mobileWeb || downloadPrompt) {
      link.textContent = "下载"
      const tapped = await waitForTap(downloadPrompt ?? `${filename} 已生成，请点按下载。若内置浏览器不支持下载，请改用 Chrome、Safari 或键设客户端。`, link)
      if (!tapped) {
        URL.revokeObjectURL(url)
        return
      }
      showFileOperationResult(`文件：${filename}\n请在浏览器的下载列表确认。若未收到文件，请改用 Chrome、Safari 或键设客户端。`, "download-requested")
    } else {
      const download = () => {
        link.hidden = true
        document.body.append(link)
        link.click()
        link.remove()
      }
      if (retry || navigator.userActivation && !navigator.userActivation.isActive) {
        const detail = retry
          ? "无法写入所选位置，轻点“下载”保存已生成的文件"
          : `${filename} 已生成，轻点“下载”继续`
        if (!await waitForTap(detail, "下载", download)) {
          URL.revokeObjectURL(url)
          return
        }
      } else download()
      showFileOperationResult(`文件：${filename}\n保存位置：浏览器下载目录（以浏览器设置为准）`)
    }
    logShareExport("已将下载交给浏览器；未验证文件落盘")
    // The browser may read the URL after the click handler returns.
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return filename
  }
  if (!picker || downloadPrompt) return downloadBytes()
  let file: BrowserSaveFileHandle | undefined
  const pick = async () => {
    logShareExport("正在打开浏览器文件选择器（showSaveFilePicker）")
    try {
      file = await picker.call(window, {
        suggestedName: filename,
        types: extension ? [{
          description,
          accept: { "application/octet-stream": [`.${extension}`] },
        }] : undefined,
      })
      return true
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false
      throw error
    }
  }
  // 转换和确认可能耗尽浏览器的点击授权，重新点击后再打开系统保存窗口。
  if (navigator.userActivation && !navigator.userActivation.isActive) {
    if (!await waitForTap(`${filename} 已生成，轻点“保存”选择保存位置`, "保存", pick)) return
  } else if (!await pick()) return
  if (!file) return
  updateFileOperationProgress(90, "正在写入文件…")
  let writable: Awaited<ReturnType<BrowserSaveFileHandle["createWritable"]>> | undefined
  try {
    logShareExport("正在打开写入流（createWritable）")
    writable = await file.createWritable()
    await writable.write(bytes)
    logShareExport(`已写入 ${bytes.byteLength} bytes，正在提交（close）`)
    await writable.close()
    logShareExport("浏览器已确认写入")
  } catch (error) {
    await writable?.abort?.().catch(() => undefined)
    if (error instanceof DOMException && error.name === "InvalidStateError") {
      logShareExport(`无法直接写入，改用浏览器下载\n${operationErrorLog(error)}`, "WARN")
      return downloadBytes(true)
    }
    throw error
  }
  showFileOperationResult(`文件：${file.name}\n保存位置：浏览器中选择的文件夹`)
  return file.name
}

async function downloadArchive(format: ExportFormat, suggestedName: string): Promise<boolean> {
  if (!appState.archive) throw new Error("当前没有可保存的皮肤")
  const exported = await exportForSave(format)
  if (!exported) return false
  const path = await writeToChosenFile(suggestedName, exported.bytes, exportTargetLabel(format))
  if (!path) return false
  // Downloads are handed to the browser. On mobile, the host may silently discard them.
  if (!isAndroidWeb() && !isIOSWeb() && !exported.converted && appState.archive === exported.archive) {
    appState.currentPath = path
    documentName.textContent = path
    exported.archive.markSaved(exported.document, format, exported.revision)
    appState.unsavedNew = false
    updateDirty()
  }
  return true
}

export async function saveArchive(
  saveAs: boolean,
  format: ExportFormat,
  targetBdaPlatform?: Exclude<BdaPlatform, "unknown">,
): Promise<boolean> {
  flushNumberInputWheel()
  const currentName = documentName.textContent?.trim() ?? ""
  const suggestedName = exportName(currentName, format)
  if (targetBdaPlatform) {
    const exported = await exportArchive(format, targetBdaPlatform)
    if (!exported) return false
    return Boolean(await writeToChosenFile(
      suggestedName,
      exported.bytes,
      `${targetBdaPlatform === "ios" ? "iOS" : "Android"} BDA 皮肤`,
    ))
  }
  return isTauri()
    ? saveNative(saveAs, format, suggestedName)
    : downloadArchive(format, suggestedName)
}
