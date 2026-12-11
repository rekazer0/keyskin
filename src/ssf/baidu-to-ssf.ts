// Baidu INI skin (BDS/BDI) → Sogou phone skin.
//
// The reverse of ssf-to-baidu.ts with the same key table: every Baidu key names one Sogou key class,
// the first key reaching a class decides its look. Atlas slices are cut into standalone PNGs (Sogou
// references whole files), INNER_RECT becomes the Sogou stretch band, and a key's foreground layers
// are flattened into one image whose place on the key becomes FG_RECT. The Sogou background spans
// the candidate bar and keys; its top strip stays transparent beneath the separate candidate image.
// Light/dark themes become day/night statuses.

import { strToU8, zipSync } from "fflate"
import { IniDocument } from "../ini.ts"
import { skinPlatform } from "../bda-platform.ts"
import { candidateInputBackgroundStyle, resolveCandidateRect } from "../candidate-style.ts"
import { TOOLBAR_FUNCTIONS } from "../toolbar-functions.ts"
import { toolbarImageRect } from "../preview-draw.ts"
import { hasIosToolbarGeometry } from "../ios-toolbar-geometry.ts"
import { parseXmlPlist } from "../xml-plist.ts"
import { offsetFromSection, previewItems } from "../preview-items.ts"
import { SkinArchive } from "../skin.ts"
import { withDirectoryEntries } from "../skin-zip.ts"
import { soundAsWav, soundPathForFilename } from "../sounds.ts"
import { ssfBoard, ssfKeyBinding, ssfQwerty, type SsfKeyBinding } from "./ssf-keymap.ts"
import type { SogouKeySize } from "./ssf-key-sizes.ts"
import { ssfClassTextStyles } from "./ssf-parts.ts"
import { BaiduSsfMotion, collectBaiduBacklightOp } from "./baidu-anim-to-ssf.ts"
import { compositeImage, cropImage, decodePng, encodePng, nineSliceImage, placeImage, resizeImage, MAX_PIXELS, type RgbaImage } from "./ssf-png.ts"

type Theme = "light" | "dark"
type SliceImage = { image: RgbaImage; stretch?: [number, number, number, number] }
type StylePair = { normal?: SliceImage; pressed?: SliceImage; color?: string; pressedColor?: string }
type Foreground = { normal: RgbaImage; pressed: RgbaImage; rect: string }
type KeySample = { binding: SsfKeyBinding; back: StylePair; fore?: Foreground; labelColor?: string; labelPressedColor?: string }

const SOGOU_WIDTH = 1080
const SOGOU_BAR_HEIGHT = 126
const SOGOU_KEYBOARD_HEIGHT = 720
const STATUS: Record<Theme, string> = { light: "status1", dark: "status2" }

function numbers(value: string | undefined): number[] {
  return value?.split(",").map((part) => Number(part.trim())) ?? []
}

function baiduColor(value: string | undefined): string | undefined {
  const hex = value?.trim().replace(/^(?:0x|#)/i, "")
  if (!hex || !/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return
  return `0x${(hex.length === 6 ? `FF${hex}` : hex).toUpperCase()}`
}

function solid(color: string, size = 8): RgbaImage {
  const value = Number.parseInt(color.replace(/^0x/i, ""), 16) >>> 0
  const data = new Uint8Array(size * size * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = (value >>> 16) & 0xff
    data[offset + 1] = (value >>> 8) & 0xff
    data[offset + 2] = value & 0xff
    data[offset + 3] = value >>> 24
  }
  return { width: size, height: size, data }
}

/**
 * 等比缩小到目标的宽、高都容得下；已经够小的图原样返回，不放大。
 * 搜狗客户端把背景图拉伸进按键矩形，所以缩放不改变它在键上的样子，只是少存用不到的像素。
 */
function fitImage(image: RgbaImage, target?: SogouKeySize): RgbaImage {
  if (!target) return image
  const scale = Math.min(1, target[0] / image.width, target[1] / image.height)
  if (scale >= 1) return image
  return resizeImage(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
}

/**
 * 九宫格图只要把中间可拉伸的那条压到 1px：四边固定像素原样保留，客户端本来就会把中间拉进按键，
 * 所以这是无损的；`stretch` 改成边界拼接处的坐标。
 */
function fitSlice(slice: SliceImage, target?: SogouKeySize): SliceImage {
  if (!target) return slice
  const { image, stretch } = slice
  if (!stretch) return { image: fitImage(image, target) }
  const [left, right, top, bottom] = stretch
  if (left < 0 || top < 0 || right > image.width || bottom > image.height || right <= left || bottom <= top) {
    // 边界坐标和图片对不上时只能整体等比缩，`stretch` 跟着同比例缩。
    const fitted = fitImage(image, target)
    if (fitted === image) return slice
    const across = fitted.width / image.width
    const down = fitted.height / image.height
    return { image: fitted, stretch: [Math.round(left * across), Math.round(right * across), Math.round(top * down), Math.round(bottom * down)] }
  }
  return {
    image: nineSliceImage(image, [0, 0, image.width, image.height], [left, top, right - left, bottom - top], left + 1 + (image.width - right), top + 1 + (image.height - bottom)),
    stretch: [left, left + 1, top, top + 1],
  }
}

/** FNV-1a over the pixels: identical slices cut for different keys share one file. */
function contentHash(data: Uint8Array): string {
  let hash = 0x811c9dc5
  for (const byte of data) hash = Math.imul(hash ^ byte, 0x01000193)
  return (hash >>> 0).toString(16)
}

/** Resolves Baidu `STYLEn` ids of one theme into cropped slice images and colours. */
class BaiduStyles {
  readonly styles: IniDocument
  private atlases = new Map<string, RgbaImage | undefined>()
  private tiles = new Map<string, IniDocument | undefined>()
  private slices = new Map<string, SliceImage | undefined>()
  private readonly archive: SkinArchive
  private readonly roots: string[]
  private readonly warnings: string[]
  /** Sogou pixels per Baidu layout unit, from the portrait panel width. */
  readonly scale: number

  /** Styles and atlases live in `<orientation>/res/` when present, otherwise in the theme's `res/`. */
  constructor(archive: SkinArchive, theme: Theme, orientation: "port" | "land", warnings: string[]) {
    this.archive = archive
    this.warnings = warnings
    this.roots = [`${theme}/skin/${orientation}/res`, `${theme}/skin/res`]
    const gen = `${theme}/skin/port/gen.ini`
    const width = numbers(archive.isText(gen) ? IniDocument.parse(archive.getText(gen)).get("PANEL", "SIZE") : undefined)[0]
    this.scale = width > 0 ? SOGOU_WIDTH / width : 1
    const css = this.roots.map((root) => `${root}/default.css`).find((path) => archive.isText(path))
    this.styles = IniDocument.parse(css ? archive.getText(css) : "")
  }

  slice(value: string | undefined): SliceImage | undefined {
    const [name, tileValue] = value?.split(",").map((part) => part.trim()) ?? []
    if (!name) return
    const key = `${name},${tileValue}`
    if (!this.slices.has(key)) this.slices.set(key, this.cut(name, tileValue))
    return this.slices.get(key)
  }

  private cut(name: string, tileValue: string | undefined): SliceImage | undefined {
    const base = this.roots.map((root) => `${root}/${name}`).find((path) => this.archive.getBytes(`${path}.png`)) ?? `${this.roots[1]}/${name}`
    if (!this.atlases.has(name)) {
      let atlas: RgbaImage | undefined
      const bytes = this.archive.getBytes(`${base}.png`)
      try { atlas = bytes ? decodePng(bytes) : undefined }
      catch (error) { this.warnings.push(`${name}.png 无法解码（${error instanceof Error ? error.message : error}），已跳过`) }
      this.atlases.set(name, atlas)
      const til = [base, `${this.roots[1]}/${name}`].map((p) => `${p}.til`).find((p) => this.archive.isText(p))
      this.tiles.set(name, til ? IniDocument.parse(this.archive.getText(til)) : undefined)
    }
    const atlas = this.atlases.get(name)
    if (!atlas) return
    const tiles = this.tiles.get(name)
    const source = numbers(tiles?.get(`IMG${tileValue || 1}`, "SOURCE_RECT"))
    const [left, top, right, bottom] = source.length === 4 && source.every(Number.isFinite)
      ? [source[0], source[1], source[0] + source[2], source[1] + source[3]]
      : [0, 0, atlas.width, atlas.height]
    // A slice never reaches outside its atlas, whatever the .til claims.
    const x = Math.max(0, Math.round(left))
    const y = Math.max(0, Math.round(top))
    const width = Math.min(atlas.width, Math.round(right)) - x
    const height = Math.min(atlas.height, Math.round(bottom)) - y
    if (width <= 0 || height <= 0) return
    const inner = numbers(tiles?.get(`IMG${tileValue || 1}`, "INNER_RECT"))
    const stretch = inner.length === 4 && inner[2] > 0 && inner[3] > 0
      ? [inner[0] - x, inner[0] - x + inner[2], inner[1] - y, inner[1] - y + inner[3]] as [number, number, number, number]
      : undefined
    const image = cropImage(atlas, x, y, width, height)
    // Both draw nine-slice borders at their own size: Baidu in layout units, Sogou in 1080-wide pixels.
    if (!stretch || this.scale === 1) return { image, stretch }
    const scaledWidth = Math.max(1, Math.round(width * this.scale))
    const scaledHeight = Math.max(1, Math.round(height * this.scale))
    return {
      image: resizeImage(image, scaledWidth, scaledHeight),
      stretch: stretch.map((value, index) => Math.round(value * (index < 2 ? scaledWidth / width : scaledHeight / height))) as [number, number, number, number],
    }
  }

  resolve(styleID: string | undefined): StylePair | undefined {
    const section = `STYLE${styleID?.split(",")[0].trim()}`
    if (!styleID || !this.styles.sections().includes(section)) return
    const normalImage = this.styles.get(section, "NM_IMG")
    const normal = this.slice(normalImage)
    const pressed = this.slice(this.styles.get(section, "HL_IMG") ?? normalImage) ?? normal
    const color = baiduColor(this.styles.get(section, "NM_COLOR"))
    const pressedColor = baiduColor(this.styles.get(section, "HL_COLOR")) ?? color
    if (!normal && !pressed && !color) return
    return { normal, pressed, color, pressedColor }
  }

  /** A style that draws text: it exists and names no image. */
  isText(styleID: string): boolean {
    const section = `STYLE${styleID.trim()}`
    return this.styles.sections().includes(section) && !this.styles.get(section, "NM_IMG") && !this.styles.get(section, "HL_IMG")
  }
}

/** Writes one Sogou status folder: phoneSkin.ini, keys.ini and the images they name. */
class StatusWriter {
  readonly skin = IniDocument.parse("")
  readonly keys = IniDocument.parse("")
  private images = new Map<string, Array<{ data: Uint8Array; filename: string }>>()
  private nextImage = 1
  private readonly folder: string
  private readonly output: Map<string, Uint8Array>

  constructor(folder: string, output: Map<string, Uint8Array>) {
    this.folder = folder
    this.output = output
    this.skin.appendSection("General", [
      { key: "SMA_Key9AZUserDefine", value: "1" },
      { key: "SMA_Key9FunUserDefine", value: "1" },
      { key: "SMA_Key26AZUserDefine", value: "1" },
      { key: "SMA_Key26FunUserDefine", value: "1" },
    ])
  }

  file(image: RgbaImage, name?: string): string {
    const key = `${image.width}x${image.height}:${contentHash(image.data)}`
    const candidates = this.images.get(key) ?? []
    const same = name ? undefined : candidates.find((entry) => entry.data.length === image.data.length && entry.data.every((byte, index) => byte === image.data[index]))
    if (same) return same.filename
    const filename = name ?? `bd${this.nextImage++}.png`
    this.output.set(`${this.folder}${filename}`, encodePng(image))
    this.images.set(key, [...candidates, { data: image.data, filename }])
    return filename
  }

  imageValue(slice: SliceImage, name?: string): string {
    const filename = this.file(slice.image, name)
    return slice.stretch ? `${filename},${slice.stretch.join(",")}` : filename
  }

  /** NORMAL/PRESSED plus the toggled (`_ON`) and disabled states Sogou also reads. */
  stateSection(section: string, pair: StylePair): boolean {
    const normal = pair.normal ?? (pair.color ? { image: solid(pair.color), stretch: [1, 7, 1, 7] as [number, number, number, number] } : undefined)
    if (!normal) return false
    const pressed = pair.pressed ?? (pair.pressedColor ? { image: solid(pair.pressedColor), stretch: [1, 7, 1, 7] as [number, number, number, number] } : normal)
    const normalValue = this.imageValue(normal)
    const pressedValue = this.imageValue(pressed)
    this.skin.appendSection(section, [
      { key: "NORMAL", value: normalValue },
      { key: "PRESSED", value: pressedValue },
      { key: "DISABLED", value: normalValue },
      { key: "NORMAL_ON", value: normalValue },
      { key: "PRESSED_ON", value: pressedValue },
    ])
    return true
  }

  write(): void {
    this.output.set(`${this.folder}phoneSkin.ini`, strToU8(this.skin.toString()))
    this.output.set(`${this.folder}keys.ini`, strToU8(this.keys.toString()))
  }
}

function bgSectionName(section: string, layout: string): string {
  const prefix = /^(py26|en26|num26)$/.test(ssfBoard(layout)) ? "SMA_Key26Bg_" : "SMA_Key9Bg_"
  return `${prefix}${section.replace(/^Key_/, "")}`
}

const MAIN_LAYOUTS = ["py_26", "py_9", "en_26", "en_9", "num_26", "num_9", "bh"]

function layoutRank(path: string): number {
  const main = MAIN_LAYOUTS.indexOf(path.split("/").pop()!.replace(/\.ini$/i, ""))
  if (main >= 0) return main
  return ssfBoard(path) === "other" ? MAIN_LAYOUTS.length + 1 : MAIN_LAYOUTS.length
}

function offsetValue(value: string | undefined): [number, number] | undefined {
  const offset = numbers(value)
  return offset.length === 2 && offset.every(Number.isFinite) ? [offset[0], offset[1]] : undefined
}

/**
 * Every image layer of a key drawn the way Baidu does (centred at its own size, then offset) and cut
 * to the area they cover, with that area as a Sogou FG_RECT (fractions of the key).
 */
function foreground(layers: Array<{ pair?: StylePair; offset: [number, number] }>, width: number, height: number, scale: number, blank = false): Foreground | undefined {
  // A layer may only have a pressed image (HL_IMG alone): nothing on the resting key, artwork while pressed.
  const images = layers.filter((layer) => layer.pair?.normal || layer.pair?.pressed)
  if ((!images.length && !blank) || width <= 0 || height <= 0 || width * height > MAX_PIXELS) return
  const draw = (pick: (pair: StylePair) => SliceImage | undefined) => images.reduce((canvas, { pair, offset }) => {
    const image = pick(pair!)?.image
    if (!image) return canvas
    return compositeImage(canvas, placeImage(image, width, height, Math.round((width - image.width) / 2 + offset[0]), Math.round((height - image.height) / 2 + offset[1])))
  }, { width, height, data: new Uint8Array(width * height * 4) } as RgbaImage)
  const normal = draw((pair) => pair.normal)
  const pressed = draw((pair) => pair.pressed ?? pair.normal)
  let [left, top, right, bottom] = [width, height, 0, 0]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4 + 3
      if (!normal.data[offset] && !pressed.data[offset]) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
    }
  }
  // Layers that draw nothing still hide the glyph a template would put there.
  if (right <= left || bottom <= top) [left, top, right, bottom] = [0, 0, 1, 1]
  const fraction = (value: number) => Number(value.toFixed(3))
  // Sogou images are in its own pixels, so a 480-wide Baidu skin's glyphs grow to match.
  const cut = (image: RgbaImage) => resizeImage(cropImage(image, left, top, right - left, bottom - top), Math.max(1, Math.round((right - left) * scale)), Math.max(1, Math.round((bottom - top) * scale)))
  return {
    normal: cut(normal),
    pressed: cut(pressed),
    rect: [left / width, top / height, right / width, bottom / height].map(fraction).join(","),
  }
}

/** Collects, per Sogou key class, the first Baidu key that reaches it. */
function sampleKeys(archive: SkinArchive, theme: Theme, warnings: string[]): Map<string, KeySample & { layout: string }> {
  const samples = new Map<string, KeySample & { layout: string }>()
  for (const orientation of ["port", "land"] as const) {
    const styles = new BaiduStyles(archive, theme, orientation, warnings)
    const prefix = `${theme}/skin/${orientation}/`
    const gen = archive.isText(`${prefix}gen.ini`) ? IniDocument.parse(archive.getText(`${prefix}gen.ini`)) : undefined
    const layouts = archive.names().filter((path) => path.startsWith(prefix) && /^[^/]+\.ini$/.test(path.slice(prefix.length)) && !path.endsWith("/gen.ini"))
    // Several boards share a Sogou class (`Key_Q`, `Key_Space`): the main pinyin boards decide it,
    // then the other boards Sogou styles per class, and symbol pages last.
    layouts.sort((a, b) => layoutRank(a) - layoutRank(b) || a.localeCompare(b))
    for (const path of layouts) {
      const layout = path.slice(prefix.length, -4)
      const document = IniDocument.parse(archive.getText(path))
      for (const section of document.sections().filter((name) => /^KEY\d+$/.test(name))) {
        const action = document.get(section, "CENTER")?.trim()
        if (!action) continue
        const binding = ssfKeyBinding(layout, action, orientation === "land")
        const name = binding.sections[0] ?? `${binding.defaults[0]}`
        if (samples.has(name)) continue
        const back = styles.resolve(document.get(section, "BACK_STYLE")) ?? { color: "0x00000000" }
        const foreIDs = document.get(section, "FORE_STYLE")?.split(",").map((value) => value.trim()).filter(Boolean) ?? []
        const offsets = document.get(section, "FORE_OFFSET")?.split(";") ?? []
        const positions = document.get(section, "POS_TYPE")?.split(",") ?? []
        const [, , width, height] = numbers(document.get(section, "VIEW_RECT"))
        const layers = foreIDs.map((id, index) => ({
          pair: styles.resolve(id),
          offset: offsetValue(offsets[index]) ?? offsetFromSection(gen, `OFFSET${positions[index]?.trim()}`, { width, height }) ?? [0, 0],
        }))
        const text = layers.find(({ pair }) => pair?.color && !pair.normal)?.pair
        // A Baidu key only shows what its foreground styles draw. With no text layer the artwork carries the
        // label (or the key has none), so Sogou's own glyph is covered even when no image is left to place.
        const drawsText = foreIDs.some((id) => styles.isText(id))
        const fore = width > 0 && height > 0 ? foreground(layers, Math.round(width), Math.round(height), styles.scale, !drawsText) : undefined
        samples.set(name, { layout, binding, back, fore, labelColor: text?.color, labelPressedColor: text?.pressedColor })
      }
    }
  }
  return samples
}

/**
 * 一个主题里所有按键背景的缩图函数。同一张百度图常被横屏、竖屏类以及共享默认背景类同时用到，
 * 只按这些类里最大的目标尺寸缩一次：各 section 继续引用同一个文件。若按每个类各缩一次，
 * 同样的图案会在包里存好几份，总大小反而变大。
 */
function backgroundFit(samples: Map<string, KeySample & { layout: string }>, keySizes?: Map<string, SogouKeySize>): (pair: StylePair) => StylePair {
  const targets = new Map<string, SogouKeySize>()
  const keys = new WeakMap<SliceImage, string>()
  const imageKey = (slice: SliceImage) => {
    let key = keys.get(slice)
    if (key === undefined) {
      key = `${slice.image.width}x${slice.image.height}:${contentHash(slice.image.data)}`
      keys.set(slice, key)
    }
    return key
  }
  const grow = (slice: SliceImage | undefined, target: SogouKeySize | undefined) => {
    if (!slice || !target) return
    const key = imageKey(slice)
    const previous = targets.get(key)
    targets.set(key, [Math.max(previous?.[0] ?? 0, target[0]), Math.max(previous?.[1] ?? 0, target[1])])
  }
  for (const [section, sample] of samples) {
    grow(sample.back.normal, keySizes?.get(section))
    grow(sample.back.pressed, keySizes?.get(section))
  }
  return (pair) => ({
    ...pair,
    normal: pair.normal && fitSlice(pair.normal, targets.get(imageKey(pair.normal))),
    pressed: pair.pressed && fitSlice(pair.pressed, targets.get(imageKey(pair.pressed))),
  })
}

/**
 * Where a theme keeps its keyboard and candidate bar styles: INI skins in gen.ini and its `.cnd`,
 * skins converted from BDA in each layout's own [PANEL] / [CAND].
 */
function styleSources(archive: SkinArchive, theme: Theme) {
  const parse = (path: string) => archive.isText(path) ? [IniDocument.parse(archive.getText(path))] : []
  const root = `${theme}/skin/port/`
  const gen = parse(`${root}gen.ini`)
  const candName = gen[0]?.get("CAND", "LAYOUT_NAME")?.trim()
  const layouts = [...parse(`${root}py_26.ini`), ...parse(`${root}py_9.ini`)]
  const candidate = candName ? parse(`${root}${candName}.cnd`) : []
  return { general: gen[0], candidate: candidate[0], layouts, panel: [...gen, ...layouts], cand: [...candidate, ...layouts] }
}

/** The first style among `documents` that actually resolves (a copied base gen.ini may name a missing one). */
function firstStyle(styles: BaiduStyles, documents: IniDocument[], section: string, key: string, highlighted = false): StylePair | undefined {
  for (const document of documents) {
    const style = styles.resolve(document.get(section, key)?.trim())
    if (highlighted && style?.pressed) return { ...style, normal: style.pressed }
    if (style?.normal || style?.color) return style
  }
}

/** Stacks the candidate bar strip above the keyboard panel the way Sogou's single background does. */
function keyboardBackground(styles: BaiduStyles, archive: SkinArchive, theme: Theme, warnings: string[], android: boolean): { background?: RgbaImage; bar?: RgbaImage } {
  const sources = styleSources(archive, theme)
  const fill = (pair: StylePair | undefined, height: number) => {
    if (pair?.normal) return resizeImage(pair.normal.image, SOGOU_WIDTH, height)
    return pair?.color ? resizeImage(solid(pair.color), SOGOU_WIDTH, height) : undefined
  }
  const native = hasIosToolbarGeometry(sources.panel[0], sources.cand[0])
  // Native toolbar artwork follows the 1080-wide Sogou skeleton, not the older 126/720 image canvas.
  const barHeight = native ? 120 : SOGOU_BAR_HEIGHT
  const panelHeight = native ? 642 : SOGOU_KEYBOARD_HEIGHT
  const panel = fill(firstStyle(styles, sources.panel, "PANEL", "BACK_STYLE"), panelHeight)
  const height = native ? Math.max(1, Math.min(barHeight,
    Math.round(resolveCandidateRect(sources.cand[0], sources.panel[0]).height * styles.scale))) : SOGOU_BAR_HEIGHT
  let bar = fill(firstStyle(styles, sources.cand, "CAND", "BACK_STYLE", android), height)
  if (bar && height !== barHeight) {
    const input = firstStyle(styles, sources.panel, "SCAND", "BACK_STYLE")
    const under = fill(input ?? firstStyle(styles, sources.panel, "PANEL", "BACK_STYLE"), barHeight)
    const y = input ? barHeight - height : Math.floor((barHeight - height) / 2)
    const placed = placeImage(bar, SOGOU_WIDTH, barHeight, 0, y)
    bar = under ? compositeImage(under, placed) : placed
    warnings.push("搜狗工具栏高度由客户端原生布局决定；已按百度的可见高度保留背景图案比例，剩余区域填充输入区或键盘背景")
  }
  if (!panel) return { bar }
  // CandidateView draws bar.png over RootView; its strip stays transparent to avoid doubling alpha.
  return { background: placeImage(panel, SOGOU_WIDTH, barHeight + panelHeight, 0, barHeight), bar }
}

function candidateColors(archive: SkinArchive, theme: Theme, styles: BaiduStyles): StylePair | undefined {
  return firstStyle(styles, styleSources(archive, theme).cand, "CAND", "FORE_STYLE")
}

function writeInputBackground(archive: SkinArchive, theme: Theme, styles: BaiduStyles, writer: StatusWriter): void {
  const { general, candidate, layouts } = styleSources(archive, theme)
  const inline = archive.format === "bdi"
  const id = candidateInputBackgroundStyle(general, candidate, inline, layouts[0])
  const style = styles.resolve(id) ?? styles.resolve(general?.get("SCAND", "BACK_STYLE"))
  // The popup fills with a nonzero configured color before considering its image.
  if (style?.color && (style.color !== "0x00000000" || !style.normal)) {
    writer.skin.appendSection("ComposingView", [{ key: "BG_STYLE", value: "2" }, { key: "BG_COLOR", value: style.color }])
  } else if (style?.normal) {
    const { image } = style.normal
    const height = Math.max(1, Math.round(image.height * (style.normal.stretch ? 1 : styles.scale)))
    if (SOGOU_WIDTH * height > MAX_PIXELS) return
    const row = resizeImage(image, SOGOU_WIDTH, height)
    writer.skin.appendSection("VPA_Bar", [{ key: "BG_IMAGE", value: writer.file(row) }])
  }
}

/** Match toolbar actions, not slot numbers: Baidu skins can reorder their icons. */
function toolbarImages(archive: SkinArchive, theme: Theme, styles: BaiduStyles, writer: StatusWriter): void {
  const names: Record<string, string> = {
    F31: "logo.png", F7: "ime_function_expression.png", F13: "ime_function_switch.png",
    F72: "ime_function_voice.png", F82: "ime_function_sousou.png", F68: "ime_function_fanlingxi.png", F8: "close.png",
  }
  for (const document of styleSources(archive, theme).cand) {
    for (const section of document.sections().filter((name) => /^ICON\d+$/.test(name))) {
      const name = names[document.get(section, "KEY")?.trim() ?? ""]
      const pair = styles.resolve(document.get(section, "FORE_STYLE"))
      if (!name || !pair?.normal) continue
      for (const [slice, filename] of [[pair.normal, name], [pair.pressed ?? pair.normal, name.replace(/\.png$/, "_p.png")]] as const) {
        // Non-stretch slices still use Baidu layout pixels; Sogou icons use 1080-wide pixels.
        const scale = slice.stretch ? 1 : styles.scale
        writer.file(resizeImage(slice.image, Math.max(1, Math.round(slice.image.width * scale)), Math.max(1, Math.round(slice.image.height * scale))), filename)
      }
    }
  }
  const root = `${theme}/skin/res/logo/`
  const plist = archive.getBytes(`${root}com.baidu.inputmethod.toolbarMenuItems.plist`)
  const menu = plist && parseXmlPlist(plist)
  const nativeNames: Record<string, string> = {
    '19': names.F7, '17': names.F13, '23': names.F72, '26': names.F82,
    '18': "ime_function_textedit.png", '35': "ime_function_clipboard.png", '45': names.F68,
  }
  const sources = styleSources(archive, theme)
  const containers = sources.cand.flatMap((document) => {
    const { width, height } = resolveCandidateRect(document, sources.panel[0])
    return previewItems(document, width, height).filter(({ center, rect }) => center === "F14"
      && rect.x < width && rect.x + rect.width > 0 && rect.y < height && rect.y + rect.height > 0)
      .map(({ rect }) => rect)
  })
  const atlas = "logo/pop_menu_icons"
  if (archive.format !== "bdi" && containers.length && archive.isText(`${root}pop_menu_icons.til`)) {
    const tiles = IniDocument.parse(archive.getText(`${root}pop_menu_icons.til`))
    for (const [index, , id] of TOOLBAR_FUNCTIONS) {
      if (id === "45" || !tiles.get(`IMG${index}`, "SOURCE_RECT")) continue // Android 62 is 次遇, not AI侃侃.
      const image = styles.slice(`${atlas},${index}`)?.image
      if (!image) continue
      const slot = { x: 0, y: 0, width: Math.min(...containers.map(({ width }) => width)), height: Math.min(...containers.map(({ height }) => height)) }
      const drawn = toolbarImageRect({ source: [0, 0, image.width, image.height], imagePath: `${root}pop_menu_icons.png` }, slot, 0)
      const artwork = resizeImage(image, Math.max(1, Math.round(drawn.width * styles.scale)), Math.max(1, Math.round(drawn.height * styles.scale)))
      writer.file(artwork, nativeNames[id])
      writer.file(artwork, nativeNames[id].replace(/\.png$/, "_p.png"))
      delete nativeNames[id]
    }
  }
  for (const value of Array.isArray(menu) ? menu : []) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const filename = nativeNames[String(value.Name)]
    const states = (value.Images as { Normal?: { Normal?: string; Highlight?: string } } | undefined)?.Normal
    if (!filename || !states?.Normal) continue
    for (const [name, output] of [[states.Normal, filename], [states.Highlight ?? states.Normal, filename.replace(/\.png$/, "_p.png")]]) {
      const bytes = [name, `${name}_iphone@3x.png`, `${name}.png`].map((name) => archive.getBytes(`${root}${name}`)).find(Boolean)
      if (!bytes) continue
      let image: RgbaImage
      try { image = decodePng(bytes) } catch { continue }
      const scale = Math.min(1, Math.min(...containers.map(({ height }) => height)) / image.height) * styles.scale
      writer.file(resizeImage(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale))), output)
    }
  }
}

function convertAnimations(archive: SkinArchive, theme: Theme, writer: StatusWriter, folder: string, output: Map<string, Uint8Array>, warnings: string[], handledGifs?: ReadonlySet<string>): void {
  const animations = IniDocument.parse("")
  const chosen = new Set<string>()
  for (const orientation of ["port", "land"] as const) {
    const prefix = `${theme}/skin/${orientation}/`
    const animationPaths = [`${theme}/skin/res/anim.ini`, `${prefix}res/anim.ini`].filter(path => archive.isText(path))
    if (!animationPaths.length) continue
    const sourceAnimations = IniDocument.parse("")
    for (const path of animationPaths) {
      const document = IniDocument.parse(archive.getText(path))
      for (const section of document.sections()) {
        if (!sourceAnimations.sections().includes(section)) sourceAnimations.appendSection(section, [])
        for (const { key, value } of document.entries(section)) sourceAnimations.set(section, key, value)
      }
    }
    const styles = new BaiduStyles(archive, theme, orientation, warnings)
    const motion = new BaiduSsfMotion(sourceAnimations, styles.styles, warnings, styles.scale, id => {
      const slice = styles.resolve(id)?.normal
      if (!slice) return
      const image = slice.image
      const scale = slice.stretch ? 1 : styles.scale
      const scaled = resizeImage(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)))
      return { file: writer.file(scaled), width: scaled.width, height: scaled.height }
    }, animations, handledGifs)
    const gen = archive.isText(`${prefix}gen.ini`) ? IniDocument.parse(archive.getText(`${prefix}gen.ini`)) : undefined
    const fallbackSize = numbers(gen?.get("PANEL", "SIZE"))
    const layouts = archive.names().filter(path => path.startsWith(prefix) && /^[^/]+\.ini$/.test(path.slice(prefix.length)) && !path.endsWith("/gen.ini"))
      .sort((a, b) => layoutRank(a) - layoutRank(b) || a.localeCompare(b))
    for (const path of layouts) {
      const layout = IniDocument.parse(archive.getText(path))
      const panelSize = numbers(layout.get("PANEL", "SIZE"))
      const [boardWidth, boardHeight] = panelSize.length === 2 ? panelSize : fallbackSize
      for (const section of layout.sections().filter(name => /^KEY\d+$/.test(name))) {
        const action = layout.get(section, "CENTER")?.trim()
        if (!action) continue
        const keyClass = ssfKeyBinding(path.slice(prefix.length, -4), action, orientation === "land").sections[0]
        if (!keyClass || chosen.has(keyClass)) continue
        const [, , width, height] = numbers(layout.get(section, "VIEW_RECT"))
        if (!(width > 0 && height > 0 && boardWidth > 0 && boardHeight > 0)) continue
        chosen.add(keyClass)
        const style = motion.press(layout, section, { width, height }, { width: boardWidth, height: boardHeight })
        if (style) {
          if (!writer.keys.sections().includes(keyClass)) writer.keys.appendSection(keyClass, [])
          writer.keys.set(keyClass, "ANIM_STYLE", style)
        }
      }
    }
  }
  if (animations.sections().length) output.set(`${folder}anim.ini`, strToU8(animations.toString()))
}

function convertTheme(archive: SkinArchive, theme: Theme, folder: string, output: Map<string, Uint8Array>, warnings: string[], android: boolean, animations: boolean, keySizes?: Map<string, SogouKeySize>, op?: IniDocument, statusName?: string): void {
  const styles = new BaiduStyles(archive, theme, "port", warnings)
  const writer = new StatusWriter(folder, output)
  const samples = sampleKeys(archive, theme, warnings)
  const fitBack = backgroundFit(samples, keySizes)
  const defaults = new Set<string>()
  // Sogou has no per-key text colour: a key's label takes its class's TextStyle (through the FG_STYLE
  // the app gives the key), so each class gets the colour most of its keys use.
  const labelColors = new Map<string, Map<string, number>>()
  for (const [section, sample] of samples) {
    const isDefault = !sample.binding.sections.length
    const bgName = isDefault ? section : bgSectionName(section, sample.layout)
    const back = fitBack(sample.back)
    if (!writer.stateSection(bgName, back)) continue
    for (const fallback of sample.binding.defaults) {
      if (defaults.has(fallback) || samples.has(fallback)) continue
      defaults.add(fallback)
      writer.stateSection(fallback, back)
    }
    if (isDefault) continue
    writer.skin.appendSection(section, [{ key: "BG_IMAGES", value: bgName }])
    if (sample.labelColor) {
      const style = ssfClassTextStyles(sample.binding, ssfQwerty(sample.layout))[0]
      const colors = labelColors.get(style) ?? new Map<string, number>()
      const pair = `${sample.labelColor},${sample.labelPressedColor ?? sample.labelColor}`
      labelColors.set(style, colors.set(pair, (colors.get(pair) ?? 0) + 1))
    }
    if (sample.fore) {
      const foreName = `Foground_${section}`
      writer.keys.appendSection(section, [
        { key: "FG_IMAGES", value: foreName },
        { key: "FG_RECT", value: sample.fore.rect },
      ])
      const target = keySizes?.get(section)
      const normal = writer.file(fitImage(sample.fore.normal, target))
      const pressed = writer.file(fitImage(sample.fore.pressed, target))
      writer.keys.appendSection(foreName, [
        { key: "NORMAL", value: normal },
        { key: "PRESSED", value: pressed },
        { key: "DISABLED", value: normal },
        { key: "NORMAL_ON", value: normal },
        { key: "PRESSED_ON", value: pressed },
      ])
    }
  }

  for (const [style, colors] of labelColors) {
    const [normal, pressed] = [...colors].sort((a, b) => b[1] - a[1])[0][0].split(",")
    writer.skin.appendSection(style, [{ key: "TEXT_COLOR", value: normal }, { key: "TEXT_COLOR_PRESSED", value: pressed }])
  }

  const { background, bar } = keyboardBackground(styles, archive, theme, warnings, android)
  if (background) writer.skin.appendSection("RootView", [{ key: "BG_STYLE", value: "1" }, { key: "BG_IMAGE", value: writer.file(background, "bg.png") }])
  else warnings.push(`${theme === "dark" ? "深色" : "浅色"}外观没有可转换的键盘背景`)
  if (bar) {
    writer.skin.appendSection("BgCandidate1", [{ key: "NORMAL", value: writer.file(bar, "bar.png") }])
    for (const view of ["CandidateView", "CandidateViewLand"]) {
      writer.skin.appendSection(view, [{ key: "BG_STYLE", value: "1" }, { key: "BG_IMAGE", value: "BgCandidate1" }])
    }
  }
  const candidate = candidateColors(archive, theme, styles)
  if (candidate?.color) {
    writer.skin.appendSection("TextStyle_Candidate", [{ key: "TEXT_COLOR", value: candidate.color }])
    writer.skin.appendSection("TextStyle_Candidate_Highlight", [{ key: "TEXT_COLOR", value: candidate.pressedColor ?? candidate.color }])
  }
  writeInputBackground(archive, theme, styles, writer)
  toolbarImages(archive, theme, styles, writer)
  // The 9-key symbol column is Sogou's candidate code view.
  const nine = `${theme}/skin/port/py_9.ini`
  const list = archive.isText(nine) ? IniDocument.parse(archive.getText(nine)) : undefined
  // A board's [LIST] usually only places the column; its styles are inherited from gen.ini.
  const listStyle = (key: string) => firstStyle(styles, [...(list ? [list] : []), ...styleSources(archive, theme).panel], "LIST", key)
  const listBack = listStyle("BACK_STYLE")
  const listCell = listStyle("CELL_STYLE")
  const codeView = [
    ...(listBack && writer.stateSection("BgCodeView", listBack) ? [{ key: "BG_IMAGE", value: "BgCodeView" }] : []),
    ...(listCell && writer.stateSection("BgCodeViewCell", listCell) ? [{ key: "BG_IMAGES", value: "BgCodeViewCell" }] : []),
  ]
  if (codeView.length) writer.skin.appendSection("CandidateCodeView", codeView)
  const listText = listStyle("FORE_STYLE")?.color
  if (listText) writer.skin.appendSection("TextStyle_Text", [{ key: "TEXT_COLOR", value: listText }])
  if (animations) convertAnimations(archive, theme, writer, folder, output, warnings, op && collectBaiduBacklightOp(archive, theme, folder, statusName, output, op, warnings))
  writer.write()
}

function infoValue(archive: SkinArchive, key: string): string | undefined {
  const bytes = archive.getBytes("Info.txt")
  return bytes ? new TextDecoder().decode(bytes).match(new RegExp(`^\\uFEFF?${key}=(.*)$`, "mi"))?.[1].trim() : undefined
}

/** Panel-level sounds; Sogou only has the per-key-class `sound`, so converting drops these. */
const PANEL_SOUND_FIELDS = ["PANEL_SHOW_SOUND_PATH", "PANEL_HIDE_SOUND_PATH"]

/** Sogou has one default sound plus per-key-class overrides; map Baidu layout keys to that table. */
async function soundFiles(archive: SkinArchive, themes: Theme[], output: Map<string, Uint8Array>, warnings: string[]): Promise<void> {
  const names = archive.names()
  const copied = new Map<string, { name: string; bytes: Uint8Array }>()
  const byName = new Map<string, Uint8Array>()
  const copySound = async (theme: Theme, orientation: "port" | "land", filename: string) => {
    const source = soundPathForFilename(names, theme, orientation, filename)
    if (!source) {
      warnings.push(`${theme}/skin/${orientation}/res/${filename} 不存在，无法转换按键音`)
      return
    }
    const previous = copied.get(source)
    if (previous) return previous
    try {
      const wav = await soundAsWav(archive.getBytes(source)!)
      const stem = (source.split("/").pop() ?? filename).replace(/\.[^.]+$/, "")
      let name = stem
      let suffix = 0
      while (byName.has(name) && (byName.get(name)!.length !== wav.length || !byName.get(name)!.every((byte, index) => byte === wav[index]))) {
        suffix++
        name = `${stem}_${theme}_${orientation}${suffix > 1 ? `_${suffix}` : ""}`
      }
      byName.set(name, wav)
      output.set(`default/${name}.wav`, wav)
      const result = { name, bytes: wav }
      copied.set(source, result)
      return result
    } catch (error) {
      warnings.push(`${source} 无法转换为 WAV（${error instanceof Error ? error.message : error}），已省略`)
    }
  }
  const defaults = new Map<Theme, { name: string; bytes: Uint8Array }>()
  const keySounds = new Map<string, { name: string; bytes: Uint8Array; theme: Theme; priority: number }>()
  for (const theme of themes) {
    for (const orientation of ["port", "land"] as const) {
      const prefix = `${theme}/skin/${orientation}/`
      const genPath = `${prefix}gen.ini`
      const gen = archive.isText(genPath) ? IniDocument.parse(archive.getText(genPath)) : undefined
      const styles = new BaiduStyles(archive, theme, orientation, warnings).styles
      // Sogou plays one sound per key class; a Baidu palette's panel show/hide sounds have nowhere to go.
      if (PANEL_SOUND_FIELDS.some((field) => styles.sections().some((section) => /^STYLE\d+$/.test(section) && styles.get(section, field)?.trim()))) {
        warnings.push("面板显示/隐藏音效在搜狗皮肤中没有对应，已忽略")
      }
      const soundForStyle = async (id: string | undefined) => {
        const filename = id && styles.get(`STYLE${id.split(",")[0].trim()}`, "PRESS_SOUND_PATH")?.trim()
        return filename ? copySound(theme, orientation, filename.split(/[\\/]/).pop()!) : undefined
      }
      const layouts = names.filter((path) => path.startsWith(prefix) && /^[^/]+\.ini$/i.test(path.slice(prefix.length)) && !/^gen\.ini$/i.test(path.slice(prefix.length)))
        .sort((a, b) => layoutRank(a) - layoutRank(b) || a.localeCompare(b))
        .map((path) => ({ path, layout: IniDocument.parse(archive.getText(path)) }))
      // Without a gen.ini default (BDA exports write it per layout), the main board's panel sound is Sogou's [Key].
      const generalID = gen?.get("PANEL", "SOUND_STYLE")?.trim()
        || layouts.map(({ layout }) => layout.get("PANEL", "SOUND_STYLE")?.trim()).find(Boolean)
      const fallback = await soundForStyle(generalID)
      if (fallback && !defaults.has(theme)) defaults.set(theme, fallback)
      for (const { path, layout } of layouts) {
        const layoutName = path.slice(prefix.length, -4)
        const panelID = layout.get("PANEL", "SOUND_STYLE")?.trim()
        const panelSound = panelID && panelID !== generalID ? await soundForStyle(panelID) : undefined
        for (const section of layout.sections().filter((name) => /^KEY\d+$/.test(name))) {
          const action = layout.get(section, "CENTER")?.trim()
          if (!action) continue
          const binding = ssfKeyBinding(layoutName, action, orientation === "land")
          const explicit = layout.get(section, "SOUND_STYLE")?.trim()
          const priority = explicit ? 2 : panelSound ? 1 : 0
          const key = binding.sections[0]
          // A key Sogou has no section for would only leave the copied file unreferenced in the package.
          if (!key || !priority) continue
          const sound = explicit ? await soundForStyle(explicit) : panelSound
          if (!sound) continue
          const previous = keySounds.get(key)
          if (!previous || priority > previous.priority) keySounds.set(key, { ...sound, theme, priority })
          else if (priority === previous.priority && (previous.bytes.length !== sound.bytes.length || !previous.bytes.every((byte, index) => byte === sound.bytes[index]))) {
            warnings.push(`${key} 在百度布局中配置了不同按键音，搜狗只能保留优先布局的音效`)
          }
        }
      }
    }
  }

  const fallback = themes.map((theme) => defaults.get(theme)).find(Boolean)
  const defaultConflict = themes.map((theme) => defaults.get(theme)).filter((sound): sound is { name: string; bytes: Uint8Array } => Boolean(sound))
    .some((sound) => sound.bytes.length !== fallback?.bytes.length || !sound.bytes.every((byte, index) => byte === fallback?.bytes[index]))
  if (defaultConflict) warnings.push("百度白天和夜间的默认按键音不同，搜狗格式只有一份默认音效，已优先使用白天音效")
  const sounds = IniDocument.parse("")
  sounds.appendSection("General", [{ key: "SUPPORT_SCREEN", value: String(SOGOU_WIDTH) }, { key: "VERSION", value: "1" }])
  if (fallback) sounds.appendSection("Key", [{ key: "sound", value: fallback.name }])
  for (const [section, sound] of keySounds) {
    if (fallback && sound.bytes.length === fallback.bytes.length && sound.bytes.every((byte, index) => byte === fallback.bytes[index])) continue
    sounds.appendSection(section, [{ key: "sound", value: sound.name }])
  }
  if (fallback || keySounds.size) output.set("default/sound_android.ini", strToU8(sounds.toString()))
}
/** 可选的 `keySizes` 是官方骨架里每个按键类的显示尺寸；不传时按原图尺寸输出。 */
type BaiduToSsfOptions = { animations?: boolean; keySizes?: Map<string, SogouKeySize> }

/** Converts a Baidu BDS/BDI skin to Sogou `.ssf` bytes. */
export async function convertBaiduToSsf(
  archive: SkinArchive,
  options: BaiduToSsfOptions = {},
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  if (archive.format === "bda") throw new Error("BDA 需要先转换为 BDS 再导出搜狗皮肤")
  const android = skinPlatform(archive) === "android"
  if (archive.format === "bdi") archive = SkinArchive.open(await archive.packagedBytesAsync("bds"), "bds")
  const warnings: string[] = []
  const output = new Map<string, Uint8Array>()
  const themes = (["light", "dark"] as const).filter((theme) =>
    ["res", "port/res", "land/res"].some((root) => archive.isText(`${theme}/skin/${root}/default.css`)))
  if (!themes.length) throw new Error("皮肤缺少 res/default.css，无法转换")
  const dual = themes.length > 1
  const op = IniDocument.parse("")
  for (const theme of themes) convertTheme(archive, theme, dual ? `${SOGOU_WIDTH}/${STATUS[theme]}/` : `${SOGOU_WIDTH}/`, output, warnings, android, options.animations !== false, options.keySizes, op, dual ? STATUS[theme] : undefined)
  if (op.sections().length) output.set("op.ini", strToU8(op.toString()))

  const name = infoValue(archive, "Name") || "百度皮肤"
  const author = infoValue(archive, "Author") ?? ""
  const preview = archive.getBytes("demo.png")
  if (preview) output.set("square_preview.png", preview)
  output.set("phoneTheme.ini", strToU8([
    "[General]",
    "skin_type=1",
    `skin_name=${name}`,
    `skin_author=${author}`,
    "skin_version=10000",
    `supports-screens=${SOGOU_WIDTH}`,
    ...(preview ? ["preview_square=square_preview.png"] : []),
    "",
  ].join("\n")))
  if (dual) {
    output.set("time.ini", strToU8([
      "[General]", `SUPPORT_SCREEN=${SOGOU_WIDTH}`, "VERSION=1",
      `[${SOGOU_WIDTH}]`, "LOOP_TYPE=1", "STATUS_LIST=status1,status2",
      "[status1]", "START=7", "END=18",
      "[status2]", "START=0,19", "END=6,23", "",
    ].join("\n")))
  }
  await soundFiles(archive, themes, output, warnings)
  return { bytes: zipSync(Object.fromEntries(withDirectoryEntries(output)), { level: 6 }), warnings: [...new Set(warnings)] }
}
