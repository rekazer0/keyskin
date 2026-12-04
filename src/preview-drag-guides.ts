import type { Preview } from "./preview.ts"
import { keySpacingGuides, type DragGuide } from "./layout.ts"
import { isSpacingKey, type PreviewItem, type Rect } from "./preview-items.ts"

function selectionSpacing(self: Preview, visible: readonly PreviewItem[]) {
  if (!self.showKeySpacing || self.mode !== "edit" || self.animationView || self.planes || self.layerFocus ||
    self.layerDraft || self.layerMoveDraft || !self.selected.size) return
  const selected: Rect[] = [], other: Rect[] = []
  for (const item of visible) if (isSpacingKey(item, self)) {
    (self.itemSelected(item) ? selected : other).push(item.rect)
  }
  return keySpacingGuides(selected, other)
}

export function paintDragGuides(self: Preview, context: CanvasRenderingContext2D, visible: readonly PreviewItem[]): void {
  const guides = self.editDrag?.guides ?? selectionSpacing(self, visible)
  if (guides?.length) paintGuides(context, guides, self.logicalSize(), self.canvas.getBoundingClientRect())
}

export function paintGuides(context: CanvasRenderingContext2D, guides: readonly DragGuide[],
  size: { width: number; height: number }, { width, height }: { width: number; height: number }): void {
  if (!width || !height) return
  const sx = width / size.width, sy = height / size.height
  const style = getComputedStyle(context.canvas)
  const token = (name: string) => style.getPropertyValue(name).trim()
  const fontSize = parseFloat(token("--font-size-xs"))
  const padding = parseFloat(token("--space-xs"))
  const tick = parseFloat(token("--space-2xs"))
  const radius = parseFloat(token("--radius-sm"))
  const color = token("--guide-drag"), foreground = token("--guide-drag-label")
  const labels: { text: string; x: number; y: number }[] = []
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    context.moveTo(x1, y1)
    context.lineTo(x2, y2)
  }

  context.save()
  context.scale(1 / sx, 1 / sy)
  context.strokeStyle = context.fillStyle = color
  context.lineWidth = 1
  for (const guide of guides) {
    const horizontal = guide.axis === "x"
    const along = horizontal ? sx : sy, across = horizontal ? sy : sx
    const start = guide.start * along, end = guide.end * along
    const low = guide.low * across, high = guide.high * across
    const middle = (low + high) / 2
    const segment = (a: number, b: number, c: number, d: number) => horizontal ? line(a, b, c, d) : line(b, a, d, c)
    context.beginPath()
    if (guide.kind === "alignment") {
      segment(start, low, start, high)
    } else {
      context.globalAlpha = 0.15
      if (horizontal) context.fillRect(start, low, end - start, high - low)
      else context.fillRect(low, start, high - low, end - start)
      context.globalAlpha = 1
      segment(start, middle, end, middle)
      for (const at of [start, end]) segment(at, middle - tick, at, middle + tick)
      const center = (start + end) / 2
      labels.push({ text: String(Math.round(guide.end - guide.start)),
        x: horizontal ? center : middle + fontSize + padding * 2,
        y: horizontal ? middle - fontSize - padding : center })
    }
    context.stroke()
  }

  context.font = `600 ${fontSize}px ${token("--font-mono")}`
  context.textAlign = "center"
  context.textBaseline = "middle"
  const labelHeight = fontSize + tick * 2
  const placed: { x: number; y: number; width: number }[] = []
  for (const label of labels) {
    const labelWidth = context.measureText(label.text).width + padding * 2
    const x = Math.max(0, Math.min(width - labelWidth, label.x - labelWidth / 2))
    const y = Math.max(0, Math.min(height - labelHeight, label.y - labelHeight / 2))
    if (placed.some(box => x < box.x + box.width && x + labelWidth > box.x && Math.abs(y - box.y) < labelHeight)) continue
    placed.push({ x, y, width: labelWidth })
    context.beginPath()
    context.roundRect(x, y, labelWidth, labelHeight, radius)
    context.fillStyle = color
    context.fill()
    context.fillStyle = foreground
    context.fillText(label.text, x + labelWidth / 2, y + labelHeight / 2)
  }
  context.restore()
}
