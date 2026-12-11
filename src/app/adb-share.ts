import { invoke, Channel } from "@tauri-apps/api/core"
import { adbShareButton, settingsAdbNav, settingsAdbPanel, settingsWorkspace, adbExecutable, adbSerial, adbHost, adbPort, adbPairPort, adbPairCode, adbPairButton, adbPairStatus, adbDirectory, adbPackage, adbActivity, adbTestButton, adbTestStatus } from "./dom"
import { documentName } from "./dom"
import { exportName, skinFileName } from "../export"
import { supportsAdb } from "./platform"
import { appState } from "./state"
import { invokeBinary } from "../native-binary.ts"

/** 手机端输入法决定能安装的皮肤格式；包名前缀与 Rust 端 SkinTarget 一致。 */
type AdbTarget = "baidu" | "sogou" | "shouxin" | "custom"

function adbTarget(packageName: string): AdbTarget {
  if (packageName.startsWith("com.baidu.input")) return "baidu"
  if (packageName.startsWith("com.sohu.inputmethod.sogou")) return "sogou"
  if (packageName.startsWith("com.xinshuru.inputmethod")) return "shouxin"
  return "custom"
}

/** Windows/macOS only: web and mobile clients must not expose native process execution. */
let wired = false
export function wireAdbShare(): void {
  if (wired) return
  wired = true
  const supported = supportsAdb()
  adbShareButton.hidden = !supported
  settingsAdbNav.hidden = !supported
  settingsAdbPanel.toggleAttribute("data-platform-hidden", !supported)
  const controls = [adbExecutable, adbSerial, adbDirectory, adbPackage, adbActivity, adbHost, adbPort, adbPairPort]
  // 导入入口留空时由 Rust 按目标输入法填默认值。
  const defaults = ["adb", "", "", "com.baidu.input", "", "", "", ""]
  const settings = () => ({
    executable: adbExecutable.value.trim() || defaults[0],
    serial: adbSerial.value.trim(),
    directory: adbDirectory.value.trim(),
    package: adbPackage.value.trim() || defaults[3],
    activity: adbActivity.value.trim(),
    host: adbHost.value.trim(),
    port: adbPort.value.trim(),
  })
  const shareSettings = (format: string) => {
    const config = settings()
    const target = format === "ssf" ? "sogou" : format === "sxi" ? "shouxin" : "baidu"
    const configured = adbTarget(config.package)
    if (configured === target) return config
    return {
      ...config,
      directory: "",
      package: target === "sogou" ? "com.sohu.inputmethod.sogou" : target === "shouxin" ? "com.xinshuru.inputmethod" : defaults[3],
      activity: "",
    }
  }
  for (const [index, control] of controls.entries()) {
    control.value = localStorage.getItem(control.id) ?? defaults[index]
    control.addEventListener("change", () => localStorage.setItem(control.id, control.value.trim()))
    control.addEventListener("input", () => {
      if (appState.archive && [adbExecutable, adbSerial, adbHost, adbPort].includes(control)) void import("./preview-render").then(module => module.setAdbPreviewScreen())
      adbTestStatus.textContent = "参数已更改，请重新测试连接"
      adbPairStatus.textContent = "参数已更改；已配对设备无需重复配对，可直接测试连接"
    })
  }
  // 无 id 的一次性字段不参与设置草稿或持久化。
  settingsWorkspace.addEventListener("settings-exit", () => { adbPairCode.value = "" })
  if (!supported) return
  const busy = (value: boolean) => {
    adbTestButton.disabled = value
    adbPairButton.disabled = value
  }
  adbPairButton.addEventListener("click", async () => {
    if (adbPairButton.disabled) return
    const code = adbPairCode.value.trim()
    adbPairCode.value = ""
    if (!/^\d{6}$/.test(code)) {
      adbPairStatus.textContent = "请填写手机无线调试页面显示的六位配对码"
      return
    }
    const config = settings()
    const pairPort = adbPairPort.value.trim()
    const unchanged = () => JSON.stringify(config) === JSON.stringify(settings()) && pairPort === adbPairPort.value.trim()
    busy(true)
    adbPairStatus.textContent = "正在配对设备…"
    try {
      await invoke("pair_adb_device", { settings: config, pairPort, code })
      if (unchanged()) adbPairStatus.textContent = "配对成功，请填写无线调试主页的连接端口，再测试连接"
    } catch (error) {
      if (unchanged()) adbPairStatus.textContent = `配对失败：${(error instanceof Error ? error.message : String(error)).replaceAll(code, "[已隐藏]")}`
    } finally {
      busy(false)
    }
  })
  adbTestButton.addEventListener("click", async () => {
    if (adbTestButton.disabled) return
    const tested = settings()
    busy(true)
    adbTestStatus.textContent = "正在检查 ADB、设备授权和输入法…"
    try {
      const serial = await invoke<string>("test_adb_connection", { settings: tested })
      if (JSON.stringify(tested) === JSON.stringify(settings())) adbTestStatus.textContent = `连接成功：${serial}，已安装 ${tested.package}`
    } catch (error) {
      if (JSON.stringify(tested) === JSON.stringify(settings())) adbTestStatus.textContent = `连接失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      busy(false)
    }
  })
  adbShareButton.addEventListener("click", async () => {
    const { runFileOperation, showFileOperationProgress, updateFileOperationProgress, logShareExport } = await import("./file-operations")
    // 导出在本机完成、推送在设备上完成：导出期间点取消就不再开始推送。
    let cancelRequested = false
    void runFileOperation("分享到 ADB", async () => {
      if (!appState.archive) return false
      showFileOperationProgress()
      const format = appState.archive.format === "bdi" ? "bds" : appState.archive.format
      const config = shareSettings(format)
      logShareExport(`分享方式：ADB · ${format.toUpperCase()}`)
      const exportedName = exportName(documentName.textContent?.trim() || "未命名皮肤", format)
      let name = skinFileName(exportedName.slice(0, -(format.length + 1)), format)
      const result = await (await import("./archive-io")).exportArchive(format, format === "bda" ? "android" : undefined)
      if (!result || cancelRequested) return false
      let bytes = result.bytes
      let sogouListingLength = 0
      if (format === "ssf") {
        logShareExport("正在生成搜狗安装包")
        const prepared = (await import("../adb-package.ts")).prepareSogouShare(bytes)
        bytes = prepared.bytes
        name = prepared.name
        if (prepared.listing) {
          sogouListingLength = prepared.listing.length
          const payload = new Uint8Array(bytes.length + sogouListingLength)
          payload.set(prepared.listing)
          payload.set(bytes, sogouListingLength)
          bytes = payload
        }
      } else if (format === "sxi") {
        logShareExport("正在生成手心安装包")
        const prepared = await (await import("../adb-package.ts")).prepareShouXinShare(bytes)
        bytes = prepared.bytes
        name = prepared.name
      }
      if (cancelRequested) return false
      const progress = new Channel<string>()
      progress.onmessage = (detail) => updateFileOperationProgress(94, detail)
      updateFileOperationProgress(92, "正在通过 ADB 推送皮肤…")
      logShareExport(`推送文件：${name} · ${bytes.byteLength - sogouListingLength} bytes`)
      const screen = await invokeBinary<[number, number] | null>("share_skin_adb", bytes, { settings: config, name, format, progress, sogouListingLength })
      if (format === "bds" && !cancelRequested) {
        ;(await import("./preview-render")).setAdbPreviewScreen(screen ?? undefined)
        if (screen) logShareExport(`目标屏幕：${screen.join(" × ")}`)
      }
      logShareExport("ADB 推送及导入流程已返回")
      return true
    }, async () => {
      cancelRequested = true
      await invoke("cancel_adb_share")
    })
  })
}
