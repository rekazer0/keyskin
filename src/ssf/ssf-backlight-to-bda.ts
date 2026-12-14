// Converts Sogou `op.ini` `[KeyBackgroundAnimationInfo]` and `anim.ini` animated key decorations
// (`.webp`/`.gif`) into native BDA `ImageAnimation` sequences (protobuf field 9) with full 8-bit
// RGBA PNG frames, bound to each matching BDA key's background (`field=1, scope=1`) on press.
// Real Baidu Android draws `scope=1` `ImageAnimation` over `backStyle` and under `foreStyles`
// (preserving both keycaps and labels), while ignoring key-press `field=2` (`isolated`) sequences.

import { bdaPanelKeyName, type BdaAnimationSequence } from "../bda.ts"
import { decodeBdaAnimation, decodeBdaAppearanceUncached } from "../bda-decode.ts"
import { encodedField, encodeVarint, join, rawFields, rawString } from "../bda-encode.ts"
import { compositeImage, decodePng, encodePng, resizeImage, type RgbaImage } from "../png-codec.ts"
import { isPng } from "../png-size.ts"
import type { SkinArchive } from "../skin.ts"
import { parseSsfBacklight, parseSsfVideoBackground, ssfBacklightBoardKind, ssfBacklightKeyCode } from "./ssf-backlight.ts"
import { ssfDecorationFrames } from "./ssf-baidu-frames.ts"
import { fingerprint } from "./ssf-cache.ts"
import { ssfKeyBinding, type SsfKeyBinding } from "./ssf-keymap.ts"
import type { SsfMotion } from "./ssf-motion.ts"
import type { SsfPackage, SsfTheme } from "./ssf-package.ts"
import { firstValue, ssfAnimStyle } from "./ssf-parts.ts"

const MAX_BDA_BACKLIGHT_SIZE = 180
const UNIFIED_MIX_STEP_MS = 40
const MAX_MIX_DURATION_MS = 4000
const integer = (field: number, value: number) => encodedField(field, 0, encodeVarint(value))
const text = (field: number, value: string) => encodedField(field, 2, new TextEncoder().encode(value))
const message = (field: number, bytes: Uint8Array) => encodedField(field, 2, bytes)
const mapEntry = (key: string, bytes: Uint8Array) => join([text(1, key), message(2, bytes)])

type AspectBucket = "nine" | "qwerty" | "shared" | "land"
const BUCKET_SIZES: Record<AspectBucket, { width: number; height: number }> = {
  nine: { width: 180, height: 116 },
  qwerty: { width: 112, height: 148 },
  shared: { width: 150, height: 136 },
  land: { width: 180, height: 116 },
}

const panelPriority = (name: string) => name === "py_9" ? 0 : name === "py_26" ? 1 : 2

/** Classifies every BDA target's aspect bucket from the panels it appears in. */
function targetAspectBuckets(
  appearance: ReturnType<typeof decodeBdaAppearanceUncached>,
  orientation: "port" | "land",
): (target: string) => AspectBucket {
  if (orientation === "land") return () => "land"
  const flags = new Map<string, number>()
  for (const [panelName, panel] of appearance.panels) {
    const boardKind = ssfBacklightBoardKind(panelName)
    const bit = boardKind === "9key" ? 1 : boardKind === "26key" ? 2 : 0
    if (!bit) continue
    for (const keyName of panel.keys.keys()) {
      const action = bdaKeyAction(keyName)
      const canonical = bdaPanelKeyName(action) ?? keyName
      const target = panel.keys.has(canonical) ? canonical : keyName
      flags.set(target, (flags.get(target) ?? 0) | bit)
    }
  }
  return (target) => {
    const mask = flags.get(target) ?? 3
    return mask === 1 ? "nine" : mask === 2 ? "qwerty" : "shared"
  }
}

/** Average alpha (0..1) of the theme's main keycap centers, used to match Sogou's frosted veil over backlight. */
function themeKeycapAlpha(pkg: SsfPackage, theme: SsfTheme): number {
  const skin = pkg.skin(theme)
  const samples: number[] = []
  const seen = new Set<string>()
  const sections = ["Key_ABC", "Key_JKL", "Key_DEF", "Key_Q", "Key_W", "Key_E"]
  for (const section of sections) {
    const bgSection = firstValue(skin.get(section, "BG_IMAGES")) ?? firstValue(skin.get("Key_Normal", "BG_IMAGES"))
    const file = bgSection ? firstValue(skin.get(bgSection, "NORMAL")) ?? firstValue(skin.get(bgSection, "PRESSED")) : undefined
    const path = file ? pkg.path(theme, file) : undefined
    if (!path || seen.has(path)) continue
    seen.add(path)
    const raw = pkg.files.get(path)
    if (!raw || !isPng(raw)) continue
    try {
      const img = decodePng(raw)
      const x0 = Math.floor(img.width * 0.25), x1 = Math.max(x0 + 1, Math.ceil(img.width * 0.75))
      const y0 = Math.floor(img.height * 0.25), y1 = Math.max(y0 + 1, Math.ceil(img.height * 0.75))
      let sum = 0, count = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          sum += img.data[(y * img.width + x) * 4 + 3]
          count++
        }
      }
      if (count > 0) samples.push(sum / (count * 255))
    } catch { /* ignore unreadable keycap */ }
  }
  if (!samples.length) return 0
  return samples.reduce((a, b) => a + b, 0) / samples.length
}

/**
 * Fits a Sogou backlight frame into `targetSize` while preserving its circle aspect ratio,
 * attenuating alpha to simulate shining through translucent keycaps, and feathering edges
 * so `scope=1` rendering on Baidu Android stays soft without harsh rectangular borders.
 */
function prepareBacklightImage(decoded: RgbaImage, targetSize: { width: number; height: number }, gain: number): RgbaImage {
  if (Math.max(decoded.width, decoded.height) <= 32) {
    if (gain >= 0.999) return decoded
    const data = new Uint8Array(decoded.data)
    for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * gain)
    return { width: decoded.width, height: decoded.height, data }
  }
  const fw = Math.min(MAX_BDA_BACKLIGHT_SIZE, targetSize.width)
  const fh = Math.min(MAX_BDA_BACKLIGHT_SIZE, targetSize.height)
  const fit = Math.min(fw, fh) * 1.05
  const scale = Math.min(1, fit / Math.max(decoded.width, decoded.height))
  const gw = Math.max(1, Math.round(decoded.width * scale))
  const gh = Math.max(1, Math.round(decoded.height * scale))
  const scaled = gw === decoded.width && gh === decoded.height ? decoded : resizeImage(decoded, gw, gh)
  const data = new Uint8Array(fw * fh * 4)
  const ox = Math.floor((fw - gw) / 2)
  const oy = Math.floor((fh - gh) / 2)
  const margin = Math.min(fw, fh) >= 32 ? Math.max(4, Math.round(Math.min(fw, fh) * 0.08)) : 0
  for (let y = 0; y < fh; y++) {
    const sy = y - oy
    if (sy < 0 || sy >= gh) continue
    const fy = margin > 0 ? Math.min(1, y / margin, (fh - 1 - y) / margin) : 1
    for (let x = 0; x < fw; x++) {
      const sx = x - ox
      if (sx < 0 || sx >= gw) continue
      const src = (sy * gw + sx) * 4
      const a = scaled.data[src + 3]
      if (a === 0) continue
      const fx = margin > 0 ? Math.min(1, x / margin, (fw - 1 - x) / margin) : 1
      const dst = (y * fw + x) * 4
      data[dst] = scaled.data[src]
      data[dst + 1] = scaled.data[src + 1]
      data[dst + 2] = scaled.data[src + 2]
      data[dst + 3] = Math.round(a * gain * fx * fy)
    }
  }
  return { width: fw, height: fh, data }
}

function encodeImageSequenceEffect(effectKey: string, frames: readonly { id: string; duration: number }[]): Uint8Array {
  const frameFields = frames.map(({ id, duration }) => {
    const resource = join([integer(1, 0), text(2, id)])
    return message(5, join([message(1, resource), integer(2, Math.max(16, Math.round(duration)))]))
  })
  const body = join([
    integer(1, 1), // repeatCount = 1
    integer(2, 0), // repeatMode = 0
    integer(4, 1), // removeOnFinish = true
    ...frameFields,
    integer(6, 0), // loopForever = false
    integer(7, 0), // startRepeatFrame = 0
  ])
  return message(9, mapEntry(effectKey, body))
}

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

function splitAnimationConfigRoot(bytes: Uint8Array) {
  const targets = new Map<string, Uint8Array>()
  const imageEntries = new Map<string, Uint8Array>()
  const keptRootFields: Uint8Array[] = []
  let hasDesignWidth = false
  for (const field of rawFields(bytes)) {
    if (field.number === 12) hasDesignWidth = true
    if (field.number === 1 && field.bytes) {
      const entry = rawFields(field.bytes)
      const target = rawString(entry.find((item) => item.number === 1))
      const value = entry.find((item) => item.number === 2)?.bytes ?? new Uint8Array()
      if (target) { targets.set(target, value); continue }
    }
    if (field.number === 9 && field.bytes) {
      const key = rawString(rawFields(field.bytes).find((item) => item.number === 1))
      if (key) { imageEntries.set(key, bytes.slice(field.start, field.end)); continue }
    }
    keptRootFields.push(bytes.slice(field.start, field.end))
  }
  return { targets, imageEntries, keptRootFields, hasDesignWidth }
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

    const capAlpha = themeKeycapAlpha(pkg, theme)
    const glowGain = Math.max(0.32, Math.min(1, 1 - capAlpha * 0.8))
    const decodedCache = new Map<string, RgbaImage | null>()
    const decodeFrame = (archivePath: string): RgbaImage | undefined => {
      if (decodedCache.has(archivePath)) return decodedCache.get(archivePath) ?? undefined
      const raw = pkg.files.get(archivePath)
      if (!raw || !isPng(raw)) {
        decodedCache.set(archivePath, null)
        return undefined
      }
      try {
        const img = decodePng(raw)
        decodedCache.set(archivePath, img)
        return img
      } catch {
        decodedCache.set(archivePath, null)
        return undefined
      }
    }

    const storedPngs = new Map<string, string>()
    let nextResource = 1
    let nextPlaceholder = 1
    const storePngBytes = (bytes: Uint8Array, prefix: "ssf_bg" | "ssf_video_ph" = "ssf_bg"): string => {
      const hash = `${prefix}:${fingerprint(bytes)}`
      const existing = storedPngs.get(hash)
      if (existing) return existing
      let id: string
      // Baidu BDA `Resource { type: 0 (PNG) }` requires extensionless `resourceID` matching `res/<id>.png`.
      do { id = `${prefix}_${prefix === "ssf_bg" ? nextResource++ : nextPlaceholder++}` } while (bda.getBytes(`${theme}/skin/res/${id}.png`))
      bda.setBytes(`${theme}/skin/res/${id}.png`, bytes)
      storedPngs.set(hash, id)
      return id
    }

    const storePlaceholder = (archivePath: string): string | undefined => {
      const decoded = decodeFrame(archivePath)
      if (!decoded) return undefined
      const scale = Math.min(1, MAX_BDA_BACKLIGHT_SIZE / Math.max(decoded.width, decoded.height))
      const out = scale < 1
        ? encodePng(resizeImage(decoded, Math.max(1, Math.round(decoded.width * scale)), Math.max(1, Math.round(decoded.height * scale))))
        : pkg.files.get(archivePath)!
      return storePngBytes(out, "ssf_video_ph")
    }

    // Exclude clips whose PNG frames cannot be decoded before voting/priority resolution so a corrupt
    // py_9 frame never blocks a valid py_26 fallback.
    const clipBySection = new Map(activeClips.filter((clip) => clip.framePaths.some((path) => Boolean(decodeFrame(path)))).map((clip) => [clip.section, clip]))
    const encodedClips = new Map<string, { effectKey: string; entryBytes: Uint8Array } | null>()
    const encodeClip = (section: string, bucket: AspectBucket): { effectKey: string; entryBytes: Uint8Array } | undefined => {
      const cacheKey = `${section}|${bucket}`
      if (encodedClips.has(cacheKey)) return encodedClips.get(cacheKey) ?? undefined
      const clip = clipBySection.get(section)
      if (!clip) {
        encodedClips.set(cacheKey, null)
        return undefined
      }
      const frames: { id: string; duration: number }[] = []
      const targetSize = BUCKET_SIZES[bucket]
      for (const path of clip.framePaths) {
        const decoded = decodeFrame(path)
        if (!decoded) continue
        const id = storePngBytes(encodePng(prepareBacklightImage(decoded, targetSize, glowGain)))
        frames.push({ id, duration: clip.timeDelay })
      }
      if (!frames.length) {
        encodedClips.set(cacheKey, null)
        return undefined
      }
      const suffix = bucket === "shared" ? "" : `_${bucket}`
      const effectKey = `ssf_bg_${clip.section}${suffix}`
      const entry = { effectKey, entryBytes: encodeImageSequenceEffect(effectKey, frames) }
      encodedClips.set(cacheKey, entry)
      return entry
    }

    let encodedVideo: { effectKey: string; entryBytes: Uint8Array } | undefined
    if (videoBytes && videoConfig?.resolvedPath) {
      const ext = videoConfig.resolvedPath.match(/\.[^.]+$/)?.[0]?.toLowerCase() || ".mp4"
      let videoResId = `ssf_video_bg${ext}`
      let suffix = 1
      while (bda.getBytes(`${theme}/skin/res/${videoResId}`)) videoResId = `ssf_video_bg_${++suffix}${ext}`
      bda.setBytes(`${theme}/skin/res/${videoResId}`, videoBytes)
      const placeholderId = videoConfig.keyboardBgPath ? storePlaceholder(videoConfig.keyboardBgPath) : undefined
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
    if (!clipBySection.size && !encodedVideo) continue

    for (const orientation of ["port", "land"] as const) {
      const appearancePath = `${theme}/skin/${orientation}/appearanceConfig`
      const appearanceBytes = bda.getBytes(appearancePath)
      if (!appearanceBytes) continue
      const appearance = decodeBdaAppearanceUncached(appearanceBytes)
      const bucketOf = targetAspectBuckets(appearance, orientation)

      // Map BDA key targets (`KEY_Q`, `KEY_B`, ...) to their backlight clip with py_9 priority,
      // and tally semantic class votes (`MAIN_KEY` / `FUNCTION_KEY`) for real Baidu Android clients.
      const targetClips = new Map<string, string>()
      const mainVotes = new Map<string, number>()
      const functionVotes = new Map<string, number>()
      const seenBoardCodes = new Set<string>()
      let mainNoopCount = 0
      let functionNoopCount = 0
      if (config && clipBySection.size) {
        const panels = [...appearance.panels.entries()].sort(([a], [b]) => panelPriority(a) - panelPriority(b))
        for (const [panelName, panel] of panels) {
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
            if (!clipSection || !clipBySection.has(clipSection)) {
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
      const { targets: existingTargets, imageEntries: existingImages, keptRootFields, hasDesignWidth } =
        splitAnimationConfigRoot(bda.getBytes(animPath) ?? new Uint8Array())

      const usedEffects = new Map<string, Uint8Array>()
      for (const [target, clipSection] of targetClips) {
        const effect = encodeClip(clipSection, bucketOf(target))
        if (!effect) continue
        usedEffects.set(effect.effectKey, effect.entryBytes)
        // scope=1 (background), complexKind=1 (image sequence), event=1 (press)
        const binding = message(1, join([integer(1, 1), integer(3, 1), text(4, effect.effectKey), integer(5, 1)]))
        const prior = existingTargets.get(target)
        existingTargets.set(target, prior ? join([prior, binding]) : binding)
      }
      if (encodedVideo) {
        for (const panelName of videoPanels) {
          // scope=1 (background), complexKind=4 (video), event=3 (show)
          const binding = message(1, join([integer(1, 1), integer(3, 4), text(4, encodedVideo.effectKey), integer(5, 3)]))
          const prior = existingTargets.get(panelName)
          existingTargets.set(panelName, prior ? join([prior, binding]) : binding)
        }
        wroteVideo = true
      }

      const outParts: Uint8Array[] = [
        ...(!hasDesignWidth ? [integer(12, appearance.designWidth ?? 1080)] : []),
        ...keptRootFields,
        ...[...existingImages.entries()].filter(([key]) => !usedEffects.has(key)).map(([, bytes]) => bytes),
        ...usedEffects.values(),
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

type TimedFrame = { image: RgbaImage; delayMs: number }

function sampleTimedFrame(frames: readonly TimedFrame[], atMs: number): RgbaImage | undefined {
  let cursor = 0
  for (const frame of frames) {
    const duration = Math.max(16, Math.round(frame.delayMs))
    if (atMs >= cursor && atMs < cursor + duration) return frame.image
    cursor += duration
  }
  return undefined
}

function timedDuration(frames: readonly TimedFrame[]): number {
  return frames.reduce((sum, frame) => sum + Math.max(16, Math.round(frame.delayMs)), 0)
}

/** Finds and optionally replaces a target's `field=1, scope=1, complex=1 (image)` binding for `event`. */
function patchScope1ImageBinding(
  targetBytes: Uint8Array | undefined,
  event: number,
  replaceWith?: (existingKey: string) => string | undefined,
): { existingKey?: string; bytes: Uint8Array } {
  if (!targetBytes?.length) return { bytes: new Uint8Array() }
  let existingKey: string | undefined
  const out: Uint8Array[] = []
  for (const field of rawFields(targetBytes)) {
    const original = targetBytes.slice(field.start, field.end)
    if (field.number === 1 && field.bytes) {
      const item = rawFields(field.bytes)
      const scope = item.find((f) => f.number === 1)?.varint ?? 0
      const complex = item.find((f) => f.number === 3)?.varint
      const itemEvent = item.find((f) => f.number === 5)?.varint ?? 0
      if (scope === 1 && complex === 1 && itemEvent === event && existingKey === undefined) {
        const key = rawString(item.find((f) => f.number === 4))
        if (key) {
          existingKey = key
          const nextKey = replaceWith?.(key)
          if (nextKey) {
            out.push(message(1, join([integer(1, 1), integer(3, 1), text(4, nextKey), integer(5, event)])))
            continue
          }
        }
      }
    }
    out.push(original)
  }
  return { existingKey, bytes: join(out) }
}

/**
 * Converts animated SSF key decorations (`.webp`/`.gif` in `anim.ini`) into native BDA 8-bit RGBA
 * `ImageAnimation` sequences bound on key background (`field=1, scope=1`), compositing with any
 * existing `op.ini` backlight sequence on the same `(target, event)` so both glow and decoration
 * play reliably on real Baidu Android without replacing keycaps or labels.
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
    let nextDeco = 1
    let nextMix = 1
    const storePng = (bytes: Uint8Array, prefix: "ssf_deco" | "ssf_mix"): string => {
      const hash = fingerprint(bytes)
      const existing = storedPngs.get(hash)
      if (existing) return existing
      let id: string
      do { id = `${prefix}_${prefix === "ssf_deco" ? nextDeco++ : nextMix++}` } while (bda.getBytes(`${theme}/skin/res/${id}.png`))
      bda.setBytes(`${theme}/skin/res/${id}.png`, bytes)
      storedPngs.set(hash, id)
      return id
    }

    type SampledDecoration = { effectKey: string; frames: TimedFrame[]; entryBytes?: Uint8Array }
    const sampledDecorations = new Map<string, SampledDecoration | null>()
    const sampleDecoration = (
      style: string,
      binding: SsfKeyBinding,
      panelName: string,
      action: string,
      release: boolean,
      bucket: AspectBucket,
    ): SampledDecoration | undefined => {
      const cacheKey = `${style}|${release ? "up" : "down"}|${bucket}`
      if (sampledDecorations.has(cacheKey)) return sampledDecorations.get(cacheKey) ?? undefined
      const keySize = BUCKET_SIZES[bucket]
      const section = "KEY1"
      const effects = scene.effects([{ section, rect: { x: 0, y: 0, ...keySize }, binding, action }], undefined, panelName)
      const duration = release ? effects?.releaseDuration?.(section, 1) : effects?.pressDuration(section, 1)
      const render = release ? effects?.release : effects?.press
      const frames = duration && render
        ? ssfDecorationFrames(keySize, duration, (elapsed) => render(section, elapsed, 1).sprites, Math.max(keySize.width, keySize.height))
        : undefined
      if (!frames?.length) {
        sampledDecorations.set(cacheKey, null)
        return undefined
      }
      const suffix = bucket === "shared" ? "" : `_${bucket}`
      const effectKey = `ssf_deco_${style}_${release ? "up" : "down"}${suffix}`
      const sampled: SampledDecoration = { effectKey, frames }
      sampledDecorations.set(cacheKey, sampled)
      return sampled
    }

    const standaloneEntry = (deco: SampledDecoration): Uint8Array => {
      if (!deco.entryBytes) {
        const encoded = deco.frames.map(({ image, delayMs }) => ({ id: storePng(encodePng(image), "ssf_deco"), duration: delayMs }))
        deco.entryBytes = encodeImageSequenceEffect(deco.effectKey, encoded)
      }
      return deco.entryBytes
    }

    const decodedSequences = new Map<string, TimedFrame[] | null>()
    const decodeExistingSequence = (orientation: "port" | "land", sequence: BdaAnimationSequence): TimedFrame[] | undefined => {
      const seqKey = `${orientation}|${sequence.name}`
      if (decodedSequences.has(seqKey)) return decodedSequences.get(seqKey) ?? undefined
      const frames: TimedFrame[] = []
      for (const frame of sequence.frames) {
        if (!frame.resourceID) continue
        const raw = bda.getBytes(`${theme}/skin/res/${frame.resourceID}.png`)
        if (!raw || !isPng(raw)) continue
        try {
          frames.push({ image: decodePng(raw), delayMs: Math.max(16, frame.duration ?? 33) })
        } catch { /* ignore unreadable frame */ }
      }
      const result = frames.length ? frames : null
      decodedSequences.set(seqKey, result)
      return result ?? undefined
    }

    const mixedEffects = new Map<string, { effectKey: string; entryBytes: Uint8Array }>()
    const mixWithBacklight = (
      orientation: "port" | "land",
      bgSeq: BdaAnimationSequence,
      deco: SampledDecoration,
    ): { effectKey: string; entryBytes: Uint8Array } | undefined => {
      const cacheKey = `${orientation}|${bgSeq.name}|${deco.effectKey}`
      const cached = mixedEffects.get(cacheKey)
      if (cached) return cached
      const bgFrames = decodeExistingSequence(orientation, bgSeq)
      if (!bgFrames?.length) return undefined
      const total = Math.min(MAX_MIX_DURATION_MS, Math.max(timedDuration(bgFrames), timedDuration(deco.frames)))
      if (total <= 0) return undefined
      const fw = deco.frames[0].image.width
      const fh = deco.frames[0].image.height
      const resizedBg = new WeakMap<RgbaImage, RgbaImage>()
      const fitBg = (img: RgbaImage): RgbaImage => {
        if (img.width === fw && img.height === fh) return img
        let fit = resizedBg.get(img)
        if (!fit) resizedBg.set(img, fit = resizeImage(img, fw, fh))
        return fit
      }
      const encodedFrames: { id: string; duration: number }[] = []
      const count = Math.ceil(total / UNIFIED_MIX_STEP_MS)
      for (let i = 0; i < count; i++) {
        const at = i * UNIFIED_MIX_STEP_MS
        const delayMs = Math.min(UNIFIED_MIX_STEP_MS, total - at)
        const bg = sampleTimedFrame(bgFrames, at)
        const top = sampleTimedFrame(deco.frames, at)
        const combined = bg && top ? compositeImage(fitBg(bg), top) : bg ? fitBg(bg) : top
        if (!combined) continue
        encodedFrames.push({ id: storePng(encodePng(combined), "ssf_mix"), duration: delayMs })
      }
      if (!encodedFrames.length) return undefined
      const effectKey = `ssf_mix_${bgSeq.name}_${deco.effectKey}`
      const entry = { effectKey, entryBytes: encodeImageSequenceEffect(effectKey, encodedFrames) }
      mixedEffects.set(cacheKey, entry)
      return entry
    }

    const touchedTheme = { wrote: false }
    for (const orientation of ["port", "land"] as const) {
      const appearancePath = `${theme}/skin/${orientation}/appearanceConfig`
      const appearanceBytes = bda.getBytes(appearancePath)
      if (!appearanceBytes) continue
      const appearance = decodeBdaAppearanceUncached(appearanceBytes)
      const bucketOf = targetAspectBuckets(appearance, orientation)
      const targetEffects = new Map<string, Map<number, SampledDecoration>>()
      const seenPanelKeys = new Set<string>()
      const votes: Record<1 | 2, { main: Map<string, number>; fn: Map<string, number>; mainNoop: number; fnNoop: number; order: string[] }> = {
        1: { main: new Map(), fn: new Map(), mainNoop: 0, fnNoop: 0, order: [] },
        2: { main: new Map(), fn: new Map(), mainNoop: 0, fnNoop: 0, order: [] },
      }
      const styleSampleForSemantic = new Map<string, { style: string; binding: SsfKeyBinding; panelName: string; action: string; release: boolean }>()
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
              ? sampleDecoration(style, binding, panelName, action, release, bucketOf(target))
              : undefined
            const tally = votes[event]
            if (!found) {
              if (!counted) {
                if (isMain) tally.mainNoop++
                else if (isFn) tally.fnNoop++
              }
              continue
            }
            const styleKey = `${style}|${release ? "up" : "down"}`
            if (!styleSampleForSemantic.has(styleKey)) styleSampleForSemantic.set(styleKey, { style: style!, binding, panelName, action, release })
            if (!tally.order.includes(styleKey)) tally.order.push(styleKey)
            if (!counted) {
              if (isMain) tally.main.set(styleKey, (tally.main.get(styleKey) ?? 0) + 1)
              else if (isFn) tally.fn.set(styleKey, (tally.fn.get(styleKey) ?? 0) + 1)
            }
            let byEvent = targetEffects.get(target)
            if (!byEvent) targetEffects.set(target, byEvent = new Map())
            if (!byEvent.has(event)) byEvent.set(event, found)
          }
        }
      }
      for (const event of [1, 2] as const) {
        const tally = votes[event]
        const semanticBucket: AspectBucket = orientation === "land" ? "land" : "shared"
        const pickSemantic = (bucket: Map<string, number>, noop: number) => {
          const total = [...bucket.values()].reduce((sum, count) => sum + count, 0)
          const winner = total > 0 && total >= noop ? topVotedClip(bucket, tally.order) : undefined
          const spec = winner ? styleSampleForSemantic.get(winner) : undefined
          return spec ? sampleDecoration(spec.style, spec.binding, spec.panelName, spec.action, spec.release, semanticBucket) : undefined
        }
        const mainDeco = pickSemantic(tally.main, tally.mainNoop)
        if (mainDeco) {
          let byEvent = targetEffects.get("MAIN_KEY")
          if (!byEvent) targetEffects.set("MAIN_KEY", byEvent = new Map())
          byEvent.set(event, mainDeco)
        }
        const fnDeco = pickSemantic(tally.fn, tally.fnNoop)
        if (fnDeco) {
          let byEvent = targetEffects.get("FUNCTION_KEY")
          if (!byEvent) targetEffects.set("FUNCTION_KEY", byEvent = new Map())
          byEvent.set(event, fnDeco)
        }
      }
      if (!targetEffects.size) continue

      const animConfigPath = `${theme}/skin/${orientation}/animationConfig`
      const existingBytes = bda.getBytes(animConfigPath) ?? new Uint8Array()
      const existingAnim = existingBytes.length ? decodeBdaAnimation(existingBytes) : undefined
      const { targets: existingTargets, imageEntries: existingImageEntries, keptRootFields, hasDesignWidth } =
        splitAnimationConfigRoot(existingBytes)

      const addedEffects = new Map<string, Uint8Array>()
      for (const [target, byEvent] of targetEffects) {
        let targetBytes = existingTargets.get(target) ?? new Uint8Array()
        for (const [event, deco] of byEvent) {
          const probe = patchScope1ImageBinding(targetBytes, event)
          const existingSeq = probe.existingKey ? existingAnim?.sequences.get(probe.existingKey) : undefined
          const mixed = existingSeq ? mixWithBacklight(orientation, existingSeq, deco) : undefined
          if (mixed) {
            addedEffects.set(mixed.effectKey, mixed.entryBytes)
            targetBytes = patchScope1ImageBinding(targetBytes, event, () => mixed.effectKey).bytes
          } else {
            addedEffects.set(deco.effectKey, standaloneEntry(deco))
            // field=1, scope=1 (background), complexKind=1 (image sequence), event=press/release
            const binding = message(1, join([integer(1, 1), integer(3, 1), text(4, deco.effectKey), integer(5, event)]))
            targetBytes = targetBytes.length ? join([targetBytes, binding]) : binding
          }
        }
        existingTargets.set(target, targetBytes)
      }

      // Drop unreferenced prior ImageAnimation entries (e.g. raw `ssf_bg_*` replaced by `ssf_mix_*`).
      const referencedImages = new Set<string>()
      for (const entryBytes of existingTargets.values()) {
        for (const field of rawFields(entryBytes)) {
          if ((field.number !== 1 && field.number !== 2) || !field.bytes) continue
          const item = rawFields(field.bytes)
          if (field.number === 1 && item.find((f) => f.number === 3)?.varint === 1) {
            const key = rawString(item.find((f) => f.number === 4))
            if (key) referencedImages.add(key)
          } else if (field.number === 2 && item.find((f) => f.number === 2)?.varint === 1) {
            const key = rawString(item.find((f) => f.number === 3))
            if (key) referencedImages.add(key)
          }
        }
      }
      const imageEffectBytes: Uint8Array[] = []
      for (const [key, bytes] of existingImageEntries) {
        if (referencedImages.has(key) && !addedEffects.has(key)) imageEffectBytes.push(bytes)
      }
      for (const [key, bytes] of addedEffects) {
        if (referencedImages.has(key)) imageEffectBytes.push(bytes)
      }

      const outParts: Uint8Array[] = [
        ...(!hasDesignWidth ? [integer(12, appearance.designWidth ?? 1080)] : []),
        ...keptRootFields,
        ...imageEffectBytes,
        ...[...existingTargets].map(([target, entryValue]) => message(1, mapEntry(target, entryValue))),
      ]
      bda.setBytes(animConfigPath, join(outParts))
      wrote = true
      touchedTheme.wrote = true
    }

    if (touchedTheme.wrote) {
      // Remove orphaned `ssf_bg_*.png` resources superseded by merged `ssf_mix_*.png` frames,
      // while preserving any resource still referenced by image, video, emitter, frame or lottie effects.
      const usedResources = new Set<string>()
      for (const orientation of ["port", "land"] as const) {
        const bytes = bda.getBytes(`${theme}/skin/${orientation}/animationConfig`)
        if (!bytes?.length) continue
        for (const effect of decodeBdaAnimation(bytes).effects.values()) {
          if (effect.kind === "image") effect.sequence.frames.forEach((f) => { if (f.resourceID) usedResources.add(f.resourceID) })
          else if (effect.kind === "emitter") effect.resources.forEach((r) => { if (r.resourceID) usedResources.add(r.resourceID) })
          else if (effect.kind === "frame" || effect.kind === "lottie" || effect.kind === "video") {
            if (effect.resource?.resourceID) usedResources.add(effect.resource.resourceID)
            if (effect.placeholder?.resourceID) usedResources.add(effect.placeholder.resourceID)
          }
        }
      }
      const prefix = `${theme}/skin/res/`
      for (const path of bda.names()) {
        if (!path.startsWith(prefix)) continue
        const match = path.slice(prefix.length).match(/^(ssf_bg_\d+)\.png$/)
        if (match && !usedResources.has(match[1])) bda.delete(path)
      }
    }
  }
  if (wrote) {
    warnings.push("按键动态装饰已转为 BDA 原生图片序列动效，过大的装饰会缩放到按键内")
  }
  return wrote
}
