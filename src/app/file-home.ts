import { loadBuiltInProjectTemplate } from "../operations"
import { readAppearance } from "./appearance"
import { $, newButton, openButton, browserOpen, workspaceNavigation, mobileNavigation, settingsEntryButtons, settingsWorkspace, appViewport } from "./dom"
import { isTauri, isAndroidWeb, isIOSWeb, mobileLayoutQuery, mobilePortraitQuery, nativeSettings } from "./platform"
import { wireNewProjectChooser } from "./project-entry"
import { ask } from "./ask"
import { hydrateIcons } from "../icons"
import { hydrateShortcuts } from "../dom-element"
import { loadEditor, editorReady } from "./editor-loader"
import { syncDesktopCurrentCard, syncMobileHome, wireMobileHome } from "./mobile-home"
import { renderRecentFiles, wireRecentPage } from "./recent-files"
import { isSupportedSkinPath } from "./skin-path"
import { wireAppTheme } from "./app-theme"
import { bindNavigationKeys, bindPageReorder } from "./navigation-keys"
import { installSafeAreaLock } from "../safe-area"

const DISCLAIMER_SHOWN_KEY = "keyskin-disclaimer-shown"

async function showStartupDisclaimer(): Promise<void> {
  try { if (localStorage.getItem(DISCLAIMER_SHOWN_KEY)) return } catch {}
  const title = $("#about-disclaimer-title")
  const detail = [...$("#about-disclaimer-copy").querySelectorAll("p")].map((paragraph) => paragraph.textContent).join("\n\n")
  const closed = ask({ title: title.textContent!, detail, actions: [{ value: "close", label: "我知道了", variant: "primary" }] })
  try { localStorage.setItem(DISCLAIMER_SHOWN_KEY, "1") } catch {}
  await closed
}

export function wireFileHome(): void {
  const iosWeb = isIOSWeb()
  // 内嵌网页由宿主决定边界，Safari 保留全屏视口供浏览器底栏取色。
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone
  if (iosWeb && !standalone && !/\bSafari\/[\d.]+$/.test(navigator.userAgent)) {
    appViewport.content = appViewport.content.replace("viewport-fit=cover", "viewport-fit=auto")
    document.documentElement.dataset.viewportFit = "auto"
  }
  installSafeAreaLock(!iosWeb)
  const welcome = $(".welcome-main")
  const group = workspaceNavigation.querySelector<HTMLElement>(".ui-workspace-navigation-pages")!
  bindPageReorder(group, [...group.querySelectorAll<HTMLButtonElement>("[data-workspace-page]")])
  bindNavigationKeys(workspaceNavigation, "button.ui-icon-button")
  bindNavigationKeys(mobileNavigation, "button", true)
  group.querySelector<HTMLButtonElement>('[data-workspace-page="overview"]')!.disabled = true
  for (const root of [welcome, workspaceNavigation, mobileNavigation]) {
    hydrateIcons(root)
    hydrateShortcuts(root)
  }
  // 网页端没有模型设置，隐藏全部 AI 设计入口（检查器标签、桌面侧栏、移动编辑页签与工作台）。
  for (const entry of document.querySelectorAll<HTMLElement>('[data-inspector-tab="ai"], [data-workspace-page="ai"], [data-workbench-page="ai"], [data-mobile-editor-page="ai"]')) {
    entry.hidden = !nativeSettings
  }
  readAppearance()
  wireAppTheme()
  const disclaimer = showStartupDisclaimer()
  document.addEventListener("editor-ready", () => {
    mobileLayoutQuery.removeEventListener("change", syncHome)
    mobilePortraitQuery.removeEventListener("change", syncHome)
    document.removeEventListener("dragover", dragOver)
    document.removeEventListener("drop", drop)
  }, { once: true })
  const reportError = (error: unknown) => ask({ title: "加载失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] })
  const run = async (action: () => Promise<void>) => {
    if (welcome.getAttribute("aria-busy") === "true") return
    const starting = !editorReady
    if (starting) {
      welcome.setAttribute("aria-busy", "true")
      openButton.disabled = newButton.disabled = true
    }
    try { await action() }
    catch (error) { await reportError(error) }
    finally {
      if (starting) openButton.disabled = newButton.disabled = false
      welcome.removeAttribute("aria-busy")
    }
  }
  wireNewProjectChooser(id => void run(async () => {
    if (editorReady) return (await loadEditor()).createProject(id)
    const [editor, bytes] = await Promise.all([loadEditor(), loadBuiltInProjectTemplate(id)])
    await editor.createProject(id, bytes)
  }))
  for (const button of welcome.querySelectorAll<HTMLElement>("#mobile-welcome-new, #mobile-empty-new, #mobile-active-new, #mobile-welcome-example")) {
    button.addEventListener("click", () => newButton.click())
  }
  for (const button of welcome.querySelectorAll<HTMLElement>("#mobile-welcome-open, #mobile-empty-open, #mobile-active-open, #welcome-recent-open")) {
    button.addEventListener("click", () => openButton.click())
  }
  openButton.addEventListener("click", () => {
    if (isTauri() && editorReady) void run(async () => (await loadEditor()).openNativePath())
    else if (isTauri()) void import("./native-picker").then(async picker => {
      const path = await picker.chooseSkinPath()
      if (typeof path === "string") await run(async () => (await loadEditor()).openNativePath(path))
    }).catch(reportError)
    else browserOpen.click()
  })
  if (isAndroidWeb()) browserOpen.accept = "application/*"
  else if (iosWeb) browserOpen.removeAttribute("accept")
  browserOpen.addEventListener("change", () => {
    const file = browserOpen.files?.[0]
    browserOpen.value = ""
    if (file) void run(async () => (await loadEditor()).openBrowserFile(file))
  })

  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-start-tour]")) {
    button.addEventListener("click", () => void import("./onboarding").then(tour => tour.startOnboarding()).catch(reportError))
  }
  let settingsPage: Promise<(button: HTMLButtonElement) => void> | undefined
  let openSettings: ((button: HTMLButtonElement) => void) | undefined
  for (const button of settingsEntryButtons) {
    button.addEventListener("click", () => {
      if (openSettings) { openSettings(button); return }
      settingsPage ??= import("./settings-page").then(({ wireSettingsPage }) => {
        openSettings = wireSettingsPage()
        return openSettings
      }).catch(error => {
        settingsPage = undefined
        throw error
      })
      void settingsPage.then(open => open(button)).catch(reportError)
    })
  }
  for (const event of ["settings-enter", "settings-exit"]) settingsWorkspace.addEventListener(event, () => {
    if (!editorReady) syncHome()
  })
  mobileNavigation.addEventListener("click", (event) => {
    if (editorReady) return
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-mobile-nav]")
    if (!button || button.disabled) return
    const page = button.dataset.mobileNav
    if (page === "settings" && settingsWorkspace.hidden) {
      workspaceNavigation.querySelector<HTMLButtonElement>('[data-settings-entry="settings"]')?.click()
    } else if (page === "home" && !settingsWorkspace.hidden) {
      settingsWorkspace.dispatchEvent(new Event("settings-request-exit"))
    }
  })
  function dragOver(event: DragEvent) {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  }
  function drop(event: DragEvent) {
    const file = Array.from(event.dataTransfer?.files ?? []).find(file => isSupportedSkinPath(file.name))
    if (!file) return
    event.preventDefault()
    void run(async () => (await loadEditor()).openBrowserFile(file))
  }
  document.addEventListener("dragover", dragOver)
  document.addEventListener("drop", drop)
  function syncHome() {
    const root = document.documentElement
    if (mobileLayoutQuery.matches) {
      root.dataset.mobilePage = settingsWorkspace.hidden ? "home" : "settings"
      root.toggleAttribute("data-mobile-settings-open", !settingsWorkspace.hidden)
      root.dataset.mobileWelcome = "true"
    } else {
      root.removeAttribute("data-mobile-settings-open")
      delete root.dataset.mobilePage
      delete root.dataset.mobileWelcome
    }
    const current = settingsWorkspace.hidden ? "files" : "settings"
    for (const button of workspaceNavigation.querySelectorAll<HTMLButtonElement>("[data-workspace-page], [data-settings-entry]")) {
      button.ariaCurrent = (button.dataset.workspacePage ?? button.dataset.settingsEntry) === current ? "page" : null
    }
    const mobileCurrent = settingsWorkspace.hidden ? "home" : "settings"
    for (const button of mobileNavigation.querySelectorAll<HTMLButtonElement>("[data-mobile-nav]")) {
      const target = button.dataset.mobileNav
      button.disabled = target === "edit" || target === "resources"
      button.ariaCurrent = target === mobileCurrent ? "page" : null
    }
    if (settingsWorkspace.hidden && mobilePortraitQuery.matches) syncMobileHome()
    else if (settingsWorkspace.hidden) syncDesktopCurrentCard()
  }
  $(".welcome-recent").toggleAttribute("data-platform-hidden", !nativeSettings)
  wireMobileHome()
  wireRecentPage()
  if (nativeSettings) renderRecentFiles()
  syncHome()
  mobileLayoutQuery.addEventListener("change", syncHome)
  mobilePortraitQuery.addEventListener("change", syncHome)
  if (isTauri()) void import("./native-home").then(module => module.wireNativeHome(disclaimer)).catch(reportError)
}
