import { IniDocument } from "../ini.ts"
import { privatePanelStateSection } from "../panel-tools.ts"
import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { source } from "./canvas-interaction"
import { currentBdaAppearance, refreshBdaLayout, refreshSelectedBdaSource } from "./bda-documents"
import { currentSkinState, effectiveKeyValue, genConfigPath } from "./config-context"
import { commitBytes, commitTextChanges, isEditing, updateDirty } from "./edit-history"
import { showError, showStatus } from "./file-operations"
import { populateKeyInspector, withBdaPanelRefs } from "./key-inspector"
import { refreshPreview } from "./preview-render"
import { appState } from "./state"

const hasReference = (value?: string) => Boolean(value && value !== "0")
const keySections = (layout: IniDocument) => layout.sections().filter(section => /^KEY\d+$/i.test(section))
const backgroundFields = ["BACK_STYLE", "HL_BACK_STYLE", "BACK_ANIM_STYLE"]
const foregroundFields = ["FORE_STYLE", "FORE_ANIM_STYLE"]
const references = (section: string, field: string) => effectiveKeyValue(section, field)?.split(",").map(value => value.trim()).filter(Boolean) ?? []

function bdaLayerReferences(layer: PreviewLayer) {
  const info = currentBdaAppearance()
  const name = appState.layoutPath.split("/").pop()?.replace(/\.ini$/i, "") ?? ""
  const panel = info?.appearance.panels.get(name)
  if (!info || !panel) return
  const slot = foregroundSlot(layer)
  const fields = layer === "keyboard" ? ["backStyle", "wholeBackStyle"].filter(field =>
    field === "backStyle" ? panel.backStyle : panel.wholeBackStyle).map(field => [field]) :
    [...panel.keys].flatMap(([name, key]) => {
      if (slot === undefined) return [
        ...(key.backStyle ? [["keys", name, "backStyle"]] : []),
        ...(key.backStyleState ? [["keys", name, "backStyleState"]] : []),
      ]
      if (!key.foreStyles[slot]) return []
      const path = ["keys", name]
      return [
        [...path, "foreStyles", String(slot)],
        ...(key.foreStyleOffsets[slot] ? [[...path, "foreStyleOffsets", String(slot)]] : []),
      ]
    })
  return { info, name, fields }
}

export function canDeleteLayer(layer: PreviewLayer): boolean {
  const { archive, layoutDocument: layout } = appState
  if (archive?.format === "bda") return Boolean(bdaLayerReferences(layer)?.fields.length)
  if (!layout || (archive?.format !== "bdi" && archive?.format !== "bds")) return false
  if (layer === "keyboard") {
    const general = archive.readIni(genConfigPath())
    return hasReference((layout.get("PANEL", "BACK_STYLE") ?? general.get("PANEL", "BACK_STYLE"))?.split(",")[0].trim())
  }
  const slot = foregroundSlot(layer)
  return keySections(layout).some(section => slot === undefined
    ? backgroundFields.some(field => hasReference(references(section, field)[0]))
    : foregroundFields.some(field => hasReference(references(section, field)[slot])))
}

export function deleteLayer(layer: PreviewLayer): void {
  if (!isEditing()) return
  source.commit()
  const { archive, layoutPath } = appState
  if (archive?.format === "bda") {
    const target = bdaLayerReferences(layer)
    if (!target?.fields.length) return
    const { info, name, fields } = target
    try {
      const after = withBdaPanelRefs(info.path, info.bytes, { kind: "panel", name }, fields, undefined)
      commitBytes(info.path, info.bytes, after)
      refreshBdaLayout(layoutPath)
      refreshSelectedBdaSource()
      refreshPreview()
      populateKeyInspector()
      updateDirty()
      showStatus(`已删除「${previewLayerInfo(layer).label}」`)
    } catch (error) {
      showError(error, "删除图层")
    }
    return
  }
  if (!canDeleteLayer(layer)) return
  const before = archive!.getText(layoutPath)
  const layout = IniDocument.parse(before)
  if (layer === "keyboard") layout.set("PANEL", "BACK_STYLE", "0")
  else {
    const skinState = currentSkinState()
    const slot = foregroundSlot(layer)
    for (const section of keySections(layout)) {
      const fields = slot === undefined ? backgroundFields : foregroundFields
      const changes = fields.flatMap(field => {
        const values = references(section, field)
        if (!hasReference(values[slot ?? 0])) return []
        values[slot ?? 0] = "0"
        return [[field, values.join(",")] as const]
      })
      if (!changes.length) continue
      const target = privatePanelStateSection(layout, section, skinState)
      for (const [field, value] of changes) layout.set(target, field, value)
    }
  }
  commitTextChanges([{ path: layoutPath, before, after: layout.toString() }])
  showStatus(`已删除「${previewLayerInfo(layer).label}」`)
}
