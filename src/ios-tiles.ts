import { strFromU8, strToU8 } from "fflate"
import { tileRect } from "./tiles.ts"
import { IniDocument } from "./ini.ts"
import { strictUtf8, withoutTextNoise } from "./skin-text.ts"

/** Android finds a .til slice by its [IMGn] name, iOS numbers slices in the order they appear: write them as IMG1, IMG2, … */
export function sortIosTiles(files: Map<string, Uint8Array>): void {
  const ordinals = new Map<string, Map<number, number>>()
  for (const [path, bytes] of files) {
    if (!path.endsWith(".til")) continue
    const original = strFromU8(bytes)
    const text = original.replace(/^([ \t]*(?:SOURCE|INNER)_RECT[ \t]*=)([^\r\n]*)/gim, (line, prefix, value) => {
      const rect = tileRect(value, true)
      return rect && !tileRect(value) ? prefix + rect.join(",") : line
    })
    if (text !== original) files.set(path, strToU8(text))
    const sections = text.split(/(?=^\[)/m).map((section) => section.endsWith("\n") ? section : `${section}\n`)
    const index = (section: string) => Number(section.match(/^\[IMG(\d+)\]/i)?.[1] ?? NaN)
    const tiles = sections.filter((section) => index(section) >= 0)
    const sorted = [...tiles].sort((a, b) => index(a) - index(b))
    if (sorted.some((section, i) => index(section) !== i + 1)) {
      ordinals.set(path, new Map(sorted.map((section, i) => [index(section), i + 1])))
    }
    if (sorted.every((section, i) => section === tiles[i])) continue
    let next = 0
    files.set(path, strToU8(sections.map((section) => index(section) >= 0 ? sorted[next++] : section).join("")))
  }
  if (!ordinals.size) return
  // 编号从 0 开始或中间跳号时，排序后样式里的编号还要换成 iOS 的实际序位。
  const remap = (text: string, root: string, shared: string) =>
    text.replace(/^([ \t]*[A-Z_]*IMG[ \t]*=[ \t]*([^,\r\n]+),[ \t]*)(\d+)/gim,
      (match, prefix: string, name: string, id: string) => {
        const local = root + name.trim()
        const base = files.has(local + ".til") && files.has(local + ".png") ? local : shared + name.trim()
        const ordinal = ordinals.get(base + ".til")?.get(Number(id))
        return ordinal === undefined ? match : prefix + ordinal
      })
  for (const [path, bytes] of [...files]) {
    if (!path.endsWith("/res/default.css")) continue
    const root = path.slice(0, -"default.css".length)
    const shared = root.replace(/(?:port|land)\/res\/$/, "res/")
    const text = strFromU8(bytes)
    const next = remap(text, root, shared)
    if (next !== text) files.set(path, strToU8(next))
    // 共用样式表但横竖屏图集顺序不同时，只有实际引用不同的方向需要单独的样式表。
    if (shared !== root) continue
    for (const direction of ["port", "land"]) {
      const local = root.replace(/res\/$/, direction + "/res/")
      if (files.has(local + "default.css")) continue
      const css = remap(text, local, shared)
      if (css !== next) files.set(local + "default.css", strToU8(css))
    }
  }
}

/** Give each slice its iOS ordinal as the Android section name, without moving its contents. */
export function bdiTilesForAndroid(path: string, bytes: Uint8Array): Uint8Array {
  const clean = withoutTextNoise(bytes) ?? bytes
  let text: string
  try { text = strictUtf8.decode(clean) }
  catch { throw new Error(`无法转换 ${path}：切片表不是有效的 UTF-8 文本`) }
  if (text.includes("\0")) throw new Error(`无法转换 ${path}：切片表含有无效字符`)
  const document = IniDocument.parse(text)
  if (!document.renumberSections("IMG", "file").size) return clean
  const count = document.sections().filter((section) => /^IMG\d+$/.test(section)).length
  if (document.hasSection("GLOBAL")) {
    document.set("GLOBAL", "TILE_NUM", String(count))
    return strToU8(document.toString())
  }
  const eol = text.match(/\r\n|\n|\r/)?.[0] ?? "\n"
  return strToU8(document.toString().replace(/^\uFEFF?/, (bom) => `${bom}[GLOBAL]${eol}TILE_NUM=${count}${eol}${eol}`))
}
