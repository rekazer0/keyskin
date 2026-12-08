import { inputBarMetrics } from "../candidate-style.ts"
import { PalmBoard, type PalmOrientation, type PalmTheme } from "../palm/palm-board.ts"
import { palmBoardScene, palmCandidateScene, palmHint } from "../palm/palm-scene.ts"
import type { PalmStyles } from "../palm/palm-styles.ts"
import { PalmMotion } from "../palm/palm-motion.ts"
import type { Json } from "../palm/sxi-ini.ts"
import { visualResolver } from "./document-context"
import { candidateBackgroundPreview, preview, toolbarPreview } from "./canvas-interaction"
import { applyCandidateSpacing, hideCandidateInputBar, showCandidateInputBar, toolbarConfigPath } from "./config-context"
import { candidateArea, candidateBackgroundCanvas, candidateInput, candidateWords, hintPreviewEnabled, theme as themeInput, toolbarCanvas, toolbarStrip } from "./dom"
import { canvasEditable } from "./edit-history"
import { applyCandidateTextVisual, applyDeviceKeyboardGeometry, devicePreviewTransparent, inputBarInKeyboard, updatePanelTools } from "./preview-render"
import { isSxiBoardAddress, palmSkin, sxiPointer } from "./sxi-documents"
import { appState } from "./state"
import { setCandidateScenes, type CandidateText } from "./candidate-scenes"

/** The Palm board the open document shows, read from its skin.json as it is now. */
function palmBoard(): PalmBoard | undefined {
  const archive = appState.archive
  if (!archive || !isSxiBoardAddress(appState.layoutPath)) return
  const [theme, layoutKey, , type] = sxiPointer(appState.layoutPath) as [PalmTheme, string, string, string]
  return new PalmBoard(palmSkin(archive), theme, layoutKey.replace(/_layout$/, "") as PalmOrientation, type)
}

function styleID(value: Json): string {
  return value === undefined || value === null ? "" : String(value)
}

/** Press and show animations and hint bubbles, from the theme's `ss_1` / `ss_2` and the board's `h`. */
/** Palm presses and bubbles come from skin.json itself (palm-motion.ts, `h`), not the shared Baidu engine. */
function palmHints(board: PalmBoard): void {
  preview.setAnimation(undefined)
  preview.setLegacyAnimation(undefined)
  toolbarPreview.setLegacyAnimation(undefined)
  const hint = board.hint && hintPreviewEnabled.checked ? palmHint(board.hint) : undefined
  preview.setLegacyHints(hint, hint, false)
}

/** Candidate words, first candidate and input code as Baidu's engine looks them up; Palm draws them in the user's font. */
function palmCandidateText(board: PalmBoard, styles: PalmStyles, inKeyboard: boolean): CandidateText {
  const ids = board.candidateTextStyles
  const text = (id: Json) => {
    const visual = styles.resolveText(styleID(id), false)
    return visual && { ...visual, fontName: undefined }
  }
  const input = text(ids.input)
  const size = inKeyboard ? text(ids.inputSize) : undefined
  return { words: text(ids.words), first: text(ids.first), input: input && { ...input, fontSize: size?.fontSize ?? input.fontSize } }
}

/** The toolbar strip and its backdrop for `board`; returns their size, or none on a symbol board. */
function palmCandidateBar(board: PalmBoard, styles: PalmStyles, text: CandidateText, inKeyboard: boolean): { height: number; inputHeight: number } | undefined {
  const size = board.candidateSize
  if (candidateArea.hidden || !size) {
    delete toolbarStrip.dataset.path
    toolbarStrip.hidden = true
    candidateBackgroundCanvas.hidden = true
    hideCandidateInputBar()
    return
  }
  const dark = themeInput.value === "dark" ? "dark" : "light"
  toolbarStrip.hidden = false
  const path = toolbarConfigPath()
  if (path) toolbarStrip.dataset.path = path
  for (const canvas of [toolbarPreview, candidateBackgroundPreview]) {
    canvas.setResolver(styles)
    canvas.setOffsets(undefined)
    canvas.setDefaults(undefined)
    canvas.setTheme(dark)
    canvas.setPanel("", size.width, size.height)
  }
  toolbarPreview.setTransparent(true)
  candidateBackgroundPreview.setTransparent(devicePreviewTransparent())
  candidateBackgroundCanvas.hidden = false
  candidateBackgroundPreview.setNativeItems(() => [])
  toolbarPreview.setNativeItems((state, composing) => palmBoard()?.candidateItems(state, composing) ?? [])
  toolbarPreview.setMode(canvasEditable() ? "edit" : "preview")
  const ids = board.candidateTextStyles
  const inlineBack = inKeyboard ? styles.sourceSize(styleID(ids.inlineBack), false) : undefined
  const metrics = inputBarMetrics(text.input?.fontSize, size.width, inlineBack)
  showCandidateInputBar(styles, metrics, size.width, styleID(inKeyboard ? ids.inlineBack ?? ids.inputBack : ids.inputBack))
  toolbarCanvas.style.setProperty("--toolbar-width", String(size.width))
  toolbarCanvas.style.setProperty("--toolbar-height", String(size.height))
  toolbarCanvas.style.setProperty("--candidate-input-height", String(metrics.height))
  applyCandidateSpacing(board.candidateSpacing, size.width)
  return { height: size.height, inputHeight: metrics.height }
}

/**
 * Refreshes every canvas of an open Palm document from skin.json. Returns false when the document is
 * not a Palm board.
 */
export function refreshPalmPreview(): boolean {
  const archive = appState.archive
  const board = palmBoard()
  const styles = visualResolver()
  if (!archive || !board || !styles) return false
  const palmStyles = styles as PalmStyles
  const skin = palmSkin(archive)
  const inKeyboard = inputBarInKeyboard()
  const text = palmCandidateText(board, palmStyles, inKeyboard)
  const bar = palmCandidateBar(board, palmStyles, text, inKeyboard)
  palmHints(board)
  const motion = PalmMotion.load(skin, board.theme, board.orientation, board, palmStyles)
  preview.setResolver(styles)
  preview.setOffsets(undefined)
  preview.setDefaults(undefined)
  preview.setTheme(board.theme === "night" ? "dark" : "light")
  preview.setTransparent(devicePreviewTransparent())
  appState.firstCandidateTextVisual = text.first
  appState.candidateTextWidth = board.width
  applyCandidateTextVisual(candidateInput, text.input, board.width)
  applyCandidateTextVisual(candidateWords, text.words ?? { color: "#ffffff" }, board.width)
  const firstCandidate = candidateWords.firstElementChild as HTMLElement | null
  if (firstCandidate) applyCandidateTextVisual(firstCandidate, text.first, board.width)
  preview.setPanel("", board.width, board.height, board.panelAnimation)
  preview.setNativeItems((state) => palmBoard()?.items(state) ?? [])
  const candidateHeight = bar?.height ?? 0
  const candidateInputHeight = bar?.inputHeight ?? 0
  const surfaceHeight = updatePanelTools(board.width, board.height, candidateHeight, { items: board.items(undefined), states: board.states() })
  appState.activeKeyboardGeometry = { panelWidth: board.width, panelHeight: surfaceHeight, candidateHeight, candidateInputHeight }
  applyDeviceKeyboardGeometry(board.width, surfaceHeight, candidateHeight, candidateInputHeight)
  preview.setDocument(undefined, `${appState.layoutPath}|${board.theme}|${board.orientation}`)
  // The board is read again for each state and after each edit, so the scene follows skin.json.
  preview.setScene((state) => {
    const current = palmBoard()
    return current ? motion.then((loaded) => palmBoardScene(current, palmStyles, state, loaded)) : Promise.resolve(undefined)
  })
  setCandidateScenes((state) => {
    const current = palmBoard()
    return current
      ? palmCandidateScene(current, palmStyles, state)
      : Promise.resolve({ bar: [], icons: { background: [], keys: [] } })
  })
  return true
}
