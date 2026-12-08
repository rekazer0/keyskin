import { candidateWordsForeground } from "../candidate-style.ts"
import { iosCandidateBackground, iosDefaultToolbarScene, iosToolbarImageScene } from "../ios-preview.ts"
import { hasIosToolbarGeometry, implicitIosToolbarRect } from "../ios-toolbar-geometry.ts"
import { previewItems } from "../preview-items.ts"
import type { SceneLayer } from "../native-scene.ts"
import type { SsfPackage } from "../ssf/ssf-package.ts"
import { textDocument, visualResolver } from "./document-context"
import { candidateBackgroundPreview, preview, toolbarPreview } from "./canvas-interaction"
import { genConfigPath, toolbarConfigPath } from "./config-context"
import { candidateArea, candidateBackgroundCanvas, candidateComposition } from "./dom"
import { inputBarInKeyboard } from "./preview-render"
import { appState } from "./state"
import { sogouPreview } from "./format-modules"

/** Points a Sogou document's canvases at its native scenes; other formats paint their layout's styles. */
export function refreshNativeScenes(draft?: SsfPackage): void {
  const archive = appState.archive
  for (const canvas of [preview, toolbarPreview, candidateBackgroundPreview]) canvas.setNativeItems(undefined)
  if (archive?.format === "ssf" && sogouPreview?.ssfScenes(archive, draft)) return
  for (const canvas of [preview, toolbarPreview, candidateBackgroundPreview]) canvas.setScene(undefined)
  preview.setPanelTopInset(0)
  if ((archive?.format !== "bdi" && archive?.format !== "bds") || candidateArea.hidden) return
  const resolver = visualResolver()
  if (!resolver) return
  if (!inputBarInKeyboard()) {
    candidateBackgroundPreview.setScene(async () => {
      const { panelStyle, panelWidth: width, panelHeight: height } = candidateBackgroundPreview
      const rect = { x: 0, y: 0, width, height }
      const [normal, highlight] = await Promise.all([resolver.resolve(panelStyle, false), resolver.resolve(panelStyle, true)])
      const background: SceneLayer[] = []
      // Android keeps NM_IMG under a distinct CAND highlight, including when the highlight slice is missing.
      if (normal?.image && (normal.image !== highlight?.image || normal.source?.join() !== highlight?.source?.join())) {
        background.push({ kind: "image", rect, visual: {
          ...normal,
          color: highlight?.color ?? normal.color,
          borderColor: highlight?.image ? undefined : highlight?.borderColor ?? normal.borderColor,
        } })
        if (highlight?.image) background.push({ kind: "image", rect, visual: { ...highlight, color: undefined } })
      } else if (highlight) background.push({ kind: "image", rect, visual: highlight })
      const layers = (visual: typeof normal): SceneLayer[] => visual ? [{ kind: "image", rect, visual }] : []
      return { background, layerBackground: layers(normal), pressedBackground: layers(highlight), keys: [] }
    })
    return
  }
  if (archive.format !== "bdi") return
  const path = toolbarConfigPath()
  const candidate = path && textDocument(path)
  if (!candidate) return
  const general = textDocument(genConfigPath())
  const width = preview.panelWidth
  const height = toolbarPreview.panelHeight
  const inputHeight = appState.candidateInputBar?.metrics.height ?? 0
  const sharedInput = candidateBackgroundCanvas.hasAttribute("data-shared-input-background")
  preview.setPanelTopInset(height + inputHeight)
  const nativeFunctions = candidate.sections().some((section) => candidate.get(section, "KEY")?.trim() === "F14")
  const items = [...new Map([
    ...previewItems(candidate, width, height, general),
    ...previewItems(candidate, width, height, general, true),
  ].map((item) => [item.section, item])).values()]
  if (nativeFunctions && !hasIosToolbarGeometry(general, candidate)) {
    toolbarPreview.setScene(() => iosDefaultToolbarScene(general, candidate, resolver, items, width, height))
  } else {
    const implicit = candidateComposition.hidden ? implicitIosToolbarRect(general, candidate, width, height) : undefined
    toolbarPreview.setScene(() => iosToolbarImageScene(
      resolver, items, width, height, toolbarPreview.devicePointWidth,
      resolver.resolveText(candidateWordsForeground(candidate, general), false)?.color ?? getComputedStyle(toolbarPreview.canvas).color, implicit,
    ))
  }
  candidateBackgroundPreview.setScene(() => iosCandidateBackground(
    resolver, preview.panelStyle, candidateBackgroundPreview.panelStyle,
    width, preview.surfaceHeight, height, inputHeight, sharedInput,
  ))
}
