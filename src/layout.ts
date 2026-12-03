import { IniDocument } from "./ini.ts"

export type LayoutRect = {
  section: string
  x: number
  y: number
  width: number
  height: number
}

export type LayoutAction =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "same-width"
  | "same-height"
  | "horizontal-gap"
  | "vertical-gap"
  | "swap"

// 检查器里的 LIST 是 [LIST] 段的整体候选栏（画布上作为一个可选中按钮）：
// 位置来自 POS、尺寸来自 CELL_SIZE × LIST_NUM、样式来自 BACK_STYLE/FORE_STYLE。
// LIST:n 仅为预览渲染的标点占位，不可单独选中。
const listCellUnit = /^LIST:(\d+)$/

export function isListCell(section: string): boolean {
  return section === "LIST" || listCellUnit.test(section)
}

function listPair(layout: IniDocument, key: string): [number, number] | undefined {
  const parts = layout.get("LIST", key)?.split(",").map(Number)
  if (!parts || parts.length !== 2 || parts.some((part) => !Number.isFinite(part))) return
  return [parts[0], parts[1]]
}

function setListPair(layout: IniDocument, key: string, pair: [number, number]): void {
  layout.set("LIST", key, pair.map(Math.round).join(","))
}

export function listCellValue(layout: IniDocument, section: string, name: string, countOverride?: number): string {
  if (!isListCell(section)) return layout.get(section, name) ?? ""
  if (name === "x" || name === "y") {
    const pair = listPair(layout, "POS") ?? [0, 0]
    return String(Math.round(pair[name === "x" ? 0 : 1]))
  }
  if (name === "width") {
    const cell = listPair(layout, "CELL_SIZE") ?? [0, 0]
    return String(Math.round(cell[0]))
  }
  if (name === "height") {
    const cell = listPair(layout, "CELL_SIZE") ?? [0, 0]
    const count = countOverride ?? (Number(layout.get("LIST", "LIST_NUM")) || 1)
    return String(Math.round(cell[1] * count))
  }
  if (name === "SHOW") return layout.get("LIST", "NAMES") ?? ""
  if (name === "CENTER") return layout.get("LIST", "VALUES") ?? ""
  return layout.get("LIST", name) ?? ""
}

export function listCellRect(layout: IniDocument, section: string): LayoutRect | undefined {
  if (!isListCell(section)) return
  const position = listPair(layout, "POS")
  const cell = listPair(layout, "CELL_SIZE")
  const count = Number(layout.get("LIST", "LIST_NUM"))
  if (!position || !cell || cell.some((value) => value <= 0) || !Number.isFinite(count) || count <= 0) return
  return {
    section,
    x: position[0],
    y: position[1],
    width: cell[0],
    height: cell[1] * count,
  }
}

export function setListCellValue(layout: IniDocument, section: string, name: string, value: string, countOverride?: number): void {
  if (!isListCell(section)) {
    layout.set(section, name, value)
    return
  }
  if (name === "x" || name === "y") {
    const pair = listPair(layout, "POS") ?? [0, 0]
    const number = Number(value)
    if (!Number.isFinite(number)) return
    pair[name === "x" ? 0 : 1] = number
    setListPair(layout, "POS", pair)
    return
  }
  if (name === "width") {
    const pair = listPair(layout, "CELL_SIZE") ?? [0, 0]
    const number = Number(value)
    if (!Number.isFinite(number) || number <= 0) return
    pair[0] = number
    setListPair(layout, "CELL_SIZE", pair)
    return
  }
  if (name === "height") {
    // 整体高度 = CELL_SIZE 高度 × LIST_NUM，编辑整体高度换算回单元高度
    const pair = listPair(layout, "CELL_SIZE") ?? [0, 0]
    const number = Number(value)
    if (!Number.isFinite(number) || number <= 0) return
    const count = countOverride ?? (Number(layout.get("LIST", "LIST_NUM")) || 1)
    pair[1] = Math.max(1, Math.round(number / count))
    setListPair(layout, "CELL_SIZE", pair)
    return
  }
  // SHOW 对应 NAMES、CENTER 对应 VALUES；方向键对候选栏无意义，不写回
  if (name === "SHOW") {
    layout.set("LIST", "NAMES", value)
    return
  }
  if (name === "CENTER") {
    layout.set("LIST", "VALUES", value)
    return
  }
  if (name === "UP" || name === "DOWN" || name === "LEFT" || name === "RIGHT" || name === "HOLD") return
  layout.set("LIST", name, value)
}

export function gestureDirection(
  deltaX: number,
  deltaY: number,
  duration: number,
  hasHold: boolean,
): "center" | "hold" | "left" | "right" | "up" | "down" {
  if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 20) {
    return duration >= 450 && hasHold ? "hold" : "center"
  }
  if (Math.abs(deltaX) > Math.abs(deltaY)) return deltaX > 0 ? "right" : "left"
  return deltaY > 0 ? "down" : "up"
}

export function moveRects(rects: LayoutRect[], deltaX: number, deltaY: number): LayoutRect[] {
  return rects.map((rect) => ({ ...rect, x: rect.x + deltaX, y: rect.y + deltaY }))
}

/** Whole-key moves preserve an explicit touch area's offset from its artwork. */
export function translatedTouchRect(value: string | undefined, dx: number, dy: number): string | undefined {
  if (!value || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return
  const parts = value.split(",")
  if (parts.length !== 4 || parts.some(part => !part.trim() || !Number.isFinite(Number(part)))) return
  return [Number(parts[0]) + dx, Number(parts[1]) + dy, parts[2], parts[3]].join(",")
}

function keyPoints(start: number, size: number): number[] {
  return [start, Math.round(start + size / 2), start + size]
}

function snapValue(value: number, targets: readonly number[], threshold: number): number {
  let best = value
  let distance = Infinity
  for (const target of targets) {
    const next = Math.abs(target - value)
    if (next <= threshold && next < distance) {
      best = target
      distance = next
    }
  }
  return best
}

export function snapPointToRects(
  point: { x: number; y: number },
  rects: readonly Pick<LayoutRect, "x" | "y" | "width" | "height">[],
  threshold: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: snapValue(point.x, rects.flatMap((rect) => keyPoints(rect.x, rect.width)), threshold.x),
    y: snapValue(point.y, rects.flatMap((rect) => keyPoints(rect.y, rect.height)), threshold.y),
  }
}

type Rect = Pick<LayoutRect, "x" | "y" | "width" | "height">
type Point = { x: number; y: number }
type Span = { start: number; end: number; low: number; high: number }
export type DragGuide = Span & { axis: "x" | "y"; kind: "alignment" | "distance" }

function axisSpan({ x, y, width, height }: Rect, axis: DragGuide["axis"]): Span {
  return axis === "x" ? { start: x, end: x + width, low: y, high: y + height }
    : { start: y, end: y + height, low: x, high: x + width }
}

function representativeGaps(gaps: DragGuide[], sources: readonly Span[], axis: DragGuide["axis"]): DragGuide[] {
  const ranked = gaps.map(gap => ({
    gap, value: Math.round(gap.end - gap.start),
    distance: Math.min(...sources.map(source => Math.hypot(
      gap.start + gap.end - source.start - source.end, gap.low + gap.high - source.low - source.high,
    ))),
  })).sort((a, b) => a.distance - b.distance || (b.gap.high - b.gap.low) - (a.gap.high - a.gap.low))
  const shown: typeof ranked = []
  for (const entry of ranked) {
    const { gap, value } = entry
    // Horizontal guides share a row; vertical guides share the edges of two rows.
    if (shown.some(other => other.value === value && (axis === "x"
      ? other.gap.low < gap.high && other.gap.high > gap.low
      : other.gap.start === gap.start && other.gap.end === gap.end))) continue
    shown.push(entry)
  }
  const kept = new Set(shown.map(({ gap }) => gap))
  return gaps.filter(gap => kept.has(gap))
}

export function keySpacingGuides(selected: readonly Rect[], other: readonly Rect[]): DragGuide[] {
  if (!selected.length) return []
  return (["x", "y"] as const).flatMap(axis => {
    const sources = selected.map(rect => axisSpan(rect, axis))
    const spans = [...sources, ...other.map(rect => axisSpan(rect, axis))].sort((a, b) => a.start - b.start)
    const edges = [...new Set(spans.flatMap(({ low, high }) => [low, high]))].sort((a, b) => a - b)
    const gaps = new Map<string, DragGuide>()
    const result: DragGuide[] = []
    // Sweep strips through the selection, so staggered keys can have different neighbors.
    for (let i = 1; i < edges.length; i++) {
      const low = edges[i - 1], high = edges[i]
      if (!sources.some(span => span.low <= low && span.high >= high)) continue
      let end = -Infinity
      for (const span of spans) {
        if (span.low > low || span.high < high || span.end <= span.start) continue
        if (end !== -Infinity && span.start > end) {
          const id = `${end}:${span.start}`
          const previous = gaps.get(id)
          if (previous?.high === low) previous.high = high
          else {
            const gap: DragGuide = { axis, kind: "distance", start: end, end: span.start, low, high }
            gaps.set(id, gap)
            result.push(gap)
          }
        }
        end = Math.max(end, span.end)
      }
    }
    return representativeGaps(result, sources, axis)
  })
}

function gapBetween(before: Span, after: Span): Span {
  return { start: before.end, end: after.start, low: Math.max(before.low, after.low), high: Math.min(before.high, after.high) }
}

function neighbors(source: Span, fixed: readonly Span[], tolerance = 0): [Span | undefined, Span | undefined] {
  let before: Span | undefined, after: Span | undefined
  for (const target of fixed) {
    if (target.high <= source.low || target.low >= source.high) continue
    if (target.end <= source.start + tolerance && target.start < source.start && (!before || target.end > before.end)) before = target
    if (target.start >= source.end - tolerance && target.end > source.end && (!after || target.start < after.start)) after = target
  }
  return [before, after]
}

function dragAxis(moving: readonly Rect[], fixed: readonly Rect[], axis: DragGuide["axis"]) {
  const span = (rect: Rect) => axisSpan(rect, axis)
  const sources = moving.map(span), targets = fixed.map(span)
  // ponytail: scan the key grid once per drag for neighboring gaps, no spatial index.
  const samples = targets.flatMap(before => {
    const [, after] = neighbors(before, targets)
    if (!after) return []
    const gap = gapBetween(before, after)
    return gap.end > gap.start ? [{ before, after, gap }] : []
  })
  const points = ({ start, end }: Span) => keyPoints(start, end - start)
  const shift = (source: Span, along: number, across: number): Span => ({
    start: source.start + along, end: source.end + along, low: source.low + across, high: source.high + across,
  })
  const start = Math.min(...sources.map(source => source.start))
  const end = Math.max(...sources.map(source => source.end))
  return (along: number, across: number, threshold: number) => {
    type Match = { delta: number; source: Span; target?: Span; spacing: boolean; proximity: number }
    let best: Match | undefined
    const consider = (delta: number, source: Span, proximity: number, match: Partial<Match>) => {
      const distance = Math.abs(delta - along)
      if (distance > threshold) return
      const previous = best ? Math.abs(best.delta - along) : Infinity
      const spacing = !!match.spacing
      if (distance < previous || distance === previous && best && (
        spacing && !best.spacing || spacing === best.spacing && proximity < best.proximity
      )) best = { delta, source, spacing, proximity, ...match }
    }
    const leftGroup: { source: Span; gap: number; anchor: Span }[] = []
    const rightGroup: typeof leftGroup = []
    for (const source of sources) {
      const shifted = shift(source, along, across)
      const sourcePoints = points(source)
      for (const target of targets) {
        const proximity = Math.max(0, shifted.low - target.high, target.low - shifted.high)
        for (const to of points(target)) for (const from of sourcePoints) {
          consider(Math.round(to - from), source, proximity, { target })
        }
      }
      const [before, after] = neighbors(shifted, targets, threshold)
      const left = before && shifted.start - before.end
      const right = after && after.start - shifted.end
      if (left !== undefined && right !== undefined && left + right > 0) {
        consider(along + Math.round((right - left) / 2), source, left + right, { spacing: true })
      }
      if (before && left !== undefined && source.start === start) leftGroup.push({ source, gap: left, anchor: before })
      if (after && right !== undefined && source.end === end) rightGroup.push({ source, gap: right, anchor: after })
      for (const [anchor, distance, direction] of [[before, left, 1], [after, right, -1]] as const) {
        if (!anchor || distance === undefined) continue
        // Prefer gaps beside this neighbor. Otherwise borrow the nearest row/column's gap.
        let reference: Span | undefined, proximity = Infinity, local = false
        for (const sample of samples) {
          const { gap } = sample
          if (sample.before === anchor || sample.after === anchor) {
            local = true
            consider(along + Math.round(direction * (gap.end - gap.start - distance)), source, 0, { spacing: true })
            continue
          }
          const cross = Math.max(0, shifted.low - gap.high, gap.low - shifted.high)
          const offset = cross + Math.min(Math.abs(gap.start - anchor.end), Math.abs(gap.end - anchor.start))
          if (offset < proximity) { reference = gap; proximity = offset }
        }
        if (!local && reference) consider(along + Math.round(direction * (reference.end - reference.start - distance)), source, proximity, { spacing: true })
      }
    }
    for (const left of leftGroup) for (const right of rightGroup) {
      const { source } = left, otherSource = right.source
      if (source === otherSource || left.gap + right.gap <= 0) continue
      const low = Math.max(left.anchor.low, right.anchor.low, source.low + across, otherSource.low + across)
      const high = Math.min(left.anchor.high, right.anchor.high, source.high + across, otherSource.high + across)
      if (high <= low) continue
      consider(along + Math.round((right.gap - left.gap) / 2), source, left.gap + right.gap, { spacing: true })
    }
    const match = best
    const delta = match?.delta ?? along
    return { delta, guides(finalAcross: number): DragGuide[] {
      const result: DragGuide[] = []
      const source = match?.source ?? sources[0]
      if (!source) return result
      const shifted = shift(source, delta, finalAcross)
      if (match?.target) {
        const candidates = [...targets, ...sources.map(source => shift(source, delta, finalAcross))]
        for (const position of points(shifted)) if (points(match.target).includes(position)) {
          const aligned = candidates.filter(candidate => points(candidate).includes(position))
          const low = Math.min(...aligned.map(candidate => candidate.low)), high = Math.max(...aligned.map(candidate => candidate.high))
          result.push({ axis, kind: "alignment", start: position, end: position, low, high })
        }
      }
      return result
    } }
  }
}

export function createDragSnap(moving: readonly Rect[], fixed: readonly Rect[]) {
  const horizontal = dragAxis(moving, fixed, "x"), vertical = dragAxis(moving, fixed, "y")
  return (delta: Point, threshold: Point): Point & { guides: DragGuide[] } => {
    if (!delta.x && !delta.y) return { ...delta, guides: keySpacingGuides(moving, fixed) }
    const x = horizontal(delta.x, delta.y, threshold.x), y = vertical(delta.y, delta.x, threshold.y)
    const moved = moving.map(rect => ({ ...rect, x: rect.x + x.delta, y: rect.y + y.delta }))
    return { x: x.delta, y: y.delta, guides: [...x.guides(y.delta), ...y.guides(x.delta), ...keySpacingGuides(moved, fixed)] }
  }
}

export function mergeLayoutRects(first: LayoutRect, second: LayoutRect): LayoutRect {
  const x = Math.min(first.x, second.x)
  const y = Math.min(first.y, second.y)
  return {
    ...first,
    x,
    y,
    width: Math.max(first.x + first.width, second.x + second.width) - x,
    height: Math.max(first.y + first.height, second.y + second.height) - y,
  }
}

export function applyLayoutAction(rects: LayoutRect[], action: LayoutAction): LayoutRect[] {
  const next = rects.map((rect) => ({ ...rect }))
  if (next.length < 2) return next
  if (action === "swap") {
    if (next.length !== 2) return next
    const [first, second] = next
    const firstSlot = { x: first.x, y: first.y, width: first.width, height: first.height }
    Object.assign(first, { x: second.x, y: second.y, width: second.width, height: second.height })
    Object.assign(second, firstSlot)
  } else if (action === "left") {
    const x = Math.min(...next.map((rect) => rect.x))
    next.forEach((rect) => (rect.x = x))
  } else if (action === "right") {
    const right = Math.max(...next.map((rect) => rect.x + rect.width))
    next.forEach((rect) => (rect.x = right - rect.width))
  } else if (action === "top") {
    const y = Math.min(...next.map((rect) => rect.y))
    next.forEach((rect) => (rect.y = y))
  } else if (action === "bottom") {
    const bottom = Math.max(...next.map((rect) => rect.y + rect.height))
    next.forEach((rect) => (rect.y = bottom - rect.height))
  } else if (action === "same-width") {
    next.forEach((rect) => (rect.width = next[0].width))
  } else if (action === "same-height") {
    next.forEach((rect) => (rect.height = next[0].height))
  } else {
    const horizontal = action === "horizontal-gap"
    next.sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y))
    const start = horizontal ? next[0].x : next[0].y
    const last = next.at(-1)!
    const end = horizontal ? last.x + last.width : last.y + last.height
    const size = next.reduce(
      (sum, rect) => sum + (horizontal ? rect.width : rect.height),
      0,
    )
    const gap = (end - start - size) / (next.length - 1)
    setExactGapInPlace(next, horizontal, gap)
  }
  return next
}

export function setExactGap(
  rects: LayoutRect[],
  direction: "horizontal" | "vertical",
  gap: number,
): LayoutRect[] {
  const next = rects.map((rect) => ({ ...rect }))
  next.sort((a, b) => (direction === "horizontal" ? a.x - b.x : a.y - b.y))
  setExactGapInPlace(next, direction === "horizontal", gap)
  return next
}

function setExactGapInPlace(rects: LayoutRect[], horizontal: boolean, gap: number): void {
  let position = horizontal ? rects[0].x : rects[0].y
  for (const rect of rects) {
    if (horizontal) {
      rect.x = position
      position += rect.width + gap
    } else {
      rect.y = position
      position += rect.height + gap
    }
  }
}
