import { IniDocument } from "./ini.ts"

export type TileRect = [number, number, number, number]

export type TileSlice = {
  index: number
  source: TileRect
  inner?: TileRect
}

export type TilePoint = { x: number; y: number }

export const tileStretchSample = [1.75, 1.25] as const

export function tileStretchMargins([x, y, w, h]: TileRect, [ix, iy, iw, ih]: TileRect): TileRect {
  return [ix - x, iy - y, x + w - ix - iw, y + h - iy - ih]
}

export function offsetTileStretchGuide(source: TileRect, inner: TileRect, side: number, delta: number): TileRect {
  const [x, y, w, h] = source
  const margins = tileStretchMargins(source, inner)
  const size = side % 2 ? h : w
  margins[side] = Math.max(0, Math.min(size - margins[(side + 2) % 4] - 1, Math.round(margins[side] + delta * (side < 2 ? 1 : -1))))
  const [left, top, right, bottom] = margins
  return [x + left, y + top, w - left - right, h - top - bottom]
}

export function tilePreviewDestination(sourceWidth: number, sourceHeight: number, canvasWidth: number, canvasHeight = canvasWidth) {
  const scale = Math.min(canvasWidth / sourceWidth, canvasHeight / sourceHeight) * 0.8
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  return { x: (canvasWidth - width) / 2, y: (canvasHeight - height) / 2, width, height }
}

type TileSectionCache = {
  version: number
  sections: string[]
  byIndex: Map<number, string>
  maxIndex: number
}

const tileSectionCache = new WeakMap<IniDocument, TileSectionCache>()

function getTileSectionCache(document: IniDocument): TileSectionCache {
  const version = document.sectionVersion
  const cached = tileSectionCache.get(document)
  if (cached && cached.version === version) return cached
  const sections: string[] = []
  const byIndex = new Map<number, string>()
  let maxIndex = 0
  for (const section of document.sectionSet()) {
    const index = tileSectionIndex(section)
    if (index === undefined) continue
    sections.push(section)
    if (!byIndex.has(index)) byIndex.set(index, section)
    if (index > maxIndex) maxIndex = index
  }
  const entry: TileSectionCache = { version, sections, byIndex, maxIndex }
  tileSectionCache.set(document, entry)
  return entry
}

/** iOS 以文件中的出现顺序为准，首个切片编号为 1。 */
export function iosTileSection(tiles: IniDocument, index: number): string | undefined {
  return getTileSectionCache(tiles).sections[index - 1]
}

export function tileRect(value: string | undefined, android = false): TileRect | undefined {
  // Android uses the leading integer, even on legacy tiles such as SOURCE_RECT=0,32日,32日,32.
  const parts = value?.split(",")
  if (!parts || parts.length !== 4) return
  const parsed: number[] = []
  for (const part of parts) {
    if (!part.trim()) return
    const item = android ? Number.parseInt(part, 10) : Number(part)
    if (!Number.isFinite(item)) return
    parsed.push(item)
  }
  if (parsed[2] < 0 || parsed[3] < 0) return
  return parsed as TileRect
}

export function tileSlices(document: IniDocument): TileSlice[] {
  return document.sections().flatMap((section) => {
    const match = section.match(/^IMG(\d+)$/i)
    const source = tileRect(document.get(section, "SOURCE_RECT"))
    if (!match || !source) return []
    const inner = tileRect(document.get(section, "INNER_RECT"))
    return [{ index: Number(match[1]), source, ...(inner ? { inner } : {}) }]
  }).sort((a, b) => a.index - b.index)
}

export function nextTileIndex(document: IniDocument): number {
  const used = new Set(document.sections().map(tileSectionIndex))
  let index = 1
  while (used.has(index)) index++
  return index
}

const defaultTileScale = "1,1,1,1,1"

export function updateTileSlice(document: IniDocument, slice: TileSlice): void {
  const cache = getTileSectionCache(document)
  const existing = cache.byIndex.get(slice.index)
  const section = existing ?? `IMG${slice.index}`
  if (!existing) {
    document.appendSection(section, [
      { key: "SOURCE_RECT", value: slice.source.join(",") },
      ...(slice.inner ? [
        { key: "SCALE", value: defaultTileScale },
        { key: "INNER_RECT", value: slice.inner.join(",") },
      ] : []),
    ])
    // Keep cache hot in O(1) across repeated appends instead of rescanning all sections.
    cache.version = document.sectionVersion
    cache.sections.push(section)
    cache.byIndex.set(slice.index, section)
    if (slice.index > cache.maxIndex) cache.maxIndex = slice.index
    if (document.hasSection("GLOBAL")) document.set("GLOBAL", "TILE_NUM", String(cache.maxIndex))
    return
  }
  document.set(section, "SOURCE_RECT", slice.source.join(","))
  if (slice.inner) {
    if (document.get(section, "SCALE") === undefined) document.set(section, "SCALE", defaultTileScale)
    document.set(section, "INNER_RECT", slice.inner.join(","))
  } else {
    document.remove(section, "INNER_RECT")
    // 工具书 V6 p44：有 SCALE 无 INNER_RECT 属于错误写法。
    document.remove(section, "SCALE")
  }
  syncTileCount(document)
}

function highestTileIndex(document: IniDocument): number {
  return getTileSectionCache(document).maxIndex
}

// 工具书 V6 p43：TILE_NUM 与最高切片编号一致；改动切片后立即同步，调用方不必再包一层。
function syncTileCount(document: IniDocument): void {
  if (document.hasSection("GLOBAL")) document.set("GLOBAL", "TILE_NUM", String(highestTileIndex(document)))
}

/** TILE_NUM is the highest readable IMG index, even if some indices are unused. */
export function withTileHeader(document: IniDocument): IniDocument {
  const count = highestTileIndex(document)
  if (!document.hasSection("GLOBAL")) {
    const text = document.toString()
    const eol = text.match(/\r\n|\n|\r/)?.[0] ?? "\n"
    return IniDocument.parse(text.replace(/^\uFEFF?/, (bom) => `${bom}[GLOBAL]${eol}USE_ALPHA=1${eol}TILE_NUM=${count}${eol}${eol}`))
  }
  if (document.get("GLOBAL", "USE_ALPHA") === undefined) document.set("GLOBAL", "USE_ALPHA", "1")
  document.set("GLOBAL", "TILE_NUM", String(count))
  return document
}

export function tileRectFromPoints(start: TilePoint, end: TilePoint): TileRect | undefined {
  const left = Math.round(Math.min(start.x, end.x))
  const top = Math.round(Math.min(start.y, end.y))
  const right = Math.round(Math.max(start.x, end.x))
  const bottom = Math.round(Math.max(start.y, end.y))
  if (right <= left || bottom <= top) return
  return [left, top, right - left, bottom - top]
}

export function tileSliceAt(slices: readonly TileSlice[], point: TilePoint): TileSlice | undefined {
  return [...slices].reverse().find(({ source: [x, y, width, height] }) =>
    point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height)
}

export function removeTileSlice(document: IniDocument, index: number): boolean {
  const removed = document.removeSections(document.sections().filter((name) => tileSectionIndex(name) === index))
  if (removed) syncTileCount(document)
  return removed
}

function tileSectionIndex(section: string): number | undefined {
  const match = section.match(/^IMG(\d+)$/i)
  return match ? Number(match[1]) : undefined
}

export function moveTileRect(
  source: TileRect,
  deltaX: number,
  deltaY: number,
  imageWidth: number,
  imageHeight: number,
): TileRect {
  const [x, y, width, height] = source
  return [
    Math.max(0, Math.min(x + deltaX, imageWidth - width)),
    Math.max(0, Math.min(y + deltaY, imageHeight - height)),
    width,
    height,
  ].map(Math.round) as TileRect
}

export function tileCorners([x, y, width, height]: TileRect): TilePoint[] {
  return [{ x, y }, { x: x + width, y }, { x, y: y + height }, { x: x + width, y: y + height }]
}

export function resizeTileSlice(slice: TileSlice, corner: number, point: TilePoint): TileSlice {
  const [x, y, width, height] = slice.source
  const right = Boolean(corner % 2)
  const bottom = corner >= 2
  const px = Math.round(right ? Math.max(x + 1, point.x) : Math.min(point.x, x + width - 1))
  const py = Math.round(bottom ? Math.max(y + 1, point.y) : Math.min(point.y, y + height - 1))
  const source: TileRect = [right ? x : px, bottom ? y : py, right ? px - x : x + width - px, bottom ? py - y : y + height - py]
  const result: TileSlice = { index: slice.index, source }
  if (slice.inner) {
    const ix = Math.max(source[0], slice.inner[0])
    const iy = Math.max(source[1], slice.inner[1])
    const iw = Math.min(source[0] + source[2], slice.inner[0] + slice.inner[2]) - ix
    const ih = Math.min(source[1] + source[3], slice.inner[1] + slice.inner[3]) - iy
    if (iw > 0 && ih > 0) result.inner = [ix, iy, iw, ih]
  }
  return result
}

export function duplicateTileSlice(
  slice: { source: readonly [number, number, number, number]; inner?: readonly [number, number, number, number] },
  index: number,
): TileSlice {
  return {
    index,
    source: [...slice.source],
    ...(slice.inner ? { inner: [...slice.inner] as TileRect } : {}),
  }
}

// 没有 TIL 切片时整张图作为唯一可选项，引用写成不带序号的图片名
export const WHOLE_IMAGE_INDEX = -1
