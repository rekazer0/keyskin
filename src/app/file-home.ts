import { builtInProjectTemplateExtension, loadBuiltInProjectTemplate } from "../operations"
import { loadModelPreferences } from "./ai-workspace"
import { readAppearance } from "./appearance"
import { $, newButton, openButton, browserOpen, workspaceNavigation, settingsEntryButtons, settingsWorkspace, appViewport } from "./dom"
import { isTauri, isAndroidWeb, isIOSWeb, mobileLayoutQuery, mobilePortraitQuery, nativeSettings } from "./platform"
import { wireNewProjectChooser } from "./project-entry"
import { ask } from "./ask"
import { hydrateIcons } from "../icons"
import { hydrateShortcuts } from "../dom-element"
import { loadEditor, editorReady, preloadEditor, preloadFormatForPath } from "./editor-loader"
import { syncDesktopCurrentCard, syncMobileHome, wireMobileHome } from "./mobile-home"
import { refreshRecentFiles, renderRecentFiles, wireRecentPage } from "./recent-files"
import { readBrowserSkinFile } from "./browser-skin"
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
  // 内嵌网页由宿主决定边界；Safari 保留全屏视口，并标记浏览器态供页面向悬浮底栏下方延伸。
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone
  const isSafari = /\bSafari\/[\d.]+$/.test(navigator.userAgent)
  if (iosWeb && !standalone && !isSafari) {
    appViewport.content = appViewport.content.replace("viewport-fit=cover", "viewport-fit=auto")
    document.documentElement.dataset.viewportFit = "auto"
  } else if (iosWeb && !standalone && !/\b(?:CriOS|FxiOS|EdgiOS|OPiOS)\b/.test(navigator.userAgent)) {
    document.documentElement.dataset.iosSafari = "true"
  }
  installSafeAreaLock(!iosWeb)
  const welcome = $(".welcome-main")
  const group = workspaceNavigation.querySelector<HTMLElement>(".ui-workspace-navigation-pages")!
  bindPageReorder(group, [...group.querySelectorAll<HTMLButtonElement>("[data-workspace-page]")])
  bindNavigationKeys(workspaceNavigation, "button.ui-icon-button")
  group.querySelector<HTMLButtonElement>('[data-workspace-page="overview"]')!.disabled = true
  group.querySelector<HTMLButtonElement>('[data-workspace-page="files"]')?.addEventListener("click", () => {
    if (editorReady) return
    renderRecentFiles()
    void refreshRecentFiles()
  })
  for (const root of [welcome, workspaceNavigation]) {
    hydrateIcons(root)
    hydrateShortcuts(root)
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
  wireNewProjectChooser((id, name) => void run(async () => {
    preloadFormatForPath(builtInProjectTemplateExtension(id))
    const [editor, bytes] = await Promise.all([loadEditor(), editorReady ? undefined : loadBuiltInProjectTemplate(id)])
    await editor.createProject(id, bytes, name)
  }))
  for (const button of welcome.querySelectorAll<HTMLElement>("#mobile-welcome-new, #mobile-welcome-example")) {
    button.addEventListener("click", () => newButton.click())
  }
  for (const button of welcome.querySelectorAll<HTMLElement>("#mobile-welcome-open, #welcome-recent-open")) {
    button.addEventListener("click", () => openButton.click())
  }
  openButton.addEventListener("click", () => {
    if (isTauri() && editorReady) void run(async () => (await loadEditor()).openNativePath())
    else if (isTauri()) void import("./native-picker").then(async picker => {
      const path = await picker.chooseSkinPath()
      if (typeof path === "string") await run(async () => (await loadEditor()).openNativePath(path))
    }).catch(reportError)
    else {
      preloadEditor()
      browserOpen.click()
    }
  })
  const openPickedFile = async (file: File) => {
    if (!editorReady && isSupportedSkinPath(file.name)) {
      preloadFormatForPath(file.name)
      const [editor, bytes] = await Promise.all([loadEditor(), readBrowserSkinFile(file)])
      await editor.openBrowserFile(file, bytes)
      return
    }
    await (await loadEditor()).openBrowserFile(file)
  }
  if (isAndroidWeb()) browserOpen.accept = "application/*"
  else if (iosWeb) browserOpen.removeAttribute("accept")
  browserOpen.addEventListener("change", () => {
    const file = browserOpen.files?.[0]
    browserOpen.value = ""
    if (file) void run(() => openPickedFile(file))
  })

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
  function dragOver(event: DragEvent) {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  }
  function drop(event: DragEvent) {
    const file = Array.from(event.dataTransfer?.files ?? []).find(file => isSupportedSkinPath(file.name))
    if (!file) return
    event.preventDefault()
    void run(() => openPickedFile(file))
  }
  document.addEventListener("dragover", dragOver)
  document.addEventListener("drop", drop)
  function syncHome() {
    const root = document.documentElement
    if (mobileLayoutQuery.matches) {
      root.dataset.mobilePage = settingsWorkspace.hidden ? "home" : "settings"
    } else {
      delete root.dataset.mobilePage
    }
    const current = settingsWorkspace.hidden ? "files" : "settings"
    for (const button of workspaceNavigation.querySelectorAll<HTMLButtonElement>("[data-workspace-page], [data-settings-entry]")) {
      button.ariaCurrent = (button.dataset.workspacePage ?? button.dataset.settingsEntry) === current ? "page" : null
    }
    if (settingsWorkspace.hidden && mobilePortraitQuery.matches) syncMobileHome()
    else if (settingsWorkspace.hidden) syncDesktopCurrentCard()
  }
  $(".welcome-recent").toggleAttribute("data-platform-hidden", !nativeSettings)
  wireMobileHome()
  wireRecentPage()
  if (nativeSettings) {
    renderRecentFiles()
    void loadModelPreferences().catch(error => console.warn("加载模型设置失败", error))
  }
  syncHome()
  mobileLayoutQuery.addEventListener("change", syncHome)
  mobilePortraitQuery.addEventListener("change", syncHome)
  if (isTauri()) void import("./native-home").then(module => module.wireNativeHome(disclaimer)).catch(reportError)
}
