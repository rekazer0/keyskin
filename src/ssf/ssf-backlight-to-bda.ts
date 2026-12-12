// Converts Sogou `op.ini` `[KeyBackgroundAnimationInfo]` directly into native BDA `ImageAnimation`
// sequences (protobuf field 9) with full 8-bit RGBA PNG frames and exact `time_delay` durations,
// bound to each matching BDA key's background (`scope=1`) on press (`event=1`).

import { bdaPanelKeyName } from "../bda.ts"
import { decodeBdaAppearanceUncached } from "../bda-decode.ts"
import { encodedField, encodeVarint, join, rawFields, rawString } from "../bda-encode.ts"
import { decodePng, encodePng, resizeImage } from "../png-codec.ts"
import { isPng } from "../png-size.ts"
import type { SkinArchive } from "../skin.ts"
import { parseSsfBacklight, parseSsfVideoBackground, ssfBacklightBoardKind, ssfBacklightKeyCode } from "./ssf-backlight.ts"
import { ssfDecorationFrames } from "./ssf-baidu-frames.ts"
import { fingerprint } from "./ssf-cache.ts"
import { ssfKeyBinding, type SsfKeyBinding } from "./ssf-keymap.ts"
import type { SsfMotion } from "./ssf-motion.ts"
import type { SsfPackage, SsfTheme } from "./ssf-package.ts"
import { firstValue, ssfAnimStyle } from "./ssf-parts.ts"

const MAX_BDA_BACKLIGHT_SIZE = 240
const MAX_BDA_DECORATION_SIZE = 140
const integer = (field: number, value: number) => encodedField(field, 0, encodeVarint(value))
const text = (field: number, value: string) => encodedField(field, 2, new TextEncoder().encode(value))
const message = (field: number, bytes: Uint8Array) => encodedField(field, 2, bytes)
const mapEntry = (key: string, bytes: Uint8Array) => join([text(1, key), message(2, bytes)])

/** `KEY_Q` → `q`, `KEY_F36_S2` → `F36` (same mapping as `ssf-to-bda.ts`). */
function bdaKeyAction(name: string): string {
  const action = name.replace(/^KEY_/, "").replace(/_S\d+$/, "")
  return /^[A-Z]$/.test(action) ? action.toLowerCase() : action
}

/** Whether a Sogou `op.ini` keycode belongs to main alphanumeric keys (vs function keys). */
function isMainBacklightCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122)
}

/** Picks the most frequent active clip from a vote map, breaking ties by `clipOrder`. */
function topVotedClip(votes: ReadonlyMap<string, number>, clipOrder: readonly string[]): string | undefined {
  let best: string | undefined
  let bestCount = 0
  for (const [section, count] of votes) {
    if (count > bestCount || (count === bestCount && best && clipOrder.indexOf(section) < clipOrder.indexOf(best))) {
      best = section
      bestCount = count
    }
  }
  return best
}

/** Merges Sogou `op.ini` backlight clips and video background into `bda`'s `animationConfig`. */
export function applySsfBacklightToBda(pkg: SsfPackage, bda: SkinArchive, warnings: string[]): boolean {
  let wroteBacklight = false
  let wroteVideo = false
  for (const theme of pkg.themes.keys()) {
    const config = parseSsfBacklight(pkg, theme)
    const activeClips = config ? [...config.clips.values()].filter((clip) => !clip.noop && clip.framePaths.length > 0) : []
    const videoConfig = parseSsfVideoBackground(pkg, theme)
    const videoBytes = videoConfig?.resolvedPath ? pkg.files.get(videoConfig.resolvedPath) : undefined
    if (!activeClips.length && !videoBytes) continue

    const resourceIds = new Map<string, string>()
    let nextResource = 1
    const storePng = (archivePath: string): string | undefined => {
      const existing = resourceIds.get(archivePath)
      if (existing) return existing
      const raw = pkg.files.get(archivePath)
      if (!raw || !isPng(raw)) return undefined
      let outBytes = raw
      try {
        const decoded = decodePng(raw)
        if (Math.max(decoded.width, decoded.height) > MAX_BDA_BACKLIGHT_SIZE) {
          const scale = MAX_BDA_BACKLIGHT_SIZE / Math.max(decoded.width, decoded.height)
          outBytes = encodePng(resizeImage(decoded, Math.max(1, Math.round(decoded.width * scale)), Math.max(1, Math.round(decoded.height * scale))))
        }
      } catch {
        return undefined
      }
      let id: string
      // Baidu BDA `Resource { type: 0 (PNG) }` requires extensionless `resourceID` matching `res/<id>.png`.
      do { id = `ssf_bg_${nextResource++}` } while (bda.getBytes(`${theme}/skin/res/${id}.png`))
      bda.setBytes(`${theme}/skin/res/${id}.png`, outBytes)
      resourceIds.set(archivePath, id)
      return id
    }

    const encodedClips = new Map<string, { effectKey: string; entryBytes: Uint8Array }>()
    for (const clip of activeClips) {
      const frameFields: Uint8Array[] = []
      for (const path of clip.framePaths) {
        const id = storePng(path)
        if (!id) continue
        const resource = join([integer(1, 0), text(2, id)])
        frameFields.push(message(5, join([message(1, resource), integer(2, clip.timeDelay)])))
      }
      if (!frameFields.length) continue
      const effectKey = `ssf_bg_${clip.section}`
      const body = join([
        integer(1, 1), // repeatCount = 1
        integer(2, 0), // repeatMode = 0
        integer(4, 1), // removeOnFinish = true
        ...frameFields,
        integer(6, 0), // loopForever = false
        integer(7, 0), // startRepeatFrame = 0
      ])
      encodedClips.set(clip.section, { effectKey, entryBytes: message(9, mapEntry(effectKey, body)) })
    }

    let encodedVideo: { effectKey: string; entryBytes: Uint8Array } | undefined
    if (videoBytes && videoConfig?.resolvedPath) {
      const ext = videoConfig.resolvedPath.match(/\.[^.]+$/)?.[0]?.toLowerCase() || ".mp4"
      let videoResId = `ssf_video_bg${ext}`
      let suffix = 1
      while (bda.getBytes(`${theme}/skin/res/${videoResId}`)) videoResId = `ssf_video_bg_${++suffix}${ext}`
      bda.setBytes(`${theme}/skin/res/${videoResId}`, videoBytes)
      const placeholderId = videoConfig.keyboardBgPath ? storePng(videoConfig.keyboardBgPath) : undefined
      const effectKey = `ssf_video_${videoConfig.section}`
      const videoResource = join([integer(1, 3), text(2, videoResId)])
      const videoBody = join([
        integer(1, 0), // repeatCount = 0 (loop)
        integer(2, 0), // removeOnFinish = false
        message(3, videoResource),
        ...(placeholderId ? [message(5, join([integer(1, 0), text(2, placeholderId)]))] : []),
      ])
      encodedVideo = { effectKey, entryBytes: message(13, mapEntry(effectKey, videoBody)) }
    }
    if (!encodedClips.size && !encodedVideo) continue

    for (const orientation of ["port", "land"] as const) {
      const appearancePath = `${theme}/skin/${orientation}/appearanceConfig`
      const appearanceBytes = bda.getBytes(appearancePath)
      if (!appearanceBytes) continue
      const appearance = decodeBdaAppearanceUncached(appearanceBytes)

      // Map BDA key targets (`KEY_Q`, `KEY_ABC`, ...) to their backlight clip, and also tally
      // semantic class votes (`MAIN_KEY` / `FUNCTION_KEY`) required by real Baidu Android clients.
      const targetClips = new Map<string, string>()
      const mainVotes = new Map<string, number>()
      const functionVotes = new Map<string, number>()
      const seenBoardCodes = new Set<string>()
      let mainNoopCount = 0
      let functionNoopCount = 0
      if (config && encodedClips.size) {
        for (const [panelName, panel] of appearance.panels) {
          const boardKind = ssfBacklightBoardKind(panelName)
          if (!boardKind) continue
          const keyMap = config.keyMaps[boardKind]
          if (!keyMap.size) continue
          for (const keyName of panel.keys.keys()) {
            const action = bdaKeyAction(keyName)
            const code = ssfBacklightKeyCode(panelName, action)
            if (code === undefined) continue
            const clipSection = keyMap.get(code)
            const voteKey = `${boardKind}:${code}`
            const isMain = isMainBacklightCode(code)
            if (!clipSection || !encodedClips.has(clipSection)) {
              if (!seenBoardCodes.has(voteKey)) {
                seenBoardCodes.add(voteKey)
                if (!clipSection || config.clips.get(clipSection)?.noop) {
                  if (isMain) mainNoopCount++
                  else functionNoopCount++
                }
              }
              continue
            }
            if (!seenBoardCodes.has(voteKey)) {
              seenBoardCodes.add(voteKey)
              const bucket = isMain ? mainVotes : functionVotes
              bucket.set(clipSection, (bucket.get(clipSection) ?? 0) + 1)
            }
            const canonicalTarget = bdaPanelKeyName(action) ?? keyName
            if (panel.keys.has(canonicalTarget) && !targetClips.has(canonicalTarget)) {
              targetClips.set(canonicalTarget, clipSection)
            } else if (!targetClips.has(keyName)) {
              targetClips.set(keyName, clipSection)
            }
          }
        }
        // Emit semantic targets after per-key entries so exact per-key bindings keep priority in
        // preview / BDA→BDS export while real Baidu Android triggers on `MAIN_KEY` / `FUNCTION_KEY`.
        const mainActiveTotal = [...mainVotes.values()].reduce((sum, count) => sum + count, 0)
        const mainClip = mainActiveTotal > 0 && mainActiveTotal >= mainNoopCount
          ? topVotedClip(mainVotes, config.clipOrder)
          : undefined
        if (mainClip) targetClips.set("MAIN_KEY", mainClip)
        const functionActiveTotal = [...functionVotes.values()].reduce((sum, count) => sum + count, 0)
        const functionClip = functionActiveTotal > 0 && functionActiveTotal >= functionNoopCount
          ? topVotedClip(functionVotes, config.clipOrder)
          : undefined
        if (functionClip) targetClips.set("FUNCTION_KEY", functionClip)
      }
      const videoPanels = encodedVideo ? [...appearance.panels.keys()] : []
      if (!targetClips.size && !videoPanels.length) continue

      const animPath = `${theme}/skin/${orientation}/animationConfig`
      const existingBytes = bda.getBytes(animPath) ?? new Uint8Array()
      const existingFields = rawFields(existingBytes)
      const existingTargets = new Map<string, Uint8Array>()
      const keptRootFields: Uint8Array[] = []
      let hasDesignWidth = false
      for (const field of existingFields) {
        if (field.number === 12) hasDesignWidth = true
        if (field.number === 1 && field.bytes) {
          const entry = rawFields(field.bytes)
          const target = rawString(entry.find((item) => item.number === 1))
          const value = entry.find((item) => item.number === 2)?.bytes ?? new Uint8Array()
          if (target) {
            existingTargets.set(target, value)
            continue
          }
        }
        keptRootFields.push(existingBytes.slice(field.start, field.end))
      }

      const usedEffects = new Set<string>()
      for (const [target, clipSection] of targetClips) {
        const effect = encodedClips.get(clipSection)!
        usedEffects.add(clipSection)
        // scope=1 (background), complexKind=1 (image sequence), event=1 (press)
        const binding = message(1, join([
          integer(1, 1),
          integer(3, 1),
          text(4, effect.effectKey),
          integer(5, 1),
        ]))
        const prior = existingTargets.get(target)
        existingTargets.set(target, prior ? join([prior, binding]) : binding)
      }
      if (encodedVideo) {
        for (const panelName of videoPanels) {
          // scope=1 (background), complexKind=4 (video), event=3 (show)
          const binding = message(1, join([
            integer(1, 1),
            integer(3, 4),
            text(4, encodedVideo.effectKey),
            integer(5, 3),
          ]))
          const prior = existingTargets.get(panelName)
          existingTargets.set(panelName, prior ? join([prior, binding]) : binding)
        }
        wroteVideo = true
      }

      const outParts: Uint8Array[] = [
        ...(!hasDesignWidth ? [integer(12, appearance.designWidth ?? 1080)] : []),
        ...keptRootFields,
        ...[...usedEffects].map((clipSection) => encodedClips.get(clipSection)!.entryBytes),
        ...(encodedVideo && videoPanels.length ? [encodedVideo.entryBytes] : []),
        ...[...existingTargets].map(([target, value]) => message(1, mapEntry(target, value))),
      ]
      bda.setBytes(animPath, join(outParts))
      if (usedEffects.size) wroteBacklight = true
    }
  }
  if (wroteBacklight) {
    warnings.push("按键背光动效（op.ini）已转换为 BDA 原生图片序列动效，播放范围与真机按键背景一致")
  }
  if (wroteVideo) {
    warnings.push("动态视频背景（op.ini）已转换为 BDA 原生视频动效")
  }
  return wroteBacklight || wroteVideo
}

/** Whether `pkg` contains an `op.ini` with active backlight clips or video background. */
export function hasSsfBacklight(pkg: SsfPackage): boolean {
  for (const theme of pkg.themes.keys()) {
    const config = parseSsfBacklight(pkg, theme)
    if (config && [...config.clips.values()].some((clip) => !clip.noop && clip.framePaths.length > 0)) return true
    const video = parseSsfVideoBackground(pkg, theme)
    if (video?.resolvedPath && pkg.files.has(video.resolvedPath)) return true
  }
  return false
}

const isMainKeyTarget = (name: string) => /^KEY_[A-Z0-9']$/i.test(name)
const isFunctionKeyTarget = (name: string) =>
  /^KEY_/i.test(name) && !isMainKeyTarget(name) && !/_S\d+(?:_|$)|_14$|backStyle/i.test(name)

/**
 * Converts animated SSF key decorations (`.webp`/`.gif` in `anim.ini`) directly into native BDA
 * 8-bit RGBA `ImageAnimation` sequences bound as isolated key overlays (`field=2, location=0`).
 * Real Baidu Android clients ignore key-level `FrameAnimation` (GIF) and replace the key label
 * on in-place `scope=0` `ImageAnimation`; isolated overlays keep both the label and backlight intact.
 */
export function applySsfDecorationToBda(
  pkg: SsfPackage,
  bda: SkinArchive,
  animated: ReadonlyMap<SsfTheme, (board: { width: number; height: number }) => SsfMotion>,
  warnings: string[],
): boolean {
  let wrote = false
  const splitList = (value?: string) => (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)
  for (const theme of pkg.themes.keys()) {
    const factory = animated.get(theme)
    const animPath = pkg.path(theme, "anim.ini")
    if (!factory || !animPath) continue
    const anim = pkg.ini(animPath)
    const skin = pkg.skin(theme)
    const keys = pkg.keys(theme)
    const resolution = Number(pkg.resolution) || 1080
    const scene = factory({ width: resolution, height: Math.round(resolution * 0.6) })
    const value = (section: string, key: string) => anim.get(section, key)?.trim()
    const animObjects = (section: string | undefined, key: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ", count = -1) => {
      const items = section ? splitList(value(section, key)) : []
      return count >= 0 ? items.slice(0, count) : items
    }
    const hasAnimatedImg = (style: string, key: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ") => {
      const decoCount = Number(value(style, "DECO_ANIM_NUMBER"))
      const objects = [
        ...animObjects(value(style, "BG_ANIM"), key),
        ...animObjects(value(style, "FG_ANIM"), key),
        ...animObjects(value(style, "DECO_ANIM"), key, Number.isFinite(decoCount) ? decoCount : -1),
      ]
      return objects.some((object) => /\.(?:webp|gif)$/i.test(firstValue(value(object, "IMG")) ?? ""))
    }

    const storedPngs = new Map<string, string>()
    let nextResource = 1
    const storePng = (bytes: Uint8Array): string => {
      const hash = fingerprint(bytes)
      const existing = storedPngs.get(hash)
      if (existing) return existing
      let id: string
      do { id = `ssf_deco_${nextResource++}` } while (bda.getBytes(`${theme}/skin/res/${id}.png`))
      bda.setBytes(`${theme}/skin/res/${id}.png`, bytes)
      storedPngs.set(hash, id)
      return id
    }

    const encodedEffects = new Map<string, { effectKey: string; entryBytes: Uint8Array } | null>()
    const encodeDecoration = (
      style: string,
      binding: SsfKeyBinding,
      panelName: string,
      action: string,
      release: boolean,
    ): { effectKey: string; entryBytes: Uint8Array } | undefined => {
      const cacheKey = `${style}|${release ? "up" : "down"}`
      if (encodedEffects.has(cacheKey)) return encodedEffects.get(cacheKey) ?? undefined
      const keySize = { width: MAX_BDA_DECORATION_SIZE, height: MAX_BDA_DECORATION_SIZE }
      const section = "KEY1"
      const effects = scene.effects([{ section, rect: { x: 0, y: 0, ...keySize }, binding, action }], undefined, panelName)
      const duration = release ? effects?.releaseDuration?.(section, 1) : effects?.pressDuration(section, 1)
      const render = release ? effects?.release : effects?.press
      const frames = duration && render
        ? ssfDecorationFrames(keySize, duration, (elapsed) => render(section, elapsed, 1).sprites, MAX_BDA_DECORATION_SIZE)
        : undefined
      if (!frames?.length) {
        encodedEffects.set(cacheKey, null)
        return undefined
      }
      // Keep every frame at the sequence's full dimensions: Baidu Android sizes isolated overlays from frame 0.
      const frameFields: Uint8Array[] = frames.map(({ image, delayMs }) => {
        const id = storePng(encodePng(image))
        const resource = join([integer(1, 0), text(2, id)])
        return message(5, join([message(1, resource), integer(2, Math.max(16, Math.round(delayMs)))]))
      })
      const effectKey = `ssf_deco_${style}_${release ? "up" : "down"}`
      const body = join([
        integer(1, 1), // repeatCount = 1
        integer(2, 0), // repeatMode = 0
        integer(4, 1), // removeOnFinish = true
        ...frameFields,
        integer(6, 0), // loopForever = false
        integer(7, 0), // startRepeatFrame = 0
      ])
      const entry = { effectKey, entryBytes: message(9, mapEntry(effectKey, body)) }
      encodedEffects.set(cacheKey, entry)
      return entry
    }

    for (const orientation of ["port", "land"] as const) {
      const appearancePath = `${theme}/skin/${orientation}/appearanceConfig`
      const appearanceBytes = bda.getBytes(appearancePath)
      if (!appearanceBytes) continue
      const appearance = decodeBdaAppearanceUncached(appearanceBytes)
      const targetEffects = new Map<string, Map<number, { effectKey: string; entryBytes: Uint8Array }>>()
      const seenPanelKeys = new Set<string>()
      const votes: Record<1 | 2, { main: Map<string, number>; fn: Map<string, number>; mainNoop: number; fnNoop: number; order: string[] }> = {
        1: { main: new Map(), fn: new Map(), mainNoop: 0, fnNoop: 0, order: [] },
        2: { main: new Map(), fn: new Map(), mainNoop: 0, fnNoop: 0, order: [] },
      }
      const effectByKey = new Map<string, Uint8Array>()
      const panelPriority = (name: string) => name === "py_26" ? 0 : name === "py_9" ? 1 : 2
      const panels = [...appearance.panels.entries()].sort(([a], [b]) => panelPriority(a) - panelPriority(b))

      for (const [panelName, panel] of panels) {
        for (const keyName of panel.keys.keys()) {
          const action = bdaKeyAction(keyName)
          const canonical = bdaPanelKeyName(action) ?? keyName
          const target = panel.keys.has(canonical) ? canonical : keyName
          const binding = ssfKeyBinding(panelName, action, orientation === "land")
          const style = ssfAnimStyle(anim, skin, keys, binding)
          const isMain = isMainKeyTarget(target)
          const isFn = isFunctionKeyTarget(target)
          const voteKey = `${panelName}:${target}`
          const counted = seenPanelKeys.has(voteKey)
          seenPanelKeys.add(voteKey)
          for (const [release, event] of [[false, 1], [true, 2]] as const) {
            const found = style && hasAnimatedImg(style, release ? "UP_ANIM_OBJ" : "DOWN_ANIM_OBJ")
              ? encodeDecoration(style, binding, panelName, action, release)
              : undefined
            const tally = votes[event]
            if (!found) {
              if (!counted) {
                if (isMain) tally.mainNoop++
                else if (isFn) tally.fnNoop++
              }
              continue
            }
            effectByKey.set(found.effectKey, found.entryBytes)
            if (!tally.order.includes(found.effectKey)) tally.order.push(found.effectKey)
            if (!counted) {
              if (isMain) tally.main.set(found.effectKey, (tally.main.get(found.effectKey) ?? 0) + 1)
              else if (isFn) tally.fn.set(found.effectKey, (tally.fn.get(found.effectKey) ?? 0) + 1)
            }
            let byEvent = targetEffects.get(target)
            if (!byEvent) targetEffects.set(target, byEvent = new Map())
            if (!byEvent.has(event)) byEvent.set(event, { effectKey: found.effectKey, entryBytes: found.entryBytes })
          }
        }
      }
      for (const event of [1, 2] as const) {
        const tally = votes[event]
        const mainTotal = [...tally.main.values()].reduce((sum, count) => sum + count, 0)
        const mainKey = mainTotal > 0 && mainTotal >= tally.mainNoop ? topVotedClip(tally.main, tally.order) : undefined
        if (mainKey) {
          let byEvent = targetEffects.get("MAIN_KEY")
          if (!byEvent) targetEffects.set("MAIN_KEY", byEvent = new Map())
          byEvent.set(event, { effectKey: mainKey, entryBytes: effectByKey.get(mainKey)! })
        }
        const fnTotal = [...tally.fn.values()].reduce((sum, count) => sum + count, 0)
        const fnKey = fnTotal > 0 && fnTotal >= tally.fnNoop ? topVotedClip(tally.fn, tally.order) : undefined
        if (fnKey) {
          let byEvent = targetEffects.get("FUNCTION_KEY")
          if (!byEvent) targetEffects.set("FUNCTION_KEY", byEvent = new Map())
          byEvent.set(event, { effectKey: fnKey, entryBytes: effectByKey.get(fnKey)! })
        }
      }
      if (!targetEffects.size) continue

      const animConfigPath = `${theme}/skin/${orientation}/animationConfig`
      const existingBytes = bda.getBytes(animConfigPath) ?? new Uint8Array()
      const existingTargets = new Map<string, Uint8Array>()
      const keptRootFields: Uint8Array[] = []
      let hasDesignWidth = false
      for (const field of rawFields(existingBytes)) {
        if (field.number === 12) hasDesignWidth = true
        if (field.number === 1 && field.bytes) {
          const entry = rawFields(field.bytes)
          const target = rawString(entry.find((item) => item.number === 1))
          const entryValue = entry.find((item) => item.number === 2)?.bytes ?? new Uint8Array()
          if (target) {
            existingTargets.set(target, entryValue)
            continue
          }
        }
        keptRootFields.push(existingBytes.slice(field.start, field.end))
      }

      const usedEffects = new Map<string, Uint8Array>()
      for (const [target, byEvent] of targetEffects) {
        const bindings = [...byEvent.entries()].map(([event, { effectKey, entryBytes }]) => {
          usedEffects.set(effectKey, entryBytes)
          // field=2 (isolated overlay), location=0 (on key), complexKind=1 (image sequence)
          return message(2, join([
            integer(1, 0),
            integer(2, 1),
            text(3, effectKey),
            integer(4, event),
          ]))
        })
        const prior = existingTargets.get(target)
        existingTargets.set(target, prior ? join([prior, ...bindings]) : join(bindings))
      }

      const outParts: Uint8Array[] = [
        ...(!hasDesignWidth ? [integer(12, appearance.designWidth ?? 1080)] : []),
        ...keptRootFields,
        ...usedEffects.values(),
        ...[...existingTargets].map(([target, entryValue]) => message(1, mapEntry(target, entryValue))),
      ]
      bda.setBytes(animConfigPath, join(outParts))
      wrote = true
    }
  }
  if (wrote) {
    warnings.push("按键动态装饰已转为 BDA 原生前景图片序列动效，过大的装饰会缩放到按键内")
  }
  return wrote
}
