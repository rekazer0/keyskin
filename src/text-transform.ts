export const TEXT_TRANSFORM = "KEYSKIN_TEXT_TRANSFORM"

/** Scale around the label's native anchor, then translate in layout pixels. */
export type TextTransform = [sx: number, sy: number, dx: number, dy: number]

export function parseTextTransform(value: string | undefined): TextTransform | undefined {
  if (!value) return
  const parts = value.split(",").map(Number)
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[0] > 0 && parts[1] > 0) return parts as TextTransform
}

export function withTextTransform(context: CanvasRenderingContext2D, x: number, y: number,
  transform: TextTransform | undefined, draw: (x: number, y: number) => void): void {
  if (!transform) return draw(x, y)
  const [sx, sy, dx, dy] = transform
  context.save()
  context.translate(x + dx, y + dy)
  context.scale(sx, sy)
  draw(0, 0)
  context.restore()
}
