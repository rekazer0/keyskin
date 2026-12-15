import { strToU8, zipSync } from "fflate"
import type { Layer } from "ag-psd"
import { sogouDocuments } from "./format-modules"
import { exportName } from "../export.ts"
import { drawInputBarBackground } from "../preview-draw.ts"
import { effectivePreviewItem, previewItems, visiblePreviewItems, type Rect } from "../preview-items.ts"
import { paintPreview } from "../preview-paint.ts"
import { foregroundLayer, previewLayerInfo } from "../preview-planes.ts"
import { parseLegacyHint, type LegacyHint } from "../preview-hints.ts"
import { designPixelBudget, encodeDesignPsd, imageAssetLayer, layoutRaster, type SkinDesignLayout } from "../psd-design.ts"
import { maxPsdLayerPixels, maxPsdLayouts, psdBundleMarker, psdKeyActions, psdLayoutBasename, psdPanelGroup, type PsdSkinBoard, type PsdBox } from "../psd-skin-metadata.ts"
import { MAX_UNPACKED_BYTES } from "../skin-zip.ts"
import { crc32 } from "../zip-write.ts"
import { flushNumberInputWheel } from "../number-input-wheel.ts"
import { writeToChosenFile } from "./archive-io"
import { bdaAvailableLayoutPaths, refreshBdaLayout } from "./bda-documents"
import { bdaAppearancePath } from "../bda.ts"
import { decodeBdaAppearance } from "../bda-decode.ts"
import { textDocument } from "./document-context"
import { applySkinState, candidateBackgroundPreview, preview, source, toolbarPreview } from "./canvas-interaction"
import { candidateArea, candidateBackgroundCanvas, candidateInputBackgroundCanvas, documentName, hintPreviewEnabled, layout, orientation, simulatedOutput, skinState, theme, toolbarCanvas, toolbarStrip } from "./dom"
import { logShareExport, showFileOperationProgress, updateFileOperationProgress, waitForInterfacePaint } from "./file-operations"
import { keyboardInputRowShown, refreshPreview } from "./preview-render"
import { layoutLabel } from "./file-tree"
import { openPalmSkin, palmBoardTypes, palmOrientation, palmTheme, sxiBoardAddress } from "./sxi-documents"
import { boardFileName } from "../palm/sxi-layout.ts"
import { asObject } from "../json-value.ts"
import { sxiFragment } from "../palm/sxi-json.ts"
import { palmHint } from "../palm/palm-scene.ts"
import { PalmBoard } from "../palm/palm-board.ts"
import { ssfPackage, ssfQwertyBoard } from "./ssf-documents"
import { SsfLook } from "../ssf/ssf-look.ts"
import { appState } from "./state"
import { bdaToolbarSources, captureBubble, captureSsfBubble, captureToolbar, variantLabel, type DesignVariant } from "./design-components"

type BoardChoice = DesignVariant & { kind: "keyboard"; name: string; path: string; board: string; hint?: string }
type BubbleChoice = DesignVariant & { kind: "bubble"; name: string; file: string } & (
  { hint: LegacyHint } | { qwerty: boolean } | { board: BoardChoice }
)
type ToolbarChoice = DesignVariant & { kind: "toolbar"; name: string; sources?: ReturnType<typeof bdaToolbarSources> }
type DesignChoice = BoardChoice | BubbleChoice | ToolbarChoice

const present = (element: HTMLElement) => !element.hidden
const filename = (path: string) => path.split("/").pop()!
const box = ({ x, y, width, height }: Rect): PsdBox => [Math.round(x), Math.round(y), Math.max(1, Math.round(width)), Math.max(1, Math.round(height))]

export function designChoices(): DesignChoice[] {
  const archive = appState.archive
  if (!archive) return []
  const result: DesignChoice[] = []
  const palm = archive.format === "sxi" ? openPalmSkin() : undefined
  const ssf = archive.format === "ssf" ? sogouDocuments?.ssfSkeleton() : undefined
  const names = (ssf ?? archive).names()
  const toolbarThemes = new Set<string>()
  for (const theme of ["light", "dark"] as const) for (const direction of ["port", "land"] as const) {
    const variant = { theme, direction }
    const label = variantLabel(variant)
    const prefix = `${theme}/skin/${direction}/`
    const palmLook = palmTheme(theme), palmDirection = palmOrientation(direction)
    const bda = archive.format === "bda" && bdaAppearancePath(archive, theme, direction)
    const bytes = bda ? archive.getBytes(bda) : undefined
    const appearance = bytes && decodeBdaAppearance(bytes)
    const gen = !palm && !ssf && archive.format !== "bda" ? textDocument(`${prefix}gen.ini`) : undefined
    const paths = palm ? palmBoardTypes(palmLook, palmDirection).map(type => sxiBoardAddress(type, palmLook, palmDirection))
      : archive.format === "bda" ? bdaAvailableLayoutPaths(theme, direction)
      : names.filter(path => path.startsWith(prefix) && /^(?!(?:gen|logo)\.ini$)[^/]+\.ini$/i.test(path.slice(prefix.length)))
    const bubbles: BubbleChoice[] = []
    const addBubble = (file: string, title: string, data: { hint: LegacyHint } | { qwerty: boolean } | { board: BoardChoice }) => {
      if (psdLayoutBasename(file) && !bubbles.some(bubble => bubble.file === file)) {
        bubbles.push({ ...variant, kind: "bubble", file, name: `${label} · ${title} (${file}.pop)`, ...data })
      }
    }
    if (palm) {
      const hints = asObject(sxiFragment(palm, [palmLook, `${palmDirection}_layout`, "h"]))
      for (const [file, model] of Object.entries(hints ?? {})) {
        const config = asObject(model)
        const hint = config && palmHint(config)
        if (hint) addBubble(file, file === "hint2" ? "长按气泡" : "按键气泡", { hint })
      }
    } else if (!ssf && archive.format !== "bda") {
      for (const path of names) {
        if (!path.startsWith(prefix) || !/^[^/]+\.pop$/i.test(path.slice(prefix.length))) continue
        const file = filename(path).replace(/\.pop$/i, "")
        const hint = parseLegacyHint(textDocument(path))
        if (hint) addBubble(file, file === "hint2" ? "长按气泡" : "按键气泡", { hint })
      }
    }
    const boards: BoardChoice[] = []
    for (const path of paths) {
      const base = palm ? boardFileName(filename(path)) : filename(path)
      const board = base.replace(/\.ini$/i, "")
      if (!psdLayoutBasename(board) || /^(gen|logo)$/i.test(board) || boards.some(item => item.board.toLowerCase() === board.toLowerCase())) continue
      const doc = ssf ? sogouDocuments?.ssfBoardDocument(path) : palm || archive.format === "bda" ? undefined : textDocument(path)
      if (!palm && archive.format !== "bda" && (!doc || !doc.hasSection("PANEL") && !previewItems(doc).length)) continue
      const hinted = (doc?.get("HINT", "LAYOUT_NAME") ?? gen?.get("HINT", "LAYOUT_NAME"))?.trim().replace(/\.pop$/i, "")
      const choice: BoardChoice = { ...variant, kind: "keyboard", board, path, name: `${label} · ${layoutLabel(base)} (${base})` }
      if (palm) {
        const model = new PalmBoard(palm, palmLook, palmDirection, filename(path)).hint
        const hint = model && palmHint(model)
        if (hint) {
          const file = psdLayoutBasename(model?.file) ? model.file : `hint_${board}`
          choice.hint = file
          addBubble(file, "按键气泡", { hint })
        }
      } else if (ssf) {
        const qwerty = ssfQwertyBoard(path)
        choice.hint = qwerty ? "ssf_qwerty" : "ssf_phone"
        addBubble(choice.hint, qwerty ? "全键盘气泡" : "九键气泡", { qwerty })
      } else if (appearance && appearance.panels.get(board)?.hints.size) {
        choice.hint = `hint_${board}`
        addBubble(choice.hint, `${layoutLabel(base)}气泡`, { board: choice })
      } else if (psdLayoutBasename(hinted)) choice.hint = hinted
      boards.push(choice)
    }
    result.push(...boards, ...bubbles)
    const sources = appearance ? bdaToolbarSources(appearance) : undefined
    const hasToolbar = archive.format === "bda" ? Boolean(sources?.length) : boards.length > 0 ||
      direction === "port" && names.some(path => path.startsWith(`${theme}/skin/res/logo/`))
    if (hasToolbar && !toolbarThemes.has(theme)) {
      toolbarThemes.add(theme)
      result.push({ ...variant, kind: "toolbar", name: `${theme === "light" ? "浅色" : "深色"} · 工具栏图标`, sources })
    }
  }
  return result
}

function captureKeys(surface: typeof preview) {
  const stateDocument = surface.stateDocument
  return visiblePreviewItems(surface.keys, surface.skinState, surface.resolver?.androidKeyLayers).flatMap(item => {
    const key = stateDocument ? effectivePreviewItem(stateDocument, item, surface.skinState ?? 0) : item
    if (!/^(?:KEY|ICON|LIST:)\d+$/i.test(key.section) || key.rect.width <= 0 || key.rect.height <= 0) return []
    const actions = psdKeyActions.map(action => key[action])
    if (key.section.startsWith("LIST:")) actions[0] ||= key.show
    if (!actions.some(Boolean) && !/^KEY/i.test(key.section)) return []
    const touch: PsdBox | undefined = key.touchRect ? box(key.touchRect) : key.touchRect === null ? [0, 0, 0, 0] : undefined
    return [{ section: key.section, rect: box(key.rect), touch, actions }]
  })
}

function groupEditorLayers(group: Layer, panel: boolean) {
  const planes = new Map<number, Layer[]>()
  for (const layer of group.children ?? []) {
    const slot = layer.name === "背景" ? -1 : Number(layer.name?.match(/ · 前景 (\d+)$/)?.[1] ?? (layer.name === "工具栏图标" ? 1 : 0))
    const layers = planes.get(slot) ?? []
    layers.push(layer)
    planes.set(slot, layers)
  }
  group.children = [...planes].sort(([a], [b]) => a - b).map(([slot, children]) => {
    const layer = slot < 0 ? "keyboard" : slot === 0 ? "background" : foregroundLayer(slot - 1)
    const label = previewLayerInfo(layer).label
    return { name: panel || slot !== -1 ? label : "背景", children, opened: false }
  })
}

async function captureLayout(choice: BoardChoice, reserve: (pixels: number) => void): Promise<SkinDesignLayout> {
  const width = Math.max(1, Math.round(preview.panelWidth))
  const panelHeight = Math.max(1, Math.round(preview.surfaceHeight))
  const bars = candidateArea.hidden ? [] : [
    { name: "候选栏背景", visible: present(candidateBackgroundCanvas), preview: candidateBackgroundPreview },
    { name: "候选栏与工具栏", visible: present(toolbarCanvas) && present(toolbarStrip), preview: toolbarPreview },
  ].filter(bar => bar.visible && bar.preview.panelWidth > 0 && bar.preview.surfaceHeight > 0)
  const barHeight = (bar: typeof preview) => Math.max(1, Math.round(bar.surfaceHeight * width / bar.panelWidth))
  const input = keyboardInputRowShown() ? appState.candidateInputBar : undefined
  const inputHeight = input ? Math.round(input.metrics.height * width / input.candidateWidth) : 0
  const height = inputHeight + Math.max(0, ...bars.map(bar => barHeight(bar.preview)))
  const raster = layoutRaster(choice.name, width, height + panelHeight, reserve)
  try {
    if (inputHeight > 0 && present(candidateInputBackgroundCanvas)) {
      const capture = raster.surface("输入码栏", 0, inputHeight)
      drawInputBarBackground(capture("背景"), input?.visual, width, inputHeight)
    }
    for (const bar of bars) {
      const capture = raster.surface(bar.name, inputHeight, barHeight(bar.preview),
        { width: bar.preview.panelWidth, height: bar.preview.surfaceHeight })
      await paintPreview(bar.preview, capture)
    }
    await paintPreview(preview, raster.surface(psdPanelGroup, height, panelHeight,
      { width: preview.panelWidth, height: preview.surfaceHeight }))
    const { kind, name, board, theme, direction, hint } = choice
    const design: PsdSkinBoard = { kind, name, board, theme, direction, hint, panel: [0, height, width, panelHeight], keys: captureKeys(preview) }
    const bar = bars.find(bar => bar.preview === toolbarPreview)
    if (bar) {
      const sx = width / toolbarPreview.panelWidth, sy = barHeight(toolbarPreview) / toolbarPreview.surfaceHeight
      const scale = ([x, y, w, h]: PsdBox): PsdBox => [Math.round(x * sx), Math.round(y * sy), Math.round(w * sx), Math.round(h * sy)]
      design.candidate = { rect: [0, inputHeight, width, barHeight(toolbarPreview)],
        keys: captureKeys(toolbarPreview).map(key => ({ ...key, rect: scale(key.rect), touch: key.touch && scale(key.touch) }))
          .filter(key => key.rect[2] && key.rect[3]) }
    }
    return { ...raster.finish(layers => {
      for (const group of layers) if (group.name === psdPanelGroup || group.name === "候选栏与工具栏") groupEditorLayers(group, group.name === psdPanelGroup)
    }), design }
  } finally {
    raster.dispose()
  }
}

function mergedBdaHint(): LegacyHint {
  const short = preview.shortHint, long = preview.longHint
  const icons = new Map(short?.icons)
  for (const [id, icon] of long?.icons ?? []) icons.set(`long_${id}`, icon)
  const prefixed = (id: string | undefined) => id && `long_${id}`
  return { ...short, icons, holdIcon: short?.holdIcon ?? prefixed(long?.holdIcon), barIcon: prefixed(long?.barIcon) ?? short?.barIcon,
    arrowIcon: prefixed(long?.arrowIcon) ?? short?.arrowIcon, cellStyle: long?.cellStyle ?? short?.cellStyle, cellSize: long?.cellSize ?? short?.cellSize }
}

async function captureChoices(choices: DesignChoice[], capture: (choice: DesignChoice) => (pixels: number) => void,
  accept: (layout: SkinDesignLayout) => void | Promise<void>) {
  const archive = appState.archive!
  const saved = {
    theme: theme.value, orientation: orientation.value, layout: layout.value,
    path: appState.layoutPath, document: appState.layoutDocument, state: skinState.value, hints: hintPreviewEnabled.checked,
    composition: appState.simulatedComposition, language: appState.lastSimulationLanguage,
    output: simulatedOutput.selectionStart, outputEnd: simulatedOutput.selectionEnd,
    selected: [...preview.selected], toolbarSelected: [...toolbarPreview.selected],
  }
  const option = new Option()
  const setBoard = (choice: BoardChoice) => {
    const palm = archive.format === "sxi"
    option.value = palm ? boardFileName(filename(choice.path)) : filename(choice.path)
    option.selected = true
    if (archive.format === "bda") {
      if (!refreshBdaLayout(choice.path)) throw new Error(`无法读取布局：${choice.name}`)
    } else {
      appState.layoutPath = choice.path
      appState.layoutDocument = archive.format === "ssf" ? sogouDocuments?.ssfBoardDocument(choice.path) : palm ? undefined : textDocument(choice.path)
    }
    applySkinState()
    refreshPreview()
  }
  layout.add(option)
  try {
    appState.simulatedComposition = ""
    for (const [index, choice] of choices.entries()) {
      theme.value = choice.theme
      orientation.value = choice.direction
      const reserve = capture(choice)
      updateFileOperationProgress(22 + 57 * index / choices.length, `正在绘制：${choice.name}`)
      let captured: SkinDesignLayout
      if (choice.kind === "keyboard") {
        setBoard(choice)
        captured = await captureLayout(choice, reserve)
      } else if (choice.kind === "toolbar") {
        captured = await captureToolbar(choice, reserve)
      } else if ("hint" in choice) {
        captured = await captureBubble(choice, choice.hint, reserve)
      } else if ("qwerty" in choice) {
        const pkg = ssfPackage()!
        captured = await captureSsfBubble(choice, new SsfLook(pkg, choice.theme, []).popup(choice.qwerty), reserve)
      } else {
        hintPreviewEnabled.checked = true
        setBoard(choice.board)
        captured = await captureBubble(choice, mergedBdaHint(), reserve)
        hintPreviewEnabled.checked = saved.hints
      }
      await accept(captured)
      await waitForInterfacePaint()
    }
  } finally {
    option.remove()
    theme.value = saved.theme
    orientation.value = saved.orientation
    layout.value = saved.layout
    appState.layoutPath = saved.path
    appState.layoutDocument = saved.document
    appState.simulatedComposition = saved.composition
    appState.lastSimulationLanguage = saved.language
    hintPreviewEnabled.checked = saved.hints
    applySkinState(saved.state ? Number(saved.state) : undefined)
    refreshPreview()
    preview.setSelected(saved.selected)
    toolbarPreview.setSelected(saved.toolbarSelected)
    simulatedOutput.setSelectionRange(saved.output, saved.outputEnd)
  }
}

export async function exportDesignPsd(choices: DesignChoice[], split: boolean): Promise<boolean> {
  const archive = appState.archive
  if (!archive || !choices.length) return false
  if (choices.length > maxPsdLayouts) throw new Error(`一次最多导出 ${maxPsdLayouts} 个布局`)
  flushNumberInputWheel()
  source.commit()
  const name = exportName(documentName.textContent ?? "皮肤", "psd")
  const bundled = split && choices.length > 1
  showFileOperationProgress()
  updateFileOperationProgress(5, "正在准备 PSD 图层…")
  await waitForInterfacePaint()
  const reserve = designPixelBudget()
  const assets: Layer[] = []
  let assetPixels = 0
  const paths = archive.names().filter(path => /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i.test(path)).sort()
  const byChecksum = new Map<string, Uint8Array[]>()
  for (const path of paths) {
    const bytes = archive.getBytes(path)!
    const checksum = `${bytes.length}:${crc32(bytes)}`
    const matches = byChecksum.get(checksum) ?? []
    if (matches.some(candidate => candidate.every((byte, index) => byte === bytes[index]))) continue
    matches.push(bytes)
    byChecksum.set(checksum, matches)
    let image: ImageBitmap
    try {
      image = await createImageBitmap(new Blob([bytes.slice().buffer]))
    } catch {
      logShareExport(`跳过无法读取的原始图片：${path}`, "WARN")
      continue
    }
    try {
      assetPixels += image.width * image.height
      if (assetPixels > maxPsdLayerPixels) throw new Error("原始图片超出 PSD 图层导入容量上限")
      assets.push(await imageAssetLayer(path, image, reserve))
    } finally {
      image.close()
    }
    if (assets.length % 16 === 0) updateFileOperationProgress(5 + 15 * assets.length / paths.length, `正在整理图片素材：已收录 ${assets.length} 张`)
  }
  updateFileOperationProgress(20, `已收录 ${assets.length} 张原始图片`)
  const layouts: SkinDesignLayout[] = []
  const bundle: Record<string, Uint8Array> = { [psdBundleMarker]: strToU8("KeySkin PSD 1\n") }
  let count = 0, bundleSize = bundle[psdBundleMarker].length
  await captureChoices(choices, () => bundled && count > 0 ? designPixelBudget() : reserve, async layout => {
    if (bundled) {
      const basename = layout.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      const psd = await encodeDesignPsd([layout], count === 0 ? assets : [])
      bundleSize += psd.byteLength
      if (bundleSize > MAX_UNPACKED_BYTES) throw new Error("PSD ZIP 超出导入容量上限，请减少所选布局")
      bundle[`${String(++count).padStart(2, "0")} ${basename}.psd`] = psd
    } else layouts.push(layout)
  })
  logShareExport(`PSD 图层来源：${choices.length} 个布局 · ${assets.length} 张原始图片 · 原始尺寸`)
  updateFileOperationProgress(85, bundled ? "正在打包 PSD…" : "正在生成 PSD…")
  await waitForInterfacePaint()
  const bytes = bundled ? zipSync(bundle, { level: 1 }) : await encodeDesignPsd(layouts, assets)
  return Boolean(await writeToChosenFile(bundled ? `${name}.zip` : name, bytes, bundled ? "Photoshop 设计稿 ZIP" : "Photoshop 设计稿"))
}
