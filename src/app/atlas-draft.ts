import { base64ToBytes } from "../bytes.ts"
import { trimHistory, type Change } from "../history.ts"
import { decodePng } from "../png-codec.ts"
import { pngSize } from "../png-size.ts"
import type { TileRect, TileSlice } from "../tiles.ts"
import { bdaEditor } from "./format-modules"
import { appState } from "./state"
import { bdaImageResourceID } from "./tile-editing-entry"
import type { BdaTileUsage } from "./types"

type FileChange = Exclude<Change, { kind: "batch" }>
export type AtlasDraftSnapshot = {
  edits: Map<string, FileChange>
  selected?: number
  ssfSlice?: TileSlice
}

export function cloneTileSlice(slice?: TileSlice): TileSlice | undefined {
  if (!slice) return
  return {
    index: slice.index,
    source: [...slice.source],
    ...(slice.inner ? { inner: [...slice.inner] as TileSlice["inner"] } : {}),
  }
}

export function sameTileSlice(a?: TileSlice, b?: TileSlice): boolean {
  if (!a || !b) return a === b
  return a.index === b.index
    && a.source.every((value, index) => value === b.source[index])
    && (Boolean(a.inner) === Boolean(b.inner))
    && (!a.inner || a.inner.every((value, index) => value === b.inner![index]))
}

function snapshot(edits: Map<string, FileChange>): AtlasDraftSnapshot {
  return { edits: new Map(edits), selected: appState.selectedTileIndex, ssfSlice: cloneTileSlice(appState.ssfAtlasSlice) }
}

function sameContent(before: FileChange["before"], after: FileChange["after"]): boolean {
  return before === after || before instanceof Uint8Array && after instanceof Uint8Array &&
    before.length === after.length && before.every((byte, index) => byte === after[index])
}

function applyDraftChanges(edits: Map<string, FileChange>, changes: FileChange[]): void {
  for (const change of changes) {
    const previous = edits.get(change.path)
    const original = previous ? previous.before : change.before
    if (sameContent(original, change.after)) edits.delete(change.path)
    else if (change.kind === "text") edits.set(change.path, { ...change, before: original as string })
    else edits.set(change.path, { ...change, before: original as Uint8Array | undefined })
  }
}

export function stageAtlasChanges(changes: FileChange[], coalesce = false): void {
  const edits = appState.atlasEdits!
  const changed = changes.filter(({ before, after }) => !sameContent(before, after))
  if (!changed.length) return
  const { undo, redo } = appState.atlasHistory
  if (!coalesce || !undo.length || redo.length) {
    undo.push(snapshot(edits))
    trimHistory(undo)
  }
  redo.length = 0
  applyDraftChanges(edits, changed)
}

export function stageSsfSlice(slice: TileSlice, image?: Extract<Change, { kind: "bytes" }>, coalesce = false): void {
  const edits = appState.atlasEdits!
  const imageChanged = image && !sameContent(image.before, image.after) ? [image] : []
  if (!imageChanged.length && sameTileSlice(appState.ssfAtlasSlice, slice)) return
  const { undo, redo } = appState.atlasHistory
  if (!coalesce || !undo.length || redo.length) {
    undo.push(snapshot(edits))
    trimHistory(undo)
  }
  redo.length = 0
  appState.ssfAtlasSlice = cloneTileSlice(slice)
  applyDraftChanges(edits, imageChanged)
}

export function bdaImageTiles(path: string): { slices: TileSlice[]; usages: BdaTileUsage[] } {
  const info = bdaEditor?.currentBdaAppearance()
  const bytes = appState.archive?.getBytes(path)
  const size = bytes ? pngSize(bytes) : undefined
  if (!info || !size) return { slices: [], usages: [] }
  const resourceID = bdaImageResourceID(path)
  const draft = appState.atlasEdits?.get(info.path)
  const appearance = draft?.kind === "bytes" && draft.after ? bdaEditor!.decodeBdaAppearance(draft.after) : info.appearance
  const matches = [...appearance.imageStyles].flatMap(([key, style]) => [
    { ref: { type: "image" as const, key }, highlighted: false, atom: style.normalImage },
    { ref: { type: "image" as const, key }, highlighted: true, atom: style.highlightImage },
  ]).filter(({ atom }) => atom?.resource?.resourceID.replace(/\.png$/i, "") === resourceID)
    .sort((left, right) => left.ref.key - right.ref.key || Number(left.highlighted) - Number(right.highlighted))
  const usages = matches.map(({ ref, highlighted }, index) => ({
    index: index + 1,
    ref,
    highlighted,
    label: `STYLE ${bdaEditor!.bdaStyleID(ref)} · ${highlighted ? "按下" : "正常"}`,
  }))
  const slices = matches.map(({ atom }, index) => ({
    index: index + 1,
    source: [0, 0, size[0], size[1]] as TileRect,
    ...(atom?.innerRect ? {
      inner: [atom.innerRect.x, atom.innerRect.y, atom.innerRect.width, atom.innerRect.height] as TileRect,
    } : {}),
  }))
  return { slices, usages }
}

// 优先显示完整名称，窄切片只显示序号；极小切片不覆盖原图。
export function drawSliceLabel(context: CanvasRenderingContext2D, label: string, shortLabel: string, source: TileRect, fontSize: number, inset: number, font: string, fill: string, text: string): void {
  const [x, y, width, height] = source
  const padding = fontSize / 5
  const labelHeight = fontSize + padding * 2
  if (labelHeight > height * 0.35) return
  context.font = `${fontSize}px ${font}`
  const labelWidth = (value: string) => context.measureText(value).width + padding * 2
  const value = labelWidth(label) + inset <= width ? label : shortLabel
  const w = labelWidth(value)
  if (w + inset > width) return
  const left = x + width - w - inset
  context.fillStyle = fill
  context.fillRect(left, y + inset, w, labelHeight)
  context.fillStyle = text
  context.fillText(value, left + padding, y + inset + padding)
}

export function ssfInitialSlice(path: string, width: number, height: number): TileSlice | undefined {
  if (width <= 0 || height <= 0) return
  const band = appState.ssfAtlasEdit?.imagePath === path ? appState.ssfAtlasEdit.initialStretch : undefined
  const inner = band && band[0] >= 0 && band[1] > band[0] && band[1] <= width && band[2] >= 0 && band[3] > band[2] && band[3] <= height
    ? [band[0], band[2], band[1] - band[0], band[3] - band[2]] as TileRect : undefined
  return { index: 1, source: [0, 0, width, height], ...(inner ? { inner } : {}) }
}

export function isSsfSliceDirty(path: string, width: number, height: number): boolean {
  if (!appState.ssfAtlasSlice) return false
  return !sameTileSlice(appState.ssfAtlasSlice, ssfInitialSlice(path, width, height))
}

export function buildSsfTileCommit(options: {
  path: string
  slice: TileSlice
  width: number
  height: number
  sourceImage: CanvasImageSource
  beforeBytes: Uint8Array | undefined
}): { error?: string; slice?: TileSlice; image?: Extract<Change, { kind: "bytes" }>; expanded?: { bytes: Uint8Array; canvas: HTMLCanvasElement } } {
  const { path, slice, width, height, sourceImage, beforeBytes } = options
  const [x, y, w, h] = slice.source
  let inner = slice.inner
  let image: Extract<Change, { kind: "bytes" }> | undefined
  let expanded: { bytes: Uint8Array; canvas: HTMLCanvasElement } | undefined
  if (x !== 0 || y !== 0 || w !== width || h !== height) {
    if (!/\.png$/i.test(path)) return { error: "只支持调整 PNG 图片尺寸" }
    if (w > 8192 || h > 8192 || w * h > 16e6) return { error: "调整后的图片不能超过 8192 像素（单边）或 1600 万像素（总计）" }
    if (!beforeBytes) return {}
    try {
      expanded = renderCroppedAtlasPng(sourceImage, x, y, w, h)
      image = { kind: "bytes", path, before: beforeBytes, after: expanded.bytes }
    } catch { return { error: "无法调整图片尺寸，原图未修改" } }
    if (inner) {
      const ix = Math.max(0, inner[0] - x), iy = Math.max(0, inner[1] - y)
      const iw = Math.min(w, inner[0] + inner[2] - x) - ix, ih = Math.min(h, inner[1] + inner[3] - y) - iy
      inner = iw > 0 && ih > 0 ? [ix, iy, iw, ih] : undefined
    }
  }
  return { slice: { index: 1, source: [0, 0, w, h], ...(inner ? { inner } : {}) }, image, expanded }
}

/** 将源图按给定偏移与新尺寸重绘为透明 PNG（同时支持向外扩展和向内裁切）。 */
export function renderCroppedAtlasPng(source: CanvasImageSource, x: number, y: number, width: number, height: number): { bytes: Uint8Array; canvas: HTMLCanvasElement } {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (!context) throw new Error("画布不可用")
  context.drawImage(source, -x, -y)
  const data = canvas.toDataURL("image/png")
  if (!data.startsWith("data:image/png;base64,")) throw new Error("无法生成 PNG")
  const bytes = base64ToBytes(data.slice("data:image/png;base64,".length))
  return { bytes, canvas }
}

export function decodeAtlasDraftCanvas(bytes: Uint8Array): HTMLCanvasElement {
  const { width, height, data } = decodePng(bytes)
  const canvas = Object.assign(document.createElement("canvas"), { width, height })
  const context = canvas.getContext("2d")
  if (!context) throw new Error("画布不可用")
  context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0)
  return canvas
}

export function restoreAtlasDraft(direction: "undo" | "redo"): AtlasDraftSnapshot | undefined {
  const edits = appState.atlasEdits
  if (!edits || appState.tileTransform || appState.tileDragStart || appState.movingTiles.length) return
  const history = appState.atlasHistory
  const restored = history[direction].pop()
  if (!restored) return
  history[direction === "undo" ? "redo" : "undo"].push(snapshot(edits))
  appState.atlasEdits = restored.edits
  appState.ssfAtlasSlice = cloneTileSlice(restored.ssfSlice)
  const image = restored.edits.get(appState.selectedResourcePath)
  const bytes = image?.kind === "bytes" ? image.after : undefined
  if (bytes !== appState.expandedAtlasImage?.bytes) {
    appState.expandedAtlasImage = bytes ? { bytes, canvas: decodeAtlasDraftCanvas(bytes) } : undefined
  }
  return restored
}
