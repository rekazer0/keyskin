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

/** 新样式的编号：已用编号的最大值加一（BDI/BDS 与手心同一条规则）。 */
export function nextStyleNumber(ids: readonly number[]): number {
  return Math.max(0, ...ids) + 1
}

export function nextStyleID(styles: IniDocument): number {
  const ids = styles.sections().flatMap((section) => {
    const match = section.match(/^STYLE(\d+)$/)
    return match ? [Number(match[1])] : []
  })
  const counter = Number(styles.get("GLOBAL", "STYLE_NUM"))
  return nextStyleNumber([...ids, Number.isFinite(counter) ? counter : 0])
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

export function cloneStyle(styles: IniDocument, sourceID: string, nextID: number): string {
  const source = styles.entries(sourceID).map(({ key, value }) => ({ key, value }))
  styles.appendSection(`STYLE${nextID}`, source)
  return `STYLE${nextID}`
}

export function updateStyleCounter(styles: IniDocument): void {
  const ids = styles.sections().flatMap((section) => {
    const match = section.match(/^STYLE(\d+)$/)
    return match ? [Number(match[1])] : []
  })
  if (!ids.length) return
  if (!styles.sections().includes("GLOBAL")) styles.appendSection("GLOBAL", [])
  styles.set("GLOBAL", "STYLE_NUM", String(Math.max(...ids)))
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
