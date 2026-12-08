import { syncMobileHome } from "./mobile-home"
import { mobileLayoutQuery } from "./canvas-interaction"
import { setMobilePane, selectChoice } from "./mobile-layout"
import { resizeMobileInspector } from "./mobile-inspector"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { appState } from "./state"
import { showResourceList } from "./resource-inspector"
import { openResources } from "./resource-navigation"
import { closeDialog } from "../motion"
import { bindDialog } from "./ask"
import { wireMobileWorkbench, openCanvasOptions, type WorkbenchPage } from "./mobile-workbench"
import { $, canvasWrap, mode, settingsWorkspace, files, inspectorTabs, quickInspector, sourceEditor, documentName, mobileBack, mobileMore, mobileRouteTitle, mobileRouteSubtitle, workspaceImageFigure, resourceInspector, previewLayout, dirty, mobileWorkbench, workspaceToolsDialog } from "./dom"
import { element } from "../dom-element"

type MobilePage = "home" | "edit" | "resources" | "animation" | "source" | "ai" | "settings"

function archivedFormat(): string {
  return appState.archive?.format.toUpperCase() ?? ""
}

function layoutLabel(): string {
  const select = previewLayout
  return select.selectedOptions[0]?.textContent?.trim() || select.value || ""
}

export function mobilePage(): MobilePage {
  if (!settingsWorkspace.hidden) return "settings"
  if (!appState.archive || canvasWrap.classList.contains("empty")) return "home"
  if (appState.resourceConfigActive) return "resources"
  if (appState.animationDesignMode !== "all") return "animation"
  if (!sourceEditor.hidden || appState.inspectorTab === "source") return "source"
  if (appState.inspectorTab === "ai") return "ai"
  return "edit"
}

function setRouteCopy(title: string, subtitle: string): void {
  if (mobileRouteTitle.textContent !== title) mobileRouteTitle.textContent = title
  if (mobileRouteSubtitle.textContent !== subtitle) mobileRouteSubtitle.textContent = subtitle
}

function syncRouteCopy(page: MobilePage): void {
  const name = documentName.textContent?.replace(/\.(?:bdi|bds|bda|ssf|mssf|sxi|it|itx)$/i, "").trim() || "未命名皮肤"
  const format = archivedFormat()
  if (page === "edit") {
    const state = dirty.hidden ? "已保存" : "未保存"
    setRouteCopy(name, [format, layoutLabel(), state].filter(Boolean).join(" · "))
  } else if (page === "resources") {
    setRouteCopy("资源", [name, format].filter(Boolean).join(" · "))
  } else if (page === "animation") {
    setRouteCopy("动画", [name, format].filter(Boolean).join(" · "))
  } else if (page === "source") {
    const file = $("#source-name").textContent?.trim() || appState.selectedPath?.split("/").pop() || "当前文件"
    setRouteCopy("源代码", file)
  } else if (page === "ai") {
    setRouteCopy("AI 设计", [name, format].filter(Boolean).join(" · "))
  }
}

function syncHome(): void {
  if (appState.archive && !canvasWrap.classList.contains("empty")) return
  syncMobileHome()
  const current = $("#mobile-current-card")
  const recent = $("#recent-viewport")
  const empty = $("#mobile-home-empty")
  const hasRecent = !recent.hidden
  empty.hidden = !current.hidden || hasRecent
}

function goHome(): void {
  $("#recent-files").click()
  $<HTMLElement>(".welcome-main")?.scrollTo({ top: 0 })
}

function goEdit(): void {
  if (!appState.archive) return
  canvasWrap.classList.remove("empty")
  const layoutPath = appState.layoutPath
  if (layoutPath && (appState.resourceConfigActive || appState.animationDesignMode !== "all" || appState.selectedPath !== layoutPath)) {
    selectFile(layoutPath, "overview")
  }
  setSidebarView("overview")
  appState.animationWorkspace?.update(false)
  const properties = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')
  if (properties && properties.getAttribute("aria-selected") !== "true") properties.click()
  void selectChoice(mode, "edit")
  setMobilePane("inspector")
  resizeMobileInspector(50)
}

function openAnimation(): void {
  const workspaceMode = appState.animationWorkspaceMode
  const entries = [...files.querySelectorAll<HTMLButtonElement>(`.sidebar-overview [data-nav-mode="${workspaceMode}"]`)]
  const entry = entries.find(button => button.dataset.path === appState.selectedPath) ?? entries[0]
  if (entry) entry.click()
  appState.animationWorkspace?.showAll()
  window.setTimeout(() => {
    const rail = [...document.querySelectorAll<HTMLButtonElement>("#mobile-inspector-groups > button")]
    rail.find(button => /动效|动画/.test(button.textContent ?? ""))?.click()
  }, 160)
}

function openSource(): void {
  if (!appState.archive) return
  const path = appState.selectedPath && !appState.archive.isImage(appState.selectedPath) && !appState.resourceConfigActive
    ? appState.selectedPath
    : appState.layoutPath
  if (path) selectFile(path, "source")
  setSidebarView("source")
  inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="source"]')?.click()
}

function openAi(): void {
  inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="ai"]')?.click()
}

function openPage(page: WorkbenchPage): void {
  if (page === "resources") {
    if (!appState.resourceConfigActive) openResources("style")
    inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
    if (appState.resourceConfigActive) showResourceList()
  } else if (page === "animation") {
    openAnimation()
  } else if (page === "source") {
    openSource()
  } else if (page === "ai") {
    openAi()
  } else if (page === "tools") {
    workspaceToolsDialog.showModal()
  } else if (page === "canvas-options") {
    openCanvasOptions()
  } else if (page === "settings") {
    document.querySelector<HTMLButtonElement>('[data-settings-entry="settings"]')?.click()
  }
}

function sourceFileSelect(): HTMLElement {
  let host = document.querySelector<HTMLElement>("#source-editor > .mobile-source-file")
  if (!host) {
    host = element("label", "ui-input ui-select mobile-source-file")
    const select = element("select") as HTMLSelectElement
    select.id = "mobile-source-file"
    select.setAttribute("aria-label", "切换源文件")
    select.addEventListener("change", () => {
      if (!select.value) return
      selectFile(select.value, "source")
      setSidebarView("source")
    })
    host.append(select)
    document.querySelector("#source-editor")?.prepend(host)
  }
  return host
}

function syncSourceFiles(): void {
  const host = sourceFileSelect()
  const select = host.querySelector("select")!
  const seen = new Set<string>()
  const entries = [...document.querySelectorAll<HTMLButtonElement>("#files [data-path]")]
    .map(button => ({ path: button.dataset.path ?? "", label: button.querySelector("strong")?.textContent?.trim() || button.dataset.path?.split("/").pop() || "" }))
    .filter(({ path }) => {
      if (!path || seen.has(path)) return false
      seen.add(path)
      return true
    })
  const signature = entries.map(entry => `${entry.path}:${entry.label}`).join("|") + `@${appState.selectedPath}`
  if (host.dataset.signature === signature) return
  host.dataset.signature = signature
  select.replaceChildren(...entries.map(entry => {
    const option = element("option") as HTMLOptionElement
    option.value = entry.path
    option.textContent = entry.label || entry.path.split("/").pop() || entry.path
    option.title = entry.path
    return option
  }))
  if (appState.selectedPath && !entries.some(entry => entry.path === appState.selectedPath)) {
    const option = element("option") as HTMLOptionElement
    option.value = appState.selectedPath
    option.textContent = appState.selectedPath.split("/").pop() || appState.selectedPath
    select.append(option)
  }
  select.value = appState.selectedPath
}

function back(): void {
  const page = mobilePage()
  if (page === "settings") {
    if (settingsWorkspace.dataset.mobileSettings === "detail") {
      settingsWorkspace.querySelector<HTMLButtonElement>(".mobile-settings-back")?.click()
      return
    }
    $("#settings-cancel").click()
    return
  }
  if (page === "home") return
  if (page !== "edit") {
    goEdit()
    return
  }
  goHome()
}

export function wireMobileStudio(): void {
  const operationDialog = $("#file-operation-dialog") as HTMLDialogElement
  for (const button of operationDialog.querySelectorAll<HTMLButtonElement>("[data-operation-close]")) {
    button.addEventListener("click", () => $("#file-operation-close").click())
  }
  $("#mobile-operation-share").addEventListener("click", async () => {
    await closeDialog(operationDialog)
    $("#mobile-share").click()
  })
  const retry = $("#mobile-operation-retry") as HTMLButtonElement
  retry.addEventListener("click", async () => {
    const action = appState.currentFileOperation
    if (appState.fileOperationRunning || !appState.archive || !["保存", "导出", "另存为"].includes(action)) return
    await closeDialog(operationDialog)
    $(action === "保存" ? "#save" : "#mobile-export-open").click()
  })
  new MutationObserver(() => {
    const action = appState.currentFileOperation || "文件操作"
    $("#mobile-operation-title").textContent = operationDialog.dataset.stage === "compatibility" ? "兼容性确认"
      : `${action}${operationDialog.dataset.outcome === "success" ? "完成" : operationDialog.dataset.outcome === "error" ? "失败" : "处理中"}`
    const disabled = ($("#file-operation-close") as HTMLButtonElement).disabled
    for (const button of operationDialog.querySelectorAll<HTMLButtonElement>("[data-operation-close]")) if (button.disabled !== disabled) button.disabled = disabled
    retry.hidden = operationDialog.dataset.outcome !== "error" || !["保存", "导出", "另存为"].includes(action) || !appState.archive
    retry.textContent = action === "保存" ? "重试保存" : action === "另存为" ? "重试另存为" : "重试导出"
  }).observe(operationDialog, { attributes: true, subtree: true, attributeFilter: ["data-outcome", "data-stage", "disabled"] })

  wireMobileWorkbench(openPage)
  bindDialog(mobileWorkbench)
  mobileBack.addEventListener("click", back)


  const sync = () => {
    if (!mobileLayoutQuery.matches) {
      document.documentElement.removeAttribute("data-mobile-page")
      return
    }
    const page = mobilePage()
    const root = document.documentElement
    if (root.dataset.mobilePage !== page) root.dataset.mobilePage = page
    root.dataset.mobileWelcome = String(page === "home")
    root.toggleAttribute("data-mobile-settings-open", page === "settings")
    syncRouteCopy(page)
    if (page === "home") syncHome()
    if (page === "source") syncSourceFiles()
    const editing = page === "edit"
    mobileBack.hidden = page === "home" || page === "settings"
    mobileBack.setAttribute("aria-label", page === "edit" ? "返回首页" : "返回编辑")
    mobileMore.hidden = !editing
    $("#mobile-undo").hidden = !editing
    $("#mobile-redo").hidden = !editing
    if (page === "resources" && resourceInspector.hidden) inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
    if (page === "edit") {
      const layerStatus = document.querySelector<HTMLElement>(".ui-canvas-layer-status")
      if (layerStatus) {
        // 工具行顺序：方向、外观、图层、画布选项（DESIGN.md §14）。
        const options = $("#mobile-canvas-options")
        if (options.previousElementSibling !== layerStatus) options.before(layerStatus)
      }
    }
    const detail = page === "resources" && !$("#resource-detail").hidden
    if (detail) {
      document.documentElement.dataset.mobileResourceDetail = "true"
    } else {
      delete document.documentElement.dataset.mobileResourceDetail
    }
    if (page === "resources" || page === "edit") {
      const figure = workspaceImageFigure
      const host = page === "resources" && detail ? $("#image-resource-detail") : quickInspector
      if (host && figure.parentElement !== host) host.prepend(figure)
    }
  }

  const observer = new MutationObserver(sync)
  for (const target of [canvasWrap, settingsWorkspace, resourceInspector, quickInspector, sourceEditor, dirty]) {
    observer.observe(target, { attributes: true, attributeFilter: ["class", "hidden", "aria-selected"] })
  }
  observer.observe(inspectorTabs, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] })
  observer.observe(files, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "hidden"] })
  observer.observe($("#resource-detail"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe($("#resource-list-view"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(documentName, { childList: true, characterData: true, subtree: true })
  previewLayout.addEventListener("change", sync)
  mode.addEventListener("change", sync)
  mobileLayoutQuery.addEventListener("change", sync)
  settingsWorkspace.addEventListener("settings-enter", sync)
  sync()
}
