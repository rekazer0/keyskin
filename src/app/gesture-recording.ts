import { bindListboxKeys, bindOptionActivation, element, emptyState, searchField } from "../dom-element.ts"
import { createDialog } from "../dialog.ts"
import { actionDescription, knownFunctionCodes, knownSkinStates } from "../actions.ts"
import { isEditing } from "./edit-history"

export function openGestureChooser(input: HTMLInputElement): void {
  const { dialog, body, footer, focusDefault } = createDialog({
    title: "选择动作码",
    size: "sm",
  })
  const code = element("input", "ui-input")
  code.setAttribute("aria-label", "动作码")
  code.value = input.value
  code.placeholder = "未设置"
  code.autocomplete = "off"
  code.spellcheck = false
  const list = element("div", "ui-listbox")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", "全部动作码")
  const codes = [...new Set(["", input.value, ...knownFunctionCodes, ...knownSkinStates.map(state => `S${state}`)])]
  const choose = (row: HTMLElement) => {
    code.value = row.dataset.actionCode ?? ""
    for (const option of list.querySelectorAll<HTMLElement>('[role="option"]')) {
      option.setAttribute("aria-selected", String(option === row))
      option.tabIndex = option === row ? 0 : -1
    }
    row.focus()
  }
  const render = (query = "") => {
    const visible = codes.filter(value => `${value} ${actionDescription(value)}`.toLowerCase().includes(query.toLowerCase()))
    list.replaceChildren(...visible.map((value, index) => {
      const row = element("button", "ui-list-item")
      row.type = "button"
      row.dataset.actionCode = value
      row.setAttribute("role", "option")
      row.setAttribute("aria-selected", String(value === code.value))
      row.tabIndex = value === code.value || index === 0 && !visible.includes(code.value) ? 0 : -1
      row.textContent = value ? `${value} · ${actionDescription(value) || value}` : "未设置"
      row.addEventListener("click", () => choose(row))
      bindOptionActivation(row, () => { choose(row); apply.click() })
      return row
    }))
    if (!visible.length) list.append(emptyState("search-x"))
  }
  const search = searchField({ label: "搜索动作码", onInput: render })
  code.addEventListener("input", () => render(search.querySelector("input")!.value.trim()))
  bindListboxKeys(list, choose)
  body.append(search, list, code)
  const cancel = Object.assign(element("button", "ui-button"), { value: "cancel", textContent: "取消" })
  const apply = Object.assign(element("button", "ui-button"), { value: "apply", textContent: "绑定" })
  apply.dataset.variant = "primary"
  footer.append(cancel, apply)
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "apply" && input.isConnected && !input.disabled && !input.readOnly && isEditing()) {
      input.value = code.value.trim()
      input.dispatchEvent(new Event("input", { bubbles: true }))
      if (input.isConnected) input.dispatchEvent(new Event("change", { bubbles: true }))
    }
  }, { once: true })
  render()
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
}
