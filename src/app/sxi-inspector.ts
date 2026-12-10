import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
// The property inspector for a Palm skin. It shows the skin.json model behind the selection in Palm's own
// terms (a board's parts; a key's place, styles, text and gestures; a candidate bar or bubble; the skin
// info) and writes every edit straight into skin.json.

import { isListCell } from "../layout.ts"
import { palmBoardLabel, palmPartLabel } from "../palm/palm-labels.ts"
import { palmInspectorCollection, palmInspectorModel } from "../palm/palm-inspector.ts"
import { typographyRows } from "./typography"
import { skinFontChoices } from "./font-choices"
import { addPalmStyle } from "../palm/palm-style-edit.ts"
import { asObject, type Json, type JsonObject } from "../palm/sxi-ini.ts"
import { SXI_SKIN_PATH } from "../palm/sxi-json.ts"
import { element } from "../dom-element.ts"
import { appState } from "./state"
import { editSxi, gestureRows, renderSxiGroup, sxiValue, type SxiBlock, type SxiPointer } from "./sxi-fields"
import { openPalmSkin, palmTheme, sxiPointer, PALM_SHARED_BOARD } from "./sxi-documents"
import { isEditing } from "./edit-history"
import { palmStylePointer } from "./sxi-styles"
import { sxiAnimationInspector } from "./format-modules"

import { resizeSelectedKeys, selectedRects } from "./key-editing"
import { skinMetadataSections } from "./skin-metadata"
import { mobilePortraitQuery } from "./canvas-interaction"
import { syncMobileInspectorGroups } from "./mobile-layout"

// Board parts a canvas selection can stand for, by the section the renderer gives them.
const PART_SECTIONS: Record<string, string> = {
  PANEL: "board", GLOBAL: "comm", INPUT: "input", CAND: "cand", HINT: "hint", LOGO: "logo", EMOJI: "emoji",
  MORE: "more", LIST: "list", SEGMENT: "seg", SCAND: "top_cand",
}
const LAYOUT_FIELDS = ["rect", "hit_rect", "b.base_o"]
const STYLE_FIELDS = ["b.base_b", "b.base_f"]
const ANIMATION_FIELDS = ["b.asi", "b.base_a", "b.base_ba", "b.base_fa", "b.base_pa"]
const TEXT_FIELDS = ["text", "f_s", "f_n", "f_w", "c_normal", "c_hl"]

type Selection =
  | { kind: "keys"; board: SxiPointer; models: SxiPointer[] }
  | { kind: "board"; board: SxiPointer }
  | { kind: "part"; pointer: SxiPointer }

/** Where a canvas section's model lives under its board: a key, a state key (TIP) or a board part. */
function sectionPointer(skin: JsonObject, board: SxiPointer, section: string): SxiPointer | undefined {
  const key = /^KEY(.+)$/.exec(section)?.[1]
  if (key !== undefined) {
    const keys = sxiValue(skin, [...board, "keys"])
    const index = Array.isArray(keys) ? keys.findIndex((item) => String(asObject(item)?.id) === key) : -1
    return index >= 0 ? [...board, "keys", index] : undefined
  }
  const tip = /^TIP(.+)$/.exec(section)?.[1]
  if (tip !== undefined) return [...board, "key_fix", tip]
  const part = isListCell(section) ? "list" : PART_SECTIONS[section]
  return part ? [...board, part] : undefined
}

function palmSelection(skin: JsonObject): Selection | undefined {
  const pointer = sxiPointer(appState.selectedPath)
  if (!pointer) return
  if (pointer[2] === "b") {
    if (appState.selectedPath !== appState.layoutPath || !appState.selectedKeySections.length) return { kind: "board", board: pointer }
    const models = [...new Map(appState.selectedKeySections.flatMap((section) => {
      const model = sectionPointer(skin, pointer, section)
      return model ? [[model.join("\u0000"), model] as const] : []
    })).values()]
    return models.length ? { kind: "keys", board: pointer, models } : { kind: "board", board: pointer }
  }
  // Styles and tiles are edited in the style and resource views.
  return pointer.length === 1 || pointer[2] === "c" || pointer[2] === "h" ? { kind: "part", pointer } : undefined
}

// Numbered models (`key_fix`, `icon_info`): {"1": {…}, "2": {…}}.
const isDictionary = (value: Json): boolean => {
  const object = asObject(value)
  return Boolean(object && Object.keys(object).length && Object.entries(object).every(([key, item]) => /^\d+$/.test(key) && asObject(item)))
}
const isModelList = (value: Json): boolean => Array.isArray(value) && value.length > 0 && value.every((item) => asObject(item))
// Insets look like a model but are one value.
const isModel = (value: Json): boolean => Boolean(asObject(value)) && !["top", "left", "bottom", "right"].every((side) => side in asObject(value)!)

/**
 * A model as groups: its own values in the first (under `label`), then one group per part it holds;
 * a dictionary or list of models gets one subsection per entry.
 */
function modelGroups(pointer: SxiPointer, model: JsonObject, label: string, omit: string[] = []): Array<HTMLElement | undefined> {
  const supported = { ...palmInspectorModel(pointer), ...Object.fromEntries(Object.entries(model).filter(([, value]) => value !== null)) }
  const parts = Object.keys(supported).filter((key) => key !== "b" && !omit.includes(key) && (palmInspectorCollection(pointer, key) || isModel(supported[key]) || isModelList(supported[key])))
  const candidate = pointer[2] === "c" && pointer.length === 4 || pointer.at(-1) === "cand"
  const groups = candidate ? [renderSxiGroup("布局", [{ targets: [pointer], only: ["rect", "insets"] }])] : []
  groups.push(renderSxiGroup(candidate ? "样式" : label, [{ targets: [pointer], omit: [...omit, ...parts, ...candidate ? ["rect", "insets"] : []] }], { code: pointer.slice(1).join(".") || String(pointer[0]) }))
  for (const part of parts) {
    const value = supported[part]
    const name = palmPartLabel(part)
    if (palmInspectorCollection(pointer, part)) {
      groups.push(renderSxiGroup(name, [{ targets: [pointer], only: [part] }], { code: part }))
      continue
    }
    const entries = isDictionary(value) ? Object.keys(asObject(value)!) : Array.isArray(value) ? value.map((_, index) => index) : undefined
    const blocks: SxiBlock[] = entries
      ? entries.map((entry) => ({ targets: [[...pointer, part, entry]], title: `${name} ${typeof entry === "number" ? entry + 1 : entry}`, code: `${part}.${entry}` }))
      : [{ targets: [[...pointer, part]] }]
    groups.push(renderSxiGroup(name, blocks, { code: part }))
  }
  return groups
}

/** The text styles (`ss_1.<id>.s_1`) the selected keys' foregrounds draw, each where the orientation looks it up. */
function textBlocks(skin: JsonObject, models: SxiPointer[], slot?: number): SxiBlock[] {
  const ids = [...new Set(models.flatMap((model) => {
    const layers = sxiValue(skin, [...model, "b", "base_f"])
    const values = Array.isArray(layers) ? layers : typeof layers === "number" ? [layers] : []
    return (slot === undefined ? values : values.slice(slot, slot + 1)).map(String)
  }))]
  return ids.flatMap((id) => {
    const style = palmStylePointer(id, skin)
    const text = style && asObject(sxiValue(skin, [...style, "s_1"]))
    return style && text && text.for_back !== true ? [{
      targets: [[...style, "s_1"]],
      title: `前景样式 ${id}`,
      code: `${style.slice(1).join(".")}.s_1`,
      only: TEXT_FIELDS,
      expect: TEXT_FIELDS,
    }] : []
  })
}

function palmKeyGroups(skin: JsonObject, models: SxiPointer[], layer?: PreviewLayer): Array<HTMLElement | undefined> {
  const slot = foregroundSlot(layer)
  const foreground = slot !== undefined
  const styleGroup = () => renderSxiGroup(layer && (foreground || layer === "background") ? previewLayerInfo(layer).label : "样式", [{
    targets: models, only: foreground ? ["b.base_f"] : layer === "background" ? ["b.base_b"] : STYLE_FIELDS,
    expect: foreground ? ["b.base_f"] : layer === "background" ? ["b.base_b"] : STYLE_FIELDS, keyForeground: layer !== "background",
  }])
  const soundGroup = () => renderSxiGroup("音效", [{ targets: models, only: ["b.base_s"], expect: ["b.base_s"] }])
  const animationGroup = () => renderSxiGroup("动画", [{ targets: models, only: ANIMATION_FIELDS, expect: ["b.asi"] }])
  if (layer === "background") return [styleGroup()]
  if (!layer && !models.every((model) => model[model.length - 2] === "keys")) {
    return models.flatMap((model) => modelGroups(model, asObject(sxiValue(skin, model)) ?? {}, palmPartLabel(String(model[model.length - 2] === "key_fix" ? "key_fix" : model[model.length - 1]))))
  }
  const text = textBlocks(skin, models, slot)
  const textGroup = () => text.length
    ? renderSxiGroup("文字", text.map((block, index) => index ? block : { ...block, note: "共享：可能被多个按键共用" }))
    : renderSxiGroup("文字", [], { extra: typographyRows({
      fields: Object.fromEntries(Object.entries({ text: "text", font: "f_n", size: "f_s", weight: "f_w", color: "c_normal", pressed: "c_hl" })
        .filter(([attribute]) => attribute !== "color" || !appState.previewLayerPressed || !foreground)
        .map(([attribute, key]) => [attribute, { key, values: [] }])),
      editable: isEditing(), fonts: skinFontChoices(),
      write: (key, value) => {
        if (!value) return
        editSxi(skin => {
          const id = Number(addPalmStyle(skin, palmTheme(), { s_1: { [key]: ["f_s", "f_w"].includes(key) ? Number(value) : value } }))
          for (const pointer of models) {
            const model = asObject(sxiValue(skin, pointer))
            if (!model) throw new Error(`skin.json 中缺少 ${pointer.join(".")}`)
            const base = asObject(model.b) ?? {}
            const layers = Array.isArray(base.base_f) ? base.base_f : typeof base.base_f === "number" ? [base.base_f] : []
            model.b = { ...base, base_f: [...layers, id] }
          }
        })
      },
    }) })
  if (foreground) return [styleGroup(), text.length ? textGroup() : undefined]
  const note = models.length > 1 ? "作用于所有选中按键" : undefined
  const gestures = models.map((model) => sxiValue(skin, [...model, "values"]))
  const gestureBlock: SxiBlock = { targets: models, only: [] }
  // The shell counts the configured gestures into this title badge (inspector-shell.ts).
  const count = element("small", "inspector-gesture-count")
  const gestureGroup = renderSxiGroup("手势", [], { extra: gestureRows(gestureBlock, ["values"], gestures) })
  gestureGroup?.querySelector("h3")?.append(count)
  const rects = selectedRects()
  const layoutGroup = renderSxiGroup("布局", [{ targets: models, only: LAYOUT_FIELDS, expect: ["rect", "hit_rect"], note }])
  if (layoutGroup && rects.length && !mobilePortraitQuery.matches) {
    const placeholder = document.createComment("geometry-preview")
    layoutGroup.querySelector("h3")?.after(placeholder)
    const archive = appState.archive, path = appState.selectedPath
    void import("./geometry-preview").then(({ geometryPreview }) => {
      if (appState.archive !== archive || appState.selectedPath !== path || !placeholder.isConnected || mobilePortraitQuery.matches) return
      placeholder.replaceWith(geometryPreview(rects, isEditing() ? values => resizeSelectedKeys(values.map((rect, index) => ({ ...rect, section: rects[index].section }))) : undefined))
    })
  }
  return [
    layoutGroup,
    styleGroup(), soundGroup(), animationGroup(), textGroup(),
    gestureGroup,
    renderSxiGroup("状态", [{ targets: models, only: ["fix_a"] }]),
    renderSxiGroup("其他", [{ targets: models, omit: ["id", "values", "b", ...LAYOUT_FIELDS, "fix_a"] }]),
  ]
}

/**
 * Fills `container` for the current Palm selection and returns whether there was anything to show.
 * Several selected keys show the values they share and write to every one of them.
 */
export function populateSxiInspector(container: HTMLElement, layer?: PreviewLayer): boolean {
  container.replaceChildren()
  if (sxiAnimationInspector?.populateSxiAnimationInspector(container)) return true
  const skin = openPalmSkin()
  const selected = skin && palmSelection(skin)
  if (!skin || !selected) return false
  if (selected.kind === "part" && selected.pointer.length === 1 && selected.pointer[0] === "info") {
    const group = renderSxiGroup("皮肤信息", [{ targets: [selected.pointer] }])
    if (group) container.append(...skinMetadataSections([...group.querySelectorAll<HTMLElement>(".ui-field")]))
    container.dataset.path = appState.selectedPath
    return container.childElementCount > 0
  }
  if (appState.selectedCandidate === "input") {
    const board = sxiPointer(appState.layoutPath)
    if (!board) return false
    const own = [...board, "input"]
    const pointer = asObject(sxiValue(skin, own)) ? own : [...board.slice(0, 3), PALM_SHARED_BOARD, "input"]
    container.append(...modelGroups(pointer, asObject(sxiValue(skin, pointer)) ?? {}, "拼音栏").filter((group): group is HTMLElement => Boolean(group)))
    container.dataset.path = appState.selectedPath
    return container.childElementCount > 0
  }
  const candidateBackground = layer === "keyboard" && appState.selectedCandidate === true && selected.kind === "part" && selected.pointer[2] === "c"
  const groups = candidateBackground
    ? [renderSxiGroup("候选栏背景", [{ targets: [selected.pointer], only: ["b.base_b"], expect: ["b.base_b"] }])]
    : layer === "keyboard" && selected.kind !== "part"
    ? [renderSxiGroup(previewLayerInfo("keyboard").label, [{ targets: [[...selected.board, "board"]], only: ["b.base_b"], expect: ["b.base_b"] }])]
    : selected.kind === "keys" ? palmKeyGroups(skin, selected.models, layer)
      : selected.kind === "board" ? modelGroups(selected.board, asObject(sxiValue(skin, selected.board)) ?? {}, "键盘", [
        "keys", "type", "more",
        ...selected.board[3] === "defaultGlobal" ? [] : [
          "comm", "input", "cand", "hint", "emoji", "top_cand", "logo", "key_fix", "offset", "force", "list", "seg",
        ],
      ])
        : modelGroups(selected.pointer, asObject(sxiValue(skin, selected.pointer)) ?? {}, partTitle(selected.pointer))
  if (selected.kind === "part" && selected.pointer[2] === "h") {
    const icons = asObject(sxiValue(skin, [...selected.pointer, "icon_info"])) ?? {}
    const text = textBlocks(skin, Object.keys(icons).map((id) => [...selected.pointer, "icon_info", id]))
    if (text.length) groups.push(renderSxiGroup("气泡文字", text))
  }
  container.append(...groups.filter((group): group is HTMLElement => Boolean(group)))
  if (!candidateBackground && selected.kind === "part" && selected.pointer[2] === "c") {
    const placeholder = document.createComment("toolbar-icons")
    container.append(placeholder)
    const archive = appState.archive, path = appState.selectedPath
    void import("./toolbar-icon-inspector").then(({ toolbarIconSection }) => {
      if (appState.archive === archive && appState.selectedPath === path && placeholder.isConnected) {
        placeholder.replaceWith(toolbarIconSection())
        syncMobileInspectorGroups()
      }
    })
  }
  container.dataset.path = appState.selectedPath
  return container.childElementCount > 0
}

function partTitle(pointer: SxiPointer): string {
  if (pointer.length === 1) return palmPartLabel(String(pointer[0]))
  return `${pointer[2] === "c" ? "候选栏" : "气泡"} ${pointer[3]}`
}

/** Inspector header for a Palm selection: the board, key or part, and where it sits in skin.json. */
export function sxiInspectorTitle(): { name: string; context: string } | undefined {
  const animation = sxiAnimationInspector?.sxiAnimationInspectorTitle()
  if (animation) return animation
  const skin = openPalmSkin()
  const selected = skin && palmSelection(skin)
  if (!skin || !selected) return
  if (selected.kind === "part") return { name: partTitle(selected.pointer), context: `${SXI_SKIN_PATH} · ${selected.pointer.join(".")}` }
  const type = String(selected.board[3])
  if (selected.kind === "board") return { name: palmBoardLabel(type), context: `${SXI_SKIN_PATH} · ${selected.board.slice(1).join(".")}` }
  if (selected.models.length > 1) return { name: `已选 ${selected.models.length} 个按键`, context: `${type} · 共同属性` }
  const model = selected.models[0]
  const owner = String(model[model.length - 2])
  const key = owner === "keys" ? `按键 ${String(asObject(sxiValue(skin, model))?.id ?? "")}`.trim()
    : owner === "key_fix" ? `状态按键 ${model[model.length - 1]}` : palmPartLabel(String(model[model.length - 1]))
  return { name: key, context: `${type} · ${model.slice(4).join(".")}` }
}

export { PALM_SHARED_BOARD, commitSxiSourceEdit, isSxiBoardAddress, isSxiSourcePath, openPalmSkin, palmAnimationTableAddress, palmBoardTypes, palmCandidateAddress, palmOrientation, palmSkin, palmStyleTableAddress, palmTheme, palmThemes, preferredPalmBoard, refreshSxiDocument, showSxiSource, switchPalmLayout, sxiBoardAddress, sxiPointer } from "./sxi-documents"
export { editSxi, renderSxiGroup, writeSxiValue } from "./sxi-fields"
export { deletePalmKeys, mergePalmKeys, palmKeyRects, pastePalmKeys, snapshotPalmKeys, writePalmKeyRects } from "./sxi-keys"
export { palmKeyForegrounds, palmKeyPointer, palmKeySound, palmStyle, palmStyleCategories, palmStyleIDs, palmStyleImage, palmStyleKind, palmStylePointer, palmStyleSound, palmValue, setPalmStyleImage } from "./sxi-styles"
export { palmTextTargets, palmTextValues, writePalmText } from "./sxi-text"
export { PalmBoard, list } from "../palm/palm-board.ts"
export { boardTypeFromIniFileName } from "../palm/palm-board-types.ts"
export { palmBoardLabel, palmFieldLabel } from "../palm/palm-labels.ts"
export { palmPreviewClip } from "../palm/palm-preview-clip.ts"
export { addPalmStyle, palmStyleLocation, palmTilePointer, palmTileSlices, remapPalmLayoutStyles, removePalmStyle, removePalmTile, setPalmTile, setPalmTiles } from "../palm/palm-style-edit.ts"
export { PalmStyles } from "../palm/palm-styles.ts"
export { PALM_ANIMATION_EVENTS } from "../palm/sxi-animation.ts"
export { sxiSectionRanges } from "../palm/sxi-edit.ts"
export { actionText } from "../palm/sxi-ini.ts"
export { encodeSkinJson, parseSkinJson, sxiFragment, sxiFragmentPath } from "../palm/sxi-json.ts"
export { boardFileName } from "../palm/sxi-layout.ts"
