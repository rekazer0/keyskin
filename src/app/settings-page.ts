import { ask } from "./ask"
import { playEnter } from "../motion"
import { wireSettingsSearch } from "./settings-search"
import { wireMobileSettings } from "./mobile-settings"
import { isTauri, mobilePortraitQuery, nativeSettings, supportsMcp } from "./platform"
import { initializeSettings } from "../settings"
import { saveFileRetentionLimit } from "./recent-files"
import { loadModelPreferences, modelSettingsDraft, syncAiDesignVisibility } from "./ai-workspace"
import { loadMcpPreferences, mcpSettingsDraft } from "./mcp-preferences"
import { wireCanvasPreferences } from "./canvas-preferences"
import { wireWindowMaterial } from "./window-material"
import { hydrateIcons } from "../icons"
import { checkUpdateButton, updateStatus, downloadUpdate, aboutUpdate, settingsWorkspace, settingsModelNav, settingsStorageSection, settingsModelSection, settingsMcpNav, settingsMcpPanel, toolbarMenus, aboutDiagnostics, exportLogsButton, exportLogsStatus, copyQqGroupButton, $ } from "./dom"

const settingsNavItems = Array.from(settingsWorkspace.querySelectorAll<HTMLButtonElement>("[data-settings-page]"))
const settingsPages = Array.from(settingsWorkspace.querySelectorAll<HTMLElement>("[data-settings-panel]"))
async function refreshUpdateStatus(): Promise<void> {
  checkUpdateButton.disabled = true
  updateStatus.textContent = "正在检查更新…"
  downloadUpdate.hidden = true
  try {
    const { checkForUpdate } = await import("../update.ts")
    const fetcher = isTauri()
      ? async () => {
        const { invoke } = await import("@tauri-apps/api/core")
        return new Response(await invoke<string>("fetch_release_page"), { status: 200 })
      }
      : fetch
    const result = await checkForUpdate(aboutUpdate.dataset.currentVersion ?? "0.0.0", fetcher)
    if (result.status === "latest") {
      updateStatus.textContent = `当前已是最新版本（v${result.currentVersion}）`
      return
    }
    updateStatus.textContent = `发现新版本 v${result.latestVersion}`
    downloadUpdate.href = result.url
    downloadUpdate.textContent = `前往下载 v${result.latestVersion}`
    downloadUpdate.hidden = false
  } catch (error) {
    updateStatus.textContent = `检查更新失败：${error instanceof Error ? error.message : String(error)}`
  } finally {
    checkUpdateButton.disabled = false
  }
}

const settingsDescriptions: Record<string, string> = {
  appearance: "更改主题、窗口材质和概览布局时，可即时预览效果。",
  canvas: "设置默认预览设备、画布背景和编辑辅助。",
  files: nativeSettings ? "管理皮肤的打开记录和本地源码。" : "设置「我的皮肤」的记录保留数量。",
  source: "调整代码字号、分节导航和输入提示。",
  model: "为 AI 设计配置对话和生图服务。API 密钥与登录凭据仅保存在本机。",
  mcp: "配置本地 AI 设计 MCP 服务与访问密钥。",
  adb: "通过 USB 或无线调试，在 Android 设备上预览皮肤。",
}

function showSettingsPage(page: string): void {
  const target = settingsPages.find(panel => panel.dataset.settingsPanel === page && !panel.hasAttribute("data-platform-hidden"))
    ?? settingsPages.find(panel => !panel.hasAttribute("data-platform-hidden"))
  if (!target) return
  const current = target.dataset.settingsPanel!
  if (current === "model") void loadModelPreferences().catch(error => ask({ title: "加载模型设置失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] }))
  if (current === "mcp") void loadMcpPreferences().catch(error => ask({ title: "加载 MCP 设置失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] }))
  const category = settingsNavItems.find(tab => tab.dataset.settingsPage === current)?.textContent?.trim() ?? ""
  const header = settingsWorkspace.querySelector<HTMLElement>(".settings-category-header")!
  header.hidden = current === "about"
  if (!header.hidden) {
    header.querySelector("#settings-category-title")!.textContent = category
    header.querySelector("#settings-category-description")!.textContent = settingsDescriptions[current]
  }
  if (mobilePortraitQuery.matches) {
    settingsWorkspace.dataset.mobileSettings = "detail"
    const title = settingsWorkspace.querySelector<HTMLElement>("#settings-title")!
    title.textContent = ({ appearance: "外观设置", canvas: "预览与画布设置", files: "文件设置", source: "源代码设置", model: "AI 模型设置", mcp: "MCP 服务设置", about: "关于与帮助" } as Record<string, string>)[current] ?? category
    if (!settingsWorkspace.hidden) title.focus({ preventScroll: true })
  }
  const changed = target.hidden
  for (const panel of settingsPages) panel.hidden = panel !== target
  if (changed) playEnter(target)
  for (const button of settingsNavItems) {
    const selected = button.dataset.settingsPage === target.dataset.settingsPanel
    button.setAttribute("aria-selected", String(selected))
    button.tabIndex = selected ? 0 : -1
    if (selected && button.getClientRects().length) button.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  settingsWorkspace.querySelector<HTMLElement>(".settings-content")?.scrollTo({ top: 0 })
  if (target.dataset.settingsPanel === "about") void refreshUpdateStatus()
}

function revealSetting(target: Element): void {
  const panel = target.closest<HTMLElement>("[data-settings-panel]")
  if (panel?.hidden) showSettingsPage(panel.dataset.settingsPanel!)
  const group = target.closest<HTMLElement>("#settings-model-section .settings-group[hidden]")
  const button = group?.getAttribute("aria-labelledby")
  if (button) document.getElementById(button)?.click()
  const details = target.closest("details.ui-disclosure")
  if (details instanceof HTMLDetailsElement) details.open = true
}

export function wireSettingsPage() {
  const aiEnabled = $<HTMLInputElement>("#ai-design-enabled")
  aiEnabled.checked = localStorage.getItem(aiEnabled.id) !== "false"
  const fileRetentionLimitInput = settingsWorkspace.querySelector<HTMLInputElement>("#recent-history-limit")!
  const externalSettingsDraft = {
    begin() { modelSettingsDraft.begin(); mcpSettingsDraft.begin() },
    cancel() { modelSettingsDraft.cancel(); mcpSettingsDraft.cancel() },
    changedPages() {
      const pages = new Set<string>()
      if (modelSettingsDraft.dirty()) pages.add("model")
      if (mcpSettingsDraft.dirty()) pages.add("mcp")
      return pages
    },
    async save() {
      for (const [page, draft] of [["model", modelSettingsDraft], ["mcp", mcpSettingsDraft]] as const) {
        if (!draft.dirty()) continue
        try { await draft.save() } catch (error) {
          showSettingsPage(page)
          throw error
        }
      }
    },
  }
  const settingsController = initializeSettings(settingsWorkspace, () => document.dispatchEvent(new Event("settings-guides-change")), externalSettingsDraft, () => {
    saveFileRetentionLimit(fileRetentionLimitInput.valueAsNumber)
    localStorage.setItem(aiEnabled.id, String(aiEnabled.checked))
    syncAiDesignVisibility()
  })
  settingsWorkspace.addEventListener("invalid", event => revealSetting(event.target as Element), true)
  wireCanvasPreferences()
  if (isTauri()) void import("./source-directory").then(({ wireSourceDirectory }) => wireSourceDirectory())
  if (!isTauri()) wireWindowMaterial()
  hydrateIcons(settingsWorkspace)
  checkUpdateButton.addEventListener("click", () => void refreshUpdateStatus())
  aboutDiagnostics.hidden = !isTauri()
  exportLogsButton.addEventListener("click", async () => void (await import("./file-operations")).runFileOperation("导出日志", async () => {
    const { writeToChosenFile } = await import("./archive-io")
    const { clientLogZip, clientLog } = await import("../client-log")
    exportLogsButton.disabled = true
    exportLogsStatus.textContent = "正在整理日志…"
    try {
      const date = new Date().toISOString().slice(0, 10)
      const path = await writeToChosenFile(`keyskin-logs-${date}.zip`, await clientLogZip(), "诊断日志")
      exportLogsStatus.textContent = path ? "日志已导出。" : "已取消导出。"
      return Boolean(path)
    } catch (error) {
      exportLogsStatus.textContent = `导出失败：${error instanceof Error ? error.message : String(error)}`
      clientLog.error("logs.export_failed", {}, error)
      throw error
    } finally {
      exportLogsButton.disabled = false
    }
  }))
  // 连点时第二次读到的是「已复制」：原文案只在绑定时取一次。
  const qqGroupLabel = copyQqGroupButton.textContent ?? "复制 QQ 群号"
  let qqGroupReset = 0
  copyQqGroupButton.addEventListener("click", async () => {
    const value = "228040912"
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value)
      else throw new Error("clipboard unavailable")
    } catch {
      const fallback = document.createElement("textarea")
      fallback.value = value
      fallback.style.position = "fixed"
      fallback.style.opacity = "0"
      document.body.append(fallback)
      fallback.select()
      document.execCommand("copy")
      fallback.remove()
    }
    copyQqGroupButton.textContent = "QQ群号已复制"
    window.clearTimeout(qqGroupReset)
    qqGroupReset = window.setTimeout(() => { copyQqGroupButton.textContent = qqGroupLabel }, 1400)
  })
  const settingsTitle = $("#settings-title")
  let settingsTrigger: HTMLElement | undefined
  let confirmingSettingsExit = false
  settingsWorkspace.addEventListener("settings-exit", () => {
    modelSettingsDraft.cancel()
    mcpSettingsDraft.cancel()
    const fallback = $('[data-settings-entry="settings"]')
    const button = settingsTrigger?.getClientRects().length ? settingsTrigger : fallback
    button.focus({ preventScroll: true })
  })
  const openSettings = (button: HTMLButtonElement) => {
    const entry = button.dataset.settingsEntry!
    const opening = settingsWorkspace.hidden
    if (opening) {
      settingsTrigger = button
      settingsController.begin()
      settingsWorkspace.hidden = false
      settingsWorkspace.dispatchEvent(new Event("settings-enter"))
    }
    if (entry !== "settings") showSettingsPage(entry)
    for (const menu of toolbarMenus) menu.open = false
    if (opening || entry !== "settings") settingsTitle.focus({ preventScroll: true })
  }
  const leaveSettings = async (next?: HTMLButtonElement) => {
    if (settingsWorkspace.hidden || settingsController.isSaving() || confirmingSettingsExit) return
    if (settingsController.dirty()) {
      confirmingSettingsExit = true
      try {
        if (await ask({ title: "放弃未保存的设置？", detail: "离开后，本次未保存的设置会恢复为之前的值。", actions: [
          { label: "继续编辑", value: "cancel" }, { label: "放弃更改", value: "discard", variant: "danger" },
        ] }) !== "discard") return
      } finally { confirmingSettingsExit = false }
    }
    settingsController.cancel()
    if (next) {
      next.focus({ preventScroll: true })
      next.click()
    }
  }
  settingsWorkspace.addEventListener("settings-request-exit", () => void leaveSettings())
  document.addEventListener("keydown", (event) => {
    if (settingsWorkspace.hidden || document.querySelector("dialog[open]") || event.isComposing || event.defaultPrevented) return
    if (event.key === "Escape") {
      event.preventDefault()
      if (mobilePortraitQuery.matches && settingsWorkspace.dataset.mobileSettings === "detail") $(".mobile-settings-back").click()
      else void leaveSettings()
    }
  })
  $("#workspace-navigation").addEventListener("click", (event) => {
    if (settingsWorkspace.hidden) return
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-workspace-page]")
    if (!button) return
    event.stopImmediatePropagation()
    void leaveSettings(button)
  }, true)
  for (const button of settingsNavItems) {
    button.addEventListener("click", () => showSettingsPage(button.dataset.settingsPage ?? "appearance"))
    button.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
      event.preventDefault()
      const visibleItems = settingsNavItems.filter(item => !item.hidden)
      const offset = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1
      const index = visibleItems.indexOf(button)
      const next = event.key === "Home" ? visibleItems[0] : event.key === "End" ? visibleItems.at(-1) : visibleItems[(index + offset + visibleItems.length) % visibleItems.length]
      next?.focus()
      next?.click()
    })
  }
  settingsModelNav.hidden = !nativeSettings
  settingsStorageSection.hidden = !nativeSettings
  settingsModelSection.toggleAttribute("data-platform-hidden", !nativeSettings)
  const mcpSupported = supportsMcp()
  settingsMcpNav.hidden = !mcpSupported
  settingsMcpPanel.toggleAttribute("data-platform-hidden", !mcpSupported)
  // 网页端拿不到文件路径，不记录最近打开。
  $(".welcome-recent")!.toggleAttribute("data-platform-hidden", !nativeSettings)
  showSettingsPage("appearance")
  wireSettingsSearch(settingsNavItems, revealSetting)
  wireMobileSettings()
  return openSettings
}
