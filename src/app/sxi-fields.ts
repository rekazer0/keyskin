import { foregroundSlot } from "../preview-planes.ts"
import { confirmDeletion } from "./ask"
// Property rows for a Palm skin. Every row shows one value of a skin.json model the way skin.json keeps
// it (rects, points, insets, style indexes, ARGB colours, gesture lists) and writes it straight back into
// skin.json as one undo step; the canvas and the source view are then rebuilt from the edited skin.

import { actionDescription } from "../actions.ts"
import { element, listToolbar } from "../dom-element.ts"
import { createIcon } from "../icons"
import { palmFieldLabel, palmStyleReference } from "../palm/palm-labels.ts"
import { palmInspectorCollection, palmInspectorKind, palmInspectorModel } from "../palm/palm-inspector.ts"
import { PALM_ANIMATION_EVENTS } from "../palm/sxi-animation.ts"
import { actionText, actionValue, asObject, numberText, numberValue, type Json, type JsonObject } from "../palm/sxi-ini.ts"
import { SXI_SKIN_PATH, encodeSkinJson, parseSkinJson } from "../palm/sxi-json.ts"
import { commitText, isEditing } from "./edit-history"
import { showError } from "./file-operations"
import { typographyRows } from "./typography"
import { skinFontChoices } from "./font-choices"
import { bindFieldReset, fieldCaption, fieldControl, numberParts, section } from "./property-rows"
import { appState } from "./state"
import { inspectorPreviewLayer } from "./canvas-interaction"
import { decorateStyleReferenceInput } from "./style-references"
import { openPalmSkin, refreshSxiDocument } from "./sxi-documents"
import { keySoundSample } from "./style-card-preview"
import { soundPathForFilename, soundResourcePaths } from "../sound-paths.ts"
import { theme, orientation } from "./dom"

/** Where a model lives in skin.json: object keys and array indexes from the root. */
export type SxiPointer = Array<string | number>

/** Rows of one skin.json model; with several targets (multi-selection) the rows show what they share. */
export type SxiBlock = {
  targets: SxiPointer[]
  draft?: { skin: JsonObject; refresh(): void }
  /** Subheading; a group with one untitled block shows none. */
  title?: string
  /** The model's place in skin.json, shown next to the subheading. */
  code?: string
  /** Field paths ("rect", "b.base_f") the block is limited to, in this order. */
  only?: string[]
  omit?: string[]
  /** Field paths offered even when the model does not have them yet; the first write adds them. */
  expect?: string[]
  note?: string
  /** Foreground cards of the selected canvas keys, which may add a new image style to them. */
  keyForeground?: boolean
  remove?: () => void
}

const SIZE_KEYS = new Set(["size", "f_size", "c_size", "s"])
// Flat lists that happen to hold two numbers (`fix_a` = [state, tips], `base_o` = position types) are not points.
const LIST_KEYS = new Set(["fix_a", "base_o", "base_fa", "info", "t", "values", "v", "titles", "scales"])
const isColorKey = (key: string) => /color|^c_/.test(key)
const PALM_COLOR = /^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i
// `SkinButtonType`: what a key does on each gesture (palm-models.ts BUTTON_TYPES).
const CROSS: Array<[number, string, string, string]> = [
  [4, "CENTER", "点击", "pointer"],
  [6, "HOLD", "长按", "timer"],
  [0, "UP", "上滑", "arrow-up"],
  [1, "DOWN", "下滑", "arrow-down"],
  [2, "LEFT", "左滑", "arrow-left"],
  [3, "RIGHT", "右滑", "arrow-right"],
]
const OTHER_BUTTONS: Array<[number, string]> = [[5, "显示"], [7, "长按符号"], [8, "符号栏"], [9, "符号栏选中"]]

export function sxiValue(root: Json, path: readonly (string | number)[]): Json {
  let current = root
  for (const step of path) {
    current = Array.isArray(current) && typeof step === "number" ? current[step] : asObject(current)?.[step]
    if (current === undefined) return
  }
  return current
}

/** Applies `change` to skin.json as one undo step (`coalesce` joins a drag's steps) and rebuilds everything shown from it. */
export function editSxi(change: (skin: JsonObject) => void, coalesce = false): void {
  const archive = appState.archive
  if (archive?.format !== "sxi" || !isEditing()) return
  const before = archive.getText(SXI_SKIN_PATH)
  try {
    const skin = parseSkinJson(before)
    const baseline = encodeSkinJson(skin)
    change(skin)
    const after = encodeSkinJson(skin)
    if (after !== baseline) commitText(SXI_SKIN_PATH, before, after, coalesce)
  } catch (error) {
    showError(error, "修改 skin.json")
  }
  refreshSxiDocument()
}

/**
 * Sets `path` under every target model as one undo step; `undefined` removes the field. Missing
 * objects on the way are added. Shared with the animation inspector, whose rows target one model.
 */
export function writeSxiValue(targets: SxiPointer[], path: string[], next: Json | ((current: Json, index: number) => Json)): void {
  editSxi(skin => setSxiValues(skin, targets, path, next))
}

function setSxiValues(skin: JsonObject, targets: SxiPointer[], path: string[], next: Parameters<typeof writeSxiValue>[2]): void {
  for (const [index, target] of targets.entries()) {
    const full = [...target, ...path]
    const current = sxiValue(skin, full)
    const value = typeof next === "function" ? next(current, index) : next
    if (sameJson(current, value)) continue
    let model: Json = skin
    for (const [position, step] of full.slice(0, -1).entries()) {
      const object = asObject(model)
      if (object && typeof step === "string") {
        object[step] ??= typeof full[position + 1] === "number" ? [] : {}
        model = object[step]
      } else if (Array.isArray(model) && typeof step === "number" && step in model) model = model[step]
      else throw new Error(`skin.json 中无法创建 ${full.slice(0, position + 1).join(".")}`)
    }
    const object = asObject(model)
    const key = String(full[full.length - 1])
    if (!object) throw new Error(`skin.json 中缺少 ${full.slice(0, -1).join(".")}`)
    if (value === undefined) delete object[key]
    else object[key] = value
  }
}

function writeBlock(block: SxiBlock, path: string[], next: Parameters<typeof writeSxiValue>[2]): void {
  if (!block.draft) return writeSxiValue(block.targets, path, next)
  setSxiValues(block.draft.skin, block.targets, path, next)
  block.draft.refresh()
}

function sameJson(left: Json, right: Json): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

function sharedValue(values: Json[]): { value: Json; mixed: boolean } {
  return values.every((value) => sameJson(value, values[0])) ? { value: values[0], mixed: false } : { value: undefined, mixed: true }
}

const isPoint = (value: Json): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "number")
const isRect = (value: Json): value is [[number, number], [number, number]] => Array.isArray(value) && value.length === 2 && value.every(isPoint)
const INSET_SIDES = ["top", "right", "bottom", "left"] as const
const isInsets = (value: Json): boolean => {
  const object = asObject(value)
  return Boolean(object && Object.keys(object).length === 4 && INSET_SIDES.every((side) => typeof object[side] === "number"))
}
const isPrimitiveList = (value: Json): value is Array<string | number> => Array.isArray(value) && value.every((item) => typeof item === "string" || typeof item === "number")

/**
 * Rows are rebuilt after every write, so each one carries what it showed when the selection was made
 * (`saved`, per target) under a stable key: the shell compares against it for the 已改 marker, and its
 * reset hands it back to `restore` (default: the saved value itself; `null` removes the field).
 */
function trackRow(row: HTMLElement, block: SxiBlock, path: string[], rowKey: unknown, saved: Json[], restore: (current: Json, saved: Json) => Json = (_current, value) => value ?? undefined): void {
  row.dataset.inspectorRowKey = JSON.stringify([block.targets[0], path, rowKey])
  bindFieldReset(row, saved.map((value) => value ?? null), (baseline) => {
    writeBlock(block, path, (current, index) => restore(current, baseline[index]))
  })
}

type Tracking = { key: unknown; saved: Json[]; restore?: (current: Json, saved: Json) => Json }

function palmRow(tag: "div" | "label", block: SxiBlock, path: string[], label: string, values: Json[], tracking: Tracking = { key: "", saved: values }): HTMLElement {
  const row = element(tag, "ui-field")
  fieldCaption(row, path.join("."), label)
  trackRow(row, block, path, tracking.key, tracking.saved, tracking.restore)
  return row
}

function numberRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const key = path[path.length - 1]
  const row = palmRow(key === "f_s" ? "div" : "label", block, path, label, values)
  const { value, mixed } = sharedValue(values)
  const text = numberText(value) ?? ""
  // Int.max reads as "inf", which a number box cannot show.
  row.append(fieldControl({ kind: "number", value: text, expression: text === "inf", stepper: key === "f_s", min: key === "f_s" ? 0 : undefined, range: key === "f_w" ? "weight" : undefined }, label, (entered) => {
    if (!entered) return writeBlock(block, path, undefined)
    try {
      writeBlock(block, path, numberValue(entered))
    } catch (error) {
      showError(error, label)
    }
  }, { editable: isEditing(), mixed }))
  return row
}

function textRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const row = palmRow("label", block, path, label, values)
  const { value, mixed } = sharedValue(values)
  row.append(fieldControl({ kind: "text", value: typeof value === "string" ? value : "" }, label,
    (next) => writeBlock(block, path, next === "" ? undefined : next), { editable: isEditing(), mixed }))
  return row
}

function switchRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const row = palmRow("label", block, path, label, values)
  row.append(fieldControl({ kind: "switch", checked: values[0] === true }, label, (checked) => writeBlock(block, path, checked), { editable: isEditing() }))
  return row
}

/** Palm colours are ARGB hex without a prefix ("99373737"); each target keeps the part of its own colour that was not edited. */
function palmColorRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const row = palmRow("div", block, path, label, values)
  const { value, mixed } = sharedValue(values)
  row.append(fieldControl({ kind: "color", value: typeof value === "string" ? value : "", codec: "argb" }, label, (next, { merge }) =>
    writeBlock(block, path, (color) => !next ? undefined : merge ? merge(typeof color === "string" ? color : "") : next), { editable: isEditing(), mixed }))
  return row
}

/** Strings are spaced ("， 。 ？"), numbers comma-separated ("201,1"). */
function listRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const row = palmRow("label", block, path, label, values)
  const { value, mixed } = sharedValue(values)
  const list = isPrimitiveList(value) ? value : []
  const spaced = list.some((item) => typeof item === "string") || palmInspectorKind([...block.targets[0], ...path.slice(0, -1)], path.at(-1)!) === "strings"
  row.append(fieldControl({ kind: "text", value: list.join(spaced ? " " : ",") }, label, (next) => {
    const parts = next.split(spaced ? /\s+/ : ",").map((part) => part.trim()).filter(Boolean)
    writeBlock(block, path, parts.length ? parts.map((part) => !spaced && Number.isFinite(Number(part)) ? Number(part) : part) : undefined)
  }, { editable: isEditing(), mixed }))
  return row
}

/** Prefixed number boxes for one value; only the edited box is written, so every model keeps its others. */
function partsRow(block: SxiBlock, path: string[], label: string, affixes: string[], values: Json[], parts: Array<number | undefined>, mixedParts: boolean[], update: (index: number, value: number, current: Json, model: number) => Json, tracking?: Tracking): HTMLElement {
  const row = palmRow("div", block, path, label, values, tracking)
  if (affixes.length === 4) row.dataset.stack = ""
  numberParts(row, label, affixes, parts.map((part, index) => mixedParts[index] || part === undefined ? "" : String(part)), (values, index) => {
    writeBlock(block, path, (current, model) => update(index, Number(values[index]), current, model))
  }, affixes.length === 4 ? 4 : undefined)
  row.querySelectorAll<HTMLInputElement>('input:not([type="range"])').forEach((input, index) => {
    if (mixedParts[index]) {
      input.placeholder = "混合"
    }
  })
  return row
}

function palmParts(values: Json[], read: (value: Json) => number[] | undefined, count: number): { parts: Array<number | undefined>; mixed: boolean[] } {
  const lists = values.map(read)
  const parts = Array.from({ length: count }, (_, index) => lists[0]?.[index])
  return { parts, mixed: parts.map((part, index) => lists.some((list) => list?.[index] !== part)) }
}

function pointRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const { parts, mixed } = palmParts(values, (value) => isPoint(value) ? value : undefined, 2)
  const affixes = SIZE_KEYS.has(path[path.length - 1]) ? ["W", "H"] : ["X", "Y"]
  return partsRow(block, path, label, affixes, values, parts, mixed, (index, value, current) => {
    const point = isPoint(current) ? [...current] : [0, 0]
    point[index] = value
    return point
  })
}

/** A rect is `[[x, y], [w, h]]`: one row for the position, one for the size; `fallback` fills a missing one. */
function rectRows(block: SxiBlock, path: string[], labels: [string, string], values: Json[], fallback?: Json[]): HTMLElement[] {
  const read = (value: Json) => isRect(value) ? [...value[0], ...value[1]] : undefined
  const { parts, mixed } = palmParts(values.map((value, index) => isRect(value) ? value : fallback?.[index]), read, 4)
  return [0, 1].map((half) => {
    // Each half tracks and resets only its own pair; a rect the model did not have is removed again.
    const tracking: Tracking = {
      key: half,
      saved: values.map((value) => isRect(value) ? value[half] : null),
      restore: (current, saved) => {
        if (saved === null || !isRect(current)) return saved === null ? undefined : current
        const next: Json[] = [...current]
        next[half] = saved
        return next
      },
    }
    const row = partsRow(block, path, labels[half], half ? ["W", "H"] : ["X", "Y"], values, parts.slice(half * 2, half * 2 + 2), mixed.slice(half * 2, half * 2 + 2), (index, value, current, target) => {
      const model = read(isRect(current) ? current : fallback?.[target]) ?? [0, 0, 0, 0]
      model[half * 2 + index] = value
      return [[model[0], model[1]], [model[2], model[3]]]
    }, tracking)
    row.dataset.documentKey = `${path.join(".")}.${half ? "size" : "origin"}`
    if (!values.some((value) => isRect(value)) && fallback) {
      for (const input of row.querySelectorAll<HTMLInputElement>('input:not([type="range"])')) {
        input.value = ""
        input.placeholder = "同按键"
      }
    }
    return row
  })
}

function insetsRow(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement {
  const read = (value: Json) => {
    const object = asObject(value)
    return object && isInsets(object) ? INSET_SIDES.map((side) => object[side] as number) : undefined
  }
  const { parts, mixed } = palmParts(values, read, 4)
  return partsRow(block, path, label, ["↑", "→", "↓", "←"], values, parts, mixed, (index, value, current) => {
    const sides = read(current) ?? [0, 0, 0, 0]
    sides[index] = value
    return { top: sides[0], left: sides[3], bottom: sides[2], right: sides[1] }
  })
}

function borderRangeRows(block: SxiBlock, path: string[], label: string, values: Json[]): HTMLElement[] {
  const control = palmRow("div", block, path, label, values)
  control.append(listToolbar({ create: {
    label: `添加${label}`, disabled: !isEditing(),
    run: () => writeBlock(block, path, (current) => [...Array.isArray(current) ? current : [], [0, 1]]),
  } }))
  const ranges = values.map((value) => Array.isArray(value) ? value : [])
  const rows = [control]
  for (let index = 0; index < Math.min(...ranges.map((value) => value.length)); index++) {
    const pairs = ranges.map((value) => value[index])
    const { parts, mixed } = palmParts(pairs, (value) => isPoint(value) ? value : undefined, 2)
    const row = partsRow(block, path, `${label} ${index + 1}`, ["起", "止"], values, parts, mixed, (part, value, current) => {
      const next = Array.isArray(current) ? [...current] : []
      const existing = next[index]
      const pair = isPoint(existing) ? [...existing] : [0, 1]
      pair[part] = value
      next[index] = pair
      return next
    }, { key: index, saved: pairs, restore: (current, saved) => {
      if (!Array.isArray(current) || index >= current.length) return current
      const next = [...current]
      if (saved === null || saved === undefined) next.splice(index, 1)
      else next[index] = saved
      return next
    } })
    row.append(listToolbar({ remove: {
      label: `删除${label} ${index + 1}`, disabled: !isEditing(),
      run: async () => {
        if (await confirmDeletion(`删除${label} ${index + 1}？`) && row.isConnected) writeBlock(block, path, (current) => Array.isArray(current) ? current.filter((_, at) => at !== index) : current)
      },
    } }))
    rows.push(row)
  }
  return rows
}

/** A style of `ss_1` (or a list of them) drawn as the shared style card. */
function styleRow(block: SxiBlock, path: string[], label: string, reference: string, values: Json[]): HTMLElement {
  const row = palmRow("label", block, path, label, values)
  const ids = (value: Json) => Array.isArray(value) ? value.map(String) : typeof value === "number" ? [String(value)] : []
  const { value, mixed } = sharedValue(values)
  const input = element("input")
  input.value = ids(value).join(",")
  input.placeholder = mixed ? "混合" : ""
  input.disabled = !isEditing()
  input.setAttribute("aria-label", label)
  if (block.keyForeground && reference === "FORE_STYLE") input.dataset.keyField = "FORE_STYLE"
  const listed = ["base_f", "base_fa"].includes(path[path.length - 1]) || Array.isArray(values.find((item) => item !== undefined))
  input.addEventListener("change", () => {
    // Native foreground animation arrays use 0 for an empty layer; keep later layers in place.
    const parts = input.value.split(",").map((part) => part.trim())
    const list = input.value.trim() ? (reference === "FORE_ANIM_STYLE" ? parts : parts.filter(Boolean)).map(Number) : []
    if (list.some((id) => !Number.isSafeInteger(id) || id < 0)) {
      showError(new Error("样式编号必须是非负整数"), label)
      return refreshSxiDocument()
    }
    writeBlock(block, path, list.length ? listed ? list : list[0] : undefined)
  })
  row.append(input)
  decorateStyleReferenceInput(input, reference)
  return row
}

function gestureMeaning(action: Json): string {
  const code = typeof action === "string" ? actionText(action) ?? "" : ""
  return /^F\d+$/.test(code) && code !== action ? actionDescription(code) : ""
}

/** A key's gesture list `[button, action, …]` with one button set, replaced or (empty) removed. */
function setGesture(current: Json, button: number, text: string): Json {
  const list = Array.isArray(current) ? [...current] : []
  const at = list.findIndex((item, index) => index % 2 === 0 && item === button)
  if (text) {
    if (at >= 0) list[at + 1] = actionValue(text)
    else list.push(button, actionValue(text))
  } else if (at >= 0) list.splice(at, 2)
  return list
}

function gestureAction(list: Json, button: number): Json {
  const items = Array.isArray(list) ? list : []
  for (let index = 0; index + 1 < items.length; index += 2) if (items[index] === button) return items[index + 1]
  return undefined
}

/** The gesture cross (DESIGN.md §10): tap in the middle, swipes around it, long-press below. */
export function gestureRows(block: SxiBlock, path: string[], values: Json[]): HTMLElement[] {
  const grid = element("div", "direction-editor inspector-gestures")
  grid.setAttribute("aria-label", "点击、滑动与长按动作")
  const cell = (button: number, tag: "label", name: string, label: string, icon?: string) => {
    const node = element(tag, icon ? "inspector-gesture" : "ui-field")
    const { value, mixed } = sharedValue(values.map((list) => gestureAction(list, button)))
    const caption = element("span")
    if (icon) {
      node.dataset.gesture = name
      caption.append(createIcon(icon, 14), label)
      node.append(caption)
    } else fieldCaption(node, `${path.join(".")}.${button}`, label)
    const actions = values.map((list) => gestureAction(list, button))
    trackRow(node, block, path, button, actions, (current, saved) => setGesture(current, button, saved === null || saved === undefined ? "" : String(saved)))
    const input = element("input")
    input.value = value === undefined ? "" : String(value)
    input.placeholder = mixed ? "混合" : "+"
    input.disabled = !isEditing()
    input.setAttribute("aria-label", `${label}动作`)
    input.addEventListener("change", () => writeBlock(block, path, (current) => setGesture(current, button, input.value.trim())))
    node.append(input)
    if (icon) {
      const meaning = element("small")
      meaning.textContent = gestureMeaning(value)
      node.append(meaning)
    }
    return node
  }
  grid.append(...CROSS.map(([button, name, label, icon]) => cell(button, "label", name, label, icon)))
  return [grid, ...OTHER_BUTTONS.map(([button, label]) => cell(button, "label", "", label))]
}

/** Fields a block shows, as paths: the base model `b` is opened up into its own fields. */
function blockPaths(block: SxiBlock, models: JsonObject[]): string[][] {
  const first = models[0] ?? {}
  const supported = palmInspectorModel(block.targets[0])
  const base = asObject(first.b) ?? asObject(supported.b)
  const paths = Object.keys(first).flatMap((key) => key === "b" && base ? Object.keys(base).map((base) => ["b", base]) : [[key]])
    .filter((path) => models.every((model) => sxiValue(model, path) !== undefined))
  for (const key of Object.keys(supported)) {
    const fields = key === "b" && asObject(supported.b) ? Object.keys(asObject(supported.b)!).map((base) => ["b", base]) : [[key]]
    for (const field of fields) if (!paths.some((path) => path.join(".") === field.join("."))) paths.push(field)
  }
  for (const expected of block.expect ?? []) {
    if (!paths.some((path) => path.join(".") === expected)) paths.push(expected.split("."))
  }
  const named = (path: string[]) => path.join(".")
  const kept = paths.filter((path) => !block.omit?.includes(named(path)) && !block.omit?.includes(path[0]))
  return block.only ? block.only.flatMap((name) => kept.filter((path) => named(path) === name)) : kept
}

/** Rows for one block, plus blocks for the nested models it holds. */
function blockRows(block: SxiBlock, skin: JsonObject, showPreview?: boolean): { rows: HTMLElement[]; nested: SxiBlock[] } {
  const models = block.targets.map((target) => asObject(sxiValue(skin, target)) ?? {})
  const rows: HTMLElement[] = []
  const nested: SxiBlock[] = []
  const paths = blockPaths(block, models)
  const textStyle = block.targets[0].at(-1) === "s_1" && !models.some(model => model.for_back === true)
  const textKeys = { text: "text", font: "f_n", size: "f_s", weight: "f_w", color: "c_normal", pressed: "c_hl" } as const
  const used = new Set<string>()
  if (textStyle && appState.previewLayerPressed && foregroundSlot(inspectorPreviewLayer()) !== undefined) {
    used.add("c_normal")
    if (!paths.some(path => path[0] === "c_hl")) paths.push(["c_hl"])
  }
  if (textStyle) rows.push(...typographyRows({
    fields: Object.fromEntries(Object.entries(textKeys).filter(([, key]) => !used.has(key) && paths.some(path => path.join(".") === key)).map(([attribute, key]) => {
      used.add(key)
      return [attribute, { key, values: models.map(model => model[key] === undefined ? "" : ["f_s", "f_w"].includes(key) ? numberText(model[key]) ?? String(model[key]) : String(model[key])) }]
    })), fonts: skinFontChoices(), editable: isEditing(), showPreview,
    write: (key, value, merge) => writeBlock(block, [key], current => !value ? undefined : merge ? merge(typeof current === "string" ? current : "") : ["f_s", "f_w"].includes(key) ? numberValue(value) : value),
    track: (row, keys) => {
      if (keys.length === 1) trackRow(row, block, keys, "", models.map(model => model[keys[0]]))
      else trackRow(row, block, [], keys, models.map(model => Object.fromEntries(keys.map(key => [key, model[key] ?? null]))), (current, saved) => {
        const restored = { ...asObject(current) }
        for (const key of keys) {
          const value = asObject(saved)?.[key]
          if (value === null || value === undefined) delete restored[key]
          else restored[key] = value
        }
        return restored
      })
    },
  }))
  for (const path of paths) {
    if (used.has(path.join("."))) continue

    const key = path[path.length - 1]
    const label = (block.targets[0].at(-1) === "s_5" ? PALM_ANIMATION_EVENTS.find(([event]) => event === key)?.[1] : undefined) ?? palmFieldLabel(key)
    const values = models.map((model) => sxiValue(model, path))
    const sample = values.find((value) => value !== undefined && value !== null)
    const kind = sample === undefined ? palmInspectorKind([...block.targets[0], ...path.slice(0, -1)], key) : undefined
    const supported = sxiValue(palmInspectorModel(block.targets[0]), path)
    const border = block.targets[0].at(-1) === "bd" && path[0] === "b"
    const reference = border && key === "a" ? "BACK_ANIM_STYLE" : palmStyleReference(key)
    const collection = palmInspectorCollection(block.targets[0], key)
    if (key === "v" && ["key_fix", "fix"].includes(String(block.targets[0].at(-2)))) rows.push(...gestureRows(block, path, values))
    else if (collection) {
      const entries = collection === "array" ? Array.isArray(sample) ? sample.map((_, index) => index) : [] : Object.keys(asObject(sample) ?? {})
      const control = palmRow("div", block, path, label, values)
      control.append(listToolbar({ create: {
        label: `添加${palmFieldLabel(key)}`, disabled: !isEditing(),
        run: () => writeBlock(block, path, (current) => {
          if (collection === "array") return [...Array.isArray(current) ? current : [], {}]
          const dictionary = asObject(current) ?? {}
          const id = String(Math.max(0, ...Object.keys(dictionary).filter((item) => /^\d+$/.test(item)).map(Number)) + 1)
          return { ...dictionary, [id]: {} }
        }),
      } }))
      rows.push(control)
      for (const entry of entries) nested.push({
        draft: block.draft,
        targets: block.targets.map((target) => [...target, ...path, entry]),
        title: `${palmFieldLabel(key)} ${typeof entry === "number" ? entry + 1 : entry}`, code: `${key}.${entry}`,
        remove: () => writeBlock(block, path, (current) => {
          if (Array.isArray(current) && typeof entry === "number") return current.filter((_, index) => index !== entry)
          const dictionary = { ...asObject(current) }
          delete dictionary[entry]
          return dictionary
        }),
      })
    } else if (border && key === "r") rows.push(...borderRangeRows(block, path, label, values))
    else if (reference && (sample === undefined || typeof sample === "number" || isPrimitiveList(sample))) rows.push(styleRow(block, path, label, reference, values))
    else if (isRect(sample) || key === "rect" || key === "hit_rect") {
      const fallback = key === "hit_rect" ? models.map((model) => model.rect) : undefined
      const labels: [string, string] = key === "rect" ? ["位置", "尺寸"] : key === "hit_rect" ? ["触摸位置", "触摸尺寸"] : [`${label}位置`, `${label}尺寸`]
      rows.push(...rectRows(block, path, labels, values, fallback))
    } else if (isPoint(sample) && !LIST_KEYS.has(key) || kind === "point") rows.push(pointRow(block, path, label, values))
    else if (isInsets(sample ?? null) || kind === "insets") rows.push(insetsRow(block, path, label, values))
    else if (typeof sample === "boolean" || kind === "switch") rows.push(switchRow(block, path, label, values))
    else if (typeof sample === "number" || kind === "number") rows.push(numberRow(block, path, label, values))
    else if (isColorKey(key) && (sample === undefined || typeof sample === "string" && PALM_COLOR.test(sample))) rows.push(palmColorRow(block, path, label, values))
    else if (isPrimitiveList(sample) || kind === "list" || kind === "strings") rows.push(listRow(block, path, label, values))
    else if (asObject(sample) || sample === undefined && asObject(supported)) {
      nested.push({ targets: block.targets.map((target) => [...target, ...path]), title: label, code: path.join(".") })
    } else if (/^path_[123]$/.test(key) && block.targets[0].at(-1) === "s_4") {
      const row = palmRow("div", block, path, label, values)
      row.classList.add("style-reference-field")
      const value = sharedValue(values)
      const filename = typeof value.value === "string" ? value.value : ""
      row.append(fieldControl({ kind: "sound", value: filename, files: soundResourcePaths(appState.archive?.names() ?? [], theme.value, orientation.value).map(path => path.split("/").pop()!),
        sample: keySoundSample(filename || undefined, soundPathForFilename(appState.archive?.names() ?? [], theme.value, orientation.value, filename)),
      }, label, next => writeBlock(block, path, () => next || undefined), { editable: isEditing(), mixed: value.mixed }))
      rows.push(row)
    } else if (typeof sample === "string" || sample === undefined) rows.push(textRow(block, path, label, values))
    else if (Array.isArray(sample)) {
      const length = Math.min(...values.map((value) => Array.isArray(value) ? value.length : 0))
      for (let index = 0; index < length; index += 1) {
        nested.push({ targets: block.targets.map((target) => [...target, ...path, index]), title: `${label} ${index + 1}`, code: `${path.join(".")}[${index}]` })
      }
    }
  }
  return { rows, nested }
}

function palmBlockHeading(title: string, code?: string): HTMLElement {
  const heading = element("h4", "inspector-block-heading")
  const name = element("span")
  name.textContent = title
  heading.append(name)
  if (code) {
    const codeNode = element("code")
    codeNode.textContent = code
    heading.append(codeNode)
  }
  return heading
}

/** One inspector group (a rail entry): blocks under one title, nested models as further subsections. */
export function renderSxiGroup(label: string, blocks: SxiBlock[], options: { code?: string; extra?: HTMLElement[]; typographyPreview?: boolean } = {}): HTMLElement | undefined {
  // Reading only: the parse is shared with the canvas (edits go through editSxi on their own copy).
  const skin = blocks[0]?.draft?.skin ?? openPalmSkin()
  if (!skin) return
  const group = section(label, options.extra, { code: options.code })
  const queue = [...blocks]
  const many = blocks.length > 1
  let shown = Boolean(options.extra?.length)
  for (let block = queue.shift(); block; block = queue.shift()) {
    const { rows, nested } = blockRows(block, skin, options.typographyPreview)
    queue.push(...nested)
    if (!rows.length && !block.note) continue
    const subsection = element("div", "ui-subsection")
    if (block.title && (many || nested.length || !blocks.includes(block) || block.title !== label)) subsection.append(palmBlockHeading(block.title, block.code))
    if (block.remove) subsection.append(listToolbar({ remove: { label: `删除${block.title}`, run: async () => { if (await confirmDeletion(`删除${block.title}？`) && subsection.isConnected) block.remove?.() }, disabled: !isEditing() } }))
    if (block.note) {
      const note = element("p", "inspector-group-subtitle")
      note.textContent = block.note
      subsection.append(note)
    }
    subsection.append(...rows)
    group.append(subsection)
    shown = true
  }
  return shown ? group : undefined
}
