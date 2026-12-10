import { showError } from "./file-operations"
import { canvasWrap, deviceShell, settingsWorkspace } from "./dom"
import { mobileLayoutQuery } from "./platform"
import { stepPreviewLayout } from "./sidebar-layouts"
import { appState } from "./state"

let overview: typeof import("./layout-overview") | undefined
let request = 0

export async function openLayoutOverview(): Promise<void> {
  const archive = appState.archive
  const opening = ++request
  try {
    overview ??= await import("./layout-overview")
    if (opening === request && appState.archive === archive) await overview.openLayoutOverview()
  } catch (error) {
    showError(error, "加载全局预览")
  }
}

export function dismissLayoutOverview(): void {
  request++
  appState.layoutOverviewReturn = false
  overview?.dismissLayoutOverview()
}

export function openPreferredLayoutOverview(): void {
  if (document.documentElement.dataset.overviewLayout !== "global" || mobileLayoutQuery.matches ||
    !settingsWorkspace.hidden || canvasWrap.classList.contains("empty") || deviceShell.hidden ||
    appState.sidebarView !== "overview" ||
    appState.resourceConfigActive || appState.animationDesignMode !== "all" || appState.layoutOverview) return
  void openLayoutOverview()
}

export async function closeLayoutOverview(): Promise<void> {
  request++
  await overview?.closeLayoutOverview()
}

export const fitLiveKeyboard: typeof import("./layout-overview").fitLiveKeyboard = (...args) => overview?.fitLiveKeyboard(...args)
export const refreshLayoutOverview: typeof import("./layout-overview").refreshLayoutOverview = () => overview?.refreshLayoutOverview()
export const fitLayoutOverview: typeof import("./layout-overview").fitLayoutOverview = (...args) => overview?.fitLayoutOverview(...args)
export const zoomLayoutOverview: typeof import("./layout-overview").zoomLayoutOverview = (...args) => overview?.zoomLayoutOverview(...args)
export const panLayoutOverview: typeof import("./layout-overview").panLayoutOverview = (...args) => overview?.panLayoutOverview(...args)
export function stepLayout(dx: number, dy: number): void {
  if (appState.layoutOverview) overview?.stepLayout(dx, dy)
  else stepPreviewLayout(dx || dy)
}
