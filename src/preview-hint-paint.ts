import { canvasFont } from "./atlas.ts"
import { drawVisual, phoneForegroundVisual } from "./preview-draw.ts"
import { isLegacyHintInputKey, legacyHintCandidates, legacyHintIconID, legacyHintSelectedIndex, legacyHintText } from "./preview-hints.ts"
import type { PreviewItem } from "./preview-items.ts"
import type { Preview } from "./preview.ts"

type HintDirection = Parameters<typeof legacyHintIconID>[1]

export function legacyPreviewHint(self: Preview, key: PreviewItem, direction: HintDirection = "center") {
  const config = direction === "hold" ? self.longHint ?? self.shortHint : self.shortHint
  if (!config) return
  const candidates = direction === "hold" || direction === "up" && config.upIcon
    ? legacyHintCandidates(key, direction, Boolean(self.stateDocument) || self.bdaHints || Boolean(config.defaultCandidates))
    : []
  if (!isLegacyHintInputKey(key) && !candidates.length) return
  const bar = candidates.length > 0 && Boolean(config.barIcon)
  const id = bar ? config.barIcon : legacyHintIconID(config, direction)
  const icon = id && config.icons.get(id)
  if (!icon) return
  return { icon, direction, key, candidates, bar, cellStyle: icon.cellStyle ?? config.cellStyle, cellSize: icon.cellSize ?? config.cellSize }
}

export async function resolvePreviewHint(self: Preview, hint: NonNullable<ReturnType<typeof legacyPreviewHint>>, index?: number) {
  const { icon, key, direction, candidates, bar, cellStyle, cellSize } = hint
  const visual = (style: string, pressed = false) => self.resolveVisual(style, pressed).catch(() => undefined)
  const [back, fore, text, selectedText, cellBack, cellSelected] = await Promise.all([
    visual(icon.backStyle), visual(icon.foreStyle),
    self.resolver?.resolveText(icon.foreStyle, false), self.resolver?.resolveText(icon.foreStyle, true),
    bar && cellStyle ? visual(cellStyle) : undefined,
    bar && cellStyle ? visual(cellStyle, true) : undefined,
  ])
  const [baseWidth, height] = icon.size
  const [offsetX, offsetY] = icon.position
  const [left, top, right, bottom] = icon.padding
  const desiredCellWidth = cellSize?.[0] && cellSize[0] > 0 ? cellSize[0] : Math.max(
    self.panelWidth / (self.stateDocument || self.bdaHints ? 14 : 24), text?.fontSize ?? 0, cellSelected?.source?.[2] ?? 0,
  )
  const width = bar ? Math.min(self.panelWidth, Math.max(baseWidth, left + right + candidates.length * desiredCellWidth)) : baseWidth
  const cellWidth = bar ? (width - left - right) / candidates.length : desiredCellWidth
  const x = Math.max(0, Math.min(self.panelWidth - width, key.rect.x + (key.rect.width - width) / 2 + offsetX))
  const nineKeyBar = self.bdaHints && direction === "hold" && /^\d$/.test(key.up) && candidates.length > 3
  const rect = { x, y: nineKeyBar ? -height + offsetY : key.rect.y - height + offsetY, width, height }
  const foreground = phoneForegroundVisual(fore)
  const defaultFontSize = Math.max(18, Math.min(42, height * 0.25))
  const drawText = (context: CanvasRenderingContext2D, action: string, x: number, y: number, style = text) => {
    context.fillStyle = style?.color ?? (self.theme === "dark" ? "#f5f5f7" : "#17191c")
    context.font = canvasFont(style?.fontSize ?? defaultFontSize, style)
    context.textAlign = "center"
    context.textBaseline = "middle"
    context.fillText(action, x, y)
  }
  const paint = (context: CanvasRenderingContext2D) => {
    if (back) drawVisual(context, back, rect, true)
    if (foreground) drawVisual(context, foreground, rect, false)
    if (bar) {
      const selected = direction === "up" ? 0 : index ?? legacyHintSelectedIndex(key, candidates)
      const cellHeight = cellSize?.[1] && cellSize[1] > 0 ? Math.min(cellSize[1], height - top - bottom) : height - top - bottom
      const cells = candidates.map((_, index) => ({ x: rect.x + left + index * cellWidth, y: rect.y + top, width: cellWidth, height: cellHeight }))
      if (cellBack || cellSelected) {
        cells.forEach((cell, index) => drawVisual(context, index === selected ? cellSelected : cellBack, cell, true))
      }
      cells.forEach((cell, index) => drawText(context, candidates[index], cell.x + cell.width / 2, cell.y + cell.height / 2,
        index === selected ? selectedText ?? text : text))
    } else {
      const action = legacyHintText(key, direction)
      if (action) drawText(context, action, rect.x + left + (width - left - right) / 2, rect.y + top + (height - top - bottom) / 2)
    }
  }
  return { cellWidth, paint }
}
