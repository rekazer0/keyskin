import { syncPreviewLayoutSelection } from "./sidebar-layouts"
import { appState } from "./state"
import { type TextVisual, canvasFontFamily } from "../atlas.ts"
import { setSimulatedComposition, toolbarPreview, currentDeviceValue, deviceGeometryProperties, preview, previewDevicePixelWidth, resizeKeyboardPreviews, schedulePreviewInteractionFrame, paintPreviewInteraction, applySkinState, REFERENCE_PHONE_WIDTH_SCALE, deviceFrameProperties, mobileLayoutQuery } from "./canvas-interaction"
import { simulatedOutput, skinState, candidateComposition, candidateInput, candidateInputText, candidateWords, candidateArea, toolbarStrip, deviceShell, orientation, theme, layout, hintPreviewEnabled, canvasWrap, toolbarCanvas, candidateBackgroundCanvas, candidateInputBackgroundCanvas, previewCanvas, panelStatus, previewZoomOut, previewZoomFit, previewZoomIn, previewExploded, $, skinStateControl, toggleGuides } from "./dom"
import { candidatePreview } from "../simulation.ts"
import { isConfiguredSymbolLayout, knownSkinStates, skinStateFallbackText, skinStateLabel } from "../actions.ts"
import { cachedIniDocument } from "./style-document"
import { textDocument, visualResolver } from "./document-context"
import { genConfigPath, keyboardContext, refreshToolbarPreview, legacyAnimationConfigPath, styleConfigPath, toolbarConfigPath, isToolbarPath, layoutSource } from "./config-context"
import { deviceSpec, keyboardPreviewGeometry, showsKeyboardAccessories } from "../devices.ts"
import { skinPlatform } from "./document-context"
import { loadedPreviewAnimation, loadPreviewAnimation } from "../preview-animation-loader.ts"
import { parseLegacyHint } from "../preview-hints.ts"
import { bdiPinyinListSymbols, previewItems, previewStateImpact, previewSurfaceHeight, previewContentVerticalBounds, type PreviewItem } from "../preview-items.ts"
import { IniDocument } from "../ini.ts"
import { resolvePanelConfig, DEFAULT_BDA_PANEL_WIDTH, DEFAULT_BDA_PANEL_HEIGHT } from "../keyboard.ts"
import { resolveCandidateInputTextVisual, resolveCandidateTextVisuals } from "../candidate-style.ts"
import { availableSkinStates, canvasFitWidth, previewScalePercent } from "../panel-tools.ts"
import { populateKeyInspector } from "./key-inspector"
import { bdaEditor, sogouPreview, palmPreview, xunfeiPreview } from "./format-modules"
import { refreshNativeScenes } from "./native-preview"

export function simulationLanguage(): "zh" | "en" {
  return /^en_/i.test(appState.layoutPath.split("/").pop() ?? "") ? "en" : "zh"
}

export function applyCandidateTextVisual(
  element: HTMLElement,
  visual: TextVisual | undefined,
  canvasWidth: number,
): void {
  element.style.color = visual?.color ?? ""
  element.style.fontFamily = canvasFontFamily(visual?.fontName)
  element.style.fontWeight = visual?.weight ? String(visual.weight) : ""
  element.style.fontSize = visual?.fontSize
    ? `${(visual.fontSize / canvasWidth) * 100}cqw`
    : ""
}

function renderCandidateState(): boolean {
  const language = simulationLanguage()
  if (appState.lastSimulationLanguage !== undefined && appState.lastSimulationLanguage !== language) {
    setSimulatedComposition("")
  }
  appState.lastSimulationLanguage = language
  const candidateSource = language === "en" ? simulatedOutput.value : appState.simulatedComposition
  const candidateCaret = language === "en"
    ? simulatedOutput.selectionStart ?? simulatedOutput.value.length
    : appState.simulatedComposition.length
  const state = sogouPreview?.ssfPinyinPreview(candidateSource) ?? candidatePreview(
    candidateSource,
    candidateCaret,
    language,
    skinState.value ? Number(skinState.value) : undefined,
  )
  const inputHidden = !state.input && !inputBarInKeyboard()
  if (candidateComposition.hidden === state.composing) candidateComposition.hidden = !state.composing
  if (candidateInput.hidden !== inputHidden) candidateInput.hidden = inputHidden
  if (candidateInputText.textContent !== state.input) candidateInputText.textContent = state.input
  while (candidateWords.childElementCount > state.candidates.length) candidateWords.lastElementChild!.remove()
  for (const [index, value] of state.candidates.entries()) {
    let item = candidateWords.children[index] as HTMLElement | undefined
    if (!item) {
      item = document.createElement("span")
      if (!index) applyCandidateTextVisual(item, appState.firstCandidateTextVisual, appState.candidateTextWidth)
      candidateWords.append(item)
    }
    if (item.textContent !== value) item.textContent = value
  }
  return state.composing
}

export function refreshSimulationState(): boolean {
  const composing = renderCandidateState()
  const path = genConfigPath()
  const gen = cachedIniDocument(path, layoutSource()) ?? (appState.archive?.format === "bda" ? textDocument(path) : undefined)
  const symbolPanel = isConfiguredSymbolLayout(appState.layoutPath, gen)
  // 真机（百度安卓 13.3）：[CAND] TYPE=3 的候选栏叠在面板顶部，没有候选时整条隐藏。
  const overlay = gen?.get("CAND", "TYPE")?.trim() === "3"
  deviceShell.toggleAttribute("data-candidate-overlay", overlay)
  const areaHidden = symbolPanel || (overlay && !composing)
  const toolbarHidden = symbolPanel || !toolbarStrip.dataset.path
  if (candidateArea.hidden !== areaHidden) candidateArea.hidden = areaHidden
  if (toolbarStrip.hidden !== toolbarHidden) toolbarStrip.hidden = toolbarHidden
  toolbarPreview.setPersistentOnly(composing)
  return composing
}

/**
 * Sogou and Baidu iOS reserve a row for the input code. Baidu Android uses a popup above the keyboard.
 */
export function inputBarInKeyboard(): boolean {
  if (appState.archive?.format === "ssf") return true
  const spec = deviceSpec(currentDeviceValue())
  if (spec) return spec.family === "iphone"
  return Boolean(appState.archive && skinPlatform(appState.archive) === "ios")
}

export function toolbarDevicePointWidth(): number | undefined {
  const frame = deviceSpec(currentDeviceValue())?.frame
  return frame && (orientation.value === "port" ? frame.viewportWidth : frame.viewportHeight)
}

/** 拼音栏作为键盘的一行常驻显示。 */
export function keyboardInputRowShown(): boolean {
  return !candidateArea.hidden && !candidateInput.hidden && inputBarInKeyboard()
}

export function applyDeviceKeyboardGeometry(
  panelWidth: number,
  panelHeight: number,
  candidateHeight: number,
  candidateInputHeight: number,
): void {
  deviceShell.dataset.inputBar = appState.archive?.format === "ssf" ? "sogou" : inputBarInKeyboard() ? "keyboard" : "popup"
  const spec = deviceSpec(currentDeviceValue())
  if (!spec) {
    for (const property of deviceGeometryProperties) deviceShell.style.removeProperty(property)
    fitCanvasPreview()
    return
  }
  const geometry = keyboardPreviewGeometry(
    spec,
    orientation.value,
    panelWidth,
    panelHeight,
    candidateHeight,
    candidateInputHeight,
    inputBarInKeyboard(),
  )
  const screenHeight = orientation.value === "port" ? spec.height : spec.width
  deviceShell.style.setProperty(
    `--keyboard-height-${orientation.value}`,
    `${(geometry.totalHeight / screenHeight) * 100}%`,
  )
  deviceShell.style.setProperty("--candidate-row", `${geometry.candidateHeight}fr`)
  deviceShell.style.setProperty("--candidate-top-inset-row", `${geometry.topInsetHeight}fr`)
  deviceShell.style.setProperty("--candidate-inset-row", `${geometry.candidateInsetHeight}fr`)
  deviceShell.style.setProperty("--candidate-content-row", `${geometry.candidateContentHeight}fr`)
  // The keyboard spans the screen width, so a share of it in cqw follows the device frame's scale.
  const screenWidth = orientation.value === "port" ? spec.width : spec.height
  deviceShell.style.setProperty("--candidate-input-height", `${(geometry.inputBarHeight / screenWidth) * 100}cqw`)
  deviceShell.style.setProperty("--panel-row", `${geometry.panelHeight}fr`)
  deviceShell.style.setProperty("--safe-row", `${geometry.safeBottomHeight}fr`)
}

export function devicePreviewTransparent(): boolean {
  return true
}

/** A built-in text look with the skin's own fields laid over it. */
function merged(base: TextVisual | undefined, own: TextVisual | undefined): TextVisual | undefined {
  return base || own ? { ...base, ...own } : undefined
}

// SkinArchive preserves byte-array identity for unchanged files, even after unrelated edits.
const previewAnimations = new WeakMap<Uint8Array, ReturnType<typeof import("../bda-decode.ts").decodeBdaAnimation>>()

export function refreshPreview(): void {
  syncPreviewPixelWidth()
  requestAnimationFrame(() => canvasWrap.dispatchEvent(new Event("canvas-layer-refresh")))
  if (!appState.archive) return
  if (appState.archive?.format === "ssf") sogouPreview?.rebuildSsfPreview()
  syncPreviewLayoutSelection()
  const currentArchive = appState.archive
  const composing = refreshSimulationState()
  if (currentArchive?.format === "sxi" && palmPreview?.refreshPalmPreview()) return
  if (xunfeiPreview?.refreshXunfeiPreview()) return
  const resolver = visualResolver()
  const context = keyboardContext()
  const toolbarSize = resolver ? refreshToolbarPreview(composing, resolver) : undefined
  preview.setResolver(resolver)
  const animationPath = appState.archive.format === "bda"
    ? bdaEditor!.bdaConfigPath(appState.archive, theme.value, orientation.value, "animation")
    : undefined
  const animationBytes = animationPath && appState.archive.getBytes(animationPath)
  let animation = animationBytes ? previewAnimations.get(animationBytes) : undefined
  if (animationBytes && !animation) {
    animation = bdaEditor!.decodeBdaAnimation(animationBytes)
    previewAnimations.set(animationBytes, animation)
  }
  if (preview.animation !== animation) preview.setAnimation(animation)
  const layouts = layoutSource()
  const legacyAnimationPath = legacyAnimationConfigPath()
  const legacyActions = appState.archive.format !== "bda" && legacyAnimationPath
    && layouts?.isText(styleConfigPath()) && layouts.isText(legacyAnimationPath)
    ? { styles: layouts.readIni(styleConfigPath()), animations: layouts.readIni(legacyAnimationPath) }
    : undefined
  // 面板的显示动画（SHOW_ANIM）在面板出现时自己播，按键的按下动画只在按下时播。
  const previewAnim = legacyActions ? loadedPreviewAnimation() : undefined
  if (legacyActions && !previewAnim) {
    void loadPreviewAnimation().then(() => {
      if (appState.archive === currentArchive) refreshPreview()
    })
  }
  const legacyAnimation = legacyActions && previewAnim
    ? previewAnim.parseLegacyAnimation(legacyActions.styles, legacyActions.animations)
    : undefined
  const legacyShowAnimation = legacyActions && previewAnim
    ? previewAnim.parseLegacyAnimation(legacyActions.styles, legacyActions.animations, "SHOW_ANIM")
    : undefined
  const clipFolder = legacyAnimationPath?.slice(0, legacyAnimationPath.lastIndexOf("/") + 1) ?? ""
  preview.legacyClipResolver = legacyAnimationPath
    ? (file) => layouts?.getBytes(`${clipFolder}${file}`) ?? layouts?.getBytes(`${theme.value}/skin/res/${file}`)
    : undefined
  preview.setLegacyAnimation(legacyAnimation)
  preview.setLegacyShowAnimation(legacyShowAnimation)
  toolbarPreview.setLegacyAnimation(legacyAnimation)
  const hintBase = `${theme.value}/skin/${orientation.value}/`
  const hintPath = (name: string) => `${hintBase}${name}`
  const bdaInfo = bdaEditor?.currentBdaAppearance()
  const bdaHintPanel = bdaInfo?.appearance.panels.get(layout.value.replace(/\.ini$/i, ""))
  const hasBdaHints = Boolean(bdaHintPanel?.hints.size)
  const hintSource = currentArchive.format === "bda" ? appState.bdaBase : layouts
  const hintDocument = (name: string) => {
    if (currentArchive.format === "bda" && !hasBdaHints) return
    const path = currentArchive.format === "bda" ? bdaEditor!.bdaBasePath(hintPath(name)) : hintPath(name)
    if (!hintSource?.isText(path)) return
    const document = IniDocument.parse(hintSource.getText(path))
    return bdaInfo ? bdaEditor!.bdaLayoutDocument(document, bdaInfo.appearance, layout.value) : document
  }
  // 每个面板用 [HINT] LAYOUT_NAME 指定一个 pop（未写时取 gen.ini），pop 内同时含普通气泡与长按 [BAR]。
  const hintName = (appState.layoutDocument?.get("HINT", "LAYOUT_NAME") ?? context?.gen?.get("HINT", "LAYOUT_NAME"))?.trim()
  const namedHint = hintName ? hintDocument(`${hintName.replace(/\.pop$/i, "")}.pop`) : undefined
  const shortHint = namedHint ?? hintDocument("hint1.pop") ?? hintDocument("hint.pop")
  const longHint = namedHint ?? hintDocument("hint2.pop") ?? shortHint
  preview.setLegacyHints(
    hintPreviewEnabled.checked ? parseLegacyHint(shortHint) : undefined,
    hintPreviewEnabled.checked ? parseLegacyHint(longHint) : undefined,
    hintPreviewEnabled.checked && currentArchive.format === "bda" && hasBdaHints,
  )
  const bdaGenPath = appState.archive.format === "bda" ? bdaEditor!.bdaBasePath(genConfigPath()) : ""
  const bdaGen = bdaGenPath && appState.bdaBase?.isText(bdaGenPath)
    ? IniDocument.parse(appState.bdaBase.getText(bdaGenPath))
    : undefined
  preview.setOffsets(context?.gen ?? bdaGen)
  const defaults = context?.gen ?? bdaGen
  const symbols = currentArchive.format === "bdi" && appState.layoutDocument
    && bdiPinyinListSymbols(appState.layoutPath, appState.layoutDocument, defaults)
  const previewDefaults = symbols ? IniDocument.parse(defaults?.toString() ?? "") : defaults
  if (symbols && previewDefaults) {
    if (!previewDefaults.hasSection("LIST")) previewDefaults.appendSection("LIST", [])
    previewDefaults.set("LIST", "NAMES", symbols)
  }
  preview.setDefaults(previewDefaults)
  preview.setTheme(theme.value === "dark" ? "dark" : "light")
  preview.setTransparent(devicePreviewTransparent())
  if (context && appState.layoutDocument && resolver) {
    const symbolPanel = candidateArea.hidden
    const candidatePath = toolbarConfigPath()
    const candidateLayout = candidatePath && layouts?.isText(candidatePath)
      ? IniDocument.parse(layouts.getText(candidatePath))
      : undefined
    const config = resolvePanelConfig(
      appState.layoutDocument,
      context.gen,
      context.styles,
    )
    const skinFont = appState.archive.format === "ssf"
    const native = sogouPreview?.nativeCandidateText(config.width)
    const builtIn = resolveCandidateTextVisuals(candidateLayout, context.gen, resolver, skinFont)
    const inputVisual = merged(resolveCandidateInputTextVisual(context.gen, resolver, candidateLayout, inputBarInKeyboard(), skinFont), native?.input)
    const candidateVisual = merged(builtIn.normal, native?.words)
    const firstCandidateVisual = native?.first ? merged(builtIn.first ?? builtIn.normal, native.first) : builtIn.first
    appState.firstCandidateTextVisual = firstCandidateVisual
    appState.candidateTextWidth = config.width
    applyCandidateTextVisual(candidateInput, inputVisual, appState.candidateTextWidth)
    applyCandidateTextVisual(
      candidateWords,
      candidateVisual ?? { color: "#ffffff" },
      appState.candidateTextWidth,
    )
    const firstCandidate = candidateWords.firstElementChild as HTMLElement | null
    if (firstCandidate) {
      applyCandidateTextVisual(firstCandidate, appState.firstCandidateTextVisual, appState.candidateTextWidth)
    }
    preview.setPanel(
      config.styleID,
      config.width,
      config.height,
      appState.layoutDocument.get("PANEL", "ANIM_STYLE") ?? context.gen.get("PANEL", "ANIM_STYLE") ?? "",
    )
    const candidateInputHeight = symbolPanel ? 0 : (toolbarSize?.inputHeight ?? 0)
    const barHeight = symbolPanel ? 0 : (toolbarSize?.height ?? 0)
    const inputInset = skinFont ? candidateInputHeight : 0
    const surfaceHeight = updatePanelTools(config.width, config.height, deviceShell.hasAttribute("data-candidate-overlay") ? 0 : barHeight + inputInset)
    const candidateHeight = overlaidCandidateHeight(barHeight, surfaceHeight)
    appState.activeKeyboardGeometry = {
      panelWidth: config.width,
      panelHeight: surfaceHeight,
      candidateHeight,
      candidateInputHeight,
    }
    applyDeviceKeyboardGeometry(
      config.width,
      surfaceHeight,
      candidateHeight,
      candidateInputHeight,
    )
  } else if (bdaGen && appState.layoutDocument) {
    const generalSize = bdaGen.get("PANEL", "SIZE")?.split(",").map(Number)
    const layoutSize = appState.layoutDocument.get("PANEL", "SIZE")?.split(",").map(Number)
    const generalPanelWidth = generalSize?.[0] || DEFAULT_BDA_PANEL_WIDTH
    const panelWidth = layoutSize?.[0] || generalPanelWidth
    const panelHeight = layoutSize?.[1] || generalSize?.[1] || DEFAULT_BDA_PANEL_HEIGHT
    const candidateDocument = toolbarConfigPath() ? textDocument(toolbarConfigPath()!) : undefined
    const panel = bdaEditor?.currentBdaAppearance()?.appearance.panels.get(layout.value.replace(/\.ini$/i, ""))
    const inputVisual = panel?.input?.textStyle
      ? resolver?.resolveText(bdaEditor!.bdaStyleID(panel.input.textStyle), false)
      : resolver && resolveCandidateInputTextVisual(bdaGen, resolver, candidateDocument, inputBarInKeyboard())
    const { normal: candidateVisual, first: firstVisual } = resolver
      ? resolveCandidateTextVisuals(candidateDocument, bdaGen, resolver)
      : { normal: undefined, first: undefined }
    appState.candidateTextWidth = panelWidth
    appState.firstCandidateTextVisual = firstVisual
    applyCandidateTextVisual(candidateInput, inputVisual, appState.candidateTextWidth)
    applyCandidateTextVisual(
      candidateWords,
      candidateVisual ?? { color: "#ffffff" },
      appState.candidateTextWidth,
    )
    const firstCandidate = candidateWords.firstElementChild as HTMLElement | null
    if (firstCandidate) applyCandidateTextVisual(firstCandidate, firstVisual, appState.candidateTextWidth)
    preview.setPanel(
      bdaEditor!.bdaStyleID(panel?.wholeBackStyle ?? panel?.backStyle),
      panelWidth,
      panelHeight,
    )
    const bdaSymbolPanel = candidateArea.hidden
    const candidateHeight = bdaSymbolPanel ? 0 : (toolbarSize?.height ?? 0)
    const candidateInputHeight = bdaSymbolPanel ? 0 : (toolbarSize?.inputHeight ?? 0)
    const surfaceHeight = updatePanelTools(panelWidth, panelHeight, candidateHeight)
    appState.activeKeyboardGeometry = {
      panelWidth,
      panelHeight: surfaceHeight,
      candidateHeight,
      candidateInputHeight,
    }
    applyDeviceKeyboardGeometry(
      panelWidth,
      surfaceHeight,
      candidateHeight,
      candidateInputHeight,
    )
  } else {
    appState.activeKeyboardGeometry = undefined
    for (const property of deviceGeometryProperties) deviceShell.style.removeProperty(property)
  }
  preview.setDocument(appState.layoutDocument)
  refreshNativeScenes()
}

export function refreshSimulationPreview(): void {
  const wasComposing = !candidateComposition.hidden
  const wasHidden = candidateArea.hidden
  const composing = refreshSimulationState()
  const archive = appState.archive
  if (archive?.format === "ssf") void preview.draw()
  const geometry = appState.activeKeyboardGeometry
  // Letters within the same composition only change text. The input ResizeObserver fits its bar.
  if (!archive || !geometry || (wasComposing === composing && wasHidden === candidateArea.hidden)) return
  // Palm only changes the visible icons. Other formats can change bar height on composition boundaries.
  const resolver = archive.format === "sxi" ? undefined : visualResolver()
  if (!resolver) return
  const toolbarSize = refreshToolbarPreview(composing, resolver)
  const candidateHeight = candidateArea.hidden ? 0
    : overlaidCandidateHeight(toolbarSize?.height ?? geometry.candidateHeight, geometry.panelHeight)
  const candidateInputHeight = candidateArea.hidden ? 0 : (toolbarSize?.inputHeight ?? geometry.candidateInputHeight)
  if (candidateHeight !== geometry.candidateHeight || candidateInputHeight !== geometry.candidateInputHeight) {
    geometry.candidateHeight = candidateHeight
    geometry.candidateInputHeight = candidateInputHeight
    applyDeviceKeyboardGeometry(geometry.panelWidth, geometry.panelHeight, candidateHeight, candidateInputHeight)
    updateCanvasCandidateGeometry(candidateHeight + (archive.format === "ssf" ? candidateInputHeight : 0))
  }
  if (archive.format === "bdi") refreshNativeScenes()
}

// 每次切换布局都会把全部布局文件重新解析（BDA 还要按当前布局逐个合成）来统计皮肤状态；内容不变时复用结果。
function currentSkinStates(): number[] {
  const key = [appState.archive, appState.archive?.revision, appState.bdaBase, appState.bdaBase?.revision, theme.value, orientation.value]
  if (!appState.cachedSkinStates?.key.every((value, index) => value === key[index])) appState.cachedSkinStates = { key, byLayout: new Map() }
  let states = appState.cachedSkinStates.byLayout.get(layout.value)
  if (!states) appState.cachedSkinStates.byLayout.set(layout.value, states = availableSkinStates(...skinStateDocuments()))
  return [...states]
}

function skinStateDocuments(): IniDocument[] {
  const layouts = layoutSource()
  if (!appState.archive || !layouts) return []
  const prefix = `${theme.value}/skin/${orientation.value}/`
  const paths = appState.archive.format === "bda"
    ? bdaEditor!.bdaAvailableLayoutPaths()
    : layouts.names().filter((path) => path.startsWith(prefix) && path.endsWith(".ini") && layouts.isText(path))
  return paths.flatMap((path) => {
    const document = textDocument(path)
    return document ? [document] : []
  })
}

export function measureCanvasWrapInnerSize(): { width: number; height: number } {
  const canvasStyle = getComputedStyle(canvasWrap)
  // offsetWidth/Height ignore scrollbars: a panned shell that overflows briefly
  // shows scrollbars, and fitting to clientWidth would shrink then regrow the keyboard.
  return {
    width: canvasWrap.offsetWidth - parseFloat(canvasStyle.borderLeftWidth) - parseFloat(canvasStyle.borderRightWidth) -
      parseFloat(canvasStyle.paddingLeft) - parseFloat(canvasStyle.paddingRight),
    height: canvasWrap.offsetHeight - parseFloat(canvasStyle.borderTopWidth) - parseFloat(canvasStyle.borderBottomWidth) -
      parseFloat(canvasStyle.paddingTop) - parseFloat(canvasStyle.paddingBottom),
  }
}

export function fitCanvasPreview(): void {
  if (!appState.canvasLogicalSize) return
  const { width: logicalWidth, height: logicalHeight } = appState.canvasLogicalSize
  let width = logicalWidth
  if (appState.previewFit) {
    const available = appState.canvasWrapInnerSize ?? measureCanvasWrapInnerSize()
    const fitRatio = mobileLayoutQuery.matches ? 1 : 0.8
    width = canvasFitWidth(available.width * fitRatio, available.height * fitRatio, logicalWidth, logicalHeight)
    if (!width) return
  }
  const renderedWidth = width * (layerViewport?.zoom ?? appState.previewZoom)
  const scale = renderedWidth / appState.canvasLogicalSize.width
  const panelViewportHeight = Math.round(appState.canvasLogicalSize.panelHeight * scale)
  deviceShell.style.setProperty("--canvas-fit-width", `${renderedWidth}px`)
  deviceShell.style.setProperty("--panel-viewport-height", `${panelViewportHeight}px`)
  const toolbarHeight = Number(toolbarCanvas.style.getPropertyValue("--toolbar-height") || "0")
  const toolbarWidth = Number(toolbarCanvas.style.getPropertyValue("--toolbar-width") || "0")
  if (toolbarWidth > 0 && toolbarHeight > 0) {
    deviceShell.style.setProperty("--toolbar-viewport-height", `${Math.round(toolbarHeight * scale)}px`)
    const inputHeight = Number(toolbarCanvas.style.getPropertyValue("--candidate-input-height") || "0")
    // A device frame sizes the input code bar in applyDeviceKeyboardGeometry.
    if (currentDeviceValue() === "canvas") {
      deviceShell.style.setProperty("--candidate-input-height", `${Math.round(inputHeight * scale)}px`)
    }
    const candidateHeight = toolbarHeight + (appState.archive?.format === "ssf" ? inputHeight : 0)
    deviceShell.style.setProperty("--candidate-viewport-height", `${Math.round(candidateHeight * scale)}px`)
  }
  if (currentDeviceValue() === "canvas") updateCanvasPanelStatus(renderedWidth)
  requestAnimationFrame(resizeKeyboardPreviews)
}

/** 状态栏右侧：面板尺寸 · 预览缩放（含义写在 #panel-status 的 title 上，这里只放数字）。 */
function panelStatusText(width: number, height: number, scale: number): string {
  return `${Math.round(width)} × ${Math.round(height)} · ${Math.round(scale)}%`
}

function updateCanvasPanelStatus(renderedWidth: number): void {
  if (!appState.canvasLogicalSize) return
  panelStatus.textContent = panelStatusText(appState.canvasLogicalSize.width, appState.canvasLogicalSize.layoutPanelHeight, renderedWidth / appState.canvasLogicalSize.width * 100)
}

let layerViewport: { x: number; y: number; zoom: number; update: () => void } | undefined

export function beginLayerViewport(update: () => void): () => void {
  const wasLocked = appState.previewPanLocked
  setPreviewPanLocked(false)
  const { previewPanX: x, previewPanY: y, previewZoom: zoom } = appState
  // Keep the live keyboard in its original viewport so gestures only move the plates.
  const saved = layerViewport = { x, y, zoom, update }
  return () => {
    setPreviewPanLocked(wasLocked)
    layerViewport = undefined
    Object.assign(appState, { previewPanX: saved.x, previewPanY: saved.y, previewZoom: saved.zoom })
    syncPreviewZoomButtons()
  }
}

function paintDeviceViewport(x: number, y: number, zoom: number): void {
  deviceShell.style.transform = `translate(${x}px, ${y}px) scale(${currentDeviceValue() === "canvas" ? 1 : zoom})`
}

export function setPreviewPan(x: number, y: number): void {
  appState.previewPanX = x
  appState.previewPanY = y
  if (layerViewport) layerViewport.update()
  else paintDeviceViewport(x, y, appState.previewZoom)
}

export function schedulePreviewPan(x: number, y: number): void {
  appState.pendingPreviewPan = { x, y }
  schedulePreviewInteractionFrame()
}

export function flushPreviewPan(): void {
  paintPreviewInteraction()
}

function syncPreviewZoomButtons(): void {
  previewZoomOut.disabled = appState.previewZoom <= 0.4
  previewZoomIn.disabled = appState.previewZoom >= 3
}

const clampPreviewZoom = (zoom: number) => Math.min(3, Math.max(0.4, zoom))
type Point = { x: number; y: number }

export function schedulePreviewGesture(factor: number, from: Point, to = from, ignoreLock = false): void {
  const pending = appState.pendingPreviewGesture ?? { zoom: appState.previewZoom, x: 0, y: 0, ignoreLock: false }
  const zoom = clampPreviewZoom(pending.zoom * factor)
  const ratio = zoom / pending.zoom
  if (ratio === 1 && from.x === to.x && from.y === to.y) return
  // Compose the client-space transforms in input order, including moving pinch centers.
  pending.x = to.x + (pending.x - from.x) * ratio
  pending.y = to.y + (pending.y - from.y) * ratio
  pending.zoom = zoom
  pending.ignoreLock ||= ignoreLock
  appState.pendingPreviewGesture = pending
  schedulePreviewInteractionFrame()
}

export function paintPreviewGesture(): void {
  const gesture = appState.pendingPreviewGesture
  appState.pendingPreviewGesture = undefined
  if (!gesture || appState.previewPanLocked && !gesture.ignoreLock || appState.layoutOverview || deviceShell.hidden || canvasWrap.classList.contains("empty")) return
  const { previewZoom, previewPanX, previewPanY } = appState
  const ratio = gesture.zoom / previewZoom
  if (ratio === 1) {
    if (gesture.x || gesture.y) setPreviewPan(previewPanX + gesture.x, previewPanY + gesture.y)
    return
  }
  const viewport = layerViewport ? previewExploded : deviceShell
  const before = viewport.getBoundingClientRect()
  const x = before.left + before.width / 2
  const y = before.top + before.height / 2
  appState.previewZoom = gesture.zoom
  syncPreviewZoomButtons()
  if (layerViewport) {
    setPreviewPan((x + previewPanX) * ratio + gesture.x - x, (y + previewPanY) * ratio + gesture.y - y)
    return
  }
  if (currentDeviceValue() === "canvas") {
    fitCanvasPreview()
    const after = viewport.getBoundingClientRect()
    setPreviewPan(previewPanX + x * ratio + gesture.x - after.left - after.width / 2,
      previewPanY + y * ratio + gesture.y - after.top - after.height / 2)
  } else {
    // The phone scales around its center without changing its CSS layout or bitmap dimensions.
    setPreviewPan(previewPanX + x * (ratio - 1) + gesture.x, previewPanY + y * (ratio - 1) + gesture.y)
    syncDeviceZoomStatus()
  }
}

function syncDeviceZoomStatus(): void {
  if (!appState.canvasLogicalSize) return
  requestAnimationFrame(() => {
    const size = appState.canvasLogicalSize
    if (!size || currentDeviceValue() === "canvas") return
    const bounds = previewCanvas.getBoundingClientRect()
    panelStatus.textContent = panelStatusText(size.width, size.layoutPanelHeight, previewScalePercent(bounds.width, bounds.height, size.width, size.panelHeight))
  })
}

export function applyPreviewZoom(value: number): void {
  appState.pendingPreviewGesture = undefined
  appState.previewZoom = clampPreviewZoom(Math.round(value * 1000) / 1000)
  syncPreviewZoomButtons()
  if (layerViewport) layerViewport.update()
  else if (currentDeviceValue() === "canvas") fitCanvasPreview()
  else {
    setPreviewPan(appState.previewPanX, appState.previewPanY)
    syncDeviceZoomStatus()
    requestAnimationFrame(resizeKeyboardPreviews)
  }
}

export function resetPreviewViewport(fit = false): void {
  if (!layerViewport) appState.previewFit = fit
  finishPreviewPan()
  setPreviewPan(0, 0)
  applyPreviewZoom(1)
  canvasWrap.scrollTo(0, 0)
}

export function scheduleFitCanvasPreview(): void {
  if (appState.canvasFitFrozen) return
  clearTimeout(appState.fitCanvasDebounce)
  appState.fitCanvasDebounce = setTimeout(() => {
    if (currentDeviceValue() === "canvas") fitCanvasPreview()
  }, 50)
}

export function setPreviewPanLocked(locked: boolean): void {
  appState.pendingPreviewGesture = undefined
  appState.previewPanLocked = locked
  previewZoomFit.ariaPressed = String(locked)
  previewZoomFit.ariaLabel = locked ? "适配窗口，画布已锁定，双击解锁" : "适配窗口，双击锁定画布"
  previewZoomFit.title = locked ? "画布已锁定（双击解锁）" : "适配窗口（双击锁定画布）"
  finishPreviewPan()
}

export function finishPreviewPan(): void {
  const pointerId = (appState.previewPanStart ?? appState.previewPanCandidate)?.pointerId
  flushPreviewPan()
  appState.previewPanCandidate = undefined
  appState.previewPanStart = undefined
  appState.previewPanGeometry = undefined
  preview.setPointerInteractionLocked(false)
  toolbarPreview.setPointerInteractionLocked(false)
  canvasWrap.classList.remove("preview-pan-ready", "preview-panning")
  if (pointerId !== undefined && canvasWrap.hasPointerCapture(pointerId)) canvasWrap.releasePointerCapture(pointerId)
}

/** A bar laid over the panel takes no keyboard row; it covers its own share of the panel's top. */
function overlaidCandidateHeight(barHeight: number, panelHeight: number): number {
  if (!deviceShell.hasAttribute("data-candidate-overlay")) return barHeight
  candidateArea.style.setProperty("--candidate-overlay-height", `${barHeight / panelHeight * 100}%`)
  return 0
}

function updateCanvasCandidateGeometry(candidateHeight: number): void {
  if (!appState.canvasLogicalSize) return
  appState.canvasLogicalSize.height = appState.canvasLogicalSize.panelHeight + candidateHeight
  fitCanvasPreview()
}

/** `native` is a Palm board's own key list and the keyboard states its keys swap for. */
export function updatePanelTools(
  width: number,
  height: number,
  candidateHeight = 0,
  native?: { items: PreviewItem[]; states: number[] },
): number {
  const items = native?.items ?? (appState.layoutDocument ? previewItems(appState.layoutDocument, width, height) : [])
  const surfaceHeight = previewSurfaceHeight(items, height)
  const content = previewContentVerticalBounds(items, width, surfaceHeight)
  deviceShell.style.setProperty("--canvas-width", `${width}px`)
  deviceShell.style.setProperty("--canvas-ratio-width", String(width))
  deviceShell.style.setProperty("--panel-visible-height", String(content.height))
  deviceShell.style.removeProperty("--panel-crop-offset")
  appState.canvasLogicalSize = {
    width,
    height: surfaceHeight + candidateHeight,
    panelHeight: surfaceHeight,
    layoutPanelHeight: height,
    panelVisibleHeight: content.height,
  }
  fitCanvasPreview()
  const states = native ? [...new Set([...knownSkinStates, ...native.states])].sort((a, b) => a - b) : currentSkinStates()
  const selected = skinState.value
  const selectedState = selected ? Number(selected) : undefined
  if (selectedState !== undefined && selectedState <= 122 && !states.includes(selectedState)) {
    states.push(selectedState)
    states.sort((a, b) => a - b)
  }
  const inputActions = document.createElement("optgroup")
  inputActions.label = "输入场景"
  const otherStates: HTMLOptionElement[] = []
  for (const state of states) {
    const action = skinStateFallbackText(state)
    if (action && previewStateImpact(appState.layoutDocument, state).resolved) {
      inputActions.append(new Option(`${action}（S${state}）`, String(state)))
    } else {
      otherStates.push(new Option(skinStateLabel(state), String(state)))
    }
  }
  skinState.replaceChildren(new Option("默认", ""), ...(inputActions.children.length ? [inputActions] : []), ...otherStates)
  skinStateControl.hidden = states.length === 0
  applySkinState(selectedState !== undefined && states.includes(selectedState) ? selectedState : undefined)
  requestAnimationFrame(() => {
    if (currentDeviceValue() === "canvas") return
    const bounds = ($("#preview") as HTMLCanvasElement).getBoundingClientRect()
    panelStatus.textContent = panelStatusText(width, height, previewScalePercent(bounds.width, bounds.height, width, surfaceHeight))
  })
  return surfaceHeight
}

let adbPreviewScreen: readonly [number, number] | undefined

function syncPreviewPixelWidth(): void {
  const simulatedWidth = previewDevicePixelWidth()
  toolbarPreview.devicePixelWidth = simulatedWidth
  const targetWidth = appState.archive?.format === "bds" && adbPreviewScreen?.[orientation.value === "land" ? 1 : 0]
  preview.devicePixelWidth = simulatedWidth ?? (targetWidth || undefined)
}

export function setAdbPreviewScreen(size?: readonly [number, number]): void {
  adbPreviewScreen = size
  const previousWidth = preview.devicePixelWidth
  syncPreviewPixelWidth()
  if (preview.devicePixelWidth === previousWidth) return
  preview.draw()
  canvasWrap.dispatchEvent(new Event("canvas-layer-refresh"))
}

export function updateDevicePreview(): void {
  setPreviewPan(0, 0)
  const deviceValue = currentDeviceValue()
  deviceShell.dataset.device = deviceValue
  deviceShell.dataset.orientation = orientation.value
  deviceShell.dataset.theme = theme.value
  deviceShell.classList.toggle("canvas-only", deviceValue === "canvas")
  const spec = deviceSpec(deviceValue)
  syncPreviewPixelWidth()
  toolbarPreview.setDevicePointWidth(toolbarDevicePointWidth())
  const referenceFrame = spec?.family === "iphone" && orientation.value === "port"
  deviceShell.dataset.referenceFrame = String(referenceFrame)
  deviceShell.dataset.accessories = showsKeyboardAccessories(spec, orientation.value)
    ? "visible"
    : "hidden"
  if (spec) {
    deviceShell.dataset.family = spec.family
    const portrait = orientation.value === "port"
    const frame = spec.frame
    deviceShell.style.aspectRatio = portrait
      ? `${referenceFrame ? spec.width * REFERENCE_PHONE_WIDTH_SCALE : frame?.width ?? spec.width} / ${referenceFrame ? spec.height : frame?.height ?? spec.height}`
      : `${frame?.height ?? spec.height} / ${frame?.width ?? spec.width}`
    for (const property of deviceFrameProperties) deviceShell.style.removeProperty(property)
    if (frame) {
      const insetX = (frame.width - frame.screenWidth) / 2
      const insetY = (frame.height - frame.screenHeight) / 2
      const screenRadius = frame.width * 0.26 - insetX
      deviceShell.style.setProperty("--device-screen-inset-x", `${(portrait ? insetX / frame.width : insetY / frame.height) * 100}%`)
      deviceShell.style.setProperty("--device-screen-inset-y", `${(portrait ? insetY / frame.height : insetX / frame.width) * 100}%`)
      deviceShell.style.setProperty("--device-screen-radius", portrait
        ? `${screenRadius / frame.screenWidth * 100}% / ${screenRadius / frame.screenHeight * 100}%`
        : `${screenRadius / frame.screenHeight * 100}% / ${screenRadius / frame.screenWidth * 100}%`)
      const bodyRadius = frame.width * 0.26
      deviceShell.style.setProperty("--device-body-radius", portrait
        ? `${bodyRadius / frame.width * 100}% / ${bodyRadius / frame.height * 100}%`
        : `${bodyRadius / frame.height * 100}% / ${bodyRadius / frame.width * 100}%`)
      deviceShell.style.setProperty("--device-island-width", `${(portrait ? 126 / frame.viewportWidth : 37 / frame.viewportHeight) * 100}%`)
      deviceShell.style.setProperty("--device-island-height", `${(portrait ? 37 / frame.viewportHeight : 126 / frame.viewportWidth) * 100}%`)
      deviceShell.style.setProperty("--device-island-offset", `${11 / frame.viewportHeight * 100}%`)
    }
  } else {
    delete deviceShell.dataset.family
    deviceShell.style.removeProperty("aspect-ratio")
    for (const property of deviceGeometryProperties) deviceShell.style.removeProperty(property)
    for (const property of deviceFrameProperties) deviceShell.style.removeProperty(property)
  }
  preview.setTransparent(devicePreviewTransparent())
  if (layerViewport) {
    layerViewport.x = layerViewport.y = 0
    paintDeviceViewport(0, 0, layerViewport.zoom)
    if (deviceValue === "canvas") fitCanvasPreview()
    else requestAnimationFrame(resizeKeyboardPreviews)
  } else applyPreviewZoom(appState.previewZoom)
  // Device switches change whether the canvas is the panel surface, which
  // decides if the gesture hot zones can line up.
  populateKeyInspector()
}

export function setGuidesVisible(enabled: boolean): void {
  appState.guidesVisible = enabled
  ;($("#settings-layout-guides") as HTMLInputElement).checked = enabled
  toggleGuides.setAttribute("aria-pressed", String(appState.guidesVisible))
  preview.setGuides(appState.guidesVisible)
  toolbarPreview.setGuides(appState.guidesVisible)
}

export function syncCandidateSelection(): void {
  const selected = appState.selectedCandidate && (appState.selectedPath === appState.layoutPath || appState.selectedPath === toolbarStrip.dataset.path)
    || appState.archive?.format !== "bda" && isToolbarPath(appState.selectedPath) && !appState.selectedToolbarSections.length
  const whole = Boolean(selected && appState.selectedCandidate !== "parts" && appState.selectedCandidate !== "input")
  toolbarPreview.setSelected(appState.selectedToolbarSections, whole)
  const inputSelected = Boolean(selected && appState.selectedCandidate === "input")
  candidateArea.classList.toggle("candidate-selected", whole)
  candidateArea.setAttribute("aria-selected", String(whole))
  candidateInput.setAttribute("aria-selected", String(inputSelected))
}

/** The keyboard as drawn on the canvas at canvas resolution: the candidate bar layers (which overlap) over the panel; transparent unless a background is given. */
export function keyboardSnapshot(background?: string): HTMLCanvasElement | undefined {
  if (!previewCanvas.width || !previewCanvas.height) return
  const bars = [
    !candidateBackgroundCanvas.hidden ? candidateBackgroundCanvas : undefined,
    !toolbarCanvas.hidden && !toolbarStrip.hidden ? toolbarCanvas : undefined,
  ].filter((canvas): canvas is HTMLCanvasElement => Boolean(!candidateArea.hidden && canvas?.width && canvas.height))
  const width = Math.max(previewCanvas.width, ...bars.map((canvas) => canvas.width))
  // iOS 的拼音栏常驻在候选栏上方，截图要带上这一行；它的画布按皮肤单位画，换算到截图的像素。
  const input = keyboardInputRowShown() ? appState.candidateInputBar : undefined
  const inputHeight = input ? Math.round(input.metrics.height * width / input.candidateWidth) : 0
  const barHeight = inputHeight + Math.max(0, ...bars.map((canvas) => canvas.height))
  const snapshot = document.createElement("canvas")
  snapshot.width = width
  snapshot.height = barHeight + previewCanvas.height
  const context = snapshot.getContext("2d")
  if (!context) return
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, snapshot.width, snapshot.height)
  }
  if (inputHeight && !candidateInputBackgroundCanvas.hidden) context.drawImage(candidateInputBackgroundCanvas, 0, 0, width, inputHeight)
  for (const canvas of bars) context.drawImage(canvas, 0, inputHeight)
  context.drawImage(previewCanvas, 0, barHeight)
  return snapshot
}
