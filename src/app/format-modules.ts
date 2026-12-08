import type { ExportFormat } from "../export"

export let bdaEditor: typeof import("../bda-editor") | undefined
export let sogouInspector: typeof import("./ssf-inspector") | undefined
export let palmInspector: typeof import("./sxi-inspector") | undefined
export let sogouPreview: typeof import("./sogou-preview") | undefined
export let palmPreview: typeof import("./palm-preview") | undefined
export let xunfeiPreview: typeof import("./xunfei-preview") | undefined

// Load before publishing the new archive so synchronous redraws always see its format's tools.
export async function loadFormatModules(format: ExportFormat): Promise<void> {
  if (format === "bda") {
    ;[bdaEditor] = await Promise.all([import("../bda-editor"), import("../bda-animation.css")])
  } else if (format === "ssf") {
    ;[sogouInspector, sogouPreview] = await Promise.all([import("./ssf-inspector"), import("./sogou-preview")])
  } else if (format === "sxi") {
    ;[palmInspector, palmPreview] = await Promise.all([import("./sxi-inspector"), import("./palm-preview")])
  } else if (format === "it" || format === "itx") {
    xunfeiPreview = await import("./xunfei-preview")
  }
}
