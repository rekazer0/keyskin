import { iniPreviewClip } from "../animation-preview-model.ts"
import { PalmStyles } from "../palm/palm-styles.ts"
import { asObject, type Json, type JsonObject } from "../palm/sxi-ini.ts"
import { preview, toolbarPreview } from "./canvas-interaction"
import { legacyAnimationConfigPath } from "./config-context"
import { candidateArea, canvasWrap, deviceShell, eventLog, orientation, theme, toolbarStrip } from "./dom"
import { sogouDocuments } from "./format-modules"
import { baiduOpeningTargets, stopOpeningAnimation } from "./opening-animation-entry"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

function sxiOpeningImages(skin: JsonObject, dark: boolean, land: boolean): Array<{ start: number; duration: number; passes: number; alternate: boolean; offset: readonly [number, number]; file: string }> {
  const root = asObject(skin[dark ? "night" : "default"] ?? null) ?? asObject(skin.default ?? null)
  if (!root) return []
  const info = asObject(root.s_info ?? null)
  const orient = asObject(root[land ? "s_land" : "s_port"] ?? null)
  const styles = { ...asObject(info?.ss_1 ?? null), ...asObject(orient?.ss_1 ?? null) }
  const animations = { ...asObject(info?.ss_2 ?? null), ...asObject(orient?.ss_2 ?? null) }
  const global = asObject(orient?.defaultGlobal ?? null) ?? asObject(info?.defaultGlobal ?? null)
  const panelStyle = asObject(asObject(global?.board ?? null)?.b ?? null)?.base_pa
  const showId = panelStyle !== undefined ? asObject(asObject(styles[String(panelStyle)] ?? null)?.s_5 ?? null)?.["3"] : undefined
  if (showId === undefined || showId === null) return []
  const result: Array<{ start: number; duration: number; passes: number; alternate: boolean; offset: readonly [number, number]; file: string }> = []
  const visit = (id: Json, offsetStart: number, seen: Set<string>): number => {
    const key = String(id)
    if (seen.has(key) || seen.size >= 16) return offsetStart
    seen.add(key)
    const wrap = asObject(animations[key] ?? null)
    if (!wrap) return offsetStart
    const combo = asObject(wrap.a3 ?? null)
    if (combo && Array.isArray(combo.animations)) {
      let cursor = offsetStart
      for (const child of combo.animations) {
        const end = visit(child, combo.a_method === "sequential" ? cursor : offsetStart, new Set(seen))
        cursor = Math.max(cursor, end)
      }
      return cursor
    }
    const af2 = asObject(wrap.af2 ?? null)
    if (!af2 || typeof af2.file !== "string" || !af2.file.trim()) return offsetStart
    const base = asObject(af2.b ?? null) ?? {}
    const count = typeof base.count === "number" ? base.count : 1
    if (count >= 2 ** 31) return offsetStart
    const alternate = base.back === true
    const passes = Math.max(1, count) * (alternate ? 2 : 1)
    const start = offsetStart + (typeof af2.delay === "number" ? af2.delay : 0)
    const duration = typeof af2.d === "number" && af2.d > 0 ? af2.d : 0
    const pos = Array.isArray(af2.pos) && typeof af2.pos[0] === "number" && typeof af2.pos[1] === "number"
      ? [af2.pos[0], af2.pos[1]] as const : [0, 0] as const
    result.push({ start, duration, passes, alternate, offset: pos, file: af2.file.trim() })
    return start + duration * passes
  }
  visit(showId, 0, new Set())
  return result
}

function openingAnimation() {
  const { archive } = appState
  if (archive?.format === "sxi" && archive.isText("skin.json")) {
    try {
      const skin = JSON.parse(archive.getText("skin.json")) as JsonObject
      const dark = theme.value === "dark"
      const palmTheme = dark && asObject(skin.night ?? null) ? "night" : "default"
      const palmOrientation = orientation.value === "land" ? "land" : "port"
      const images = sxiOpeningImages(skin, dark, palmOrientation === "land")
      if (!images.length) return
      const styles = new PalmStyles(archive, skin, palmTheme, palmOrientation)
      return {
        path: "skin.json",
        sxiStyles: styles,
        images: images.map((item) => ({ surface: preview, item, file: item.file })),
      }
    } catch {
      return
    }
  }
  if (archive?.format === "ssf") {
    const opening = sogouDocuments?.ssfOpeningAnimation()
    if (!opening?.resolvedPath) return
    return {
      path: "op.ini",
      ssfPath: opening.resolvedPath,
      images: [{ surface: preview, item: { start: 0, duration: 0, passes: 1, offset: [0, 0] as const }, file: opening.picPath }],
    }
  }
  if (archive?.format !== "bdi" && archive?.format !== "bds") return
  const path = legacyAnimationConfigPath()
  const animations = path && cachedIniDocument(path)
  if (!path || !animations) return
  const clips = new Map<number, ReturnType<typeof iniPreviewClip>>()
  const images = baiduOpeningTargets().flatMap(({ animation, section }) => {
    const surface = section === "PANEL" ? preview : toolbarPreview
    const id = Number(animation)
    if (!Number.isInteger(id) || id <= 0) return []
    let clip = clips.get(id)
    if (!clip) clips.set(id, clip = iniPreviewClip(animations, `ANIM${id}`))
    return clip.images.flatMap(item => item.file ? [{ surface, item, file: item.file }] : [])
  })
  if (images.length) return { path, images }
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
  const [{ animatedImageMimeType, decodeFrames, frameAt }, { readLegacyAnimationFile }] = await Promise.all([
    import("../native-motion.ts"), import("./legacy-animation-files"),
  ])
  if (!current()) return
  const tracks = await Promise.all(config.images.map(async ({ surface, item, file }) => {
    const bytes = "sxiStyles" in config && config.sxiStyles
      ? config.sxiStyles.bytes(file)
      : "ssfPath" in config && config.ssfPath
        ? archive?.getBytes(config.ssfPath)
        : readLegacyAnimationFile(file, config.path)
    const mime = animatedImageMimeType(file)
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
        const visual = frameAt(frames, time, item.passes, "alternate" in item && Boolean(item.alternate))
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
