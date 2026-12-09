import { palmInspector } from "./format-modules"
import { appState } from "./state"
import { canvasWrap } from "./dom"
import { preview, source, toolbarPreview } from "./canvas-interaction"
import { normalizeKeySections } from "../ini.ts"
import { canvasEditable, commitText, commitTextChanges, groupUndoChanges, updateDirty } from "./edit-history"
import { isToolbarPath, listGeometryDocument, setSourceValue, scrollSelectedSource } from "./config-context"
import { populateKeyInspector, updateSelectedKey } from "./key-inspector"
import { selectFile } from "./navigation"
import { updateSourceHighlight, updateInspectorView } from "./source-panel"
import { refreshPreview, syncCandidateSelection } from "./preview-render"
import { type LayoutRect, isListCell, listCellRect, setListCellValue, applyLayoutAction as transformLayout, type LayoutAction, mergeLayoutRects, setExactGap, moveRects, translatedTouchRect } from "../layout.ts"

/** A Palm board has no layout document: its keys are edited in skin.json (sxi-keys.ts). */
const palmBoard = () => appState.archive?.format === "sxi"

/** After a Palm key edit: the canvas shows `sections` selected. */
function selectPalmKeys(sections: string[]): void {
  appState.selectedKeySections = sections
  preview.setSelected(sections)
  populateKeyInspector()
  updateSourceHighlight()
}

export function canEditKeyGeometry(): boolean {
  const format = appState.archive?.format
  return canvasEditable() && (format === "sxi" || Boolean(appState.layoutDocument) && (format === "bdi" || format === "bds"))
}

type KeyPaste = (offset: number) => void
const duplicateKeyOffset = 18
const keyClipboard = new WeakMap<NonNullable<typeof appState.archive>, { path: string; paste: KeyPaste; offset: number }>()

function snapshotSelectedKeys(): KeyPaste | undefined {
  const { selectedKeySections: selected, layoutDocument } = appState
  if (!selected.length || selected.some(isListCell)) return
  if (palmBoard()) {
    const snapshots = palmInspector!.snapshotPalmKeys(selected)
    if (snapshots.length) return offset => selectPalmKeys(palmInspector!.pastePalmKeys(snapshots, offset))
    return
  }
  if (!layoutDocument) return
  const snapshots = [...new Set(preview.expandSections(selected))].filter(section => /^KEY\d+$/i.test(section))
    .map(section => ({ entries: layoutDocument.entries(section), selected: selected.includes(section) }))
  if (snapshots.length) return offset => pasteIniKeys(snapshots, offset)
}

function pasteIniKeys(snapshots: { entries: { key: string; value: string }[]; selected: boolean }[], offset: number): void {
  const document = appState.layoutDocument!
  const before = document.toString()
  let number = Math.max(0, ...document.sections().map(section => Number(section.match(/^KEY(\d+)$/i)?.[1]) || 0)) + 1
  const copies: string[] = []
  for (const snapshot of snapshots) {
    const target = `KEY${number++}`
    document.appendSection(target, snapshot.entries.map(({ key, value }) => ({ key, value:
      key === "VIEW_RECT" || key === "TOUCH_RECT" ? translatedTouchRect(value, offset, 0) ?? value : value,
    })))
    if (snapshot.selected) copies.push(target)
  }
  const renamed = normalizeKeySections(document)
  const text = document.toString()
  commitText(appState.layoutPath, before, text)
  if (appState.selectedPath === appState.layoutPath) setSourceValue(text)
  appState.selectedKeySections = copies.map(copy => renamed.get(copy) ?? copy)
  preview.setDocument(document)
  preview.setSelected(appState.selectedKeySections)
  populateKeyInspector()
  updateSourceHighlight()
  updateDirty()
}

export function duplicateSelectedKeys(): boolean {
  const paste = canEditKeyGeometry() && snapshotSelectedKeys()
  if (!paste) return false
  paste(duplicateKeyOffset)
  return true
}

export function runKeyClipboardShortcut(key: string, wholeKeyLayer = false): boolean {
  const { archive, layoutPath, previewLayerSelection } = appState
  if (!archive || !canEditKeyGeometry() || previewLayerSelection && !wholeKeyLayer) return false
  if (key === "d") return duplicateSelectedKeys()
  if (key === "v") {
    const clipboard = keyClipboard.get(archive)
    if (!clipboard || clipboard.path !== layoutPath) return false
    clipboard.paste(clipboard.offset)
    clipboard.offset = duplicateKeyOffset
    return true
  }
  if (key !== "c" && key !== "x") return false
  const paste = snapshotSelectedKeys()
  if (!paste) return false
  keyClipboard.set(archive, { path: layoutPath, paste, offset: key === "x" ? 0 : duplicateKeyOffset })
  if (key === "x") deleteSelectedKeys()
  return true
}

export function deleteSelectedKeys(): void {
  if (!canvasEditable() || !appState.selectedKeySections.length) return
  if (palmBoard()) {
    palmInspector!.deletePalmKeys(appState.selectedKeySections)
    appState.previewLayerSelection = undefined
    return selectPalmKeys([])
  }
  if (!appState.archive || !appState.layoutDocument) return
  const before = appState.layoutDocument.toString()
  if (!appState.layoutDocument.removeSections(preview.expandSections(appState.selectedKeySections))) return
  normalizeKeySections(appState.layoutDocument)
  const text = appState.layoutDocument.toString()
  commitText(appState.layoutPath, before, text)
  if (appState.selectedPath === appState.layoutPath) setSourceValue(text)
  appState.selectedKeySections = []
  appState.previewLayerSelection = undefined
  preview.setDocument(appState.layoutDocument)
  preview.setSelected([])
  refreshPreview()
  populateKeyInspector()
  updateSourceHighlight()
  updateDirty()
}

/** 取消按键、工具栏与候选栏的选择，检查器回到所在面板的属性。 */
export function selectParentObject(): void {
  const layerSource = appState.previewLayerSelection?.source
  appState.previewLayerSelection = undefined
  layerSource?.draw()
  // A selected .cnd file implies whole-bar selection even after the explicit selection is cleared.
  if (appState.layoutPath && isToolbarPath(appState.selectedPath)) selectFile(appState.layoutPath, appState.sidebarView, "document", true)
  else source.commit()
  appState.selectedKeySections = []
  appState.selectedToolbarSections = []
  appState.selectedCandidate = false
  preview.setSelected([])
  toolbarPreview.setSelected([])
  syncCandidateSelection()
  updateInspectorView()
  populateKeyInspector()
  updateSourceHighlight()
  scrollSelectedSource()
  canvasWrap.dispatchEvent(new Event("canvas-layer-refresh"))
}

export function selectedRects(): LayoutRect[] {
  if (palmBoard()) return palmInspector!.palmKeyRects(appState.selectedKeySections)
  if (!appState.layoutDocument) return []
  const document = appState.layoutDocument
  return appState.selectedKeySections.flatMap((section) => {
    if (isListCell(section)) {
      const rect = listCellRect(document, section)
      return rect ? [rect] : []
    }
    const values = document.get(section, "VIEW_RECT")?.split(",").map(Number)
    if (!values || values.length !== 4 || values.some((value) => !Number.isFinite(value))) return []
    const [x, y, width, height] = values
    return [{ section, x, y, width, height }]
  })
}

/** A geometry edit, including both rectangles for a whole-key move, is one undo step. */
export function resizeSelectedKeys(rects: LayoutRect[], move = false, coalesce = false): void {
  if (!canvasEditable() || ["bda", "ssf"].includes(appState.archive?.format ?? "")) return
  if (palmBoard()) return palmInspector!.writePalmKeyRects(rects, coalesce)
  const listRects = rects.filter(rect => isListCell(rect.section))
  if (listRects.length) {
    groupUndoChanges(() => {
      for (const rect of listRects) updateListGeometry(rect.section, [
        ["x", String(rect.x)], ["y", String(rect.y)], ["width", String(rect.width)], ["height", String(rect.height)],
      ], coalesce)
      const keyRects = rects.filter(rect => !isListCell(rect.section))
      if (keyRects.length) resizeSelectedKeys(keyRects, move, coalesce)
    })
    return
  }
  const document = appState.layoutDocument
  if (!document) return
  const before = document.toString()
  for (const { section, x, y, width, height } of rects) {
    if (move) {
      const [oldX, oldY] = (document.get(section, "VIEW_RECT") ?? "").split(",").map(Number)
      const touch = translatedTouchRect(document.get(section, "TOUCH_RECT"), Math.round(x) - oldX, Math.round(y) - oldY)
      if (touch !== undefined) document.set(section, "TOUCH_RECT", touch)
    }
    document.set(section, "VIEW_RECT", [x, y, width, height].map(Math.round).join(","))
  }
  commitKeyGeometry(before, coalesce)
}

export function commitKeyGeometry(before: string, coalesce = false): void {
  const document = appState.layoutDocument!
  const text = document.toString()
  commitText(appState.layoutPath, before, text, coalesce)
  if (appState.selectedPath === appState.layoutPath) setSourceValue(text)
  preview.setDocument(document)
  populateKeyInspector()
  updateDirty()
}

export function updateListGeometry(section: string, fields: ReadonlyArray<readonly [string, string]>, coalesce = false): void {
  if (!canEditKeyGeometry() || !fields.length) return
  const count = Number(appState.layoutDocument?.get("LIST", "LIST_NUM")) || 1
  const documents = new Map<string, { document: NonNullable<ReturnType<typeof listGeometryDocument>>["document"]; before: string }>()
  for (const [name, value] of fields) {
    const geometry = listGeometryDocument(name)
    if (!geometry) continue
    let entry = documents.get(geometry.path)
    if (!entry) {
      entry = { document: geometry.document, before: geometry.document.toString() }
      documents.set(geometry.path, entry)
    }
    setListCellValue(entry.document, section, name, value, count)
  }
  commitTextChanges([...documents].map(([path, { document, before }]) => ({ path, before, after: document.toString() })), coalesce)
}

export function applyLayoutAction(action: string): void {
  if (!canvasEditable()) return
  if (!appState.archive || !appState.layoutDocument && !palmBoard()) return
  if (action === "merge") {
    mergeSelectedKeys()
    return
  }
  const real = selectedRects().filter((rect) => !isListCell(rect.section))
  if (real.length < 2) return
  if (action === "center-group-x" || action === "center-group-y") {
    const bounds = real.reduce(mergeLayoutRects)
    const horizontal = action === "center-group-x"
    const delta = Math.round(horizontal
      ? (preview.panelWidth - bounds.width) / 2 - bounds.x
      : (preview.panelHeight - bounds.height) / 2 - bounds.y)
    if (delta) resizeSelectedKeys(moveRects(real, horizontal ? delta : 0, horizontal ? 0 : delta), true)
    return
  }
  const rects = transformLayout(real, action as LayoutAction)
  resizeSelectedKeys(rects, !["same-width", "same-height"].includes(action))
}

function mergeSelectedKeys(): void {
  if (!canvasEditable()) return
  if (!appState.archive || !appState.layoutDocument && !palmBoard()) return
  const rects = selectedRects().filter((rect) => !isListCell(rect.section))
  if (rects.length !== 2) return
  if (palmBoard()) return selectPalmKeys([palmInspector!.mergePalmKeys(rects[0], rects[1])])
  if (!appState.layoutDocument) return
  const before = appState.layoutDocument.toString()
  const merged = mergeLayoutRects(rects[0], rects[1])
  appState.layoutDocument.set(merged.section, "VIEW_RECT", [merged.x, merged.y, merged.width, merged.height].map(Math.round).join(","))
  if (!appState.layoutDocument.removeSections([rects[1].section])) return
  const renamed = normalizeKeySections(appState.layoutDocument)
  const text = appState.layoutDocument.toString()
  commitText(appState.layoutPath, before, text)
  if (appState.selectedPath === appState.layoutPath) setSourceValue(text)
  appState.selectedKeySections = [renamed.get(merged.section) ?? merged.section]
  preview.setDocument(appState.layoutDocument)
  preview.setSelected(appState.selectedKeySections)
  populateKeyInspector()
  updateSourceHighlight()
  updateDirty()
}

export function applyExactGap(field: HTMLInputElement): void {
  if (!canvasEditable()) return
  if (!appState.archive || !appState.layoutDocument && !palmBoard()) return
  const gap = Number(field.value)
  if (!Number.isFinite(gap)) return
  const rects = setExactGap(
    selectedRects().filter((rect) => !isListCell(rect.section)),
    field.dataset.gapField === "horizontal" ? "horizontal" : "vertical",
    gap,
  )
  if (rects.length < 2) return
  resizeSelectedKeys(rects, true)
}

export function moveSelectedKeys(
  deltaX: number,
  deltaY: number,
  sections: readonly string[] = appState.selectedKeySections,
  coalesce = false,
): void {
  if (!canvasEditable()) return
  if (palmBoard()) {
    const rects = moveRects(palmInspector!.palmKeyRects(sections), deltaX, deltaY)
    if (rects.length) palmInspector!.writePalmKeyRects(rects, coalesce)
    return
  }
  if (!appState.archive || !appState.layoutDocument) return
  if (sections.length === 1 && isListCell(sections[0])) {
    const rect = preview.keys.find(key => key.section === sections[0])?.rect
    if (!rect) return
    const fields: [string, string][] = []
    if (deltaX) fields.push(["x", String(rect.x + deltaX)])
    if (deltaY) fields.push(["y", String(rect.y + deltaY)])
    updateListGeometry(sections[0], fields, coalesce)
    return
  }
  const rects = moveRects(sections.flatMap((section) => {
    const values = appState.layoutDocument?.get(section, "VIEW_RECT")?.split(",").map(Number)
    if (!values || values.length !== 4 || values.some((value) => !Number.isFinite(value))) return []
    const [x, y, width, height] = values
    return [{ section, x, y, width, height }]
  }), deltaX, deltaY)
  if (rects.length) resizeSelectedKeys(rects, true, coalesce)
}

/**
 * The element a key event is really meant for. Events from a shadow root (the AI composer
 * is deep-chat's contenteditable) reach window retargeted to the host, so look inside it.
 */
export function keyEventElement(target: EventTarget | null): Element | null {
  let element = target instanceof Element ? target : null
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
  return element
}

export function isTextEditingTarget(target: EventTarget | null): boolean {
  return Boolean(keyEventElement(target)?.closest("input, textarea, select, button, [contenteditable]"))
}

export function isMixedKeyGeometry(field: HTMLInputElement): boolean {
  return canvasEditable() && field.value === "" && field.placeholder === "混合"
    && ["x", "y", "width", "height"].includes(field.dataset.keyField ?? "")
}

export function nudgeMixedKeyGeometry(field: HTMLInputElement, steps: number): void {
  if (!isMixedKeyGeometry(field)) return
  const name = field.dataset.keyField
  if (name === "x" || name === "y") {
    moveSelectedKeys(name === "x" ? steps : 0, name === "y" ? steps : 0)
  } else updateSelectedKey(field, steps)
}
