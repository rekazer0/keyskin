// Property rows for Sogou INI sections: image pairs drawn as style cards, colours, four-part rectangles
// and plain values. Every row writes straight to its Sogou file and is one undo step.

import { drawVisualPreview, skinImageBitmap, type Visual } from "../atlas.ts"
import { uniqueCopyBase } from "../bytes.ts"
import { IniDocument } from "../ini.ts"
import { SSF_ANIM_CHOICES, ssfFieldLabel, ssfSectionLabel } from "../ssf/ssf-labels.ts"
import { parseSsfImage, SsfPackage, type SsfStretch } from "../ssf/ssf-package.ts"
import { freeSectionName } from "../ssf/ssf-parts.ts"
import { strToU8 } from "fflate"
import { mirrorSsfEdit, ssfResolutionOf, ssfResolutionTwins } from "../ssf/ssf-resolutions.ts"
import type { TileSlice } from "../tiles.ts"
import { setSourceValue } from "./config-context"
import { commitBatch, commitBytes, commitText, groupUndoChanges, isEditing, updateDirty } from "./edit-history"
import { populateKeyInspector } from "./key-inspector"
import { refreshPreview } from "./preview-render"
import { openImageResourceChooser } from "./resource-entry"
import { sourceEditPath } from "./format-modules"
import { ssfDocument, ssfPackage, ssfTheme, stateImage, withFile } from "./ssf-documents"
import { appState } from "./state"
import { ensurePngExtension } from "./skin-path"
import { styleKindIcon, styleReferenceAddButton, styleReferenceCard } from "../style-card"
import { actionButton, disclosure, element, iconButton, pickFiles } from "../dom-element.ts"
import { sanitizeFontFileName, uniqueFontFileName } from "../font-files.ts"
import { type Change } from "../history.ts"
import { showError, showStatus } from "./file-operations"
import { skinFontChoices } from "./font-choices"
import { typographyRows } from "./typography"
import { bindFieldReset, fieldCaption, fieldControl, numberParts, section } from "./property-rows"
import { openSsfImageStylePicker, ssfMediaField } from "./ssf-media-fields"
import { ssfBacklightClipChoices } from "./ssf-backlight-editor"
import { ssfBacklightMapBoardKind } from "../ssf/ssf-backlight.ts"
import { refreshNativeScenes } from "./native-preview"
import { inspectorPreviewLayer, preview } from "./canvas-interaction"

type SsfEntry = { key: string; value: string }

/** State images follow NORMAL / PRESSED only when the whole image value, including its band, matches. */
const LINKED_STATES: Record<string, string[]> = { NORMAL: ["DISABLED", "NORMAL_ON"], PRESSED: ["PRESSED_ON"] }
const IMAGE_STATES = ["NORMAL", "PRESSED", "DISABLED", "NORMAL_ON", "PRESSED_ON", "FOCUSED"]
const IMAGE_FIELDS = new Set([...IMAGE_STATES, "BG_IMAGE", "ICON", "ICON_PRESSED", "IMG", "pic_path", "keyboard_bg", "preview_square", "preview_comp"])
const QUADS: Record<string, string[]> = {
  FG_RECT: ["←", "↑", "→", "↓"],
  ICON_RECT: ["←", "↑", "→", "↓"],
  LABEL_POSITION: ["←", "↑", "→", "↓"],
  MINOR_LABEL_POSITION: ["←", "↑", "→", "↓"],
  MARGINS: ["←", "↑", "→", "↓"],
  PADDINGS: ["←", "↑", "→", "↓"],
}
const COLOR_VALUE = /^(?:0x|#)?([0-9a-f]{6}|[0-9a-f]{8})$/i
const NUMERIC_FIELDS = new Set(["TYPE", "LABEL_HORIZONTAL_OFFSET", "MINOR_LABEL_HORIZONTAL_OFFSET", "POPUP_OFFSET_VERTICAL", "LOOP_TYPE", "START", "END", "loop_count", "DECO_ANIM_NUMBER", "time_delay", "pop_start_times", "cands_delay", "scene_type", "theme_bg_type", "DURATION", "START_DELAY", "REPEAT_COUNT", "ALPHA", "RATE_W", "RATE_H", "RATE_KEY_W", "RATE_KEY_H"])

/**
 * Applies `change` to one Sogou file as a single undo step, then redraws the canvas from the edited
 * skin right away (the inspector is not typing, so it skips the preview's debounce).
 */
export function editSsfFile(path: string, change: (document: IniDocument) => void): void {
  editTargets([{ path, section: "" }], change)
}

export function editSsfFiles(paths: string[], change: (document: IniDocument, path: string) => void): boolean {
  return editTargets(paths.map(path => ({ path, section: "" })), (document, target) => change(document, target.path))
}

type TextChange = Extract<Change, { kind: "text" }>

/** A section rows write to; `create` is what a missing section starts with (RootView needs BG_STYLE). */
type SsfLocation = { path: string; section: string; create?: SsfEntry[]; bind?: { section: string; key: string } }

function editTargets(targets: SsfLocation[], change: (document: IniDocument, target: SsfLocation) => void, refreshInspector = true, previewOnly = false): boolean {
  const archive = appState.archive
  if (!archive || archive.format !== "ssf" || !isEditing()) return false
  const changes = [...new Set(targets.map((target) => target.path))].flatMap((path) => {
    const before = archive.isText(path) ? archive.getText(path) : ""
    const document = IniDocument.parse(before)
    for (const target of targets.filter((target) => target.path === path)) {
      const previous = document.toString()
      change(document, target)
      if (target.bind && document.toString() !== previous && document.entries(target.section).length) {
        setSsfValue(document, target.bind.section, target.bind.key, withFile(document.get(target.bind.section, target.bind.key), target.section))
      }
    }
    const after = document.toString()
    return before === after ? [] : [{ kind: "text" as const, path, before, after }]
  })
  if (previewOnly) {
    const pkg = ssfPackage()
    if (pkg) refreshNativeScenes(SsfPackage.fromFiles(new Map([...pkg.files, ...changes.map(({ path, after }) => [path, strToU8(after)] as const)])))
    return false
  }
  if (!changes.length) return false
  const all: TextChange[] = [...changes, ...resolutionTwins(changes)]
  if (all.length === 1) commitText(all[0].path, all[0].before, all[0].after)
  else commitBatch(all)
  if (changes.some((change) => change.path === appState.selectedPath)) appState.selectedDocument = ssfDocument(appState.selectedPath)
  const source = changes.find((change) => change.path === sourceEditPath())
  if (source) setSourceValue(source.after)
  refreshPreview()
  if (refreshInspector) populateKeyInspector()
  updateDirty()
  return true
}

function writeValue(targets: SsfLocation[], key: string, value: string): void {
  editTargets(targets, (document, target) => setSsfValue(document, target.section, key, value, target.create))
}

/** Sets a value, adding the section (with `create` first) at the end of the file when it does not exist yet. */
export function setSsfValue(document: IniDocument, section: string, key: string, value: string, create: readonly SsfEntry[] = []): void {
  if (document.sections().includes(section)) {
    // A sparse view section still needs the parser's required defaults on its first edit.
    for (const entry of create) if (entry.key !== key && document.get(section, entry.key) === undefined) document.set(section, entry.key, entry.value)
    document.set(section, key, value)
  } else document.appendSection(section, [...create.filter((entry) => entry.key !== key), { key, value }])
}

/** One value per key: duplicate sections are read like IniDocument.get, the first definition wins. */
export function ssfEntries(path: string, section: string): SsfEntry[] {
  const seen = new Set<string>()
  return ssfDocument(path).entries(section).flatMap(({ key, value }) => {
    if (seen.has(key)) return []
    seen.add(key)
    return [{ key, value }]
  })
}

/** The image a Sogou value names, fitted whole into a thumbnail. */
async function imageVisual(value: string | undefined): Promise<Visual | undefined> {
  const ref = parseSsfImage(value)
  const bytes = ref && ssfPackage()?.file(ssfTheme(), ref.file)
  const image = bytes && await skinImageBitmap(bytes)
  return image ? { image, source: [0, 0, image.width, image.height] } : undefined
}

function caption(row: HTMLElement, key: string, label = ssfFieldLabel(key)): void {
  fieldCaption(row, key, label, key === "POPUP_OFFSET_VERTICAL" ? `气泡垂直偏移（${key}）` : undefined)
}

/** Replace one state's file while preserving each target's own stretch band and linked states. */
function replaceImage(targets: SsfLocation[], key: string, file: string): void {
  editTargets(targets, (document, { section, create }) => {
    const current = stateImage(document, section, key)
    for (const linked of [key, ...LINKED_STATES[key] ?? []]) {
      const old = document.get(section, linked)
      if (linked === key || old !== undefined && old === current) setSsfValue(document, section, linked, withFile(old ?? current, file), create)
    }
  })
}

function chooseImage(targets: SsfLocation[], key: string): void {
  if (!isEditing()) return
  openImageResourceChooser((resourceID) => replaceImage(targets, key, ensurePngExtension(resourceID)))
}

function bandOfSlice(slice: TileSlice | undefined): SsfStretch | undefined {
  return slice?.inner && slice.inner[2] > 0 && slice.inner[3] > 0
    ? [slice.inner[0], slice.inner[0] + slice.inner[2], slice.inner[1], slice.inner[1] + slice.inner[3]]
    : undefined
}

function editImage(targets: SsfLocation[], key: string, reference?: CardReference, allStyles?: () => void): void {
  if (!isEditing()) return
  const archive = appState.archive
  const { path, section } = targets[0]
  const current = stateImage(ssfDocument(path), section, key)
  const ref = parseSsfImage(current)
  const imagePath = ref && ssfPackage()?.path(ssfTheme(), ref.file)
  if (!archive || !imagePath || !archive.isImage(imagePath)) {
    chooseImage(targets, key)
    return
  }
  const label = `${ssfFieldLabel(key)}图片`
  void import("./style-reference-editor").then(({ openSsfAtlasReferenceEditor }) => openSsfAtlasReferenceEditor({
    label,
    path: imagePath,
    initialStretch: ref?.stretch,
    allStyles: allStyles ?? (() => chooseImage(targets, key)),
    commitStretch: (slice) => {
      const band = bandOfSlice(slice)
      let changed = false
      editTargets(targets, (document, target) => {
        const before = document.toString()
        const old = stateImage(document, target.section, key)
        const linked = (LINKED_STATES[key] ?? []).filter((state) => document.get(target.section, state) === old)
        for (const state of [key, ...linked]) {
          const file = parseSsfImage(stateImage(document, target.section, state))?.file
          if (file) setSsfValue(document, target.section, state, band ? [file, ...band].join(",") : file, target.create)
        }
        if (document.toString() !== before) changed = true
      }, false)
      return changed
    },
    saveAs: reference && targets.length === 1 ? (slice, editedBytes) => {
      if (appState.archive !== archive || !isEditing()) return "当前皮肤已切换"
      try {
        groupUndoChanges(() => {
          let nextFile = ref!.file
          if (editedBytes) {
            const directory = imagePath.slice(0, imagePath.lastIndexOf("/") + 1)
            const stem = imagePath.slice(directory.length).replace(/\.[^.]+$/, "")
            nextFile = `${uniqueCopyBase(stem, candidate => Boolean(archive.getBytes(`${directory}${candidate}.png`)))}.png`
            commitBytes(`${directory}${nextFile}`, undefined, editedBytes)
          }
          const band = bandOfSlice(slice)
          const value = band ? [nextFile, ...band].join(",") : nextFile
          const entries = ssfEntries(path, section)
          const currentVal = stateImage(ssfDocument(path), section, key)
          const nextSection = freeSectionName(ssfDocument(path), `${section}_copy`)
          editTargets([{ path, section: nextSection }, { path: reference.path, section: reference.section }], (document, target) => {
            if (target.path === path && target.section === nextSection) {
              document.appendSection(nextSection, entries)
              const linked = (LINKED_STATES[key] ?? []).filter((state) => document.get(nextSection, state) === currentVal)
              for (const state of [key, ...linked]) setSsfValue(document, nextSection, state, value)
            } else if (target.path === reference.path && target.section === reference.section) {
              setSsfValue(document, reference.section, reference.key, withFile(document.get(reference.section, reference.key), nextSection))
            }
          })
        })
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    } : undefined,
  })).catch(error => showError(error, "加载切片编辑器"))
}

type CardReference = { path: string; section: string; key: string }

function stateCaptionInput(label: string, key: string, targets: SsfLocation[], stateLabel: string): HTMLInputElement {
  const { path, section } = targets[0]
  const document = ssfDocument(path)
  const own = document.get(section, key)
  const value = stateImage(document, section, key)
  const file = parseSsfImage(value)?.file
  const inherited = stateLabel === "按下" && !own
  const name = element("input", "ui-style-ref-name")
  name.dataset.stateKey = key
  name.value = inherited ? "" : file ?? ""
  name.placeholder = inherited && file ? "同正常" : "未设置"
  name.disabled = !isEditing()
  name.spellcheck = false
  name.title = `${path} · [${section}] ${key}`
  name.setAttribute("aria-label", `${stateLabel}${label}文件名`)
  name.addEventListener("change", () => {
    const image = parseSsfImage(name.value.trim())
    if (image) replaceImage(targets, key, image.file)
    else if (!name.value.trim() && stateLabel === "按下") editTargets(targets, (doc, target) => { doc.remove(target.section, key) })
    else name.value = inherited ? "" : file ?? ""
  })
  return name
}

/** A Sogou field that names another image section: stacked full-width normal/pressed previews with filenames below. */
function referenceCard(label: string, reference: CardReference, target: SsfLocation, targets: SsfLocation[] = [target]): HTMLElement {
  const pressed = appState.previewLayerPressed && Boolean(inspectorPreviewLayer())
  const owner = ssfDocument(reference.path)
  const section = owner.get(reference.section, reference.key)?.split(",")[0] ?? ""
  const name = element("input", "ui-style-ref-name")
  name.dataset.referenceSection = "true"
  name.value = section
  name.placeholder = "未设置"
  name.disabled = !isEditing()
  name.readOnly = pressed
  name.spellcheck = false
  name.setAttribute("aria-label", label)
  const commit = (next: string) => editTargets([{ path: reference.path, section: reference.section }], (document, target) => {
    if (next) setSsfValue(document, target.section, reference.key, withFile(document.get(target.section, reference.key), next))
    else document.remove(target.section, reference.key)
  })
  name.addEventListener("change", () => commit(name.value.trim()))
  const choose = () => {
    const archive = appState.archive
    openSsfImageStylePicker(target.path, reference.key, section, id => {
      if (appState.archive === archive && id !== section) commit(id)
    })
  }
  const image = ssfDocument(target.path)
  const stateKeys = pressed ? ["PRESSED"] : ["NORMAL", "PRESSED"]
  const states = stateKeys.map((key) => {
    const stateLabel = key === "PRESSED" ? "按下" : "正常"
    return {
      label: `编辑${stateLabel}图片`,
      draw: async (canvas: HTMLCanvasElement) => drawVisualPreview(canvas, [await imageVisual(stateImage(image, target.section, key))], false),
      onClick: (modifier: boolean) => modifier ? chooseImage(targets, key) : editImage(targets, key, reference, choose),
      caption: stateCaptionInput(label, key, targets, stateLabel),
    }
  })
  const row = element("div", "ui-field style-reference-field")
  caption(row, reference.key, label)
  row.append(styleReferenceCard({
    name, kind: styleKindIcon("image"), layout: "stacked", metaHost: row.firstElementChild as HTMLElement,
    reference: pressed ? undefined : { label: "更换样式", run: choose }, states, disabled: !isEditing(),
    previewActions: [...pressed ? [] : [{ label: "更换样式", run: choose }], ...stateKeys.flatMap((key, index) => [
      { label: `编辑${key === "PRESSED" ? "按下" : "正常"}图片`, run: () => states[index].onClick(false) },
      { label: `更换${key === "PRESSED" ? "按下" : "正常"}图片`, run: () => states[index].onClick(true) },
    ])], remove: pressed ? undefined : {
      label: `移除${label}`,
      run: () => editTargets([{ path: reference.path, section: reference.section }], (document, target) => document.remove(target.section, reference.key)),
    },
  }))
  return row
}

/**
 * Stacked SSF image card: normal and pressed previews fill the card width with each image filename underneath.
 */
function imageCard(label: string, keys: readonly string[], targets: SsfLocation[]): HTMLElement {
  const { path, section } = targets[0]
  const document = ssfDocument(path)
  const row = element("div", "ui-field style-reference-field")
  caption(row, keys.join(" "), label)
  const states = keys.map((key) => {
    const own = document.get(section, key)
    const value = stateImage(document, section, key)
    const file = parseSsfImage(value)?.file
    const stateLabel = /PRESSED/.test(key) ? "按下" : keys.length > 1 ? "正常" : ""
    return {
      label: `编辑${stateLabel}${label}：${file ?? "未设置"}${own ? "" : "（沿用正常图片）"}`,
      draw: async (canvas: HTMLCanvasElement) => drawVisualPreview(canvas, [await imageVisual(value)], false),
      onClick: (modifier: boolean) => modifier ? chooseImage(targets, key) : editImage(targets, key),
      caption: stateCaptionInput(label, key, targets, stateLabel),
    }
  })
  const configured = targets.some(target => keys.some(key => parseSsfImage(stateImage(ssfDocument(target.path), target.section, key))?.file))
  if (configured) row.append(styleReferenceCard({
    name: [], kind: styleKindIcon("image"), layout: "stacked", states, disabled: !isEditing(),
    previewActions: states.flatMap((state, index) => [
      { label: `编辑${keys.length > 1 ? index === 0 ? "正常" : "按下" : ""}${label}`, run: () => state.onClick(false) },
      { label: `更换${keys.length > 1 ? index === 0 ? "正常" : "按下" : ""}${label}`, run: () => state.onClick(true) },
    ]),
  }))
  else row.firstElementChild?.append(styleReferenceAddButton(`添加${label}`, () => chooseImage(targets, keys[0]), !isEditing()))
  return row
}

function ssfNumberParts(row: HTMLElement, key: string, affixes: string[], values: string[], onChange: (values: string[]) => void): void {
  numberParts(row, ssfFieldLabel(key), affixes, values, onChange, affixes.length === 4 && key !== "FG_RECT" ? 4 : undefined)
}

/**
 * A colour as Sogou reads it: `Long.decode` on `0xAARRGGBB` (theme/parse/utils/f.java). Six digits or a
 * `#` would decode with alpha 0, so the colour field always writes all eight digits; each target keeps
 * the part of its own colour that was not edited.
 */
function colorField(key: string, value: string, targets: SsfLocation[]): HTMLElement {
  const values = targets.map(({ path, section }) => ssfDocument(path).get(section, key) ?? "")
  // The block tracks and resets its rows itself (renderBlock), so this builds the row around the bare control.
  const row = element("div", "ui-field")
  caption(row, key)
  row.append(fieldControl({ kind: "color", value, codec: "0xargb" }, ssfFieldLabel(key), (next, { merge }) => editTargets(targets, (document, target) => {
    if (!next) document.remove(target.section, key)
    else setSsfValue(document, target.section, key, merge ? merge(document.get(target.section, key) ?? "") : next, target.create)
  }), { editable: isEditing(), mixed: values.some((item) => item !== values[0]) }))
  return row
}

/** SET_PRESSED uses 1 / 0. */
function switchField(key: string, value: string, targets: SsfLocation[]): HTMLElement {
  const row = element("label", "ui-field")
  caption(row, key)
  const on = "1"
  row.append(fieldControl({ kind: "switch", checked: value.trim() === on }, ssfFieldLabel(key), (checked) => editTargets(targets, (document, target) => {
    setSsfValue(document, target.section, key, checked ? on : "0", target.create)
  }), { editable: isEditing() }))
  return row
}

function textField(key: string, value: string, targets: SsfLocation[]): HTMLElement {
  const row = element("label", "ui-field")
  caption(row, key)
  const write = (next: string) => writeValue(targets, key, next)
  const numeric = NUMERIC_FIELDS.has(key) && (/^-?\d+(?:\.\d+)?$/.test(value) || !value)
  const step = value.includes(".") ? undefined : 1
  row.append(numeric
    ? fieldControl({ kind: "number", value, step }, ssfFieldLabel(key), write, { editable: isEditing() })
    : fieldControl({ kind: "text", value }, ssfFieldLabel(key), write, { editable: isEditing() }))
  return row
}

/** 按配置含义选共享控件；未知值保留为自定义选项或原始文本，查看时不补写默认值。 */
function ssfConfigField(key: string, value: string, targets: SsfLocation[]): HTMLElement | undefined {
  const values = targets.map(({ path, section }) => ssfDocument(path).get(section, key) ?? "")
  const mixed = values.some(item => item !== values[0])
  const row = element("div", "ui-field")
  const boardKind = targets[0]?.path === "op.ini" ? ssfBacklightMapBoardKind(ssfDocument(targets[0].path), targets[0].section) : undefined
  caption(row, key, ssfFieldLabel(key, boardKind))
  if (targets[0]?.path === "op.ini" && /^animation_key_-?\d+$/.test(key)) {
    const document = ssfDocument("op.ini")
    const options = ssfBacklightClipChoices(document, targets[0].section)
    row.append(fieldControl({ kind: "choice", value, options, layout: "select", unset: true }, ssfFieldLabel(key, boardKind),
      next => {
        if (next) writeValue(targets, key, next)
        else editTargets(targets, (doc, target) => doc.remove(target.section, key))
      }, { editable: isEditing(), mixed }))
    return row
  }
  if (["LABEL_VISIBLE", "MINOR_LABEL_VISIBLE"].includes(key) && values.every(item => ["", "0", "1"].includes(item.trim()))) {
    row.append(fieldControl({ kind: "switch", checked: value.trim() !== "0" }, ssfFieldLabel(key),
      checked => writeValue(targets, key, checked ? "1" : "0"), { editable: isEditing(), mixed }))
    return row
  }
  const choices = key === "BG_STYLE" ? [["1", "图片"], ["2", "纯色"]] as const
    : key === "LABEL_ORIENTATION" ? [["0", "竖排"], ["1", "横排"]] as const
    : /(?:^|\/)anim\.ini$/i.test(targets[0]?.path ?? "") ? SSF_ANIM_CHOICES[key] : undefined
  const reference = ["LABEL_STYLE", "MINOR_LABEL_STYLE", "TEXT_STYLE", "TEXT_HIGHLIGHT_STYLE"].includes(key)
  if (!choices && !reference) return
  const document = ssfDocument(targets[0].path)
  const styles = [...document.sections(), ...targets.flatMap(target => target.create?.map(entry => entry.value) ?? [])]
  const options = choices ?? [...new Set(styles)].filter(section => /^TextStyle(?:_|$)/.test(section)
    || document.entries(section).some(entry => ["TEXT_COLOR", "TEXT_SIZE", "TYPEFACE", "BOLD"].includes(entry.key))).map(section => [section, ssfSectionLabel(section)] as const)
  row.append(fieldControl({ kind: "choice", value, options, layout: reference ? "select" : undefined, unset: reference }, ssfFieldLabel(key),
    next => {
      if (next) writeValue(targets, key, next)
      else editTargets(targets, (document, target) => document.remove(target.section, key))
    }, { editable: isEditing(), mixed }))
  return row
}

/** One row for any Sogou value, chosen by its definition before falling back to raw text. */
function ssfField(entry: SsfEntry, targets: SsfLocation[]): HTMLElement {
  const { key, value } = entry
  const media = ssfMediaField(targets[0].path, key, value || targets.slice(1).map(target => ssfDocument(target.path).get(target.section, key)).find(Boolean) || "", next => editTargets(targets, (document, target) => {
    if (next) setSsfValue(document, target.section, key, next, target.create)
    else document.remove(target.section, key)
  }))
  if (media) return media
  const quad = QUADS[key]
  const parts = value.split(",").map((part) => part.trim())
  if (quad && (!value || parts.length === quad.length && parts.every((part) => part !== "" && Number.isFinite(Number(part))))) {
    const row = element("div", "ui-field")
    row.dataset.stack = ""
    caption(row, key)
    ssfNumberParts(row, key, quad, value ? parts : quad.map(() => ""), (values) => editTargets(targets, (document, target) => {
      const current = document.get(target.section, key)?.split(",") ?? (/POSITION|RECT/.test(key) ? ["0", "0", "1", "1"] : ["0", "0", "0", "0"])
      setSsfValue(document, target.section, key, values.map((value, index) => value || current[index]).join(","), target.create)
    }))
    return row
  }
  if (key === "SET_PRESSED" || key === "ANIM_FLAG") return switchField(key, value, targets)
  const config = ssfConfigField(key, value, targets)
  if (config) return config
  if (/COLOR/i.test(key) && (COLOR_VALUE.test(value.trim()) || !value)) return colorField(key, value, targets)
  if (parseSsfImage(value) || !value && IMAGE_FIELDS.has(key)) return imageCard(ssfFieldLabel(key), [key], targets)
  return textField(key, value, targets)
}

export type SsfBlock = {
  path: string
  section: string
  /** Subheading; defaults to the section's Chinese name. */
  title?: string
  /** Keys shown elsewhere (in a card above) and left out of the rows. */
  omit?: string[]
  /** When set, the only keys this block shows; the rest of the section belongs to another group. */
  only?: string[]
  /** Entries a missing section is created with by its "添加" button (none: the block shows its note and actions only); without a template a missing block is skipped. */
  template?: SsfEntry[]
  note?: string
  actions?: HTMLElement[]
  /** The field naming this block's image section, editable in its card. */
  reference?: CardReference
  /** Standard Baidu-style unconfigured style reference row (`label` + right-aligned `plus` button). */
  emptyAdd?: { key: string; label: string; run(): void }
  /** Keys offered even when the section (or the key) is missing; the first write creates them. */
  expect?: string[]
  /** Entries a missing section starts with when one of its rows is first written. */
  create?: SsfEntry[]
  /** A missing style is bound to its key only when a field is first edited. */
  bind?: SsfLocation["bind"]
  /** Matching sections of the other selected keys. */
  peers?: SsfLocation[]
}

/** Imports a .ttf / .otf into default/ and points every target's TYPEFACE at it, as one undo step. */
function ssfFontImportButton(targets: SsfLocation[]): HTMLButtonElement {
  const button = iconButton("upload", "导入字体文件", () => {
    void pickFiles({ accept: ".ttf,.otf" }).then(([file]) => {
      if (file) void importSsfFont(file, targets)
    })
  })
  button.disabled = !isEditing()
  return button
}

/**
 * The same edits in the skin's other resolution folders: the phone installs only the folder nearest
 * its screen width, so an edit made in the 1080 copy alone never reaches a 720 phone.
 */
function resolutionTwins(changes: readonly TextChange[]): TextChange[] {
  const archive = appState.archive!
  const names = archive.names()
  const present = new Set(names)
  const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)
  const inLook = (path: string, file: string) => present.has(`${folderOf(path)}${file}`) || present.has(`${ssfResolutionOf(path)}/${file}`)
  const dayStatus = ssfPackage()?.folder("light").split("/")[1] || undefined
  const edited = new Set(changes.map((change) => change.path))
  const twins = new Map<string, { before: string; after: string }>()
  for (const change of changes) {
    for (const twin of ssfResolutionTwins(names, change.path, dayStatus)) {
      if (edited.has(twin)) continue
      const before = twins.get(twin)?.after ?? archive.getText(twin)
      const copy = {
        scale: ssfResolutionOf(twin)! / ssfResolutionOf(change.path)!,
        sharedImage: (file: string) => !inLook(change.path, file) && !inLook(twin, file),
      }
      twins.set(twin, { before: twins.get(twin)?.before ?? before, after: mirrorSsfEdit(change.before, change.after, before, copy) })
    }
  }
  return [...twins].flatMap(([path, { before, after }]) => before === after ? [] : [{ kind: "text" as const, path, before, after }])
}

async function importSsfFont(file: File, targets: SsfLocation[]): Promise<void> {
  const archive = appState.archive
  if (!archive || archive.format !== "ssf" || !isEditing()) return
  try {
    if (!/\.(?:ttf|otf)$/i.test(file.name)) throw new Error("搜狗皮肤只支持 .ttf / .otf 字体文件")
    const bytes = new Uint8Array(await file.arrayBuffer())
    const { validateFont } = await import("./skin-fonts")
    await validateFont(bytes)
    if (appState.archive !== archive || !isEditing()) return
    const name = uniqueFontFileName(sanitizeFontFileName(file.name), archive.names())
    const changes: Change[] = [{ kind: "bytes", path: `default/${name}`, before: undefined, after: bytes }]
    for (const path of new Set(targets.map((target) => target.path))) {
      const before = archive.getText(path)
      const document = IniDocument.parse(before)
      for (const target of targets.filter((item) => item.path === path)) setSsfValue(document, target.section, "TYPEFACE", name)
      changes.push({ kind: "text", path, before, after: document.toString() })
    }
    commitBatch([...changes, ...resolutionTwins(changes.filter((change): change is TextChange => change.kind === "text"))])
    refreshPreview()
    populateKeyInspector()
    updateDirty()
    showStatus(`已导入字体 ${name}`)
  } catch (error) {
    showError(error, "导入字体")
  }
}

function blockHeading(block: SsfBlock): HTMLElement {
  const heading = element("h4", "inspector-block-heading")
  const title = element("span")
  title.textContent = block.title ?? ssfSectionLabel(block.section)
  heading.append(title)
  heading.title = `${block.path} · [${block.section}]`
  return heading
}

function markMixed(row: HTMLElement, targets: SsfLocation[], keys: string[]): void {
  const values = targets.map(({ path, section }) => ssfDocument(path).get(section, keys[0]) ?? "")
  if (row.classList.contains("style-reference-field")) {
    const refInput = row.querySelector<HTMLInputElement>('.ui-style-ref-meta .ui-style-ref-name')
    const stateNames = row.querySelectorAll<HTMLInputElement>(".ui-style-ref-captions .ui-style-ref-name")
    const states = row.querySelectorAll<HTMLElement>(".ui-style-ref .ui-style-state")
    if (["sound", "ANIM_STYLE", "BG_ANIM", "FG_ANIM", "DECO_ANIM"].includes(keys[0])) {
      if (values.some(value => value !== values[0])) {
        const name = row.querySelector<HTMLInputElement>(".ui-style-ref-name")
        if (name) { name.value = ""; name.placeholder = "混合" }
        for (const state of states) state.replaceChildren("混合")
      }
      return
    }
    if (refInput && values.some(value => value !== values[0])) {
      refInput.value = ""
      refInput.placeholder = "混合"
    }
    const stateKeys = stateNames.length ? Array.from(stateNames, input => input.dataset.stateKey ?? keys[0]) : keys
    for (const [index, key] of stateKeys.entries()) {
      const files = targets.map(({ path, section }) => parseSsfImage(stateImage(ssfDocument(path), section, key))?.file)
      if (files.every((file) => file === files[0])) continue
      if (stateNames[index]) { stateNames[index].value = ""; stateNames[index].placeholder = "混合" }
      if (states[index]) {
        states[index].replaceChildren("混合")
        states[index].title = `${ssfFieldLabel(key)}：混合`
        states[index].setAttribute("aria-label", states[index].title)
      }
    }
    return
  }
  const inputs = Array.from(row.querySelectorAll<HTMLInputElement>("input:not([type=color], [type=range])"))
  const quad = QUADS[keys[0]]
  if (quad) {
    const parts = values.map((value) => value.split(",").map((part) => part.trim()))
    for (const [index, input] of inputs.entries()) {
      if (parts.some((value) => value[index] !== parts[0][index])) { input.value = ""; input.placeholder = "混合" }
    }
  } else if (values.some((value) => value !== values[0]) && !row.querySelector(".ui-color-field")) {
    for (const input of inputs) {
      if (input.type === "checkbox") input.indeterminate = true
      else { input.value = ""; input.placeholder = "混合" }
    }
  }
}

/** Rows of one section: its image pairs as cards, then every other value. */
function renderBlock(block: SsfBlock, showHeading: boolean): HTMLElement[] {
  const pressedOnly = appState.previewLayerPressed && Boolean(inspectorPreviewLayer())
  const nodes: HTMLElement[] = []
  if (block.emptyAdd) {
    const row = element("div", "ui-field style-reference-field")
    caption(row, block.emptyAdd.key, block.emptyAdd.label)
    row.firstElementChild?.append(styleReferenceAddButton(`添加${block.emptyAdd.label}`, block.emptyAdd.run, !isEditing()))
    nodes.push(row)
    return nodes
  }
  const exists = ssfDocument(block.path).sections().includes(block.section)
  if (!exists && !block.template && !block.expect) return nodes
  const heading = showHeading ? blockHeading(block) : undefined
  if (heading) nodes.push(heading)
  if (block.note) {
    const note = element("p", "inspector-group-subtitle")
    note.textContent = block.note
    nodes.push(note)
  }
  const actions = [...block.actions ?? []]
  const template = block.template
  if (!exists && template?.length && !block.expect) {
    actions.unshift(actionButton("添加", { icon: "plus", size: "sm", disabled: !isEditing(), onClick: () => editSsfFile(block.path, (document) => document.appendSection(block.section, template)) }))
  }
  if (actions.length) {
    const row = element("div", "inspector-block-actions")
    row.append(...actions)
    nodes.push(row)
  }
  if (!exists && !block.expect) return nodes
  const entries = exists ? ssfEntries(block.path, block.section).filter((entry) => !block.only || block.only.includes(entry.key)) : []
  const keys = new Set([...entries.map((entry) => entry.key), ...block.expect ?? []])
  const grid = element("div")
  const targets = [{ path: block.path, section: block.section, create: block.create, bind: block.bind }, ...block.peers ?? []]
  const used = new Set(block.omit ?? [])
  const rowTargets = new Map<HTMLElement, SsfLocation[]>()
  if (block.reference) {
    const ref = block.reference
    const locations = [{ path: ref.path, section: ref.section }]
    const row = referenceCard(ssfFieldLabel(ref.key), ref, block, targets)
    rowTargets.set(row, locations)
    grid.append(row)
    used.add("NORMAL").add("PRESSED")
  }
  for (const [normal, pressed, label] of [["NORMAL", "PRESSED", "图片"], ["ICON", "ICON_PRESSED", "图标"]] as const) {
    const value = entries.find((entry) => entry.key === normal)?.value
    if (used.has(normal) || !keys.has(normal) || value && !parseSsfImage(value)) continue
    grid.append(imageCard(label, pressedOnly ? [pressed] : [normal, pressed], targets))
    used.add(normal).add(pressed)
  }
  const textKeys = { font: "TYPEFACE", size: "TEXT_SIZE", bold: "BOLD", color: "TEXT_COLOR", pressed: "TEXT_COLOR_PRESSED" } as const
  if (pressedOnly && (keys.has("TEXT_COLOR") || keys.has("TEXT_COLOR_PRESSED"))) {
    used.add("TEXT_COLOR")
    keys.add("TEXT_COLOR_PRESSED")
  }
  const textFields = Object.fromEntries(Object.entries(textKeys).filter(([, key]) => keys.has(key) && !used.has(key)).map(([attribute, key]) => {
    used.add(key)
    const values = targets.map(target => ssfDocument(target.path).get(target.section, key) ?? "")
    return [attribute, { key, values, ...(key === "BOLD" ? { checked: values[0] === "true" } : {}), ...(key === "TEXT_SIZE" ? { hint: "屏宽比例，如 0.045；大于 1 时为像素" } : {}) }]
  }))
  const size = ssfDocument(block.path).get(block.section, "TEXT_SIZE") ?? ""
  grid.append(...typographyRows({ fields: textFields, fonts: skinFontChoices(), fontActions: Object.hasOwn(textFields, "font") ? [ssfFontImportButton(targets)] : [], editable: isEditing(), codec: "0xargb",
    sample: appState.selectedKeySections.length === 1 ? preview.keys.find(key => key.section === appState.selectedKeySections[0])?.center : undefined,
    size: { unit: Number(size) <= 1 ? "屏宽" : "px", step: Number(size) <= 1 ? 0.001 : 1 },
    track: () => {},
    write: (key, value, merge) => editTargets(targets, (document, target) => {
      if (!value || key === "BOLD" && value === "0") document.remove(target.section, key)
      else setSsfValue(document, target.section, key, key === "BOLD" ? "true" : merge ? merge(document.get(target.section, key) ?? "") : value, target.create)
    }),
  }))
  for (const entry of entries) {
    if (used.has(entry.key)) continue
    grid.append(ssfField(entry, targets))
  }
  for (const key of block.expect ?? []) {
    if (!used.has(key) && !entries.some((entry) => entry.key === key)) grid.append(ssfField({ key, value: "" }, targets))
  }
  for (const row of Array.from(grid.children) as HTMLElement[]) {
    if (!row.classList.contains("ui-field")) continue
    const card = row.classList.contains("style-reference-field")
    const rowKeys = row.dataset.documentKey!.split(" ")
    const savedKeys = rowKeys.flatMap((key) => [key, ...LINKED_STATES[key] ?? []])
    const locations = rowTargets.get(row) ?? targets
    row.dataset.configEmpty = String(locations.every(({ path, section }) => rowKeys.every(key => !ssfDocument(path).get(section, key)?.trim())))
    const sources = locations.map((target) => ({ target, keys: [...new Set([...savedKeys, ...target.create?.map(({ key }) => key) ?? []])] }))
    if (rowTargets.has(row)) sources.push(...targets.map((target) => ({ target, keys: IMAGE_STATES })))
    for (const target of targets) if (target.bind) sources.push({ target: { path: target.path, section: target.bind.section }, keys: [target.bind.key] })
    const saved = sources.map(({ target, keys }) => ({ path: target.path, section: target.section, exists: ssfDocument(target.path).sections().includes(target.section), values: Object.fromEntries(keys.map((key) => {
      const value = ssfDocument(target.path).get(target.section, key)
      return [key, value === undefined ? null : card ? value.split(",")[0] : value]
    })) }))
    row.dataset.inspectorRowKey = JSON.stringify([locations, row.dataset.documentKey])
    bindFieldReset(row, saved, (baseline) => {
      editTargets(baseline, (document, target) => {
        for (const item of baseline.filter((item) => item.path === target.path && item.section === target.section)) {
          for (const [key, value] of Object.entries(item.values)) {
            const current = document.get(target.section, key)
            if (value === null) document.remove(target.section, key)
            else if (card) setSsfValue(document, target.section, key, withFile(current, value))
            else setSsfValue(document, target.section, key, value)
          }
          if (!item.exists && !document.entries(target.section).length) document.removeSections([target.section])
        }
      })
    })
    if (block.peers?.length && !row.dataset.typography) markMixed(row, targets, rowKeys)
  }
  const extended = Array.from(grid.children).filter((row) => ["DISABLED", "NORMAL_ON", "PRESSED_ON"].includes((row as HTMLElement).dataset.documentKey ?? ""))
  if (extended.length) {
    const content = element("div", "ui-subsection")
    content.append(...extended)
    const states = disclosure("扩展配置", content, { size: "sm" })
    states.dataset.ssfStates = JSON.stringify([block.path, block.section])
    grid.append(states)
  }
  if (heading && !block.note && !actions.length && grid.children.length === 1
    && grid.firstElementChild?.querySelector(".document-field-name")?.textContent?.trim() === heading.textContent?.trim()) {
    nodes.splice(nodes.indexOf(heading), 1)
  }
  nodes.push(...Array.from(grid.children) as HTMLElement[])
  return nodes
}

/** One inspector group; subheadings only distinguish content the group or card does not already name. */
export function renderGroup(label: string, blocks: SsfBlock[], code?: string, key = label): HTMLElement | undefined {
  const shown = blocks.filter((block) => block.emptyAdd || block.template || block.expect || ssfDocument(block.path).sections().includes(block.section))
  if (!shown.length) return
  const group = section(label, [], { code })
  const many = shown.length > 1
  for (const [index, block] of shown.entries()) {
    const subsection = element("div", "ui-subsection")
    const references = shown.flatMap(({ reference }) => reference?.path === block.path && reference.section === block.section ? [reference.key] : [])
    const title = block.title ?? ssfSectionLabel(block.section)
    const showHeading = !block.emptyAdd && title !== label && !block.reference && block.only?.length !== 0 && (many || Boolean(block.title))
    subsection.append(...renderBlock({ ...block, omit: [...block.omit ?? [], ...references] }, showHeading))
    for (const row of Array.from(subsection.querySelectorAll<HTMLElement>("[data-inspector-row-key]"))) {
      row.dataset.inspectorRowKey = JSON.stringify([key, index, row.dataset.documentKey])
    }
    group.append(subsection)
  }
  return group
}
