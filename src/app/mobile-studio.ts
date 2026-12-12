import { openAnimationWorkspace } from "./animation-entry"
import { syncMobileHome } from "./mobile-home"
import { mobileLayoutQuery, mobilePortraitQuery } from "./canvas-interaction"
import { setMobilePane, selectChoice } from "./mobile-layout"
import { exitMobileInspectorFullscreen } from "./mobile-inspector"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { stripSkinExtension } from "./skin-path"
import { appState } from "./state"
import { openResources, showResourceList } from "./resource-entry"
import { closeDialog, playPageSlide, playReveal } from "../motion"
import type { WorkbenchPage } from "./mobile-workbench"
import { $, canvasWrap, mode, settingsWorkspace, files, inspectorTabs, inspectorSourceToggle, quickInspector, sourceEditor, aiDesignPanel, documentName, mobileNavigation, mobileBack, mobileMore, mobileRouteTitle, mobileRouteSubtitle, workspaceImageFigure, resourceInspector, previewLayout, dirty, workspaceToolsDialog } from "./dom"
import { element } from "../dom-element"
import { bindNavigationKeys } from "./navigation-keys"

type MobilePage = "home" | "edit" | "resources" | "animation" | "source" | "ai" | "settings"

function archivedFormat(): string {
  return appState.archive?.format.toUpperCase() ?? ""
}

function dockedSourceVisible(): boolean {
  return mobilePortraitQuery.matches && !inspectorSourceToggle.hidden && !sourceEditor.hidden
}

function dockedAiVisible(): boolean {
  return mobilePortraitQuery.matches && !aiDesignPanel.hidden && !appState.mobileStandaloneAi
}

function mobilePage(): MobilePage {
  if (!settingsWorkspace.hidden) return "settings"
  if (!appState.archive || canvasWrap.classList.contains("empty")) return "home"
  if (appState.resourceConfigActive) return "resources"
  if (appState.animationDesignMode !== "all") return "animation"
  if ((!sourceEditor.hidden || appState.inspectorTab === "source") && !dockedSourceVisible()) return "source"
  if (appState.inspectorTab === "ai" && !dockedAiVisible()) return "ai"
  return "edit"
}

function setRouteCopy(title: string, subtitle: string): void {
  if (mobileRouteTitle.textContent !== title) mobileRouteTitle.textContent = title
  if (mobileRouteSubtitle.textContent !== subtitle) mobileRouteSubtitle.textContent = subtitle
}

function syncRouteCopy(page: MobilePage): void {
  const name = stripSkinExtension(documentName.textContent ?? "").trim() || "未命名皮肤"
  const format = archivedFormat()
  if (page === "edit") {
    setRouteCopy(name, "")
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

function goHome(): void {
  $("#recent-files").click()
  $<HTMLElement>(".welcome-main")?.scrollTo({ top: 0 })
}

function goEdit(): void {
  if (!appState.archive) return
  appState.mobileStandaloneAi = false
  canvasWrap.classList.remove("empty")
  const layoutPath = appState.layoutPath
  if (layoutPath && (appState.resourceConfigActive || appState.animationDesignMode !== "all" || appState.selectedPath !== layoutPath)) {
    appState.animationDesignMode = "all"
    selectFile(layoutPath, "overview")
  }
  setSidebarView("overview")
  appState.animationWorkspace?.update(false)
  const properties = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')
  if (properties && properties.getAttribute("aria-selected") !== "true") properties.click()
  void selectChoice(mode, "edit")
  setMobilePane("inspector")
}

async function openAnimation(): Promise<void> {
  const workspaceMode = appState.animationWorkspaceMode
  const entries = [...files.querySelectorAll<HTMLButtonElement>(`.sidebar-overview [data-nav-mode="${workspaceMode}"]`)]
  const entry = entries.find(button => button.dataset.path === appState.selectedPath) ?? entries[0]
  await openAnimationWorkspace(entry)
  if (appState.animationDesignMode === "all") return
  const properties = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')
  if (properties && properties.getAttribute("aria-selected") !== "true") properties.click()
  setMobilePane("inspector")
  quickInspector.scrollTop = 0
  window.setTimeout(() => {
    const rail = [...document.querySelectorAll<HTMLButtonElement>("#mobile-inspector-groups > button")]
    const target = rail.find(button => /动效|动画/.test(button.textContent ?? ""))
    if (target && target.getAttribute("aria-pressed") !== "true") target.click()
  }, 160)
}

function openSource(): void {
  if (!appState.archive) return
  appState.mobileStandaloneAi = false
  const path = appState.selectedPath && !appState.archive.isImage(appState.selectedPath) && !appState.resourceConfigActive
    ? appState.selectedPath
    : appState.layoutPath
  if (path) selectFile(path, "source")
  setSidebarView("source")
  inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="source"]')?.click()
}

function openAi(standalone = false): void {
  const aiTab = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="ai"]')
  if (!aiTab || aiTab.hidden) return
  appState.mobileStandaloneAi = standalone
  aiTab.click()
}

let workbenchMod: Promise<typeof import("./mobile-workbench")> | undefined
function ensureWorkbench(openPage: (page: WorkbenchPage) => void) {
  workbenchMod ??= import("./mobile-workbench").then((module) => {
    module.wireMobileWorkbench(openPage)
    return module
  }).catch((error) => {
    workbenchMod = undefined
    throw error
  })
  return workbenchMod
}

function openPage(page: WorkbenchPage): void {
  if (page === "resources") {
    if (!appState.archive) return
    canvasWrap.classList.remove("empty")
    if (appState.animationDesignMode !== "all") goEdit()
    if (!appState.resourceConfigActive) openResources("style")
    inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
    if (appState.resourceConfigActive) showResourceList()
  } else if (page === "animation") {
    void openAnimation()
  } else if (page === "source") {
    openSource()
  } else if (page === "ai") {
    if (appState.resourceConfigActive || appState.animationDesignMode !== "all") goEdit()
    openAi(true)
  } else if (page === "tools") {
    workspaceToolsDialog.showModal()
  } else if (page === "canvas-options") {
    void ensureWorkbench(openPage).then(({ openCanvasOptions }) => openCanvasOptions())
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
  if (dockedSourceVisible()) {
    inspectorSourceToggle.click()
    return
  }
  if (dockedAiVisible()) {
    inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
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

  $("#mobile-more").addEventListener("click", () => void ensureWorkbench(openPage).then(({ openWorkbench }) => openWorkbench()))
  $("#mobile-canvas-options").addEventListener("click", () => void ensureWorkbench(openPage).then(({ openCanvasOptions }) => openCanvasOptions()))
  mobileBack.addEventListener("click", back)
  mobileNavigation.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-mobile-nav]")
    if (!button || button.disabled) return
    const target = button.dataset.mobileNav as "home" | "edit" | "resources" | "settings"
    const current = mobilePage()
    if (target === current) return
    if (target === "home") goHome()
    else if (target === "edit") goEdit()
    else if (target === "resources") openPage("resources")
    else if (target === "settings") openPage("settings")
  })

  const editorTabs = $("#mobile-editor-tabs")
  const tabs = [...editorTabs.querySelectorAll<HTMLButtonElement>("button")]
  bindNavigationKeys(editorTabs, "button", true)
  for (const tab of tabs) tab.addEventListener("click", () => {
    const target = tab.dataset.mobileEditorPage as "edit" | "ai" | "source"
    const page = mobilePage()
    if (target === "edit") {
      appState.mobileStandaloneAi = false
      if (dockedSourceVisible()) inspectorSourceToggle.click()
      else if (dockedAiVisible()) inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
      else if (page !== "edit" && page !== "animation") goEdit()
    } else if (target === "ai") {
      if (dockedAiVisible() || page === "ai") return
      if (page === "edit" || page === "animation") openAi(false)
      else openPage("ai")
    } else if (target === "source") {
      if (dockedSourceVisible() || page === "source") return
      appState.mobileStandaloneAi = false
      if (page === "edit" || page === "animation") {
        if (!inspectorSourceToggle.hidden) inspectorSourceToggle.click()
        else {
          const button = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="source"]')
          if (button && !button.disabled) button.click()
          else openSource()
        }
      } else {
        openSource()
      }
    }
  })
  let swipe: { id: number; x: number; y: number } | undefined
  let suppressTap = false
  editorTabs.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return
    suppressTap = false
    if (event.pointerType !== "mouse") swipe = { id: event.pointerId, x: event.clientX, y: event.clientY }
  })
  editorTabs.addEventListener("pointercancel", event => { if (swipe?.id === event.pointerId) swipe = undefined })
  editorTabs.addEventListener("pointerup", event => {
    if (swipe?.id !== event.pointerId) return
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y
    swipe = undefined
    if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    suppressTap = true
    const visibleTabs = tabs.filter(tab => !tab.hidden)
    const current = visibleTabs.findIndex(tab => tab.ariaPressed === "true")
    if (current >= 0) visibleTabs[current + (dx < 0 ? 1 : -1)]?.click()
  })
  editorTabs.addEventListener("click", event => {
    if (suppressTap && event.detail) event.stopImmediatePropagation()
  }, true)

  let previousView: MobilePage | undefined
  let previousSplit = false
  const sync = () => {
    const page = mobilePage()
    const dockedSource = dockedSourceVisible()
    const dockedAi = dockedAiVisible()
    if (!mobilePortraitQuery.matches || page === "home" || page === "settings" || page === "resources") exitMobileInspectorFullscreen()
    if (!mobileLayoutQuery.matches) {
      previousView = undefined
      previousSplit = false
      document.documentElement.removeAttribute("data-mobile-page")
      delete document.documentElement.dataset.mobileResourceDetail
      delete document.documentElement.dataset.mobileSettingsDetail
      return
    }
    const root = document.documentElement
    if (root.dataset.mobilePage !== page) root.dataset.mobilePage = page
    const view = (page === "edit" || page === "animation") && dockedSource ? "source"
      : (page === "edit" || page === "animation") && dockedAi ? "ai"
      : page === "animation" ? "edit" : page
    for (const tab of tabs) {
      const selected = String(tab.dataset.mobileEditorPage === view)
      if (tab.ariaPressed !== selected) tab.ariaPressed = selected
    }
    const hasArchive = Boolean(appState.archive)
    const navPage = page === "home" || page === "resources" || page === "settings" ? page : "edit"
    for (const button of mobileNavigation.querySelectorAll<HTMLButtonElement>("[data-mobile-nav]")) {
      const target = button.dataset.mobileNav
      button.disabled = !hasArchive && (target === "edit" || target === "resources")
      button.ariaCurrent = target === navPage ? "page" : null
    }
    root.dataset.mobileWelcome = String(page === "home")
    root.toggleAttribute("data-mobile-settings-open", page === "settings")
    if (page === "settings" && settingsWorkspace.dataset.mobileSettings === "detail") {
      root.dataset.mobileSettingsDetail = "true"
    } else {
      delete root.dataset.mobileSettingsDetail
    }
    syncRouteCopy(page)
    if (page === "home" && mobilePortraitQuery.matches) syncMobileHome()
    if (page === "source") syncSourceFiles()
    const editing = page === "edit"
    mobileBack.hidden = page === "home" || page === "settings" || page === "resources"
    mobileBack.setAttribute("aria-label", page === "edit" && !dockedSource && !dockedAi ? "返回首页" : "返回编辑")
    mobileMore.hidden = !editing
    $("#mobile-undo").hidden = !editing
    $("#mobile-redo").hidden = !editing
    if (page === "resources" && resourceInspector.hidden) inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
    if (page === "edit" || page === "animation") {
      const layerStatus = document.querySelector<HTMLElement>(".ui-canvas-layer-status")
      if (layerStatus) {
        const next = $('.preview-choice[data-mobile-choice="orientation"]')
        if (next.previousElementSibling !== layerStatus) next.before(layerStatus)
      }
    }
    const detail = page === "resources" && !$("#resource-detail").hidden
    if (detail) {
      document.documentElement.dataset.mobileResourceDetail = "true"
    } else {
      delete document.documentElement.dataset.mobileResourceDetail
    }
    if (page === "resources" || page === "edit") {
      // 编辑页的图片（含皮肤信息的效果预览）和桌面一样画在画布里；只有资源详情把它借进检查器。
      const figure = workspaceImageFigure
      const host = page === "resources" && detail ? $("#image-resource-detail") : canvasWrap
      if (figure.parentElement !== host) {
        if (host === canvasWrap) $("#preview-coordinates").before(figure)
        else host.prepend(figure)
      }
    }
    const split = page === "edit" || page === "animation"
    if (mobilePortraitQuery.matches && previousView && previousView !== view) {
      const content = view === "resources" ? resourceInspector : view === "source" ? sourceEditor
        : view === "ai" ? aiDesignPanel : page === "edit" || page === "animation" ? quickInspector : null
      const tabOrder: MobilePage[] = ["edit", "ai", "source"]
      const prevIndex = tabOrder.indexOf(previousView)
      const nextIndex = tabOrder.indexOf(view)
      const sameLayer = root.hasAttribute("data-mobile-inspector-fullscreen") || previousSplit === split
      if (content && prevIndex >= 0 && nextIndex >= 0 && sameLayer) {
        playPageSlide(content, nextIndex > prevIndex ? 1 : -1, { duration: "slow", distance: "var(--space-md)" })
      } else {
        playReveal(content, "slow")
      }
    }
    previousView = view
    previousSplit = split
  }

  const observer = new MutationObserver(sync)
  for (const target of [canvasWrap, settingsWorkspace, resourceInspector, quickInspector, sourceEditor, aiDesignPanel, inspectorSourceToggle, dirty]) {
    observer.observe(target, { attributes: true, attributeFilter: ["class", "hidden", "aria-selected", "data-mobile-settings"] })
  }
  observer.observe(inspectorTabs, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] })
  observer.observe(files, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected", "hidden"] })
  observer.observe($("#resource-detail"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe($("#resource-list-view"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(documentName, { childList: true, characterData: true, subtree: true })
  previewLayout.addEventListener("change", sync)
  mode.addEventListener("change", sync)
  mobileLayoutQuery.addEventListener("change", sync)
  mobilePortraitQuery.addEventListener("change", sync)
  settingsWorkspace.addEventListener("settings-enter", sync)
  sync()
}
