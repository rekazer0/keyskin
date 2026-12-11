/*
 * 检查器属性行的唯一入口（DESIGN.md §10）：field() 建一行 .ui-field（标签 + 按 spec 自动选的控件），
 * section() 建一个分组。只依赖通用 DOM，BDA 这类纯模块也能用；编辑模式和样式引用卡由应用启动时
 * bindFieldServices() 接上。每行记下渲染时的值（data-inspector-value），检查器的改动标记与重置都以它为准，
 * 重置时把那个值交回 commit。
 */
import { drawVisualPreview, type Visual } from "../atlas.ts"
import { element, iconButton } from "../dom-element.ts"
import { type FontChoice } from "./font-choice-model.ts"
import { createIcon } from "../icons.ts"
import { stepNumber } from "../number-input-wheel.ts"
import { styleReferenceAddButton, styleReferenceCard } from "../style-card.ts"
import { soundControl } from "./sound-field.ts"

/** 选项：值、文字（纯图标分段时只进悬停提示与 aria-label）、可选图标。 */
type Choice = readonly [value: string, label: string, icon?: string]
type Bounds = { min: number; max: number; step?: number }
type ColorCodec = "argb" | "0xargb" | "#rgb"
type ColorOptions = { codec: ColorCodec; details?: boolean; clearable?: boolean }

/** 有自然范围的数值一张表：同一种值在所有格式里是同一个滑块范围。 */
const RANGES = {
  duration: { min: 0, max: 2000, step: 10 },
  count: { min: 0, max: 200 },
  rate: { min: 0, max: 50, step: 0.1 },
  alpha: { min: 0, max: 255 },
  angle: { min: -360, max: 360 },
  weight: { min: 100, max: 900, step: 100 },
} satisfies Record<string, Bounds>

export type FieldSpec =
  | { kind: "font"; value: string; choices: FontChoice[]; placeholder?: string }
  /** `validate` 返回问题时就地提示（浏览器校验气泡），不写回。 */
  | { kind: "text"; value: string; placeholder?: string; suggestions?: readonly string[]; validate?(value: string): string | undefined }
  /** `expression`：允许 rand(a,b) / inf，用 text + inputmode=decimal（DESIGN.md §10）。 */
  | { kind: "number"; value: string; unit?: string; step?: number; min?: number; range?: keyof typeof RANGES; expression?: boolean; stepper?: boolean }
  /** 几格并排的值（X / Y、最小 / 最大、四边）；`options` 时每格是下拉（X / Y 各自的插值器）。 */
  | { kind: "parts"; affixes: readonly string[]; values: readonly string[]; columns?: number; expression?: boolean; step?: number; unit?: string; options?: readonly Choice[] }
  | { kind: "switch"; checked: boolean }
  /** ≤4 项分段（都有图标时纯图标），grid3 是 3×3 图标格，更多项或 select 用下拉；当前值不在选项里时总是下拉。 */
  | { kind: "choice"; value: string; options: readonly Choice[]; layout?: "grid3" | "select" | "labeled" | "wrap"; unset?: boolean }
  | { kind: "flags"; values: readonly string[]; options: readonly Choice[]; keepOne?: string }
  | ({ kind: "color"; value: string } & ColorOptions)
  | ({ kind: "colorPair"; values: readonly [string, string] } & ColorOptions)
  /** 样式编号（逗号分隔）：bindFieldServices 的 decorateStyle 把输入框换成引用卡列表。 */
  | { kind: "style"; value: string; reference: string }
  | { kind: "image"; value: string; placeholder?: string; suggestions?: readonly string[]; load(): Promise<Visual | undefined> | undefined; pick?(): void; pickLabel?: string }
  | { kind: "sound"; value: string; files: readonly string[]; sample?: HTMLElement }
  | { kind: "readonly"; value: string }

type Values = {
  font: string; text: string; number: string; choice: string; color: string; style: string; image: string; sound: string
  parts: string[]; flags: string[]; colorPair: string[]; switch: boolean; readonly: never
}
/** 多目标时的提示：改了哪一格（parts / colorPair），以及只换被改分量的合并函数（颜色）。 */
type Edit = { index?: number; merge?(current: string): string }
type Commit<S extends FieldSpec> = (value: Values[S["kind"]], edit: Edit) => void

type FieldOptions<S extends FieldSpec> = {
  key: string
  label: string
  /** 标签与控件的悬停说明：写清这个属性的来源或不生效的条件。 */
  hint?: string
  /** 控件的无障碍名称（默认同标签），标签之外还要带上对象时用，如「候选字字号」。 */
  name?: string
  spec: S
  commit?: Commit<S>
  mixed?: boolean
  /** 原始配置为空，但控件需要显示类型默认值（如关闭的开关）。 */
  empty?: boolean
  /** 跨重绘不变的行标识：改动标记按它记住第一次渲染的值。 */
  rowKey?: unknown
  /** 改动标记比较、重置交回的值；默认是 spec 的值。 */
  baseline?: unknown
  reset?(baseline: unknown): void
  /** 默认读应用的编辑模式。 */
  editable?: boolean
}

const services = {
  editing: () => false,
  decorateStyle: (_input: HTMLInputElement, _reference: string) => {},
  colorPickerCommitsOnBlur: () => false,
}

/** 应用启动时接上编辑模式与样式引用卡；纯模块（BDA 动画检查器）直接传 editable。 */
export function bindFieldServices(next: typeof services): void {
  Object.assign(services, next)
}

/** 标签列；`key` 是原始字段名，供筛选与悬停提示。 */
export function fieldCaption(row: HTMLElement, key: string, label: string, hint?: string): void {
  row.dataset.documentKey = key
  const span = element("span", "document-field-caption")
  span.title = hint ?? (label === key ? key : `${label}（${key}）`)
  const name = element("span", "document-field-name")
  name.textContent = label
  span.append(name)
  row.append(span)
}

/** 行重建后，检查器会把首次渲染的基线随重置事件传回来。 */
export function bindFieldReset<T>(row: HTMLElement, baseline: T[], restore: (baseline: T[]) => void): void {
  row.dataset.inspectorValue = JSON.stringify(baseline)
  row.addEventListener("inspector-reset", (event) => {
    event.preventDefault()
    restore(JSON.parse((event as CustomEvent<string>).detail) as T[])
  })
}

/** 一行属性。 */
export function field<S extends FieldSpec>(options: FieldOptions<S>): HTMLElement {
  const { spec } = options
  const control = fieldControl(spec, options.name ?? options.label, (value, edit) => options.commit?.(value as never, edit), {
    editable: (options.editable ?? services.editing()) && Boolean(options.commit), mixed: options.mixed,
  })
  // 只有一个输入控件时整行是 label；分段、卡片这类含按钮的行用 div，点标签不会误按第一个按钮。
  const single = spec.kind === "text" || spec.kind === "switch" || spec.kind === "number" && !spec.stepper || spec.kind === "choice" && control.classList.contains("ui-select")
  const row = element(single ? "label" : "div", "ui-field")
  fieldCaption(row, options.key, options.label, options.hint)
  if (options.mixed || options.empty !== undefined) row.dataset.configEmpty = String(!options.mixed && options.empty === true)
  row.append(control)
  if (spec.kind === "style" || spec.kind === "image") {
    row.classList.add("style-reference-field")
    if (spec.kind === "style") services.decorateStyle(control as HTMLInputElement, spec.reference)
    else if (!spec.value.trim() && !options.mixed) {
      control.hidden = true
      row.firstElementChild?.append(styleReferenceAddButton(`添加${options.label}`, () => {
        if (spec.pick) spec.pick()
        else {
          control.hidden = false
          control.querySelector("input")?.focus()
        }
      }, !(options.editable ?? services.editing()) || !options.commit))
    }
  }
  if (options.rowKey !== undefined) row.dataset.inspectorRowKey = JSON.stringify(options.rowKey)
  if (spec.kind === "sound") {
    row.classList.add("style-reference-field")
    row.dataset.configEmpty = String(!options.mixed && !spec.value.trim())
  }
  if (options.commit && spec.kind !== "readonly") {
    bindFieldReset(row, ["baseline" in options ? options.baseline : specValue(spec)], ([baseline]) => {
      if (options.reset) options.reset(baseline)
      else options.commit!(baseline as never, {})
    })
  }
  return row
}

function specValue(spec: FieldSpec): unknown {
  switch (spec.kind) {
    case "switch": return spec.checked
    case "parts": case "flags": case "colorPair": return spec.values
    default: return spec.value
  }
}

/** 分组：标题、可选的只读计数（派生的 ANIM_NUM、BUILD_NUM 等）与标题行尾的操作。`code` 只给筛选与测试看。 */
export function section(title: string, rows: HTMLElement[] = [], options: { className?: string; count?: string; code?: string; actions?: HTMLElement[] } = {}): HTMLElement {
  const node = element("section", `ui-section ${options.className ?? "document-property-section"}`)
  node.dataset.inspectorGroupLabel = title
  const heading = element("h3", "document-section-heading")
  const name = element("span", "document-section-title")
  name.textContent = title
  heading.append(name)
  if (options.code) heading.append(Object.assign(element("span", "document-section-code"), { textContent: options.code }))
  if (options.count !== undefined) {
    const count = element("span", "ui-badge")
    count.dataset.variant = "pill"
    count.textContent = options.count
    heading.append(count)
  }
  heading.append(...options.actions ?? [])
  node.append(heading, ...rows)
  return node
}

/** 子分组（`.ui-subsection` + `h4` 标题与可选标题尾操作）。 */
export function subsection(title: string, rows: Node[] = [], options: { className?: string; actions?: HTMLElement[] } = {}): HTMLElement {
  const node = element("div", options.className ? `ui-subsection ${options.className}` : "ui-subsection")
  const heading = element("h4")
  heading.textContent = title
  heading.append(...options.actions ?? [])
  node.append(heading, ...rows)
  return node
}

let fontPickerMod: typeof import("./font-picker.ts") | undefined

function lazyFontControl(spec: { value: string; choices: FontChoice[]; placeholder?: string }, label: string, commit: (value: string) => void, state: { editable: boolean; mixed?: boolean }): HTMLElement {
  if (fontPickerMod) return fontPickerMod.fontControl(spec, label, commit, state)
  const wrap = element("span", "ui-input ui-font-control")
  const input = element("input")
  input.value = spec.value
  input.placeholder = state.mixed ? "混合" : spec.placeholder ?? "系统默认"
  input.setAttribute("aria-label", label)
  input.disabled = !state.editable
  input.addEventListener("change", () => commit(input.value.trim()))
  const button = element("button", "ui-button ui-font-picker")
  button.type = "button"
  button.setAttribute("aria-label", `选择${label}`)
  button.setAttribute("aria-haspopup", "dialog")
  button.disabled = !state.editable
  button.append(createIcon("chevron-down", 14))
  wrap.append(input, button)
  void import("./font-picker.ts").then((module) => {
    fontPickerMod = module
    if (!wrap.isConnected) return
    const control = module.fontControl(spec, label, commit, state)
    if (button.id) control.querySelector("button.ui-font-picker")!.id = button.id
    wrap.replaceWith(control)
  })
  return wrap
}

/** 不带行的控件本身：给仍自己拼行的旧检查器用（configValueControl、numberParts）。 */
export function fieldControl<S extends FieldSpec>(spec: S, label: string, commit: Commit<S>, state: { editable: boolean; mixed?: boolean }): HTMLElement {
  const disabled = !state.editable
  const send = (value: unknown, edit: Edit) => { if (!disabled) commit(value as Values[S["kind"]], edit) }
  const placeholder = state.mixed ? "混合" : "未设置"
  switch (spec.kind) {
    case "font": return lazyFontControl(spec, label, value => send(value, {}), state)
    case "text": {
      const box = element("span", "ui-input")
      const input = textInput(spec.value, label, placeholder, disabled)
      if (spec.placeholder && !state.mixed) input.placeholder = spec.placeholder
      input.addEventListener("change", () => {
        const problem = input.value.trim() ? spec.validate?.(input.value.trim()) : undefined
        if (spec.validate) input.setCustomValidity(problem ?? "")
        if (problem) input.reportValidity()
        else send(input.value.trim(), {})
      })
      if (spec.validate) input.addEventListener("input", () => input.setCustomValidity(""))
      box.append(input)
      if (spec.suggestions?.length) box.append(suggestions(input, spec.suggestions))
      return box
    }
    case "number": return numberControl(spec, label, placeholder, disabled, (value) => send(value, {}))
    case "parts": return partsControl(spec, label, placeholder, disabled, (values, index) => send(values, { index }))
    case "switch": {
      const input = element("input", "ui-switch")
      input.type = "checkbox"
      input.setAttribute("role", "switch")
      input.setAttribute("aria-label", label)
      input.checked = spec.checked
      // 多目标值不一致：画成开关的中间态，切换一次后统一写回。
      input.indeterminate = Boolean(state.mixed)
      input.disabled = disabled
      input.addEventListener("change", () => send(input.checked, {}))
      return input
    }
    case "choice": return choiceControl(state.mixed ? { ...spec, value: "", layout: "select" } : spec, label, disabled, (value) => send(value, {}), placeholder)
    case "flags": return flagsControl(spec, label, disabled, (values) => send(values, {}))
    case "color": return colorControl(spec.value, spec, label, disabled, Boolean(state.mixed), (value, merge) => send(value, { merge }))
    case "colorPair": {
      const pair = element("span", "ui-field-pair")
      if (spec.details) pair.dataset.variant = "colors"
      spec.values.forEach((value, index) => pair.append(colorControl(value, spec, `${label}${index ? "按下" : "正常"}`, disabled, Boolean(state.mixed) && !value, (next, merge) => {
        const values = [...spec.values]
        values[index] = next
        send(values, { index, merge })
      }, index ? "按下" : "正常")))
      return pair
    }
    case "style": {
      const input = element("input")
      input.value = spec.value
      input.placeholder = placeholder
      input.disabled = disabled
      input.setAttribute("aria-label", label)
      input.addEventListener("change", () => send(input.value.trim(), {}))
      return input
    }
    case "image": return imageControl(spec, label, disabled, (value) => send(value, {}))
    case "sound": return soundControl(spec, label, disabled, value => send(value, {}))
    case "readonly": {
      const output = element("span", "ui-field-value")
      output.textContent = spec.value
      output.title = spec.value
      return output
    }
  }
}

function textInput(value: string, label: string, placeholder: string, disabled: boolean): HTMLInputElement {
  const input = element("input")
  input.type = "text"
  input.value = value
  input.placeholder = placeholder
  input.disabled = disabled
  input.setAttribute("aria-label", label)
  return input
}

let suggestionID = 0
function suggestions(input: HTMLInputElement, values: readonly string[]): HTMLDataListElement {
  const list = element("datalist")
  list.id = `field-suggestions-${++suggestionID}`
  list.append(...values.map((value) => new Option(value)))
  input.setAttribute("list", list.id)
  return list
}

/* —— 数值 —— */
const NUMBER = /^-?\d+(?:\.\d+)?$/
const EXPRESSION = /^(?:-?\d+(?:\.\d+)?|rand\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)|inf)$/i
const validNumber = (text: string, expression?: boolean) => !text || (expression ? EXPRESSION : NUMBER).test(text)

function numberInput(value: string, label: string, placeholder: string, disabled: boolean, expression?: boolean, step?: number, min?: number): HTMLInputElement {
  const input = textInput(value, label, placeholder, disabled)
  // 数值之外的写法（rand()、inf）放不进 number 输入框，一编辑就会丢。
  if (expression || value && !NUMBER.test(value)) input.inputMode = "decimal"
  else {
    input.type = "number"
    input.step = step === undefined ? "any" : String(step)
    if (min !== undefined) input.min = String(min)
  }
  return input
}

function numberControl(spec: Extract<FieldSpec, { kind: "number" }>, label: string, placeholder: string, disabled: boolean, commit: (value: string) => void): HTMLElement {
  const box = element("span", "ui-input")
  const input = numberInput(spec.value, label, placeholder, disabled, spec.expression, spec.step, spec.min)
  // The row outlives its commits, so an invalid entry goes back to the last accepted value, not the rendered one.
  let accepted = spec.value
  input.addEventListener("change", () => {
    if (input.disabled || input.readOnly) return
    const text = input.value.trim()
    if (!input.validity.badInput && validNumber(text, spec.expression) && (!text || spec.min === undefined || Number(text) >= spec.min)) commit(accepted = text)
    else input.value = accepted
  })
  box.append(input)
  if (spec.unit) box.append(Object.assign(element("span", "ui-input-affix"), { textContent: spec.unit }))
  if (spec.stepper) return numberStepper(input, box, label)
  if (input.type !== "number" && !spec.expression) return box
  const bounds = spec.range && RANGES[spec.range]
  if (!bounds) return box
  const wrap = element("span", "ui-slider-field")
  wrap.append(numberSlider(input, bounds))
  wrap.append(box)
  return wrap
}

function numberStepper(input: HTMLInputElement, box: HTMLElement, label: string): HTMLElement {
  const wrap = element("span", "ui-number-stepper")
  const buttons = ([-1, 1] as const).map(direction => {
    const button = iconButton(direction < 0 ? "minus" : "plus", `${direction < 0 ? "减小" : "增大"}${label}`, () => {
      const previous = input.value
      stepNumber(input, direction)
      if (input.value !== previous) commitNumberInput(input, button, ".ui-number-stepper > button")
    })
    button.dataset.variant = "filled"
    // 有输入草稿时，点步进按钮直接调整该值，不在鼠标松开前因失焦重建控件。
    button.addEventListener("mousedown", event => { if (document.activeElement === input) event.preventDefault() })
    return button
  })
  const sync = () => {
    const value = input.value.trim()
    for (const button of buttons) button.disabled = input.disabled || input.readOnly || input.validity.badInput || Boolean(value && !NUMBER.test(value))
  }
  wrap.append(buttons[0], box, buttons[1])
  for (const event of ["input", "change"]) input.addEventListener(event, sync)
  sync()
  return wrap
}

function commitNumberInput(input: HTMLInputElement, control: HTMLElement, selector: string): void {
  const inspector = control.closest("#quick-inspector, #resource-inspector")
  const match = `${selector}[aria-label="${CSS.escape(control.getAttribute("aria-label")!)}"]`
  const focused = document.activeElement === control ? control : document.activeElement === input ? input : null
  const index = focused && inspector ? Array.from(inspector.querySelectorAll(match)).indexOf(control) : -1
  input.dispatchEvent(new Event("change", { bubbles: true }))
  // 动态属性提交后会重建这一行，键盘焦点留在原控件。
  if (index >= 0 && !control.isConnected && document.activeElement === document.body) {
    const next = inspector?.querySelectorAll<HTMLElement>(match)[index]
    ;(focused === input ? next?.parentElement?.querySelector("input") : next)?.focus({ preventScroll: true })
  }
}

function partsControl(spec: Extract<FieldSpec, { kind: "parts" }>, label: string, placeholder: string, disabled: boolean, commit: (values: string[], index: number) => void): HTMLElement {
  const pair = element("span", "ui-field-pair")
  if (spec.columns) pair.dataset.columns = String(spec.columns)
  // As in numberControl: an invalid entry restores the values of the last commit.
  let accepted: readonly string[] = spec.values
  const inputs = spec.affixes.map((affix, index): HTMLInputElement | HTMLSelectElement => {
    const value = spec.values[index] ?? ""
    const box = element("span", spec.options ? "ui-input ui-select" : "ui-input")
    box.append(Object.assign(element("span", "ui-input-affix"), { textContent: affix }))
    let input: HTMLInputElement | HTMLSelectElement
    if (spec.options) {
      input = element("select")
      if (!spec.options.some(([option]) => option === value)) input.append(new Option(value ? `${value}（自定义值）` : "未设置", value))
      input.append(...spec.options.map(([option, text]) => new Option(text, option)))
      input.value = value
      input.disabled = disabled
      input.setAttribute("aria-label", `${label}${affix}`)
    } else input = numberInput(value, `${label}${affix}`, placeholder, disabled, spec.expression, spec.step)
    box.append(input)
    if (spec.unit) box.append(Object.assign(element("span", "ui-input-affix"), { textContent: spec.unit }))
    pair.append(box)
    input.addEventListener("change", () => {
      if (input.disabled || input instanceof HTMLInputElement && input.readOnly) return
      const text = input.value.trim()
      if (spec.options || !input.validity.badInput && validNumber(text, spec.expression)) {
        commit(accepted = inputs.map((field, i) => i === index ? text : field.value), index)
      } else input.value = accepted[index] ?? ""
    })
    return input
  })
  return pair
}

function numberSlider(input: HTMLInputElement, bounds: Bounds): HTMLElement {
  const control = element("span", "ui-number-slider")
  const range = element("input", "ui-slider")
  range.type = "range"
  range.dataset.configDerived = ""
  range.setAttribute("aria-label", `${input.getAttribute("aria-label")}滑块`)
  let accepted = input.value
  const sync = () => {
    accepted = input.value
    const value = Number(accepted) || 0
    const { min, max } = bounds
    const decimals = input.value.split(".")[1]?.length ?? 0
    const step = bounds.step ?? (Number(input.step) || 10 ** -decimals)
    range.min = String(Math.min(min, input.value ? value : min))
    range.max = String(Math.max(max, input.value ? value : min))
    // 当前值不恰好落在粗步长上时，保留原值及其精度。
    const ticks = (value - Number(range.min)) / step
    range.step = String(input.value && Math.abs(ticks - Math.round(ticks)) > 1e-8 ? 10 ** -decimals : step)
    range.value = String(input.value ? value : Math.max(min, 0))
    range.disabled = input.disabled || input.readOnly || input.validity.badInput || !validNumber(input.value.trim())
    range.setAttribute("aria-valuetext", input.value || input.placeholder || "未设置")
  }
  range.addEventListener("input", () => {
    if (range.disabled || input.disabled || input.readOnly) return
    input.value = range.value
    range.setAttribute("aria-valuetext", range.value)
  })
  range.addEventListener("change", () => {
    if (!range.disabled && !input.disabled && !input.readOnly && range.value !== accepted) {
      input.value = range.value
      commitNumberInput(input, range, ".ui-number-slider > input")
    }
    sync()
  })
  range.addEventListener("pointercancel", () => {
    input.value = accepted
    sync()
  })
  for (const event of ["input", "change"]) input.addEventListener(event, sync)
  control.append(range)
  sync()
  return control
}

/** 仍自己拼行的检查器（搜狗、手心）用的一排带前缀的数值框；`onChange` 拿到全部格子的值。 */
export function numberParts(row: HTMLElement, label: string, affixes: string[], values: string[], onChange: (values: string[], index: number) => void, columns?: number): void {
  row.append(partsControl({ kind: "parts", affixes, values, columns, step: values.some((value) => value.includes(".")) ? undefined : 1 }, label, "未设置", !services.editing(), (next, index) => {
    if (next[index] !== "") onChange(next, index)
  }))
}

/* —— 选项 —— */
function choiceControl(spec: Extract<FieldSpec, { kind: "choice" }>, label: string, disabled: boolean, commit: (value: string) => void, placeholder = "未设置"): HTMLElement {
  const known = spec.options.some(([value]) => value === spec.value)
  const icons = spec.options.every(([, , icon]) => icon)
  const labeled = icons && spec.layout === "labeled"
  if (spec.layout !== "select" && (known || !spec.value) && (spec.layout === "grid3" || spec.layout === "wrap" || spec.options.length <= 4)) {
    const group = element("span", "ui-segmented")
    group.setAttribute("role", "group")
    group.setAttribute("aria-label", label)
    if (labeled) group.dataset.fill = ""
    else if (icons) group.dataset.variant = "icon"
    if (spec.layout === "grid3") group.dataset.layout = "grid3"
    if (spec.layout === "wrap") group.dataset.layout = "wrap"
    for (const [value, text, icon] of spec.options) {
      const button = element("button")
      button.type = "button"
      button.disabled = disabled
      button.setAttribute("aria-pressed", String(value === spec.value))
      button.setAttribute("aria-label", text)
      if (labeled) button.append(createIcon(icon!, 14), text)
      else if (icons) {
        button.title = text
        button.append(createIcon(icon!, 14))
      } else button.textContent = text
      // 取消默认动作：所在行若是 <label>，提交后控件重建，标签会把这次点击再转给第一个按钮。
      button.addEventListener("click", (event) => { event.preventDefault(); if (value !== spec.value) commit(value) })
      group.append(button)
    }
    return group
  }
  const box = element("span", "ui-input ui-select")
  const select = element("select")
  select.disabled = disabled
  select.setAttribute("aria-label", label)
  if (!spec.value && (spec.unset || !known)) select.append(new Option(placeholder, ""))
  else if (!known) select.append(new Option(`${spec.value}（自定义值）`, spec.value))
  select.append(...spec.options.map(([value, text]) => new Option(text, value)))
  select.value = spec.value
  select.addEventListener("change", () => commit(select.value))
  box.append(select)
  return box
}

/** 可组合的功能标识：每项一个 aria-pressed 按钮，`keepOne` 时最后一项不能取消（提示写在 title 里）。 */
function flagsControl(spec: Extract<FieldSpec, { kind: "flags" }>, label: string, disabled: boolean, commit: (values: string[]) => void): HTMLElement {
  const group = element("span", "ui-segmented")
  group.dataset.multiple = ""
  group.setAttribute("role", "group")
  group.setAttribute("aria-label", label)
  const options = [...spec.options, ...spec.values.filter((value) => !spec.options.some(([option]) => option === value)).map((value): Choice => [value, `${value}（扩展）`])]
  const icons = options.every(([, , icon]) => icon)
  if (icons) group.dataset.variant = "icon"
  for (const [value, text, icon] of options) {
    const on = spec.values.includes(value)
    const button = element("button")
    button.type = "button"
    if (icons) button.append(createIcon(icon!, 14))
    else button.textContent = text
    button.setAttribute("aria-label", text)
    button.setAttribute("aria-pressed", String(on))
    button.title = `${label}：${value}`
    button.disabled = disabled || Boolean(spec.keepOne) && on && spec.values.length === 1
    if (button.disabled && !disabled) button.title = spec.keepOne!
    button.addEventListener("click", (event) => {
      event.preventDefault()
      commit(on ? spec.values.filter((item) => item !== value) : [...spec.values, value])
    })
    group.append(button)
  }
  return group
}

/* —— 颜色：原生取色、十六进制输入、不透明度 % —— */
type Rgba = { rgb: string; alpha: number }
const COLOR_PREFIX = /^(?:0x|#)/i

/** 存储写法（codec）：BDS / 手心 / BDA 是 AARRGGBB，搜狗是 0xAARRGGBB，手心动画是 #RRGGBB；读时都接受 6 / 8 位与 # / 0x 前缀。 */
function decodeColor(value: string): Rgba | undefined {
  const hex = value.trim().replace(COLOR_PREFIX, "")
  if (!/^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(hex)) return
  const argb = (hex.length === 6 ? `FF${hex}` : hex).toUpperCase()
  return { rgb: argb.slice(2), alpha: Number.parseInt(argb.slice(0, 2), 16) }
}

function encodeColor(codec: ColorCodec, { rgb, alpha }: Rgba): string {
  if (codec === "#rgb") return `#${rgb}`
  const argb = `${alpha.toString(16).padStart(2, "0").toUpperCase()}${rgb}`
  return codec === "0xargb" ? `0x${argb}` : argb
}

function colorControl(value: string, { codec, details, clearable = true }: ColorOptions, label: string, disabled: boolean, mixed: boolean, commit: (value: string, merge: (current: string) => string) => void, state?: string): HTMLElement {
  const current = mixed ? undefined : decodeColor(value)
  const root = element("span", "ui-color-field")
  const swatch = element("span", "ui-swatch ui-checker")
  const picker = element("input")
  picker.type = "color"
  picker.disabled = disabled
  picker.value = `#${current?.rgb ?? "000000"}`
  picker.setAttribute("aria-label", `${label}取色`)
  picker.title = `${state ? `${state} · ` : ""}${mixed ? "混合" : value || "未设置"}`
  const fill = element("canvas")
  fill.width = fill.height = 1
  fill.setAttribute("aria-hidden", "true")
  if (current) {
    const context = fill.getContext("2d")
    if (context) {
      context.fillStyle = `#${current.rgb}${current.alpha.toString(16).padStart(2, "0")}`
      context.fillRect(0, 0, 1, 1)
    }
  }
  swatch.append(fill, picker)
  root.append(swatch)
  if (details) {
    root.dataset.variant = "labeled"
    if (state) root.prepend(Object.assign(element("span", "ui-color-caption"), { textContent: state }))
  }
  // 只改被改的分量：色相变时保留原透明度的精确字节，多目标时各自保留另一半。
  const write = (part: Partial<Rgba>) => {
    const merge = (other: string) => encodeColor(codec, { rgb: "000000", alpha: 255, ...decodeColor(other), ...part })
    commit(merge(mixed ? "" : value), merge)
  }
  let committedColor = picker.value
  const commitColor = () => {
    committedColor = picker.value
    write({ rgb: committedColor.slice(1).toUpperCase() })
  }
  const commitAfterPickerCloses = () => {
    if (picker.isConnected && picker.value !== committedColor) commitColor()
  }
  picker.addEventListener("change", () => {
    // iPhone 在拖动原生滑块时就发 change；写回会重建控件并关闭弹窗。
    if (services.colorPickerCommitsOnBlur() && picker === picker.ownerDocument.activeElement) {
      picker.addEventListener("blur", commitAfterPickerCloses, { once: true })
    } else commitColor()
  })
  const clearColor = () => commit("", () => "")
  const code = details ? textInput(current ? `#${current.rgb}` : "", `${label}色值`, mixed ? "混合" : "未设置", disabled) : undefined
  if (code) {
    const box = element("span", "ui-input")
    box.dataset.mono = ""
    code.spellcheck = false
    code.autocapitalize = "off"
    code.defaultValue = code.value
    code.addEventListener("input", () => code.setCustomValidity(""))
    code.addEventListener("change", () => {
      const hex = code.value.trim()
      if (!hex && clearable) return clearColor()
      const parsed = decodeColor(hex)
      code.setCustomValidity(parsed ? "" : "请输入 6 位 RGB 或 8 位 ARGB 十六进制色值")
      if (!parsed) { code.reportValidity(); return }
      code.defaultValue = code.value = `#${parsed.rgb}`
      write(hex.replace(COLOR_PREFIX, "").length === 8 ? parsed : { rgb: parsed.rgb })
    })
    code.addEventListener("keydown", (event) => {
      if (event.isComposing) return
      if (event.key === "Enter") { event.preventDefault(); code.blur() }
      if (event.key === "Escape" && code.value !== code.defaultValue) {
        event.preventDefault()
        code.value = code.defaultValue
        code.setCustomValidity("")
      }
    })
    box.append(code)
    root.append(box)
  }
  if (codec !== "#rgb") {
    const box = element("span", "ui-input")
    const alpha = element("input")
    alpha.type = "number"
    alpha.min = "0"
    alpha.max = "100"
    alpha.step = "1"
    alpha.value = current ? String(Math.round(current.alpha / 2.55)) : ""
    alpha.placeholder = mixed ? "混合" : "100"
    alpha.disabled = disabled
    alpha.setAttribute("aria-label", `${label}不透明度`)
    alpha.addEventListener("change", () => {
      const percent = Number(alpha.value)
      if (alpha.value === "" || !(percent >= 0 && percent <= 100)) alpha.value = current ? String(Math.round(current.alpha / 2.55)) : ""
      else write({ alpha: Math.round(percent * 255 / 100) })
    })
    box.append(alpha, Object.assign(element("span", "ui-input-affix"), { textContent: "%" }))
    root.append(box)
  }
  if (code && state && !mixed && !value.trim()) {
    root.dataset.configPending = ""
    const add = styleReferenceAddButton(`添加${label}`, () => {
      root.removeAttribute("data-config-pending")
      add.remove()
      code.focus()
    }, disabled)
    root.append(add)
  }
  return root
}

/* —— 图片：左侧可编辑的名称，右侧图片，点图片选择（DESIGN.md §10） —— */
function imageControl(spec: Extract<FieldSpec, { kind: "image" }>, label: string, disabled: boolean, commit: (value: string) => void): HTMLElement {
  const name = element("input", "ui-style-ref-name")
  name.value = spec.value
  name.placeholder = spec.placeholder ?? "未设置"
  name.disabled = disabled
  name.spellcheck = false
  name.setAttribute("aria-label", label)
  name.addEventListener("change", () => commit(name.value.trim()))
  const visual = spec.load()?.catch(() => undefined)
  const pickLabel = spec.pickLabel ?? `更换${label}`
  const card = styleReferenceCard({
    name,
    reference: spec.pick ? { label: pickLabel, run: spec.pick } : undefined,
    states: [{
      label: spec.pick ? pickLabel : label,
      draw: async (canvas) => { const loaded = await visual; if (loaded) drawVisualPreview(canvas, [loaded], false) },
      onClick: spec.pick && !disabled ? () => spec.pick!() : undefined,
    }],
    disabled,
  })
  if (spec.suggestions?.length) card.append(suggestions(name, spec.suggestions))
  return card
}

/** 按需加载并挂载候选栏工具图标区块（仅在宿主仍连接且文档未切换时替换占位符）。 */
export function mountToolbarIconSection(host: HTMLElement, isCurrent: () => boolean, onMount?: () => void): void {
  const placeholder = document.createComment("toolbar-icons")
  host.append(placeholder)
  void import("./toolbar-icon-inspector").then(({ toolbarIconSection }) => {
    if (placeholder.isConnected && isCurrent()) {
      placeholder.replaceWith(toolbarIconSection())
      onMount?.()
    }
  })
}
