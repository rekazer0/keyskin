import { element, selectControl } from "../dom-element.ts"
import { createDialog } from "../dialog.ts"
import { designChoices, exportDesignPsd } from "./design-export"
import { runFileOperation } from "./file-operations"
import { appState } from "./state"

export function openDesignExportDialog(): void {
  const choices = designChoices()
  const currentIndex = choices.findIndex(choice => choice.kind === "keyboard" && choice.path === appState.layoutPath)
  if (currentIndex > 0) choices.unshift(...choices.splice(currentIndex, 1))
  const { dialog, body, footer, focusDefault } = createDialog({
    title: "导出 PSD 设计稿",
    variant: "psd-export",
    mobileSheet: true,
    formClass: "ui-form",
    bodyLayout: "stack",
  })
  const { root: modeWrap, select: mode } = selectControl(
    [["merged", "合并到一份 PSD"], ["split", "每个布局一份 PSD"]],
    { id: "psd-export-mode" },
  )
  const field = element("label", "ui-field")
  field.htmlFor = mode.id
  field.append(Object.assign(element("span"), { textContent: "导出方式" }), modeWrap)
  const note = element("p", "ui-field-note")
  note.setAttribute("role", "status")
  const toggleAll = Object.assign(element("button", "ui-button"), { type: "button" })
  toggleAll.dataset.variant = "quiet"
  const list = element("div")
  list.setAttribute("role", "group")
  list.setAttribute("aria-label", "导出布局")
  let anchorIndex = 0
  const inputs = choices.map((choice, index) => {
    const row = element("label", "ui-list-item")
    const input = Object.assign(element("input"), { type: "checkbox", checked: index === 0 })
    row.addEventListener("click", event => {
      if (!event.shiftKey) {
        anchorIndex = index
        return
      }
      if (event.target !== input) event.preventDefault()
      input.focus({ preventScroll: true })
      const start = Math.min(anchorIndex, index)
      const end = Math.max(anchorIndex, index)
      for (const item of inputs.slice(start, end + 1)) item.checked = true
      sync()
    })
    row.addEventListener("contextmenu", event => {
      // macOS 将 Ctrl + 左键发为上下文菜单事件。
      if (!event.ctrlKey || event.button !== 0) return
      event.preventDefault()
      input.focus({ preventScroll: true })
      input.click()
    })
    row.append(input, Object.assign(element("span"), { textContent: choice.name }))
    list.append(row)
    return input
  })
  const cancel = Object.assign(element("button", "ui-button"), { textContent: "取消", value: "cancel" })
  const submit = Object.assign(element("button", "ui-button"), { textContent: "导出", value: "export" })
  submit.dataset.variant = "primary"
  const sync = () => {
    const count = inputs.filter(input => input.checked).length
    submit.disabled = count === 0
    toggleAll.textContent = count === inputs.length ? "取消全选" : "全选布局"
    note.textContent = !choices.length ? "当前皮肤没有可导出的布局" : count === 0 ? "请选择要导出的布局"
      : mode.value === "split" && count > 1 ? `已选 ${count} 个布局，PSD 文件将打包为 ZIP` : `已选 ${count} 个布局`
  }
  const setAll = (check: boolean) => {
    inputs.forEach(input => { input.checked = check })
    sync()
  }
  toggleAll.hidden = choices.length < 2
  toggleAll.addEventListener("click", () => setAll(inputs.some(input => !input.checked)))
  list.addEventListener("mousedown", event => {
    if (event.shiftKey) event.preventDefault()
  })
  dialog.addEventListener("keydown", event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "a") return
    event.preventDefault()
    event.stopPropagation()
    setAll(true)
  })
  body.addEventListener("change", sync)
  sync()
  body.append(field, note, toggleAll, list)
  footer.append(cancel, submit)
  dialog.addEventListener("close", () => {
    const selected = choices.filter((_, index) => inputs[index].checked)
    if (dialog.returnValue === "export" && selected.length) {
      void runFileOperation("导出", () => exportDesignPsd(selected, mode.value === "split"))
    }
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
}
