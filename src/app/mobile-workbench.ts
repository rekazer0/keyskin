import { closeDialog } from "../motion"
import { element } from "../dom-element"
import { bindDialog } from "./ask"
import { appState } from "./state"
import { $, device, mobileWorkbench, mobileWorkbenchContext, orientation, previewModes, previewLayerPress, previewLayout, theme, mode } from "./dom"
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
  $("#mobile-more").addEventListener("click", () => openWorkbench())
  $("#mobile-canvas-options").addEventListener("click", () => openCanvasOptions())
}

function openWorkbench(): void {
  if (!appState.archive) return
  const name = $("#document-name").textContent?.trim() ?? ""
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
  resourceMeta.textContent = styleCount ? `${styleCount} 个样式 · 切片与音效` : "样式、图片与音效"
  const animationMeta = $("#workbench-animation-meta")
  const animationCount = $("#animation-library .ui-badge")?.textContent?.trim()
  animationMeta.textContent = animationCount ? `${animationCount} 段动效` : "动效与粒子"
  const sourceMeta = $("#workbench-source-meta")
  const sourceName = $("#source-name")?.textContent?.trim()
  sourceMeta.textContent = sourceName || appState.selectedPath?.split("/").pop() || "当前文件"
  const aiMeta = $("#workbench-ai-meta")
  const model = $("#ai-design-model") as HTMLSelectElement | null
  aiMeta.textContent = model?.value ? "已连接模型" : "对话与草稿"
  for (const button of mobileWorkbench.querySelectorAll<HTMLButtonElement>("[data-workbench-page]")) {
    const page = button.dataset.workbenchPage
    if (page === "settings") continue
    button.disabled = !loaded && page !== "resources"
  }
  const animation = mobileWorkbench.querySelector<HTMLButtonElement>("[data-workbench-page='animation']")
  if (animation) animation.disabled = !loaded
  const source = mobileWorkbench.querySelector<HTMLButtonElement>("[data-workbench-page='source']")
  if (source) source.disabled = !loaded
  const ai = mobileWorkbench.querySelector<HTMLButtonElement>("[data-workbench-page='ai']")
  if (ai) ai.disabled = !loaded
}

export function openCanvasOptions(): void {
  const dialog = element("dialog", "ui-dialog ui-mobile-sheet ui-canvas-options")
  dialog.dataset.variant = "canvas-options"
  dialog.setAttribute("aria-label", "画布选项")
  const form = element("form")
  form.method = "dialog"
  const header = element("header", "ui-dialog-header")
  const copy = element("div")
  copy.append(Object.assign(element("h2"), { textContent: "画布选项" }), Object.assign(element("p"), { textContent: "设备、外观与编辑辅助" }))
  header.append(copy)
  const body = element("div", "ui-dialog-body")
  const row = (label: string, control: HTMLElement) => {
    const field = element("div", "ui-field")
    field.append(Object.assign(element("span"), { textContent: label }), control)
    body.append(field)
    return field
  }
  const segmented = (label: string, select: HTMLSelectElement, choices?: readonly [string, string][]) => {
    const group = element("div", "ui-segmented")
    group.setAttribute("role", "group")
    group.setAttribute("aria-label", label)
    const options = choices ?? Array.from(select.options).map(option => [option.value, option.textContent?.trim() ?? option.value] as const)
    const buttons = options.map(([value, text]) => {
      const button = element("button")
      button.type = "button"
      button.textContent = text
      button.addEventListener("click", async () => {
        await selectChoice(select, value)
        for (const [index, sibling] of buttons.entries()) sibling.setAttribute("aria-pressed", String(options[index][0] === select.value))
      })
      group.append(button)
      return button
    })
    for (const [index, button] of buttons.entries()) button.setAttribute("aria-pressed", String(options[index][0] === select.value))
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
  segmented("模式", mode, [["edit", "编辑"], ["preview", "试打"]])
  const press = toggle("按下状态", previewLayerPress.ariaPressed === "true", () => previewLayerPress.click())
  press.field.hidden = previewLayerPress.hidden
  const pressObserver = new MutationObserver(() => {
    press.field.hidden = previewLayerPress.hidden
    press.input.checked = previewLayerPress.ariaPressed === "true"
  })
  pressObserver.observe(previewLayerPress, { attributes: true, attributeFilter: ["aria-pressed", "hidden"] })

  const deviceField = element("span", "ui-input ui-select")
  const deviceSelect = device.cloneNode(true) as HTMLSelectElement
  deviceSelect.removeAttribute("id")
  deviceSelect.value = device.value
  deviceSelect.addEventListener("change", () => selectChoice(device, deviceSelect.value))
  deviceField.append(deviceSelect)
  row("设备与背景", deviceField)
  segmented("方向", orientation)
  segmented("外观", theme)

  const modeItems = [...previewModes.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")]
  const modeNames: Record<string, string> = { default: "默认", overview: "全局", flat: "图层", "3d": "3D" }
  const modeChoices = element("div", "ui-segmented")
  modeChoices.setAttribute("role", "group")
  modeChoices.setAttribute("aria-label", "预览模式")
  const modeButtons = modeItems.map(item => {
    const button = element("button")
    button.type = "button"
    button.textContent = modeNames[item.dataset.previewMode ?? ""] ?? item.textContent?.trim() ?? ""
    button.addEventListener("click", () => item.click())
    modeChoices.append(button)
    return button
  })
  const syncModes = () => modeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(modeItems[index]?.ariaChecked === "true")))
  const modeObserver = new MutationObserver(syncModes)
  for (const item of modeItems) modeObserver.observe(item, { attributes: true, attributeFilter: ["aria-checked"] })
  syncModes()
  row("预览模式", modeChoices)
  toggle("辅助线与安全区", appState.guidesVisible, setGuidesVisible)
  toggle("单指拖动平移", !appState.previewPanLocked, value => setPreviewPanLocked(!value))

  const zoom = element("div", "ui-segmented")
  zoom.setAttribute("role", "group")
  zoom.setAttribute("aria-label", "画布缩放")
  for (const [label, fit] of [["恢复到 100%", false], ["适配画布", true]] as const) {
    const button = element("button")
    button.type = "button"
    button.textContent = label
    button.addEventListener("click", () => resetPreviewViewport(fit))
    zoom.append(button)
  }
  row("缩放", zoom)

  form.append(header, body)
  dialog.append(form)
  bindDialog(dialog)
  dialog.addEventListener("close", () => {
    modeObserver.disconnect()
    pressObserver.disconnect()
    dialog.remove()
    $("#mobile-canvas-options")?.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  dialog.querySelector<HTMLButtonElement>(".ui-dialog-header > .ui-icon-button")?.focus()
}
