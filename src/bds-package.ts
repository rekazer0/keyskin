// 以下 BDS 兼容性规则在 MuMu 上用可正常启用的官方样本逐项验证。
import { strToU8 } from "fflate"
import { baiduOffsetWriter } from "./baidu-offsets.ts"
import { parseOffset } from "./preview-items.ts"
import { IniDocument } from "./ini.ts"
import type { SkinArchive } from "./skin.ts"
import { skinStylePaths } from "./font-files.ts"
import { BAKED_IMAGE, packTiles } from "./font-bake.ts"
import { type TileRect } from "./tiles.ts"
import { normalizeBdsStyles } from "./bds-styles.ts"
import { isLegacyAnimationConfig, normalizeLegacyAnimationCounts } from "./legacy-animation.ts"
import { logoLayout, solidColorStyle } from "./ios-toolbar.ts"
import { isPng } from "./png-size.ts"
import { strictUtf8, withoutTextNoise } from "./skin-text.ts"

/** 百度只加载 css 里先出现的这么多张图片，之后的图片整张不画。 */
export const MAX_IMAGE_FILES = 128
const ATLAS_MAX_HEIGHT = 2048
const ATLAS_NAME = "keyskin_atlas"
/** 每个面板都要有的空段（沿用 gen.ini）；缺 [CAND] 时这个面板不显示候选栏和工具栏。 */
const INHERITED_SECTIONS = ["INPUT", "CAND", "MORE"]

type AtlasPart = { png: Uint8Array; x: number; y: number }
/** 把若干 PNG 画到一张 width×height 的透明图上；应用里用画布实现，测试里可以替换。 */
type ComposeAtlas = (width: number, height: number, parts: AtlasPart[]) => Uint8Array | Promise<Uint8Array>

const rectOf = (value: string | undefined): TileRect | undefined => {
  const parts = value?.split(",").map((part) => Number(part.trim()))
  return parts?.length === 4 && parts.every(Number.isFinite) ? parts as TileRect : undefined
}

/** 在导出副本上补齐百度安卓要求的 BDS 结构，交给调用方统一打包。 */
export async function completeBdsPackage(archive: SkinArchive, compose: ComposeAtlas): Promise<void> {
  for (const path of archive.names()) {
    if (/\.(?:ini|css|til|cnd|pop)$/i.test(path)) normalizeBdsConfig(archive, path)
  }
  normalizeBdsStyles(archive)
  const update = (path: string, text: string) => {
    if (archive.getBytes(path) && text === archive.getText(path)) return
    archive.setText(path, text)
  }
  // 安卓按 SupportDarkMode 决定从根目录还是 light/dark 找配置，必须与实际目录一致。
  // Info.txt 换行不是 CRLF 时报错 288（“当前皮肤不完整”）；单行达 128 UTF-8 字节时 SkinSysIO.readInfo 溢出（index=-128）。
  if (archive.getBytes("Info.txt")) {
    const info = IniDocument.parse(archive.getText("Info.txt"))
    const themed = archive.sourcePaths().some((path) => /^(?:light|dark)\/(?:port|land|res)\//.test(path))
    if (themed || info.get("", "SupportDarkMode") !== undefined) info.set("", "SupportDarkMode", themed ? "1" : "0")
    const lines = info.toString().split(/\r?\n/).map((line) => truncateUtf8Bytes(line, 127))
    update("Info.txt", lines.join("\r\n"))
  }
  // default.css 的 [GLOBAL] 不在开头时能启用，但键盘一片空白。
  for (const path of skinStylePaths(archive.names())) update(path, globalFirst(archive.getText(path)))
  for (const path of archive.names()) {
    if (/^(?:light|dark)\/skin\/.*\.til$/i.test(path)) update(path, withoutRedundantNinePatches(archive.getText(path)))
    if (isLegacyAnimationConfig(path)) update(path, normalizeLegacyAnimationCounts(archive.getText(path)))
  }

  for (const theme of ["light", "dark"]) {
    for (const orientation of ["port", "land"]) {
      const dir = `${theme}/skin/${orientation}/`
      exportForegroundOffsets(archive, dir, update)
      const py9 = archive.getBytes(`${dir}py_9.ini`) ? IniDocument.parse(archive.getText(`${dir}py_9.ini`)) : undefined
      // 缺 symbol.ini 时报错 8192。
      if (py9 && !archive.getBytes(`${dir}symbol.ini`)) {
        const symbol = symbolLayoutFrom(py9)
        if (symbol) update(`${dir}symbol.ini`, symbol)
      }
      // 符号面板读 gen.ini 的 [MORE]：没有 SYM_LAYOUT 打不开，没有 FORE_STYLE 打开就崩溃。
      if (py9 && archive.getBytes(`${dir}gen.ini`)) update(`${dir}gen.ini`, withMoreDefaults(archive.getText(`${dir}gen.ini`), py9.get("LIST", "FORE_STYLE")))
      for (const path of archive.names()) {
        if (!path.startsWith(dir) || !/^[^/]+\.ini$/.test(path.slice(dir.length)) || /\/(?:logo|anim)\.ini$/i.test(path)) continue
        update(path, withInheritedSections(archive.getText(path)))
      }
    }
    ensureAndroidToolbarIcons(archive, theme, update)
    await packImages(archive, theme, compose)
  }
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (strToU8(text).byteLength <= maxBytes) return text
  let used = 0
  let result = ""
  for (const ch of text) {
    const size = strToU8(ch).byteLength
    if (used + size > maxBytes) break
    used += size
    result += ch
  }
  return result
}

/**
 * 百度安卓仅在 logo.ini [GLOBAL] VERSION=1 且 gen.ini 声明 [LOGO] LAYOUT_NAME=logo 时加载
 * res/logo/pop_menu_icons，且 LogoIconSource 只读取 n < TILE_NUM 的切片。
 */
function ensureAndroidToolbarIcons(
  archive: SkinArchive,
  theme: string,
  update: (path: string, text: string) => void,
): void {
  const prefix = `${theme}/skin/`
  const pngBytes = archive.getBytes(`${prefix}res/logo/pop_menu_icons.png`)
  const tilPath = `${prefix}res/logo/pop_menu_icons.til`
  if (!pngBytes || !isPng(pngBytes) || !archive.getBytes(tilPath)) return
  const tiles = IniDocument.parse(archive.getText(tilPath))
  const indices = tiles.sections()
    .flatMap((section) => /^IMG(\d+)$/i.test(section) ? [Number(section.slice(3))] : [])
  if (!indices.length) return
  const maxIndex = Math.max(...indices)
  const declared = Number(tiles.get("GLOBAL", "TILE_NUM"))
  if (!tiles.hasSection("GLOBAL")) tiles.appendSection("GLOBAL", [])
  if (!Number.isFinite(declared) || declared <= maxIndex) tiles.set("GLOBAL", "TILE_NUM", String(maxIndex + 1))
  if (tiles.get("GLOBAL", "USE_ALPHA") === undefined) tiles.set("GLOBAL", "USE_ALPHA", "1")
  update(tilPath, tiles.toString())

  for (const orientation of ["port", "land"]) {
    const dir = `${prefix}${orientation}/`
    const genPath = `${dir}gen.ini`
    const candPath = `${dir}cand1.cnd`
    if (!archive.getBytes(genPath) || !archive.getBytes(candPath)) continue
    const gen = IniDocument.parse(archive.getText(genPath))
    const logoName = gen.get("LOGO", "LAYOUT_NAME")?.trim() || "logo"
    if (!gen.hasSection("LOGO")) gen.appendSection("LOGO", [])
    if (!gen.get("LOGO", "LAYOUT_NAME")?.trim()) gen.set("LOGO", "LAYOUT_NAME", logoName)
    update(genPath, gen.toString())

    const logoPath = `${dir}${logoName}.ini`
    if (archive.getBytes(logoPath)) {
      const logo = IniDocument.parse(archive.getText(logoPath))
      if (!logo.hasSection("GLOBAL")) logo.appendSection("GLOBAL", [])
      if (logo.get("GLOBAL", "VERSION")?.trim() === undefined) logo.set("GLOBAL", "VERSION", "1")
      update(logoPath, logo.toString())
      continue
    }
    const cssPath = archive.getBytes(`${dir}res/default.css`) ? `${dir}res/default.css` : `${prefix}res/default.css`
    const cand = IniDocument.parse(archive.getText(candPath))
    const textStyle = cand.get("CAND", "FORE_STYLE")?.split(",")[0].trim() || "160"
    let backStyle = cand.get("CAND", "BACK_STYLE")?.split(",")[0].trim() || "117"
    if (archive.getBytes(cssPath)) {
      const css = IniDocument.parse(archive.getText(cssPath))
      const slice = (resource: string, tile: string) => {
        const resDir = archive.getBytes(`${dir}res/${resource}.png`) ? `${dir}res/` : `${prefix}res/`
        const bytes = archive.getBytes(`${resDir}${resource}.png`)
        const til = archive.getBytes(`${resDir}${resource}.til`)
        if (!bytes || !til) return
        const rect = rectOf(IniDocument.parse(archive.getText(`${resDir}${resource}.til`)).get(`IMG${tile}`, "SOURCE_RECT"))
        return rect ? { bytes, rect } : undefined
      }
      const before = css.toString()
      backStyle = solidColorStyle(css, backStyle, slice)
      const after = css.toString()
      if (after !== before) update(cssPath, after)
    }
    update(logoPath, logoLayout(backStyle, textStyle))
  }
}

function normalizeBdsConfig(archive: SkinArchive, path: string): void {
  const bytes = archive.getBytes(path)!
  const clean = withoutTextNoise(bytes)
  let text: string
  try { text = strictUtf8.decode(clean ?? bytes) } catch { return }
  const normalized = text.replace(/^\uFEFF?\uFFFD+(?=\[)/, "").replace(/^\0+(?=\r?$)/gm, "")
  if (normalized.includes("\0")) return
  // An unreadable optional toolbar atlas can use Baidu's built-in icons.
  if (/\/logo\/pop_(?:input|menu)_icons\.til$/i.test(path) && /^\s*TILE_NUM\s*=\s*\d+[^\S\r\n]*\[IMG\d+\]/im.test(normalized)) {
    archive.delete(path)
    archive.delete(path.replace(/\.til$/i, ".png"))
    return
  }
  if (normalized !== text) archive.setBytes(path, strToU8(normalized))
  else if (clean) archive.setBytes(path, clean)
}

function withoutRedundantNinePatches(text: string): string {
  const tiles = IniDocument.parse(text)
  for (const section of tiles.sections()) {
    if (!/^IMG\d+$/i.test(section)) continue
    const source = rectOf(tiles.get(section, "SOURCE_RECT"))
    const inner = rectOf(tiles.get(section, "INNER_RECT"))
    const scale = tiles.get(section, "SCALE")?.replace(/\s/g, "")
    if (!source || !inner || source[2] <= 0 || source[3] <= 0 || !source.every((value, i) => value === inner[i])) continue
    if (scale !== undefined && scale !== "1,1,1,1,1") continue
    // 四边都为零且采用默认缩放时，直接缩放整片即可，避开百度安卓的 NinePatch 位图回收崩溃。
    tiles.remove(section, "INNER_RECT")
    tiles.remove(section, "SCALE")
  }
  return tiles.toString()
}

// The editor accepts inline offsets, but BDS uses POS_TYPE indexes in the orientation's gen.ini.
function exportForegroundOffsets(archive: SkinArchive, dir: string, update: (path: string, text: string) => void): void {
  const genPath = `${dir}gen.ini`
  let general: IniDocument | undefined
  let write: ReturnType<typeof baiduOffsetWriter> | undefined
  for (const path of archive.names()) {
    if (!path.startsWith(dir) || !/^[^/]+\.(?:ini|cnd|pop)$/.test(path.slice(dir.length))) continue
    const text = archive.getText(path)
    if (!/^[^\S\r\n]*FORE_OFFSET\s*=/m.test(text)) continue
    general ??= IniDocument.parse(archive.getBytes(genPath) ? archive.getText(genPath) : "")
    const document = path === genPath ? general : IniDocument.parse(text)
    for (const { section, key, value } of document.entries()) {
      if (key !== "FORE_OFFSET") continue
      const offsets = value.split(";").map(parseOffset)
      if (!offsets.some(Boolean)) continue
      write ??= baiduOffsetWriter(general)
      write(document, section, offsets)
    }
    if (path !== genPath) update(path, document.toString())
  }
  if (write && general) update(genPath, general.toString())
}

export function globalFirst(css: string): string {
  const global = /^\[GLOBAL\][^\S\r\n]*(?:\r?\n(?!\[)[^\r\n]*)*(?:\r?\n|$)/m.exec(css)
  const body = css.replace(/^﻿/, "")
  if (!global || body.startsWith(global[0])) return css
  const ending = css.includes("\r\n") ? "\r\n" : "\n"
  const block = /\n$/.test(global[0]) ? global[0] : global[0] + ending
  return block + body.replace(global[0], "")
}

export function withInheritedSections(layout: string): string {
  const sections = IniDocument.parse(layout).sections()
  const missing = INHERITED_SECTIONS.filter((section) => !sections.includes(section))
  if (!missing.length) return layout
  const ending = layout.includes("\r\n") ? "\r\n" : "\n"
  return missing.map((section) => `[${section}]${ending}`).join("") + layout
}

export function withMoreDefaults(gen: string, listForeStyle: string | undefined): string {
  const document = IniDocument.parse(gen)
  const defaults = { SYM_LAYOUT: "symbol", GRID: "4,4", ...(listForeStyle ? { FORE_STYLE: listForeStyle } : {}) }
  const missing = Object.entries(defaults).filter(([key]) => document.get("MORE", key) === undefined)
  if (!missing.length) return gen
  if (!document.sections().includes("MORE")) document.appendSection("MORE", [])
  for (const [key, value] of missing) document.set("MORE", key, value)
  return document.toString()
}

/**
 * 用拼音九键的外观拼一个符号面板：左侧列表照搬，底行照搬（符号键改成返回），右侧删除键照搬，
 * 中间留给百度填符号（F55）。
 */
export function symbolLayoutFrom(py9: IniDocument): string | undefined {
  const size = py9.get("PANEL", "SIZE")
  const keys = py9.sections().filter((section) => /^KEY\d+$/.test(section))
    .flatMap((section) => {
      const rect = rectOf(py9.get(section, "VIEW_RECT"))
      return rect ? [{ section, rect, center: py9.get(section, "CENTER")?.trim() ?? "" }] : []
    })
  const width = Number(size?.split(",")[0])
  if (!size || !keys.length || !Number.isFinite(width)) return
  const bottomY = Math.max(...keys.map((key) => key.rect[1]))
  const top = Math.min(...keys.map((key) => key.rect[1]))
  const bottomRow = keys.filter((key) => key.rect[1] === bottomY)
  const backspace = keys.find((key) => key.center === "F36" && key.rect[1] !== bottomY)
  const listPos = rectOf(`${py9.get("LIST", "POS") ?? ""},${py9.get("LIST", "CELL_SIZE") ?? ""}`)
  const gridLeft = listPos ? listPos[0] + listPos[2] : 0
  const gridRight = backspace && backspace.rect[0] > gridLeft ? backspace.rect[0] : width
  const copied = [...bottomRow, ...(backspace ? [backspace] : [])]

  const out = IniDocument.parse("")
  out.appendSection("PANEL", [
    { key: "SIZE", value: size },
    { key: "KEY_NUM", value: String(copied.length + 1) },
    ...entriesOf(py9, "PANEL").filter(({ key }) => key === "BACK_STYLE"),
  ])
  if (listPos) out.appendSection("LIST", entriesOf(py9, "LIST").filter(({ key }) => key !== "NAMES" && key !== "VALUES" && key !== "TYPE"))
  out.appendSection("KEY1", [
    { key: "VIEW_RECT", value: [gridLeft, top, gridRight - gridLeft, bottomY - top].join(",") },
    { key: "CENTER", value: "F55" },
  ])
  copied.forEach((key, index) => out.appendSection(`KEY${index + 2}`, entriesOf(py9, key.section)
    .map(({ key: name, value }) => ({ key: name, value: name === "CENTER" && value.trim() === "F1" ? "F4" : value }))))
  return withInheritedSections(out.toString())
}

const entriesOf = (document: IniDocument, section: string) =>
  document.entries(section).map(({ key, value }) => ({ key, value }))

const pngSize = (png: Uint8Array) => {
  if (!isPng(png) || png.byteLength < 24) return
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  return width > 0 && height > 0 ? { width, height } : undefined
}

/** 图片超过 MAX_IMAGE_FILES 张时，把 res 根目录的图片合成几张图集，并改写 til 与样式引用。 */
async function packImages(archive: SkinArchive, theme: string, compose: ComposeAtlas): Promise<void> {
  const res = `${theme}/skin/res/`
  const paths = archive.names()
    .filter((path) => path.startsWith(res) && /^[^/]+\.png$/i.test(path.slice(res.length)))
  if (paths.length <= MAX_IMAGE_FILES) return
  const images = paths
    .map((path) => ({ name: path.slice(res.length, -4), png: archive.getBytes(path)!, til: archive.getBytes(path.replace(/\.png$/i, ".til")) }))
    .filter((image) => image.til && !image.name.startsWith(BAKED_IMAGE) && !image.name.startsWith("keyskin_keys_"))
    .flatMap((image) => {
      const size = pngSize(image.png)
      return size ? [{ ...image, ...size, tiles: IniDocument.parse(archive.getText(`${res}${image.name}.til`)) }] : []
    })
  const available = MAX_IMAGE_FILES - (paths.length - images.length)
  if (images.length <= available) return

  // 按高度分组，增量跟踪当前组行宽/行高，每组排成一张不超过 ATLAS_MAX_HEIGHT 的图（O(n)）。
  const groups: (typeof images)[] = []
  let gx = 0, gy = 0, gRowH = 0
  for (const image of images) {
    const group = groups.at(-1)
    if (group) {
      let nx = gx, ny = gy, nRowH = gRowH
      if (nx > 0 && nx + image.width > 1024) { nx = 0; ny += nRowH + 2; nRowH = 0 }
      nRowH = Math.max(nRowH, image.height)
      if (Math.max(1, ny + nRowH) <= ATLAS_MAX_HEIGHT) {
        group.push(image)
        gx = nx + image.width + 2
        gy = ny
        gRowH = nRowH
        continue
      }
    }
    groups.push([image])
    gx = image.width + 2
    gy = 0
    gRowH = image.height
  }
  // 给图集预留槽位，其余槽位保留较大的原 PNG，避免全部重编码丢失索引色。
  const kept = new Set([...images].sort((a, b) => b.png.byteLength - a.png.byteLength)
    .slice(0, Math.max(0, available - groups.length)))
  const packedGroups = groups.map((group) => group.filter((image) => !kept.has(image))).filter((group) => group.length)
  const renamed = new Map<string, string>()
  let nextAtlas = 1
  for (const group of packedGroups) {
    let atlas: string
    do { atlas = `${ATLAS_NAME}${nextAtlas++}` } while (archive.getBytes(`${res}${atlas}.png`) || archive.getBytes(`${res}${atlas}.til`))
    const { rects, width, height } = packTiles(group)
    const til = IniDocument.parse("")
    let tile = 0
    group.forEach((image, at) => {
      const [x, y] = rects[at]
      const slices = image.tiles.sections().filter((section) => /^IMG\d+$/.test(section)).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))
      for (const slice of slices) {
        tile++
        renamed.set(`${image.name.toLowerCase()},${slice.slice(3)}`, `${atlas},${tile}`)
        til.appendSection(`IMG${tile}`, entriesOf(image.tiles, slice).map(({ key, value }) => {
          // INNER_RECT 和 SOURCE_RECT 一样是整张图里的绝对坐标。
          const source = key === "SOURCE_RECT" || key === "INNER_RECT" ? rectOf(value) : undefined
          return { key, value: source ? [source[0] + x, source[1] + y, source[2], source[3]].join(",") : value }
        }))
      }
      archive.delete(`${res}${image.name}.png`)
      archive.delete(`${res}${image.name}.til`)
    })
    archive.setText(`${res}${atlas}.til`, `[GLOBAL]\r\nTILE_NUM=${tile}\r\n${til.toString().replace(/\r?\n/g, "\r\n")}`)
    archive.setBytes(`${res}${atlas}.png`, await compose(width, height, group.map((image, at) => ({ png: image.png, x: rects[at][0], y: rects[at][1] }))))
  }
  for (const path of archive.names()) {
    if (!path.startsWith(`${theme}/skin/`) || !/\.(?:css|ini|cnd|pop)$/i.test(path)) continue
    const text = archive.getText(path)
    // A reference is the whole `name,slice` value: image names may start with a digit (BDA resource IDs).
    const next = text.replace(/^(\w*IMG\w*\s*=\s*)(.+)$/gm, (_, key: string, value: string) =>
      key + value.split(";").map((token) => {
        const reference = /^\s*(.+?)\s*,\s*(\d+)\s*$/.exec(token)
        return reference && renamed.get(`${reference[1].toLowerCase()},${reference[2]}`) || token
      }).join(";"))
    if (next !== text) archive.setText(path, next)
  }
}
