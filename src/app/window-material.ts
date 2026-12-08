import { windowMaterialOpacity, windowMaterialOpacityValue, windowMaterial, windowMaterialOpacitySetting, workspaceNavigation, workspaceNavigationOpacity, workspaceNavigationOpacityValue, workspaceNavigationOpacitySetting } from "./dom"
import { isTauri, mobileLayoutQuery } from "./platform"
import { invoke } from "@tauri-apps/api/core"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { appState } from "./state"
import { retryAsync } from "../retry.ts"
import { ask } from "./ask"
import { type WindowMaterialKind } from "./types"

function showError(error: unknown, action: string) {
  void ask({ title: action, detail: String(error), actions: [{ value: "close", label: "关闭" }] })
}

function currentWindowMaterialOpacity(): number {
  return Math.max(20, Math.min(100, Number(windowMaterialOpacity.value) || 100))
}

function applyWindowMaterialOpacity(): void {
  const opacity = currentWindowMaterialOpacity()
  windowMaterialOpacity.value = String(opacity)
  windowMaterialOpacityValue.value = `${opacity}%`
  windowMaterialOpacity.disabled = !windowMaterial.checked
  const navigationOpacity = workspaceNavigationOpacity.valueAsNumber
  workspaceNavigationOpacityValue.value = `${navigationOpacity}%`
  workspaceNavigationOpacity.disabled = !windowMaterial.checked
  for (const [slider, output] of [[windowMaterialOpacity, windowMaterialOpacityValue], [workspaceNavigationOpacity, workspaceNavigationOpacityValue]] as const) {
    const min = Number(slider.min)
    slider.style.setProperty("--_slider-position", String((slider.valueAsNumber - min) / (Number(slider.max) - min)))
    slider.setAttribute("aria-valuetext", output.value)
  }
  document.documentElement.style.setProperty("--workspace-navigation-opacity", String(navigationOpacity / 100))
  document.documentElement.dataset.windowMaterialKind = appState.windowMaterialKind
  // 滑杆值就是材质填充强度：100% 时每个表面都合成到完全不透明，因此不再像旧版那样乘一个小系数
  // （那样 100% 也只有半透明）。各表面按层角色取系数：单层直接用 f，下沉层用 1-√(1-f) 让两层叠加后
  // 正好等于 f，浮层用 1-(1-f)² 让对话框正文始终落在接近实心的底上。模糊无需再关闭。
  const fill = opacity / 100
  document.documentElement.style.setProperty("--window-material-layer", String(fill))
  document.documentElement.style.setProperty("--window-material-sunken", String(1 - Math.sqrt(1 - fill)))
  document.documentElement.style.setProperty("--window-material-floating", String(1 - (1 - fill) ** 2))
}

async function applyWindowMaterial(): Promise<void> {
  const enabled = windowMaterial.checked
  document.documentElement.dataset.windowMaterial = enabled ? "on" : "off"
  applyWindowMaterialOpacity()
  if (!isTauri()) return
  const navigationWidth = document.documentElement.classList.contains("macos") ? workspaceNavigation.offsetWidth : undefined
  await invoke("set_window_material", { enabled, opacity: currentWindowMaterialOpacity(), navigationWidth })
}

function applyWindowMaterialWithRetry(): Promise<void> {
  return retryAsync(applyWindowMaterial, { attempts: 4, delayMs: 100 })
}

function handleWindowMaterialError(error: unknown, action: string): void {
  windowMaterial.checked = false
  document.documentElement.dataset.windowMaterial = "off"
  localStorage.setItem("window-material", "off")
  applyWindowMaterialOpacity()
  showError(error, action)
}

export async function initializeWindowMaterial(): Promise<void> {
  if (isTauri()) {
    appState.windowMaterialKind = await retryAsync(
      () => invoke<WindowMaterialKind>("window_material_kind"),
      { attempts: 4, delayMs: 100 },
    )
  }
  const savedWindowMaterial = localStorage.getItem("window-material")
  windowMaterial.checked = savedWindowMaterial === null
    ? appState.windowMaterialKind !== "acrylic"
    : savedWindowMaterial !== "off"
  windowMaterialOpacitySetting.hidden = appState.windowMaterialKind === "none"
  const macos = document.documentElement.classList.contains("macos")
  workspaceNavigationOpacitySetting.hidden = macos || appState.windowMaterialKind === "none"
  if (macos) mobileLayoutQuery.addEventListener("change", () => {
    if (windowMaterial.checked) void applyWindowMaterialWithRetry().catch(error => handleWindowMaterialError(error, "切换窗口材质"))
  })
  workspaceNavigationOpacity.value = localStorage.getItem("workspace-navigation-opacity") ?? workspaceNavigationOpacity.defaultValue
  const storageKey = appState.windowMaterialKind === "acrylic" ? "window-acrylic-opacity" : "window-glass-opacity"
  windowMaterialOpacity.value = localStorage.getItem(storageKey) ?? windowMaterialOpacity.defaultValue
  await applyWindowMaterialWithRetry()
}

async function restoreWindowMaterialAfterDrag(): Promise<void> {
  appState.windowDragPointerDown = false
  try {
    await appState.windowDragMaterialTransition
  } catch {
    appState.windowDragMaterialDisabled = false
    document.documentElement.dataset.windowMaterial = windowMaterial.checked ? "on" : "off"
    return
  }
  if (!appState.windowDragMaterialDisabled) {
    document.documentElement.dataset.windowMaterial = windowMaterial.checked ? "on" : "off"
    return
  }
  appState.windowDragMaterialDisabled = false
  await new Promise(resolve => setTimeout(resolve, 50))
  try {
    await applyWindowMaterialWithRetry()
  } catch (error) {
    handleWindowMaterialError(error, "恢复窗口材质")
  }
}

async function startWindowsWindowDrag(): Promise<void> {
  appState.windowDragPointerDown = true
  document.documentElement.dataset.windowMaterial = "off"
  try {
    appState.windowDragMaterialTransition = invoke("set_window_material", { enabled: false, opacity: currentWindowMaterialOpacity() })
    await appState.windowDragMaterialTransition
    appState.windowDragMaterialDisabled = true
    if (!appState.windowDragPointerDown) {
      await restoreWindowMaterialAfterDrag()
      return
    }
    const mouseReleased = invoke("wait_for_left_mouse_release")
    await getCurrentWindow().startDragging()
    await mouseReleased
    await restoreWindowMaterialAfterDrag()
  } catch (error) {
    appState.windowDragMaterialTransition = undefined
    await restoreWindowMaterialAfterDrag()
    showError(error, "拖动窗口")
  } finally {
    appState.windowDragMaterialTransition = undefined
  }
}

export function wireWindowMaterial() {
  void initializeWindowMaterial().catch((error) => handleWindowMaterialError(error, "读取窗口材质"))
  windowMaterial.addEventListener("change", () => {
    localStorage.setItem("window-material", windowMaterial.checked ? "on" : "off")
    void applyWindowMaterialWithRetry().catch((error) => handleWindowMaterialError(error, "切换窗口材质"))
  })
  windowMaterialOpacity.addEventListener("input", () => {
    const storageKey = appState.windowMaterialKind === "acrylic" ? "window-acrylic-opacity" : "window-glass-opacity"
    localStorage.setItem(storageKey, String(currentWindowMaterialOpacity()))
    applyWindowMaterialOpacity()
  })
  windowMaterialOpacity.addEventListener("change", () => {
    void applyWindowMaterialWithRetry().catch((error) => handleWindowMaterialError(error, "切换窗口材质"))
  })
  const isWindowDragTarget = (target: EventTarget | null): target is Element =>
    target instanceof Element && Boolean(target.closest("[data-tauri-drag-region='deep']")) &&
    !target.closest("[data-tauri-drag-region='false'], button, input, select, textarea, a, label, summary, [contenteditable]:not([contenteditable='false']), [tabindex]:not([tabindex='-1']), [role='button'], [role='link'], [role='menuitem'], [role='tab'], [role='checkbox'], [role='radio'], [role='switch'], [role='option']")
  const isMacWindow = () => document.documentElement.classList.contains("macos") && isTauri()
  document.addEventListener("pointerdown", (event) => {
    if (!isMacWindow() || event.button !== 0 || event.pointerType !== "mouse" || !isWindowDragTarget(event.target)) return
    // WKWebView can deliver IPC after AppKit's mouse-down has expired. Track
    // the captured pointer instead of asking AppKit to replay that event.
    const target = event.target
    const { pointerId } = event
    let { screenX, screenY } = event
    const drag = new AbortController()
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      const dx = event.screenX - screenX
      const dy = event.screenY - screenY
      screenX = event.screenX
      screenY = event.screenY
      if (dx || dy) void invoke("move_macos_window", { dx, dy }).catch(error => {
        drag.abort()
        showError(error, "拖动窗口")
      })
    }
    target.setPointerCapture(pointerId)
    document.addEventListener("pointermove", move, { capture: true, signal: drag.signal })
    document.addEventListener("pointerup", move, { capture: true, signal: drag.signal })
    document.addEventListener("lostpointercapture", (event) => {
      if (event.pointerId === pointerId) drag.abort()
    }, { capture: true, signal: drag.signal })
  })
  document.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || event.detail !== 1 || !isWindowDragTarget(event.target)) return
    const windowsMaterial = document.documentElement.classList.contains("windows") &&
      windowMaterial.checked && !event.target.closest(".ui-pinned-toolbar")
    if (!isMacWindow() && !windowsMaterial) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (windowsMaterial) void startWindowsWindowDrag()
  }, true)
  window.addEventListener("mouseup", () => {
    if (appState.windowDragPointerDown) void restoreWindowMaterialAfterDrag()
  }, true)
  const saveOpacity = () => {
    applyWindowMaterialOpacity()
    localStorage.setItem(workspaceNavigationOpacity.id, workspaceNavigationOpacity.value)
  }
  workspaceNavigationOpacity.addEventListener("input", saveOpacity)
  workspaceNavigationOpacity.addEventListener("change", saveOpacity)
  if (isTauri()) {
    // AppKit tracks activation itself; only the Windows material needs focus recovery.
    if (document.documentElement.classList.contains("windows")) void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused && windowMaterial.checked && !appState.windowDragPointerDown && !appState.windowDragMaterialDisabled) {
        void applyWindowMaterialWithRetry().catch((error) => handleWindowMaterialError(error, "恢复窗口材质"))
      }
    })
  }
}
