import { skinStateDescription, skinStateFallbackText } from "../actions.ts"
import { closeDialog } from "../motion"
import { element, searchField, selectControl, segmentedControl } from "../dom-element"
import { bindDialog, createDialog } from "../dialog"
import { createIcon } from "../icons.ts"
import { stripSkinExtension } from "./skin-path"
import { appState } from "./state"
import { $, device, mobileWorkbench, mobileWorkbenchContext, orientation, previewModes, previewLayerPress, previewLayout, previewLayoutControl, skinState, skinStateControl, theme, mode } from "./dom"
import { loadShareDialog as openShareDialog } from "./export-entry"
import { selectChoice } from "./mobile-layout"
import { resetPreviewViewport, setGuidesVisible, setPreviewPanLocked } from "./preview-render"

export type WorkbenchPage = "resources" | "animation" | "source" | "ai" | "tools" | "canvas-options" | "settings"

let workbenchWired = false

/** 工作台与画布选项只组织现有操作，不复制业务逻辑。 */
export function wireMobileWorkbench(openPage: (page: WorkbenchPage) => void): void {
  if (workbenchWired) return
  workbenchWired = true
  bindDialog(mobileWorkbench)
  for (const button of mobileWorkbench.querySelectorAll<HTMLButtonElement>("[data-workbench-close]")) {
    button.addEventListener("click", () => void closeDialog(mobileWorkbench))
  }
  for (const button of mobileWorkbench.querySelectorAll<HTMLButtonElement>("[data-workbench-page]")) {
    button.addEventListener("click", () => {
      const page = button.dataset.workbenchPage as WorkbenchPage
      if (button.getAttribute("aria-disabled") === "true") return
      void closeDialog(mobileWorkbench).then(() => openPage(page))
    })
  }
  $("#mobile-workbench-export").addEventListener("click", () => {
    void closeDialog(mobileWorkbench).then(() => openShareDialog())
  })
}

export function openWorkbench(): void {
  if (!appState.archive) return
  const name = stripSkinExtension($("#document-name").textContent?.trim() ?? "")
  const format = appState.archive.format.toUpperCase()
  mobileWorkbenchContext.textContent = [name, format, layoutLabel()].filter(Boolean).join(" · ")
  syncWorkbench()
  mobileWorkbench.showModal()
}

function layoutLabel(): string {
  return previewLayout.selectedOptions[0]?.textContent?.trim() || previewLayout.value
}

function syncWorkbench(): void {
  const loaded = Boolean(appState.archive)
  const resourceMeta = $("#workbench-resources-meta")
  const styleCount = $(".resource-count[data-resource-count='style']")?.textContent || document.querySelector("[data-resource-count='style']")?.textContent || ""
  resourceMeta.textContent = styleCount ? `${styleCount} 个样式` : "样式 · 图片 · 音效"
  const animationMeta = $("#workbench-animation-meta")
  const animationCount = $("#animation-library .ui-badge")?.textContent?.trim()
  animationMeta.textContent = animationCount ? `${animationCount} 段动效` : "动效与粒子"
  const sourceMeta = $("#workbench-source-meta")
  const sourceName = $("#source-name")?.textContent?.trim()
  sourceMeta.textContent = (sourceName || appState.selectedPath || "").split("/").pop() || "查看与编辑"
  const aiMeta = $("#workbench-ai-meta")
  const model = $("#ai-design-model") as HTMLSelectElement | null
  aiMeta.textContent = model?.value ? "已连接模型" : "对话辅助设计"
  for (const button of mobileWorkbench.querySelectorAll<HTMLButtonElement>("[data-workbench-page]")) {
    const page = button.dataset.workbenchPage
    if (page === "settings") continue
    button.disabled = !loaded && page !== "resources"
  }
}

export function openCanvasOptions(): void {
  const { dialog, body, focusDefault } = createDialog({
    title: "画布选项",
    subtitle: "设备、外观与编辑辅助",
    variant: "canvas-options",
    mobileSheet: true,
    className: "ui-canvas-options",
    footer: false,
  })
  const row = (label: string, control: HTMLElement) => {
    const field = element("div", "ui-field")
    field.append(Object.assign(element("span"), { textContent: label }), control)
    body.append(field)
    return field
  }
  const segmented = (label: string, select: HTMLSelectElement, choices?: readonly [string, string][]) => {
    const items = (choices ?? Array.from(select.options, option => [option.value, option.textContent?.trim() ?? option.value] as const))
      .map(([value, text]) => ({ value, label: text }))
    const group = segmentedControl(items, {
      label,
      value: select.value,
      onSelect: value => {
        const sync = () => {
          const buttons = [...group.querySelectorAll<HTMLButtonElement>("button")]
          for (const [index, button] of buttons.entries()) {
            button.setAttribute("aria-pressed", String(items[index]?.value === select.value))
          }
        }
        const pending = selectChoice(select, value)
        sync()
        void pending.finally(sync)
      },
    })
    row(label, group)
    return group
  }
  const toggle = (label: string, checked: boolean, change: (value: boolean) => void) => {
    const input = element("input", "ui-switch")
    input.type = "checkbox"
    input.setAttribute("role", "switch")
    input.checked = checked
    input.addEventListener("change", () => change(input.checked))
    const field = element("label", "ui-field")
    field.append(Object.assign(element("span"), { textContent: label }), input)
    body.append(field)
    return { field, input }
  }
  segmented("模式", mode, [["edit", "编辑"], ["preview", "预览"]])
  const press = toggle("按下状态", previewLayerPress.ariaPressed === "true", () => previewLayerPress.click())
  press.field.hidden = previewLayerPress.hidden
  const pressObserver = new MutationObserver(() => {
    press.field.hidden = previewLayerPress.hidden
    press.input.checked = previewLayerPress.ariaPressed === "true"
  })
  pressObserver.observe(previewLayerPress, { attributes: true, attributeFilter: ["aria-pressed", "hidden"] })

  const { root: deviceField } = selectControl(
    Array.from(device.options, option => [option.value, option.textContent?.trim() ?? option.value] as const),
    { label: device.getAttribute("aria-label") ?? "设备与画布背景", value: device.value, onChange: value => void selectChoice(device, value) },
  )
  if (!previewLayoutControl.hidden) {
    // 复用原下拉，切换方向、外观后选项与当前布局仍同步更新。
    const layoutField = element("span", "ui-input ui-select")
    layoutField.append(previewLayout)
    row("布局", layoutField)
    dialog.addEventListener("close", () => previewLayoutControl.append(previewLayout), { once: true })
  }
  row("设备与背景", deviceField)
  segmented("方向", orientation)
  segmented("外观", theme)

  const modeItems = [...previewModes.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")]
  const modeNames: Record<string, string> = { default: "默认", overview: "全局", flat: "图层", "3d": "3D" }
  const modeChoices = segmentedControl(
    modeItems.map((item, index) => ({
      value: item.dataset.previewMode ?? String(index),
      label: modeNames[item.dataset.previewMode ?? ""] ?? item.textContent?.trim() ?? "",
    })),
    {
      label: "预览模式",
      value: modeItems.find(item => item.ariaChecked === "true")?.dataset.previewMode ?? "",
      onSelect: value => { modeItems.find(item => item.dataset.previewMode === value)?.click() },
    },
  )
  const modeButtons = [...modeChoices.querySelectorAll<HTMLButtonElement>("button")]
  const syncModes = () => modeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(modeItems[index]?.ariaChecked === "true")))
  const modeObserver = new MutationObserver(syncModes)
  for (const item of modeItems) modeObserver.observe(item, { attributes: true, attributeFilter: ["aria-checked"] })
  syncModes()
  row("预览模式", modeChoices)
  toggle("辅助线与安全区", appState.guidesVisible, setGuidesVisible)
  toggle("单指拖动平移", !appState.previewPanLocked, value => setPreviewPanLocked(!value))

  const zoom = segmentedControl(
    [{ value: "reset", label: "恢复到 100%" }, { value: "fit", label: "适配画布" }],
    { label: "画布缩放", variant: "actions", onSelect: value => resetPreviewViewport(value === "fit") },
  )
  row("缩放", zoom)

  dialog.addEventListener("close", () => {
    modeObserver.disconnect()
    pressObserver.disconnect()
    $("#mobile-canvas-options")?.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
}

type SkinStateItem = {
  value: string
  code: string
  label: string
  keywords: string
  selected: boolean
}

function skinStateItems(): SkinStateItem[] {
  const current = skinState.value
  const numbers = new Set<number>()
  for (const option of skinState.options) {
    if (!option.value) continue
    const state = Number(option.value)
    if (Number.isInteger(state) && state > 0) numbers.add(state)
  }
  const items: SkinStateItem[] = [{
    value: "",
    code: "S0",
    label: skinStateDescription(0),
    keywords: `s0 0 默认 ${skinStateDescription(0)}`.toLowerCase(),
    selected: current === "" || current === "0",
  }]
  for (const state of [...numbers].sort((a, b) => a - b)) {
    const description = skinStateDescription(state)
    const fallback = skinStateFallbackText(state)
    const label = description || fallback || ""
    items.push({
      value: String(state),
      code: `S${state}`,
      label,
      keywords: [`s${state}`, String(state), description, fallback].filter(Boolean).join(" ").toLowerCase(),
      selected: current === String(state),
    })
  }
  return items
}

export function openSkinStatePicker(): void {
  if (skinStateControl.hidden || !skinState.options.length) return
  if (document.querySelector('dialog[open][data-variant="skin-state"]')) return
  const items = skinStateItems()
  const { dialog, body, focusDefault } = createDialog({
    title: "S 码选择器",
    variant: "skin-state",
    mobileSheet: true,
    className: "ui-skin-state-picker",
    footer: false,
  })
  const list = element("div", "ui-skin-state-list")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", "S 码选择器")
  const empty = element("p", "ui-empty")
  empty.textContent = "没有匹配的 S 码"
  empty.hidden = true

  let visibleButtons: HTMLButtonElement[] = []
  const pick = (value: string) => {
    void selectChoice(skinState, value)
    void closeDialog(dialog)
  }
  const render = (rawQuery: string) => {
    const query = rawQuery.trim().toLowerCase()
    const filtered = query ? items.filter(item => item.keywords.includes(query)) : items
    visibleButtons = filtered.map(item => {
      const button = element("button", "ui-skin-state-option")
      button.type = "button"
      button.setAttribute("role", "option")
      button.dataset.skinState = item.value
      button.setAttribute("aria-selected", String(item.selected))
      const code = element("span", "ui-skin-state-code")
      code.textContent = item.code
      const label = element("span", "ui-skin-state-label")
      label.textContent = item.label
      const check = element("span", "ui-skin-state-check")
      check.setAttribute("aria-hidden", "true")
      if (item.selected) check.append(createIcon("check", 16))
      button.append(code, label, check)
      button.addEventListener("click", () => pick(item.value))
      return button
    })
    list.replaceChildren(...visibleButtons, empty)
    empty.hidden = visibleButtons.length > 0
  }

  const search = searchField({ label: "搜索 S 码或状态名称", onInput: render })
  const searchInput = search.querySelector<HTMLInputElement>("input")!
  searchInput.placeholder = "搜索 S 码或状态名称"
  searchInput.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" && visibleButtons.length) {
      event.preventDefault()
      visibleButtons[0].focus()
    } else if (event.key === "Enter" && searchInput.value.trim() && visibleButtons.length) {
      event.preventDefault()
      visibleButtons[0].click()
    }
  })
  list.addEventListener("keydown", event => {
    if (!visibleButtons.length) return
    const current = visibleButtons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === "ArrowDown" ? Math.min(visibleButtons.length - 1, current + 1)
      : event.key === "ArrowUp" ? Math.max(0, current - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? visibleButtons.length - 1
      : -1
    if (next < 0) return
    event.preventDefault()
    visibleButtons[next]?.focus()
  })

  render("")
  body.append(search, list)
  dialog.addEventListener("close", () => {
    skinStateControl.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  const active = list.querySelector<HTMLButtonElement>('[aria-selected="true"]')
  if (active) {
    active.scrollIntoView({ block: "nearest" })
    active.focus({ preventScroll: true })
  } else {
    focusDefault()
  }
}
