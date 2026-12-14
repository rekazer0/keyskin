import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "./preview-planes.ts"
import { drawVisualPreview, type VisualResolver } from "./atlas.ts"
import { bdaStyleID, type BdaAppearance, type BdaKey, type BdaStyleRef } from "./bda.ts"
import { bdaColorHex } from "./bda-resolver.ts"
import { decodeBdaAnimation, decodeBdaAppearance, decodeBdaSoundConfig } from "./bda-decode.ts"
import type { BdaAnimationView } from "./bda-animation-editor.ts"
import { bdaAnimationInspector } from "./app/format-modules"
import type { KeyboardPlayback } from "./animation-player.ts"
import { bdaLayoutStyleGroups, NEW_FORE_LAYER, type BdaLayoutStyleItem } from "./bda-layout-styles.ts"
import { element, emptyState, iconButton } from "./dom-element.ts"
import { typographyRows } from "./app/typography.ts"
import { styleFontChoices } from "./app/font-choices.ts"
import { skinMetadataSections } from "./app/skin-metadata"
import { field, fieldCaption, section, subsection } from "./app/property-rows.ts"
import { configField } from "./app/config-value-control.ts"
import { styleKindIcon, styleReferenceAddButton, styleReferenceCard, textStylePreview, textStyleSample, type StyleReferenceState } from "./style-card.ts"

type BdaStyleChange = (ref: BdaStyleRef, property: string, value: string) => void
type BdaLayoutScope = "panel" | "candidate" | "input" | "list"

type LayoutEditorOptions = {
  appearance: BdaAppearance
  panelName: string
  keys: Array<{ name: string; key: BdaKey }>
  scope?: BdaLayoutScope
  layer?: PreviewLayer
  pressed?: boolean
  resolver?: VisualResolver
  editable: boolean
  onStyleChange: BdaStyleChange
  onPanelPropertyChange: (property: "shouldBgBlur" | "shouldKeySlotting" | "trackColor", value: boolean | string) => void
  /** `ref` undefined removes the reference (a foreground layer leaves its list). */
  onStyleRefChange?: (paths: string[][], ref: BdaStyleRef | undefined) => void
  onStyleRefAction?: (
    paths: string[][],
    ref: BdaStyleRef,
    field: string,
    action: "replace" | "edit" | "image",
    owner: HTMLElement,
    highlighted?: boolean,
  ) => void
}

type StyleEditorOptions = {
  appearance: BdaAppearance
  ref: BdaStyleRef
  resolver?: VisualResolver
  editable: boolean
  textIndex?: number
  onStyleChange: BdaStyleChange
  onEditSlice?: (ref: BdaStyleRef, highlighted: boolean) => void
}

type ConfigEditorOptions = {
  path: string
  bytes: Uint8Array
  resolver?: VisualResolver
  editable: boolean
  onDesignWidth: (value: number) => void
  onAnimationFrame: (sequence: string, frame: number, property: "resourceID" | "duration", value: string | number) => void
  onAnimationEffect: (key: string, property: string, value: string | number | boolean) => void
  onAnimationFields: (key: string, fields: Record<string, number>) => void
  onPickAnimationResource: (sequence: string, frame: number) => void
  keyboardPlayback?: (effectID: string) => KeyboardPlayback
  animationView: BdaAnimationView
  soundFiles?: string[]
  soundSample?(filename: string): HTMLElement
  onSoundChange?(key: string, ios: boolean, filename: string): void
}

type MetadataEditorOptions = {
  entries: Array<{ key: string; value: string }>
  editable: boolean
  /** 与百度文档检查器共用的中文标签。 */
  label: (key: string) => string
  onChange: (key: string, value: string) => void
}

function colorField(label: string, value: number | undefined, disabled: boolean, onChange: (value: string) => void, details = false): HTMLElement {
  return field({
    key: label,
    label,
    editable: !disabled,
    empty: value === undefined,
    spec: { kind: "color", value: value === undefined ? "" : bdaColorHex(value), codec: "argb", details, clearable: false },
    commit: (next) => { if (next) onChange(next) },
  })
}

function numberField(label: string, value: number, disabled: boolean, onChange: (value: number) => void): HTMLElement {
  return field({ key: label, label, editable: !disabled, spec: { kind: "number", value: String(value), min: 1, step: 1 },
    commit: (next) => { if (next !== "" && Number.isFinite(Number(next))) onChange(Number(next)) } })
}

function readonlyField(label: string, value: string | number): HTMLElement {
  return field({ key: label, label, spec: { kind: "readonly", value: String(value) } })
}

function booleanField(label: string, value: boolean | undefined, disabled: boolean, onChange: (value: boolean) => void): HTMLElement {
  return field({ key: label, label, editable: !disabled, empty: value === undefined, spec: { kind: "switch", checked: value ?? false }, commit: onChange })
}

export function renderBdaStyleEditor(container: HTMLElement, options: StyleEditorOptions): void {
  container.replaceChildren()
  const { ref, appearance, editable, onStyleChange, onEditSlice, resolver } = options
  if (ref.type === "image") {
    const style = appearance.imageStyles.get(ref.key)
    if (!style) return
    const advanced = section("图片信息")
    const atomFields = (highlighted: boolean, atom: typeof style.normalImage) => {
      if (!atom) return
      const prefix = highlighted ? "按下" : "正常"
      if (atom.resource?.resourceID) {
        const row = readonlyField(`${prefix}图片`, atom.resource.resourceID)
        if (editable && onEditSlice) {
          const actions = element("span", "ui-field-actions")
          actions.append(iconButton("pencil-line", `编辑${prefix}图片切片`, () => onEditSlice(ref, highlighted)))
          row.append(actions)
        }
        advanced.append(row)
      }
      if (atom.innerRect) advanced.append(readonlyField(`${prefix}切片区域`, `${atom.innerRect.x}, ${atom.innerRect.y}, ${atom.innerRect.width}, ${atom.innerRect.height}`))
      if (atom.contentInset) advanced.append(readonlyField(`${prefix}内容边距`, `${atom.contentInset.top}, ${atom.contentInset.left}, ${atom.contentInset.bottom}, ${atom.contentInset.right}`))
      if (atom.alpha !== undefined) advanced.append(readonlyField(`${prefix}透明度`, atom.alpha))
      if (atom.filterColor !== undefined) advanced.append(readonlyField(`${prefix}滤色`, bdaColorHex(atom.filterColor)))
    }
    atomFields(false, style.normalImage)
    atomFields(true, style.highlightImage)
    if (advanced.querySelector(".ui-field")) container.append(advanced)
    return
  }
  if (ref.type === "color") {
    const style = appearance.colorStyles.get(ref.key)
    if (!style) return
    const controls = section("文字", typographyRows({
      fields: {
        color: { key: "NM_COLOR", values: [style.normalColor === undefined ? "" : bdaColorHex(style.normalColor)] },
        pressed: { key: "HL_COLOR", values: [style.highlightColor === undefined ? "" : bdaColorHex(style.highlightColor)] },
      },
      editable,
      showPreview: false,
      write: (key, value) => onStyleChange(ref, key, value),
    }))
    controls.dataset.styleDetailGroup = "typography"
    container.append(controls)
    return
  }
  const style = appearance.textStyles.get(ref.key)
  if (!style) return
  if (resolver) container.append(textStylePreview(resolver, bdaStyleID(ref)))
  const textIndex = options.textIndex ?? 1
  const content = section("内容与说明", [
    field({
      key: "CONTENT_TEXT",
      label: `显示文字${textIndex > 1 ? textIndex : ""}`,
      editable,
      spec: { kind: "text", value: style.contentText ?? "" },
      commit: value => onStyleChange(ref, "CONTENT_TEXT", value),
    }),
  ])
  content.dataset.styleDetailGroup = "content"
  const controls = section("文字", typographyRows({
    fields: {
      font: { key: "FONT_NAME", values: [style.fontName ?? ""] },
      size: { key: "FONT_SIZE", values: [style.fontSize === undefined ? "" : String(style.fontSize)] },
      color: { key: "NM_COLOR", values: [style.normalColor === undefined ? "" : bdaColorHex(style.normalColor)] },
      pressed: { key: "HL_COLOR", values: [style.highlightColor === undefined ? "" : bdaColorHex(style.highlightColor)] },
    },
    fonts: styleFontChoices(),
    fontPlaceholder: "系统默认",
    size: { min: 1 },
    sample: style.contentText,
    editable,
    showPreview: !resolver,
    write: (key, value) => onStyleChange(ref, key, value),
  }))
  controls.dataset.styleDetailGroup = "typography"
  if (style.resource) controls.append(readonlyField("字体资源", `${style.resource.type}:${style.resource.resourceID}`))
  container.append(content, controls)
}

export function renderBdaLayoutEditor(container: HTMLElement, options: LayoutEditorOptions): void {
  container.replaceChildren()
  const panel = options.appearance.panels.get(options.panelName.replace(/\.ini$/i, ""))
  if (!panel) return
  const scope = options.scope ?? "panel"
  container.dataset.bdaScope = options.keys.length ? "key" : scope
  const groups = bdaLayoutStyleGroups(panel, options.keys, scope === "input" ? "candidate" : scope).filter(group => scope !== "input" || group.key === "input")

  const referenceCard = (item: BdaLayoutStyleItem, field: HTMLElement): HTMLElement => {
    const keyInput = element("input")
    keyInput.value = item.ref && !item.mixed ? String(item.ref.key) : ""
    keyInput.placeholder = item.mixed ? "混合" : "未设置"
    // Mixed keys may reference different kinds of style: only the picker (which names the kind) changes them.
    keyInput.disabled = !options.editable || Boolean(item.mixed)
    keyInput.readOnly = Boolean(options.pressed)
    keyInput.setAttribute("aria-label", `${item.label}编号`)
    const styles = { image: options.appearance.imageStyles, text: options.appearance.textStyles, color: options.appearance.colorStyles }[item.type]
    const currentRef = (): BdaStyleRef | undefined => {
      const key = Number(keyInput.value)
      return keyInput.value.trim() && Number.isInteger(key) ? { type: item.type, key } : undefined
    }
    const commit = () => {
      const ref = currentRef()
      // A number naming no style of this kind would leave a dangling reference.
      if (!ref || !styles.has(ref.key)) {
        keyInput.value = item.ref && !item.mixed ? String(item.ref.key) : ""
        return
      }
      options.onStyleRefChange?.(item.paths ?? [item.path], ref)
    }
    keyInput.addEventListener("change", commit)
    // 编号区更换样式，预览区打开编辑；没有引用时从标题添加。
    const act = (action: "replace" | "edit" | "image", highlighted = false) => {
      const ref = currentRef()
      if (action !== "replace" && !ref) return
      options.onStyleRefAction?.(item.paths ?? [item.path], ref ?? { type: item.type, key: -1 }, item.field, action, field, highlighted)
    }
    const reference = (edit: boolean) => act(edit ? "edit" : "replace")
    const ref = item.ref
    const states: StyleReferenceState[] = item.mixed ? [{ label: "混合", content: "混合", onClick: reference }]
      : ref ? (options.pressed ? [true] : [false, true]).map((highlighted) => ({
        label: ref.type === "image" ? `编辑${highlighted ? "按下" : "正常"}图片` : "编辑文字样式",
        draw: async (canvas: HTMLCanvasElement) => {
          const id = bdaStyleID(ref)
          if (ref.type === "text" && options.resolver) return textStyleSample(canvas, options.resolver, id, highlighted)
          const visual = await options.resolver?.resolve(id, highlighted).catch(() => undefined)
          drawVisualPreview(canvas, [visual], /fore/i.test(item.field))
        },
        onClick: (modifier: boolean) => act(modifier && ref.type === "image" ? "image" : "edit", highlighted),
      })) : []
    const previewActions = options.pressed ? [] : [{ label: "更换样式", run: () => act("replace") }]
    if (ref && !item.mixed) {
      if (ref.type === "image") {
        for (const highlighted of options.pressed ? [true] : [false, true]) {
          const state = highlighted ? "按下" : "正常"
          previewActions.push({ label: `更换${state}图片`, run: () => act("image", highlighted) },
            { label: `编辑${state}切片`, run: () => act("edit", highlighted) })
        }
      } else previewActions.push({ label: "编辑文字样式", run: () => act("edit", Boolean(options.pressed)) })
    }
    const card = styleReferenceCard({
      name: keyInput,
      previewActions,
      reference: options.pressed ? undefined : { label: "更换样式", run: reference },
      kind: styleKindIcon(item.type),
      states: options.pressed && item.mixed ? [{ label: "混合", content: "混合" }] : states,
      remove: options.pressed ? undefined : { label: "移除", run: () => options.onStyleRefChange?.(item.paths ?? [item.path], undefined) },
      disabled: !options.editable,
    })
    if (item.field.startsWith("foreStyles[")) card.dataset.bdaStylePath = item.path.join(".")
    return card
  }

  // 同一组前景共用标题和添加入口，每张卡仍按自己的原始路径编辑、移除。
  const referenceField = (items: BdaLayoutStyleItem[], foreground: boolean): HTMLElement => {
    const first = items[0]
    const row = element("div", "ui-field style-reference-field")
    if (!foreground) row.dataset.bdaStylePath = first.path.join(".")
    const label = foreground ? "前景" : first.label
    const caption = fieldCaption(row, foreground ? "foreStyles" : first.field, label)
    const add = foreground ? items.find(item => item.field === NEW_FORE_LAYER) : !first.ref && !first.mixed ? first : undefined
    if (add && !options.pressed) {
      if (foreground) caption.dataset.bdaStylePath = add.path.join(".")
      caption.append(styleReferenceAddButton(`添加${label}`, () => {
        options.onStyleRefAction?.(add.paths ?? [add.path], { type: add.type, key: -1 }, add.field, "replace", row)
      }, !options.editable))
    }
    const list = element("div", "ui-style-ref-list")
    for (const item of items) {
      const ref = item.ref
      if (!ref && !item.mixed) continue
      list.append(referenceCard(item, row))
      if (options.pressed && ref?.type === "color" && !item.mixed) {
        const color = options.appearance.colorStyles.get(ref.key)
        list.append(colorField("按下颜色", color?.highlightColor ?? color?.normalColor, !options.editable,
          value => options.onStyleChange(ref, "HL_COLOR", value), true))
      }
    }
    if (list.childElementCount) row.append(list)
    return row
  }

  const appendStyleReferences = (grid: HTMLElement, items: BdaLayoutStyleItem[]) => {
    let owner: string | undefined
    let block = grid
    for (let index = 0; index < items.length;) {
      const item = items[index++]
      if (item.owner !== owner) {
        owner = item.owner
        block = owner ? subsection(owner) : grid
        if (owner) grid.append(block)
      }
      const foreground = item.field.startsWith("foreStyles[")
      const collection = [item]
      if (foreground) {
        const path = item.path.slice(0, -1).join(".")
        while (index < items.length && items[index].path.slice(0, -1).join(".") === path) {
          collection.push(items[index++])
        }
      }
      block.append(referenceField(collection, foreground))
    }
  }

  for (const group of groups) {
    const slot = foregroundSlot(options.layer)
    const candidateBackground = options.layer === "keyboard" && scope === "candidate"
    const items = candidateBackground ? group.items.filter(item => item.field === "candBarStyle")
      : slot !== undefined ? group.items.filter(item => item.field === `foreStyles[${slot}]` || slot === 0 && /fore|text/i.test(item.field) && !item.field.startsWith("foreStyles["))
      : options.layer === "background" ? group.items.filter(item => /back|^candBarStyle$/i.test(item.field)) : group.items
    if (!items.length) continue
    const label = candidateBackground ? "候选栏背景" : options.layer ? previewLayerInfo(options.layer).label : group.key === "candidate" ? "样式" : group.title
    const grid = section(label)
    // Panel switches and the swipe trail colour are proto3 values: absent means off / transparent.
    if (!options.layer && scope === "panel" && !options.keys.length && group.key === "panel") {
      grid.append(booleanField("背景模糊", panel.shouldBgBlur, !options.editable, (value) => options.onPanelPropertyChange("shouldBgBlur", value)))
      grid.append(booleanField("按键开槽", panel.shouldKeySlotting, !options.editable, (value) => options.onPanelPropertyChange("shouldKeySlotting", value)))
      grid.append(colorField("滑动轨迹颜色", panel.trackColor, !options.editable, (value) => options.onPanelPropertyChange("trackColor", value)))
    }
    appendStyleReferences(grid, items)
    container.append(grid)
  }
  if (!groups.length) {
    container.append(emptyState("sliders-horizontal", scope === "candidate" ? "没有候选栏样式" : "没有可编辑的属性"))
  }
}

export function renderBdaConfigEditor(container: HTMLElement, options: ConfigEditorOptions): void {
  container.replaceChildren()
  const name = options.path.split("/").pop() ?? options.path
  if (/^\d*appearanceConfig$/i.test(name)) {
    const appearance = decodeBdaAppearance(options.bytes)
    const summary = section("外观", [
      readonlyField("布局数量", appearance.panels.size),
      readonlyField("样式数量", appearance.imageStyles.size + appearance.textStyles.size + appearance.colorStyles.size),
    ])
    if (appearance.designWidth !== undefined) {
      summary.append(numberField("设计宽度", appearance.designWidth, !options.editable, options.onDesignWidth))
    }
    const panels = section("布局")
    for (const [panelName, panel] of appearance.panels) panels.append(readonlyField(panelName, `${panel.keys.size} 个按键`))
    container.append(summary, panels)
    return
  }
  if (/animationConfig$/i.test(name)) {
    bdaAnimationInspector?.renderBdaAnimationEditor(container, {
      animation: decodeBdaAnimation(options.bytes),
      path: options.path,
      view: options.animationView,
      resolver: options.resolver,
      editable: options.editable,
      onDesignWidth: options.onDesignWidth,
      onAnimationFrame: options.onAnimationFrame,
      onAnimationEffect: options.onAnimationEffect,
      onAnimationFields: options.onAnimationFields,
      onPickAnimationResource: options.onPickAnimationResource,
      keyboardPlayback: options.keyboardPlayback,
    })
    return
  }
  if (/^\d*soundConfig$/i.test(name)) {
    const sound = decodeBdaSoundConfig(options.bytes)
    const list = section("音效")
    for (const [sounds, ios] of [[sound.keySounds, false], [sound.iosKeySounds, true]] as const) {
      for (const [key, resource] of sounds) list.append(field({ key: `${ios ? "iosKeySounds" : "keySounds"}.${key}`, label: key, hint: ios ? "iOS 按键音" : "Android 按键音",
        editable: options.editable, spec: { kind: "sound", value: resource.resourceID, files: options.soundFiles ?? [], sample: options.soundSample?.(resource.resourceID) },
        commit: options.onSoundChange ? value => options.onSoundChange!(key, ios, value) : undefined,
      }))
    }
    container.append(list)
    return
  }
  container.append(emptyState("sliders-horizontal", "没有可编辑的属性"))
}

export function renderBdaMetadataEditor(container: HTMLElement, options: MetadataEditorOptions): void {
  const rows: HTMLElement[] = []
  const entries = new Map(["Name", "Description", "Author", "VersionCode", "MinImeCode", "SupportPlatform", "Style", "SupportDarkMode", "SkinType", "SkinFlags", "Abilities", "SupportPatch"].map(key => [key, ""]))
  for (const entry of options.entries) entries.set(entry.key, entry.value)
  for (const [key, value] of entries) {
    const label = options.label(key)
    const commit = (next: string) => options.onChange(key, next)
    const rowKey = ["metadata", key]
    rows.push(configField("", key, label, value, options.editable, commit, rowKey)
      ?? field({ key, label, rowKey, editable: options.editable, spec: { kind: "text", value }, commit }))
  }
  container.replaceChildren(...skinMetadataSections(rows))
}

export { bdaAppearancePart, bdaAppearanceStyleGroups, bdaAppearanceStylePath, bdaAvailableLayoutPaths, bdaBasePath, bdaTextDocument, commitBdaSourceEdit, currentBdaAppearance, isBdaAppearancePartPath, isBdaLayoutPath, isBdaVirtualTextPath, refreshBdaLayout, refreshSelectedBdaSource } from "./app/bda-documents"
export { bdaAnimationSection } from "./app/bda-key-animation"
export { bdaKeySoundSection } from "./app/bda-key-sound"
export { canCreateBdaKeyText, createBdaKeyText, renderBdaTextLayerSwitch, selectedBdaTextRefs } from "./app/bda-key-text"
export { bdaAppearancePath, bdaConfigPath, bdaConfigPaths, bdaLayoutDocument, bdaPanelKeyName, bdaStyleID, bdaStyleRef } from "./bda.ts"
export { decodeBdaAnimation, decodeBdaAppearance, decodeBdaSoundConfig } from "./bda-decode.ts"
export { addBdaStyle, bdaSoundResourceType, updateBdaAnimationEffect, updateBdaAnimationFrame, updateBdaDesignWidth, updateBdaImageInnerRect, updateBdaKeySound, updateBdaStyle } from "./bda-encode.ts"
export { NEW_FORE_LAYER } from "./bda-layout-styles.ts"
export { bdaCompatibilityWarnings, bdaPlatform } from "./bda-platform.ts"
export { BdaResolver, bdaColorHex } from "./bda-resolver.ts"
export { applyDecodedBdaAppearancePart, applyDecodedBdaSource, bdaDecodedSourceEditable, decodedBdaAppearancePart, decodedBdaEditorSource, decodedBdaSource, replaceBdaStyleReferences } from "./bda-source.ts"
export { bdaAnimationBindingsForKey, bdaBindingEffects } from "./preview-animation.ts"
