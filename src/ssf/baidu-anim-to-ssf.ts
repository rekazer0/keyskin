// Legacy Baidu press effects mapped to Sogou's ObjectAnimator / decoration syntax and op.ini backlight.
import { IniDocument } from "../ini.ts"
import { decodeGifRgbaFrames } from "../gif-encode.ts"
import { legacyAnimationValueParts } from "../legacy-animation.ts"
import { encodePng } from "../png-codec.ts"
import type { SkinArchive } from "../skin.ts"
import { createSsfBacklightClip, setSsfKeyBacklight, ssfBacklightBoardKind, ssfBacklightKeyCode } from "./ssf-backlight.ts"
import type { SsfTheme } from "./ssf-package.ts"

type Size = { width: number; height: number }
type Picture = { file: string; width: number; height: number }
const ANCHORS = [[50, 50], [0, 50], [50, 0], [100, 50], [50, 100], [0, 0], [100, 0], [0, 100], [100, 100]]

export class BaiduSsfMotion {
  readonly output: IniDocument
  private next = 0
  private animations: IniDocument
  private styles: IniDocument
  private warnings: string[]
  private scale: number
  private picture: (style: string) => Picture | undefined
  private handledGifs?: ReadonlySet<string>
  constructor(animations: IniDocument, styles: IniDocument, warnings: string[], scale: number,
    picture: (style: string) => Picture | undefined, output: IniDocument, handledGifs?: ReadonlySet<string>) {
    this.animations = animations
    this.styles = styles
    this.warnings = warnings
    this.scale = scale
    this.picture = picture
    this.output = output
    this.handledGifs = handledGifs
    this.next = output.sections().length
  }

  private add(prefix: string, fields: Record<string, string>): string {
    const name = `${prefix}_${++this.next}`
    this.output.appendSection(name, Object.entries(fields).map(([key, value]) => ({ key, value })))
    return name
  }

  private values(value: string | undefined, fallback: number[]): number[] {
    if (value === undefined) return fallback
    return legacyAnimationValueParts(value).map((part, index) => {
      const random = part.match(/^rand\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/i)
      if (random) {
        this.warnings.push("百度动效的 rand() 随机取值在搜狗关键帧中使用区间中点")
        return (Number(random[1]) + Number(random[2])) / 2
      }
      return Number.isFinite(Number(part)) ? Number(part) : fallback[index] ?? fallback[0] ?? 0
    })
  }

  private animation(id: string, size: Size, board: Size, active = new Set<string>()): { animation?: string; pivot?: number; objects: string[] } {
    const section = `ANIM${id}`
    if (active.has(id) || active.size >= 32 || !this.animations.sections().includes(section)) {
      this.warnings.push(`百度动画 ${section} 缺失、循环引用或嵌套过深，已跳过`)
      return { objects: [] }
    }
    const seen = new Set(active).add(id)
    const get = (key: string) => this.animations.get(section, key)?.trim()
    if (get("BUILD_LIST") !== undefined) {
      if (get("DELAY") || get("REPEAT_CNT") && get("REPEAT_CNT") !== "1" || get("REPEAT_MODE") === "1") this.warnings.push(`${section} 的组合延迟/循环在搜狗组合中无法完整表达`)
      const children = get("BUILD_LIST")!.split(",").map(value => value.trim()).filter(Boolean)
        .map(child => this.animation(child, size, board, seen))
      const animations = children.flatMap(child => child.animation ? [child.animation] : [])
      const pivots = new Set(children.flatMap(child => child.pivot === undefined ? [] : [child.pivot]))
      if (pivots.size > 1) this.warnings.push(`${section} 的子动画锚点不同，搜狗组合沿用第一个锚点`)
      return { animation: animations.length ? this.add("Anim", { ANIM_SET: animations.join(","), PLAY_METHOD: get("BUILD_METHOD") === "0" ? "0" : "1" }) : undefined,
        pivot: [...pivots][0], objects: children.flatMap(child => child.objects) }
    }
    if (get("ANIM_PATH") !== undefined || get("SOURCE_FILE") !== undefined || get("CATEGORY") === "2") {
      const file = (get("ANIM_PATH") ?? get("SOURCE_FILE"))?.trim()
      if (!file || !this.handledGifs?.has(file)) {
        this.warnings.push(`${section} 的 GIF 帧动画在搜狗按键动效中没有等价字段，已跳过：${file ?? "未指定文件"}`)
      }
      return { objects: [] }
    }
    if (get("CATEGORY") === "3" || get("PARTICLE_IMAGE") !== undefined) return { objects: this.particles(section, size) }
    const type = Number(get("TYPE") ?? 0)
    if (![0, 1, 2, 3, 4].includes(type)) {
      this.warnings.push(`${section} 的 TYPE=${type} 动效在搜狗没有等价变换，已跳过`)
      return { objects: [] }
    }
    if (type === 3) this.warnings.push(`${section} 的目标区域缩放转换为搜狗整体缩放`)
    const defaults = type === 0 ? [255] : type === 3 || type === 4 ? [100, 100] : [0, 0]
    const from = this.values(get(type === 2 && get("FROM_PX") !== undefined ? "FROM_PX" : "FROM"), defaults)
    const to = this.values(get(type === 2 && get("TO_PX") !== undefined ? "TO_PX" : "TO"), defaults)
    const tracks = (type === 2 || type === 3 || type === 4 ? [0, 1] : [0]).map(axis => {
      const convert = (values: number[], pixel: boolean) => {
        const value = values[axis] ?? values[0]
        if (type === 3 || type === 4) return value / 100
        if (type !== 2) return value
        const length = axis ? size.height : size.width
        const pixels = pixel ? value : value * length / 100
        const share = pixels / ((axis ? board.height : board.width) || 1)
        return Math.abs(share) <= 1 ? share : pixels * this.scale
      }
      return this.add("Keyframe", { TIME: "0,1", VALUE: `${convert(from, get("FROM_PX") !== undefined)},${convert(to, get("TO_PX") !== undefined)}` })
    })
    const easing = get("INTPOL") ?? "0"
    if (!/^[0-4]$/.test(easing)) this.warnings.push(`${section} 的插值器 ${easing} 无法映射，沿用匀速`)
    const repeat = get("REPEAT_CNT")
    const repeatNumber = Number(repeat ?? 1)
    const repeatCount = Number.isFinite(repeatNumber) ? Math.max(1, repeatNumber) : 1
    const animation = this.add("Anim", {
      TYPE: String(({ 0: 4, 1: 3, 2: 1, 3: 2, 4: 2 } as Record<number, number>)[type]),
      DURATION: get("DURATION") ?? "0", START_DELAY: get("DELAY") ?? "0", KEYFRAME: tracks.join(","),
      INTERPOLATOR: easing === "4" ? "6" : /^[0-3]$/.test(easing) ? easing : "0",
      REPEAT_COUNT: repeat?.toLowerCase() === "inf" ? "-1" : String(repeatCount * (get("REPEAT_MODE") === "1" ? 2 : 1) - 1),
      REPEAT_MODE: get("REPEAT_MODE") === "1" ? "2" : "1",
    })
    if (get("REMOVE") === "0") this.warnings.push(`${section} 的结束保持状态在搜狗按键动画中无法保留`)
    let pivot = this.values(get("PIVOT"), [50, 50])
    if (get("PIVOT_PX") !== undefined) pivot = this.values(get("PIVOT_PX"), [size.width / 2, size.height / 2]).map((value, axis) => value / (axis ? size.height : size.width) * 100)
    const anchor = ANCHORS.findIndex(([x, y]) => x === pivot[0] && y === (pivot[1] ?? pivot[0]))
    if (anchor < 0 && [1, 3, 4].includes(type)) this.warnings.push(`${section} 的自定义锚点在搜狗转为中心锚点`)
    return { animation, pivot: anchor < 0 ? 0 : anchor, objects: [] }
  }

  private particles(section: string, size: Size): string[] {
    const get = (key: string) => this.animations.get(section, key)?.trim()
    const range = (key: string, fallback: number) => {
      const pair = this.values(get(key), [fallback, fallback])
      if (pair.length > 1 && pair[0] !== pair[1]) this.warnings.push(`${section} 的 ${key} 随机范围在搜狗装饰动效中使用中点`)
      return pair.length > 1 ? (pair[0] + pair[1]) / 2 : pair[0]
    }
    const images = (get("PARTICLE_IMAGE") ?? "").split(",").map(value => value.trim()).filter(Boolean)
    const pictures = images.flatMap(style => this.picture(style) ?? [])
    if (!pictures.length) {
      this.warnings.push(`${section} 缺少粒子图片，已跳过`)
      return []
    }
    const life = Math.max(1, range("LIFE", 1000))
    const region = this.values(get("EMIT_REGION"), [0, 0, 1, 1])
    const configured = Number(get("TOTAL_NUMBER") ?? 1)
    if (!Number.isFinite(configured)) { this.warnings.push(`${section} 的粒子数量无效，已跳过`); return [] }
    const total = Math.min(256, Math.max(1, Math.floor(configured)))
    if (get("REPEAT_CNT") && get("REPEAT_CNT") !== "1" || get("MIRROR_UP") && get("MIRROR_UP") !== "0") this.warnings.push(`${section} 的粒子循环/父层镜像无法完整转换`)
    this.warnings.push(`${section} 的粒子发射转换为搜狗装饰动效，持续发射和结束移除语义为近似效果`)
    if (Number(get("TOTAL_NUMBER")) > 256) this.warnings.push(`${section} 的粒子超过 256 个，搜狗导出限制为 256 个`)
    if (get("PARTICLE_PATH")) this.warnings.push(`${section} 的复杂粒子路径无法转换为搜狗抛物轨迹`)
    const velocity = range("VELOCITY", 0) * this.scale
    const acceleration = range("ACCELERATION", 0) * this.scale
    const radians = (key: string) => range(key, 0) * Math.PI / 180
    const velocityAngle = radians("VELOCITY_DIRECTION")
    const accelerationAngle = radians("ACCELERATION_DIRECTION")
    return Array.from({ length: total }, (_, index) => {
      const delay = get("EMIT_TYPE") === "1" ? 0 : index / Math.max(0.1, Number(get("BIRTH_RATE") ?? 1)) * 1000
      const tracks = [this.add("Anim", { TYPE: "1", DURATION: String(life), START_VALUE: "0,0",
        VELOCITY: `${velocity * Math.cos(velocityAngle)},${velocity * Math.sin(velocityAngle)}`,
        ACCELERATION: `${acceleration * Math.cos(accelerationAngle)},${acceleration * Math.sin(accelerationAngle)}` })]
      for (const [type, initial, speed, fallback] of [[2, "INIT_SCALE", "SCALE_SPEED", 1], [3, "INIT_ROTATE", "ROTATE_SPEED", 0], [4, "INIT_ALPHA", "ALPHA_SPEED", 255]] as const) {
        const from = range(initial, fallback)
        const to = from + range(speed, 0) * life / 1000
        const frame = this.add("Keyframe", { TIME: "0,1", VALUE: `${from},${to}` })
        tracks.push(this.add("Anim", { TYPE: String(type), DURATION: String(life), KEYFRAME: type === 2 ? `${frame},${frame}` : frame }))
      }
      const animation = this.add("Anim", { ANIM_SET: tracks.join(","), PLAY_METHOD: "0", START_DELAY: String(delay) })
      const picture = pictures[index % pictures.length]
      return this.add("Anim_Obj", { IMG: picture.file, POS_ANCHOR: "0", RELATETO: "1,1",
        NEW_POS_X: `${(region[0] ?? 0) - 0.5},${(region[0] ?? 0) + (region[2] ?? 0) - 0.5}`,
        NEW_POS_Y: `${(region[1] ?? 0) - 0.5},${(region[1] ?? 0) + (region[3] ?? 0) - 0.5}`,
        RATE_KEY_W: String(picture.width / (size.width * this.scale)),
        RATE_KEY_H: String(picture.height / (size.height * this.scale)), ANIM: animation })
    })
  }

  press(layout: IniDocument, section: string, size: Size, board: Size): string | undefined {
    const fields: Record<string, string> = {}
    const downDecorations: string[] = []
    const upDecorations: string[] = []
    const convertedAnimations = new Map<string, ReturnType<BaiduSsfMotion["animation"]>>()
    const convertById = (animation: string, bucket: string[]) => {
      let converted = convertedAnimations.get(animation)
      if (!converted) {
        converted = this.animation(animation, size, board)
        convertedAnimations.set(animation, converted)
        bucket.push(...converted.objects)
      }
      return converted
    }
    for (const [field, slot] of [["BACK_ANIM_STYLE", "BG_ANIM"], ["FORE_ANIM_STYLE", "FG_ANIM"]] as const) {
      const style = layout.get(section, field) ?? layout.get(section, "ANIM_STYLE") ?? layout.get(section, field === "BACK_ANIM_STYLE" ? "BACK_STYLE" : "FORE_STYLE")
      const ids = (style ?? "").split(",").map(value => value.trim()).filter(Boolean)
      const downParts: Array<ReturnType<BaiduSsfMotion["animation"]>> = []
      const upParts: Array<ReturnType<BaiduSsfMotion["animation"]>> = []
      for (const id of ids) {
        for (const event of ["SHOW_ANIM", "HIDE_ANIM", "FIRST_PRESS_PANEL_ANIM"]) {
          if (this.styles.get(`STYLE${id}`, event)) this.warnings.push(`STYLE${id} 的 ${event} 在搜狗按键动效中没有等价触发方式`)
        }
        for (const pressAnim of (this.styles.get(`STYLE${id}`, "PRESS_ANIM") ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
          const converted = convertById(pressAnim, downDecorations)
          if (converted.animation) downParts.push(converted)
        }
        for (const releaseAnim of (this.styles.get(`STYLE${id}`, "RELEASE_ANIM") ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
          const converted = convertById(releaseAnim, upDecorations)
          if (converted.animation) upParts.push(converted)
        }
      }
      if (!downParts.length && !upParts.length) continue
      if (field === "FORE_ANIM_STYLE" && (downParts.length > 1 || upParts.length > 1)) this.warnings.push("百度独立前景层动画在搜狗合并为一层播放")
      const animFields: Record<string, string> = { ANCHOR: String((downParts[0] ?? upParts[0]).pivot ?? 0) }
      if (downParts.length) animFields.DOWN_ANIM_OBJ = downParts.map(part => this.add("Anim_Obj", { ANIM: part.animation! })).join(",")
      if (upParts.length) animFields.UP_ANIM_OBJ = upParts.map(part => this.add("Anim_Obj", { ANIM: part.animation! })).join(",")
      fields[slot] = this.add("Animation", animFields)
    }
    if (downDecorations.length || upDecorations.length) {
      const decoFields: Record<string, string> = {}
      if (downDecorations.length) decoFields.DOWN_ANIM_OBJ = downDecorations.join(",")
      if (upDecorations.length) decoFields.UP_ANIM_OBJ = upDecorations.join(",")
      fields.DECO_ANIM = this.add("Animation", decoFields)
      fields.DECO_ANIM_NUMBER = "-1"
    }
    return Object.keys(fields).length ? this.add("Anim_Style", fields) : undefined
  }
}

function collectFrameFiles(animations: IniDocument, id: string, seen = new Set<string>()): string[] {
  const section = `ANIM${id.trim()}`
  if (!id.trim() || seen.has(section) || seen.size >= 32 || !animations.hasSection(section)) return []
  seen.add(section)
  const build = animations.get(section, "BUILD_LIST")?.trim()
  if (build) return build.split(",").flatMap((child) => collectFrameFiles(animations, child, seen))
  const file = (animations.get(section, "ANIM_PATH") ?? animations.get(section, "SOURCE_FILE"))?.trim()
  if (file && (animations.get(section, "CATEGORY")?.trim() === "2" || animations.get(section, "ANIM_PATH") !== undefined)) return [file]
  return []
}

function mergedIni(archive: SkinArchive, paths: readonly string[]): IniDocument {
  const existing: string[] = []
  for (const path of paths) if (archive.isText(path)) existing.push(path)
  if (existing.length === 0) return IniDocument.parse("")
  if (existing.length === 1) return IniDocument.parse(archive.getText(existing[0]))
  const result = IniDocument.parse(archive.getText(existing[0]))
  for (let i = 1; i < existing.length; i++) {
    const doc = IniDocument.parse(archive.getText(existing[i]))
    for (const section of doc.sections()) {
      if (!result.hasSection(section)) result.appendSection(section, doc.entries(section).map(({ key, value }) => ({ key, value })))
      else for (const { key, value } of doc.entries(section)) result.set(section, key, value)
    }
  }
  return result
}

/**
 * Extracts Baidu `CATEGORY=2` GIF key press animations and `[PANEL] SHOW_ANIM` opening clips into
 * Sogou `op.ini` (`[KeyBackgroundAnimationInfo]` + `[OpInfo]`). Returns the set of GIF filenames
 * successfully converted to backlight so `BaiduSsfMotion` does not warn that they were skipped.
 */
export function collectBaiduBacklightOp(
  archive: SkinArchive,
  theme: SsfTheme,
  folder: string,
  statusName: string | undefined,
  output: Map<string, Uint8Array>,
  op: IniDocument,
  warnings: string[],
): Set<string> {
  const handled = new Set<string>()
  const prefix = `${theme}/skin/port/`
  const animDoc = mergedIni(archive, [`${theme}/skin/res/anim.ini`, `${prefix}res/anim.ini`])
  if (!animDoc.sections().length) return handled
  const cssDoc = mergedIni(archive, [`${theme}/skin/res/default.css`, `${prefix}res/default.css`])

  const readFile = (name: string): Uint8Array | undefined =>
    archive.getBytes(`${prefix}res/${name}`) ?? archive.getBytes(`${theme}/skin/res/${name}`)

  const clipByFile = new Map<string, string>()
  let clipIndex = 0
  const ensureGifClip = (file: string): string | undefined => {
    if (clipByFile.has(file)) return clipByFile.get(file)
    if (!/\.gif$/i.test(file)) return undefined
    const bytes = readFile(file)
    if (!bytes) return undefined
    let frames: ReturnType<typeof decodeGifRgbaFrames>
    try {
      frames = decodeGifRgbaFrames(bytes)
    } catch {
      warnings.push(`${file} GIF 解码失败，已跳过`)
      return undefined
    }
    if (!frames.length) return undefined
    const id = ++clipIndex
    const frameNames: string[] = []
    let totalDelay = 0
    for (const [index, frame] of frames.entries()) {
      const name = `bg_anim_${id}_${index + 1}.png`
      output.set(`${folder}${name}`, encodePng(frame.image))
      frameNames.push(name)
      totalDelay += frame.delayMs
    }
    const avgDelay = Math.max(10, Math.round(totalDelay / frames.length))
    const clipSection = createSsfBacklightClip(op, theme, { statusName, timeDelay: avgDelay, frames: frameNames })
    clipByFile.set(file, clipSection)
    handled.add(file)
    return clipSection
  }

  const layouts = archive.names().filter((path) => path.startsWith(prefix) && /^[^/]+\.ini$/.test(path.slice(prefix.length)) && !path.endsWith("/gen.ini"))
  for (const path of layouts) {
    const layoutName = path.slice(prefix.length, -4)
    const board = ssfBacklightBoardKind(layoutName)
    if (!board) continue
    const layout = IniDocument.parse(archive.getText(path))
    for (const section of layout.sections().filter((name) => /^KEY\d+$/.test(name))) {
      const action = layout.get(section, "CENTER")?.trim()
      if (!action) continue
      const keyCode = ssfBacklightKeyCode(layoutName, action)
      if (keyCode === undefined) continue
      const styleIds = [layout.get(section, "BACK_ANIM_STYLE"), layout.get(section, "ANIM_STYLE"), layout.get(section, "BACK_STYLE")]
        .flatMap((value) => (value ?? "").split(",").map((part) => part.trim()).filter(Boolean))
      for (const styleId of styleIds) {
        const animIds = (cssDoc.get(`STYLE${styleId}`, "PRESS_ANIM") ?? "").split(",").map((part) => part.trim()).filter(Boolean)
        if (!animIds.length) continue
        const files = animIds.flatMap((animId) => collectFrameFiles(animDoc, animId))
        const clip = files.map(ensureGifClip).find(Boolean)
        if (clip) {
          setSsfKeyBacklight(op, theme, board, keyCode, clip, statusName)
          break
        }
      }
    }
  }
  if (handled.size) warnings.push("按键 GIF 帧动画已展开为 PNG 序列并写入搜狗 op.ini 背光动效")

  // Opening animation: `[PANEL] ANIM_STYLE` → `SHOW_ANIM` → `CATEGORY=2` file.
  const gen = archive.isText(`${prefix}gen.ini`) ? IniDocument.parse(archive.getText(`${prefix}gen.ini`)) : undefined
  const panelStyle = gen?.get("PANEL", "ANIM_STYLE")?.trim()
  const showId = panelStyle ? cssDoc.get(`STYLE${panelStyle}`, "SHOW_ANIM")?.trim() : undefined
  const openingFile = showId ? collectFrameFiles(animDoc, showId)[0] : undefined
  const openingBytes = openingFile ? readFile(openingFile) : undefined
  if (openingFile && openingBytes) {
    const baseName = openingFile.split("/").pop()!
    output.set(`default/res/${baseName}`, openingBytes)
    const startSection = theme === "dark" ? "StartItem2" : "StartItem1"
    const existing = (op.get("OpInfo", "pop_start_item") ?? "").split(",").map((part) => part.trim()).filter(Boolean)
    const next = [...new Set([...existing, startSection])]
    if (!op.hasSection("OpInfo")) op.appendSection("OpInfo", [{ key: "pop_start_times", value: "2" }, { key: "pop_start_item", value: next.join(",") }])
    else op.set("OpInfo", "pop_start_item", next.join(","))
    const entries = [{ key: "pic_path", value: baseName }, ...(statusName ? [{ key: "time_status", value: statusName }] : [])]
    if (!op.hasSection(startSection)) op.appendSection(startSection, entries)
    else op.set(startSection, "pic_path", baseName)
    handled.add(openingFile)
  }

  return handled
}
