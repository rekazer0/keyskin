import { Channel, invoke } from "@tauri-apps/api/core"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { listen } from "@tauri-apps/api/event"
import { onBackButtonPress } from "@tauri-apps/api/app"
import { wireWindowMaterial } from "./window-material"
import { wireWindowControls } from "./window-controls"
import { supportsAdb, supportsMcp, isAndroidTauri, LAST_SOURCE_WORKSPACE_KEY } from "./platform"
import { editorReady, loadEditor } from "./editor-loader"
import { isSupportedSkinPath } from "./skin-path"
import { ask } from "./ask"
import { settingsWorkspace, toolbarMenus } from "./dom"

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

export async function wireNativeHome(disclaimer: Promise<void>): Promise<void> {
  document.documentElement.classList.toggle("macos", navigator.userAgent.includes("Macintosh"))
  document.documentElement.classList.toggle("windows", /Windows/i.test(navigator.userAgent) || /^Win/i.test(navigator.platform))
  wireWindowControls()
  if (supportsAdb()) (await import("./adb-share")).wireAdbShare()
  if (supportsMcp()) (await import("./mcp-host")).wireMcpHost()
  wireWindowMaterial()
  wireAndroidInsets(document.documentElement)
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[target="_blank"][href]')
    if (!link || !/^https?:\/\//i.test(link.href)) return
    event.preventDefault()
    void invoke("open_external_url", { url: link.href }).catch(error =>
      ask({ title: "无法打开链接", detail: String(error), actions: [{ value: "close", label: "关闭" }] }),
    )
  })
  let pending = Promise.resolve()
  const openPath = (path: string, directory = false) => {
    pending = pending.then(async () => {
      await disclaimer
      await (await loadEditor()).openNativePath(path, directory)
    }).catch(async error => {
      await ask({ title: "打开文件失败", detail: String(error), actions: [{ value: "close", label: "关闭" }] })
    })
    return pending
  }
  if (isAndroidTauri()) void onBackButtonPress(() => {
    if (editorReady) { document.dispatchEvent(new Event("native-back")); return }
    const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1)
    const menu = toolbarMenus.find(menu => menu.open)
    if (dialog) {
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close()
    } else if (menu) menu.open = false
    else if (!settingsWorkspace.hidden) {
      if (settingsWorkspace.dataset.mobileSettings === "detail") settingsWorkspace.querySelector<HTMLButtonElement>(".mobile-settings-back")?.click()
      else settingsWorkspace.dispatchEvent(new Event("settings-request-exit"))
    } else void invoke("quit_app")
  })
  void getCurrentWebview().onDragDropEvent(async ({ payload }) => {
    if (editorReady) { document.dispatchEvent(new CustomEvent("native-drag-drop", { detail: payload })); return }
    if (payload.type !== "drop") return
    for (const path of payload.paths) {
      if (await invoke<boolean>("path_is_directory", { path })) { await openPath(path, true); return }
    }
    const path = payload.paths.find(isSupportedSkinPath)
    if (path) await openPath(path)
  })
  let startupEvents: Set<string> | undefined = new Set()
  await listen<string[]>("opened", ({ payload }) => {
    if (!payload[0]) return
    if (startupEvents) startupEvents.add(payload[0])
    else void openPath(payload[0])
  })
  const paths = await invoke<string[]>("take_opened_files")
  if (paths[0]) startupEvents.add(paths[0])
  const queued = [...startupEvents]
  startupEvents = undefined
  for (const path of queued) void openPath(path)
  await disclaimer
  if (queued.length) await pending
  else if (!editorReady && isAndroidTauri() && localStorage.getItem("source-directory-enabled") === "true" && localStorage.getItem(LAST_SOURCE_WORKSPACE_KEY)) {
    await (await loadEditor()).restoreWorkspace()
  }
  if (!localStorage.getItem("onboarding-tour-v1")) {
    const tour = await import("./onboarding")
    requestAnimationFrame(tour.startOnboardingOnFirstLaunch)
  }
}
