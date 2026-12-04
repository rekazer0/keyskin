import { sxiFragmentRange, sxiSectionRanges } from "../palm/sxi-edit.ts"
import { palmAnimationTableAddress, palmCandidateAddress, palmStyleTableAddress, palmThemes, sxiPointer } from "./sxi-documents"
import { palmStylePointer } from "./sxi-styles"
import { palmTilePointer } from "../palm/palm-style-edit.ts"
import { appState } from "./state"
import { skinState, sourceEditor, theme, orientation, candidateArea, toolbarStrip, candidateBackgroundCanvas, candidateInputBackgroundCanvas, candidateInputBox, candidateInputText, toolbarCanvas } from "./dom"
import { isListCell } from "../layout.ts"
import { effectivePanelSection } from "../panel-tools.ts"
import { selectedBdaSourceKeys } from "./document-inspector"
import { jsonPropertyRanges, iniSectionRanges } from "../highlight.ts"
import { source, toolbarPreview, candidateBackgroundPreview } from "./canvas-interaction"
import { deferNumberInputRefresh } from "../number-input-wheel.ts"
import { updateSourceHighlight } from "./source-panel"
import { selectedAnimationSourceID } from "./animation-resource"
import { IniDocument } from "../ini.ts"
import { bdaAppearancePart, bdaBasePath, textDocument, currentBdaAppearance } from "./bda-documents"
import { firstExistingPath } from "../resources.ts"
import { parseColor, pngBitmap, type Visual, type VisualResolver } from "../atlas.ts"
import { isConfiguredSymbolLayout } from "../actions.ts"
import { resolveCandidateRect, resolveCandidateInputStyle, candidateInputBackgroundStyle, candidateBarBackgroundStyle, candidateInlineBackgroundStyle, inputBarBox, type InputBarMetrics } from "../candidate-style.ts"
import { drawInputBarBackground, setCanvasSize } from "../preview-draw.ts"
import { bdaStyleID } from "../bda.ts"
import { devicePreviewTransparent, inputBarInKeyboard, toolbarDevicePointWidth } from "./preview-render"
import { canvasEditable } from "./edit-history"
import { isSsfBoardPath, ssfDocumentPackage, ssfSelectedBindings, ssfSkeleton } from "./ssf-documents"
import type { SkinArchive } from "../skin.ts"
import { SsfLook } from "../ssf/ssf-look.ts"
import { pngSize } from "../ssf/ssf-png.ts"
import { hasIosToolbarGeometry, iosToolbarScale } from "../ios-toolbar-geometry.ts"

export function selectedSourceSections(): string[] {
  if (appState.resourceConfigActive && appState.selectedResourcePath) {
    return appState.selectedTileIndex === undefined ? [] : [`IMG${appState.selectedTileIndex}`]
  }
  if (appState.resourceConfigActive && appState.resourceInspectorMode === "style") {
    return appState.selectedStyleID && appState.archive?.format !== "bda" ? [`STYLE${appState.selectedStyleID}`] : []
  }
  const animation = selectedAnimationSourceID()
  if (animation && /^ANIM\d+$/i.test(animation)) return [animation]
  const toolbarSections = isToolbarPath(appState.selectedPath) ? effectiveToolbarSections() : []
  if (toolbarSections.length) return toolbarSections
  // A Sogou board's source is its phoneSkin.ini: the selected key's classes are what to reveal.
  if (isSsfBoardPath(appState.selectedPath)) return appState.selectedCandidate
    ? ["CandidateView", "CandidateViewLand", "CandidateIMEFunctionView", "TextStyle_Candidate", "TextStyle_Candidate_Highlight", "ComposingView", "TextStyle_Composing"]
    : ssfSelectedBindings().flatMap(({ binding }) => binding.sections)
  return appState.selectedPath === appState.layoutPath ? effectiveSelectedSections() : []
}

export function currentSkinState(): number | undefined {
  return skinState.value ? Number(skinState.value) : undefined
}

export function effectiveKeySection(section: string): string {
  if (!appState.layoutDocument || isListCell(section)) return section
  return effectivePanelSection(appState.layoutDocument, section, currentSkinState())
}

function effectiveSelectedSections(): string[] {
  return appState.selectedKeySections.map(effectiveKeySection)
}

export function effectiveToolbarSections(): string[] {
  if (appState.selectedCandidate === true) return []
  if (!appState.selectedDocument) return appState.selectedToolbarSections
  return [...new Set(appState.selectedToolbarSections.flatMap((section) => {
    const effective = effectivePanelSection(appState.selectedDocument!, section, currentSkinState())
    return effective === section ? [section] : [section, effective]
  }))]
}

export function effectiveKeyValue(section: string, key: string): string | undefined {
  if (!appState.layoutDocument) return
  const effective = effectiveKeySection(section)
  return appState.layoutDocument.get(effective, key) ?? appState.layoutDocument.get(section, key)
}

/**
 * The skin.json text a Palm selection stands for: the selected keys of a board, else the part the
 * selection addresses (a candidate bar, a bubble, the selected style or image's tile map).
 */
export function sxiSourceRanges(text: string): Array<readonly [number, number]> {
  const pointer = sxiPointer(appState.selectedPath)
  if (!pointer) return []
  const animation = pointer[2] === "ss_2" ? selectedAnimationSourceID() : undefined
  const part = !appState.resourceConfigActive ? animation ? [...pointer, animation] : pointer
    : appState.resourceInspectorMode === "style" ? appState.selectedStyleID ? palmStylePointer(appState.selectedStyleID) : undefined
    : appState.selectedResourcePath ? palmTilePointer(appState.selectedResourcePath) : undefined
  const sections = appState.resourceConfigActive ? [] : selectedSourceSections()
  if (sections.length) return sxiSectionRanges(text, sections, pointer)
  // A whole board is the selection's context, not something to mark.
  const range = part && part[2] !== "b" ? sxiFragmentRange(text, part) : undefined
  return range ? [range] : []
}

export function sourceImageRange(text: string): readonly [number, number] | undefined {
  const target = appState.sourceImageTarget
  if (!target || target.path !== appState.selectedPath || appState.resourceConfigActive) return
  return typeof target.fragment === "string" ? iniSectionRanges(text, [target.fragment])[0] : sxiFragmentRange(text, target.fragment)
}

export function scrollSelectedSource(): void {
  if (sourceEditor.hidden) return
  const sections = selectedSourceSections()
  const bdaKeys = selectedBdaSourceKeys()
  const sxiRange = sxiSourceRanges(source.value)[0]
  const bdaRange = selectedBdaSourceRange(source.value) ?? jsonPropertyRanges(source.value, bdaKeys)[0]
  const iniRange = iniSectionRanges(source.value, sections)[0]
  const range = sourceImageRange(source.value) ?? sxiRange ?? bdaRange ?? iniRange ?? appState.sourceHistoryHighlight
  if (range) source.revealRange(range[0], range[1])
}

/** 同一个编号可以出现在不同样式表中，必须按完整路径定位。 */
export function selectedBdaSourceRange(text: string): readonly [number, number] | undefined {
  if (appState.archive?.format !== "bda") return
  const animation = selectedAnimationSourceID()
  if (animation && /(?:^|\/)animationConfig$/i.test(appState.selectedPath)) return sxiFragmentRange(text, ["effects", animation])
  if (!appState.resourceConfigActive || appState.resourceInspectorMode !== "style" || !appState.selectedStyleID) return
  const part = bdaAppearancePart(appState.selectedPath)
  return part?.kind === "styles" ? sxiFragmentRange(text, [part.group, appState.selectedStyleID]) : undefined
}

export function setSourceValue(text: string): void {
  if (deferNumberInputRefresh(setSourceValue, () => setSourceValue(text))) return
  // Every part of a Palm skin is shown in its skin.json.
  const archive = appState.archive
  source.value = sxiPointer(appState.selectedPath) ? archive!.getText("skin.json") : text
  updateSourceHighlight()
}

/**
 * Where the canvas reads Baidu layouts, gen.ini and default.css from: the document itself, except a
 * Sogou skin, which has none of them; its boards come from Sogou's official skeleton (ssf-preview.ts).
 */
export function layoutSource(): SkinArchive | undefined {
  return appState.archive?.format === "ssf" ? ssfSkeleton() : appState.archive
}

export function usesSkinThemeDirectories(): boolean {
  const format = appState.archive?.format
  return format === "bdi" || format === "bds" || format === "bda"
}

export function availableSkinThemes(): string[] {
  if (appState.archive?.format === "sxi") return palmThemes()
  const names = layoutSource()?.names() ?? []
  return ["light", "dark"].filter(value => names.some(name => name.startsWith(`${value}/skin/`)))
}

export function currentConfigPath(name: string): string {
  return `${theme.value}/skin/${orientation.value}/${name}`
}

/** The style table: default.css, or a Palm skin's `ss_1` in skin.json. */
export function styleConfigPath(): string {
  if (appState.archive?.format === "sxi") return palmStyleTableAddress()
  const candidates = [
    `${theme.value}/skin/${orientation.value}/res/default.css`,
    `${theme.value}/skin/res/default.css`,
  ]
  return candidates.find((path) => layoutSource()?.getBytes(path)) ?? candidates[0]
}

export function legacyAnimationConfigPath(): string | undefined {
  if (appState.archive?.format === "sxi") return palmAnimationTableAddress()
  return [
    `${theme.value}/skin/${orientation.value}/anim.ini`,
    `${theme.value}/skin/${orientation.value}/res/anim.ini`,
    `${theme.value}/skin/res/anim.ini`,
  ].find((path) => layoutSource()?.isText(path))
}

export function genConfigPath(): string {
  return currentConfigPath("gen.ini")
}

// LIST 候选栏单元的几何（POS/CELL_SIZE）可能定义在布局自身或 gen.ini（候选栏几何通常全局共享）
export function listGeometryDocument(): { document: IniDocument; path: string } | undefined {
  if (!appState.archive || !appState.layoutDocument) return
  if (appState.layoutDocument.get("LIST", "POS") !== undefined || appState.layoutDocument.get("LIST", "CELL_SIZE") !== undefined) {
    return { document: appState.layoutDocument, path: appState.layoutPath }
  }
  const path = genConfigPath()
  const source = layoutSource()
  if (source?.isText(path)) return { document: IniDocument.parse(source.getText(path)), path }
  return { document: appState.layoutDocument, path: appState.layoutPath }
}

export function isSkinInfoPath(path: string): boolean {
  return /(^|\/)Info\.txt$/i.test(path)
}

export function isToolbarPath(path: string): boolean {
  return /\.cnd$/i.test(path)
}

/** INI / CND / POP 是属性面板能描述并回写的布局配置文档。 */
export function isConfigLayoutPath(path: string): boolean {
  return /\.(ini|cnd|pop)$/i.test(path)
}

/**
 * 普通皮肤（bds/bdi）里所有布局文档都自带属性面板。
 * BDA 容器内的同名遗留文件由 bda 解析器处理，不能按普通布局文档放行；
 * 搜狗皮肤自己的每个 INI 由 ssf-inspector.ts 按搜狗字段解析（画布用的官方骨架不属于皮肤）。
 */
export function showsLayoutProperties(path: string): boolean {
  if (appState.archive?.format === "ssf") return /\.ini$/i.test(path) && appState.archive.isText(path)
  return appState.archive?.format !== "bda" && isConfigLayoutPath(path)
}

export function keyboardContext():
  | { gen: IniDocument; genPath: string; styles: IniDocument; stylePath: string }
  | undefined {
  const source = layoutSource()
  if (!source) return
  const genPath = genConfigPath()
  const stylePath = styleConfigPath()
  if (!source.isText(genPath) || !source.isText(stylePath)) return
  return {
    gen: IniDocument.parse(source.getText(genPath)),
    genPath,
    styles: IniDocument.parse(source.getText(stylePath)),
    stylePath,
  }
}

export function toolbarConfigPath(): string | undefined {
  if (!appState.archive) return
  if (appState.archive.format === "sxi") return palmCandidateAddress()
  const directory = `${theme.value}/skin/${orientation.value}`
  const genPath = genConfigPath()
  const source = appState.archive.format === "bda" ? appState.bdaBase : layoutSource()
  const sourceGenPath = appState.archive.format === "bda" ? bdaBasePath(genPath) : genPath
  const configured = source?.isText(sourceGenPath)
    ? IniDocument.parse(source.getText(sourceGenPath)).get("CAND", "LAYOUT_NAME")?.trim()
    : undefined
  const sourceDirectory = appState.archive.format === "bda" ? bdaBasePath(directory) : directory
  const found = source && firstExistingPath(source.names(), sourceDirectory, [
    ...(configured ? [`${configured}.cnd`] : []),
    "cand1.cnd",
    "cand.cnd",
  ])
  return found && (appState.archive.format === "bda"
    ? `${directory}/${found.split("/").pop()}`
    : found)
}

function candidateCssLength(value: string | undefined, width: number): string | undefined {
  const number = Number(value)
  return Number.isFinite(number) ? `${(number / width) * 100}cqw` : undefined
}

function applyCandidateGeometry(
  document: IniDocument,
  width: number,
): void {
  const number = (key: string) => {
    const value = Number(document.get("CAND", key))
    return Number.isFinite(value) ? value : undefined
  }
  const padding = document.get("CAND", "PADDING")?.split(",")[0]
  applyCandidateSpacing({ padding: padding === undefined || !Number.isFinite(Number(padding)) ? undefined : Number(padding), firstGap: number("FIRST_GAP"), cellWidth: number("CELL_W"), moreWidth: number("MORE_W") }, width)
}

/** Candidate word spacing in skin units: left padding, first gap, cell and "more" widths. */
export function applyCandidateSpacing(
  spacing: { padding?: number; firstGap?: number; cellWidth?: number; moreWidth?: number },
  width: number,
): void {
  const length = (value: number | undefined) => value === undefined ? undefined : candidateCssLength(String(value), width)
  const set = (property: string, value: string | undefined) => value ? candidateArea.style.setProperty(property, value) : candidateArea.style.removeProperty(property)
  set("--candidate-left-padding", length(spacing.padding))
  set("--candidate-first-gap", length(spacing.firstGap))
  set("--candidate-cell-width", length(spacing.cellWidth))
  set("--candidate-cell-inset", length(spacing.cellWidth === undefined ? undefined : spacing.cellWidth / 2))
  set("--candidate-more-width", length(spacing.moreWidth))
}

export function hideCandidateInputBar(): void {
  appState.candidateInputBar = undefined
  candidateInputBackgroundCanvas.hidden = true
  candidateBackgroundCanvas.removeAttribute("data-shared-input-background")
}

/** Sizes the input code bar around the typed code and paints its background, in skin units. */
export function fitCandidateInputBar(): void {
  const bar = appState.candidateInputBar
  const areaWidth = candidateArea.clientWidth
  if (!bar || !areaWidth) return
  const textWidth = (candidateInputText.offsetWidth / areaWidth) * bar.candidateWidth
  // The box and its insets are Baidu Android's; iOS fills the whole keyboard row (see device-preview.css).
  const box = inputBarInKeyboard()
    ? { width: bar.candidateWidth, paddingStart: 0, paddingEnd: 0 }
    : inputBarBox(textWidth, bar.metrics, bar.candidateWidth)
  if (bar.metrics.fullWidth && box.width < bar.candidateWidth) {
    box.paddingEnd += bar.candidateWidth - box.width
    box.width = bar.candidateWidth
  }
  const cqw = (value: number) => `${(value / bar.candidateWidth) * 100}cqw`
  candidateInputBox.style.setProperty("--candidate-input-box-width", cqw(box.width))
  candidateInputBox.style.setProperty("--candidate-input-padding-start", cqw(box.paddingStart))
  candidateInputBox.style.setProperty("--candidate-input-padding-end", cqw(box.paddingEnd))
  const width = Math.max(1, Math.round(box.width))
  const height = Math.max(1, Math.round(bar.metrics.height))
  setCanvasSize(candidateInputBackgroundCanvas, width, height)
  const context = candidateInputBackgroundCanvas.getContext("2d")
  if (!context) return
  context.clearRect(0, 0, width, height)
  drawInputBarBackground(context, bar.visual, width, height)
}

/** The input code bar at `metrics`, its background the resolved `backgroundStyle`; hidden at height 0. */
export function showCandidateInputBar(resolver: VisualResolver, metrics: InputBarMetrics, width: number, backgroundStyle: string | Visual, shared = false): void {
  if (metrics.height <= 0) {
    hideCandidateInputBar()
    return
  }
  const bar: NonNullable<typeof appState.candidateInputBar> = { metrics, candidateWidth: width, visual: typeof backgroundStyle === "string" ? undefined : backgroundStyle }
  appState.candidateInputBar = bar
  candidateBackgroundCanvas.toggleAttribute("data-shared-input-background", shared)
  candidateInputBackgroundCanvas.hidden = !backgroundStyle
  fitCandidateInputBar()
  if (typeof backgroundStyle === "string" && backgroundStyle) {
    void resolver.resolve(backgroundStyle, false).then((visual) => {
      if (appState.candidateInputBar !== bar) return
      bar.visual = visual
      fitCandidateInputBar()
    })
  }
}

export function refreshToolbarPreview(
  composing: boolean,
  resolver: VisualResolver,
): { width: number; height: number; inputHeight: number } | undefined {
  if (isConfiguredSymbolLayout(appState.layoutPath, textDocument(genConfigPath()))) {
    delete toolbarStrip.dataset.path
    toolbarStrip.hidden = true
    candidateBackgroundCanvas.hidden = true
    hideCandidateInputBar()
    return
  }
  const path = toolbarConfigPath()
  const document = path ? textDocument(path) : undefined
  if (!appState.archive || !path || !document) {
    delete toolbarStrip.dataset.path
    toolbarStrip.hidden = true
    candidateBackgroundCanvas.hidden = true
    hideCandidateInputBar()
    return
  }
  const gen = textDocument(genConfigPath())
  const bdaPanel = appState.archive.format === "bda"
    ? currentBdaAppearance()?.appearance.panels.get(appState.layoutPath.split("/").pop()?.replace(/\.ini$/i, "") ?? "")
    : undefined
  toolbarStrip.hidden = false
  toolbarStrip.dataset.path = path
  toolbarPreview.setResolver(resolver)
  toolbarPreview.setOffsets(gen)
  toolbarPreview.setDefaults(gen)
  toolbarPreview.setPersistentOnly(composing)
  toolbarPreview.setTheme(theme.value === "dark" ? "dark" : "light")
  toolbarPreview.setTransparent(true)
  const candidateRect = resolveCandidateRect(document, gen)
  const { width } = candidateRect
  const pointWidth = toolbarDevicePointWidth()
  toolbarPreview.setDevicePointWidth(pointWidth)
  const nativeToolbar = hasIosToolbarGeometry(gen, document)
  const inKeyboard = inputBarInKeyboard()
  const ios = appState.archive.format === "bdi" && inKeyboard
  // shortcut: native iOS toolbar height is calibrated against iPhone screenshots; recheck when its layout changes.
  const scale = ios && nativeToolbar
    ? iosToolbarScale(width, pointWidth) : 1
  const height = candidateRect.height * scale
  const inputGeneral = bdaPanel?.input?.textStyle
    ? IniDocument.parse(`[INPUT]\nFORE_STYLE=${bdaStyleID(bdaPanel.input.textStyle)}\n`)
    : gen
  const backgroundStyle = appState.archive.format === "bda"
    ? bdaStyleID(bdaPanel?.cand?.candBarStyle ?? bdaPanel?.backStyle)
    : candidateBarBackgroundStyle(gen, document)
  // An authored CAND image spans the iOS input row unless SCAND supplies its own background.
  const image = ios && !candidateInlineBackgroundStyle(gen, document) && resolver.sourceSize?.(backgroundStyle, false)
  const sharesCandidate = Boolean(image && image.width > 0 && image.height > 0)
  const inputBackgroundStyle = sharesCandidate ? "" : bdaPanel?.input
    ? bdaStyleID(bdaPanel.input.backStyle)
    : candidateInputBackgroundStyle(gen, document, inKeyboard,
      appState.archive.format === "bds" ? appState.layoutDocument : undefined)
  const inputStyle = resolveCandidateInputStyle(inputGeneral, resolver, width, document, inKeyboard, inputBackgroundStyle)
  const ssfLook = appState.archive.format === "ssf"
    ? new SsfLook(ssfDocumentPackage(appState.archive), theme.value === "dark" ? "dark" : "light", [], width) : undefined
  const ssfInput = ssfLook?.inputBar()
  const ssfInputSize = ssfInput && pngSize(ssfInput.bytes)
  // The inline iOS input row keeps its height even when the input code is empty.
  const inputHeight = ssfInputSize?.[1] ?? inputStyle.height * scale
  const sharedInput = sharesCandidate && inputHeight > 0
  candidateBackgroundCanvas.hidden = false
  candidateBackgroundPreview.setResolver(resolver)
  candidateBackgroundPreview.setTheme(theme.value === "dark" ? "dark" : "light")
  candidateBackgroundPreview.setTransparent(devicePreviewTransparent())
  candidateBackgroundPreview.setPanel(
    backgroundStyle,
    width,
    sharedInput ? height + inputHeight : height,
  )
  candidateBackgroundPreview.setDocument(undefined)
  const inputBackground = ssfLook
    ? { color: parseColor(ssfLook.color("ComposingView", "BG_COLOR") ?? ssfLook.color("VPA_Bar", "BG_COLOR")) }
    : inputBackgroundStyle
  showCandidateInputBar(resolver, { ...inputStyle, height: inputHeight, fullWidth: Boolean(ssfInput) }, width, inputBackground, sharedInput)
  const inputBar = appState.candidateInputBar
  if (ssfInput) void pngBitmap(ssfInput.bytes).then((image) => {
    if (!inputBar || appState.candidateInputBar !== inputBar || !image) return
    inputBar.visual = { image, source: [0, 0, image.width, image.height] }
    fitCandidateInputBar()
  })
  toolbarCanvas.style.setProperty("--toolbar-width", String(width))
  toolbarCanvas.style.setProperty("--toolbar-height", String(height))
  toolbarCanvas.style.setProperty("--candidate-input-height", String(inputHeight))
  applyCandidateGeometry(document, width)
  const toolbarDocument = IniDocument.parse(document.toString())
  toolbarDocument.set("CAND", "BACK_STYLE", "")
  toolbarPreview.setPanel("", width, height)
  toolbarPreview.setDocument(toolbarDocument)
  toolbarPreview.setMode(canvasEditable() ? "edit" : "preview")
  return { width, height, inputHeight }
}
