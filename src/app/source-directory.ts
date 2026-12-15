import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import { isTauri, isAndroidTauri, sourceDirectoryEnabledBySettings, LAST_SOURCE_WORKSPACE_KEY } from "./platform"
import { ask } from "./ask"
import { appState } from "./state"
import { sourceDirectory, sourceDirectoryStatus, settingsStorageSection, sourceDirectoryEnabled, chooseSourceDirectory, resetSourceDirectory } from "./dom"

function setSourceDirectoryState(path: string, custom: boolean, error = ""): void {
  sourceDirectory.value = path
  sourceDirectory.closest(".source-directory-setting")?.setAttribute("data-invalid", String(Boolean(error)))
  sourceDirectoryStatus.textContent = error || (custom ? "自定义目录" : "内置目录")
}

export async function applySourceDirectory(path: string | null): Promise<void> {
  if (!isTauri()) return
  const custom = Boolean(path?.trim())
  const previous = localStorage.getItem("source-directory")
  try {
    const resolved = await invoke<string>("prepare_source_directory", { path: custom ? path!.trim() : null })
    if (custom) {
      localStorage.setItem("source-directory", resolved)
      if (isAndroidTauri() && previous !== resolved) {
        localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
        if (appState.sourceWorkspacePath) await (await import("./source-workspace")).activateSourceWorkspace("", "")
      }
    }
    else localStorage.removeItem("source-directory")
    setSourceDirectoryState(resolved, custom)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    setSourceDirectoryState(path ?? sourceDirectory.value, custom, `目录不可用：${text}`)
  }
}

async function initializeSourceDirectory(): Promise<void> {
  if (!isTauri()) {
    settingsStorageSection.hidden = true
    return
  }
  const configured = localStorage.getItem("source-directory")
  const enabled = sourceDirectoryEnabledBySettings() && (!isAndroidTauri() || Boolean(configured))
  sourceDirectoryEnabled.checked = enabled
  sourceDirectory.disabled = !enabled
  chooseSourceDirectory.disabled = !enabled
  resetSourceDirectory.disabled = !enabled
  if (isAndroidTauri()) {
    sourceDirectory.readOnly = true
    sourceDirectory.placeholder = "/storage/emulated/0/KeySkin"
    resetSourceDirectory.hidden = true
    if (!enabled) {
      localStorage.removeItem("source-directory-enabled")
      localStorage.removeItem("source-directory")
      localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
      sourceDirectory.value = ""
    }
  }
  if (!enabled) {
    sourceDirectoryStatus.textContent = "已关闭 · 不会写入源码文件"
    return
  }
  await applySourceDirectory(configured)
}

async function chooseAndroidSourceDirectory(): Promise<boolean> {
  try {
    const choice = await ask({
      title: "授权皮肤源码目录",
      detail: "编辑器会把皮肤源码保存到你授权的文件夹，下一步请选择或新建 KeySkin 文件夹",
      actions: [{ value: "cancel", label: "取消" }, { value: "choose", label: "选择文件夹", variant: "primary" }],
    })
    if (choice !== "choose") return false
    await applySourceDirectory(await invoke<string>("pick_source_directory"))
    return true
  } catch (error) {
    if (!String(error).toLowerCase().includes("cancel")) await ask({ title: "选择源码目录失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] })
    return false
  }
}

export const sourceDirectoryInitialization = initializeSourceDirectory()

export function wireSourceDirectory() {
  sourceDirectoryEnabled.addEventListener("change", () => void (async () => {
    if (!sourceDirectoryEnabled.checked) {
      if (isAndroidTauri()) localStorage.removeItem("source-directory-enabled")
      else localStorage.setItem("source-directory-enabled", "false")
      localStorage.removeItem(LAST_SOURCE_WORKSPACE_KEY)
      appState.sourceWorkspacePendingArchive = undefined
      if (appState.sourceWorkspacePath) await (await import("./source-workspace")).activateSourceWorkspace("", "")
      sourceDirectory.disabled = true
      chooseSourceDirectory.disabled = true
      resetSourceDirectory.disabled = true
      if (isAndroidTauri()) {
        localStorage.removeItem("source-directory")
        sourceDirectory.value = ""
      }
      sourceDirectoryStatus.textContent = "已关闭 · 不会写入源码文件"
      return
    }
    if (isAndroidTauri()) {
      const granted = await chooseAndroidSourceDirectory()
      sourceDirectoryEnabled.checked = granted
      sourceDirectory.disabled = !granted
      chooseSourceDirectory.disabled = !granted
      if (granted) localStorage.setItem("source-directory-enabled", "true")
      else sourceDirectoryStatus.textContent = "未授权 · 不会写入源码文件"
      return
    }
    localStorage.setItem("source-directory-enabled", "true")
    sourceDirectory.disabled = false
    chooseSourceDirectory.disabled = false
    resetSourceDirectory.disabled = false
    await applySourceDirectory(localStorage.getItem("source-directory"))
  })())
  sourceDirectory.addEventListener("change", () => void applySourceDirectory(sourceDirectory.value))
  sourceDirectory.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    void applySourceDirectory(sourceDirectory.value)
  })
  chooseSourceDirectory.addEventListener("click", () => void (async () => {
    if (isAndroidTauri()) {
      await chooseAndroidSourceDirectory()
      return
    }
    const path = await open({
      multiple: false,
      directory: true,
      title: "选择皮肤源码保存目录",
      defaultPath: sourceDirectory.value || undefined,
    })
    if (typeof path === "string") await applySourceDirectory(path)
  })())
  resetSourceDirectory.addEventListener("click", () => void applySourceDirectory(null))
}
