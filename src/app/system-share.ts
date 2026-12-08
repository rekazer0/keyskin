import { bdaEditor } from "./format-modules"
import { invoke } from "@tauri-apps/api/core"
import { exportArchive, mobileShareFormat, writeToChosenFile } from "./archive-io"
import { isAndroidTauri, isIOSWeb } from "./canvas-interaction"
import { documentName } from "./dom"
import { logShareExport, showFileOperationProgress, updateFileOperationProgress, waitForTap } from "./file-operations"
import { appState } from "./state"
import { type BdaPlatform } from "../bda-platform.ts"
import { exportName, type ExportFormat } from "../export.ts"
import { operationErrorLog } from "../operations.ts"

/**
 * 系统分享使用显式选择的格式。输入法入口省略格式，由当前皮肤与平台决定。
 */
export async function shareArchiveToMobile(format?: ExportFormat, platform?: Exclude<BdaPlatform, "unknown">): Promise<boolean> {
  const archive = appState.archive
  if (!archive) return false
  const ios = isIOSWeb()
  const native = isAndroidTauri()
  logShareExport(`分享方式：${native ? "Android 系统分享" : "Web Share API"}`)
  if (!native) {
    showFileOperationProgress()
    if (!navigator.share) throw new Error("当前浏览器不支持系统文件分享")
  }
  if (format === undefined) {
    const ownFormat = archive.format === "ssf" || archive.format === "sxi"
    if (ios && !ownFormat && archive.format !== "bdi" && (archive.format !== "bda" || bdaEditor!.bdaPlatform(archive) !== "ios")) {
      throw new Error("当前格式不支持 iOS，请先打开 .bdi 或 iOS 版 .bda 皮肤")
    }
    format = mobileShareFormat()
    if (format === "bda") platform = ios ? "ios" : "android"
  }
  const exported = await exportArchive(format, platform)
  if (!exported) return false
  const currentName = documentName.textContent?.trim() || "皮肤"
  const name = exportName(currentName, format)
  logShareExport(`分享文件：${name} · ${exported.bytes.byteLength} bytes`)
  if (native) {
    updateFileOperationProgress(92, "正在交给系统分享…")
    await invoke("share_file", { name, data: exported.bytes })
    logShareExport("系统已接收分享请求")
    return true
  }
  // WebKit shares the file under its name and types it by extension (WKShareSheet), so the .bdi/.bda/.ssf/.sxi
  // suffix decides which input method iOS offers; Baidu declares com.baidu.inputMethod.skinFile for bdt/bdi/bds/bda.
  const file = new File([new Uint8Array(exported.bytes).buffer], name, { type: "application/octet-stream" })
  const data = { files: [file] }
  const download = async () => Boolean(await writeToChosenFile(name, exported.bytes, "皮肤文件",
    `浏览器无法直接分享 ${name}，请下载后从文件管理器分享。`))
  if (navigator.canShare && !navigator.canShare(data)) {
    logShareExport("当前浏览器不支持分享此文件，可下载后分享", "WARN")
    return download()
  }
  // Only the file: with no URL or text, WebKit adds the title as a string item ahead of the files, and iOS then
  // hides "copy to app" targets such as the input methods, which accept the skin file alone.
  const share = async () => {
    updateFileOperationProgress(92, "正在交给系统分享…")
    try { await navigator.share(data) }
    catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false
      throw error
    }
    logShareExport("系统已接收分享请求")
    return true
  }
  try {
    if (ios || navigator.userActivation && !navigator.userActivation.isActive) {
      return await waitForTap(`${name} 已生成，轻点“分享”继续`, "分享", share)
    }
    return await share()
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "NotAllowedError") throw error
    logShareExport(`浏览器拒绝分享，可下载后分享\n${operationErrorLog(error)}`, "WARN")
    return download()
  }
}
