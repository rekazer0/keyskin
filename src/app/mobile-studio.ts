import { openAnimationWorkspace } from "./animation-entry"
import { openWorkspaceToolsDialog } from "./workspace-navigation"
import { wireMobileOverview } from "./mobile-overview"
import { syncDesktopCurrentCard, syncMobileHome } from "./mobile-home"
import { mobileLayoutQuery, mobilePortraitQuery } from "./canvas-interaction"
import { setMobilePane, selectChoice } from "./mobile-layout"
import { exitMobileInspectorFullscreen, isMobileInspectorDragging } from "./mobile-inspector"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { bindDocumentTitle } from "./document-name"
import { stripSkinExtension } from "./skin-path"
import { appState } from "./state"
import { openResources, showResourceList } from "./resource-entry"
import { closeDialog, playPageSlide, playReveal } from "../motion"
import type { WorkbenchPage } from "./mobile-workbench"
import { $, canvasWrap, mode, settingsWorkspace, files, inspectorPane, inspectorTabs, asset, inspectorSourceToggle, quickInspector, sourceEditor, aiDesignPanel, documentName, mobileBack, mobileEditorToolbar, mobileMore, mobileRouteTitle, mobileRouteSubtitle, workspaceImageFigure, resourceInspector, previewLayout, skinState, skinStateControl, dirty } from "./dom"
import { element } from "../dom-element"
import { bindNavigationKeys } from "./navigation-keys"

type MobilePage = "home" | "edit" | "resources" | "animation" | "source" | "ai" | "settings"

function archivedFormat(): string {
  return appState.archive?.format.toUpperCase() ?? ""
}

function dockedSourceVisible(): boolean {
  return mobilePortraitQuery.matches && !sourceEditor.hidden && appState.mobileStandaloneTab !== "source"
}

function dockedAiVisible(): boolean {
  return mobilePortraitQuery.matches && !aiDesignPanel.hidden && appState.mobileStandaloneTab !== "ai"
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
  appState.mobileStandaloneTab = undefined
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
  appState.mobileStandaloneTab = "source"
  const path = appState.selectedPath && !appState.archive.isImage(appState.selectedPath) && !appState.resourceConfigActive
    ? appState.selectedPath
    : appState.layoutPath
  if (path) selectFile(path, "source")
  setSidebarView("source")
  inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="source"]')?.click()
}

function openAi(): void {
  const aiTab = inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="ai"]')
  if (!aiTab || aiTab.hidden) return
  appState.mobileStandaloneTab = "ai"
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
    openAi()
  } else if (page === "tools") {
    openWorkspaceToolsDialog()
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
  if (!mobilePortraitQuery.matches || document.documentElement.dataset.mobilePane === "canvas") return goHome()
  if (dockedSourceVisible() && !inspectorSourceToggle.hidden) {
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
  const openStatePicker = (event: Event) => {
    if (!mobileLayoutQuery.matches || skinStateControl.hidden) return
    event.preventDefault()
    void ensureWorkbench(openPage).then(({ openSkinStatePicker }) => openSkinStatePicker())
  }
  skinStateControl.addEventListener("click", openStatePicker)
  skinState.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown" || event.key === "ArrowUp") openStatePicker(event)
  })
  bindDocumentTitle(mobileRouteTitle)
  mobileBack.addEventListener("click", back)
  $("#mobile-resource-back").addEventListener("click", back)

  const toolbar = mobileEditorToolbar
  const editorTabs = $("#mobile-editor-tabs")
  const project = $("#project-sidebar")
  const projectTabs = $(".sidebar-view-control")
  const heading = projectTabs.parentElement!
  const workspace = $(".workspace")
  const syncOverview = wireMobileOverview(project)
  const backButton = $("#mobile-project-back")
  const nextButton = $("#mobile-project-next")
  // 共用项目树和选中状态，离开竖屏时归还桌面侧栏。
  const placeProject = () => {
    if (mobilePortraitQuery.matches) {
      toolbar.after(project)
      nextButton.before(projectTabs)
    } else {
      workspace.before(project)
      projectTabs.hidden = false
      heading.append(projectTabs)
    }
  }
  placeProject()
  mobilePortraitQuery.addEventListener("change", placeProject)
  const showLayer = (list: boolean) => {
    setMobilePane(list ? "canvas" : "inspector")
    const group = list ? projectTabs : editorTabs
    queueMicrotask(() => group.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true }))
  }
  backButton.addEventListener("click", () => showLayer(true))
  nextButton.addEventListener("click", () => showLayer(false))
  const tabs = [...editorTabs.querySelectorAll<HTMLButtonElement>("button")]
  bindNavigationKeys(projectTabs, "button", true)
  bindNavigationKeys(editorTabs, "button", true)
  const inspectorButton = (tab: HTMLButtonElement) => {
    const name = tab.dataset.mobileEditorPage
    return inspectorTabs.querySelector<HTMLButtonElement>(`[data-inspector-tab="${name === "edit" ? "properties" : name}"]`)!
  }
  for (const tab of tabs) tab.addEventListener("click", () => {
    if (tab.ariaPressed === "true") return
    const page = mobilePage()
    if (page === "source" || page === "ai") {
      if (tab.dataset.mobileEditorPage === "edit") goEdit()
      else if (tab.dataset.mobileEditorPage === "source") openSource()
      else openPage("ai")
      return
    }
    appState.mobileStandaloneTab = undefined
    inspectorButton(tab).click()
  })

  let swipe: { x: number; y: number; list: boolean; header: boolean } | undefined
  inspectorPane.addEventListener("touchstart", event => {
    swipe = undefined
    if (!mobilePortraitQuery.matches || event.touches.length !== 1) return
    const target = event.target as Element
    if (target.closest("input, textarea, select, [contenteditable], [role=slider], [data-scrub], .ui-direction-pad, .source-tree-scrollbar, .cm-editor, deep-chat, #resource-inspector, .inspector-rail")) return
    const touch = event.touches[0]
    swipe = { x: touch.clientX, y: touch.clientY, list: !projectTabs.hidden, header: toolbar.contains(target) }
  }, { passive: true })
  inspectorPane.addEventListener("touchcancel", () => { swipe = undefined })
  inspectorPane.addEventListener("touchend", event => {
    const start = swipe
    swipe = undefined
    if (!start || event.touches.length || start.list !== !projectTabs.hidden || isMobileInspectorDragging()) return
    const touch = event.changedTouches[0]
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y
    if (Math.abs(dx) < 32 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    if (start.list) {
      if (dx < 0) showLayer(false)
    } else if (dx > 0 && !backButton.hidden) {
      showLayer(true)
    } else if (start.header) {
      const visible = tabs.filter(tab => !tab.hidden && !tab.disabled)
      const current = visible.findIndex(tab => tab.ariaPressed === "true")
      if (current >= 0) visible[current + (dx < 0 ? 1 : -1)]?.click()
    }
  }, { passive: true })

  let previousView: MobilePage | "overview" | "files" | undefined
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
      return
    }
    const root = document.documentElement
    if (root.dataset.mobilePage !== page) root.dataset.mobilePage = page
    const split = page === "edit" || page === "animation"
    const layered = mobilePortraitQuery.matches && split
    const list = layered && root.dataset.mobilePane === "canvas"
    if (mobilePortraitQuery.matches) projectTabs.hidden = !list
    editorTabs.hidden = list
    backButton.hidden = !layered || list
    nextButton.hidden = !list
    inspectorPane.toggleAttribute("data-project-list", list)
    if (list && appState.sidebarView === "overview") syncOverview()
    const view = list ? appState.sidebarView === "overview" ? "overview" : "files"
      : split && dockedSource ? "source"
      : split && dockedAi ? "ai"
      : page === "animation" ? "edit" : page
    for (const tab of tabs) {
      tab.disabled = layered && inspectorButton(tab).disabled
      const selected = String(tab.dataset.mobileEditorPage === view)
      if (tab.ariaPressed !== selected) tab.ariaPressed = selected
    }
    syncRouteCopy(page)
    if (page === "home") {
      if (mobilePortraitQuery.matches) syncMobileHome()
      else syncDesktopCurrentCard()
    }
    if (page === "source") syncSourceFiles()
    const editing = page === "edit"
    if (editing) {
      mobileRouteTitle.setAttribute("role", "button")
      mobileRouteTitle.tabIndex = 0
      mobileRouteTitle.title = documentName.title
    } else {
      mobileRouteTitle.removeAttribute("role")
      mobileRouteTitle.removeAttribute("tabindex")
      mobileRouteTitle.removeAttribute("title")
    }
    mobileBack.hidden = page === "home" || page === "settings" || page === "resources"
    const backToEdit = !list && (dockedAi || dockedSource && !inspectorSourceToggle.hidden)
    mobileBack.setAttribute("aria-label", editing && !backToEdit ? "返回首页" : "返回编辑")
    mobileMore.hidden = !editing
    $("#mobile-undo").hidden = !editing
    $("#mobile-redo").hidden = !editing
    if (page === "resources" && resourceInspector.hidden) inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
    const detail = page === "resources" && !$("#resource-detail").hidden
    if (page === "resources" || page === "edit") {
      // 编辑页的图片（含皮肤信息的效果预览）和桌面一样画在画布里；只有资源详情把它借进检查器。
      const figure = workspaceImageFigure
      const host = page === "resources" && detail ? $("#image-resource-detail") : canvasWrap
      if (figure.parentElement !== host) {
        if (host === canvasWrap) $("#preview-coordinates").before(figure)
        else host.prepend(figure)
      }
    }
    if (mobilePortraitQuery.matches && previousView && previousView !== view) {
      const content = list ? project : view === "resources" ? resourceInspector : view === "source" ? sourceEditor
        : view === "ai" ? aiDesignPanel : !split ? null : asset.hidden ? quickInspector : asset
      const tabOrder: string[] = ["overview", "files", "edit", "source", "ai"]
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
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mobile-pane"] })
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
