import { resetPreviewViewport, setPreviewPanLocked } from "./preview-render"
import { clientLog, flushClientLogs } from "../client-log.ts"
import { showSkinLoadProgress, showFileOperationProgress, showFileOperationResult, acceptDowngrade, waitForInterfacePaint, updateFileOperationProgress, showStatus, showError, runFileOperation, readNativeSkinFile, readBrowserSkinFile, conversionProgress, percentProgress, waitForTap, logShareExport } from "./file-operations"
import { flushSourceAutosave, activateSourceWorkspace, sourceFilesPayload, decodeBase64Archive, sourceArchiveFromFiles } from "./source-workspace"
import { ask } from "./ask.ts"
import { appState } from "./state"
import { releaseKeySound, keySoundBuffers, sourceDirectoryEnabledBySettings, isTauri, isAndroidTauri, exportTargets, LAST_SOURCE_WORKSPACE_KEY, isIOSWeb, isAndroidWeb, syncMobileShareLabel, mobileLayoutQuery, mobilePortraitQuery } from "./canvas-interaction"
import { SkinArchive } from "../skin.ts"
import { releaseEmbeddedFonts } from "../atlas.ts"
import { prefixedSourcePath } from "../source-tree.ts"
import { exportFormatFromPath, exportName, skinFileName, summarizeWarnings, type ExportFormat } from "../export.ts"
import { bdaCompatibilityWarnings, bdaPlatform, type BdaPlatform, convertBdaPlatform } from "../bda-platform.ts"
import { releaseImagePreviewURL } from "../image-preview.ts"
import { clearImageSlicePicker } from "./image-pickers"
import { aiDesignStatus, aiDesignPanel, aiSessions, aiNewSession, theme, mode, device, canvasBackground, canvasWrap, documentName, saveButton, layout } from "./dom"
import { setAiDesignDraft, syncAiDesignContext } from "./ai-panel"
import { applyModeState, syncSegmentedControls, setMobilePane } from "./mobile-layout"
import { canvasDeviceValue, type CanvasBackground } from "../canvas-background.ts"
import { bakeExportedFonts, offerBakedFontRestore } from "./font-bake-export"
import { composeAtlasPng } from "../ssf/ssf-png.ts"
import { completeBdsPackage } from "../bds-package.ts"
import { invokeBinary } from "../native-binary.ts"
import { updateHistoryButtons, updateDirty, prepareDocumentReplacement } from "./edit-history"
import { fileRetentionLimit, recentSourceForPath, recentTemplateForSource, recordRecentFile } from "./recent-files"
import { dismissLayoutOverview } from "./layout-overview"
import { renderFiles } from "./file-tree"
import { bdaAvailableLayoutPaths, preferredPath, isBdaLayoutPath } from "./bda-documents"
import { selectFile } from "./navigation"
import { invoke } from "@tauri-apps/api/core"
import { open, save } from "@tauri-apps/plugin-dialog"
import { type SourceFilePayload, type BrowserSaveFileHandle, type RecentFile } from "./types"
import { readFile, writeFile } from "@tauri-apps/plugin-fs"
import { flushNumberInputWheel } from "../number-input-wheel.ts"
import { loadBdaBase, operationErrorLog } from "../operations.ts"
import { isSsfPath, looksLikeSsf } from "../ssf/ssf-package.ts"
import { convertLegacyToBda, convertSsfDocument, exportSsf, ssfDocumentBytes } from "../ssf/ssf-convert.ts"
import { rebuildSsfPreview, ssfTemplates } from "./ssf-preview"
import { isSsfBoardPath } from "./ssf-documents"
import { isSxiBoardAddress, preferredPalmBoard, sxiPointer } from "./sxi-documents"
import { boardFileName } from "../palm/sxi-layout.ts"
import { availableSkinThemes } from "./config-context"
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
  if (showSkinLoadProgress(sizeBytes)) await waitForInterfacePaint()
  let nextArchive: SkinArchive
  try {
    updateFileOperationProgress(18, "正在解析皮肤包…")
    nextArchive = bytes instanceof SkinArchive ? bytes : await SkinArchive.openAsync(
      bytes,
      exportFormatFromPath(displayName || path),
      appState.fileOperationProgressVisible
        ? (progress) => updateFileOperationProgress(18 + progress * 32, `正在解析皮肤包… ${Math.round(progress * 100)}%`)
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
  await offerBakedFontRestore(nextArchive)
  if (nextArchive.format === "bda" && !appState.bdaBase) {
    updateFileOperationProgress(52, "正在加载 BDA 基础布局…")
    appState.bdaBase = await SkinArchive.openAsync(await loadBdaBase())
  }
  if (nextArchive.format === "ssf") {
    updateFileOperationProgress(52, "正在生成搜狗皮肤预览…")
    await ssfTemplates()
  }
  const bdaWarnings = bdaCompatibilityWarnings(nextArchive)
  if (bdaWarnings.length) clientLog.info("bda.compatibility.warning", { warnings: bdaWarnings.join("；") })
  updateFileOperationProgress(55, "正在建立编辑工作区…")
  releaseKeySound()
  keySoundBuffers.clear()
  await flushSourceAutosave()
  await activateSourceWorkspace("", "")
  appState.sourceWorkspacePendingArchive = undefined
  appState.assetURL = releaseImagePreviewURL(appState.assetURL)
  clearImageSlicePicker()
  if (appState.archive && appState.archive !== nextArchive) releaseEmbeddedFonts(appState.archive)
  appState.sourceImageTarget = undefined
  appState.archive = nextArchive
  appState.resourceStyleType = "all"
  appState.resourceUsageFilter = "all"
  appState.resourceCatalog = ""
  appState.selectedResourceCatalogItem = ""
  appState.resourcePageStatistics = undefined
  const ssfWarnings = rebuildSsfPreview()
  if (ssfWarnings.length) clientLog.info("ssf.preview.warning", { warnings: ssfWarnings.join("；") })
  appState.aiDesignConversationTarget = nextArchive
  appState.aiSessions = []
  appState.aiSessionId = ""
  appState.aiDesignConversation = []
  aiDesignStatus.textContent = ""
  aiDesignPanel.dataset.state = "idle"
  setAiDesignDraft(undefined)
  appState.aiChatController?.clear()
  aiSessions.hidden = true
  aiNewSession.setAttribute("aria-expanded", "false")
  appState.sourceTransfer = undefined
  const availableThemes = availableSkinThemes()
  if (!availableThemes.includes(theme.value)) theme.value = availableThemes[0] ?? "light"
  syncSegmentedControls()
  canvasWrap.dispatchEvent(new Event("preview-document-reset"))
  setPreviewPanLocked(localStorage.getItem("default-canvas-locked") !== "false")
  const preferredDevice = localStorage.getItem("default-device")
  const initialDevice = preferredDevice === "canvas" ? canvasDeviceValue(canvasBackground.value as CanvasBackground) : preferredDevice
  if (initialDevice && Array.from(device.options).some((option) => option.value === initialDevice)) device.value = initialDevice
  resetPreviewViewport(mobileLayoutQuery.matches)
  if (mobilePortraitQuery.matches) mode.value = "preview"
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
  syncAiDesignContext()
  if (!isNew && isTauri() && path) recordRecentFile(path, documentName.textContent, existingSourceWorkspace)
  saveButton.disabled = false
  for (const button of exportTargets) button.disabled = false
  syncMobileShareLabel()
  updateFileOperationProgress(68, "正在生成文件列表…")
  await waitForInterfacePaint()
  renderFiles()
  const bdaLayouts = bdaAvailableLayoutPaths()
  appState.layoutPath = appState.archive.format === "bda" && !bdaLayouts.includes(preferredPath())
    ? bdaLayouts[0] ?? preferredPath()
    : appState.archive.format === "sxi" ? preferredPalmBoard() ?? preferredPath()
    : preferredPath()
  const palmBoard = sxiPointer(appState.layoutPath)
  appState.previewReturnName = palmBoard ? boardFileName(palmBoard[3]) : appState.layoutPath.split("/").pop() ?? layout.value
  const initial = appState.archive.format === "bda" && isBdaLayoutPath(appState.layoutPath)
    ? appState.layoutPath
    : appState.archive.names().includes(appState.layoutPath) || isSsfBoardPath(appState.layoutPath) || isSxiBoardAddress(appState.layoutPath)
      ? appState.layoutPath
      : (isNew ? nextArchive.names().find(name => /\/skin\/(?:port|land)\/(?!gen\.ini$)[^/]+\.ini$/i.test(name)) : undefined)
        ?? nextArchive.names().find(name => nextArchive.isText(name))
  if (initial) {
    appState.layoutPath = initial
    updateFileOperationProgress(82, "正在生成皮肤预览…")
    selectFile(initial)
  }
  applyModeState()
  setMobilePane("canvas")
  updateFileOperationProgress(92, "正在连接源码工作区…")
  await activateSourceWorkspace(existingSourceWorkspace, sourcePrefix)
  if (!isNew && path && !existingSourceWorkspace) startSourceWorkspace(nextArchive, path, documentName.textContent)
  updateDirty()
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

export async function openNative(): Promise<boolean> {
  const path = isAndroidTauri() ? await pickAndroidSkinFile() : await open({
    multiple: false,
    filters: [{ name: "输入法皮肤与 PSD 设计稿", extensions: ["bdi", "bds", "bda", "ssf", "mssf", "sxi", "it", "itx", "psd"] }],
  })
  if (typeof path !== "string") return false
  if (!(await prepareDocumentReplacement("open"))) return false
  await loadNativePath(path)
  return true
}
/** 安卓选文件并持久授予读写权限，保存才能写回；取消时返回 undefined。 */
async function pickAndroidSkinFile(initialUri?: string): Promise<string | undefined> {
  try {
    return await invoke<string>("pick_skin_file", { initialUri })
  } catch (error) {
    if (/cancel/i.test(String(error))) return
    throw error
  }
}
function themeFolderPrefix(name: string, files: readonly { path: string }[]): string {
  if (name !== "light" && name !== "dark" || files.some(file => /^(light|dark)\//.test(file.path))) return ""
  return files.some(file => /^(?:skin\/)?(?:port|land)\//.test(file.path)) ? `${name}/` : ""
}
/** skinPath 非空时表示从最近皮肤打开：保存仍写回原皮肤文件，并沿用这个源码目录。 */
export async function loadSourceWorkspace(path: string, skinPath = "", template?: RecentFile): Promise<boolean> {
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
  const sourceArchive = sourceArchiveFromFiles(sourceFiles)
  const connected = !template || sourceDirectoryEnabledBySettings()
  await loadArchive(sourceArchive, skinPath, Boolean(template), connected ? path : "", skinPath || template ? "" : name, sourcePrefix)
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
  await runFileOperation("恢复上次皮肤源码", async () => {
    try {
      return await loadSourceWorkspace(lastSourceWorkspace, "", recentTemplateForSource(lastSourceWorkspace))
    } catch (error) {
      localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
      throw error
    }
  })
}
export const UNSUPPORTED_SKIN_MESSAGE = "仅支持输入法皮肤文件或键设导出的 .psd 设计稿"
/** Opens a skin file's bytes; a Sogou skin is unpacked first when it uses the encrypted container. */
export async function openSkinBytes(bytes: Uint8Array, path: string): Promise<boolean> {
  // Android pickers return content:// URIs without the file name, so the bytes decide there.
  if (/\.psd$/i.test(path) || path.startsWith("content://") && bytes[0] === 0x38) {
    const { importSkinPsd, isPsdFile } = await import("../psd-skin-import.ts")
    if (/\.psd$/i.test(path) || isPsdFile(bytes)) {
      const name = path.startsWith("content://") ? "PSD 皮肤" : path.split(/[\\/]/).pop()!.replace(/\.psd$/i, "")
      showFileOperationProgress()
      updateFileOperationProgress(6, "正在读取 PSD 图层…")
      await waitForInterfacePaint()
      const archive = await importSkinPsd(bytes, name, async (done, total) => {
        updateFileOperationProgress(8 + 8 * done / total, `正在生成皮肤布局：${done} / ${total}`)
        await waitForInterfacePaint()
      })
      await loadArchive(archive, "", true, "", name)
      return true
    }
  }
  const ssf = isSsfPath(path) || (path.startsWith("content://") && looksLikeSsf(bytes))

  await loadArchive(ssf ? await ssfDocumentBytes(bytes) : bytes, path)
  return true
}

export async function loadNativePath(path: string): Promise<boolean> {
  if (!isSupportedSkinPath(path)) throw new Error(UNSUPPORTED_SKIN_MESSAGE)
  await appState.sourceWorkspaceCreation
  const workspace = sourceDirectoryEnabledBySettings() ? recentSourceForPath(path) : undefined
  if (workspace) {
    try {
      return await loadSourceWorkspace(workspace, path)
    } catch {
      // The source directory may have been moved or pruned; reopen the original skin.
    }
  }
  const bytes = path.startsWith("content://")
    ? await readFile(path)
    : await readNativeSkinFile(path)
  return openSkinBytes(bytes, path)
}

export function isSupportedSkinPath(path: string): boolean {
  return path.startsWith("content://") || /\.(bdi|bds|bda|m?ssf|sxi|it|itx|psd)$/i.test(path)
}

export async function loadDroppedFile(file: File): Promise<boolean> {
  if (!isSupportedSkinPath(file.name)) return false
  if (!(await prepareDocumentReplacement("open"))) return false
  return openSkinBytes(await readBrowserSkinFile(file), file.name)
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
function exportTargetLabel(format: ExportFormat): string {
  return format === "sxi" ? "手心皮肤" : format === "ssf" ? "搜狗皮肤" : `${format.toUpperCase()} 皮肤`
}

/**
 * `bytes` is the file to write. `document` is the same package before the steps that only the written
 * file gets (labels cut into images, atlases): what the open document corresponds to.
 */
type ExportResult = { bytes: Uint8Array; document: Uint8Array; converted: boolean; warnings: string[] }
type PackagedResult = Omit<ExportResult, "document">

/** 导出百度皮肤时切片按键文字；BDS 另补齐百度安卓启用前检查的结构。 */
export async function exportArchive(format: ExportFormat, targetBdaPlatform?: Exclude<BdaPlatform, "unknown">): Promise<ExportResult | undefined> {
  showFileOperationProgress()
  await waitForInterfacePaint()
  logShareExport(`格式：${appState.archive?.format.toUpperCase() ?? "未打开皮肤"} → ${format.toUpperCase()}${targetBdaPlatform ? ` (${targetBdaPlatform})` : ""}`)
  const packaged = await exportArchiveBytes(format, targetBdaPlatform)
  const result: ExportResult = { ...packaged, document: packaged.bytes, warnings: summarizeWarnings(packaged.warnings) }
  logShareExport(`初始皮肤包：${result.bytes.byteLength} bytes · ${result.converted ? "已转换" : "未转换"} · ${result.warnings.length} 项警告`)
  for (const warning of result.warnings) logShareExport(warning, "WARN")
  if (result.converted && !await acceptDowngrade(`转换为${exportTargetLabel(format)}时将降级以下内容`, result.warnings)) return
  if (format !== "bds" && format !== "bdi") return result
  updateFileOperationProgress(88, "正在检查字体兼容性…")
  await waitForInterfacePaint()
  const archive = SkinArchive.open(result.bytes, format)
  await bakeExportedFonts(archive)
  if (format === "bds") {
    updateFileOperationProgress(88, "正在适配并打包 BDS 图片…")
    await waitForInterfacePaint()
    await completeBdsPackage(archive, composeAtlasPng)
  }
  updateFileOperationProgress(89, "正在压缩最终皮肤包…")
  const bytes = await archive.toBytesAsync(format)
  logShareExport(`最终皮肤包：${bytes.byteLength} bytes`)
  return { ...result, bytes }
}

const convertBdaArchive = (...args: Parameters<typeof import("../bda-convert.ts").convertBdaArchive>) =>
  import("../bda-convert.ts").then((mod) => mod.convertBdaArchive(...args))
const buildSxiZipAsync = (...args: Parameters<typeof import("../palm/palm-export.ts").buildSxiZipAsync>) =>
  import("../palm/palm-export.ts").then((mod) => mod.buildSxiZipAsync(...args))

async function exportArchiveBytes(format: ExportFormat, targetBdaPlatform?: Exclude<BdaPlatform, "unknown">): Promise<PackagedResult> {
  if (!appState.archive) throw new Error("当前没有可保存的皮肤")
  if (appState.aiDraftPreview) throw new Error("请先应用或丢弃 AI 修改草稿")
  updateFileOperationProgress(22, `正在生成 ${format.toUpperCase()} 皮肤包…`)
  await waitForInterfacePaint()
  if (appState.archive.format === "ssf" && format === "sxi" || appState.archive.format === "sxi" && format === "ssf") {
    const report = conversionProgress(22, 78, `正在转换为${exportTargetLabel(format)}…`)
    await report(0.2)
    const { convertSsfSxi } = await import("../palm/ssf-sxi-convert.ts")
    const result = await convertSsfSxi(
      appState.archive,
      appState.archive.format === "ssf" ? await ssfTemplates() : undefined,
      (fraction, detail) => report(0.2 + fraction * 0.8, detail),
    )
    return { bytes: result.bytes, converted: true, warnings: result.warnings }
  }
  if (format === "sxi" && appState.archive.format !== "sxi") {
    const report = conversionProgress(22, 78, "正在导出手心皮肤…")
    await report(0)
    let source: SkinArchive = appState.archive
    const warnings: string[] = []
    // `.sxi` is INI-based, so a BDA source needs the official INI base layout first.
    if (appState.archive.format === "bda") {
      if (!appState.bdaBase) throw new Error("无法加载 BDA 官方基础布局")
      await report(0.45, "正在转换 BDA 配置…")
      const converted = await convertBdaArchive(appState.archive, appState.bdaBase)
      source = converted.archive
      warnings.push(...converted.warnings)
    }
    // 转换已经走过前一段；手心打包自己从 0 报到 1，接在它后面继续推进同一根进度条。
    // 打包流程本身每隔几毫秒让出主线程，进度更新不必再等两帧，否则大皮肤会多等一两秒。
    const start = source === appState.archive ? 0.2 : 0.45
    const update = percentProgress(22, 78, "正在导出手心皮肤…")
    const result = await buildSxiZipAsync(source, async (fraction, detail) => update(start + fraction * (1 - start), detail))
    return { bytes: result.bytes, converted: true, warnings: [...warnings, ...result.warnings] }
  }
  if (format === "bda" && appState.archive.format !== "bda") {
    const report = conversionProgress(22, 80, "正在准备 BDA 模板…")
    await report(0.02)
    const templates = await ssfTemplates()
    await report(0.15, "正在转换 BDA 配置…")
    const result = appState.archive.format === "ssf"
      ? await convertSsfDocument(appState.archive, format, templates, (fraction, detail) => report(0.15 + fraction * 0.8, detail))
      : appState.archive.format === "sxi"
        ? await (await import("../palm/sxi-to-baidu.ts")).convertSxiToBda(appState.archive, templates.bda)
        : await convertLegacyToBda(appState.archive, templates.bda)
    if (appState.archive.format === "bdi" || appState.archive.format === "bds") {
      result.warnings.unshift("新版 BDA 使用官方面板布局，原皮肤的按键位置、自定义布局和手势可能无法保留")
    }
    if (targetBdaPlatform !== "ios") return { ...result, converted: true }
    await report(0.97, "正在生成 iOS BDA 皮肤包…")
    const bytes = await convertBdaPlatform(SkinArchive.open(result.bytes, "bda"), "ios").toBytesAsync()
    return { ...result, bytes, converted: true }
  }
  if (appState.archive.format === "ssf" && (format === "bdi" || format === "bds")) {
    const report = conversionProgress(22, 80, `正在准备 ${format.toUpperCase()} 模板…`)
    await report(0.02)
    const result = await convertSsfDocument(appState.archive, format, await ssfTemplates(), (fraction, detail) => report(0.05 + fraction * 0.9, detail))
    return { ...result, converted: true }
  }
  if (appState.archive.format === "sxi" && (format === "bdi" || format === "bds")) {
    await conversionProgress(22, 80, `正在转换为 ${format.toUpperCase()}…`)(0.2)
    const { convertSxiToBaidu } = await import("../palm/sxi-to-baidu.ts")
    return { ...await convertSxiToBaidu(appState.archive, format), converted: true }
  }
  if (format === "ssf") {
    if (appState.archive.format === "ssf") {
      return { bytes: await appState.archive.toBytesAsync("ssf"), converted: false, warnings: [] }
    }
    const report = conversionProgress(22, 78, "正在导出搜狗皮肤…")
    await report(0.3)
    // 官方骨架的按键尺寸决定导出图要保留多少像素；模板取不到时退回原尺寸。
    const sogouTemplate = await ssfTemplates().then((templates) => templates.sogou, () => undefined)
    const result = await exportSsf(appState.archive, appState.bdaBase, sogouTemplate)
    return { bytes: result.bytes, converted: true, warnings: result.warnings }
  }
  if (appState.archive.format === "bda" && format === "bda" && targetBdaPlatform) {
    const report = conversionProgress(22, 78, `正在生成 ${format.toUpperCase()} 皮肤包…`)
    await report(0.3)
    const result = convertBdaPlatform(appState.archive, targetBdaPlatform)
    return { bytes: await result.toBytesAsync(), converted: true, warnings: bdaCompatibilityWarnings(appState.archive) }
  }
  if (format === "it" || format === "itx") {
    throw new Error(`暂不支持导出为 ${format.toUpperCase()} 皮肤包（仅支持导入）`)
  }
  if (appState.archive.format !== "bda" || format === "bda" || format === "sxi") {
    updateFileOperationProgress(35, `正在打包 ${format.toUpperCase()} 皮肤包…`)
    await waitForInterfacePaint()
    const soundWarnings: string[] = []
    const adjustments: string[] = []
    const bytes = await appState.archive.toBytesAsync(format, soundWarnings, adjustments)
    reportExportWarnings(soundWarnings, adjustments)
    return { bytes, converted: false, warnings: [...adjustments, ...soundWarnings] }
  }
  if (!appState.bdaBase) throw new Error("无法加载 BDA 官方基础布局")
  const report = conversionProgress(22, 80, "正在转换 BDA 配置…")
  await report(0.2)
  const result = await convertBdaArchive(appState.archive, appState.bdaBase, format as "bdi" | "bds")
  await report(0.6, `正在压缩 ${format.toUpperCase()} 皮肤包…`)
  const soundWarnings: string[] = []
  const bytes = await result.archive.platformBytesAsync(format as "bdi" | "bds", soundWarnings)
  reportExportWarnings(soundWarnings)
  return { bytes, converted: true, warnings: [...result.warnings, ...soundWarnings] }
}

function reportExportWarnings(sounds: string[], adjustments: string[] = []): void {
  if (!sounds.length && !adjustments.length) return
  clientLog.info("export.warnings", { sounds: sounds.length, adjustments: adjustments.length, detail: [...adjustments, ...sounds].join("; ") })
}

async function exportForSave(format: ExportFormat) {
  const archive = appState.archive
  if (!archive) throw new Error("当前没有可保存的皮肤")
  const revision = archive.revision
  const result = await exportArchive(format)
  return result && { ...result, archive, revision }
}

async function saveNative(saveAs: boolean, format: ExportFormat, suggestedName: string): Promise<boolean> {
  if (!appState.archive) throw new Error("当前没有可保存的皮肤")
  await appState.sourceWorkspaceCreation
  const exported = await exportForSave(format)
  if (!exported) return false
  let path = appState.currentPath
  if (saveAs || !path || (!path.startsWith("content://") && exportFormatFromPath(path) !== format)) {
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
      const authorized = granted ? await pickAndroidSkinFile(path) : undefined
      if (!authorized) return false
      await writeNativePath(authorized, exported.bytes)
      path = authorized
    }
  }
  if (!exported.converted && appState.archive === exported.archive) {
    const firstSave = appState.unsavedNew
    const changedPath = appState.currentPath !== path
    if (changedPath && appState.sourceWorkspacePath) await flushSourceAutosave()
    appState.currentPath = path
    appState.unsavedNew = false
    // The written file's baked images are not part of the document; the next save starts from the document again.
    exported.archive.markSaved(exported.document, format, exported.revision)
    documentName.textContent = documentNameForPath(path, exported.archive)
    if (firstSave || changedPath) {
      if (changedPath && !firstSave) await activateSourceWorkspace("")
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
    await writeFile(path, bytes)
  } else if (isAndroidTauri()) {
    await invoke("write_file", { path, data: bytes })
  } else {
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
): Promise<string | undefined> {
  logShareExport(`输出文件：${filename} · ${bytes.byteLength} bytes`)
  const extension = filename.match(/\.([^.\\/]+)$/)?.[1]
  if (isTauri()) {
    logShareExport("正在打开系统保存窗口")
    let path: string | null
    try {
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
    updateFileOperationProgress(90, "正在准备下载…")
    logShareExport("输出方式：浏览器下载")
    const link = document.createElement("a")
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "application/octet-stream" }))
    link.href = url
    link.download = filename
    if (mobileWeb) {
      link.textContent = "下载"
      const tapped = await waitForTap(`${filename} 已生成，请点按下载。若内置浏览器不支持下载，请改用 Chrome、Safari 或键设客户端。`, link)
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
  if (!picker) return downloadBytes()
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

export async function shareArchiveToMobile(): Promise<boolean> {
  if (!appState.archive) return false
  const ios = isIOSWeb()
  logShareExport(`分享方式：${isAndroidTauri() ? "Android 系统分享" : "Web Share API"}`)
  if (!isAndroidTauri()) {
    showFileOperationProgress()
    if (!navigator.share) {
      throw new Error("当前浏览器不支持系统文件分享")
    }
  }
  // .ssf and .sxi go to the Sogou and Palm apps in their own format; Baidu on iOS reads .bdi and iOS .bda.
  const ownFormat = appState.archive.format === "ssf" || appState.archive.format === "sxi"
  if (ios && !ownFormat && appState.archive.format !== "bdi" && (appState.archive.format !== "bda" || bdaPlatform(appState.archive) !== "ios")) {
    throw new Error("当前格式不支持 iOS，请先打开 .bdi 或 iOS 版 .bda 皮肤")
  }
  const format = mobileShareFormat()
  const exported = await exportArchive(format, format === "bda" ? (isIOSWeb() ? "ios" : "android") : undefined)
  if (!exported) return false
  const currentName = documentName.textContent?.trim() || "皮肤"
  const name = exportName(currentName, format)
  logShareExport(`分享文件：${name} · ${exported.bytes.byteLength} bytes`)
  if (isAndroidTauri()) {
    updateFileOperationProgress(92, "正在交给系统分享…")
    await invoke("share_file", { name, data: exported.bytes })
    logShareExport("系统已接收分享请求")
    return true
  }
  // WebKit shares the file under its name and types it by extension (WKShareSheet), so the .bdi/.bda/.ssf/.sxi
  // suffix decides which input method iOS offers; Baidu declares com.baidu.inputMethod.skinFile for bdt/bdi/bds/bda.
  const file = new File([new Uint8Array(exported.bytes).buffer], name, { type: "application/octet-stream" })
  if (!navigator.share || navigator.canShare && !navigator.canShare({ files: [file] })) {
    throw new Error("当前设备不支持系统文件分享")
  }
  // Only the file: with no URL or text, WebKit adds the title as a string item ahead of the files, and iOS then
  // hides "copy to app" targets such as the input methods, which accept the skin file alone.
  const share = async () => {
    updateFileOperationProgress(92, "正在交给系统分享…")
    try { await navigator.share!({ files: [file] }) }
    catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false
      throw error
    }
    logShareExport("系统已接收分享请求")
    return true
  }
  // Packaging has already awaited asynchronous work. Older iOS versions do not
  // expose userActivation, so always get a fresh tap there before calling share.
  if (ios || navigator.userActivation && !navigator.userActivation.isActive) {
    return waitForTap(`${name} 已生成，轻点“分享”继续`, "分享", share)
  }
  return share()
}
