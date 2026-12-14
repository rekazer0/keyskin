import { openAnimationWorkspace } from "./animation-entry"
import { bindNavigationKeys } from "./navigation-keys"
import { loadShareDialog as openShareDialog } from "./export-entry"
import { bindDialog } from "../dialog.ts"
import { closeDialog } from "../motion"
import { appState } from "./state"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { dismissLayoutOverview, openPreferredLayoutOverview } from "./layout-overview-entry"
import { openResources, resourceNavigationPath } from "./resource-entry"
import { $, canvasWrap, files, inspectorTabs, mobileExportOpen, workspaceExport, workspaceNavigation, workspaceToolsDialog, workspaceToolsContext, inspectorSourceToggle, shareDialog, mode, layout, settingsWorkspace } from "./dom"

let toolsDialogWired = false
let syncToolsDialogState: (() => void) | undefined

/** 工具对话框绑定：桌面导航与移动端工作台共用同一套动作与状态同步。 */
export function wireWorkspaceToolsDialog(): () => void {
  if (toolsDialogWired && syncToolsDialogState) return syncToolsDialogState
  toolsDialogWired = true
  const tools = [...workspaceToolsDialog.querySelectorAll<HTMLButtonElement>("[data-workspace-tool]")]
  const originals = new Map(tools.map(button => [button, $<HTMLButtonElement>(`#${button.dataset.workspaceTool}`)]))
  const originalAction = (button: HTMLButtonElement) => originals.get(button)!
  bindDialog(workspaceToolsDialog)
  const syncTools = () => {
    for (const button of tools) {
      const original = originalAction(button)
      button.setAttribute("aria-disabled", String(original.disabled || original.hidden && original !== mobileExportOpen))
      const note = button.querySelector("small")!
      if (button.dataset.workspaceTool === "adb-share") note.textContent = original.hidden ? "仅限桌面客户端" : "推送至 Android 设备"
      if (button.dataset.workspaceTool === "layout-conversion") note.textContent = original.hidden ? "当前皮肤格式不支持" : "在键盘布局之间转换"
    }
    if (workspaceToolsDialog.open) {
      const context = [appState.archive?.format.toUpperCase(), layout.selectedOptions[0]?.textContent,
        mode.value === "edit" ? "编辑模式" : "切换至编辑模式后使用工具"].filter(Boolean).join(" · ")
      if (workspaceToolsContext.textContent !== context) workspaceToolsContext.textContent = context
    }
  }
  for (const button of tools) button.addEventListener("click", async () => {
    if (button.getAttribute("aria-disabled") === "true") return
    if (workspaceToolsDialog.open) await closeDialog(workspaceToolsDialog)
    if (button.dataset.workspaceTool === "adb-share") await openShareDialog()
    originalAction(button).click()
  })
  bindNavigationKeys(workspaceToolsDialog, "[data-workspace-tool]")
  syncToolsDialogState = syncTools
  return syncTools
}

export function openWorkspaceToolsDialog(): void {
  const syncTools = wireWorkspaceToolsDialog()
  workspaceToolsDialog.showModal()
  syncTools()
  const first = [...workspaceToolsDialog.querySelectorAll<HTMLButtonElement>("[data-workspace-tool]")]
    .find(tool => tool.getAttribute("aria-disabled") === "false")
  first?.focus({ preventScroll: true })
}

/** 桌面导航复用原视图和操作，禁用状态随原入口同步。 */
export function wireWorkspaceNavigation(): void {
  const pages = [...workspaceNavigation.querySelectorAll<HTMLButtonElement>("[data-workspace-page]")]
  const settingsEntry = workspaceNavigation.querySelector<HTMLButtonElement>('[data-settings-entry="settings"]')!
  const animationEntry = () => {
    const entries = [...files.querySelectorAll<HTMLButtonElement>(`.sidebar-overview [data-nav-mode="${appState.animationWorkspaceMode}"]`)]
    return entries.find(entry => entry.dataset.path === appState.selectedPath) ?? entries[0]
  }
  const inspectorTab = (tab: string) => inspectorTabs.querySelector<HTMLButtonElement>(`[data-inspector-tab="${tab}"]`)?.click()
  const syncTools = wireWorkspaceToolsDialog()
  const sync = () => {
    const loaded = Boolean(appState.archive)
    const current = !settingsWorkspace.hidden ? "settings" : workspaceToolsDialog.open ? "tools"
      : !loaded || canvasWrap.classList.contains("empty") ? "files"
      : appState.inspectorTab === "ai" ? "ai"
      : appState.resourceConfigActive ? "resources"
      : appState.animationDesignMode !== "all" ? "animation"
      : (appState.sidebarView === "source" || appState.inspectorTab === "source" && inspectorSourceToggle.hidden) ? "source" : "overview"
    const settingsCurrent = current === "settings" ? "page" : null
    if (settingsEntry.ariaCurrent !== settingsCurrent) settingsEntry.ariaCurrent = settingsCurrent
    for (const button of pages) {
      const page = button.dataset.workspacePage
      button.disabled = appState.fileOperationRunning || page !== "files" && (
        !loaded || page === "resources" && !resourceNavigationPath("image") || page === "animation" && !animationEntry())
      if (page === current) button.setAttribute("aria-current", "page")
      else button.removeAttribute("aria-current")
      if (page === "tools") button.setAttribute("aria-expanded", String(workspaceToolsDialog.open))
    }
    workspaceExport.disabled = !settingsWorkspace.hidden || !loaded || mobileExportOpen.disabled
    workspaceExport.setAttribute("aria-expanded", String(shareDialog.open))
    syncTools()
  }
  for (const button of pages) button.addEventListener("click", () => {
    const page = button.dataset.workspacePage
    if (page === "ai" && button.hidden) return
    if (page === "files") $("#recent-files").click()
    else if (page === "tools") openWorkspaceToolsDialog()
    else if (appState.archive) {
      const usesOverviewLayout = page === "overview" || page === "ai"
      if (!usesOverviewLayout) dismissLayoutOverview()
      else if (appState.layoutOverview && appState.sidebarView === "overview") {
        inspectorTab(page === "ai" ? "ai" : "properties")
        sync()
        return
      }
      canvasWrap.classList.remove("empty")
      if (page === "resources" || page === "animation") {
        setSidebarView("overview")
        if (page === "resources") openResources()
        else void openAnimationWorkspace(animationEntry())
        inspectorTab("properties")
      } else {
        const source = page === "source"
        const path = source && appState.selectedPath && !appState.archive.isImage(appState.selectedPath)
          ? appState.selectedPath : appState.layoutPath
        appState.animationDesignMode = "all"
        if (path) selectFile(path, source ? "source" : "overview")
        setSidebarView(source ? "source" : "overview")
        inspectorTab(source ? "source" : page === "ai" ? "ai" : "properties")
        if (usesOverviewLayout) openPreferredLayoutOverview()
      }
    }
    sync()
  })
  workspaceToolsDialog.addEventListener("close", sync)
  let previousOverviewLayout: string | undefined
  settingsWorkspace.addEventListener("settings-enter", () => {
    previousOverviewLayout = document.documentElement.dataset.overviewLayout
  })
  settingsWorkspace.addEventListener("settings-exit", () => {
    const currentLayout = document.documentElement.dataset.overviewLayout
    if (currentLayout === previousOverviewLayout) return
    if (currentLayout === "global") openPreferredLayoutOverview()
    else dismissLayoutOverview()
  })
  const observer = new MutationObserver(sync)
  observer.observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(files, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-current", "aria-selected", "hidden"] })
  observer.observe(inspectorTabs, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] })
  observer.observe(canvasWrap, { attributes: true, attributeFilter: ["class"] })
  observer.observe($("#resource-inspector"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(shareDialog, { attributes: true, attributeFilter: ["open"] })
  observer.observe(mobileExportOpen, { attributes: true, attributeFilter: ["disabled"] })
  for (const button of workspaceToolsDialog.querySelectorAll<HTMLButtonElement>("[data-workspace-tool]")) {
    observer.observe($<HTMLButtonElement>(`#${button.dataset.workspaceTool}`), { attributes: true, attributeFilter: ["disabled", "hidden"] })
  }
  sync()
}
