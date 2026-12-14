import type { Change } from "../history.ts"
import { packTiles } from "../font-bake.ts"
import { designPixelBudget } from "../raster-budget.ts"
import { layout } from "./dom"
import { IniDocument, normalizeKeySections } from "../ini.ts"
import type { Visual } from "../atlas.ts"
import { preview } from "./canvas-interaction"
import { effectivePreviewItem, paddedRect } from "../preview-items.ts"
import { appState } from "./state"
import { resourceRootPath, currentConfigPath, styleConfigPath, genConfigPath, toolbarConfigPath, setSourceValue, layoutSource } from "./config-context"
import { type LayoutImageTarget, type LayoutKeyGeometry, planLayoutImage, layoutImageTileBytes, applyCandidateImageStyles, layoutKeyRects, type LayoutImagePlan, validateKeyRects, applyLayoutImageStyles, matchLayoutKeysToCells, planLayoutImageSlices, applyLayoutImageRects } from "../layout-image.ts"
import { detectGridCells } from "../layout-scan.ts"
import type { LayoutImageConfig } from "./types"
import { resolvePanelConfig } from "../keyboard.ts"
import { candidateBarBackgroundStyle, resolveCandidateRect } from "../candidate-style.ts"
import { fitPngTo, showStatus, decodePngMask, composePng, pngImage } from "./file-operations"
import { commitBatch, updateDirty } from "./edit-history"
import { renderFiles } from "./file-tree"
import { refreshPreview } from "./preview-render"
import { nextTileIndex, updateTileSlice, withTileHeader, type TileRect } from "../tiles.ts"
import { populateKeyInspector } from "./key-inspector"
import { styleConfigDocument } from "./style-picker"
import { applyTextResizes, type TextResize } from "./canvas-text-resize"

function currentLayoutDocument(): IniDocument | undefined {
  if (!appState.archive || appState.archive.format === "bda") return
  if (appState.archive.isText(appState.layoutPath)) return IniDocument.parse(appState.archive.getText(appState.layoutPath))
  const path = currentConfigPath(layout.value)
  return appState.archive.isText(path) ? IniDocument.parse(appState.archive.getText(path)) : appState.layoutDocument
}

export function currentGenDocument(): IniDocument | undefined {
  const path = genConfigPath()
  const source = layoutSource()
  return source?.isText(path) ? IniDocument.parse(source.getText(path)) : undefined
}

export function nextResourceBase(root = resourceRootPath()): string {
  let base = `${root}/replace_image`
  let suffix = 2
  while (appState.archive?.names().some((path) => path === `${base}.png` || path === `${base}.til` || path.startsWith(`${base}_`))) {
    base = `${root}/replace_image${suffix}`
    suffix += 1
  }
  return base
}

export function layoutImageTargetLabel(target: LayoutImageTarget): string {
  switch (target) {
    case "panel": return "键盘背景"
    case "key-normal": return "正常按键背景"
    case "key-highlight": return "按下按键背景"
    case "fore-normal": return "按键前景"
    case "fore-highlight": return "按键按下前景"
    case "candidate": return "候选栏背景样式"
  }
}

type LayerImage = { section: string; image: HTMLCanvasElement; stretch?: TileRect; nativeSize?: boolean }
export type LayerStretch = { section: string; visual: Visual & { source: TileRect }; stretch: TileRect }

export type LayoutImageInput = {
  target: LayoutImageTarget
  bytes: Uint8Array
  width: number
  height: number
  sections: readonly string[]
  config?: LayoutImageConfig
  images?: readonly LayerImage[]
  stretches?: readonly LayerStretch[]
  textResizes?: readonly TextResize[]
  layer: { check: () => void; candidateIcon?: boolean; pressed?: boolean; foregroundSlot?: number; single?: boolean; nativeSize?: boolean; stretch?: TileRect; keepEmpty?: boolean }
}

export function setLayerStretch(plan: LayoutImagePlan, inner?: TileRect, imageSize?: readonly [number, number]): void {
  if (!inner) return
  for (const slice of plan.slices) {
    const [x, y, w, h] = slice.source
    const sx = imageSize ? w / imageSize[0] : 1, sy = imageSize ? h / imageSize[1] : 1
    const left = Math.max(0, Math.min(w - 1, Math.round(inner[0] * sx)))
    const top = Math.max(0, Math.min(h - 1, Math.round(inner[1] * sy)))
    slice.inner = [x + left, y + top, Math.max(1, Math.min(w - left, Math.round(inner[2] * sx))), Math.max(1, Math.min(h - top, Math.round(inner[3] * sy)))]
  }
}

async function repeatLayoutImage(input: LayoutImageInput, keys: LayoutKeyGeometry[]): Promise<{ source: Uint8Array; plan: LayoutImagePlan }> {
  const { rects, width, height } = packTiles(keys.map(({ rect }) => ({ width: rect[2], height: rect[3] })))
  if (rects.some(rect => rect[2] <= 0 || rect[3] <= 0)) throw new Error("选区中有尺寸无效的按键")
  designPixelBudget()(width * height)
  const plan = planLayoutImage(input.target, keys.map(({ section }, i) => ({ section, rect: rects[i] })), IniDocument.parse(""), width, height)
  plan.replaceLayer = true
  plan.foregroundSlot = input.layer.foregroundSlot
  setLayerStretch(plan, input.layer.stretch, [input.width, input.height])
  const image = await pngImage(input.bytes)
  try {
    const source = await composePng(width, height, rects.map(rect => ({ image, rect })))
    return { source, plan }
  } finally { image.close() }
}

async function packLayerImages(input: LayoutImageInput, keys: LayoutKeyGeometry[]) {
  const entries = input.images!.map(entry => {
    const rect = keys.find(key => key.section === entry.section)?.rect
    if (!rect) throw new Error("选区中的按键已改变")
    return { ...entry, width: entry.nativeSize ? entry.image.width : rect[2], height: entry.nativeSize ? entry.image.height : rect[3] }
  })
  const { rects, width, height } = packTiles(entries)
  designPixelBudget()(width * height)
  const plan = planLayoutImage(input.target, entries.map(({ section }, i) => ({ section, rect: rects[i] })), IniDocument.parse(""), width, height)
  plan.foregroundSlot = input.layer.foregroundSlot
  plan.replaceLayer = true
  for (const entry of entries) {
    const slice = plan.slices.find(item => item.index === plan.indices.get(entry.section))!
    setLayerStretch({ ...plan, slices: [slice] }, entry.stretch, [entry.image.width, entry.image.height])
  }
  const source = await composePng(width, height, entries.map(({ image }, i) => ({ image, rect: rects[i] })))
  return { source, plan }
}

export async function sliceLayoutImage(
  input: LayoutImageInput,
  keys: LayoutKeyGeometry[],
  panelWidth: number,
  panelHeight: number,
  matchKeys?: (keys: LayoutKeyGeometry[], cells: TileRect[]) => LayoutKeyGeometry[],
): Promise<{ source: Uint8Array; plan: LayoutImagePlan; width: number; height: number }> {
  if (input.images?.length) {
    const packed = await packLayerImages(input, keys)
    return { ...packed, width: panelWidth, height: panelHeight }
  }
  const { target, layer } = input
  const config = input.config ?? "none"
  const keyTarget = target !== "panel"
  const single = keyTarget && (layer.single || config === "single")
  if (keyTarget && !keys.length) throw new Error("当前布局没有可替换的按键")
  if (single && keys.length > 1) {
    const repeated = await repeatLayoutImage(input, keys)
    return { ...repeated, width: panelWidth, height: panelHeight }
  }
  if (keyTarget && !single && (config === "image-follows-layout" || config === "layout-follows-image")) {
    let source = input.bytes
    const scan = await decodePngMask(source)
    let cells = detectGridCells(scan.mask, scan.width, scan.height)
    if (!cells.length) throw new Error("未在图片中识别出按键区域，请确认按键之间有透明间隔或切换其他匹配方式。")
    if (config === "image-follows-layout" && cells.length === 1 && keys.length) {
      const maxWidth = Math.max(...keys.map(({ rect }) => rect[2]))
      const maxHeight = Math.max(...keys.map(({ rect }) => rect[3]))
      const scale = Math.min(1, maxWidth / scan.width, maxHeight / scan.height)
      if (scale < 1) {
        const width = Math.max(1, Math.round(scan.width * scale))
        const height = Math.max(1, Math.round(scan.height * scale))
        source = await fitPngTo(source, width, height)
        cells = cells.map(([x, y, cellWidth, cellHeight]) => [
          Math.round(x * scale),
          Math.round(y * scale),
          Math.max(1, Math.round(cellWidth * scale)),
          Math.max(1, Math.round(cellHeight * scale)),
        ])
      }
    }
    const matchedKeys = config === "layout-follows-image" ? (matchKeys ? matchKeys(keys, cells) : keys) : keys
    const plan = planLayoutImageSlices(target, matchedKeys, cells, IniDocument.parse(""))
    plan.replaceLayer = true
    plan.foregroundSlot = layer.foregroundSlot
    plan.layerPressed = layer.pressed ?? target.endsWith("-highlight")
    setLayerStretch(plan, layer.stretch)
    return { source, plan, width: scan.width, height: scan.height }
  }
  if (keyTarget && !single) {
    const error = validateKeyRects(keys, panelWidth, panelHeight)
    if (error) throw new Error(error)
  }
  const width = layer.nativeSize ? input.width : Math.round(single ? keys[0].rect[2] : panelWidth)
  const height = layer.nativeSize ? input.height : Math.round(single ? keys[0].rect[3] : panelHeight)
  const source = input.width === width && input.height === height ? input.bytes : await fitPngTo(input.bytes, width, height)
  const tiles = IniDocument.parse("")
  const plan = planLayoutImage(target, single ? keys.map(({ section }) => ({ section, rect: [0, 0, width, height] })) : keys, tiles, width, height)
  plan.replaceLayer = true
  plan.foregroundSlot = layer.foregroundSlot
  plan.layerPressed = target === "panel" ? layer.pressed : (layer.pressed ?? target.endsWith("-highlight"))
  setLayerStretch(plan, layer.stretch)
  if (!single && !layer.keepEmpty && target.startsWith("fore") && appState.archive?.format !== "ssf") {
    const { pixels } = await decodePngMask(source)
    plan.slices = plan.slices.filter(({ source: [x, y, w, h] }) => {
      for (let row = y; row < y + h; row++) {
        const start = (row * width + x) * 4 + 3
        for (let at = start; at < start + w * 4; at += 4) if (pixels[at]) return true
      }
      return false
    })
    const visible = new Set(plan.slices.map(slice => slice.index))
    for (const [section, index] of plan.indices) if (!visible.has(index)) plan.indices.delete(section)
  }
  return { source, plan, width, height }
}

function layerStretchChanges({ target, stretches, layer }: LayoutImageInput, layout: IniDocument, styles: IniDocument): Change[] {
  const archive = appState.archive!
  const documents = new Map<string, { before: string; tiles: IniDocument }>()
  for (const { section, visual, stretch } of stretches ?? []) {
    const { atlasTile, imagePath, source } = visual
    if (!atlasTile || !imagePath) throw new Error("找不到图层切片")
    const path = imagePath.replace(/\.png$/i, ".til")
    if (!documents.has(path)) {
      const before = archive.getText(path)
      documents.set(path, { before, tiles: IniDocument.parse(before) })
    }
    const { tiles } = documents.get(path)!
    const original = tiles.sections().find(name => /^IMG\d+$/i.test(name) && Number(name.slice(3)) === atlasTile.index)
    const rect = original && tiles.get(original, "SOURCE_RECT")
    if (!original || !rect) throw new Error("找不到图层切片")
    // Isolate the selected style instance; other references to the same slice must not change.
    const index = nextTileIndex(tiles), name = `IMG${index}`
    tiles.appendSection(name, tiles.entries(original))
    updateTileSlice(tiles, { index, source, inner: [source[0] + stretch[0], source[1] + stretch[1], stretch[2], stretch[3]] })
    tiles.set(name, "SOURCE_RECT", rect)
    const reference = archive.format === "bdi" ? tiles.sections().filter(name => /^IMG\d+$/i.test(name)).length : index
    applyLayoutImageStyles(target, layout, styles, { target, foregroundSlot: layer.foregroundSlot, preserveAppearance: true, keys: [{ section, rect: source }],
      indices: new Map([[section, reference]]), slices: [] }, atlasTile.imageName)
  }
  return [...documents].map(([path, { before, tiles }]) => ({ kind: "text", path, before, after: withTileHeader(tiles).toString() }))
}

export async function replaceLayoutImage(input: LayoutImageInput, highlight?: LayoutImageInput): Promise<void> {
  const { target, layer } = input
  const archive = appState.archive
  if (!archive) return
  if (archive.format === "bda") return (await import("./layout-image-bda")).replaceBdaLayoutImage(input)
  if (archive.format === "sxi") return (await import("./layout-image-native")).replaceSxiLayoutImage(input)
  if (archive.format === "ssf") return (await import("./layout-image-native")).replaceSsfLayoutImage(input)
  const layout = currentLayoutDocument()
  const styles = styleConfigDocument()
  const stylePath = styleConfigPath()
  const gen = currentGenDocument()
  if (!layout || !styles || !gen) throw new Error("当前布局没有可写入的键盘配置")
  // 每次都从最初选中的图片开始切片；复用上一次缩放后的字节会逐次降采样。
  let source = input.bytes
  const panel = resolvePanelConfig(layout, gen, styles)
  const alphaMode = archive.format === "bds" ? 1 : 2
  if (target === "candidate" || layer.candidateIcon) {
    const candPath = toolbarConfigPath()
    const cand = candPath && archive.isText(candPath) ? IniDocument.parse(archive.getText(candPath)) : undefined
    if (!candPath || !cand) throw new Error("当前主题未找到候选栏配置文件")
    const base = nextResourceBase()
    const name = base.split("/").pop()!
    const stylesDoc = archive.readIni(stylePath, styles.toString())
    const candDoc = IniDocument.parse(cand.toString())
    let plan: LayoutImagePlan
    if (layer.candidateIcon) {
      const [section] = input.sections
      const { width, height } = input
      const sliced = await sliceLayoutImage(input, [{ section, rect: [0, 0, width, height] }], width, height)
      plan = sliced.plan
      source = sliced.source
      applyLayoutImageStyles(target, candDoc, stylesDoc, plan, name)
    } else {
      const { width, height } = resolveCandidateRect(cand, gen)
      if (input.width !== width || input.height !== height) source = await fitPngTo(source, width, height)
      plan = planLayoutImage(target, [], IniDocument.parse(""), width, height)
      plan.replaceLayer = true
      setLayerStretch(plan, layer.stretch)
      plan.layerPressed = layer.pressed
      applyCandidateImageStyles(stylesDoc, candDoc, plan, name, candidateBarBackgroundStyle(gen, cand))
    }
    const tilesBytes = layoutImageTileBytes(plan, alphaMode)
    const pngPath = `${base}.png`
    const tilPath = `${base}.til`
    layer.check()
    commitBatch([
      { kind: "bytes", path: pngPath, before: archive.getBytes(pngPath), after: source },
      { kind: "bytes", path: tilPath, before: archive.getBytes(tilPath), after: tilesBytes },
      { kind: "text", path: candPath, before: cand.toString(), after: candDoc.toString() },
      { kind: "text", path: stylePath, before: styles.toString(), after: stylesDoc.toString() },
    ])
    if (appState.selectedPath === candPath) {
      appState.selectedDocument = candDoc
      setSourceValue(candDoc.toString())
    }
    renderFiles()
    refreshPreview()
    updateDirty()
    if (layer.candidateIcon) populateKeyInspector()
    showStatus(`已应用「${layer.candidateIcon ? "候选栏图标" : layoutImageTargetLabel(target)}」替换`)
    return
  }
  let keys = layoutKeyRects(layout, input.sections, [panel.width, panel.height])
  const followLayout = input.config === "layout-follows-image" && target !== "panel"
  if (target !== "panel" && !followLayout) {
    const views = new Map(preview.keys.map(key => [key.section,
      preview.stateDocument ? effectivePreviewItem(preview.stateDocument, key, preview.skinState ?? 0) : key]))
    keys = keys.map(key => {
      const view = views.get(key.section)
      if (!view) return key
      const { x, y, width, height } = target.startsWith("fore") && view.foreRect || paddedRect(view)
      return { section: key.section, rect: [x, y, width, height].map(Math.round) as TileRect }
    })
  }
  if (target !== "panel" && !keys.length) throw new Error("当前布局没有可替换的按键")
  const layoutDoc = IniDocument.parse(layout.toString())
  const base = nextResourceBase()
  const name = base.split("/").pop()!
  const stylesDoc = archive.readIni(stylePath, styles.toString())
  const changes: Change[] = []
  for (const [variant, suffix] of [[input, ""], [highlight, "_pressed"]] as const) {
    if (!variant || variant.stretches?.length && !variant.images?.length) continue
    const sliced = await sliceLayoutImage(variant, keys, panel.width, panel.height,
      (ordered, cells) => matchLayoutKeysToCells(layoutDoc, ordered, cells))
    layer.check()
    if (variant.config === "layout-follows-image" && variant.target !== "panel") {
      applyLayoutImageRects(layoutDoc, sliced.plan.keys, sliced.plan.slices.map((slice) => slice.source), sliced.width, sliced.height)
    }
    applyLayoutImageStyles(variant.target, layoutDoc, stylesDoc, sliced.plan, name + suffix,
      { skinState: preview.skinState, panelStyle: layoutDoc.get("PANEL", "BACK_STYLE")?.split(",")[0].trim() ?? panel.styleID })
    if (variant.config === "layout-follows-image" && variant.target !== "panel") normalizeKeySections(layoutDoc)
    changes.push(
      { kind: "bytes", path: `${base}${suffix}.png`, after: sliced.source },
      { kind: "bytes", path: `${base}${suffix}.til`, after: layoutImageTileBytes(sliced.plan, alphaMode) },
    )
  }
  const targetPath = appState.layoutPath
  layer.check()
  if (input.stretches?.length) changes.push(...layerStretchChanges(input, layoutDoc, stylesDoc))
  if (input.textResizes?.length) applyTextResizes(layoutDoc, stylesDoc, layer.foregroundSlot, input.textResizes)
  commitBatch([...changes,
    { kind: "text", path: targetPath, before: layout.toString(), after: layoutDoc.toString() },
    { kind: "text", path: stylePath, before: styles.toString(), after: stylesDoc.toString() },
  ])
  appState.layoutDocument = layoutDoc
  if (appState.selectedPath === targetPath) {
    appState.selectedDocument = layoutDoc
    setSourceValue(layoutDoc.toString())
  }
  renderFiles()
  refreshPreview()
  populateKeyInspector()
  updateDirty()
  showStatus(`已应用「${layoutImageTargetLabel(target)}」替换`)
}
