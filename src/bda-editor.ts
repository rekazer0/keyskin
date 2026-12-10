import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "./preview-planes.ts"
import { drawVisualText, type Visual, type VisualResolver } from "./atlas.ts"
import { bdaStyleID, type BdaAppearance, type BdaKey, type BdaStyleRef } from "./bda.ts"
import { bdaColorHex } from "./bda-resolver.ts"
import { decodeBdaAnimation, decodeBdaAppearance, decodeBdaSoundConfig } from "./bda-decode.ts"
import type { BdaAnimationView } from "./bda-animation-editor.ts"
import { bdaAnimationInspector } from "./app/format-modules"
import type { KeyboardPlayback } from "./animation-player.ts"
import { bdaLayoutStyleGroups, NEW_FORE_LAYER, type BdaLayoutStyleItem } from "./bda-layout-styles.ts"
import { element, emptyState, iconButton, shortcutLabel } from "./dom-element.ts"
import { typographyRows } from "./app/typography.ts"
import { skinMetadataSections } from "./app/skin-metadata"
import { field, section } from "./app/property-rows.ts"
import { configField } from "./app/config-value-control.ts"
import { styleKindIcon, styleReferenceAddButton, styleReferenceCard, type StyleReferenceState } from "./style-card.ts"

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
  onStyleRefChange?: (paths: string[][], ref: BdaStyleRef | undefined, field: HTMLElement) => void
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
  onStyleChange: BdaStyleChange
  onImageAction?: (ref: BdaStyleRef, highlighted: boolean, action: "replace" | "slice") => void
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

function inspectorSection<T extends HTMLElement>(node: T, label: string): T {
  node.classList.add("ui-section", "bda-inspector-section")
  node.dataset.inspectorGroupLabel = label
  return node
}

function heading(title: string, detail?: string): HTMLElement {
  const header = element("header", "bda-card-heading")
  const strong = element("strong")
  strong.textContent = title
  header.append(strong)
  if (detail) {
    const small = element("small")
    small.textContent = detail
    header.append(small)
  }
  return header
}

// 每个缩略图在各自的 Promise 回调里“读尺寸→改画布尺寸”会逐个强制整页重排；
// 合并到下一帧统一先读全部尺寸再绘制，只重排一次。
const pendingVisuals = new Map<HTMLCanvasElement, Visual | undefined>()
let visualFrame = 0

function drawVisual(canvas: HTMLCanvasElement, visual: Visual | undefined): void {
  pendingVisuals.set(canvas, visual)
  visualFrame ||= requestAnimationFrame(flushVisuals)
}

function flushVisuals(): void {
  visualFrame = 0
  const batch = [...pendingVisuals].filter(([canvas]) => canvas.isConnected)
  pendingVisuals.clear()
  const bounds = batch.map(([canvas]) => canvas.getBoundingClientRect())
  batch.forEach(([canvas, visual], index) => paintVisual(canvas, visual, bounds[index]))
}

function paintVisual(canvas: HTMLCanvasElement, visual: Visual | undefined, bounds: DOMRect): void {
  const scale = Math.max(1, window.devicePixelRatio || 1)
  const width = Math.max(1, Math.round(bounds.width || 128))
  const height = Math.max(1, Math.round(bounds.height || 76))
  canvas.width = width * scale
  canvas.height = height * scale
  const context = canvas.getContext("2d")!
  context.setTransform(scale, 0, 0, scale, 0, 0)
  context.clearRect(0, 0, width, height)
  if (visual?.color) {
    context.fillStyle = visual.color
    context.fillRect(0, 0, width, height)
  }
  if (visual?.image) {
    const source = visual.source ?? [0, 0, visual.image.width, visual.image.height]
    const ratio = Math.min(width / source[2], height / source[3])
    const imageWidth = source[2] * ratio
    const imageHeight = source[3] * ratio
    context.drawImage(
      visual.image,
      source[0], source[1], source[2], source[3],
      (width - imageWidth) / 2, (height - imageHeight) / 2, imageWidth, imageHeight,
    )
  }
  if (visual) drawVisualText(context, visual, { x: 0, y: 0, width, height })
}


function stylePreview(
  ref: BdaStyleRef,
  resolver: VisualResolver | undefined,
  editable = false,
  onImageAction?: StyleEditorOptions["onImageAction"],
  imageResourceNames?: readonly [string | undefined, string | undefined],
): HTMLElement {
  const preview = element("div", "bda-style-preview ui-checker ui-style-ref-states")
  for (const [index, [highlighted, label]] of ([[false, "正常"], [true, "按下"]] as const).entries()) {
    const state = ref.type === "image" && onImageAction ? element("button") : element("figure")
    if (state instanceof HTMLButtonElement) {
      state.type = "button"
      state.disabled = !editable
      state.title = `单击更换图片，${shortcutLabel("单击")}进入切片工具`
      state.setAttribute("aria-label", `${label}状态图片：${state.title}`)
      state.addEventListener("click", (event) => {
        onImageAction?.(ref, highlighted, event.metaKey || event.ctrlKey ? "slice" : "replace")
      })
    }
    const canvas = element("canvas")
    const resourceName = imageResourceNames?.[index]
    if (resourceName) {
      const name = element("span", "bda-style-resource-name")
      name.textContent = resourceName
      name.title = resourceName
      state.append(name)
    }
    state.append(canvas)
    if (state instanceof HTMLButtonElement && editable && onImageAction && resourceName) {
      const slot = element("span", "ui-style-state-slot")
      const edit = iconButton("pencil-line", `编辑${label}图片切片`, () => onImageAction(ref, highlighted, "slice"))
      edit.dataset.size = "lg"
      slot.append(state, edit)
      preview.append(slot)
    } else preview.append(state)
    void resolver?.resolve(bdaStyleID(ref), highlighted)
      .then((visual) => { if (canvas.isConnected) drawVisual(canvas, visual) })
      .catch(() => {})
  }
  return preview
}

function colorField(label: string, value: number, disabled: boolean, onChange: (value: string) => void): HTMLElement {
  return field({ key: label, label, editable: !disabled, spec: { kind: "color", value: bdaColorHex(value), codec: "argb", clearable: false }, commit: (next) => { if (next) onChange(next) } })
}

/** 正常 | 按下两个色块一行（DESIGN.md §10）。 */
function colorPairField(label: string, values: [number | undefined, number | undefined], disabled: boolean, onChange: (property: "NM_COLOR" | "HL_COLOR", value: string) => void): HTMLElement {
  return field({ key: "NM_COLOR HL_COLOR", label, editable: !disabled, spec: { kind: "colorPair", values: [bdaColorHex(values[0] ?? 0), bdaColorHex(values[1] ?? 0)], codec: "argb", clearable: false },
    commit: (next, { index = 0 }) => { if (next[index]) onChange(index ? "HL_COLOR" : "NM_COLOR", next[index]) } })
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

function styleCard(
  ref: BdaStyleRef,
  label: string,
  appearance: BdaAppearance,
  resolver: VisualResolver | undefined,
  editable: boolean,
  onChange: BdaStyleChange,
  onImageAction?: StyleEditorOptions["onImageAction"],
): HTMLElement | undefined {
  const imageStyle = ref.type === "image" ? appearance.imageStyles.get(ref.key) : undefined
  if (ref.type === "image" && !imageStyle) return
  const imageResourceNames = imageStyle
    ? [imageStyle.normalImage?.resource?.resourceID, imageStyle.highlightImage?.resource?.resourceID] as const
    : undefined
  const card = element("article", "bda-style-card")
  card.append(
    heading(label, `${ref.type} · ${ref.key}`),
    ...ref.type === "text" ? [] : [stylePreview(ref, resolver, editable, onImageAction, imageResourceNames)],
  )
  const controls = element("div", "bda-style-controls")
  if (ref.type === "image") {
    const style = imageStyle!
    const advanced = element("div", "bda-style-controls bda-advanced-fields")
    const atomFields = (prefix: string, atom: typeof style.normalImage) => {
      if (!atom) return
      if (atom.innerRect) advanced.append(readonlyField(`${prefix}切片区域`, `${atom.innerRect.x}, ${atom.innerRect.y}, ${atom.innerRect.width}, ${atom.innerRect.height}`))
      if (atom.contentInset) advanced.append(readonlyField(`${prefix}内容边距`, `${atom.contentInset.top}, ${atom.contentInset.left}, ${atom.contentInset.bottom}, ${atom.contentInset.right}`))
      if (atom.alpha !== undefined) advanced.append(readonlyField(`${prefix}透明度`, atom.alpha))
      if (atom.filterColor !== undefined) advanced.append(readonlyField(`${prefix}滤色`, bdaColorHex(atom.filterColor)))
    }
    atomFields("正常", style.normalImage)
    atomFields("按下", style.highlightImage)
    if (advanced.childElementCount) {
      const note = element("p", "bda-advanced-note")
      note.textContent = "高级图片字段（只读）"
      card.append(note, advanced)
    }
  } else if (ref.type === "color") {
    const style = appearance.colorStyles.get(ref.key)
    if (!style) return
    // An absent proto3 colour reads as 0 (transparent); every field is offered so it can be set.
    controls.append(colorPairField("颜色", [style.normalColor, style.highlightColor], !editable, (property, value) => onChange(ref, property, value)))
  } else {
    const style = appearance.textStyles.get(ref.key)
    if (!style) return
    controls.append(...typographyRows({ fields: {
      text: { key: "CONTENT_TEXT", values: [style.contentText ?? ""] },
      font: { key: "FONT_NAME", values: [style.fontName ?? ""] },
      size: { key: "FONT_SIZE", values: [style.fontSize === undefined ? "" : String(style.fontSize)] },
      color: { key: "NM_COLOR", values: [style.normalColor === undefined ? "" : bdaColorHex(style.normalColor)] },
      pressed: { key: "HL_COLOR", values: [style.highlightColor === undefined ? "" : bdaColorHex(style.highlightColor)] },
    }, editable, write: (key, value) => onChange(ref, key, value) }))
    if (style.resource) controls.append(readonlyField("字体资源", `${style.resource.type}:${style.resource.resourceID}`))
  }
  if (controls.childElementCount) card.append(controls)
  return card
}

export function renderBdaStyleEditor(
  container: HTMLElement,
  options: StyleEditorOptions,
): void {
  container.replaceChildren()
  const card = styleCard(
    options.ref,
    `STYLE ${options.ref.key}`,
    options.appearance,
    options.resolver,
    options.editable,
    options.onStyleChange,
    options.onImageAction,
  )
  if (card) container.append(inspectorSection(card, "样式"))
}

export function renderBdaLayoutEditor(container: HTMLElement, options: LayoutEditorOptions): void {
  container.replaceChildren()
  const panel = options.appearance.panels.get(options.panelName.replace(/\.ini$/i, ""))
  if (!panel) return
  const scope = options.scope ?? "panel"
  container.dataset.bdaScope = options.keys.length ? "key" : scope
  container.classList.toggle("bda-key-inspector", options.keys.length > 0)
  container.classList.toggle("bda-panel-inspector", options.keys.length === 0 && scope === "panel")
  container.classList.toggle("bda-candidate-inspector", options.keys.length === 0 && (scope === "candidate" || scope === "input"))
  const context = element("div", "bda-inspector-context")
  const badge = element("span", "ui-badge")
  badge.textContent = options.keys.length ? "按键" : scope === "input" ? "拼音栏" : scope === "candidate" ? "候选栏" : scope === "list" ? "列表" : "面板"
  const name = element("strong")
  name.textContent = options.panelName
  context.append(badge, name)
  container.append(context)
  const groups = bdaLayoutStyleGroups(panel, options.keys, scope === "input" ? "candidate" : scope).filter(group => scope !== "input" || group.key === "input")

  const styleReferenceField = (item: BdaLayoutStyleItem): HTMLElement => {
    const isForeStyle = /^foreStyles\[\d+\]$/.test(item.field)
    const field = element("div", `ui-field style-reference-field${isForeStyle ? " fore-style-reference-field" : ""}`)
    field.dataset.bdaStylePath = item.path.join(".")
    const caption = element("span")
    caption.className = "bda-style-reference-label"
    caption.textContent = item.label
    // 说明与源码字段对应，避免展示 INI 字段名造成误导。
    caption.title = item.label
    const keyInput = element("input")
    keyInput.className = "ui-style-ref-name"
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
      options.onStyleRefChange?.(item.paths ?? [item.path], ref, field)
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
        draw: async (canvas: HTMLCanvasElement) => drawVisual(canvas, await options.resolver?.resolve(bdaStyleID(ref), highlighted).catch(() => undefined)),
        onClick: (modifier: boolean) => act(modifier && ref.type === "image" ? "image" : "edit", highlighted),
      })) : []
    // 追加前景层：只有一行「前景」标签，右端 plus（排在前景层之前）。
    if (item.field === NEW_FORE_LAYER) {
      field.classList.add("bda-fore-style-add")
      caption.textContent = "前景"
      field.append(caption)
      if (!options.pressed) caption.append(styleReferenceAddButton("添加前景", () => act("replace"), !options.editable))
      return field
    }
    field.append(caption)
    if (!ref && !item.mixed) {
      if (!options.pressed) caption.append(styleReferenceAddButton(`添加${item.label}`, () => act("replace"), !options.editable))
      return field
    }
    if (ref && !item.mixed && options.editable && options.onStyleRefAction && !options.pressed) {
      const edit = iconButton("pencil-line", `编辑${item.label}样式`, () => act("edit"))
      edit.dataset.size = "lg"
      edit.classList.add("bda-edit-style-desktop")
      caption.append(edit)
    }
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
    field.append(styleReferenceCard({
      name: keyInput,
      previewActions,
      reference: options.pressed ? undefined : { label: "更换样式", run: reference },
      kind: ref || item.mixed ? styleKindIcon(item.type) : undefined,
      states: options.pressed && item.mixed ? [{ label: "混合", content: "混合" }] : states,
      remove: !options.pressed && (ref || item.mixed) ? { label: "移除", run: () => options.onStyleRefChange?.(item.paths ?? [item.path], undefined, field) } : undefined,
      disabled: !options.editable,
    }))
    if (options.pressed && ref?.type === "color" && !item.mixed) {
      const color = options.appearance.colorStyles.get(ref.key)
      field.append(colorField("按下颜色", color?.highlightColor ?? color?.normalColor ?? 0, !options.editable,
        value => options.onStyleChange(ref, "HL_COLOR", value)))
    }
    return field
  }

  const appendStyleReferences = (grid: HTMLElement, items: BdaLayoutStyleItem[]) => {
    const appendItems = (container: HTMLElement, ownedItems: BdaLayoutStyleItem[]) => {
      for (let index = 0; index < ownedItems.length;) {
        const item = ownedItems[index]
        if (!/^foreStyles\[(\d+|\+)\]$/.test(item.field)) {
          container.append(styleReferenceField(item))
          index += 1
          continue
        }
        const collectionPath = item.path.slice(0, -2).join(".")
        const collection: BdaLayoutStyleItem[] = []
        while (index < ownedItems.length) {
          const next = ownedItems[index]
          if (!/^foreStyles\[(\d+|\+)\]$/.test(next.field) || next.path.slice(0, -2).join(".") !== collectionPath) break
          collection.push(next)
          index += 1
        }
        const strip = element("div", "bda-fore-styles-grid")
        const adder = collection.find((entry) => entry.field === NEW_FORE_LAYER)
        if (adder) strip.append(styleReferenceField(adder))
        strip.append(...collection.filter((entry) => entry !== adder).map((entry, itemIndex) => {
          const row = styleReferenceField(entry)
          const rowCaption = row.querySelector<HTMLElement>(".bda-style-reference-label")
          if (rowCaption) {
            rowCaption.replaceChildren()
            rowCaption.append(document.createTextNode(
              options.layer ? "前景样式" : itemIndex === 0 ? "前景样式 · 主" : itemIndex === 1 ? "前景样式 · 辅" : `前景样式 · 辅 ${itemIndex}`,
            ))
          }
          return row
        }))
        container.append(strip)
      }
    }
    for (let index = 0; index < items.length;) {
      const owner = items[index].owner
      if (!owner) {
        const unowned: BdaLayoutStyleItem[] = []
        while (index < items.length && !items[index].owner) {
          unowned.push(items[index])
          index += 1
        }
        appendItems(grid, unowned)
        continue
      }
      const block = element("section", "bda-key-style-block")
      const title = element("h4")
      title.textContent = owner
      block.append(title)
      const owned: BdaLayoutStyleItem[] = []
      while (index < items.length && items[index].owner === owner) {
        owned.push(items[index])
        index += 1
      }
      appendItems(block, owned)
      grid.append(block)
    }
  }

  for (const group of groups) {
    const slot = foregroundSlot(options.layer)
    const candidateBackground = options.layer === "keyboard" && scope === "candidate"
    const items = candidateBackground ? group.items.filter(item => item.field === "candBarStyle")
      : slot !== undefined ? group.items.filter(item => item.field === `foreStyles[${slot}]` || slot === 0 && /fore|text/i.test(item.field) && !item.field.startsWith("foreStyles["))
      : options.layer === "background" ? group.items.filter(item => /back|^candBarStyle$/i.test(item.field)) : group.items
    if (!items.length) continue
    const grid = section(candidateBackground ? "候选栏背景" : options.layer ? previewLayerInfo(options.layer).label : group.key === "candidate" ? "样式" : group.title, [], { className: "bda-inspector-section bda-panel-property-section" })
    // Panel switches and the swipe trail colour are proto3 values: absent means off / transparent.
    if (!options.layer && scope === "panel" && !options.keys.length && group.key === "panel") {
      grid.append(booleanField("背景模糊", panel.shouldBgBlur, !options.editable, (value) => options.onPanelPropertyChange("shouldBgBlur", value)))
      grid.append(booleanField("按键开槽", panel.shouldKeySlotting, !options.editable, (value) => options.onPanelPropertyChange("shouldKeySlotting", value)))
      grid.append(colorField("滑动轨迹颜色", panel.trackColor ?? 0, !options.editable, (value) => options.onPanelPropertyChange("trackColor", value)))
    }
    appendStyleReferences(grid, items)
    container.append(grid)
  }
  if (!groups.length) {
    container.append(emptyState("sliders-horizontal", scope === "candidate" ? "没有候选栏样式" : "没有可编辑的属性"))
  }
}

export async function refreshBdaStyleReferenceField(
  field: HTMLElement,
  ref: BdaStyleRef,
  resolver?: VisualResolver,
): Promise<void> {
  const input = field.querySelector<HTMLInputElement>(".ui-style-ref-name")
  if (input) input.value = String(ref.key)
  if (!resolver) return
  const canvases = [...field.querySelectorAll<HTMLCanvasElement>("canvas")]
  const highlighted = canvases.length > 1 ? [false, true] : [false]
  await Promise.all(canvases.map(async (canvas, index) => {
    const visual = await resolver.resolve(bdaStyleID(ref), highlighted[index] ?? false).catch(() => undefined)
    if (canvas.isConnected) drawVisual(canvas, visual)
  }))
}

export function renderBdaConfigEditor(container: HTMLElement, options: ConfigEditorOptions): void {
  container.replaceChildren()
  const name = options.path.split("/").pop() ?? options.path
  if (/^\d*appearanceConfig$/i.test(name)) {
    const appearance = decodeBdaAppearance(options.bytes)
    const summary = inspectorSection(element("div", "bda-editor-summary"), "外观")
    summary.append(heading("外观配置", `${appearance.panels.size} 个布局 · ${appearance.imageStyles.size + appearance.textStyles.size + appearance.colorStyles.size} 个样式`))
    if (appearance.designWidth !== undefined) {
      summary.append(numberField("设计宽度", appearance.designWidth, !options.editable, options.onDesignWidth))
    }
    const panels = inspectorSection(element("div", "bda-panel-list"), "布局")
    for (const [panelName, panel] of appearance.panels) {
      const card = element("article")
      card.append(heading(panelName, `${panel.keys.size} 个按键`))
      panels.append(card)
    }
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
    const list = inspectorSection(element("div", "bda-sound-list"), "音效")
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
