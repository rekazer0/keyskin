import { appTheme, interfaceTheme, settingsWorkspace, browserThemeColor } from "./dom"
import { isTauri } from "./platform"
import { crossfade } from "../motion"

const systemTheme = matchMedia("(prefers-color-scheme: dark)")

function applyAppTheme(): void {
  const preference = appTheme.value === "light" || appTheme.value === "dark" ? appTheme.value : "system"
  const designScheme = interfaceTheme.selectedOptions[0]?.dataset.colorScheme
  const resolved = designScheme === "light" || designScheme === "dark" ? designScheme : preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference
  const root = document.documentElement
  appTheme.disabled = Boolean(designScheme)
  settingsWorkspace.querySelector<HTMLElement>('#interface-theme-note')!.hidden = !designScheme
  for (const button of settingsWorkspace.querySelectorAll<HTMLButtonElement>('[data-setting-choice="app-theme"]')) button.disabled = appTheme.disabled
  const apply = () => {
    root.dataset.interfaceTheme = interfaceTheme.value
    root.dataset.appTheme = resolved
    root.style.colorScheme = resolved
    browserThemeColor.content = getComputedStyle(root).getPropertyValue("--material-toolbar").trim()
  }
  // 启动时直接上色；之后换主题整窗交叉淡化
  if (root.dataset.appTheme && (root.dataset.appTheme !== resolved || root.dataset.interfaceTheme !== interfaceTheme.value)) crossfade(apply)
  else apply()
  if (isTauri()) void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTheme(designScheme ? resolved : preference === "system" ? null : preference))
}

export function wireAppTheme(): void {
  appTheme.value = localStorage.getItem("app-theme") ?? "system"
  const savedInterfaceTheme = localStorage.getItem(interfaceTheme.id)
  interfaceTheme.value = Array.from(interfaceTheme.options).some(option => option.value === savedInterfaceTheme) ? savedInterfaceTheme! : "default"
  interfaceTheme.addEventListener("change", () => {
    localStorage.setItem(interfaceTheme.id, interfaceTheme.value)
    applyAppTheme()
  })
  applyAppTheme()
  appTheme.addEventListener("change", () => {
    localStorage.setItem("app-theme", appTheme.value)
    applyAppTheme()
  })
  systemTheme.addEventListener("change", applyAppTheme)
}
