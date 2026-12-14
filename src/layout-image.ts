import { cloneStyle, nextStyleID, updateStyleCounter } from "./style-properties.ts"
import { IniDocument } from "./ini.ts"
import { effectivePanelSection, privatePanelStateSection } from "./panel-tools.ts"
import { nextTileIndex, updateTileSlice, withTileHeader, type TileRect, type TileSlice } from "./tiles.ts"

export type LayoutKeyGeometry = { section: string; rect: TileRect }
export type LayoutImageTarget = "panel" | "key-normal" | "key-highlight" | "fore-normal" | "fore-highlight" | "candidate"
export type LayoutImagePlan = {
  target: LayoutImageTarget
  keys: LayoutKeyGeometry[]
  slices: TileSlice[]
  indices: Map<string, number>
  panelIndex?: number
  replaceLayer?: boolean
  preserveAppearance?: boolean
  layerPressed?: boolean
  foregroundSlot?: number
}
type LayoutImageAlphaMode = 1 | 2

export function layoutKeyRects(layout: IniDocument, selected: readonly string[] = [], panelSize?: readonly [number, number]): LayoutKeyGeometry[] {
  const filter = selected.length ? new Set(selected) : undefined
  const size = panelSize ?? layout.get("PANEL", "SIZE")?.split(",").map(Number)
  return layout.sections().flatMap((section) => {
    if (!/^KEY\d+$/.test(section) || (filter && !filter.has(section))) return []
    const values = layout.get(section, "VIEW_RECT")?.split(",").map(Number)
    if (!values || values.length !== 4 || values.some((value) => !Number.isFinite(value))) return []
    if (size?.length === 2 && values[0] <= 0 && values[1] <= 0 && values[2] >= size[0] * 0.9 && values[3] >= size[1] * 0.9) return []
    return [{ section, rect: values as TileRect }]
  })
}

export function validateKeyRects(keys: readonly LayoutKeyGeometry[], panelWidth: number, panelHeight: number): string | undefined {
  for (const { section, rect: [x, y, width, height] } of keys) {
    if (![x, y, width, height].every(Number.isInteger) || width <= 0 || height <= 0 || x < 0 || y < 0 || x + width > panelWidth || y + height > panelHeight) {
      return `${section} 的 VIEW_RECT 超出键盘面板范围`
    }
  }
}

export function planLayoutImage(target: LayoutImageTarget, keys: readonly LayoutKeyGeometry[], tileDocument: IniDocument, panelWidth: number, panelHeight: number): LayoutImagePlan {
  const start = nextTileIndex(tileDocument)
  const slices: TileSlice[] = []
  const indices = new Map<string, number>()
  let index = start
  if (target === "panel" || target === "candidate") {
    slices.push({ index, source: [0, 0, panelWidth, panelHeight] })
    return { target, keys: [], slices, indices, panelIndex: index }
  }
  for (const key of keys) {
    indices.set(key.section, index)
    slices.push({ index, source: key.rect })
    index += 1
  }
  return { target, keys: [...keys], slices, indices }
}

function layoutImageTileDocument(plan: LayoutImagePlan, alphaMode: LayoutImageAlphaMode): IniDocument {
  const tiles = IniDocument.parse(`[GLOBAL]\r\nUSE_ALPHA=${alphaMode}\r\n\r\n`)
  for (const slice of plan.slices) updateTileSlice(tiles, slice)
  return withTileHeader(tiles)
}

export function layoutImageTileBytes(plan: LayoutImagePlan, alphaMode: LayoutImageAlphaMode): Uint8Array {
  return new TextEncoder().encode(`\uFEFF${layoutImageTileDocument(plan, alphaMode).toString()}`)
}

// 图片跟随布局 / 布局跟随图片：切片源改为图像里检测到的网格单元，按键按索引取对应切片。
// 布局文件里的 KEY 顺序不一定是屏幕阅读顺序，先按坐标（y 优先、x 次之）排序再与网格单元配对。
function keysInReadingOrder(keys: readonly LayoutKeyGeometry[]): LayoutKeyGeometry[] {
  return [...keys].sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])
}

export function matchLayoutKeysToCells(layout: IniDocument, keys: readonly LayoutKeyGeometry[], cells: readonly TileRect[]): LayoutKeyGeometry[] {
  const ordered = keysInReadingOrder(keys)
  if (cells.length < ordered.length) {
    layout.removeSections(ordered.slice(cells.length).map((key) => key.section))
    return ordered.slice(0, cells.length)
  }
  if (cells.length === ordered.length || !ordered.length) return ordered

  let number = Math.max(0, ...layout.sections().flatMap((section) => {
    const match = section.match(/^KEY(\d+)$/)
    return match ? [Number(match[1])] : []
  })) + 1
  const template = ordered.at(-1)!
  const entries = layout.entries(template.section)
  for (const cell of cells.slice(ordered.length)) {
    const section = `KEY${number++}`
    layout.appendSection(section, entries.map(({ key, value }) => ({
      key,
      value: key === "VIEW_RECT" ? cell.map(Math.round).join(",") : value,
    })))
    ordered.push({ section, rect: cell })
  }
  return ordered
}

export function planLayoutImageSlices(target: LayoutImageTarget, keys: readonly LayoutKeyGeometry[], cells: readonly TileRect[], tileDocument: IniDocument): LayoutImagePlan {
  const start = nextTileIndex(tileDocument)
  const ordered = keysInReadingOrder(keys)
  if (cells.length === 1) {
    return {
      target,
      keys: ordered,
      slices: [{ index: start, source: cells[0] }],
      indices: new Map(ordered.map((key) => [key.section, start])),
    }
  }
  const slices: TileSlice[] = []
  const indices = new Map<string, number>()
  let index = start
  for (let i = 0; i < ordered.length; i += 1) {
    const cell = cells[i] ?? ordered[i].rect
    indices.set(ordered[i].section, index)
    slices.push({ index, source: cell })
    index += 1
  }
  return { target, keys: ordered, slices, indices }
}

// 布局跟随图片：把按键 VIEW_RECT 改写为检测到的网格单元，并把面板尺寸改为图片尺寸。
export function applyLayoutImageRects(layout: IniDocument, keys: readonly LayoutKeyGeometry[], cells: readonly TileRect[], panelWidth: number, panelHeight: number): void {
  const ordered = keysInReadingOrder(keys)
  for (let i = 0; i < ordered.length; i += 1) {
    const cell = cells[i]
    if (!cell) continue
    layout.set(ordered[i].section, "VIEW_RECT", cell.map(Math.round).join(","))
  }
  layout.set("PANEL", "SIZE", `${Math.round(panelWidth)},${Math.round(panelHeight)}`)
}

function replaceStyleImage(styles: IniDocument, section: string, pressed: boolean, image: string): void {
  if (!pressed) for (const attribute of ["IMG", "COLOR"]) {
    if (styles.get(section, `HL_${attribute}`) === undefined) styles.set(section, `HL_${attribute}`, styles.get(section, `NM_${attribute}`) ?? "")
  }
  styles.set(section, pressed ? "HL_COLOR" : "NM_COLOR", "")
  styles.set(section, pressed ? "HL_IMG" : "NM_IMG", image)
}

function cloneBackground(styles: IniDocument, config: IniDocument, section: string, plan: LayoutImagePlan, base: string, effectiveStyle?: string): void {
  const nextID = nextStyleID(styles)
  const source = `STYLE${(plan.layerPressed === undefined ? undefined : effectiveStyle) ?? config.get(section, "BACK_STYLE")?.split(",")[0].trim() ?? "0"}`
  const cloned = cloneStyle(styles, source, nextID)
  const image = `${base},${plan.panelIndex}`
  if (plan.layerPressed !== undefined) replaceStyleImage(styles, cloned, plan.layerPressed, image)
  else {
    styles.set(cloned, "NM_IMG", image)
    styles.set(cloned, "HL_IMG", image)
  }
  config.set(section, "BACK_STYLE", cloned.replace("STYLE", ""))
  updateStyleCounter(styles)
}

export function applyCandidateImageStyles(styles: IniDocument, cand: IniDocument, plan: LayoutImagePlan, base: string, effectiveStyle?: string): void {
  cloneBackground(styles, cand, "CAND", plan, base, effectiveStyle)
}

export function applyLayoutImageStyles(target: LayoutImageTarget, layout: IniDocument, styles: IniDocument, plan: LayoutImagePlan, base: string,
  { skinState, panelStyle }: { skinState?: number; panelStyle?: string } = {}): void {
  const replacingLayer = plan.replaceLayer || plan.layerPressed !== undefined
  let nextID = nextStyleID(styles)
  if (target === "panel") {
    cloneBackground(styles, layout, "PANEL", plan, base, panelStyle)
    return
  }
  for (const key of plan.keys) {
    const index = plan.indices.get(key.section)
    const effective = replacingLayer ? effectivePanelSection(layout, key.section, skinState) : key.section
    const read = (field: string) => layout.get(effective, field) ?? layout.get(key.section, field)
    const writable = () => effective === key.section ? key.section : privatePanelStateSection(layout, key.section, skinState)
    if (target === "key-normal" || target === "key-highlight") {
      if (index === undefined) continue
      const highlight = target === "key-highlight"
      const field = (replacingLayer || plan.preserveAppearance) && highlight && read("HL_BACK_STYLE") ? "HL_BACK_STYLE" : "BACK_STYLE"
      const sourceID = `STYLE${read(field)?.split(",")[0].trim() ?? "0"}`
      const cloned = cloneStyle(styles, sourceID, nextID++)
      const image = `${base},${index}`
      if (replacingLayer) replaceStyleImage(styles, cloned, highlight, image)
      else {
        if (plan.preserveAppearance && !highlight && styles.get(cloned, "HL_IMG") === undefined) {
          styles.set(cloned, "HL_IMG", styles.get(cloned, "NM_IMG") ?? "")
        }
        styles.set(cloned, highlight ? "HL_IMG" : "NM_IMG", image)
      }
      layout.set(writable(), field, cloned.replace("STYLE", ""))
    } else {
      const pressed = target === "fore-highlight"
      const field = pressed ? "HL_IMG" : "NM_IMG"
      const old = read("FORE_STYLE")?.trim()
      const existing = old ? old.split(",") : []
      const slot = plan.foregroundSlot
      if (slot === undefined) {
        if (index === undefined) continue
        const cloned = `STYLE${nextID++}`
        styles.appendSection(cloned, [{ key: field, value: `${base},${index}` }])
        existing.push(cloned.replace("STYLE", ""))
      } else {
        const source = `STYLE${existing[slot]?.trim() ?? ""}`
        const normal = styles.get(source, "NM_IMG")
        const highlight = styles.get(source, "HL_IMG")
        if (index === undefined && !(pressed ? highlight ?? normal : normal)) continue
        const cloned = cloneStyle(styles, source, nextID++)
        if (!pressed && highlight === undefined) styles.set(cloned, "HL_IMG", normal ?? "")
        styles.set(cloned, field, index === undefined ? "" : `${base},${index}`)
        while (existing.length < slot) existing.push("0")
        existing[slot] = cloned.replace("STYLE", "")
      }
      const refs = existing.join(",")
      if (refs && refs !== old) layout.set(writable(), "FORE_STYLE", refs)
    }
  }
  updateStyleCounter(styles)
}
