import { confirmDeletion } from "./ask"
import type { JsonObject } from "../palm/sxi-ini.ts"
import { type BdaTileUsage } from "./types"
import { appState } from "./state"
import { currentBdaAppearance } from "./bda-documents"
import { type TileSlice, type TileRect, nextTileIndex, tileSlices, tileCorners, type TilePoint, tileStretchMargins, updateTileSlice, removeTileSlice, moveTileRect, duplicateTileSlice, withTileHeader } from "../tiles.ts"
import { bdaStyleID } from "../bda.ts"
import { decodeBdaAppearance } from "../bda-decode.ts"
import { updateBdaImageInnerRect } from "../bda-encode.ts"
import { sourceName, workspaceImage, atlasCanvas, tilePreviewWrap, tileInspector, bdaTileUsage, tileSourceFieldsGroup, tileInnerTitle, newTileButton, duplicateTileButton, deleteTileButton, moveTileButton, tileTitle, tileSourceFields, tileInnerFields, resourceGallery } from "./dom"
import { setSourceValue } from "./config-context"
import { IniDocument } from "../ini.ts"
import { isEditing, commitBytes, updateDirty, commitText, commitBatch } from "./edit-history"
import { mobilePortraitQuery, source } from "./canvas-interaction"
import { updateSourceHighlight } from "./source-panel"
import { refreshPreview } from "./preview-render"
import { populateKeyInspector } from "./key-inspector"
import { decodePngMask, showImage, showStatus } from "./file-operations"
import { detectAtlasCells } from "../layout-scan.ts"
import { type Change } from "../history.ts"
import { SXI_SKIN_PATH, encodeSkinJson, parseSkinJson } from "../palm/sxi-json.ts"
import { editSxi } from "./sxi-fields"
import { palmTileSlices, removePalmTile, setPalmTile, setPalmTiles } from "../palm/palm-style-edit.ts"
import { openPalmSkin, refreshSxiDocument } from "./sxi-documents"
import { prepareResourceImage, renderResourceInspector } from "./resource-inspector"
import { drawAtlasTilePreview } from "./atlas-tile-preview"
import { decodeAtlasDraftCanvas, restoreAtlasDraft, stageAtlasChanges } from "./atlas-draft"

function bdaTileUsageKey(usage: BdaTileUsage | undefined): string {
  return usage ? `${usage.ref.key}:${usage.highlighted ? "highlight" : "normal"}` : ""
}

function selectedBdaTileUsage(): BdaTileUsage | undefined {
  return appState.bdaTileUsages.find((usage) => usage.index === appState.selectedTileIndex)
}

export function bdaImageResourceID(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.png$/i, "")
}

function pngPixelSize(bytes: Uint8Array | undefined): readonly [number, number] | undefined {
  if (!bytes || bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return [view.getUint32(16), view.getUint32(20)]
}

export function bdaImageTiles(path: string): { slices: TileSlice[]; usages: BdaTileUsage[] } {
  const info = currentBdaAppearance()
  const size = pngPixelSize(appState.archive?.getBytes(path))
  if (!info || !size) return { slices: [], usages: [] }
  const resourceID = bdaImageResourceID(path)
  const draft = appState.atlasEdits?.get(info.path)
  const appearance = draft?.kind === "bytes" && draft.after ? decodeBdaAppearance(draft.after) : info.appearance
  const matches = [...appearance.imageStyles].flatMap(([key, style]) => [
    { ref: { type: "image" as const, key }, highlighted: false, atom: style.normalImage },
    { ref: { type: "image" as const, key }, highlighted: true, atom: style.highlightImage },
  ]).filter(({ atom }) => atom?.resource?.resourceID.replace(/\.png$/i, "") === resourceID)
    .sort((left, right) => left.ref.key - right.ref.key || Number(left.highlighted) - Number(right.highlighted))
  const usages = matches.map(({ ref, highlighted }, index) => ({
    index: index + 1,
    ref,
    highlighted,
    label: `STYLE ${bdaStyleID(ref)} · ${highlighted ? "按下" : "正常"}`,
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

/**
 * Where the open document keeps an image's slices: Baidu BDI/BDS in the `.til` beside it, BDA in its
 * appearanceConfig, a Palm skin in skin.json's tile maps (`info.<image>`); a Sogou skin has none (its
 * styles use whole images and stretch them themselves).
 */
function sliceStore(): "til" | "bda" | "palm" | "none" {
  const format = appState.archive?.format
  return format === "bda" ? "bda" : format === "ssf" ? "none" : format === "sxi" ? "palm" : "til"
}

/** Slices that can be drawn, moved and deleted. */
export function slicesEditable(): boolean {
  return sliceStore() === "til" || sliceStore() === "palm"
}

/** 资源检查器只读取切片，不改变编辑中的图片或撤销历史。 */
export function resourceImageSlices(path: string): TileSlice[] {
  if (sliceStore() === "bda") return bdaImageTiles(path).slices
  if (sliceStore() === "palm") return palmTileSlices(openPalmSkin(), path)
  if (sliceStore() === "none") return []
  const til = path.replace(/\.png$/i, ".til")
  return tileSlices(IniDocument.parse(appState.archive?.isText(til) ? appState.archive.getText(til) : ""))
}

/** The first slice number the image does not use yet. */
export function nextSliceIndex(): number {
  if (sliceStore() !== "palm") return nextTileIndex(appState.tileDocument)
  const used = new Set(appState.slices.map((slice) => slice.index))
  let index = 1
  while (used.has(index)) index += 1
  return index
}

export function finishAtlasEdits(save: boolean, back: () => void): void {
  const changes = appState.atlasEdits
  appState.selectedTileGroup = []
  appState.tileSelectionAnchor = undefined
  appState.tileTransform = undefined
  appState.movingTiles = []
  appState.atlasEdits = undefined
  appState.atlasHistory.undo.length = appState.atlasHistory.redo.length = 0
  appState.atlasGuidesVisible = true
  appState.expandedAtlasImage = undefined
  appState.atlasFeedback = ""
  workspaceImage.style.visibility = ""
  if (save && changes?.size) {
    commitAtlasBatch([...changes.values()])
    if (changes.get(appState.selectedResourcePath)?.kind === "bytes") renderResourceInspector()
  }
  back()
  if (save && changes?.size) {
    // Leaving the image workspace refreshes the keyboard from the saved archive.
    if (appState.resourceConfigActive && appState.resourceInspectorMode === "image") updateDirty()
    else if (sliceStore() === "palm") refreshSxiDocument()
    else {
      refreshPreview()
      populateKeyInspector()
      updateDirty()
    }
    showStatus("切片已更新，可撤销")
  }
}

function tileText(path: string): string {
  const change = appState.atlasEdits?.get(path)
  if (change?.kind === "text") return change.after
  return appState.archive?.isText(path) ? appState.archive.getText(path) : ""
}

export function stepAtlasHistory(direction: "undo" | "redo"): void {
  if (!isEditing()) return
  const restored = restoreAtlasDraft(direction)
  if (restored) loadTiles(appState.selectedResourcePath, restored.selected)
}

function commitAtlasBatch(changes: Exclude<Change, { kind: "batch" }>[]): void {
  commitBatch(changes.map(change => change.kind === "text" && !appState.archive?.isText(change.path)
    ? { kind: "bytes", path: change.path, after: new TextEncoder().encode(change.after) }
    : change))
}

function writeTileText(path: string, before: string, after: string, coalesce = false, image?: Extract<Change, { kind: "bytes" }>): void {
  const text = { kind: "text" as const, path, before, after }
  if (appState.atlasEdits) {
    stageAtlasChanges(image ? [image, text] : [text], coalesce)
  } else if (image) commitAtlasBatch(before === after ? [image] : [image, text])
  else commitText(path, before, after, coalesce)
}

function editPalmTiles(change: (skin: JsonObject) => void, coalesce = false, image?: Extract<Change, { kind: "bytes" }>): void {
  if (!appState.atlasEdits && !image) return editSxi(change, coalesce)
  const before = tileText(SXI_SKIN_PATH)
  const skin = parseSkinJson(before)
  const baseline = encodeSkinJson(skin)
  change(skin)
  const after = encodeSkinJson(skin)
  if (after !== baseline || image) writeTileText(SXI_SKIN_PATH, before, after === baseline ? before : after, coalesce, image)
}

function reloadPalmSlices(selected = appState.selectedTileIndex, path = appState.selectedResourcePath): void {
  const text = tileText(SXI_SKIN_PATH)
  const staged = appState.atlasEdits?.has(SXI_SKIN_PATH)
  appState.slices = palmTileSlices(staged ? parseSkinJson(text) : openPalmSkin(), path)
  appState.selectedTileIndex = appState.slices.some((slice) => slice.index === selected) ? selected : undefined
  setSourceValue(text)
  updateSourceHighlight()
  populateTileInspector()
  drawAtlas()
  updateDirty()
}

function selectAtlasSlice(index: number): void {
  appState.atlasFeedback = ""
  appState.selectedTileGroup = []
  appState.tileSelectionAnchor = index
  appState.selectedTileIndex = index
  populateTileInspector()
  drawAtlas()
  syncAtlasWorkspace()
}

function tileImageBytes(path = appState.selectedResourcePath): Uint8Array | undefined {
  const change = appState.atlasEdits?.get(path)
  return change?.kind === "bytes" ? change.after : appState.archive?.getBytes(path)
}

function expandedAtlasCanvas(): HTMLCanvasElement | undefined {
  const expanded = appState.expandedAtlasImage
  if (expanded && expanded.bytes === tileImageBytes()) return expanded.canvas
}

export async function uploadAtlasImage(file: File): Promise<string | undefined> {
  const { atlasEdits, archive, selectedResourcePath: path } = appState
  if (!atlasEdits || !archive || !slicesEditable() || !/\.png$/i.test(path) || !isEditing()) return
  let change: Awaited<ReturnType<typeof prepareResourceImage>>
  let canvas: HTMLCanvasElement
  try {
    change = await prepareResourceImage(file, path)
    if (appState.archive !== archive || appState.atlasEdits !== atlasEdits || appState.selectedResourcePath !== path || !isEditing()) return
    const [width, height] = pngPixelSize(change.after) ?? [0, 0]
    if (width > 8192 || height > 8192 || width * height > 16e6) return "图片不能超过 8192 像素（单边）或 1600 万像素（总计）"
    if (appState.slices.some(({ source: [x, y, w, h] }) => x < 0 || y < 0 || x + w > width || y + h > height)) {
      return "图片太小，无法容纳现有切片"
    }
    canvas = decodeAtlasDraftCanvas(change.after)
  } catch (error) {
    return error instanceof Error && !(error instanceof DOMException) ? error.message : "无法读取 PNG 图片"
  }
  stageAtlasChanges([{ ...change, before: tileImageBytes(path) }])
  const draft = atlasEdits.get(path)
  if (draft?.kind !== "bytes") appState.expandedAtlasImage = undefined
  else if (draft.after === change.after) appState.expandedAtlasImage = { bytes: change.after, canvas }
  drawAtlas()
}

export function atlasImageSize(): [number, number] {
  const expanded = expandedAtlasCanvas()
  return expanded ? [expanded.width, expanded.height] : [workspaceImage.naturalWidth, workspaceImage.naturalHeight]
}

export function syncAtlasWorkspace(): void {
  if (appState.resourceConfigActive && appState.resourceInspectorMode === "image" && appState.inspectorTab === "properties" && appState.selectedResourcePath) sourceName.textContent = appState.selectedResourcePath
  const slice = appState.selectedTileGroup.length ? undefined : primaryTile()
  const [width, height] = atlasImageSize()
  appState.atlasWorkspace?.update({
    active: appState.resourceConfigActive && appState.resourceInspectorMode === "image",
    reference: appState.atlasStyleEdit,
    preview: Boolean(appState.selectedResourceGalleryPath),
    styleActive: appState.resourceConfigActive && appState.resourceInspectorMode === "style",
    soundActive: appState.resourceConfigActive && appState.resourceInspectorMode === "sound",
    styleSelected: Boolean(appState.selectedStyleID),
    path: appState.selectedResourcePath,
    width, height,
    slices: appState.slices, selected: slice, editable: isEditing(), bda: appState.archive?.format === "bda",
    canUpload: slicesEditable() && /\.png$/i.test(appState.selectedResourcePath),
    artwork: expandedAtlasCanvas() ?? (workspaceImage.complete && workspaceImage.naturalWidth ? workspaceImage : undefined),
    selectSlice: appState.bdaSliceReturn ? undefined : selectAtlasSlice,
    guides: appState.atlasGuidesVisible, dirty: Boolean(appState.atlasEdits?.size), feedback: appState.atlasFeedback,
    canUndo: Boolean(appState.atlasHistory.undo.length), canRedo: Boolean(appState.atlasHistory.redo.length),
  })
}

export function scheduleAtlasDraw(): void {
  if (appState.atlasDrawFrame) return
  appState.atlasDrawFrame = requestAnimationFrame(() => {
    appState.atlasDrawFrame = 0
    // 只有切片本身变化才需要刷新检查器；平移和缩放只更新画面。
    if (appState.tileTransform || appState.movingTiles.length) drawAtlas()
    else paintAtlas()
  })
}

export function drawAtlas(): void {
  if (appState.atlasDrawFrame) cancelAnimationFrame(appState.atlasDrawFrame)
  appState.atlasDrawFrame = 0
  syncAtlasWorkspace()
  const image = expandedAtlasCanvas() ?? (workspaceImage.complete && workspaceImage.naturalWidth ? workspaceImage : undefined)
  drawAtlasTilePreview(appState.selectedTileGroup.length ? undefined : primaryTile(), image, slicesEditable())
  paintAtlas()
}

function paintAtlas(): void {
  const expanded = expandedAtlasCanvas()
  const viewport = appState.atlasWorkspace?.viewportCanvas()
  workspaceImage.style.visibility = expanded && viewport ? "hidden" : ""
  if (!expanded && (!workspaceImage.complete || !workspaceImage.naturalWidth)) return
  const [naturalWidth, naturalHeight] = atlasImageSize()
  const figure = atlasCanvas.parentElement!
  if (mobilePortraitQuery.matches && figure.closest("#image-resource-detail") && figure.clientHeight) {
    const style = getComputedStyle(figure)
    const width = figure.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const height = figure.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    const scale = Math.max(0.01, Math.min(width / naturalWidth, height / naturalHeight))
    atlasCanvas.style.width = `${naturalWidth * scale}px`
    atlasCanvas.style.height = `${naturalHeight * scale}px`
  }
  const canvas = viewport ?? atlasCanvas
  const bounds = viewport?.getBoundingClientRect()
  if (bounds && (!bounds.width || !bounds.height)) return
  // 桌面只绘制视口，放大图集不再扩大缓冲；窄屏保留原来的适配画布。
  const cssWidth = parseFloat(atlasCanvas.style.width)
  const pixelScale = bounds
    ? Math.min(devicePixelRatio || 1, 8192 / Math.max(bounds.width, bounds.height), Math.sqrt(16e6 / (bounds.width * bounds.height)))
    : cssWidth
    ? Math.max(1, Math.min(cssWidth * devicePixelRatio / naturalWidth, Math.sqrt(16e6 / (naturalWidth * naturalHeight))))
    : 1
  const backingWidth = Math.max(1, Math.round((bounds?.width ?? naturalWidth) * pixelScale))
  const backingHeight = Math.max(1, Math.round((bounds?.height ?? naturalHeight) * pixelScale))
  if (canvas.width !== backingWidth) canvas.width = backingWidth
  if (canvas.height !== backingHeight) canvas.height = backingHeight
  if (viewport) {
    if (atlasCanvas.width !== 1) atlasCanvas.width = 1
    if (atlasCanvas.height !== 1) atlasCanvas.height = 1
  }
  const imageBounds = atlasCanvas.getBoundingClientRect()
  const scaleX = bounds ? backingWidth / bounds.width * imageBounds.width / naturalWidth : backingWidth / naturalWidth
  const scaleY = bounds ? backingHeight / bounds.height * imageBounds.height / naturalHeight : backingHeight / naturalHeight
  const context = canvas.getContext("2d")
  if (!context) return
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, backingWidth, backingHeight)
  context.setTransform(scaleX, 0, 0, scaleY,
    bounds ? (imageBounds.left - bounds.left) * backingWidth / bounds.width : 0,
    bounds ? (imageBounds.top - bounds.top) * backingHeight / bounds.height : 0)
  if (!viewport || expanded) {
    context.imageSmoothingEnabled = imageBounds.width <= naturalWidth
    context.drawImage(expanded ?? workspaceImage, 0, 0)
  }
  if (!appState.atlasGuidesVisible || (!viewport && !appState.resourceConfigActive)) return

  const moved = new Map(appState.movingTiles.map(slice => [slice.index, slice]))
  const allVisible = appState.tileDraft
    ? [...appState.slices, { index: nextSliceIndex(), source: appState.tileDraft }]
    : appState.slices.map(slice => moved.get(slice.index) ?? slice)
  const visible = appState.archive?.format === "bda"
    ? allVisible.filter((slice) => slice.index === appState.selectedTileIndex)
    : allVisible
  const displayScale = Math.max(0.01, imageBounds.width / Math.max(1, naturalWidth))
  const lineWidth = Math.min(6, 1.5 / displayScale)
  context.textBaseline = "top"
  const tokens = getComputedStyle(atlasCanvas)
  const token = (name: string) => tokens.getPropertyValue(name).trim()
  const selection = token("--selection")
  const secondary = token("--secondary")
  const panel = token("--panel")
  const text = token("--text")
  const warning = token("--state-warn")
  const fontSize = parseFloat(token("--font-size-micro")) / displayScale
  const font = token("--font-mono")
  const labelInset = parseFloat(token("--space-xs")) / displayScale
  const handle = 8 / displayScale
  const selectedIndices = new Set([appState.selectedTileIndex, ...appState.selectedTileGroup])
  const showHandles = isEditing() && slicesEditable()
  const visibleLeft = bounds ? (bounds.left - imageBounds.left) / displayScale - handle : 0
  const visibleTop = bounds ? (bounds.top - imageBounds.top) / displayScale - handle : 0
  const visibleRight = bounds ? visibleLeft + bounds.width / displayScale + handle * 2 : naturalWidth
  const visibleBottom = bounds ? visibleTop + bounds.height / displayScale + handle * 2 : naturalHeight
  // 将主选区最后绘制，避免相邻切片盖住它的拖柄。
  const primary = visible.find(slice => slice.index === appState.selectedTileIndex)
  for (const slice of primary ? [...visible.filter(slice => slice !== primary), primary] : visible) {
    const [x, y, width, height] = slice.source
    if (x + width < visibleLeft || y + height < visibleTop || x > visibleRight || y > visibleBottom) continue
    const selected = selectedIndices.has(slice.index) || slice.source === appState.tileDraft
    context.lineWidth = selected ? lineWidth * 2 : lineWidth
    context.strokeStyle = selected ? selection : secondary
    context.strokeRect(x + context.lineWidth / 2, y + context.lineWidth / 2, width - context.lineWidth, height - context.lineWidth)
    const usage = appState.bdaTileUsages.find((item) => item.index === slice.index)
    drawSliceLabel(context, usage?.label ?? `IMG${slice.index}`, String(slice.index), slice.source, fontSize, labelInset, font, panel, text)
    if (slice.inner && (appState.archive?.format === "bda" || selected)) {
      const [innerX, innerY, innerWidth, innerHeight] = slice.inner
      if (innerWidth > 0 && innerHeight > 0) {
        context.save()
        context.lineWidth = lineWidth * 2
        context.strokeStyle = warning
        context.setLineDash([lineWidth * 4, lineWidth * 3])
        context.strokeRect(innerX, innerY, innerWidth, innerHeight)
        context.restore()
      }
    }
    if (showHandles && slice === primary && !appState.drawingTile) {
      for (const { x: hx, y: hy } of tileCorners(slice.source)) {
        context.fillStyle = selection
        context.fillRect(hx - handle / 2, hy - handle / 2, handle, handle)
        context.strokeStyle = panel
        context.lineWidth = handle / 7
        context.strokeRect(hx - handle / 2, hy - handle / 2, handle, handle)
      }
    }
  }
}

// 优先显示完整名称，窄切片只显示序号；极小切片不覆盖原图。
function drawSliceLabel(context: CanvasRenderingContext2D, label: string, shortLabel: string, source: TileRect, fontSize: number, inset: number, font: string, fill: string, text: string): void {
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

function primaryTile(): TileSlice | undefined {
  return appState.movingTiles.find(slice => slice.index === appState.selectedTileIndex)
    ?? appState.slices.find(slice => slice.index === appState.selectedTileIndex)
}

export function populateTileInspector(): void {
  const count = appState.selectedTileGroup.length
  const slice = count ? undefined : primaryTile()
  const bdaSelected = appState.archive?.format === "bda"
  const fixed = !slicesEditable()
  const usage = selectedBdaTileUsage()
  tileInspector.hidden = !appState.selectedResourcePath
  bdaTileUsage.hidden = !bdaSelected || !appState.bdaTileUsages.length
  tileSourceFieldsGroup.hidden = fixed
  tileInnerTitle.textContent = bdaSelected ? "切片区域" : "拉伸边距"
  tileInnerTitle.nextElementSibling!.querySelectorAll(".ui-field > span").forEach((label, index) => {
    label.textContent = (bdaSelected ? ["位置", "尺寸"] : ["左上", "右下"])[index]
  })
  tilePreviewWrap.hidden = !slice
  tileInspector.dataset.empty = String(!slice)
  bdaTileUsage.replaceChildren(...appState.bdaTileUsages.map((item) => {
    const option = new Option(item.label, String(item.index))
    option.selected = item.index === appState.selectedTileIndex
    return option
  }))
  newTileButton.hidden = fixed
  duplicateTileButton.hidden = fixed
  deleteTileButton.hidden = fixed
  moveTileButton.hidden = fixed
  newTileButton.disabled = !appState.selectedResourcePath || !isEditing() || fixed
  duplicateTileButton.disabled = !slice || !isEditing() || fixed
  deleteTileButton.disabled = !slice || !isEditing() || fixed
  tileTitle.textContent = count ? `已选择 ${count} 个切片` : usage ? "图片样式切片" : slice ? `切片 #${slice.index}`
    : bdaSelected ? "未使用"
    : sliceStore() === "none" ? "整张图片，没有切片"
    : "未选择切片"
  for (const field of tileSourceFields) {
    const index = Number(field.dataset.tileSource)
    field.value = slice ? String(slice.source[index]) : ""
    field.disabled = !slice || !isEditing() || bdaSelected
  }
  const margins = slice?.inner && tileStretchMargins(slice.source, slice.inner)
  for (const field of tileInnerFields) {
    const index = Number(field.dataset.tileInner)
    field.value = slice?.inner ? String(bdaSelected ? slice.inner[index] : margins![index]) : ""
    const label = (bdaSelected ? ["X", "Y", "W", "H"] : ["左", "上", "右", "下"])[index]
    field.parentElement!.querySelector(".ui-input-affix")!.textContent = label
    field.setAttribute("aria-label", `${bdaSelected ? "切片" : "拉伸"} ${label}`)
    field.min = "0"
    field.disabled = !slice || !isEditing()
  }
  syncAtlasWorkspace()
}

export function loadTiles(path: string, selected?: number): void {
  if (appState.expandedAtlasImage?.bytes !== tileImageBytes(path)) appState.expandedAtlasImage = undefined
  appState.atlasFeedback = ""
  appState.selectedTileGroup = []
  appState.tileSelectionAnchor = undefined
  appState.tileTransform = undefined
  appState.movingTiles = []
  appState.tileDragStart = undefined
  appState.tileDraft = undefined
  const previousUsage = bdaTileUsageKey(appState.bdaTileUsages.find(usage => usage.index === (selected ?? appState.selectedTileIndex)))
  if (appState.archive?.format === "bda") {
    const tiles = bdaImageTiles(path)
    appState.tilePath = ""
    appState.tileDocument = IniDocument.parse("")
    setSourceValue("")
    source.disabled = true
    appState.slices = tiles.slices
    appState.bdaTileUsages = tiles.usages
    appState.selectedTileIndex = appState.bdaTileUsages.find((usage) => bdaTileUsageKey(usage) === previousUsage)?.index
      ?? appState.bdaTileUsages[0]?.index
    populateTileInspector()
    drawAtlas()
    return
  }
  appState.bdaTileUsages = []
  if (sliceStore() === "palm") {
    // Palm slices live in skin.json, which the source editor shows.
    appState.tilePath = ""
    appState.tileDocument = IniDocument.parse("")
    source.disabled = false
    sourceName.textContent = SXI_SKIN_PATH
    reloadPalmSlices(selected, path)
    return
  }
  if (sliceStore() === "none") {
    appState.tilePath = ""
    appState.tileDocument = IniDocument.parse("")
    appState.slices = []
    appState.selectedTileIndex = undefined
    setSourceValue("")
    source.disabled = true
    populateTileInspector()
    drawAtlas()
    return
  }
  appState.tilePath = path.replace(/\.png$/i, ".til")
  appState.tileDocument = IniDocument.parse(tileText(appState.tilePath))
  appState.slices = tileSlices(appState.tileDocument)
  setSourceValue(appState.tileDocument.toString())
  sourceName.textContent = appState.tilePath
  source.disabled = false
  appState.selectedTileIndex = appState.slices.some(slice => slice.index === selected) ? selected : undefined
  updateSourceHighlight()
  populateTileInspector()
  drawAtlas()
}

export function atlasPoint(event: Pick<PointerEvent, "clientX" | "clientY">): TilePoint {
  const bounds = atlasCanvas.getBoundingClientRect()
  const [width, height] = atlasImageSize()
  return {
    x: ((event.clientX - bounds.left) / bounds.width) * width,
    y: ((event.clientY - bounds.top) / bounds.height) * height,
  }
}

function commitBdaTileInnerRect(rect: TileRect): void {
  const info = currentBdaAppearance()
  const usage = selectedBdaTileUsage()
  const slice = appState.slices.find((item) => item.index === appState.selectedTileIndex)
  if (!info || !usage || !slice || !isEditing()) return
  const [x, y, width, height] = rect
  if (rect.some((value) => !Number.isInteger(value) || value < 0)) return
  if (x + width > slice.source[2] || y + height > slice.source[3]) return
  const staged = appState.atlasEdits?.get(info.path)
  const before = staged?.kind === "bytes" ? staged.after ?? info.bytes : info.bytes
  const after = updateBdaImageInnerRect(before, usage.ref, usage.highlighted, rect)
  if (appState.atlasEdits) {
    stageAtlasChanges([{ kind: "bytes", path: info.path, before, after }])
    slice.inner = rect
    populateTileInspector()
    drawAtlas()
    return
  }
  commitBytes(info.path, info.bytes, after)
  loadTiles(appState.selectedResourcePath)
  refreshPreview()
  populateKeyInspector()
  updateDirty()
}

export function commitTile(slice: TileSlice, coalesce = false): void {
  commitTiles([slice], false, coalesce)
}

function validTileSource(source: TileRect): boolean {
  return source.every(Number.isSafeInteger) && source[2] > 0 && source[3] > 0
}

function showTileFeedback(message: string): void {
  appState.atlasFeedback = message
  populateTileInspector()
  showStatus(message)
}

export function commitTiles(slices: TileSlice[], keepSelection: boolean, coalesce = false): void {
  const path = appState.selectedResourcePath
  if (!slices.length || !appState.archive || !slicesEditable() || !path || !isEditing()) return
  if (slices.some(({ source }) => !validTileSource(source))) {
    return showTileFeedback("切片坐标必须为整数，宽高必须为正整数")
  }
  const [width, height] = atlasImageSize()
  if (!width || !height) return
  let left = 0, top = 0, right = width, bottom = height
  for (const { source: [x, y, w, h] } of slices) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + w)
    bottom = Math.max(bottom, y + h)
  }
  let expanded: typeof appState.expandedAtlasImage
  let image: Extract<Change, { kind: "bytes" }> | undefined
  if (left || top || right > width || bottom > height) {
    const newWidth = right - left, newHeight = bottom - top
    if (newWidth > 8192 || newHeight > 8192 || newWidth * newHeight > 16e6) {
      return showTileFeedback("扩展后的图片不能超过 8192 像素（单边）或 1600 万像素（总计）")
    }
    const before = tileImageBytes()
    if (!before) return
    try {
      const canvas = document.createElement("canvas")
      canvas.width = newWidth
      canvas.height = newHeight
      const context = canvas.getContext("2d")
      if (!context) throw new Error("画布不可用")
      context.drawImage(expandedAtlasCanvas() ?? workspaceImage, -left, -top)
      const data = canvas.toDataURL("image/png")
      if (!data.startsWith("data:image/png;base64,")) throw new Error("无法生成 PNG")
      const bytes = Uint8Array.from(atob(data.slice("data:image/png;base64,".length)), char => char.charCodeAt(0))
      expanded = { bytes, canvas }
      image = { kind: "bytes", path, before, after: bytes }
    } catch {
      return showTileFeedback("无法扩展图片，原图和切片未修改")
    }
  }
  appState.atlasFeedback = ""
  const selected = keepSelection ? appState.selectedTileIndex : slices[0].index
  if (!keepSelection) {
    appState.selectedTileGroup = []
    appState.tileSelectionAnchor = selected
  }
  if (left || top) {
    const updated = new Set(slices.map(slice => slice.index))
    const translate = ([x, y, w, h]: TileRect): TileRect => [x - left, y - top, w, h]
    slices = [...slices, ...appState.slices.filter(slice => !updated.has(slice.index))].map(slice => ({
      ...slice, source: translate(slice.source), inner: slice.inner && translate(slice.inner),
    }))
  }
  const updateExpandedImage = () => {
    if (!expanded) return
    appState.expandedAtlasImage = expanded
    if (!appState.atlasEdits) {
      showImage(path)
      renderResourceInspector()
    }
  }
  if (sliceStore() === "palm") {
    editPalmTiles(skin => { for (const slice of slices) setPalmTile(skin, path, slice) }, coalesce, image)
    updateExpandedImage()
    if (expanded && !appState.atlasEdits) refreshSxiDocument()
    return reloadPalmSlices(selected)
  }
  const before = appState.tileDocument.toString()
  for (const slice of slices) updateTileSlice(appState.tileDocument, slice)
  appState.tileDocument = withTileHeader(appState.tileDocument)
  const after = appState.tileDocument.toString()
  writeTileText(appState.tilePath, before, after, coalesce, image)
  updateExpandedImage()
  setSourceValue(after)
  appState.slices = tileSlices(appState.tileDocument)
  appState.selectedTileIndex = selected
  updateSourceHighlight()
  populateTileInspector()
  drawAtlas()
  updateDirty()
  renderResourceInspectorMetadata()
}

export async function autoSliceSelectedImage(): Promise<void> {
  const currentArchive = appState.archive
  const path = appState.selectedResourcePath
  const draft = appState.atlasEdits
  if (!currentArchive || !slicesEditable() || !path || !appState.tilePath && sliceStore() === "til" || !isEditing()) return
  const bytes = tileImageBytes(path)
  if (!bytes) return
  const previous = appState.slices
  try {
    const scan = await decodePngMask(bytes)
    if (appState.archive !== currentArchive || appState.selectedResourcePath !== path || draft !== appState.atlasEdits ||
      bytes !== tileImageBytes(path) || previous !== appState.slices || !isEditing()) return
    const cells = detectAtlasCells(scan)
    if (!cells.length) {
      showStatus("未识别到可切片的图块")
      return
    }
    const existing = new Set(previous.map(({ source }) => source.join(",")))
    if (cells.length === previous.length && cells.every(source => existing.delete(source.join(",")))) {
      showStatus("切片区域没有变化")
      return
    }
    if (sliceStore() === "palm") {
      appState.selectedTileGroup = []
      appState.tileSelectionAnchor = undefined
      editPalmTiles((skin) => setPalmTiles(skin, path, cells.map((source, index) => ({ index: index + 1, source }))))
      reloadPalmSlices(1)
      showStatus(`已自动切片 ${cells.length} 个区域`)
      return
    }
    const before = appState.tileDocument.toString()
    for (const slice of appState.slices) removeTileSlice(appState.tileDocument, slice.index)
    cells.forEach((source, index) => updateTileSlice(appState.tileDocument, { index: index + 1, source }))
    writeTileText(appState.tilePath, before, withTileHeader(appState.tileDocument).toString())
    loadTiles(path, 1)
    updateDirty()
    showStatus(`已自动切片 ${cells.length} 个区域`)
  } catch (error) {
    showStatus(`自动切片失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function renderResourceInspectorMetadata(): void {
  for (const item of resourceGallery.querySelectorAll<HTMLElement>(".resource-item")) {
    if (item.dataset.path !== appState.selectedResourcePath) continue
    const meta = item.querySelector("small")
    const size = meta?.textContent?.split(" · ")[0]
    if (meta) meta.textContent = `${size ? `${size} · ` : ""}TIL`
  }
}

export function toggleAtlasGuides(): void {
  appState.atlasGuidesVisible = !appState.atlasGuidesVisible
  if (appState.atlasGuidesVisible) drawAtlas()
  else setDrawingTile(false)
}
export function setDrawingTile(active: boolean): void {
  if (active) { appState.atlasFeedback = ""; appState.atlasGuidesVisible = true }
  appState.drawingTile = active
  appState.tileDragStart = undefined
  appState.tileDraft = undefined
  appState.tileTransform = undefined
  appState.movingTiles = []
  newTileButton.setAttribute("aria-pressed", String(active))
  atlasCanvas.classList.toggle("drawing", active)
  drawAtlas()
}

export function moveSelectedTile(deltaX: number, deltaY: number, coalesce = false): void {
  if (appState.selectedTileGroup.length || !appState.archive || !appState.selectedResourcePath || !isEditing()) return
  const existing = appState.slices.find((slice) => slice.index === appState.selectedTileIndex)
  if (!existing) return
  const [width, height] = atlasImageSize()
  const source = moveTileRect(existing.source, deltaX, deltaY, width, height)
  const actualX = source[0] - existing.source[0]
  const actualY = source[1] - existing.source[1]
  if (!actualX && !actualY) return
  const inner = existing.inner
    ? moveTileRect(existing.inner, actualX, actualY, width, height)
    : undefined
  commitTile({ index: existing.index, source, ...(inner ? { inner } : {}) }, coalesce)
}

export async function deleteSelectedTile(): Promise<void> {
  const { archive, selectedResourcePath, selectedTileIndex, tileDocument } = appState
  if (appState.selectedTileGroup.length || !archive || !slicesEditable() || !selectedResourcePath || !isEditing() || selectedTileIndex === undefined) return
  const revision = archive.revision
  if (!await confirmDeletion(`删除切片 IMG${selectedTileIndex}？`) || appState.archive !== archive || archive.revision !== revision || !isEditing()
    || appState.selectedResourcePath !== selectedResourcePath || appState.selectedTileIndex !== selectedTileIndex || appState.tileDocument !== tileDocument) return
  if (sliceStore() === "palm") {
    // Palm styles find a slice by its IMG id, so the others keep their numbers.
    const [path, index] = [appState.selectedResourcePath, appState.selectedTileIndex]
    editPalmTiles((skin) => removePalmTile(skin, path, index))
    return reloadPalmSlices(undefined)
  }
  const before = appState.tileDocument.toString()
  if (!removeTileSlice(appState.tileDocument, appState.selectedTileIndex)) return
  // 工具书 V6 p43：切片序号禁止跳号；删中间切片后顺延重排，并同步同目录 css 中 *_IMG=素材名,序号 的引用。
  const shifted = new Map([...appState.tileDocument.renumberSections("IMG")].map(([from, to]) => [from.slice(3), to.slice(3)]))
  appState.tileDocument = withTileHeader(appState.tileDocument)
  const changes: Array<Extract<Change, { kind: "text" }>> = [{ kind: "text", path: appState.tilePath, before, after: appState.tileDocument.toString() }]
  const directory = appState.selectedResourcePath.slice(0, appState.selectedResourcePath.lastIndexOf("/") + 1)
  const stem = appState.selectedResourcePath.slice(directory.length).replace(/\.png$/i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const reference = new RegExp(`^(\\s*[A-Z_]*IMG\\s*=\\s*${stem}\\s*,\\s*)(\\d+)`, "gim")
  for (const path of shifted.size ? appState.archive.names() : []) {
    if (!path.startsWith(directory) || path.slice(directory.length).includes("/") || !/\.css$/i.test(path) || !appState.archive.isText(path)) continue
    const text = tileText(path)
    const next = text.replace(reference, (_, prefix: string, index: string) => prefix + (shifted.get(index) ?? index))
    if (next !== text) changes.push({ kind: "text", path, before: text, after: next })
  }
  if (appState.atlasEdits) stageAtlasChanges(changes)
  else commitBatch(changes)
  setSourceValue(appState.tileDocument.toString())
  appState.slices = tileSlices(appState.tileDocument)
  appState.selectedTileIndex = undefined
  updateSourceHighlight()
  populateTileInspector()
  drawAtlas()
  updateDirty()
}

export function duplicateSelectedTile(): void {
  const existing = appState.slices.find((slice) => slice.index === appState.selectedTileIndex)
  if (!existing || !isEditing()) return
  commitTile(duplicateTileSlice(existing, nextSliceIndex()))
}

export function updateSelectedTile(): void {
  const existing = appState.slices.find((slice) => slice.index === appState.selectedTileIndex)
  if (!existing) return
  const innerValues = tileInnerFields.map((field) => field.value.trim())
  const innerNumbers = innerValues.map(Number) as TileRect
  let inner = innerValues.every(Boolean) && innerNumbers.every(Number.isFinite) ? innerNumbers : undefined
  if (appState.archive?.format === "bda") {
    if (inner) commitBdaTileInnerRect(inner)
    return
  }
  const source = tileSourceFields.map((field) => field.valueAsNumber) as TileRect
  if (!validTileSource(source)) {
    return showTileFeedback("切片坐标必须为整数，宽高必须为正整数")
  }
  if (inner) {
    const [left, top, right, bottom] = inner
    if (inner.some(value => value < 0 || !Number.isInteger(value)) || left + right >= source[2] || top + bottom >= source[3]) {
      populateTileInspector()
      showStatus("九宫格边距不能超出切片范围")
      return
    }
    inner = [source[0] + left, source[1] + top, source[2] - left - right, source[3] - top - bottom]
  }
  commitTile({ index: existing.index, source, ...(inner ? { inner } : {}) })
}
