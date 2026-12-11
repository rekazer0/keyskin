import { uniqueCopyBase } from "../bytes.ts"
import { actionButton, element, pickFiles } from "../dom-element.ts"
import type { IniDocument } from "../ini.ts"
import { MAX_ARCHIVE_BYTES } from "../skin-zip.ts"
import { preview, toolbarPreview } from "./canvas-interaction"
import { genConfigPath, legacyAnimationConfigPath, styleConfigPath, toolbarConfigPath } from "./config-context"
import { orientation, theme } from "./dom"
import { isEditing } from "./edit-history"
import { sogouDocuments } from "./format-modules"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

export const OPENING_ANIMATION = "opening-animation"
export const OPENING_ANIMATION_LABEL = "开场动画"

export function canConfigureOpeningAnimation(): boolean {
  const format = appState.archive?.format
  return Boolean(appState.layoutPath && (format === "bdi" || format === "bds" || format === "ssf"))
}

export function openingPreviewButton(): HTMLButtonElement {
  const button = actionButton("在键盘上播放", { icon: "play", disabled: !hasOpeningAnimation() })
  button.dataset.openingPreview = ""
  return button
}

export function openingFileImport(
  label: string, accept: ".gif" | ".webp,.gif",
  commit: (name: string, bytes: Uint8Array, current: () => boolean) => void | Promise<void>,
): HTMLElement[] {
  const error = element("p", "ui-field-error")
  error.setAttribute("role", "status")
  error.hidden = true
  const button = actionButton(label, { icon: "upload", disabled: !isEditing(), onClick: async () => {
    const { archive, layoutPath } = appState
    if (!archive || !isEditing()) return
    const appearance = theme.value, direction = orientation.value
    const current = () => button.isConnected && appState.archive === archive && appState.layoutPath === layoutPath &&
      theme.value === appearance && orientation.value === direction && isEditing()
    button.disabled = true
    error.hidden = true
    try {
      const [file] = await pickFiles({ accept })
      if (!file || !current()) return
      if (file.size > MAX_ARCHIVE_BYTES) throw new Error("动画文件超过 64 MB")
      const extension = file.name.match(/\.(gif|webp)$/i)?.[0].toLowerCase()
      const bytes = new Uint8Array(await file.arrayBuffer())
      const header = new TextDecoder().decode(bytes.subarray(0, 12))
      const validType = extension === ".gif" ? /^GIF8[79]a/.test(header)
        : extension === ".webp" && accept.includes(".webp") && header.startsWith("RIFF") && header.endsWith("WEBP")
      const { animatedImageMimeType, decodeFrames } = await import("../native-motion.ts")
      if (!extension || !validType || !(await decodeFrames(bytes, animatedImageMimeType(extension))).length) {
        throw new Error(accept === ".gif" ? "请选择可以播放的 GIF 文件" : "请选择可以播放的 WebP 或 GIF 文件")
      }
      if (!current()) return
      const taken = new Set(archive.names().map(path => path.split("/").pop()!.toLowerCase()))
      const stem = file.name.slice(0, -extension.length).replace(/[^\p{L}\p{N}._ -]/gu, "_") || "opening"
      const isTaken = (value: string) => taken.has(`${value}${extension}`.toLowerCase())
      stopOpeningAnimation()
      await commit(`${isTaken(stem) ? uniqueCopyBase(stem, isTaken) : stem}${extension}`, bytes, current)
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause)
      error.hidden = false
    } finally {
      button.disabled = !isEditing()
    }
  } })
  return [button, error]
}

export function iniAnimationHasImages(document: IniDocument, section: string, seen = new Set<string>()): boolean {
  if (seen.has(section) || seen.size >= 16 || !document.hasSection(section)) return false
  seen.add(section)
  const get = (key: string) => document.get(section, key)?.trim()
  const buildList = get("BUILD_LIST")
  const particleImage = get("PARTICLE_IMAGE")
  const animPath = get("ANIM_PATH")
  const category = get("CATEGORY")
  const kind = category !== undefined && Number.isFinite(Number(category))
    ? Number(category)
    : buildList !== undefined ? 1 : particleImage !== undefined ? 3 : animPath !== undefined ? 2 : 0
  if (kind === 1) {
    const ids = (buildList ?? "").split(",").map((id) => id.trim()).filter(Boolean)
    const selected = get("BUILD_METHOD") === "2" ? ids.slice(0, 1) : ids
    return selected.some((id) => iniAnimationHasImages(document, `ANIM${Number(id)}`, new Set(seen)))
  }
  if (kind === 2) return Boolean((get("SOURCE_FILE") ?? animPath)?.trim())
  return false
}

export function baiduOpeningTargets() {
  const general = cachedIniDocument(genConfigPath())
  const styles = cachedIniDocument(styleConfigPath())
  const candidatePath = toolbarConfigPath()
  const targets = [
    { path: appState.layoutPath, section: "PANEL", label: "键盘背景" },
    { path: candidatePath, section: "CAND", label: "候选栏" },
  ] as const
  return targets.flatMap(({ path, section, label }) => {
    const document = path && cachedIniDocument(path)
    if (!path || !document) return []
    const localStyle = document.get(section, "ANIM_STYLE")
    const style = (localStyle ?? general?.get(section, "ANIM_STYLE"))?.trim()
    const animation = style && styles?.get(`STYLE${style}`, "SHOW_ANIM")?.trim()
    return [{ path, section, label, localStyle, style, animation: animation || "0" }]
  })
}

function sxiHasFiniteShowClip(skinText: string, dark: boolean, land: boolean): boolean {
  try {
    const skin = JSON.parse(skinText) as Record<string, unknown>
    const rec = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const root = rec(skin[dark ? "night" : "default"]) ?? rec(skin.default)
    if (!root) return false
    const orient = rec(root[land ? "s_land" : "s_port"])
    const info = rec(root.s_info)
    const styles = { ...rec(info?.ss_1), ...rec(orient?.ss_1) }
    const animations = { ...rec(info?.ss_2), ...rec(orient?.ss_2) }
    const global = rec(orient?.defaultGlobal) ?? rec(info?.defaultGlobal)
    const panelStyle = rec(rec(global?.board)?.b)?.base_pa
    const styleObj = panelStyle !== undefined ? rec(styles[String(panelStyle)]) : undefined
    const showId = rec(styleObj?.s_5)?.["3"]
    if (showId === undefined || showId === null) return false
    const check = (id: unknown, seen: Set<string>): boolean => {
      const key = String(id)
      if (seen.has(key) || seen.size >= 16) return false
      seen.add(key)
      const wrap = rec(animations[key])
      if (!wrap) return false
      const combo = rec(wrap.a3)
      if (combo && Array.isArray(combo.animations)) return combo.animations.some((child) => check(child, new Set(seen)))
      const af2 = rec(wrap.af2)
      if (!af2 || typeof af2.file !== "string" || !af2.file.trim()) return false
      const count = typeof rec(af2.b)?.count === "number" ? (rec(af2.b)!.count as number) : 1
      return count < 2 ** 31
    }
    return check(showId, new Set())
  } catch {
    return false
  }
}

export function hasOpeningAnimation(): boolean {
  const { archive } = appState
  if (archive?.format === "sxi") {
    return archive.isText("skin.json") && sxiHasFiniteShowClip(archive.getText("skin.json"), theme.value === "dark", orientation.value === "land")
  }
  if (archive?.format === "ssf") {
    return Boolean(sogouDocuments?.ssfOpeningAnimation()?.resolvedPath)
  }
  if (archive?.format !== "bdi" && archive?.format !== "bds") return false
  const path = legacyAnimationConfigPath()
  const animations = path && cachedIniDocument(path)
  if (!animations) return false
  return baiduOpeningTargets().some(({ animation }) => {
    const id = Number(animation)
    return Number.isInteger(id) && id > 0 && iniAnimationHasImages(animations, `ANIM${id}`)
  })
}

export function stopOpeningAnimation(): void {
  const playback = appState.openingAnimation
  if (!playback) return
  appState.openingAnimation = undefined
  cancelAnimationFrame(playback.frame)
  for (const surface of [preview, toolbarPreview]) {
    if (!surface.openingSprites) continue
    surface.openingSprites = undefined
    surface.draw()
  }
}

export async function playOpeningAnimation(ready?: Promise<void>): Promise<void> {
  if (!hasOpeningAnimation()) {
    stopOpeningAnimation()
    return
  }
  const { playOpeningAnimation } = await import("./opening-animation")
  return playOpeningAnimation(ready)
}
