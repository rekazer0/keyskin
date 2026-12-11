// A Sogou skin's key animations and popups, read from its own anim.ini and phoneSkin.ini with the
// semantics of the Sogou app (com.sogou.theme.data.animation in the APK):
// - a key plays the `Anim_Style_*` its section names with ANIM_STYLE, else `Anim_Style_Key`;
//   BG_ANIM / FG_ANIM animate its background / foreground, DECO_ANIM throws decorations
//   (DECO_ANIM_NUMBER of them at random, -1 all); each names an `Animation_*` whose DOWN_ANIM_OBJ
//   objects play on press, an object without IMG animating the key layer itself;
// - an animation (`ANIM`) is a set (ANIM_SET, PLAY_METHOD 0 together / 1 in turn) or one ObjectAnimator:
//   TYPE 1 moves (VELOCITY / ACCELERATION from START_VALUE, else two KEYFRAME tracks), 2 scales, 3 rotates,
//   4 fades (0–255), with DURATION, START_DELAY, INTERPOLATOR, REPEAT_COUNT (extra plays, -1 forever) and
//   REPEAT_MODE (2 reverses); values up to 1 are shares of the keyboard;
// - a decoration's size is RATE_KEY_W/H of the key (keeping the image's ratio) or RATE_W/H of the
//   keyboard, else the image's own; it sits at POS_X/POS_Y, or with POS_ANCHOR at NEW_POS_X/Y from that
//   anchor of the key (ranges pick at random; shares of the key with RELATETO 1, else of the keyboard);
// - only a long press shows the character bar; tapping keeps the key's press animation and decorations.

import { skinImageBitmap, type Visual } from "../atlas.ts"
import { IniDocument } from "../ini.ts"
import { androidInterpolation, animatedImageMimeType, decodeFrames, frameAt, motionAt, seededShare, trackEnd, type Frame, type KeyMotion, type Pair, type SceneEffects, type SceneSprite, type Track } from "../native-motion.ts"
import type { NativeScene, SceneKey, SceneLayer } from "../native-scene.ts"
import { parseRect, type Rect } from "../preview-items.ts"
import { legacyHintCandidates, legacyHintSelectedIndex } from "../preview-hints.ts"
import { argbColor } from "../native-scene.ts"
import { parseSsfBacklight, parseSsfBacklightClip, parseSsfVideoBackground, SSF_BACKLIGHT_FRAME_SCALE, ssfBacklightBoardKind, ssfBacklightKeyCode, type SsfBacklightClip, type SsfBacklightThemeConfig } from "./ssf-backlight.ts"
import { ssfKeyActions, ssfKeyBinding, ssfQwerty, type SsfKeyBinding } from "./ssf-keymap.ts"
import { firstValue, ssfAnimStyle } from "./ssf-parts.ts"
import { ssfColor } from "./ssf-package.ts"
import type { SsfStyles } from "./ssf-scene.ts"

type Size = { width: number; height: number }
type Part = { image?: Visual; frames?: Frame[]; object: string; tracks: Track[] }
type MotionStyles = Pick<SsfStyles, "sogouWidth" | "skin" | "keys" | "file"> & Partial<Pick<SsfStyles, "pkg" | "theme">>
type LoadedBacklightClip = { clip: SsfBacklightClip; visuals: Visual[] }
type VideoBgAsset = { bytes: Uint8Array; mime: string }

function backlightFrame({ clip, visuals }: LoadedBacklightClip, elapsed: number, key: Rect, unit: number): SceneSprite[] {
  if (elapsed < 0) return []
  const visual = visuals[Math.floor(elapsed / clip.timeDelay)]
  if (!visual?.source) return []
  const [, , w, h] = visual.source
  const width = w * SSF_BACKLIGHT_FRAME_SCALE * unit
  const height = h * SSF_BACKLIGHT_FRAME_SCALE * unit
  return [{
    visual,
    rect: { x: key.x + (key.width - width) / 2, y: key.y + (key.height - height) / 2, width, height },
    underlay: true,
  }]
}

const videoElements = new Map<Uint8Array, { video: HTMLVideoElement; url: string }>()

export function releaseSsfBackgroundVideos(): void {
  for (const { video, url } of videoElements.values()) {
    video.pause()
    video.removeAttribute("src")
    video.load()
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url)
  }
  videoElements.clear()
}

function ssfBackgroundVideo(asset: VideoBgAsset): HTMLVideoElement | undefined {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return undefined
  let entry = videoElements.get(asset.bytes)
  if (!entry) {
    const video = document.createElement("video")
    video.muted = true
    video.loop = true
    video.playsInline = true
    video.preload = "auto"
    const copy = new Uint8Array(asset.bytes.byteLength)
    copy.set(asset.bytes)
    const url = URL.createObjectURL(new Blob([copy], { type: asset.mime }))
    video.src = url
    entry = { video, url }
    videoElements.set(asset.bytes, entry)
  }
  if (entry.video.paused && entry.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    void entry.video.play().catch(() => {})
  }
  return entry.video
}

// AnimationTarget's anchors, as shares of the target: 0 (and none) the centre, 1–4 the left, top,
// right and bottom middles, 5–8 the corners.
const ANCHORS: Record<number, Pair> = { 1: [0, 0.5], 2: [0.5, 0], 3: [1, 0.5], 4: [0.5, 1], 5: [0, 0], 6: [1, 0], 7: [0, 1], 8: [1, 1] }

function numbers(value: string | undefined): number[] {
  return (value ?? "").split(",").map((part) => Number(part.trim())).filter(Number.isFinite)
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)
}

/** A value of a POS / NEW_POS range, picked by `share`; up to 1 it is a share of `reference`. */
function ranged(range: number[], share: number, reference: number, unit: number): number {
  if (!range.length) return 0
  const [low, high] = range.length === 2 ? [Math.min(...range), Math.max(...range)] : [range[0], range[0]]
  const value = low + (high - low) * share
  return Math.abs(value) <= 1 ? value * reference : value * unit
}

export class SsfMotion {
  private readonly anim: IniDocument
  private readonly styles: MotionStyles
  private readonly images = new Map<string, Visual>()
  private readonly animatedImages = new Map<string, Frame[]>()
  private readonly backlight?: SsfBacklightThemeConfig
  private readonly backlightClips = new Map<string, LoadedBacklightClip>()
  private readonly videoBg?: VideoBgAsset
  /** Layout units per Sogou pixel, and the keyboard the shares refer to. */
  private readonly unit: number
  private readonly board: Size
  private readonly pixelUnit: number

  private constructor(anim: IniDocument, styles: MotionStyles, board: Size, screenWidth: number, backlight?: SsfBacklightThemeConfig, videoBg?: VideoBgAsset) {
    this.anim = anim
    this.styles = styles
    this.board = board
    this.unit = board.width / styles.sogouWidth
    this.pixelUnit = board.width / screenWidth
    this.backlight = backlight
    this.videoBg = videoBg
  }

  /** The theme's anim.ini, op.ini backlight frames, and video background decoded; none when none exist. */
  static async load(styles: SsfStyles, board: Size, document?: IniDocument, screenWidth = board.width, opDocument?: IniDocument): Promise<SsfMotion | undefined> {
    const path = styles.pkg.path(styles.theme, "anim.ini")
    const backlight = parseSsfBacklight(styles.pkg, styles.theme, opDocument)
    const videoConfig = parseSsfVideoBackground(styles.pkg, styles.theme, opDocument)
    const videoBytes = videoConfig?.resolvedPath ? styles.pkg.files.get(videoConfig.resolvedPath) : undefined
    const videoBg = videoBytes && videoConfig?.resolvedPath
      ? { bytes: videoBytes, mime: /\.webm$/i.test(videoConfig.resolvedPath) ? "video/webm" : "video/mp4" }
      : undefined
    if (!path && !document && !backlight && !videoBg) return
    const animDoc = document ?? (path ? styles.pkg.ini(path) : IniDocument.parse(""))
    return SsfMotion.fromDocument(styles, board, animDoc, screenWidth, backlight, videoBg)
  }

  /** Reuse the SSF renderer for animated decorations when exporting to a key-sized Baidu clip. */
  static async animatedExport(pkg: NonNullable<MotionStyles["pkg"]>, theme: NonNullable<MotionStyles["theme"]>): Promise<((board: Size) => SsfMotion) | undefined> {
    const path = pkg.path(theme, "anim.ini")
    if (!path || typeof createImageBitmap !== "function") return
    const document = pkg.ini(path)
    if (!document.entries().some(({ key, value }) => key === "IMG" && /\.(?:webp|gif)$/i.test(firstValue(value) ?? ""))) return
    const styles = { sogouWidth: Number(pkg.resolution), skin: pkg.skin(theme), keys: pkg.keys(theme), pkg, theme, file: async () => undefined }
    const backlight = parseSsfBacklight(pkg, theme)
    const source = await SsfMotion.fromDocument(styles, { width: styles.sogouWidth, height: 0 }, document, styles.sogouWidth, backlight)
    if (!source.animatedImages.size) return
    return (board) => {
      const motion = new SsfMotion(document, styles, board, board.width, backlight)
      for (const [file, frames] of source.animatedImages) {
        motion.animatedImages.set(file, frames)
        motion.images.set(file, frames[0].visual)
      }
      for (const [section, clip] of source.backlightClips) motion.backlightClips.set(section, clip)
      return motion
    }
  }

  /** Builds a standalone preview `SceneEffects` for a single `op.ini` backlight clip over a sample key. */
  static async loadBacklightPreview(styles: SsfStyles, board: Size, clipSection: string, opDocument?: IniDocument): Promise<((key: { section: string; rect: Rect }) => SceneEffects) | undefined> {
    const op = opDocument ?? (styles.pkg.files.has("op.ini") ? styles.pkg.ini("op.ini") : undefined)
    if (!op || !op.hasSection(clipSection)) return
    const backlight = parseSsfBacklight(styles.pkg, styles.theme, op)
    const clip = backlight?.clips.get(clipSection) ?? { ...parseSsfBacklightClip(op, clipSection, styles.pkg, styles.theme), noop: false }
    const visuals = await SsfMotion.decodeBacklightFrames(styles, clip)
    if (!visuals.length) return
    const unit = board.width / styles.sogouWidth
    const duration = visuals.length * clip.timeDelay
    return (key) => ({
      pressDuration: (section) => section === key.section ? duration : 0,
      press: (section, elapsed): KeyMotion => ({
        fore: [], sprites: section === key.section ? backlightFrame({ clip, visuals }, elapsed, key.rect, unit) : [],
      }),
    })
  }

  private static async decodeBacklightFrames(styles: MotionStyles, clip: SsfBacklightClip, cache?: Map<string, Promise<Visual | undefined>>): Promise<Visual[]> {
    if (clip.noop || !clip.framePaths.length || !styles.pkg) return []
    const load = (path: string): Promise<Visual | undefined> => {
      if (cache?.has(path)) return cache.get(path)!
      const promise = (async () => {
        const bytes = styles.pkg!.files.get(path)
        const bitmap = bytes && await skinImageBitmap(bytes)
        return bitmap ? { image: bitmap, source: [0, 0, bitmap.width, bitmap.height] as [number, number, number, number] } : undefined
      })()
      cache?.set(path, promise)
      return promise
    }
    const decoded = await Promise.all(clip.framePaths.map(load))
    return decoded.filter((visual): visual is Visual => Boolean(visual))
  }

  /** 原生预览与独立选择窗口共用解析，只需文档和已解析的图片。 */
  static async fromDocument(styles: MotionStyles, board: Size, document: IniDocument, screenWidth: number, backlight?: SsfBacklightThemeConfig, videoBg?: VideoBgAsset): Promise<SsfMotion> {
    const motion = new SsfMotion(document, styles, board, screenWidth, backlight, videoBg)
    const files = new Set(motion.anim.sections().map((section) => firstValue(motion.anim.get(section, "IMG"))).filter((file): file is string => Boolean(file)))
    await Promise.all([...files].map(async (file) => {
      if (/\.(?:webp|gif)$/i.test(file) && styles.pkg && styles.theme) {
        const bytes = styles.pkg.file(styles.theme, file)
        if (bytes) {
          const frames = await decodeFrames(bytes, animatedImageMimeType(file))
          if (frames.length) {
            motion.animatedImages.set(file, frames)
            motion.images.set(file, frames[0].visual)
            return
          }
        }
      }
      const visual = await styles.file(file)
      if (visual) motion.images.set(file, visual)
    }))
    if (backlight && styles.pkg) {
      const frameCache = new Map<string, Promise<Visual | undefined>>()
      await Promise.all([...backlight.clips.values()].map(async (clip) => {
        const visuals = await SsfMotion.decodeBacklightFrames(styles, clip, frameCache)
        if (visuals.length) motion.backlightClips.set(clip.section, { clip, visuals })
      }))
    }
    return motion
  }

  private value(section: string, key: string): string | undefined {
    return this.anim.get(section, key)?.trim()
  }

  /** The keyframe tracks of KEYFRAME sections: TIME shares of the pass, VALUE, each segment eased by its end's INTERPOLATOR. */
  private keyframes(name: string | undefined, scale: (value: number) => number): ((progress: number) => number) | undefined {
    if (!name) return
    const times = numbers(this.value(name, "TIME"))
    const values = numbers(this.value(name, "VALUE")).map(scale)
    const easings = numbers(this.value(name, "INTERPOLATOR"))
    if (times.length < 2 || values.length !== times.length) return
    return (progress) => {
      if (progress <= times[0]) return values[0]
      for (let index = 1; index < times.length; index++) {
        if (progress > times[index] && index < times.length - 1) continue
        const span = times[index] - times[index - 1]
        const local = span > 0 ? Math.min(1, (progress - times[index - 1]) / span) : 1
        const eased = androidInterpolation(easings[index] ?? 0, local)
        return values[index - 1] + (values[index] - values[index - 1]) * eased
      }
      return values[values.length - 1]
    }
  }

  /** The tracks of an `Anim_*` section, from `start` ms on. */
  private tracks(name: string | undefined, pivot: Pair | undefined, start = 0, depth = 0): Track[] {
    if (!name || depth > 8 || !this.anim.sections().includes(name)) return []
    const delay = start + (Number(this.value(name, "START_DELAY")) || 0)
    const set = list(this.value(name, "ANIM_SET"))
    if (set.length) {
      const sequential = this.value(name, "PLAY_METHOD") === "1"
      let at = delay
      return set.flatMap((child) => {
        const tracks = this.tracks(child, pivot, at, depth + 1)
        if (sequential) at = Math.max(at, ...tracks.map(trackEnd))
        return tracks
      })
    }
    const type = Number(this.value(name, "TYPE"))
    const duration = Number(this.value(name, "DURATION")) || 0
    const repeat = Number(this.value(name, "REPEAT_COUNT"))
    const easing = Number(this.value(name, "INTERPOLATOR")) || 0
    const base = {
      start: delay,
      duration,
      passes: repeat < 0 ? Infinity : 1 + (repeat > 0 ? repeat : 0),
      alternate: this.value(name, "REPEAT_MODE") === "2",
      hold: false,
      ...pivot ? { pivot } : {},
    }
    const frames = list(this.value(name, "KEYFRAME"))
    const eased = (curve: (progress: number) => number) => (progress: number) => curve(androidInterpolation(easing, progress))
    if (type === 1) {
      const velocity = numbers(this.value(name, "VELOCITY"))
      const acceleration = numbers(this.value(name, "ACCELERATION"))
      const origin = numbers(this.value(name, "START_VALUE"))
      if (velocity.length === 2 && acceleration.length === 2) {
        // Sogou's evaluator: start + v·t + a·t²/2, t in seconds of the eased pass.
        const seconds = duration / 1000
        const axis = (index: 0 | 1) => (progress: number) => {
          const time = progress * seconds
          return ((origin[index] ?? 0) + velocity[index] * time + acceleration[index] * time * time / 2) * this.unit
        }
        const [x, y] = [eased(axis(0)), eased(axis(1))]
        return [{ ...base, kind: "translate", value: (progress) => [x(progress), y(progress)] }]
      }
      const [x, y] = [0, 1].map((index) => this.keyframes(frames[index], (value) => Math.abs(value) <= 1 ? value * (index ? this.board.height : this.board.width) : value * this.unit))
      return x && y ? [{ ...base, kind: "translate", value: (progress) => [eased(x)(progress), eased(y)(progress)] }] : []
    }
    if (type === 2) {
      const [x, y] = [this.keyframes(frames[0], (value) => value), this.keyframes(frames[1] ?? frames[0], (value) => value)]
      return x && y ? [{ ...base, kind: "scale", value: (progress) => [eased(x)(progress), eased(y)(progress)] }] : []
    }
    const single = this.keyframes(frames[0], type === 4 ? (value) => value / 255 : (value) => value)
    if (!single || (type !== 3 && type !== 4)) return []
    const curve = eased(single)
    return [{ ...base, kind: type === 3 ? "rotate" : "opacity", value: (progress) => [curve(progress), curve(progress)] }]
  }

  /** The DOWN_ANIM_OBJ or UP_ANIM_OBJ objects of an `Animation_*`; `count` of them at random (-1 all). */
  private parts(animation: string | undefined, seed: number, count = -1, objectKey: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ" = "DOWN_ANIM_OBJ"): Part[] {
    if (!animation) return []
    const pivot = ANCHORS[Number(this.value(animation, "ANCHOR"))] ?? undefined
    let objects = list(this.value(animation, objectKey))
    if (count >= 0 && count < objects.length) {
      objects = objects.map((object, index) => ({ object, order: seededShare(seed, index) })).sort((left, right) => left.order - right.order).slice(0, count).map(({ object }) => object)
    }
    return objects.map((object) => {
      const file = firstValue(this.value(object, "IMG"))
      return {
        object,
        image: file ? this.images.get(file) : undefined,
        frames: file ? this.animatedImages.get(file) : undefined,
        tracks: this.tracks(this.value(object, "ANIM"), pivot),
      }
    })
  }

  /** A decoration's rect over `key`, as the object's size and position fields place it. */
  private placed(part: Part & { image: Visual }, key: Rect, seed: number, salt: number): Rect {
    const [, , imageWidth, imageHeight] = part.image.source!
    const field = (name: string) => Number(this.value(part.object, name)) || 0
    // Unspecified sizes stay in physical pixels in Sogou (AnimationTarget component intrinsic size).
    let [width, height] = [imageWidth * this.pixelUnit, imageHeight * this.pixelUnit]
    const [keyWidth, keyHeight] = [field("RATE_KEY_W"), field("RATE_KEY_H")]
    const [boardWidth, boardHeight] = [field("RATE_W"), field("RATE_H")]
    if (keyWidth > 0 || keyHeight > 0) {
      const box = { width: keyWidth > 0 ? key.width * keyWidth : key.width, height: keyHeight > 0 ? key.height * keyHeight : key.height }
      const fit = Math.min(box.width / imageWidth, box.height / imageHeight)
      ;[width, height] = [imageWidth * fit, imageHeight * fit]
    } else if (boardWidth > 0 && boardHeight > 0) [width, height] = [boardWidth * this.board.width, boardHeight * this.board.height]
    else if (boardWidth > 0) [width, height] = [boardWidth * this.board.width, imageHeight * boardWidth * this.board.width / imageWidth]
    else if (boardHeight > 0) [width, height] = [imageWidth * boardHeight * this.board.height / imageHeight, boardHeight * this.board.height]
    const anchor = this.value(part.object, "POS_ANCHOR")
    const anchored = anchor !== undefined && anchor !== "-1"
    const relate = numbers(this.value(part.object, "RELATETO"))
    const x = ranged(numbers(this.value(part.object, anchored ? "NEW_POS_X" : "POS_X")), seededShare(seed, salt * 2), relate[0] === 1 ? key.width : this.board.width, this.unit)
    const y = ranged(numbers(this.value(part.object, anchored ? "NEW_POS_Y" : "POS_Y")), seededShare(seed, salt * 2 + 1), relate[1] === 1 ? key.height : this.board.height, this.unit)
    const [shareX, shareY] = anchored ? ANCHORS[Number(anchor)] ?? [0.5, 0.5] : [0, 0]
    return { x: key.x + (key.width - width) * shareX + x, y: key.y + (key.height - height) * shareY + y, width, height }
  }

  /** The press animations (anim.ini + op.ini backlight) of a board's `keys`. */
  effects(
    keys: Array<{ section: string; rect: Rect; binding: SsfKeyBinding; action?: string; sourceSection?: string }>,
    override?: { section: string; field?: string },
    layoutName?: string,
  ): SceneEffects | undefined {
    const styleOf = (binding: SsfKeyBinding) => override?.section ?? ssfAnimStyle(this.anim, this.styles.skin, this.styles.keys, binding)
    const animation = (style: string, field: string) => override?.field ? field === override.field ? override.section : undefined : this.value(style, field)
    const bySection = new Map(keys.map((key) => [key.section, key]))
    const boardKind = !override && layoutName ? ssfBacklightBoardKind(layoutName) : undefined
    const backlightMap = boardKind ? this.backlight?.keyMaps[boardKind] : undefined
    const backlightFor = (key: { action?: string; sourceSection?: string } | undefined): LoadedBacklightClip | undefined => {
      if (!key || !backlightMap || !layoutName || !key.action) return undefined
      const code = ssfBacklightKeyCode(layoutName, key.action, key.sourceSection)
      const clipName = code !== undefined ? backlightMap.get(code) : undefined
      return clipName ? this.backlightClips.get(clipName) : undefined
    }
    const partEnd = (part: Part): number => {
      const tracksEnd = Math.max(0, ...part.tracks.map(trackEnd))
      const framesEnd = part.frames && part.frames.length > 1 ? part.frames.reduce((sum, frame) => sum + frame.duration, 0) : 0
      return tracksEnd > 0 ? tracksEnd : framesEnd
    }
    const resolvePhase = (section: string, seed: number, objectKey: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ") => {
      const key = bySection.get(section)
      if (!key) return
      const style = styleOf(key.binding)
      const backlight = objectKey === "DOWN_ANIM_OBJ" ? backlightFor(key) : undefined
      if (!style && !backlight) return
      const deco = override?.field ? -1 : style ? Number(this.value(style, "DECO_ANIM_NUMBER")) : -1
      const readParts = (objKey: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ") => ({
        back: style ? this.parts(animation(style, "BG_ANIM"), seed, -1, objKey) : [],
        fore: style ? this.parts(animation(style, "FG_ANIM"), seed, -1, objKey) : [],
        deco: style ? this.parts(animation(style, "DECO_ANIM"), seed, Number.isFinite(deco) ? deco : -1, objKey) : [],
      })
      let resolved = readParts(objectKey)
      // In standalone override previews of release-only animations, fall back to UP_ANIM_OBJ so the player renders them.
      if (override && objectKey === "DOWN_ANIM_OBJ" && ![...resolved.back, ...resolved.fore, ...resolved.deco].some((part) => partEnd(part) > 0)) {
        const up = readParts("UP_ANIM_OBJ")
        if ([...up.back, ...up.fore, ...up.deco].some((part) => partEnd(part) > 0)) resolved = up
      }
      return { key, backlight, ...resolved }
    }
    const evalMotion = (found: NonNullable<ReturnType<typeof resolvePhase>>, elapsed: number, seed: number): KeyMotion => {
      const own = (parts: Part[]) => motionAt(parts.filter((part) => !part.image).flatMap((part) => part.tracks), elapsed, found.key.rect)
      const sprites = found.backlight ? backlightFrame(found.backlight, elapsed, found.key.rect, this.unit) : []
      sprites.push(...[...found.back, ...found.fore, ...found.deco].flatMap((part, index): SceneSprite[] => {
        const end = partEnd(part)
        if (!part.image || end <= 0 || elapsed < 0 || elapsed >= end) return []
        const visual = part.frames && part.frames.length > 1
          ? (frameAt(part.frames, elapsed, Infinity) ?? part.image)
          : part.image
        const rect = this.placed({ ...part, image: visual }, found.key.rect, seed, index + 1)
        const motion = part.tracks.length ? motionAt(part.tracks, elapsed, rect) : undefined
        const alpha = Number(this.value(part.object, "ALPHA"))
        return [{ visual, rect, overlay: found.deco.includes(part), motion: { ...motion, opacity: motion?.opacity ?? (Number.isFinite(alpha) && this.value(part.object, "ALPHA") ? alpha / 255 : 1) } }]
      }))
      // The backlight can outlive the pressed image; only the key's own animation keeps it down.
      const pressedArtwork = !found.backlight || [...found.back, ...found.fore, ...found.deco].some((part) => partEnd(part) > elapsed)
      return { back: own(found.back), fore: [own(found.fore)], sprites, pressedArtwork }
    }
    const hasKeyEffects = keys.some((key) => styleOf(key.binding) || backlightFor(key))
    const hasVideoBg = Boolean(!override && this.videoBg)
    if (!hasKeyEffects && !hasVideoBg) return
    const hasRelease = !override && keys.some((key) => {
      const found = resolvePhase(key.section, 1, "UP_ANIM_OBJ")
      return Boolean(found && [...found.back, ...found.fore, ...found.deco].some((part) => partEnd(part) > 0))
    })
    const videoBg = !override ? this.videoBg : undefined
    return {
      pressDuration: (section, seed) => {
        const found = resolvePhase(section, seed, "DOWN_ANIM_OBJ")
        if (!found) return 0
        const animDuration = Math.max(0, ...[...found.back, ...found.fore, ...found.deco].map(partEnd))
        const backlightDuration = found.backlight ? found.backlight.visuals.length * found.backlight.clip.timeDelay : 0
        return Math.max(animDuration, backlightDuration)
      },
      press: (section, elapsed, seed): KeyMotion => {
        const found = resolvePhase(section, seed, "DOWN_ANIM_OBJ")
        return found ? evalMotion(found, elapsed, seed) : { fore: [], sprites: [] }
      },
      ...hasRelease ? {
        releaseDuration: (section: string, seed: number) => {
          const found = resolvePhase(section, seed, "UP_ANIM_OBJ")
          return found ? Math.max(0, ...[...found.back, ...found.fore, ...found.deco].map(partEnd)) : 0
        },
        release: (section: string, elapsed: number, seed: number): KeyMotion => {
          const found = resolvePhase(section, seed, "UP_ANIM_OBJ")
          return found ? evalMotion(found, elapsed, seed) : { fore: [], sprites: [] }
        },
      } : {},
      ...videoBg ? {
        panel: (): SceneSprite[] => {
          const rect: Rect = { x: 0, y: 0, width: this.board.width, height: this.board.height }
          const video = ssfBackgroundVideo(videoBg)
          return [{
            rect,
            underlay: true,
            paint: (context, target) => {
              if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return
              const scale = Math.max(target.width / video.videoWidth, target.height / video.videoHeight)
              const drawWidth = video.videoWidth * scale
              const drawHeight = video.videoHeight * scale
              context.save()
              context.beginPath()
              context.rect(target.x, target.y, target.width, target.height)
              context.clip()
              context.drawImage(video, target.x + (target.width - drawWidth) / 2, target.y + (target.height - drawHeight) / 2, drawWidth, drawHeight)
              context.restore()
            },
          }]
        },
      } : {},
    }
  }
}

/** KeyPopupViewLayout: 90px cells, 27px end padding and a 78×117px selected cell at 1080. */
function holdPopup(styles: SsfStyles, key: SceneKey, layout: IniDocument, layoutName: string, qwerty: boolean, unit: number, panelWidth: number): SceneKey["holdPopup"] {
  const defaults = ssfKeyActions(layoutName, layout.get(key.section, "CENTER") ?? "", layout.get(key.section, "SSF_SECTION"))
  const action = (name: string) => layout.get(key.section, name) ?? defaults[name] ?? ""
  const actions = { center: action("CENTER"), up: action("UP"), down: action("DOWN"), left: action("LEFT"), right: action("RIGHT"), hold: action("HOLD"), holdSymbols: action("HOLDSYM") }
  const candidates = legacyHintCandidates(actions, "hold", true)
  if (!candidates.length) return
  const width = Math.min(panelWidth, (candidates.length * 90 + 54) * unit)
  const cellWidth = (width - 54 * unit) / candidates.length
  const height = 171 * unit
  const rect = { x: Math.max(0, Math.min(panelWidth - width, key.rect.x + (key.rect.width - width) / 2)), y: key.rect.y - height + (Number(styles.skin.get("General", "POPUP_OFFSET_VERTICAL")) || 0) * unit, width, height }
  const fg = qwerty ? "FGStyle_Popup_LongPress" : "FGStyle_Phone_Popup_LongPress"
  const chain = (minor: boolean) => [firstValue(styles.skin.get(fg, minor ? "MINOR_LABEL_STYLE" : "LABEL_STYLE")) ?? "", minor ? "TextStyle_Popup_Phone_Minor_LongPress" : "TextStyle_Popup_Phone_LongPress", "TextStyle_Popup"]
  const looks = [false, true].map((minor) => {
    const sections = chain(minor)
    return { ...styles.text(sections, unit, "DROIDSANSFALLBACK.ttf"), color: sections.map((section) => styles.color(section)).find(Boolean) ?? "#373737" }
  })
  const selectedColor = looks[0].color
  // Sogou keeps the selected text's RGB and sets its background alpha to 0x1d.
  const color = chain(false).map((section) => ssfColor(styles.skin.get(section, "TEXT_COLOR"))).find(Boolean) ?? "FF373737"
  const highlight = argbColor(`1d${color.slice(-6)}`)!
  return { candidates, selected: legacyHintSelectedIndex(actions, candidates), cellWidth, layers: (selected) => [
    { kind: "fill", rect, color: styles.color("General", "POPUP_BG_COLOR") ?? "#ffffff" },
    { kind: "fill", rect: { x: rect.x + 27 * unit + selected * cellWidth + (cellWidth - 78 * unit) / 2, y: rect.y + 27 * unit, width: 78 * unit, height: 117 * unit }, color: highlight, radius: 18 * unit },
    ...candidates.map((text, index): SceneLayer => {
      const look = looks[index === selected ? 0 : 1]
      return { kind: "text", text: { text, x: rect.x + 27 * unit + (index + 0.5) * cellWidth, y: rect.y + height / 2 + 3 * unit, size: look.size ?? 0.061 * panelWidth, weight: look.weight ?? 400, font: look.font, color: index === selected ? selectedColor : look.color } }
    }),
  ] }
}

/** Adds native press animations and long-press character bars (when `popups`) to the scene. */
export async function animateSsfScene(scene: NativeScene, styles: SsfStyles, layout: IniDocument, layoutName: string, landscape: boolean, popups: boolean, screenWidth?: number): Promise<NativeScene> {
  const panel = numbers(layout.get("PANEL", "SIZE"))
  const board = { width: panel[0] || styles.sogouWidth, height: panel[1] || styles.sogouWidth / 2 }
  const unit = board.width / styles.sogouWidth
  const qwerty = ssfQwerty(layoutName)
  const keys = scene.keys.flatMap((key) => {
    const action = layout.get(key.section, "CENTER")?.trim()
    const sourceSection = layout.get(key.section, "SSF_SECTION")?.trim()
    const rect = parseRect(layout.get(key.section, "VIEW_RECT"))
    return action && rect ? [{ key, action, sourceSection, section: key.section, rect, binding: ssfKeyBinding(layoutName, action, landscape, sourceSection, layout.get(key.section, "SSF_BG")) }] : []
  })
  if (popups) {
    for (const { key, binding } of keys) {
      if (binding.keyClass === "char") key.holdPopup = holdPopup(styles, key, layout, layoutName, qwerty, unit, board.width)
    }
  }
  const effects = (await SsfMotion.load(styles, board, undefined, screenWidth))?.effects(keys, undefined, layoutName)
  await styles.ready()
  return effects ? { ...scene, effects } : scene
}
