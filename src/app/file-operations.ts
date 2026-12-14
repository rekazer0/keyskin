import { fileOperationLog, fileOperationLogLines, fileOperationLogExport, fileOperationLogStatus, adbShareButton, shareDialog, shareOperation } from "./dom"
import { appState } from "./state"
import { mobileExportOpen, newButton, openButton, saveButton, mobileShareButton, systemShareButton, eventLog, fileOperationDialog, fileOperationProgress, fileOperationPercent, fileOperationDetail, fileOperationTitle, fileOperationIcon, fileOperationResult, fileOperationClose, fileOperationCancel, workspaceImage, assetImage, deviceShell, workspaceImageFigure, sourceEditor, asset, sourceName, assetBackButton } from "./dom"
import { alphaMask } from "../layout-scan.ts"
import { updatePanelToolButtons } from "./mobile-layout"
import { updateSourceFileActions } from "./source-files"
import { exportTargets, isTauri, LARGE_SKIN_BYTES } from "./canvas-interaction"
import { operationError, operationErrorDetail, operationErrorLog, operationLogText } from "../operations.ts"
import { clientLog, flushClientLogs } from "../client-log.ts"
import { ask } from "./ask.ts"
import { animateProgress, closeDialog, initDisclosureReveal } from "../motion.ts"
import { writeNativePath } from "./archive-io"
import { replaceImagePreviewURL } from "../image-preview.ts"
import { createIcon } from "../icons.ts"
import { type TileRect } from "../tiles.ts"
import { atlasCanvas, workspaceImageEmpty, workspaceImageError } from "./dom"
import { ensureTileEditing } from "./tile-editing-entry"
import { MAX_ARCHIVE_BYTES } from "../skin-zip.ts"

export async function canvasToPngBytes(canvas: HTMLCanvasElement, errorMessage = "PNG 导出失败"): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error(errorMessage)), "image/png")
  })
  return new Uint8Array(await blob.arrayBuffer())
}

export async function resizePng(bytes: Uint8Array, xRatio: number, yRatio: number): Promise<Uint8Array> {
  const bitmap = await pngImage(bytes)
  try {
    const width = Math.max(1, Math.round(bitmap.width * xRatio))
    const height = Math.max(1, Math.round(bitmap.height * yRatio))
    return await composePng(width, height, [{ image: bitmap, rect: [0, 0, width, height] }])
  } finally {
    bitmap.close()
  }
}

export function pngImage(bytes: Uint8Array): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([new Uint8Array(bytes).buffer], { type: "image/png" }))
}

/** A PNG of `width` × `height` with each image (or its `source` part) drawn into its rect, in order. */
export async function composePng(width: number, height: number, layers: ReadonlyArray<{ image: CanvasImageSource; source?: TileRect; rect: TileRect }>): Promise<Uint8Array> {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const context = canvas.getContext("2d")
  for (const { image, source, rect } of layers) {
    if (source) context?.drawImage(image, ...source, ...rect)
    else context?.drawImage(image, ...rect)
  }
  return canvasToPngBytes(canvas, "PNG 缩放失败")
}

// 按面板精确尺寸拉伸素材图
export async function fitPngTo(bytes: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const bitmap = await pngImage(bytes)
  try {
    return await composePng(width, height, [{ image: bitmap, rect: [0, 0, width, height] }])
  } finally {
    bitmap.close()
  }
}

// 复用 fitPngTo 的解码方式，读取像素后只保留 alpha 掩码用于按键网格检测
export async function decodePngMask(bytes: Uint8Array): Promise<{ width: number; height: number; mask: Uint8Array; pixels: Uint8ClampedArray }> {
  const bitmap = await pngImage(bytes)
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d", { willReadFrequently: true })
  try {
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    context?.drawImage(bitmap, 0, 0)
  } finally {
    bitmap.close()
  }
  if (!context) throw new Error("无法读取图片像素")
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  return { width: canvas.width, height: canvas.height, mask: alphaMask(pixels, canvas.width, canvas.height), pixels }
}

function setFileOperationBusy(busy: boolean): void {
  appState.fileOperationRunning = busy
  newButton.disabled = busy
  openButton.disabled = busy
  saveButton.disabled = busy || !appState.archive
  mobileExportOpen.disabled = busy || !appState.archive
  mobileShareButton.disabled = busy || !appState.archive
  systemShareButton.disabled = busy || !appState.archive
  adbShareButton.disabled = busy || !appState.archive
  updatePanelToolButtons()
  updateSourceFileActions()
  for (const button of exportTargets) {
    button.disabled = busy || !appState.archive
  }
}

export function showStatus(text: string, kind: "progress" | "success" = "success"): void {
  eventLog.dataset.kind = kind
  eventLog.textContent = text
}

export function showError(error: unknown, action = "操作"): void {
  const text = operationError(action, error)
  clientLog.error("operation.error", { action }, error)
  void flushClientLogs()
  eventLog.dataset.kind = "error"
  eventLog.textContent = text
  if (isTauri() && !fileOperationDialog.open) {
    void ask({ title: `${action}失败`, detail: text, actions: [{ value: "close", label: "关闭", variant: "primary" }] })
  }
}

function scrollOperationLog(): void {
  const last = fileOperationLogLines.lastElementChild
  if (last && fileOperationDialog.dataset.outcome === "error" && fileOperationDialog.contains(fileOperationLog)) {
    // Start at the original error line, not at the tail of a long stack.
    fileOperationLogLines.scrollTop += last.getBoundingClientRect().top - fileOperationLogLines.getBoundingClientRect().top
  } else fileOperationLogLines.scrollTop = fileOperationLogLines.scrollHeight
}

function attachLogToShareDialog(): void {
  if (fileOperationDialog.dataset.inline !== "true") return
  if (fileOperationLog.hidden || !fileOperationLogLines.childElementCount) return
  fileOperationLog.open = false
  fileOperationLogStatus.before(fileOperationLogExport)
  shareOperation.after(fileOperationLog)
}

let logWired = false
function wireFileOperationLog(): void {
  if (logWired) return
  logWired = true
  initDisclosureReveal(fileOperationLog)
  fileOperationLog.addEventListener("toggle", () => {
    if (fileOperationLog.open) scrollOperationLog()
  })
  fileOperationDialog.addEventListener("close", () => {
    if (appState.fileOperationRunning) return
    appState.fileOperationProgressVisible = false
    attachLogToShareDialog()
  })
  fileOperationLogExport.addEventListener("click", async () => {
    const first = fileOperationLogLines.firstElementChild
    if (!first) return
    const text = Array.from(fileOperationLogLines.children, line => line.textContent).join("\n") + "\n"
    const filename = `keyskin-operation-${new Date().toISOString().replaceAll(":", "-")}.txt`
    const status = (message: string) => {
      if (fileOperationLogLines.firstElementChild !== first) return
      fileOperationLogStatus.textContent = message
      fileOperationLogStatus.hidden = !message
    }
    fileOperationLogExport.disabled = true
    status("")
    try {
      if (isTauri()) {
        const { save } = await import("@tauri-apps/plugin-dialog")
        const path = await save({ title: "导出日志", defaultPath: filename, filters: [{ name: "文本文件", extensions: ["txt"] }] })
        if (!path) return
        await writeNativePath(path, new TextEncoder().encode(text), false)
        status("日志已保存。")
      } else {
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }))
        const link = Object.assign(document.createElement("a"), { href: url, download: filename, hidden: true })
        document.body.append(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
        status("已发起日志下载。")
      }
    } catch (error) {
      status(operationError("导出日志", error))
    } finally {
      fileOperationLogExport.disabled = false
    }
  })
}

export function logShareExport(detail: string, level: "INFO" | "WARN" | "ERROR" = "INFO"): void {
  if (fileOperationLog.hidden || !appState.fileOperationRunning) return
  const entry = ` [${level}] ${operationLogText(detail)}`
  if (fileOperationLogLines.lastElementChild?.lastChild?.textContent === entry) return
  const follow = fileOperationLog.open && fileOperationLogLines.scrollTop + fileOperationLogLines.clientHeight >= fileOperationLogLines.scrollHeight - 1
  const line = document.createElement("div")
  line.append(new Date().toISOString(), entry)
  fileOperationLogLines.append(line)
  if (follow) fileOperationLogLines.scrollTop = fileOperationLogLines.scrollHeight
}

export function updateFileOperationProgress(value: number, detail: string): void {
  const percent = Math.max(0, Math.min(100, value))
  animateProgress(fileOperationProgress, percent, (current) => {
    fileOperationProgress.textContent = `${Math.round(current)}%`
    fileOperationPercent.textContent = fileOperationProgress.textContent
  })
  logShareExport(`${Math.round(percent)}% · ${detail}`)
  fileOperationDetail.textContent = detail
}

export function showSkinLoadProgress(size: number): boolean {
  if (size <= LARGE_SKIN_BYTES) return false
  showFileOperationProgress()
  return true
}

export function showFileOperationProgress(): void {
  appState.fileOperationProgressVisible = true
  if (!fileOperationDialog.open) {
    if (fileOperationDialog.dataset.inline === "true") {
      fileOperationDialog.show()
      fileOperationDialog.scrollIntoView({ block: "nearest" })
    } else fileOperationDialog.showModal()
  }
}

function showFileOperationCompatibility(title: string, warnings: string[]): void {
  logShareExport(`等待确认 ${warnings.length} 项兼容性警告：${title}`)
  fileOperationTitle.textContent = "兼容性确认"
  fileOperationResult.replaceChildren(...warnings.map(text => Object.assign(document.createElement("p"), { textContent: text })))
  fileOperationResult.hidden = false
  fileOperationDetail.textContent = `有 ${warnings.length} 项内容需要确认 · ${title}。原始皮肤保持不变`
}

/** 转换会降级内容时先问一次；没有降级时直接继续。 */
export async function acceptDowngrade(title: string, warnings: string[]): Promise<boolean> {
  if (!warnings.length) return true
  clientLog.info("export.downgrade", { count: warnings.length, detail: warnings.join("；") })
  showFileOperationCompatibility(title, warnings)
  fileOperationDialog.dataset.stage = "compatibility"
  const accepted = await waitForTap(fileOperationDetail.textContent ?? title, "确认并继续")
  logShareExport(accepted ? "已确认兼容性警告" : "已取消兼容性确认")
  delete fileOperationDialog.dataset.stage
  fileOperationResult.hidden = true
  fileOperationResult.textContent = ""
  return accepted
}

export function showFileOperationResult(detail: string, outcome?: "download-requested"): void {
  if (outcome) fileOperationDialog.dataset.resultKind = outcome
  fileOperationResult.textContent = detail
  fileOperationResult.hidden = false
  const filename = /^文件：([^\n]+)/.exec(detail)?.[1]
  if (filename) fileOperationDialog.dataset.resultFile = filename
}

export async function readBrowserSkinFile(file: File): Promise<Uint8Array> {
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("皮肤文件超过 64 MB")
  if (!showSkinLoadProgress(file.size)) return new Uint8Array(await file.arrayBuffer())
  const output = new Uint8Array(file.size)
  const reader = file.stream().getReader()
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      output.set(value, offset)
      offset += value.length
      updateFileOperationProgress(2 + offset / file.size * 16, `正在读取皮肤文件… ${Math.round(offset / file.size * 100)}%`)
    }
  } finally {
    reader.releaseLock()
  }
  return output
}

export async function readNativeSkinFile(path: string): Promise<Uint8Array> {
  const { invoke, Channel } = await import("@tauri-apps/api/core")
  const size = await invoke<number>("skin_file_size", { path })
  if (showSkinLoadProgress(size)) {
    updateFileOperationProgress(2, "正在读取皮肤文件… 0%")
    await waitForInterfacePaint()
  }
  const progress = new Channel<[number, number]>()
  progress.onmessage = ([loaded, total]) => {
    if (!appState.fileOperationProgressVisible) return
    updateFileOperationProgress(2 + loaded / total * 16, `正在读取皮肤文件… ${Math.round(loaded / total * 100)}%`)
  }
  // 后端直接回传二进制，避免 Vec<u8> 被序列化成 JSON 数字数组。
  return new Uint8Array(await invoke<ArrayBuffer>("read_skin_file", { path, progress }))
}

export function waitForInterfacePaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

export async function runFileOperation(
  action: string,
  operation: () => boolean | Promise<boolean>,
  cancelOperation?: () => void | Promise<void>,
): Promise<void> {
  wireFileOperationLog()
  if (appState.fileOperationRunning) {
    // 拖入、最近打开、模板卡片在上一个操作结束前也能触发：给出提示，不再静默忽略。
    showStatus(`正在${appState.currentFileOperation}，请稍后再${action}`, "progress")
    return
  }
  const returnToEditor = ["分享皮肤", "系统分享", "分享到 ADB"].includes(action)
  const keepResult = ["保存", "另存为", "导出"].includes(action)
  const logged = keepResult || returnToEditor
  const inline = shareDialog.open && logged
  fileOperationResult.before(fileOperationLog)
  fileOperationClose.before(fileOperationLogExport)
  fileOperationLog.hidden = !logged
  fileOperationLog.open = false
  fileOperationLogLines.replaceChildren()
  fileOperationLogStatus.hidden = true
  fileOperationDialog.dataset.inline = String(inline)
  ;(inline ? shareOperation : document.body).append(fileOperationDialog)
  appState.currentFileOperation = action
  setFileOperationBusy(true)
  appState.fileOperationProgressVisible = false
  showStatus(`正在${action}…`, "progress")
  delete fileOperationDialog.dataset.stage
  delete fileOperationDialog.dataset.resultFile
  delete fileOperationDialog.dataset.resultKind
  fileOperationDialog.dataset.outcome = "progress"
  fileOperationIcon.replaceChildren(createIcon(action === "导出" ? "upload" : "save", 20))
  fileOperationTitle.textContent = `正在${action}`
  fileOperationResult.hidden = true
  fileOperationResult.textContent = ""
  fileOperationClose.textContent = "关闭"
  fileOperationClose.dataset.variant = "primary"
  fileOperationClose.disabled = true
  let cancelling = false
  let active = true
  const requestCancel = async () => {
    if (!cancelOperation || cancelling) return
    cancelling = true
    fileOperationCancel.disabled = true
    fileOperationCancel.textContent = "正在取消…"
    fileOperationDetail.textContent = "正在取消…"
    logShareExport(`请求取消：${action}`)
    clientLog.info("operation.cancel", { action })
    try {
      await cancelOperation()
    } catch (error) {
      if (active) logShareExport(`取消请求失败\n${operationErrorLog(error)}`, "ERROR")
      clientLog.error("operation.cancel.error", { action }, error)
    }
  }
  fileOperationCancel.textContent = "取消"
  fileOperationCancel.disabled = false
  fileOperationCancel.hidden = !cancelOperation
  if (cancelOperation) fileOperationCancel.addEventListener("click", requestCancel)
  const started = performance.now()
  const finish = (outcome: "completed" | "cancelled" | "failed", result: string) => {
    const durationMs = Math.round(performance.now() - started)
    logShareExport(`${result} · ${durationMs} ms`, outcome === "failed" ? "ERROR" : "INFO")
    clientLog.info("operation.finish", { action, outcome, durationMs })
  }
  logShareExport(`开始${action}`)
  updateFileOperationProgress(0, "正在准备…")
  clientLog.info("operation.start", { action })
  try {
    let completed: boolean
    try {
      completed = await operation()
      if (cancelling) completed = false
    } catch (error) {
      // 取消会让后端以错误结束；用户主动取消不算失败。
      if (!cancelling) throw error
      logShareExport(`取消后的原始错误\n${operationErrorLog(error)}`, "WARN")
      completed = false
    }
    const downloadRequested = fileOperationDialog.dataset.resultKind === "download-requested"
    const result = downloadRequested ? "已发起下载" : `${action}完成`
    showStatus(completed ? result : `${action}已取消`)
    if (completed && keepResult) {
      showFileOperationProgress()
      fileOperationDialog.dataset.outcome = "success"
      fileOperationClose.textContent = inline ? "完成" : "继续编辑"
      fileOperationTitle.textContent = result
      fileOperationIcon.replaceChildren(createIcon("check", 20))
      updateFileOperationProgress(100, fileOperationDialog.dataset.resultFile ?? `${action}完成`)
    } else if (appState.fileOperationProgressVisible && completed) {
      updateFileOperationProgress(100, `${action}完成`)
    }
    finish(completed ? "completed" : "cancelled", completed ? result : `${action}已取消`)
    if (!completed || !keepResult) {
      if (inline) {
        // Keep the log available without leaving the progress view open.
        fileOperationLogStatus.before(fileOperationLogExport)
        shareOperation.after(fileOperationLog)
      }
      await closeDialog(fileOperationDialog)
      appState.fileOperationProgressVisible = false
      if (completed && returnToEditor && inline) await closeDialog(shareDialog)
    }
  } catch (error) {
    finish("failed", `${action}失败`)
    delete fileOperationDialog.dataset.resultFile
    delete fileOperationDialog.dataset.resultKind
    if (logged) {
      logShareExport(operationErrorLog(error), "ERROR")
      showFileOperationProgress()
    }
    showError(error, action)
    if (appState.fileOperationProgressVisible) {
      fileOperationDialog.dataset.outcome = "error"
      if (logged) {
        fileOperationLog.open = true
        scrollOperationLog()
      }
      fileOperationIcon.replaceChildren(createIcon("circle-alert", 20))
      fileOperationTitle.textContent = `${action}未完成`
      fileOperationDetail.textContent = "处理已停止"
      fileOperationResult.textContent = operationErrorDetail(error)
      fileOperationResult.hidden = false
    }
  } finally {
    active = false
    fileOperationCancel.hidden = true
    fileOperationCancel.textContent = "取消"
    fileOperationCancel.removeEventListener("click", requestCancel)
    setFileOperationBusy(false)
    if (appState.fileOperationProgressVisible) {
      fileOperationClose.disabled = false
      fileOperationClose.focus()
    }
  }
}

let shownImageBytes: Uint8Array | undefined

export function showWorkspaceImage(bytes: Uint8Array | undefined, label = "皮肤图集切片画布"): void {
  deviceShell.hidden = true
  workspaceImageFigure.hidden = false
  atlasCanvas.ariaLabel = label
  workspaceImageEmpty.hidden = Boolean(bytes)
  if (!bytes) {
    workspaceImage.removeAttribute("src")
    workspaceImageError.hidden = true
    atlasCanvas.hidden = true
    return
  }
  // 同一份字节不换 URL：重新解码期间切片画布会空白一帧。
  if (bytes !== shownImageBytes || !appState.assetURL) {
    shownImageBytes = bytes
    appState.assetURL = replaceImagePreviewURL(appState.assetURL, bytes)
  }
  if (workspaceImage.src !== appState.assetURL) {
    atlasCanvas.hidden = true
    workspaceImageError.hidden = true
    workspaceImage.src = appState.assetURL
    assetImage.src = appState.assetURL
  }
}

export function showImage(path: string): void {
  const bytes = appState.archive?.getBytes(path)
  if (!bytes) return
  showWorkspaceImage(bytes)
  sourceEditor.hidden = true
  asset.hidden = appState.resourceConfigActive
  sourceName.textContent = path
  assetBackButton.disabled = !appState.assetReturnPath
}

/**
 * 转换阶段在进度窗中收集降级提示。回调按 0–1 报告阶段并映射到百分比区间。
 */
export function conversionProgress(start: number, end: number, detail: string): (fraction: number, stage?: string) => Promise<void> {
  updateFileOperationProgress(start, detail)
  return async (fraction, stage) => {
    updateFileOperationProgress(start + (end - start) * Math.min(1, Math.max(0, fraction)), stage ?? detail)
    await waitForInterfacePaint()
  }
}

/** 只写进度、不等两帧：调用方自己每隔几毫秒让出主线程，浏览器会正常重绘。 */
export function percentProgress(start: number, end: number, detail: string): (fraction: number, stage?: string) => void {
  updateFileOperationProgress(start, detail)
  return (fraction, stage) => {
    updateFileOperationProgress(start + (end - start) * Math.min(1, Math.max(0, fraction)), stage ?? detail)
  }
}

export function showLoadedWorkspaceImage(): void {
  const src = workspaceImage.src
  void ensureTileEditing().then((mod) => {
    if (workspaceImage.src !== src || !workspaceImage.complete || !workspaceImage.naturalWidth) return
    atlasCanvas.hidden = false
    assetImage.hidden = false
    workspaceImageError.hidden = true
    mod.drawAtlas()
  }).catch((error) => showError(error, "加载图片预览"))
}

export function showImagePreviewError(): void {
  atlasCanvas.hidden = true
  assetImage.hidden = true
  workspaceImageError.hidden = false
}

export function hideImageWorkspace(): void {
  workspaceImageFigure.hidden = true
  deviceShell.hidden = false
}

/**
 * Shows a button in the progress dialog and resolves once it is tapped (true) or the dialog is dismissed
 * (false). `onTap` runs inside the tap's click handler, while its user activation is still live.
 */
export function waitForTap(detail: string, action: string | HTMLAnchorElement, onTap?: () => void | Promise<boolean>): Promise<boolean> {
  return new Promise((resolve, reject) => {
    showFileOperationProgress()
    fileOperationDetail.textContent = detail
    logShareExport(detail)
    const control = typeof action === "string"
      ? Object.assign(document.createElement("button"), { type: "button", textContent: action })
      : action
    control.className = "ui-button"
    control.dataset.variant = "primary"
    control.dataset.size = "lg"
    fileOperationClose.after(control)
    fileOperationClose.dataset.variant = "quiet"
    fileOperationClose.textContent = "取消"
    fileOperationClose.disabled = false
    const cleanUp = () => {
      control.remove()
      fileOperationClose.disabled = true
      fileOperationClose.dataset.variant = "primary"
      fileOperationClose.textContent = "关闭"
      fileOperationClose.removeEventListener("click", cancel)
      fileOperationDialog.removeEventListener("close", cancel)
      fileOperationDialog.removeEventListener("cancel", cancel)
    }
    const finish = (confirmed: boolean) => { cleanUp(); resolve(confirmed) }
    const cancel = (event: Event) => { event.preventDefault(); finish(false) }
    control.addEventListener("click", async () => {
      try {
        // Keep the link attached until the browser has processed its native click action.
        if (control instanceof HTMLAnchorElement) await new Promise(resolve => setTimeout(resolve, 0))
        finish(await onTap?.() ?? true)
      } catch (error) {
        cleanUp()
        reject(error)
      }
    }, { once: true })
    fileOperationClose.addEventListener("click", cancel, { once: true })
    fileOperationDialog.addEventListener("close", cancel, { once: true })
    fileOperationDialog.addEventListener("cancel", cancel, { once: true })
    fileOperationClose.focus({ preventScroll: true })
  })
}
