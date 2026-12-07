import { wireMobileSettings } from "./mobile-settings"
import { syncMobileHome, wireMobileHome } from "./mobile-home"
import { element, iconButton } from "../dom-element"
import { showResourceList } from "./resource-inspector"
import { openResources } from "./resource-navigation"
import { createIcon } from "../icons"
import { bindDialog } from "./ask"
import { closeDialog } from "../motion"
import { appState } from "./state"
import { Channel, invoke } from "@tauri-apps/api/core"
import { isAndroidTauri, mobilePortraitQuery } from "./canvas-interaction"
import { setMobilePane, selectChoice } from "./mobile-layout"
import { resizeMobileInspector } from "./mobile-inspector"
import { selectFile } from "./navigation"
import { setSidebarView } from "./source-files"
import { nativeSettings, showSettingsPage } from "./preferences"
import { setGuidesVisible, setPreviewPanLocked } from "./preview-render"
import { $, canvasWrap, mode, theme, orientation, device, deviceShell, previewModes, previewModeTrigger, previewLayerPress, settingsWorkspace, files, mobileAppMore, resourceInspector, resourceListTitle, newButton, inspectorTabs, workspaceImageFigure, skinFieldsGroup, mobileProjectDialog, mobileProjectToggle, sidebarPane, workspacePane, welcomeScroller, sourceEditor, documentName, inspectorSourceToggle, quickInspector, skinStateControl } from "./dom"

function wireAndroidInsets(root: HTMLElement): void {
  if (!isAndroidTauri()) return
  const handler = new Channel<Record<string, number>>()
  handler.onmessage = overlap => {
    for (const edge of ["top", "bottom", "left", "right"]) {
      const value = overlap[edge] ?? 0
      root.style.setProperty(`--android-overlap-${edge}`, `${value / window.devicePixelRatio}px`)
    }
    root.dispatchEvent(new CustomEvent("android-ime-overlap", { detail: (overlap.ime ?? 0) / window.devicePixelRatio }))
  }
  void invoke("observe_window_insets", { handler }).catch(() => {})
}

/** 手机导航只组织现有视图，文件编辑和提交仍走各自模块。 */
export function wireMobileStudio(): void {
  const operationDialog = $("#file-operation-dialog") as HTMLDialogElement
  for (const button of operationDialog.querySelectorAll<HTMLButtonElement>("[data-operation-close]")) button.addEventListener("click", () => ($("#file-operation-close") as HTMLButtonElement).click())
  $("#mobile-operation-share").addEventListener("click", async () => { await closeDialog(operationDialog); $("#mobile-share").click() })
  const retry = $("#mobile-operation-retry") as HTMLButtonElement
  retry.addEventListener("click", async () => {
    const action = appState.currentFileOperation
    if (appState.fileOperationRunning || !appState.archive || !["保存", "导出", "另存为"].includes(action)) return
    await closeDialog(operationDialog)
    $(action === "保存" ? "#save" : "#mobile-export-open").click()
  })
  new MutationObserver(() => {
    const action = appState.currentFileOperation || "文件操作"
    $("#mobile-operation-title").textContent = operationDialog.dataset.stage === "compatibility" ? "兼容性确认" : `${action}${operationDialog.dataset.outcome === "success" ? "完成" : operationDialog.dataset.outcome === "error" ? "失败" : "处理中"}`
    const disabled = ($("#file-operation-close") as HTMLButtonElement).disabled
    for (const button of operationDialog.querySelectorAll<HTMLButtonElement>("[data-operation-close]")) if (button.disabled !== disabled) button.disabled = disabled
    retry.hidden = operationDialog.dataset.outcome !== "error" || !["保存", "导出", "另存为"].includes(action) || !appState.archive
    retry.textContent = action === "保存" ? "重试保存" : action === "另存为" ? "重试另存为" : "重试导出"
  }).observe(operationDialog, { attributes: true, subtree: true, attributeFilter: ["data-outcome", "data-stage", "disabled"] })
  const root = document.documentElement
  wireAndroidInsets(root)
  const nav = $("#mobile-navigation")
  const navButtons = Array.from(nav.querySelectorAll<HTMLButtonElement>("button"))
  const recentViewport = $("#recent-viewport")
  const recent = $(".welcome-recent")
  const syncRecentEmpty = () => $(".welcome-main").classList.toggle("mobile-recent-empty", recent.hasAttribute("data-platform-hidden") || recentViewport.hidden)
  const recentObserver = new MutationObserver(() => {
    syncRecentEmpty()
    if (mobilePortraitQuery.matches && canvasWrap.classList.contains("empty")) syncMobileHome()
  })
  recentObserver.observe(recentViewport, { attributes: true, attributeFilter: ["hidden"] })
  recentObserver.observe(recent, { attributes: true, attributeFilter: ["data-platform-hidden"] })
  recentObserver.observe($("#welcome-recent-grid"), { childList: true })
  syncRecentEmpty()
  const resourceSearch = $<HTMLInputElement>("#resource-search")
  const resourceSort = $("#resource-sort-field")
  const sortHome = resourceSort.parentElement!
  const resourceHeading = $("#resource-page-heading")
  const resourceTheme = $("#resource-theme")
  const themeHome = resourceTheme.parentElement!
  const resourceHeaderActions = $(".mobile-resource-header-actions")
  const createResource = $("#resource-create-style")
  const createHome = document.createComment("resource create action")
  createResource.before(createHome)
  bindDialog(mobileProjectDialog)
  mobileProjectDialog.addEventListener("close", () => {
    workspacePane.before(sidebarPane)
    sidebarPane.inert = mobilePortraitQuery.matches
    mobileProjectToggle.setAttribute("aria-expanded", "false")
  })
  mobileProjectToggle.addEventListener("click", () => setMobilePane("layout"))
  const routeTitle = element("strong", "mobile-route-title")
  const routeClose = iconButton("x", "返回编辑", () => nav.querySelector<HTMLButtonElement>('[data-mobile-page="edit"]')!.click())
  routeClose.classList.add("mobile-route-close")
  $(".titlebar").append(routeTitle)
  $(".titlebar-right").append(routeClose)
  const aiHeading = element("header", "mobile-ai-heading")
  const aiContext = element("p", "ui-field-note")
  aiHeading.append(Object.assign(element("h1"), { textContent: "AI 设计" }), aiContext)
  $("#ai-design-panel").prepend(aiHeading)
  const figureHome = workspaceImageFigure.parentElement!
  let sourceWorkspace = false
  const sourceReturn = element("button", "ui-button mobile-source-return")
  sourceReturn.type = "button"
  sourceReturn.textContent = "返回属性"
  sourceReturn.addEventListener("click", () => {
    if (sourceWorkspace) {
      sourceWorkspace = false
      setSidebarView("overview")
      if (appState.layoutPath && appState.selectedPath !== appState.layoutPath) selectFile(appState.layoutPath)
    }
    showInspector("properties")
  })
  $(".inspector-view-controls").append(sourceReturn)
  const syncNavigation = () => {
    if (!mobilePortraitQuery.matches) return
    const settings = !settingsWorkspace.hidden
    root.toggleAttribute("data-mobile-settings-open", settings)
    const page = settings ? "settings" : root.dataset.mobilePage
    for (const button of navButtons) {
      const current = (button.dataset.mobilePage ?? button.dataset.settingsEntry) === page ? "page" : null
      if (button.getAttribute("aria-current") === current) continue
      if (current) button.setAttribute("aria-current", current)
      else button.removeAttribute("aria-current")
    }
  }
  new MutationObserver(syncNavigation).observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden"] })
  const showInspector = (tab: "ai" | "properties") => {
    const button = inspectorTabs.querySelector<HTMLButtonElement>(`[data-inspector-tab="${tab}"]`)
    // Switching inspector tabs already opens the pane; an unchanged tab just needs to be shown.
    if (appState.inspectorTab !== tab && button && !button.disabled) button.click()
    else setMobilePane("inspector")
  }
  for (const button of nav.querySelectorAll<HTMLButtonElement>("[data-mobile-page]")) button.addEventListener("click", () => {
    const page = button.dataset.mobilePage!
    if (sourceWorkspace && page === "edit") setSidebarView("overview")
    sourceWorkspace = false
    if (page === "home") {
      $("#recent-files").click()
      welcomeScroller?.scrollTo({ top: 0 })
      return
    }
    if (button.hidden || !appState.archive) return
    const returningFromHome = canvasWrap.classList.contains("empty")
    canvasWrap.classList.remove("empty")
    selectChoice(mode, "edit")
    if (page === "resources") {
      if (!appState.resourceConfigActive) openResources()
      showInspector("properties")
    } else {
      if (appState.layoutPath && appState.selectedPath !== appState.layoutPath) selectFile(appState.layoutPath)
      showInspector(page === "ai" ? "ai" : "properties")
      if (page === "edit" && returningFromHome && appState.selectedKeySections.length && root.dataset.mobilePanel === "peek") resizeMobileInspector(50)
    }
  })
  if (!nativeSettings) {
    $("#mobile-web-edition").hidden = false
    $("#mobile-home-local").hidden = false
  }
  wireMobileHome()
  $("#mobile-welcome-new").addEventListener("click", () => newButton.click())
  const previewToolbar = $(".preview-toolbar")
  const previewModesHome = previewModes.parentElement!
  const openCanvasOptions = () => {
    const dialog = element("dialog", "ui-dialog ui-mobile-sheet")
    dialog.dataset.variant = "canvas-options"
    dialog.setAttribute("aria-label", "画布选项")
    const form = element("form")
    form.method = "dialog"
    const header = element("header", "ui-dialog-header")
    header.append(Object.assign(element("h2"), { textContent: "画布选项" }))
    const body = element("div", "ui-dialog-body")
    const row = (label: string, control: HTMLElement) => {
      const field = element("div", "ui-field")
      field.append(Object.assign(element("span"), { textContent: label }), control)
      body.append(field)
      return field
    }
    const segmented = (label: string, select: HTMLSelectElement) => {
      const choices = element("div", "ui-segmented")
      choices.setAttribute("role", "group")
      choices.setAttribute("aria-label", label)
      choices.setAttribute("data-fill", "")
      const buttons = [...select.options].map(option => {
        const button = element("button")
        button.type = "button"
        button.textContent = option.textContent
        button.addEventListener("click", async () => {
          await selectChoice(select, option.value)
          for (const [index, sibling] of buttons.entries()) sibling.setAttribute("aria-pressed", String(select.options[index]?.value === select.value))
        })
        choices.append(button)
        return button
      })
      for (const [index, button] of buttons.entries()) button.setAttribute("aria-pressed", String(select.options[index]?.value === select.value))
      row(label, choices)
    }
    const toggle = (label: string, checked: boolean, change: (value: boolean) => void) => {
      const input = element("input", "ui-switch")
      input.type = "checkbox"
      input.setAttribute("role", "switch")
      input.checked = checked
      input.addEventListener("change", () => change(input.checked))
      const field = element("label", "ui-field")
      field.append(Object.assign(element("span"), { textContent: label }), input)
      body.append(field)
      return { field, input }
    }
    // 预览模式沿用画布自己的菜单项，这里只把当前模式镜像成分段控件。
    const modeItems = [...previewModes.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")]
    const modeNames: Record<string, string> = { default: "默认", overview: "全局", flat: "图层", "3d": "3D" }
    const modeChoices = element("div", "ui-segmented")
    modeChoices.setAttribute("role", "group")
    modeChoices.setAttribute("aria-label", "预览模式")
    modeChoices.setAttribute("data-fill", "")
    const modeButtons = modeItems.map(item => {
      const button = element("button")
      button.type = "button"
      button.textContent = modeNames[item.dataset.previewMode ?? ""] ?? item.textContent!.trim()
      button.addEventListener("click", () => item.click())
      modeChoices.append(button)
      return button
    })
    const syncModes = () => modeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(modeItems[index].ariaChecked === "true")))
    const modeObserver = new MutationObserver(syncModes)
    for (const item of modeItems) modeObserver.observe(item, { attributes: true, attributeFilter: ["aria-checked"] })
    syncModes()
    row("预览模式", modeChoices)
    const press = toggle("按下状态", previewLayerPress.ariaPressed === "true", () => previewLayerPress.click())
    press.field.hidden = previewLayerPress.hidden
    const pressObserver = new MutationObserver(() => {
      press.field.hidden = previewLayerPress.hidden
      press.input.checked = previewLayerPress.ariaPressed === "true"
    })
    pressObserver.observe(previewLayerPress, { attributes: true, attributeFilter: ["aria-pressed", "hidden"] })
    const deviceField = element("span", "ui-input ui-select")
    const deviceSelect = device.cloneNode(true) as HTMLSelectElement
    deviceSelect.removeAttribute("id")
    deviceSelect.value = device.value
    deviceSelect.addEventListener("change", () => selectChoice(device, deviceSelect.value))
    deviceField.append(deviceSelect)
    row("设备与背景", deviceField)
    segmented("方向", orientation)
    segmented("外观", theme)
    toggle("辅助线与安全区", appState.guidesVisible, setGuidesVisible)
    toggle("单指拖动平移", !appState.previewPanLocked, value => setPreviewPanLocked(!value))
    form.append(header, body)
    dialog.append(form)
    bindDialog(dialog)
    dialog.addEventListener("close", () => { modeObserver.disconnect(); pressObserver.disconnect(); dialog.remove() }, { once: true })
    document.body.append(dialog)
    dialog.showModal()
  }
  $("#mobile-app-more [data-mobile-action=mobile-canvas-options]").addEventListener("click", () => {
    mobileAppMore.open = false
    mobileAppMore.querySelector("summary")?.focus()
    openCanvasOptions()
  })
  const canvasOptions = iconButton("sliders-horizontal", "画布选项", openCanvasOptions)
  canvasOptions.id = "mobile-canvas-options"
  canvasOptions.dataset.variant = "filled"
  canvasOptions.setAttribute("aria-haspopup", "dialog")
  $(".preview-toolbar-end").append(canvasOptions)
  const previewReturn = element("button", "ui-button mobile-preview-return")
  previewReturn.type = "button"
  previewReturn.dataset.variant = "primary"
  previewReturn.append(createIcon("pen-line"), "开始编辑")
  previewReturn.addEventListener("click", () => navButtons.find(button => button.dataset.mobilePage === "edit")?.click())
  workspacePane.append(previewReturn)
  const accentInput = $("#interface-accent") as HTMLInputElement
  const accents = element("div", "mobile-accent-presets")
  for (const [name, label] of [["blue", "蓝色"], ["green", "雾绿"], ["purple", "紫色"], ["coral", "珊瑚"], ["slate", "石墨"]]) {
    const button = element("button", "ui-button")
    button.type = "button"
    button.dataset.accent = name
    button.setAttribute("aria-label", label)
    button.addEventListener("click", () => {
      accentInput.value = getComputedStyle(root).getPropertyValue(`--accent-preset-${name}`).trim()
      accentInput.dispatchEvent(new Event("change", { bubbles: true }))
    })
    accents.append(button)
  }
  const accentRow = accentInput.closest(".settings-row")!
  accentRow.classList.add("mobile-settings-accent-row")
  accentRow.append(accents)
  const modelNotice = element("section", "ui-section mobile-model-notice")
  modelNotice.append(Object.assign(element("h3"), { textContent: "在桌面应用中配置模型" }), Object.assign(element("p", "ui-field-note"), { textContent: "AI 设计需要桌面应用与已授权的模型服务。普通编辑和本地改色无需上传。" }))
  if (!nativeSettings) settingsWorkspace.querySelector("[data-settings-panel=model]")!.prepend(modelNotice)
  const modelLink = element("button", "ui-list-item mobile-model-link")
  modelLink.type = "button"
  modelLink.append(createIcon("sparkles"), "AI 模型", createIcon("chevron-right"))
  modelLink.addEventListener("click", () => showSettingsPage("model"))
  settingsWorkspace.querySelector(".settings-sidebar")!.insertBefore(modelLink, $("#settings-tab-about"))
  modelLink.hidden = !$("#settings-model-nav").hidden
  const unavailableModel = element("section", "mobile-model-unavailable")
  unavailableModel.append(Object.assign(element("h3"), { textContent: "对话模型" }), Object.assign(element("div"), { textContent: "服务商 · 未配置" }), Object.assign(element("div"), { textContent: "模型 · 请在桌面应用中设置" }), Object.assign(element("h3"), { textContent: "生图模型" }), Object.assign(element("div"), { textContent: "图片生成服务 · 未配置" }), Object.assign(element("p", "ui-field-note"), { textContent: "仅授权后，内容才发送到模型服务。普通编辑、预览和导出始终在本机处理。" }))
  settingsWorkspace.querySelector("[data-settings-panel=model]")!.append(unavailableModel)
  const modelPage = settingsWorkspace.querySelector<HTMLElement>("[data-settings-panel=model]")!
  if (modelLink.hidden === false) modelPage.removeAttribute("data-platform-hidden")
  modelPage.dataset.mobileUnavailable = String(!modelLink.hidden)
  wireMobileSettings()
  const sync = () => {
    const empty = canvasWrap.classList.contains("empty")
    if (empty || appState.inspectorTab !== "source") sourceWorkspace = false
    const globalSource = sourceWorkspace && !sourceEditor.hidden && !appState.resourceConfigActive
    const portrait = mobilePortraitQuery.matches
    // 全局预览临时用交互模式处理画布事件，工具栏仍跟随进入前的编辑状态。
    const mobileMode = appState.layoutOverview?.mode ?? mode.value
    const mobilePreview = portrait && mobileMode === "preview" && !empty && !globalSource
    resourceSearch.placeholder = portrait ? "搜索样式、图片或音效" : "搜索"
    const modeParent = portrait ? skinStateControl.parentElement : previewModesHome
    if (previewModes.parentElement !== modeParent) {
      previewModes.open = false
      if (portrait) {
        skinStateControl.after(previewModes)
        previewModeTrigger.dataset.variant = "filled"
      } else {
        previewModesHome.append(previewModes)
        delete previewModeTrigger.dataset.variant
      }
    }
    if (portrait) {
      if (resourceSort.parentElement !== resourceHeading) resourceHeading.append(resourceSort)
      if (resourceTheme.parentElement !== resourceHeaderActions) resourceHeaderActions.prepend(resourceTheme)
      if (createResource.parentElement !== resourceHeaderActions) resourceHeaderActions.append(createResource)
      // 图层入口在手机上并入工具行，画布上不再留悬浮胶囊。
      const layerStatus = canvasWrap.querySelector<HTMLElement>(".ui-canvas-layer-status")
      if (layerStatus) previewModes.after(layerStatus)
    } else {
      if (resourceSort.parentElement !== sortHome) sortHome.append(resourceSort)
      if (resourceTheme.parentElement !== themeHome) themeHome.insertBefore(resourceTheme, $("#resource-page-tabs"))
      if (createResource.previousSibling !== createHome) createHome.after(createResource)
      const layerStatus = previewToolbar.querySelector<HTMLElement>(".ui-canvas-layer-status")
      if (layerStatus) deviceShell.before(layerStatus)
    }
    if (!portrait) {
      if (workspaceImageFigure.parentElement !== figureHome && !workspaceImageFigure.closest("#atlas-editor-dialog")) figureHome.append(workspaceImageFigure)
      nav.hidden = true
      return
    }
    const name = documentName.textContent?.replace(/\.(?:bdi|bds|bda|ssf|mssf|sxi|it|itx)$/i, "") ?? ""
    if (documentName.dataset.mobileName !== name) documentName.dataset.mobileName = name
    nav.hidden = false
    for (const button of navButtons) {
      if (!button.dataset.mobilePage) continue
      const disabled = appState.fileOperationRunning || button.dataset.mobilePage !== "home" && !appState.archive
      if (button.disabled !== disabled) button.disabled = disabled
    }
    root.dataset.mobileWelcome = String(empty)
    if (empty) syncMobileHome()
    root.dataset.mobileMode = mobileMode
    const aiDescription = [`键设 Chat`, name, appState.archive?.format.toUpperCase()].filter(Boolean).join(" · ")
    if (aiContext.textContent !== aiDescription) aiContext.textContent = aiDescription
    root.toggleAttribute("data-mobile-source", globalSource)
    root.toggleAttribute("data-mobile-source-return", !sourceEditor.hidden && (globalSource || quickInspector.hidden || inspectorSourceToggle.hidden))
    const metadata = !empty && !mobilePreview && !globalSource && !skinFieldsGroup.hidden && !quickInspector.hidden
    const library = !empty && !mobilePreview && !resourceInspector.hidden && appState.resourceConfigActive
    root.dataset.mobileResource = String(library || metadata)
    root.dataset.mobileResourceList = String(library && !$("#resource-list-view").hidden)
    const detail = library && !$("#resource-detail").hidden && appState.resourceInspectorMode === "image"
    if (detail) {
      if (workspaceImageFigure.parentElement !== $("#image-resource-detail")) $("#image-resource-detail").prepend(workspaceImageFigure)
    } else if (metadata && sourceEditor.hidden && !workspaceImageFigure.hidden) {
      if (workspaceImageFigure.parentElement !== quickInspector) skinFieldsGroup.before(workspaceImageFigure)
    } else if (workspaceImageFigure.parentElement !== figureHome && !workspaceImageFigure.closest("#atlas-editor-dialog")) figureHome.append(workspaceImageFigure)
    const title = globalSource ? "源代码" : metadata ? "皮肤信息" : detail ? "图片与切片" : resourceListTitle.textContent
    if (routeTitle.textContent !== title) routeTitle.textContent = title
    root.dataset.mobileAnimation = String(appState.animationDesignMode !== "all")
    const page = empty ? "home" : mobilePreview || globalSource ? "edit" : appState.inspectorTab === "ai" ? "ai" : appState.resourceConfigActive || appState.animationDesignMode !== "all" ? "resources" : "edit"
    if (root.dataset.mobilePage !== page) root.dataset.mobilePage = page
    syncNavigation()
    if (mobilePreview) root.dataset.mobilePreview = "true"
    else delete root.dataset.mobilePreview
  }
  const observer = new MutationObserver(sync)
  observer.observe(newButton, { attributes: true, attributeFilter: ["disabled"] })
  observer.observe(canvasWrap, { attributes: true, attributeFilter: ["class"] })
  observer.observe($("#resource-list-view"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe($("#resource-detail"), { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(skinFieldsGroup, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(resourceInspector, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(inspectorTabs, { attributes: true, subtree: true, attributeFilter: ["aria-selected"] })
  observer.observe(root, { attributes: true, attributeFilter: ["data-mobile-pane"] })
  for (const view of [sourceEditor, inspectorSourceToggle, quickInspector]) observer.observe(view, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(documentName, { childList: true, characterData: true, subtree: true })
  mode.addEventListener("change", sync)
  files.addEventListener("click", event => {
    if (!mobilePortraitQuery.matches) return
    if ((event.target as Element).closest("[data-nav-mode]") && appState.sidebarView === "overview") {
      inspectorTabs.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
      if (appState.resourceConfigActive) showResourceList()
    }
    queueMicrotask(sync)
  })
  mobileAppMore.addEventListener("click", (event) => {
    if ((event.target as Element).closest("[data-mobile-action=mobile-source-view]") && !sourceEditor.hidden) {
      sourceWorkspace = true
      setSidebarView("source")
    }
    queueMicrotask(sync)
  })
  mobilePortraitQuery.addEventListener("change", sync)
  sync()
}
