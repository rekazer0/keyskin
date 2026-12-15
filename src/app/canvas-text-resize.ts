import type { IniDocument } from "../ini.ts"
import { cloneStyle, nextStyleID, updateStyleCounter } from "../style-properties.ts"
import type { Rect } from "../preview-items.ts"
import { foregroundSlot, type PreviewLayer } from "../preview-planes.ts"
import { parseTextTransform, TEXT_TRANSFORM, type TextTransform } from "../text-transform.ts"
import { effectiveKeySection, styleConfigPath } from "./config-context"
import { commitTextChanges } from "./edit-history"
import { appState } from "./state"
import { styleConfigDocument } from "./style-picker"
import type { LayerEditFrame } from "./canvas-layer-transform"

export type TextResize = { section: string; transform: TextTransform }

function styleSection(slots: readonly string[], slot: number): string {
  return `STYLE${slots[slot] ?? ""}`
}

function foregroundSlots(layout: IniDocument | undefined, section: string): string[] {
  return (layout?.get(section, "FORE_STYLE") ?? "").split(",").map((id) => id.trim()).filter(Boolean)
}

export function textResizeSource({ target, artwork }: LayerEditFrame) {
  const section = target?.section, anchor = artwork?.text?.anchor
  if (!section || !anchor || artwork.hasImage || effectiveKeySection(section) !== section) return
  const slot = foregroundSlot(target.layer)
  const styles = styleConfigDocument()
  if (slot === undefined || !styles) return
  const style = styleSection(foregroundSlots(appState.layoutDocument, section), slot)
  if (!styles.get(style, "SHOW")?.trim() || ["NM_IMG", "HL_IMG"].some((field) => styles.get(style, field) !== undefined)) return
  const previous: TextTransform = parseTextTransform(styles.get(style, TEXT_TRANSFORM)) ?? [1, 1, 0, 0]
  return { section, anchor, slot, previous }
}

export function resizedText(frame: LayerEditFrame, bounds: Rect) {
  const source = textResizeSource(frame)
  if (!source) return
  const { anchor, section, slot, previous: [sx, sy, dx, dy] } = source
  const old = frame.bounds
  const x = bounds.width / old.width, y = bounds.height / old.height
  const transform: TextTransform = [sx * x, sy * y,
    bounds.x + (anchor.x + dx - old.x) * x - anchor.x,
    bounds.y + (anchor.y + dy - old.y) * y - anchor.y]
  return { section, slot, transform }
}

export function applyTextResizes(layout: IniDocument, styles: IniDocument, slot: number | undefined, edits: readonly TextResize[]): void {
  if (slot === undefined || !edits.length) return
  let next = nextStyleID(styles)
  for (const { section, transform } of edits) {
    const slots = foregroundSlots(layout, section)
    const clone = cloneStyle(styles, styleSection(slots, slot), next)
    styles.set(clone, TEXT_TRANSFORM, transform.join(","))
    slots[slot] = String(next++)
    layout.set(section, "FORE_STYLE", slots.join(","))
  }
  updateStyleCounter(styles)
}

export function saveTextResizes(layer: PreviewLayer, edits: readonly TextResize[], check: () => void): void {
  if (!edits.length) return
  check()
  const archive = appState.archive!
  const path = appState.layoutPath, stylePath = styleConfigPath()
  const layoutBefore = archive.getText(path), styleBefore = archive.getText(stylePath)
  const layout = archive.readIni(path, layoutBefore), styles = archive.readIni(stylePath, styleBefore)
  applyTextResizes(layout, styles, foregroundSlot(layer), edits)
  commitTextChanges([{ path, before: layoutBefore, after: layout.toString() },
    { path: stylePath, before: styleBefore, after: styles.toString() }])
}
