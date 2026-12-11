// Palm `.sxi` document → Baidu `bdi`/`bds` package, on export only.
//
// `skin.json` is written out as the Baidu INI/CSS/TIL files it stands for (the inverse of
// `palm-export.ts`), the archive's resources are laid out under the Baidu theme folders, and the
// result is repackaged exactly like a document that was opened as BDS/BDI. A BDA target reuses
// the Sogou converters that already paint a Baidu INI skin onto the official BDA template.

import { strToU8, zipSync } from "fflate"
import { adaptBdiPanels } from "../bdi-panel-export.ts"
import { IniDocument } from "../ini.ts"
import { SkinArchive } from "../skin.ts"
import { adaptAndroidToolbar, fillIosToolbarEdgeSizes, logoLayout } from "../ios-toolbar.ts"
import { adaptIosToolbarGeometry } from "../ios-toolbar-geometry.ts"
import { convertLegacyToBda } from "../ssf/ssf-convert.ts"
import { asObject, numberText, rectParts, type Json, type JsonObject } from "./sxi-ini.ts"
import { adaptBaiduCandidateBackgrounds } from "./palm-candidate-background.ts"
import { candidateDimensions } from "./palm-export-layout.ts"
import { parseSkinJson, same } from "./sxi-json.ts"
import { boardFileName, boardIni, bubbleIni, candidateIni } from "./sxi-layout.ts"
import { ANIMATION_FIELDS, FLOATER_FIELDS, animationsIni, infoIni, stylesIni, tilesIni } from "./sxi-style.ts"

type Converted = { bytes: Uint8Array; warnings: string[] }

const THEMES = ["light", "dark"] as const
type Theme = typeof THEMES[number]

// `skin.json` carries the configuration itself; the other files are source metadata for the
// Palm app, not part of a Baidu package.
const PALM_ONLY = new Set(["skin.json", "info.json", "native.layout"])

function themesOf(skin: ReturnType<typeof parseSkinJson>): Theme[] {
  return THEMES.filter((theme) => theme === "light" ? skin.default !== undefined : skin.night !== undefined)
}

/** `light/skin/res/bg.png` etc. of a Palm archive, mapped to the Baidu theme layout. */
function baiduPath(canonical: string, themes: Theme[]): { directory: string; path: string } | undefined {
  for (const theme of themes) {
    const prefix = `${theme}/skin/`
    if (canonical.startsWith(prefix)) {
      const path = canonical.slice(prefix.length)
      return { directory: themes.length > 1 ? theme : "", path }
    }
  }
}

function count(document: IniDocument, pattern: RegExp): number {
  return document.sections().filter((section) => pattern.test(section)).length
}

/** The layouts carry what a Baidu renderer reads; a Baidu package also needs its section counters. */
function completeLayout(text: string, fileName: string): string {
  const document = IniDocument.parse(text)
  if (!document.sections().includes("PANEL")) return text
  if (fileName === "gen.ini") {
    const more = document.sections().includes("MORE")
    if (more && document.get("MORE", "SYM_LAYOUT") === undefined) document.set("MORE", "SYM_LAYOUT", "symbol")
  }
  const keys = count(document, /^KEY\d+$/)
  const tips = count(document, /^TIP\d+$/)
  const offsets = count(document, /^OFFSET\d+$/)
  if (keys) document.set("PANEL", "KEY_NUM", String(keys))
  if (tips) document.set("PANEL", "TIP_NUM", String(tips))
  if (offsets) document.set("PANEL", "OFFSET_NUM", String(offsets))
  return document.toString()
}

const THEMES_BY_KEY = [["default", "light"], ["night", "dark"]] as const
const ORIENTATIONS = ["port", "land"] as const

function hasEntries(value: Json): boolean {
  return Object.keys(asObject(value) ?? {}).length > 0
}

/** The Baidu files (path → text) `skin` stands for: layouts, bars, bubbles, styles, animations and tile maps. */
export function sxiBaiduFiles(skin: JsonObject): Map<string, string> {
  const files = new Map<string, string>()
  const add = (path: string, writer: { toString(): string }) => files.set(path, writer.toString())
  if (skin.info !== undefined) add("Info.txt", infoIni(skin))

  for (const [themeKey, theme] of THEMES_BY_KEY) {
    const struct = asObject(skin[themeKey])
    if (!struct) continue
    const menuFiles = [struct.menu, struct.a_m].some((value) => Array.isArray(value) && value.length > 0)
    for (const orientation of ORIENTATIONS) {
      const layoutKey = `${orientation}_layout`
      const layout = asObject(struct[layoutKey])
      if (!layout) continue
      const directory = `${theme}/skin/${orientation}`
      const boards = asObject(layout.b) ?? {}
      const global = asObject(boards.defaultGlobal)
      const defaultCand = asObject(global?.cand)
      for (const [type, value] of Object.entries(boards)) {
        const board = asObject(value)
        const cand = asObject(board?.cand)
        const insets = asObject(cand?.insets ?? defaultCand?.insets)
        const top = insets?.top
        const rect = rectParts(cand?.rect ?? defaultCand?.rect)
        // Palm includes the input-code row in VIEW_RECT; Baidu renders that row separately.
        const separate = rect && typeof top === "number" && top > 0
        const output: JsonObject = separate ? { ...board, cand: { ...cand, insets: { ...insets, top: 0 },
          rect: [rect.slice(0, 2), [rect[2], Math.max(1, rect[3] - top)]] } } : { ...board }
        if (type === "defaultGlobal" && menuFiles) {
          const logo = asObject(global?.logo)
          output.logo = { ...logo, file: "logo" }
          files.set(`${directory}/logo.ini`, logoLayout(numberText(logo?.b_b) ?? "", numberText(logo?.b_t ?? logo?.b_f) ?? ""))
        }
        add(`${directory}/${boardFileName(type)}`, boardIni(output))
      }
      for (const [name, value] of Object.entries(asObject(layout.c) ?? {})) {
        const cand = asObject(value)
        const rect = rectParts(cand?.rect)
        const dimensions = cand && rect && candidateDimensions(boards, cand, name)
        add(`${directory}/${name}.cnd`, candidateIni(dimensions && rect && dimensions.height !== rect[3]
          ? { ...cand, rect: [rect.slice(0, 2), [rect[2], dimensions.height]] } : value))
      }
      for (const [name, hint] of Object.entries(asObject(layout.h) ?? {})) {
        add(`${directory}/${name}.pop`, bubbleIni(hint))
      }
    }

    // Baidu reads the direction’s CSS as a whole; Palm’s direction table can be partial.
    const shared = asObject(struct.s_info)
    const styleSets: Array<[string, string]> = [["s_info", `${theme}/skin/res`], ["s_port", `${theme}/skin/port/res`], ["s_land", `${theme}/skin/land/res`]]
    for (const [styleKey, directory] of styleSets) {
      const style = asObject(struct[styleKey])
      if (!style) continue
      const own = styleKey === "s_info"
      if (hasEntries(style.ss_1) && (own || !same(style.ss_1, shared?.ss_1))) {
        add(`${directory}/default.css`, stylesIni(own ? style.ss_1 : { ...asObject(shared?.ss_1), ...asObject(style.ss_1) }))
      }
      if ((asObject(style.ss_2) !== undefined || hasEntries(style.ss_2_paths))
        && (own || !same(style.ss_2, shared?.ss_2) || !same(style.ss_2_paths, shared?.ss_2_paths))) {
        add(`${directory}/anim.ini`, animationsIni(style.ss_2, style.ss_2_paths))
      }
      const sharedTiles = asObject(shared?.info)
      for (const [name, tiles] of Object.entries(asObject(style.info) ?? {})) {
        if (!own && sharedTiles && name in sharedTiles && same(tiles, sharedTiles[name])) continue
        add(`${directory}/${name}.til`, tilesIni(tiles))
      }
    }

    // Palm keeps res/logo's plists and tile maps in `menu`/`a_m`/`a_i`; a Baidu package reads them
    // from res/logo (iOS plist first, Android atlas otherwise).
    const logo = `${theme}/skin/res/logo`
    const menus = Array.isArray(struct.menu) ? struct.menu.filter(Array.isArray) : []
    const menu = menus.find((items) => items.some((item) => asObject(item)?.Position === "toolbar")) ?? menus[0]
    if (menu) files.set(`${logo}/com.baidu.inputmethod.toolbarMenuItems.plist`, toolbarPlist(menu))
    if (Array.isArray(struct.a_m)) add(`${logo}/pop_menu_icons.til`, tilesIni(struct.a_m, true))
    if (Array.isArray(struct.a_i)) add(`${logo}/pop_input_icons.til`, tilesIni(struct.a_i, true))
  }
  return files
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function plistValue(value: Json): string {
  if (typeof value === "string") return `<string>${escapeXml(value)}</string>`
  if (typeof value === "boolean") return value ? "<true/>" : "<false/>"
  if (typeof value === "number") {
    return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${Number.isFinite(value) ? value : 0}</real>`
  }
  if (Array.isArray(value)) return `<array>${value.map(plistValue).join("")}</array>`
  return `<dict>${Object.entries(asObject(value) ?? {}).map(([key, item]) => `<key>${escapeXml(key)}</key>${plistValue(item)}`).join("")}</dict>`
}

function toolbarPlist(items: Json[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${plistValue(items)}</plist>\n`
}

/**
 * The Baidu BDS archive an `.sxi` document stands for. Layouts, styles and tile maps are written
 * from `skin.json`; images, sounds and fonts are the Palm archive's own resources.
 * 目标是 BDS 时还要补上 Android 的功能栏图集：iOS 皮肤的工具栏只有 plist 和 1.0 图片，
 * 百度 Android 从 res/logo/pop_menu_icons 读取，否则功能栏只剩 Logo。
 */
export function sxiToBaiduArchive(archive: SkinArchive, target: "bdi" | "bds" = "bdi", warnings: string[] = []): SkinArchive {
  if (archive.format !== "sxi") throw new Error("只有手心皮肤（.sxi）需要转换")
  const skin = parseSkinJson(archive.getText("skin.json"))
  const themes = themesOf(skin)
  if (!themes.length) throw new Error("skin.json 中没有可转换的外观")
  const derived = sxiBaiduFiles(skin)
  const files: Record<string, Uint8Array> = {}
  const add = (directory: string, path: string, bytes: Uint8Array) => {
    files[directory ? `${directory}/${path}` : path] = bytes
  }

  for (const [canonical, text] of derived) {
    if (canonical === "Info.txt") continue
    const mapped = baiduPath(canonical, themes)
    if (mapped) add(mapped.directory, mapped.path, strToU8(completeLayout(text, mapped.path.split("/").pop()!)))
  }
  // The archive's own resources keep their paths; a layout written from skin.json wins over one
  // that the package already stored for the same path.
  for (const canonical of archive.names()) {
    if (PALM_ONLY.has(canonical) || derived.has(canonical) || canonical.endsWith("/")) continue
    const mapped = baiduPath(canonical, themes)
    if (!mapped || /^(?:preview|demo)\.png$/i.test(mapped.path)) continue
    const bytes = archive.getBytes(canonical)
    if (bytes) add(mapped.directory, mapped.path, bytes)
  }

  // Palm can pair direction-specific artwork with shared slice metadata. Baidu resolves PNG and TIL
  // together, so materialize the shared map beside the overriding PNG without copying the artwork.
  for (const path of Object.keys(files)) {
    const match = /^(.*?)(?:port|land)\/res\/([^/]+)\.png$/i.exec(path)
    if (!match) continue
    const own = path.replace(/\.png$/i, ".til")
    const shared = files[`${match[1]}res/${match[2]}.til`]
    if (!files[own] && shared) files[own] = shared
  }

  const info = derived.get("Info.txt")
  if (!info) throw new Error("skin.json 中缺少皮肤信息")
  files["Info.txt"] = strToU8(`SupportPlatform=${target === "bdi" ? "I" : "A"}\n${info}`)
  const preview = archive.getBytes("preview.png") ?? archive.getBytes("light/skin/preview.png")
  if (preview) files["demo.png"] = preview
  const output = new Map(Object.entries(files))
  if (target === "bds") {
    adaptBaiduCandidateBackgrounds(output)
    adaptIosToolbarGeometry(output, "sxi")
    adaptBdiPanels(output, warnings)
    adaptAndroidToolbar(output, warnings)
  } else fillIosToolbarEdgeSizes(output)
  return SkinArchive.open(zipSync(Object.fromEntries(output), { level: 6 }))
}

/** Repackages an `.sxi` document as an Android `.bds` or iOS `.bdi` skin, key sounds included. */
export async function convertSxiToBaidu(archive: SkinArchive, format: "bdi" | "bds"): Promise<Converted> {
  const warnings: string[] = []
  const converted = sxiToBaiduArchive(archive, format, warnings)
  const bytes = await converted.platformBytesAsync(format, warnings)
  return { bytes, warnings: [...new Set([...warnings, ...palmMotionWarnings(archive, "baidu")])] }
}

// Some Palm-only model fields never reach anim.ini. Report them here rather than silently claiming
// that the intermediate legacy file contained the complete animation model.
function palmMotionWarnings(archive: SkinArchive, target: "baidu" | "bda" = "bda"): string[] {
  const warnings = new Set<string>()
  const skin = parseSkinJson(archive.getText("skin.json"))
  const families: Array<keyof typeof ANIMATION_FIELDS | "a3"> = target === "bda"
    ? ["a1", "a3", "a4", "af2"]
    : ["a1", "a3", ...Object.keys(ANIMATION_FIELDS) as Array<keyof typeof ANIMATION_FIELDS>]
  const targetLabel = target === "bda" ? "BDA" : "百度"
  for (const [themeKey] of THEMES_BY_KEY) {
    const struct = asObject(skin[themeKey])
    for (const styleKey of ["s_info", "s_port", "s_land"]) {
      const animations = asObject(asObject(struct?.[styleKey])?.ss_2)
      for (const [id, value] of Object.entries(animations ?? {})) {
        const wrap = asObject(value) ?? {}
        const known = new Set(["id", ...families])
        for (const key of Object.keys(wrap)) if (!known.has(key)) warnings.add(`${themeKey}/${styleKey} 动画 ${id} 的 ${key} 未映射到 ${targetLabel}`)
        for (const family of families) {
          const model = asObject(wrap[family])
          const fields = new Set(family === "a3"
            ? ["method", "a_method", "animations"]
            : ["b", ...ANIMATION_FIELDS[family].map(([key]) => key),
              ...(family === "a1" ? ["c_delay"] : []),
              ...(family === "a11" ? ["collision_rect"] : []),
              ...(family === "a12" ? ["floaters"] : [])])
          for (const key of Object.keys(model ?? {})) {
            if (!fields.has(key) || family === "a1" && key === "c_delay" && model?.[key] !== 0) {
              warnings.add(`动画 ${id} ${family}.${key} 未映射到 ${targetLabel}`)
            }
          }
          for (const key of Object.keys(asObject(model?.b) ?? {})) {
            if (!["t", "c", "count", "back", "clear"].includes(key)) warnings.add(`动画 ${id} ${family}.b.${key} 未映射到 ${targetLabel}`)
          }
          if (family === "a12") {
            const fields = new Set(FLOATER_FIELDS.map(([key]) => key))
            for (const [index, floater] of (Array.isArray(model?.floaters) ? model.floaters : []).entries()) {
              for (const key of Object.keys(asObject(floater) ?? {})) {
                if (!fields.has(key)) warnings.add(`动画 ${id} floaters[${index}].${key} 未映射到 ${targetLabel}`)
              }
            }
          }
        }
      }
    }
  }
  return [...warnings]
}

/**
 * Repackages an `.sxi` document as BDA on the official BDA template. Only static appearance goes
 * through Sogou; motion is read directly from the intermediate Baidu archive, including resources.
 */
export async function convertSxiToBda(archive: SkinArchive, template: SkinArchive): Promise<Converted> {
  const warnings: string[] = []
  const bda = await convertLegacyToBda(sxiToBaiduArchive(archive, "bds", warnings), template)
  return { ...bda, warnings: [...new Set([...warnings, ...bda.warnings, ...palmMotionWarnings(archive)])] }
}
