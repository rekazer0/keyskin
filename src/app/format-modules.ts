import type { ExportFormat } from "../export"
import { appState } from "./state"

export let legacyInspector: typeof import("./legacy-animation-inspector") | undefined
export let bdaEditor: typeof import("../bda-editor") | undefined
export let sogouDocuments: typeof import("./ssf-documents") | undefined
export let sogouInspector: typeof import("./ssf-inspector") | undefined
export let palmInspector: typeof import("./sxi-inspector") | undefined
export let sogouPreview: typeof import("./sogou-preview") | undefined
export let palmPreview: typeof import("./palm-preview") | undefined
export let xunfeiPreview: typeof import("./xunfei-preview") | undefined

/** The SSF board is an external skeleton; its editable source is phoneSkin.ini. */
export function sourceEditPath(path = appState.selectedPath): string {
  return sogouDocuments?.isSsfBoardPath(path) ? sogouDocuments.ssfSkinPath() ?? path : path
}

// Load before publishing the new archive so synchronous redraws always see its format's tools.
export async function loadFormatModules(format: ExportFormat): Promise<void> {
  if (format === "bdi" || format === "bds") {
    legacyInspector = await import("./legacy-animation-inspector")
  } else if (format === "bda") {
    ;[bdaEditor] = await Promise.all([import("../bda-editor"), import("../bda-animation.css")])
  } else if (format === "ssf") {
    ;[sogouDocuments, sogouInspector, sogouPreview] = await Promise.all([import("./ssf-documents"), import("./ssf-inspector"), import("./sogou-preview")])
  } else if (format === "sxi") {
    ;[palmInspector, palmPreview] = await Promise.all([import("./sxi-inspector"), import("./palm-preview")])
  } else if (format === "it" || format === "itx") {
    xunfeiPreview = await import("./xunfei-preview")
  }
}
