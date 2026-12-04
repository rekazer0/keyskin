import { baiduOffsetWriter } from "../baidu-offsets.ts"
import { IniDocument } from "../ini.ts"
import { foregroundLayer, foregroundSlot } from "../preview-planes.ts"
import { foregroundOffset, paddedRect, type PreviewItem } from "../preview-items.ts"
import { PalmBoard, list, type PalmOrientation, type PalmTheme } from "../palm/palm-board.ts"
import { asObject } from "../palm/sxi-ini.ts"
import { SXI_SKIN_PATH, encodeSkinJson, parseSkinJson, sxiFragment } from "../palm/sxi-json.ts"
import { ssfKeyBinding } from "../ssf/ssf-keymap.ts"
import { ssfForeground } from "../ssf/ssf-parts.ts"
import { ssfResolutionTwins } from "../ssf/ssf-resolutions.ts"
import { artworkKeys, type LayerArtworkTarget } from "./canvas-layer-artwork"
import { preview } from "./canvas-interaction"
import { effectiveKeySection, genConfigPath } from "./config-context"
import { orientation } from "./dom"
import { commitTextChanges } from "./edit-history"
import { ssfPackage, ssfThemeFolder } from "./ssf-documents"
import { sxiPointer } from "./sxi-documents"
import { appState } from "./state"

type TextChange = Parameters<typeof commitTextChanges>[0][number]

export function moveForeground(target: LayerArtworkTarget, dx: number, dy: number, check: () => void, drop?: PreviewItem): LayerArtworkTarget | undefined {
  if (!dx && !dy && !drop) return
  check()
  const slot = foregroundSlot(target.layer)
  const key = artworkKeys().find(({ section }) => section === target.section)
  if (!key || slot === undefined) return
  if (key.foreRect) throw new Error("固定前景区域不支持独立移动")
  const format = appState.archive?.format
  if (format === "bdi" || format === "bds") {
    if (effectiveKeySection(key.section) !== key.section) throw new Error("请切回默认键盘状态后移动前景")
    return moveBaiduForeground(key, slot, dx, dy, drop)
  } else if (format === "sxi") {
    commitTextChanges(palmOffset(key.section, slot, dx, dy))
  } else if (format === "ssf" && !slot) {
    commitTextChanges(sogouOffset(key.section, dx / key.rect.width, dy / key.rect.height))
  } else throw new Error("当前前景不支持独立移动")
}

function moveBaiduForeground(key: PreviewItem, slot: number, dx: number, dy: number, drop?: PreviewItem): LayerArtworkTarget | undefined {
  const archive = appState.archive!
  const layoutPath = appState.layoutPath, genPath = genConfigPath()
  const layoutBefore = archive.getText(layoutPath), genBefore = archive.getText(genPath)
  const layout = IniDocument.parse(layoutBefore), gen = IniDocument.parse(genBefore)
  const area = paddedRect(key)
  const [x, y] = foregroundOffset(preview.offsets, key, slot, area)
  const section = drop?.section ?? key.section
  let destSlot = slot
  if (drop) {
    if (drop.foreRect || effectiveKeySection(section) !== section) throw new Error("当前按键不支持移入前景")
    const style = key.foreStyles[slot]
    if (!style || style === "0") return
    // Keep occupied slots (including their offsets and animations) at their original indices.
    const styles = drop.foreStyles.slice()
    const occupied = (index: number) => Boolean((styles[index] && styles[index] !== "0") ||
      (drop.foreAnimStyles[index] && drop.foreAnimStyles[index] !== "0"))
    while (occupied(destSlot)) destSlot++
    while (styles.length <= destSlot) styles.push("0")
    styles[destSlot] = style
    layout.set(section, "FORE_STYLE", styles.join(","))
    const remaining = key.foreStyles.slice()
    remaining[slot] = "0"
    layout.set(key.section, "FORE_STYLE", remaining.join(","))
    const animation = key.foreAnimStyles[slot]
    if (animation && animation !== "0") {
      const animations = drop.foreAnimStyles.slice()
      while (animations.length <= destSlot) animations.push("0")
      animations[destSlot] = animation
      layout.set(section, "FORE_ANIM_STYLE", animations.join(","))
      clearSlot(layout, key.section, "FORE_ANIM_STYLE", slot)
    }
    clearSlot(layout, key.section, "POS_TYPE", slot)
    clearSlot(layout, key.section, "FORE_OFFSET", slot, ";", "")
    const dest = paddedRect(drop)
    dx += area.x + area.width / 2 - dest.x - dest.width / 2
    dy += area.y + area.height / 2 - dest.y - dest.height / 2
  }
  const offsets: Array<[number, number] | undefined> = []
  offsets[destSlot] = [x + dx, y + dy]
  baiduOffsetWriter(gen)(layout, section, offsets)
  commitTextChanges([{ path: layoutPath, before: layoutBefore, after: layout.toString() },
    { path: genPath, before: genBefore, after: gen.toString() }])
  if (drop) return { section, layer: foregroundLayer(destSlot) }
}

function clearSlot(layout: IniDocument, section: string, field: string, slot: number, separator = ",", empty = "0"): void {
  const values = layout.get(section, field)?.split(separator)
  if (!values || slot >= values.length) return
  values[slot] = empty
  while (empty === "" && values.at(-1)?.trim() === "") values.pop()
  if (values.length) layout.set(section, field, values.join(separator))
  else layout.remove(section, field)
}

function palmOffset(section: string, slot: number, dx: number, dy: number): TextChange[] {
  const pointer = sxiPointer(appState.layoutPath)
  if (!pointer) throw new Error("当前前景不支持独立移动")
  const before = appState.archive!.getText(SXI_SKIN_PATH), skin = parseSkinJson(before)
  const board = new PalmBoard(skin, pointer[0] as PalmTheme, pointer[1].replace(/_layout$/, "") as PalmOrientation, pointer[3])
  const document = asObject(sxiFragment(skin, pointer))
  const owner = list(document?.keys).map(asObject).find(key => `KEY${key?.id}` === section)
  const base = asObject(owner?.b), active = board.keys(preview.skinState).find(key => key.section === section)?.base
  if (!document || !base || !active) throw new Error("当前前景不支持独立移动")
  const refs = list(base.base_o).slice()
  if (active.fores[slot] !== list(base.base_f)[slot] || active.offsets[slot] !== refs[slot]) throw new Error("请切回默认键盘状态后移动前景")
  const [x, y] = board.offset(refs[slot]) ?? [0, 0]
  const global = asObject(asObject(sxiFragment(skin, [...pointer.slice(0, 3), "defaultGlobal"]))?.offset)
  const local = asObject(document.offset) ?? {}
  const table = { ...global, ...local }
  const point = [x + dx, y + dy]
  const id = Object.keys(table).find(id => String(asObject(table[id])?.p) === point.join(","))
    ?? String(Math.max(0, ...Object.keys(table).map(Number).filter(Number.isFinite), ...refs.map(Number).filter(Number.isFinite)) + 1)
  if (!table[id]) local[id] = { p: point }
  document.offset = local
  while (refs.length <= slot) refs.push(0)
  refs[slot] = Number(id)
  base.base_o = refs
  if (board.keys(preview.skinState).find(key => key.section === section)?.base.offsets[slot] !== Number(id))
    throw new Error("请切回默认键盘状态后移动前景")
  return [{ path: SXI_SKIN_PATH, before, after: encodeSkinJson(skin) }]
}

function sogouOffset(section: string, dx: number, dy: number): TextChange[] {
  const archive = appState.archive!, layout = appState.layoutDocument!, folder = ssfThemeFolder()
  const layoutName = appState.layoutPath.split("/").pop()!
  const binding = ssfKeyBinding(layoutName, layout.get(section, "CENTER")?.trim() ?? "", orientation.value === "land",
    layout.get(section, "SSF_SECTION"), layout.get(section, "SSF_BG"), layout.get(section, "SSF_FG"))
  if (!folder || !binding) throw new Error("这个搜狗前景没有可调整的位置")
  const skinPath = `${folder}phoneSkin.ini`
  const paths = [skinPath, ...ssfResolutionTwins(archive.names(), skinPath, ssfPackage()?.folder("light").split("/")[1] || undefined)]
  return paths.flatMap((path, index) => {
    const keysPath = path.replace(/phoneSkin\.ini$/, "keys.ini")
    if (index && !archive.isText(keysPath)) return []
    const before = archive.getText(keysPath), keys = IniDocument.parse(before)
    const foreground = ssfForeground(IniDocument.parse(archive.getText(path)), keys, binding)
    if (foreground?.kind !== "keys") {
      if (!index) throw new Error("只有配置了前景图片的搜狗按键可以拖动位置")
      return []
    }
    const rect = foreground.rect
    if (!rect || rect[2] <= rect[0] || rect[3] <= rect[1]) {
      if (!index) throw new Error("这个搜狗前景没有可平移的 FG_RECT")
      return []
    }
    keys.set(foreground.owner, "FG_RECT", rect.map((value, i) => Number((value + (i % 2 ? dy : dx)).toFixed(8))).join(","))
    return [{ path: keysPath, before, after: keys.toString() }]
  })
}
