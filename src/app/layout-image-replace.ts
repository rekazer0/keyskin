import { theme, layout } from "./dom"
import { IniDocument } from "../ini.ts"
import { preview } from "./canvas-interaction"
import { effectivePreviewItem, paddedRect } from "../preview-items.ts"
import { appState } from "./state"
import { currentConfigPath, styleConfigPath, genConfigPath, toolbarConfigPath, setSourceValue, layoutSource } from "./config-context"
import { type LayoutImageTarget, type LayoutKeyGeometry, planLayoutImage, layoutImageTileBytes, applyCandidateImageStyles, layoutKeyRects, type LayoutImagePlan, validateKeyRects, applyLayoutImageStyles } from "../layout-image.ts"
import { resolvePanelConfig } from "../keyboard.ts"
import { candidateBarBackgroundStyle, resolveCandidateRect } from "../candidate-style.ts"
import { fitPngTo, showStatus, decodePngMask } from "./file-operations"
import { commitBatch, updateDirty } from "./edit-history"
import { renderFiles } from "./file-tree"
import { refreshPreview } from "./preview-render"
import { type TileRect } from "../tiles.ts"
import { populateKeyInspector } from "./key-inspector"
import { styleConfigDocument } from "./style-picker"
import { replaceSsfLayoutImage, replaceSxiLayoutImage } from "./layout-image-native"
import { replaceBdaLayoutImage } from "./layout-image-bda"

export function resourceRootPath(): string {
  return `${theme.value}/skin/res`
}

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

export type LayoutImageInput = {
  target: LayoutImageTarget
  bytes: Uint8Array
  width: number
  height: number
  sections: readonly string[]
  layer: { check: () => void; candidateIcon?: boolean; pressed?: boolean; foregroundSlot?: number; single?: boolean; stretch?: TileRect; keepEmpty?: boolean }
}

export function setLayerStretch(plan: LayoutImagePlan, inner?: TileRect): void {
  if (!inner) return
  for (const slice of plan.slices) {
    const [x, y, w, h] = slice.source
    const left = Math.max(0, Math.min(w - 1, inner[0]))
    const top = Math.max(0, Math.min(h - 1, inner[1]))
    slice.inner = [x + left, y + top, Math.min(w - left, inner[2]), Math.min(h - top, inner[3])]
  }
}

export async function sliceLayoutImage(input: LayoutImageInput, keys: LayoutKeyGeometry[], panelWidth: number, panelHeight: number): Promise<{ source: Uint8Array; plan: LayoutImagePlan }> {
  const { target, layer } = input
  const keyTarget = target !== "panel"
  const single = keyTarget && layer.single
  if (keyTarget && !keys.length) throw new Error("当前布局没有可替换的按键")
  if (keyTarget && !single) {
    const error = validateKeyRects(keys, panelWidth, panelHeight)
    if (error) throw new Error(error)
  }
  const width = Math.round(single ? keys[0].rect[2] : panelWidth)
  const height = Math.round(single ? keys[0].rect[3] : panelHeight)
  const source = input.width === width && input.height === height ? input.bytes : await fitPngTo(input.bytes, width, height)
  const tiles = IniDocument.parse("")
  const plan = planLayoutImage(target, single ? keys.map(({ section }) => ({ section, rect: [0, 0, width, height] })) : keys, tiles, width, height)
  plan.replaceLayer = true
  plan.foregroundSlot = layer.foregroundSlot
  plan.layerPressed = layer.pressed ?? target.endsWith("-highlight")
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
  return { source, plan }
}

export async function replaceLayoutImage(input: LayoutImageInput): Promise<void> {
  const { target, layer } = input
  const archive = appState.archive
  if (!archive) return
  if (archive.format === "bda") return replaceBdaLayoutImage(input)
  if (archive.format === "sxi") return replaceSxiLayoutImage(input)
  if (archive.format === "ssf") return replaceSsfLayoutImage(input)
  const layout = currentLayoutDocument()
  const styles = styleConfigDocument()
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
    const stylesDoc = IniDocument.parse(styles.toString())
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
      plan.layerPressed = layer.pressed ?? false
      applyCandidateImageStyles(stylesDoc, candDoc, plan, name, candidateBarBackgroundStyle(gen, cand))
    }
    const tilesBytes = layoutImageTileBytes(plan, alphaMode)
    const pngPath = `${base}.png`
    const tilPath = `${base}.til`
    const stylePath = styleConfigPath()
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
  if (target !== "panel") {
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
  const sliced = await sliceLayoutImage(input, keys, panel.width, panel.height)
  const { plan } = sliced
  source = sliced.source
  const base = nextResourceBase()
  const tilesBytes = layoutImageTileBytes(plan, alphaMode)
  const stylesDoc = IniDocument.parse(styles.toString())
  applyLayoutImageStyles(target, layoutDoc, stylesDoc, plan, base.split("/").pop()!, { skinState: preview.skinState, panelStyle: panel.styleID })
  const pngPath = `${base}.png`
  const tilPath = `${base}.til`
  const targetPath = appState.layoutPath
  const stylePath = styleConfigPath()
  layer.check()
  commitBatch([
    { kind: "bytes", path: pngPath, before: archive.getBytes(pngPath), after: source },
    { kind: "bytes", path: tilPath, before: archive.getBytes(tilPath), after: tilesBytes },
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
