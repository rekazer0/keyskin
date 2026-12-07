import { trimHistory, type Change } from "../history.ts"
import { decodePng } from "../ssf/ssf-png.ts"
import { appState } from "./state"

type FileChange = Exclude<Change, { kind: "batch" }>
export type AtlasDraftSnapshot = {
  edits: Map<string, FileChange>
  selected?: number
}

function snapshot(edits: Map<string, FileChange>): AtlasDraftSnapshot {
  return { edits: new Map(edits), selected: appState.selectedTileIndex }
}

function sameContent(before: FileChange["before"], after: FileChange["after"]): boolean {
  return before === after || before instanceof Uint8Array && after instanceof Uint8Array &&
    before.length === after.length && before.every((byte, index) => byte === after[index])
}

export function stageAtlasChanges(changes: FileChange[], coalesce = false): void {
  const edits = appState.atlasEdits!
  const changed = changes.filter(({ before, after }) => !sameContent(before, after))
  if (!changed.length) return
  const { undo, redo } = appState.atlasHistory
  if (!coalesce || !undo.length || redo.length) {
    undo.push(snapshot(edits))
    trimHistory(undo)
  }
  redo.length = 0
  for (const change of changed) {
    const previous = edits.get(change.path)
    const original = previous ? previous.before : change.before
    if (sameContent(original, change.after)) edits.delete(change.path)
    else if (change.kind === "text") edits.set(change.path, { ...change, before: original as string })
    else edits.set(change.path, { ...change, before: original as Uint8Array | undefined })
  }
}

export function decodeAtlasDraftCanvas(bytes: Uint8Array): HTMLCanvasElement {
  const { width, height, data } = decodePng(bytes)
  const canvas = Object.assign(document.createElement("canvas"), { width, height })
  const context = canvas.getContext("2d")
  if (!context) throw new Error("画布不可用")
  context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0)
  return canvas
}

export function restoreAtlasDraft(direction: "undo" | "redo"): AtlasDraftSnapshot | undefined {
  const edits = appState.atlasEdits
  if (!edits || appState.tileTransform || appState.tileDragStart || appState.movingTiles.length) return
  const history = appState.atlasHistory
  const restored = history[direction].pop()
  if (!restored) return
  history[direction === "undo" ? "redo" : "undo"].push(snapshot(edits))
  appState.atlasEdits = restored.edits
  const image = restored.edits.get(appState.selectedResourcePath)
  const bytes = image?.kind === "bytes" ? image.after : undefined
  if (bytes !== appState.expandedAtlasImage?.bytes) {
    appState.expandedAtlasImage = bytes ? { bytes, canvas: decodeAtlasDraftCanvas(bytes) } : undefined
  }
  return restored
}
