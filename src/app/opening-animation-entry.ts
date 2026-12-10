import type { IniDocument } from "../ini.ts"
import { preview, toolbarPreview } from "./canvas-interaction"
import { genConfigPath, legacyAnimationConfigPath, styleConfigPath, toolbarConfigPath } from "./config-context"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

export const OPENING_ANIMATION = "opening-animation"
export const OPENING_ANIMATION_LABEL = "开场动画"

function iniAnimationHasImages(document: IniDocument, section: string, seen = new Set<string>()): boolean {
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

export function hasOpeningAnimation(): boolean {
  const { archive, layoutPath } = appState
  if (archive?.format !== "bdi" && archive?.format !== "bds") return false
  const path = legacyAnimationConfigPath()
  const animations = path && cachedIniDocument(path)
  const styles = cachedIniDocument(styleConfigPath())
  if (!path || !animations || !styles) return false
  const general = cachedIniDocument(genConfigPath())
  const layout = cachedIniDocument(layoutPath)
  const candidatePath = toolbarConfigPath()
  const candidate = candidatePath ? cachedIniDocument(candidatePath) : undefined
  const targets = [
    [false, layout?.get("PANEL", "ANIM_STYLE") ?? general?.get("PANEL", "ANIM_STYLE")],
    [true, candidate?.get("CAND", "ANIM_STYLE") ?? general?.get("CAND", "ANIM_STYLE")],
  ] as const
  return targets.some(([isToolbar, style]) => {
    if (!style || (isToolbar && !candidate)) return false
    const id = Number(styles.get(`STYLE${style.trim()}`, "SHOW_ANIM"))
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
