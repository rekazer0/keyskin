import { iniPreviewClip } from "../animation-preview-model.ts"
import { preview, toolbarPreview } from "./canvas-interaction"
import { genConfigPath, legacyAnimationConfigPath, styleConfigPath, toolbarConfigPath } from "./config-context"
import { candidateArea, canvasWrap, deviceShell, eventLog, orientation, theme, toolbarStrip } from "./dom"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

export const OPENING_ANIMATION = "opening-animation"
export const OPENING_ANIMATION_LABEL = "开场动画"

function openingAnimation() {
  const { archive, layoutPath } = appState
  if (archive?.format !== "bdi" && archive?.format !== "bds") return
  const path = legacyAnimationConfigPath()
  const animations = path && cachedIniDocument(path)
  const styles = cachedIniDocument(styleConfigPath())
  if (!path || !animations || !styles) return
  const general = cachedIniDocument(genConfigPath())
  const layout = cachedIniDocument(layoutPath)
  const candidatePath = toolbarConfigPath()
  const candidate = candidatePath ? cachedIniDocument(candidatePath) : undefined
  const targets = [
    [preview, layout?.get("PANEL", "ANIM_STYLE") ?? general?.get("PANEL", "ANIM_STYLE")],
    [toolbarPreview, candidate?.get("CAND", "ANIM_STYLE") ?? general?.get("CAND", "ANIM_STYLE")],
  ] as const
  const clips = new Map<number, ReturnType<typeof iniPreviewClip>>()
  const images = targets.flatMap(([surface, style]) => {
    if (!style || surface === toolbarPreview && !candidate) return []
    const id = Number(styles.get(`STYLE${style.trim()}`, "SHOW_ANIM"))
    if (!Number.isInteger(id) || id <= 0) return []
    let clip = clips.get(id)
    if (!clip) clips.set(id, clip = iniPreviewClip(animations, `ANIM${id}`))
    return clip.images.flatMap(item => item.file ? [{ surface, item, file: item.file }] : [])
  })
  if (images.length) return { path, images }
}

export function hasOpeningAnimation(): boolean {
  return Boolean(openingAnimation())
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
  stopOpeningAnimation()
  const config = openingAnimation()
  if (!config) return
  const { archive, layoutPath } = appState
  const revision = archive?.revision
  const appearance = theme.value
  const direction = orientation.value
  const playback = appState.openingAnimation = { frame: 0 }
  const current = () => appState.openingAnimation === playback && appState.archive === archive && archive?.revision === revision &&
    appState.layoutPath === layoutPath && theme.value === appearance && orientation.value === direction &&
    !deviceShell.hidden && !canvasWrap.classList.contains("empty") && !preview.planes && !appState.layoutOverview
  const [{ decodeFrames, frameAt }, { readLegacyAnimationFile }] = await Promise.all([
    import("../native-motion.ts"), import("./legacy-animation-files"),
  ])
  if (!current()) return
  const tracks = await Promise.all(config.images.map(async ({ surface, item, file }) => {
    const bytes = readLegacyAnimationFile(file, config.path)
    const mime = /\.gif$/i.test(file) ? "image/gif" : /\.png$/i.test(file) ? "image/png" : "image/webp"
    const frames = bytes ? await decodeFrames(bytes, mime) : []
    const total = frames.reduce((sum, frame) => sum + frame.duration, 0)
    return { surface, item, frames, total, error: total ? "" : `${bytes ? "无法解码" : "未找到"}动画资源 ${file}` }
  }))
  await ready
  if (!current()) {
    if (appState.openingAnimation === playback) stopOpeningAnimation()
    return
  }
  const errors = [...new Set(tracks.map(track => track.error).filter(Boolean))]
  eventLog.textContent = errors.join("，") || "播放开场动画"
  const duration = Math.min(60_000, Math.max(...tracks.map(({ item, total }) =>
    total ? item.start + (item.duration || total) * item.passes : 0)))
  let startedAt: number | undefined
  const sample = (now: number) => {
    if (appState.openingAnimation !== playback) return
    startedAt ??= now
    const elapsed = now - startedAt
    if (!current() || elapsed >= duration) return stopOpeningAnimation()
    for (const surface of [preview, toolbarPreview]) {
      const visible = surface !== toolbarPreview || !candidateArea.hidden && !toolbarStrip.hidden
      const sprites = visible ? tracks.flatMap(({ surface: target, item, frames, total }) => {
        if (surface !== target || !total) return []
        const time = (elapsed - item.start) * total / (item.duration || total)
        const visual = frameAt(frames, time, item.passes)
        if (!visual) return []
        const [x, y] = item.offset
        return [{ visual, rect: { x, y, width: surface.panelWidth, height: surface.panelHeight } }]
      }) : []
      const previous = surface.openingSprites ?? []
      if (previous.length === sprites.length && previous.every((sprite, index) =>
        sprite.visual === sprites[index].visual && sprite.rect.x === sprites[index].rect.x && sprite.rect.y === sprites[index].rect.y &&
        sprite.rect.width === sprites[index].rect.width && sprite.rect.height === sprites[index].rect.height)) continue
      surface.openingSprites = sprites.length ? sprites : undefined
      surface.draw()
    }
    playback.frame = requestAnimationFrame(sample)
  }
  playback.frame = requestAnimationFrame(sample)
}
