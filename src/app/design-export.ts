import { sogouDocuments } from "./format-modules"
import type { Layer } from "ag-psd"
import { exportName } from "../export.ts"
import { drawInputBarBackground } from "../preview-draw.ts"
import { effectivePreviewItem, previewItems, visiblePreviewItems, type Rect } from "../preview-items.ts"
import { paintPreview } from "../preview-paint.ts"
import { designPixelBudget, encodeDesignPsd, imageAssetLayer, layoutRaster, type DesignLayout } from "../psd-design.ts"
import { psdKeyActions, psdPanelGroup, type PsdSkinBoard, type PsdBox } from "../psd-skin-metadata.ts"
import { crc32 } from "../zip-write.ts"
import { flushNumberInputWheel } from "../number-input-wheel.ts"
import { writeToChosenFile } from "./archive-io"
import { bdaAvailableLayoutPaths, refreshBdaLayout } from "./bda-documents"
import { textDocument } from "./document-context"
import { applySkinState, candidateBackgroundPreview, preview, source, toolbarPreview } from "./canvas-interaction"
import { candidateArea, candidateBackgroundCanvas, candidateInputBackgroundCanvas, documentName, layout, orientation, simulatedOutput, skinState, theme, toolbarCanvas, toolbarStrip } from "./dom"
import { logShareExport, showFileOperationProgress, updateFileOperationProgress, waitForInterfacePaint } from "./file-operations"
import { keyboardInputRowShown, refreshPreview } from "./preview-render"

import { palmBoardTypes, sxiBoardAddress } from "./sxi-documents"
import { boardFileName } from "../palm/sxi-layout.ts"
import { appState } from "./state"

const present = (element: HTMLElement) => !element.hidden

function variantLayoutPaths(): string[] {
  const archive = appState.archive!
  switch (archive.format) {
    case "sxi": return palmBoardTypes().map(type => sxiBoardAddress(type))
    case "ssf": return sogouDocuments?.ssfSkeleton()?.names().filter(sogouDocuments!.isSsfBoardPath) ?? []
    case "bda": return bdaAvailableLayoutPaths()
    default: {
      const prefix = `${theme.value}/skin/${orientation.value}/`
      return archive.names().filter(path => path.startsWith(prefix) && /^(?!gen\.ini$)[^/]+\.ini$/i.test(path.slice(prefix.length)))
    }
  }
}

function designLayoutPaths() {
  const palm = appState.archive?.format === "sxi"
  const byName = new Map(variantLayoutPaths().map(path => {
    const filename = path.split("/").pop()!
    return [(palm ? boardFileName(filename) : filename).toLowerCase(), path]
  }))
  return ([
    ["py_9", "拼音 9 键", "py_9.ini"],
    ["py_26", "拼音 26 键", "py_26.ini", "py_26_new.ini", "py_26_top_num.ini"],
    ["num_9", "数字键盘", "num_9.ini", "num_26.ini", "num_26_1.ini"],
    ["symbol", "符号面板", "symbol.ini", "en_symbol.ini", "sym_26_cn.ini", "sym_26_en.ini", "num_symbol_en26.ini"],
  ] as const).flatMap(([board, label, ...names]) => {
    const path = names.map(name => byName.get(name)).find(Boolean)
    return path ? [{ path, label, board }] : []
  })
}

async function captureLayout(design: Omit<PsdSkinBoard, "panel" | "keys">, reserve: (pixels: number) => void): Promise<DesignLayout & { design: PsdSkinBoard }> {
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
  const raster = layoutRaster(design.name, width, height + panelHeight, reserve)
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
    const box = ({ x, y, width, height }: Rect): PsdBox => [Math.round(x), Math.round(y), Math.max(1, Math.round(width)), Math.max(1, Math.round(height))]
    const stateDocument = preview.stateDocument
    const keys = visiblePreviewItems(preview.keys, preview.skinState).flatMap(item => {
      const key = stateDocument ? effectivePreviewItem(stateDocument, item, preview.skinState ?? 0) : item
      if (!/^(?:KEY|ICON|LIST:)\d+$/i.test(key.section) || key.rect.width <= 0 || key.rect.height <= 0) return []
      const actions = psdKeyActions.map(action => key[action])
      if (key.section.startsWith("LIST:")) actions[0] ||= key.show
      if (!actions.some(Boolean) && !/^KEY/i.test(key.section)) return []
      const touch: PsdBox | undefined = key.touchRect ? box(key.touchRect) : key.touchRect === null ? [0, 0, 0, 0] : undefined
      return [{ section: key.section, rect: box(key.rect), touch, actions }]
    })
    return { ...raster.finish(), design: { ...design, panel: [0, height, width, panelHeight], keys } }
  } finally {
    raster.dispose()
  }
}

async function captureLayouts(reserve: (pixels: number) => void) {
  const archive = appState.archive!
  const saved = {
    theme: theme.value, orientation: orientation.value, layout: layout.value,
    path: appState.layoutPath, document: appState.layoutDocument, state: skinState.value,
    composition: appState.simulatedComposition, language: appState.lastSimulationLanguage,
    output: simulatedOutput.selectionStart, outputEnd: simulatedOutput.selectionEnd,
    selected: [...preview.selected], toolbarSelected: [...toolbarPreview.selected],
  }
  const results: Awaited<ReturnType<typeof captureLayout>>[] = []
  const option = new Option()
  layout.add(option)
  try {
    appState.simulatedComposition = ""
    for (const appearance of ["light", "dark"] as const) for (const direction of ["port", "land"] as const) {
      theme.value = appearance
      orientation.value = direction
      const variant = `${appearance === "light" ? "浅色" : "深色"} · ${direction === "port" ? "竖屏" : "横屏"}`
      const paths = designLayoutPaths()
      for (const { path, label, board } of paths) {
        const filename = path.split("/").pop()!
        const palm = archive.format === "sxi"
        option.value = palm ? boardFileName(filename) : filename
        option.selected = true
        if (archive.format === "bda") {
          if (!refreshBdaLayout(path)) continue
        } else {
          const document = archive.format === "ssf" ? sogouDocuments?.ssfBoardDocument(path) : palm ? undefined : textDocument(path)
          if (!palm && (!document || !previewItems(document).length)) continue
          appState.layoutPath = path
          appState.layoutDocument = document
        }
        applySkinState()
        refreshPreview()
        const name = `${variant} · ${label} (${filename})`
        updateFileOperationProgress(Math.min(79, 22 + results.length), `正在绘制：${name}`)
        results.push(await captureLayout({ name, board, theme: appearance, direction }, reserve))
        await waitForInterfacePaint()
      }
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
    applySkinState(saved.state ? Number(saved.state) : undefined)
    refreshPreview()
    preview.setSelected(saved.selected)
    toolbarPreview.setSelected(saved.toolbarSelected)
    simulatedOutput.setSelectionRange(saved.output, saved.outputEnd)
  }
  return results
}

export async function exportDesignPsd(): Promise<boolean> {
  const archive = appState.archive
  if (!archive) return false
  flushNumberInputWheel()
  source.commit()
  const filename = exportName(documentName.textContent ?? "皮肤", "psd")
  showFileOperationProgress()
  updateFileOperationProgress(5, "正在准备 PSD 图层…")
  await waitForInterfacePaint()
  const reserve = designPixelBudget()
  const assets: Layer[] = []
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
    } catch (error) {
      throw new Error(`无法读取 PSD 图片素材：${path}`, { cause: error })
    }
    try {
      assets.push(imageAssetLayer(path, image, reserve))
    } finally {
      image.close()
    }
    if (assets.length % 16 === 0) {
      updateFileOperationProgress(5 + 15 * assets.length / paths.length, `正在整理图片素材：已收录 ${assets.length} 张`)
    }
  }
  updateFileOperationProgress(20, `已收录 ${assets.length} 张原始图片`)
  const layouts = await captureLayouts(reserve)
  logShareExport(`PSD 图层来源：${layouts.length} 个布局 · ${assets.length} 张原始图片（复用 ${paths.length - assets.length} 张）· 原始尺寸`)
  updateFileOperationProgress(85, "正在生成 PSD…")
  await waitForInterfacePaint()
  return Boolean(await writeToChosenFile(filename, await encodeDesignPsd(layouts, assets), "Photoshop 设计稿"))
}
