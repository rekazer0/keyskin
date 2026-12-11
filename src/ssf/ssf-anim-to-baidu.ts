// Sogou key animations (anim.ini) as a Baidu BDS/BDI anim.ini. The Sogou side reads as ssf-motion.ts
// previews it; the Baidu side is legacy-animation.ts (manual pp. 169–185):
// - the key layer's BG_ANIM / FG_ANIM objects (no IMG) become basic animations (TYPE 0 alpha, 1 rotate,
//   2 move, 4 scale) that a style carrying PRESS_ANIM plays, named by the key's BACK_ANIM_STYLE /
//   FORE_ANIM_STYLE; a keyframe track with several points becomes FROM→TO segments played in turn;
// - each decoration (an object with IMG) becomes a one-particle emitter over the key: its throw
//   (VELOCITY / ACCELERATION, or the keyframes' straight path) and its rotate / fade / scale keyframes as
//   constant speeds from the first value to the last, placed where the object's position range puts it.

import { IniDocument } from "../ini.ts"
import { legacyMotionIni } from "../bda-motion.ts"
import type { GifRgbaFrame } from "../gif-encode.ts"
import { decodePng } from "../png-codec.ts"
import { isPng } from "../png-size.ts"
import { parseSsfBacklight, parseSsfOpeningAnimation, parseSsfPopAnim, ssfBacklightBoardKind, ssfBacklightKeyCode, type SsfBacklightClip, type SsfBacklightThemeConfig } from "./ssf-backlight.ts"
import { ssfBacklightGif, ssfDecorationGif } from "./ssf-baidu-frames.ts"
import type { SsfKeyBinding } from "./ssf-keymap.ts"
import type { LookImage, LookPair, SsfLook } from "./ssf-look.ts"
import type { SsfMotion } from "./ssf-motion.ts"
import { firstValue, ssfAnimStyle } from "./ssf-parts.ts"
import type { SsfPackage, SsfTheme } from "./ssf-package.ts"

type Size = { width: number; height: number }
type Section = Record<string, string>
type KeyAnimations = { back?: number; fore?: number; backRelease?: number; foreRelease?: number }
export type SsfBaiduMotionOptions = {
  backlight?: boolean
  opening?: boolean
  animated?: ReadonlyMap<SsfTheme, (board: Size) => SsfMotion>
  panelGifs?: ReadonlyMap<string, Uint8Array>
}
/** A keyframe track as [time share, x, y] points, values in Baidu units. */
type Points = Array<[number, number, number]>

// AnimationTarget's anchors as shares of the target (see ssf-motion.ts).
const ANCHORS: Record<number, [number, number]> = { 1: [0, 0.5], 2: [0.5, 0], 3: [1, 0.5], 4: [0.5, 1], 5: [0, 0], 6: [1, 0], 7: [0, 1], 8: [1, 1] }
// Sogou's Android interpolator codes → Baidu INTPOL (0 linear, 1 accelerate, 2 decelerate, 3 both, 4 bounce).
const EASINGS: Record<number, string> = { 1: "1", 2: "2", 3: "3", 6: "4" }

function numbers(value: string | undefined): number[] {
  return (value ?? "").split(",").map((part) => Number(part.trim())).filter(Number.isFinite)
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)
}

const round = (value: number) => String(Math.round(value * 100) / 100)

export class SsfBaiduMotion {
  private readonly anim: IniDocument
  private readonly pkg: SsfPackage
  private readonly theme: SsfTheme
  private readonly skin: IniDocument
  private readonly keys: IniDocument
  private readonly look: SsfLook
  /** Layout units per Sogou pixel. */
  private readonly unit: number
  private readonly imageStyle: (image: LookImage) => string
  private readonly writeAsset?: (filename: string, bytes: Uint8Array) => void
  private readonly backlight?: SsfBacklightThemeConfig
  private readonly backlightFrames = new Map<string, GifRgbaFrame[]>()
  private readonly backlightIds = new Map<string, number>()
  private readonly animatedScenes = new Map<string, SsfMotion>()
  private readonly animatedDecorations = new Map<string, number>()
  private readonly animated?: (board: Size) => SsfMotion
  private readonly gifDecoIds = new Map<string, number>()
  private openingId?: number
  private popAnimId?: number
  private readonly sections = new Map<number, Section>()
  /** Section text → id, so boards and keys that animate alike share one animation. */
  private readonly ids = new Map<string, number>()
  private readonly imageStyles = new Map<string, string>()
  private readonly layers = new Map<string, number | undefined>()
  private readonly presses = new Map<string, KeyAnimations>()

  private constructor(
    anim: IniDocument,
    pkg: SsfPackage,
    theme: SsfTheme,
    look: SsfLook,
    unit: number,
    imageStyle: (image: LookImage) => string,
    writeAsset?: (filename: string, bytes: Uint8Array) => void,
    backlight?: SsfBacklightThemeConfig,
    includeOpening = true,
    animated?: (board: Size) => SsfMotion,
    panelGifs?: ReadonlyMap<string, Uint8Array>,
  ) {
    this.anim = anim
    this.pkg = pkg
    this.theme = theme
    this.skin = pkg.skin(theme)
    this.keys = pkg.keys(theme)
    this.look = look
    this.unit = unit
    this.imageStyle = imageStyle
    this.writeAsset = writeAsset
    this.backlight = backlight
    this.animated = animated
    if (includeOpening && writeAsset) {
      this.prepareOpening(panelGifs)
      if (this.openingId === undefined) this.preparePopAnim(panelGifs)
    }
  }

  /** The theme's converter; active when anim.ini, op.ini backlight, opening, or pop overlay exists. */
  static of(
    pkg: SsfPackage,
    theme: SsfTheme,
    look: SsfLook,
    unit: number,
    imageStyle: (image: LookImage) => string,
    writeAsset?: (filename: string, bytes: Uint8Array) => void,
    options: SsfBaiduMotionOptions = {},
  ): SsfBaiduMotion | undefined {
    const path = pkg.path(theme, "anim.ini")
    const backlight = options.backlight !== false ? parseSsfBacklight(pkg, theme) : undefined
    const hasActiveBacklight = Boolean(backlight && [...backlight.clips.values()].some((clip) => !clip.noop && clip.framePaths.length > 0))
    const hasOpening = options.opening !== false && (Boolean(parseSsfOpeningAnimation(pkg, theme)?.resolvedPath) || Boolean(parseSsfPopAnim(pkg, theme)?.resolvedPath))
    if (!path && !hasActiveBacklight && !hasOpening) return
    return new SsfBaiduMotion(
      path ? pkg.ini(path) : IniDocument.parse(""),
      pkg,
      theme,
      look,
      unit,
      imageStyle,
      writeAsset,
      hasActiveBacklight ? backlight : undefined,
      options.opening !== false,
      options.animated?.get(theme),
      options.panelGifs,
    )
  }

  private backlightAnimation(clip: SsfBacklightClip | undefined, key: Size, board: Size, background?: LookImage): number | undefined {
    if (!this.writeAsset || !clip || clip.noop || !clip.framePaths.length) return
    const unit = board.width / Number(this.pkg.resolution)
    const signature = `${clip.section}|${key.width / unit},${key.height / unit}|${background?.id ?? ""}`
    const existing = this.backlightIds.get(signature)
    if (existing !== undefined) return existing
    let frames = this.backlightFrames.get(clip.section)
    if (!frames) {
      frames = []
      for (const path of clip.framePaths) {
        const bytes = this.pkg.files.get(path)
        if (!bytes || !isPng(bytes)) continue
        try {
          frames.push({ image: decodePng(bytes), delayMs: clip.timeDelay })
        } catch {
          // Skip malformed frame rather than aborting the whole clip.
        }
      }
      this.backlightFrames.set(clip.section, frames)
    }
    if (!frames.length) return
    const filename = `ssf_bg_${this.backlightIds.size + 1}.gif`
    this.writeAsset(filename, ssfBacklightGif(frames, clip, key, unit, background))
    const id = this.add({ ANIM_PATH: filename })
    this.backlightIds.set(signature, id)
    return id
  }

  private prepareOpening(panelGifs?: ReadonlyMap<string, Uint8Array>): void {
    if (!this.writeAsset) return
    const opening = parseSsfOpeningAnimation(this.pkg, this.theme)
    if (!opening?.resolvedPath) return
    const bytes = this.pkg.files.get(opening.resolvedPath)
    if (!bytes) return
    const gif = panelGifs?.get(opening.resolvedPath)
    const filename = gif ? "ssf_panel_opening.gif" : opening.picPath.split("/").pop() || `${this.theme}_start.webp`
    this.writeAsset(filename, gif ?? bytes)
    this.openingId = this.add(/\.gif$/i.test(filename) ? { ANIM_PATH: filename } : {
      CATEGORY: "2", SOURCE_FILE: filename, REPEAT_CNT: "1", REMOVE: "1",
    })
  }

  private preparePopAnim(panelGifs?: ReadonlyMap<string, Uint8Array>): void {
    if (!this.writeAsset) return
    const pop = parseSsfPopAnim(this.pkg, this.theme)
    if (!pop?.resolvedPath) return
    const bytes = this.pkg.files.get(pop.resolvedPath)
    if (!bytes) return
    const gif = panelGifs?.get(pop.resolvedPath)
    const filename = gif ? "ssf_panel_overlay.gif" : pop.picPath.split("/").pop() || `${this.theme}_pop.webp`
    this.writeAsset(filename, gif ?? bytes)
    this.popAnimId = this.add({
      CATEGORY: "2",
      ...(/\.gif$/i.test(filename) ? { ANIM_PATH: filename } : { SOURCE_FILE: filename }),
      REPEAT_CNT: pop.loopCount < 0 ? "inf" : String(Math.max(1, pop.loopCount)),
      REMOVE: pop.loopCount < 0 ? "0" : "1",
    })
  }

  private value(section: string, key: string): string | undefined {
    return this.anim.get(section, key)?.trim()
  }

  private add(section: Section): number {
    const text = JSON.stringify(section)
    let id = this.ids.get(text)
    if (id === undefined) {
      id = this.sections.size + 1
      this.sections.set(id, section)
      this.ids.set(text, id)
    }
    return id
  }

  private together(ids: number[], method = "0", extra: Section = {}): number | undefined {
    if (ids.length < 2 && !Object.keys(extra).length) return ids[0]
    return ids.length ? this.add({ BUILD_NUM: String(ids.length), BUILD_LIST: ids.join(","), BUILD_METHOD: method, ...extra }) : undefined
  }

  /** TIME / VALUE of a KEYFRAME section as [time, value] pairs. */
  private keyframes(name: string | undefined): Array<[number, number]> | undefined {
    if (!name) return
    const times = numbers(this.value(name, "TIME"))
    const values = numbers(this.value(name, "VALUE"))
    return times.length >= 2 && values.length === times.length ? times.map((time, index) => [time, values[index]]) : undefined
  }

  /** Two tracks on the times of both, each linear between its own keyframes. */
  private merged(x: Array<[number, number]>, y: Array<[number, number]>): Points {
    const at = (track: Array<[number, number]>, time: number) => {
      const next = track.findIndex(([own]) => own >= time)
      if (next <= 0) return track[next < 0 ? track.length - 1 : 0][1]
      const [[t0, v0], [t1, v1]] = [track[next - 1], track[next]]
      return t1 > t0 ? v0 + (v1 - v0) * (time - t0) / (t1 - t0) : v1
    }
    return [...new Set([...x, ...y].map(([time]) => time))].sort((left, right) => left - right).map((time) => [time, at(x, time), at(y, time)])
  }

  /** A share of the keyboard up to 1, else Sogou pixels, as layout units. */
  private length(value: number, reference: number): number {
    return Math.abs(value) <= 1 ? value * reference : value * this.unit
  }

  /** The points of one Sogou ObjectAnimator in Baidu units (moves in layout units, scales in %). */
  private points(name: string, board: Size): Points | undefined {
    const type = Number(this.value(name, "TYPE"))
    const frames = list(this.value(name, "KEYFRAME"))
    if (type === 1) {
      const velocity = numbers(this.value(name, "VELOCITY"))
      const acceleration = numbers(this.value(name, "ACCELERATION"))
      if (velocity.length === 2 && acceleration.length === 2) {
        // Sogou's evaluator, start + v·t + a·t²/2, sampled into straight segments.
        const origin = numbers(this.value(name, "START_VALUE"))
        const seconds = (Number(this.value(name, "DURATION")) || 0) / 1000
        const axis = (index: number, share: number) => {
          const time = share * seconds
          return ((origin[index] ?? 0) + velocity[index] * time + acceleration[index] * time * time / 2) * this.unit
        }
        return [0, 0.25, 0.5, 0.75, 1].map((share) => [share, axis(0, share), axis(1, share)])
      }
      const [x, y] = [this.keyframes(frames[0]), this.keyframes(frames[1])]
      return x && y ? this.merged(x.map(([time, value]) => [time, this.length(value, board.width)]), y.map(([time, value]) => [time, this.length(value, board.height)])) : undefined
    }
    if (type === 2) {
      const [x, y] = [this.keyframes(frames[0]), this.keyframes(frames[1] ?? frames[0])]
      return x && y ? this.merged(x, y).map(([time, scaleX, scaleY]) => [time, scaleX * 100, scaleY * 100]) : undefined
    }
    const single = type === 3 || type === 4 ? this.keyframes(frames[0]) : undefined
    return single?.map(([time, value]) => [time, value, value])
  }

  /** One Sogou ObjectAnimator or set animating the key layer itself, as a Baidu animation. */
  private layer(name: string | undefined, board: Size, pivot: string, depth = 0): number | undefined {
    if (!name || depth > 8 || !this.anim.sections().includes(name)) return
    const cacheKey = `${name}|${board.width}x${board.height}|${pivot}`
    if (this.layers.has(cacheKey)) return this.layers.get(cacheKey)
    const timing: Section = {}
    const delay = Number(this.value(name, "START_DELAY")) || 0
    if (delay > 0) timing.DELAY = String(Math.round(delay))
    // Sogou counts extra plays; an endless one plays once, as a press animation should end.
    const repeat = Number(this.value(name, "REPEAT_COUNT"))
    if (repeat > 0) timing.REPEAT_CNT = String(repeat + 1)
    if (this.value(name, "REPEAT_MODE") === "2") timing.REPEAT_MODE = "1"
    let id: number | undefined
    const set = list(this.value(name, "ANIM_SET"))
    if (set.length) {
      const children = set.flatMap((child) => this.layer(child, board, pivot, depth + 1) ?? [])
      id = this.together(children, this.value(name, "PLAY_METHOD") === "1" ? "1" : "0", children.length ? timing : {})
    } else {
      const type = Number(this.value(name, "TYPE"))
      const points = this.points(name, board)
      const duration = Number(this.value(name, "DURATION")) || 0
      const baiduType = ({ 1: "2", 2: "4", 3: "1", 4: "0" } as Record<number, string>)[type]
      if (points && baiduType) {
        const easing = EASINGS[Number(this.value(name, "INTERPOLATOR"))]
        const pair = (point: [number, number, number]) => `${round(point[1])},${round(point[2])}`
        const single = points.length === 2
        const segments = points.slice(1).map((point, index) => {
          const from = points[index]
          return this.add({
            TYPE: baiduType,
            ...baiduType === "2" ? { FROM_PX: pair(from), TO_PX: pair(point) } : baiduType === "4" ? { FROM: pair(from), TO: pair(point) } : { FROM: round(from[1]), TO: round(point[1]) },
            ...baiduType === "1" || baiduType === "4" ? { PIVOT: pivot } : {},
            DURATION: String(Math.round(duration * (point[0] - from[0]))),
            ...easing ? { INTPOL: easing } : {},
            REMOVE: "1",
            ...single ? timing : {},
          })
        })
        id = single ? segments[0] : this.together(segments, "1", timing)
      }
    }
    this.layers.set(cacheKey, id)
    return id
  }

  /** The leaf ObjectAnimators under an `Anim_*`, sets flattened. */
  private leaves(name: string | undefined, depth = 0): string[] {
    if (!name || depth > 8 || !this.anim.sections().includes(name)) return []
    const set = list(this.value(name, "ANIM_SET"))
    return set.length ? set.flatMap((child) => this.leaves(child, depth + 1)) : [name]
  }

  /** A decoration as a one-particle emitter over a `key`-sized key, or a frame clip for animated GIF. */
  private particle(object: string, key: Size, board: Size): number | undefined {
    const file = firstValue(this.value(object, "IMG"))
    if (!file) return
    if (/\.webp$/i.test(file)) return
    if (/\.gif$/i.test(file) && this.writeAsset) {
      const existing = this.gifDecoIds.get(file)
      if (existing !== undefined) return existing
      const bytes = this.pkg.file(this.theme, file)
      if (!bytes) return
      const filename = file.split("/").pop() || file
      this.writeAsset(filename, bytes)
      const id = this.add({
        CATEGORY: "2",
        ANIM_PATH: filename,
        REPEAT_CNT: "1",
        REMOVE: "1",
      })
      this.gifDecoIds.set(file, id)
      return id
    }
    const size = this.look.imageSize(file)
    if (!size) return
    const [imageWidth, imageHeight] = size
    const field = (name: string) => Number(this.value(object, name)) || 0
    let [width, height] = [imageWidth * this.unit, imageHeight * this.unit]
    const [keyWidth, keyHeight, boardWidth, boardHeight] = [field("RATE_KEY_W"), field("RATE_KEY_H"), field("RATE_W"), field("RATE_H")]
    if (keyWidth > 0 || keyHeight > 0) {
      const fit = Math.min((keyWidth > 0 ? key.width * keyWidth : key.width) / imageWidth, (keyHeight > 0 ? key.height * keyHeight : key.height) / imageHeight)
      ;[width, height] = [imageWidth * fit, imageHeight * fit]
    } else if (boardWidth > 0 && boardHeight > 0) [width, height] = [boardWidth * board.width, boardHeight * board.height]
    else if (boardWidth > 0) [width, height] = [boardWidth * board.width, imageHeight * boardWidth * board.width / imageWidth]
    else if (boardHeight > 0) [width, height] = [imageWidth * boardHeight * board.height / imageHeight, boardHeight * board.height]
    // One image per decoration at its own size; the fit to this key is the particle's scale.
    const image = this.look.sized(file, imageWidth * this.unit, imageHeight * this.unit)
    if (!image) return
    const fit = width / (imageWidth * this.unit)

    const anchor = this.value(object, "POS_ANCHOR")
    const anchored = anchor !== undefined && anchor !== "-1"
    const [shareX, shareY] = anchored ? ANCHORS[Number(anchor)] ?? [0.5, 0.5] : [0, 0]
    const relate = numbers(this.value(object, "RELATETO"))
    const range = (field: string, reference: number) => {
      const values = numbers(this.value(object, field)).map((value) => Math.abs(value) <= 1 ? value * reference : value * this.unit)
      return values.length ? [Math.min(...values), Math.max(...values)] : [0, 0]
    }
    const xs = range(anchored ? "NEW_POS_X" : "POS_X", relate[0] === 1 ? key.width : board.width)
    const ys = range(anchored ? "NEW_POS_Y" : "POS_Y", relate[1] === 1 ? key.height : board.height)
    // Particles are placed by their centre.
    let [left, top] = [(key.width - width) * shareX + width / 2, (key.height - height) * shareY + height / 2]

    let imageStyle = this.imageStyles.get(image.id)
    if (!imageStyle) this.imageStyles.set(image.id, imageStyle = this.imageStyle(image))
    // Omit TYPE on CATEGORY=3: Baidu Android's AnimLoader resets CATEGORY back to 0 when it sees TYPE=.
    const entries: Section = { CATEGORY: "3", TOTAL_NUMBER: "1", BIRTH_RATE: "1000", EMIT_TYPE: "1", PARTICLE_IMAGE: imageStyle, INIT_SCALE: `${round(fit)},${round(fit)}` }
    let life = 0
    const vector = (prefix: "VELOCITY" | "ACCELERATION", x: number, y: number) => {
      const magnitude = round(Math.hypot(x, y))
      const direction = round(Math.atan2(y, x) * 180 / Math.PI)
      entries[prefix] = `${magnitude},${magnitude}`
      entries[`${prefix}_DIRECTION`] = `${direction},${direction}`
    }
    const speed = (initial: string, rate: string, from: number, to: number, seconds: number) => {
      entries[initial] = `${round(from)},${round(from)}`
      if (seconds > 0 && to !== from) entries[rate] = `${round((to - from) / seconds)},${round((to - from) / seconds)}`
    }
    for (const leaf of this.leaves(this.value(object, "ANIM"))) {
      const type = Number(this.value(leaf, "TYPE"))
      const duration = Number(this.value(leaf, "DURATION")) || 0
      const seconds = duration / 1000
      life = Math.max(life, (Number(this.value(leaf, "START_DELAY")) || 0) + duration)
      const velocity = numbers(this.value(leaf, "VELOCITY"))
      const acceleration = numbers(this.value(leaf, "ACCELERATION"))
      if (type === 1 && velocity.length === 2 && acceleration.length === 2) {
        const origin = numbers(this.value(leaf, "START_VALUE"))
        left += (origin[0] ?? 0) * this.unit
        top += (origin[1] ?? 0) * this.unit
        vector("VELOCITY", velocity[0] * this.unit, velocity[1] * this.unit)
        vector("ACCELERATION", acceleration[0] * this.unit, acceleration[1] * this.unit)
        continue
      }
      const points = this.points(leaf, board)
      if (!points) continue
      const [first, last] = [points[0], points[points.length - 1]]
      if (type === 1) {
        left += first[1]
        top += first[2]
        if (seconds > 0) vector("VELOCITY", (last[1] - first[1]) / seconds, (last[2] - first[2]) / seconds)
      } else if (type === 2) speed("INIT_SCALE", "SCALE_SPEED", first[1] / 100 * fit, last[1] / 100 * fit, seconds)
      else if (type === 3) speed("INIT_ROTATE", "ROTATE_SPEED", first[1], last[1], seconds)
      else if (type === 4) speed("INIT_ALPHA", "ALPHA_SPEED", first[1], last[1], seconds)
    }
    if (!life) return
    const alpha = this.value(object, "ALPHA")
    if (!entries.INIT_ALPHA && alpha && Number.isFinite(Number(alpha))) entries.INIT_ALPHA = `${alpha},${alpha}`
    entries.LIFE = `${life},${life}`
    entries.DURATION = String(life)
    entries.EMIT_REGION = [
      (left + xs[0]) / key.width,
      (top + ys[0]) / key.height,
      (xs[1] - xs[0]) / key.width,
      (ys[1] - ys[0]) / key.height,
    ].map(round).join(",")
    return this.add(entries)
  }

  /** The DOWN_ANIM_OBJ or UP_ANIM_OBJ objects of an `Animation_*`; `count` of them (-1 all). */
  private objects(animation: string | undefined, count = -1, key: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ" = "DOWN_ANIM_OBJ"): string[] {
    const objects = list(animation && this.value(animation, key))
    return count >= 0 ? objects.slice(0, count) : objects
  }

  private pivot(animation: string | undefined): string {
    const [x, y] = ANCHORS[Number(animation && this.value(animation, "ANCHOR"))] ?? [0.5, 0.5]
    return `${x * 100},${y * 100}`
  }

  /**
   * What a key plays on press and release: `back` / `backRelease` animate its background, backlight GIF
   * and decorations, `fore` / `foreRelease` its foreground. Sizes are in layout units.
   */
  press(binding: SsfKeyBinding, key: Size, board: Size, layoutName?: string, action?: string, sourceSection?: string, background?: LookPair): KeyAnimations {
    const style = ssfAnimStyle(this.anim, this.skin, this.keys, binding)
    const boardKind = layoutName ? ssfBacklightBoardKind(layoutName) : undefined
    const keyCode = layoutName && action ? ssfBacklightKeyCode(layoutName, action, sourceSection) : undefined
    const clipName = boardKind && keyCode !== undefined ? this.backlight?.keyMaps[boardKind].get(keyCode) : undefined
    const backlight = clipName ? this.backlight?.clips.get(clipName) : undefined
    if (!style && !backlight) return {}
    const cacheKey = `${style ?? ""}|${clipName ?? ""}|${background?.pressed.id ?? ""}|${background?.normal.id ?? ""}|${key.width}x${key.height}|${board.width}x${board.height}`
    let found = this.presses.get(cacheKey)
    if (found) return found
    const own = (animation: string | undefined, objectKey: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ") => this.objects(animation, -1, objectKey)
      .filter((object) => !this.value(object, "IMG"))
      .flatMap((object) => this.layer(this.value(object, "ANIM"), board, this.pivot(animation)) ?? [])
    const [back, fore, deco] = style ? ["BG_ANIM", "FG_ANIM", "DECO_ANIM"].map((field) => this.value(style, field)) : [undefined, undefined, undefined]
    const decoCount = style ? Number(this.value(style, "DECO_ANIM_NUMBER")) : -1
    const decorations = (objectKey: "DOWN_ANIM_OBJ" | "UP_ANIM_OBJ") => [
      ...this.objects(back, -1, objectKey),
      ...this.objects(fore, -1, objectKey),
      ...this.objects(deco, Number.isFinite(decoCount) ? decoCount : -1, objectKey),
    ].filter((object) => this.value(object, "IMG"))
    const [down, up] = [decorations("DOWN_ANIM_OBJ"), decorations("UP_ANIM_OBJ")]
    const animated = (objects: string[], release: boolean): number | undefined => {
      if (!this.animated || !this.writeAsset || !objects.some((object) => /\.(?:webp|gif)$/i.test(firstValue(this.value(object, "IMG")) ?? ""))) return
      const boardKey = `${board.width}x${board.height}`
      const artwork = release ? background?.normal : background?.pressed
      const clipKey = `${style}|${boardKey}|${key.width}x${key.height}|${release ? "release" : clipName ?? ""}|${artwork?.id ?? ""}`
      const existing = this.animatedDecorations.get(clipKey)
      if (existing !== undefined) return existing
      let scene = this.animatedScenes.get(boardKey)
      if (!scene) this.animatedScenes.set(boardKey, scene = this.animated(board))
      const section = "KEY1"
      const effects = scene.effects([{ section, rect: { x: 0, y: 0, ...key }, binding, action, sourceSection }], undefined, layoutName)
      const duration = release ? effects?.releaseDuration?.(section, 1) : effects?.pressDuration(section, 1)
      const render = release ? effects?.release : effects?.press
      const gif = duration && render && ssfDecorationGif(key, duration, (elapsed, back) => {
        const motion = render(section, elapsed, 1)
        return back ? [...motion.sprites.filter((sprite) => sprite.underlay), { ...back, motion: motion.back },
          ...motion.sprites.filter((sprite) => !sprite.underlay)] : motion.sprites
      }, artwork)
      if (!gif) return
      const filename = `ssf_bg_mix_${this.sections.size + 1}.gif`
      this.writeAsset(filename, gif)
      const id = this.add({ ANIM_PATH: filename })
      this.animatedDecorations.set(clipKey, id)
      return id
    }
    // Baidu's BUILD_LIST only accepts basic/group transforms (CATEGORY 0/1); mixing a frame clip
    // (CATEGORY 2) or particle (CATEGORY 3) into BUILD_LIST makes CssLoader discard the whole group.
    const ownBack = own(back, "DOWN_ANIM_OBJ")
    const ownFore = own(fore, "DOWN_ANIM_OBJ")
    const animatedPress = animated(down, false)
    const backlightId = animatedPress === undefined ? this.backlightAnimation(backlight, key, board, background?.pressed) : undefined
    const downDeco = animatedPress === undefined ? down.flatMap((object) => this.particle(object, key, board) ?? [])[0] : undefined
    const upBack = own(back, "UP_ANIM_OBJ")
    const upFore = own(fore, "UP_ANIM_OBJ")
    const animatedRelease = animated(up, true)
    const upDeco = animatedRelease === undefined ? up.flatMap((object) => this.particle(object, key, board) ?? [])[0] : undefined
    const backTransform = this.together(ownBack)
    const foreTransform = this.together(ownFore)
    let pressBack: number | undefined
    let pressFore = foreTransform
    if (animatedPress !== undefined) {
      // Baidu replaces an entire GIF's target layer and gives ANIM_STYLE precedence over both layers.
      // The mixed background already contains the glow, key background, and animated decoration.
      pressBack = animatedPress
    } else if (backlightId !== undefined) {
      pressBack = backlightId
      // Keep the key's bounce on the foreground if Sogou only put it on BG_ANIM.
      pressFore = downDeco ?? foreTransform ?? backTransform
    } else if (downDeco !== undefined) {
      if (backTransform && !foreTransform) {
        pressBack = backTransform
        pressFore = downDeco
      } else {
        pressBack = downDeco
      }
    } else {
      pressBack = backTransform
    }
    const releaseBackTransform = this.together(upBack)
    const releaseForeTransform = this.together(upFore)
    let releaseBack = releaseBackTransform
    let releaseFore = releaseForeTransform
    if (animatedRelease !== undefined) releaseBack = animatedRelease
    else if (upDeco !== undefined) {
      if (releaseBackTransform && !releaseForeTransform) releaseFore = upDeco
      else releaseBack ??= upDeco
    }
    found = {
      back: pressBack,
      fore: pressFore,
      backRelease: releaseBack,
      foreRelease: releaseFore,
    }
    this.presses.set(cacheKey, found)
    return found
  }

  /** Whether any decoration became a particle, whose random placement Baidu approximates. */
  get throwsDecorations(): boolean {
    return [...this.sections.values()].some((section) => section.CATEGORY === "3")
  }

  get hasBacklight(): boolean {
    return this.backlightIds.size > 0 || Boolean(this.backlight && this.animatedDecorations.size)
  }

  get hasAnimatedDecorations(): boolean {
    return this.animatedDecorations.size > 0
  }

  get hasOpening(): boolean {
    return this.openingId !== undefined
  }

  get hasPopAnim(): boolean {
    return this.popAnimId !== undefined
  }

  openingAnimation(): number | undefined {
    // CATEGORY=2 frame clips cannot be combined inside BUILD_LIST on Baidu; bind a single clip directly.
    return this.openingId ?? this.popAnimId
  }

  ini(): string | undefined {
    return legacyMotionIni({ sections: this.sections, bindings: [], warnings: [] })
  }
}
