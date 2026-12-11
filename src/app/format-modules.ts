import type { ExportFormat } from "../export"
import { appState } from "./state"

export let bdaAnimationInspector: typeof import("../bda-animation-editor") | undefined
export let sxiAnimationInspector: typeof import("./sxi-animation-inspector") | undefined
export let ssfAnimationInspector: typeof import("./ssf-animation-inspector") | undefined
export let animationStyleInspector: typeof import("./animation-style-inspector") | undefined
export let legacyInspector: typeof import("./legacy-animation-inspector") | undefined
export let bdaEditor: typeof import("../bda-editor") | undefined
export let sogouDocuments: typeof import("./ssf-documents") | undefined
export let sogouInspector: typeof import("./ssf-inspector") | undefined
export let palmInspector: typeof import("./sxi-inspector") | undefined
export let bdiPreview: (typeof import("../ios-preview") & typeof import("../ios-toolbar-geometry")) | undefined
export let sogouPreview: typeof import("./sogou-preview") | undefined
export let palmPreview: typeof import("./palm-preview") | undefined
export let xunfeiPreview: typeof import("./xunfei-preview") | undefined

/** The SSF board is an external skeleton; its editable source is phoneSkin.ini. */
export function sourceEditPath(path = appState.selectedPath): string {
  return sogouDocuments?.isSsfBoardPath(path) ? sogouDocuments.ssfSkinPath() ?? path : path
}

// Load before publishing the new archive so synchronous redraws always see its format's tools.
export async function loadFormatModules(format: ExportFormat): Promise<void> {
  if (format === "bdi") {
    const [iosPreview, iosToolbarGeometry] = await Promise.all([import("../ios-preview"), import("../ios-toolbar-geometry")])
    bdiPreview = { ...iosPreview, ...iosToolbarGeometry }
  } else if (format === "bda") {
    bdaEditor = await import("../bda-editor")
  } else if (format === "ssf") {
    ;[sogouDocuments, sogouInspector, sogouPreview] = await Promise.all([import("./ssf-documents"), import("./ssf-inspector"), import("./sogou-preview")])
  } else if (format === "sxi") {
    ;[palmInspector, palmPreview] = await Promise.all([import("./sxi-inspector"), import("./palm-preview")])
  } else if (format === "it" || format === "itx") {
    xunfeiPreview = await import("./xunfei-preview")
  }
}

export function animationInspectorReady(format: ExportFormat | undefined): boolean {
  if (format === "bdi" || format === "bds") return Boolean(legacyInspector)
  if (format === "bda") return Boolean(bdaAnimationInspector)
  if (format === "sxi") return Boolean(sxiAnimationInspector)
  if (format === "ssf") return Boolean(ssfAnimationInspector)
  return true
}

let animationDropReady = false

export async function loadAnimationInspector(format: ExportFormat | undefined): Promise<void> {
  if (animationInspectorReady(format)) return
  if (format === "bda") {
    ;[bdaAnimationInspector] = await Promise.all([import("../bda-animation-editor"), import("../bda-animation.css")])
    return
  }
  if (format === "ssf") {
    ssfAnimationInspector = await import("./ssf-animation-inspector")
    return
  }
  const [styleInspector, drop, inspector] = await Promise.all([
    import("./animation-style-inspector"),
    import("./animation-drop"),
    format === "sxi" ? import("./sxi-animation-inspector") : import("./legacy-animation-inspector"),
  ])
  if (!animationDropReady) {
    drop.wireAnimationDrop()
    animationDropReady = true
  }
  animationStyleInspector = styleInspector
  if ("populateSxiAnimationInspector" in inspector) sxiAnimationInspector = inspector
  else legacyInspector = inspector
}
