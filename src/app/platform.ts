import { mobileLayoutMedia, mobilePortraitMedia } from "../dom-element.ts"

export const mobileLayoutQuery = matchMedia(mobileLayoutMedia)
export const mobilePortraitQuery = matchMedia(mobilePortraitMedia)

export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window
}

export function isAndroidTauri(): boolean {
  return isTauri() && /Android/i.test(navigator.userAgent)
}

export function isAndroidWeb(): boolean {
  return !isTauri() && /Android/i.test(navigator.userAgent)
}

export function isIOSWeb(): boolean {
  return !isTauri() && (/iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
}

export const nativeSettings = isTauri() || location.hostname === "127.0.0.1" && ["1420", "4173"].includes(location.port)

export const LAST_SOURCE_WORKSPACE_KEY = "last-source-workspace"

export function sourceDirectoryEnabledBySettings(): boolean {
  const stored = localStorage.getItem("source-directory-enabled")
  return isAndroidTauri() ? stored === "true" : stored !== "false"
}

export function supportsAdb(): boolean {
  return isTauri() && /Windows NT|Macintosh/.test(navigator.userAgent)
    && !/Android|iPhone|iPad|iPod/.test(navigator.userAgent)
    && !(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}

/** Local AI Design MCP server is desktop Tauri only and never shown on web or mobile. */
export function supportsMcp(): boolean {
  return isTauri()
    && !isAndroidTauri()
    && !/iPhone|iPad|iPod/i.test(navigator.userAgent)
    && !(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
}
