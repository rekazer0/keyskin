import { element } from "../dom-element.ts"
import { closeDialog } from "../motion.ts"
import { createDialog, openListPicker, type ListPickerChoice } from "../dialog.ts"

type AskAction = { value: string; label: string; variant?: "primary" | "quiet" | "danger" }

export function openRenameDialog(name: string, commit: (name: string) => void): void {
  const { dialog, form, body, footer, focusDefault } = createDialog({ title: "重命名", size: "sm", formClass: "ui-form" })
  const input = element("input", "ui-input")
  input.value = name
  input.setAttribute("aria-label", "名称")
  input.spellcheck = false
  const error = element("p", "ui-field-error")
  error.setAttribute("role", "alert")
  body.append(input, error)
  const cancel = Object.assign(element("button", "ui-button"), { type: "button", textContent: "取消", value: "cancel" })
  cancel.addEventListener("click", () => void closeDialog(dialog, "cancel"))
  const save = Object.assign(element("button", "ui-button"), { textContent: "重命名" })
  save.dataset.variant = "primary"
  footer.append(cancel, save)
  form.addEventListener("submit", event => {
    event.preventDefault()
    try {
      const next = input.value.trim()
      if (!next || next === "." || next === ".." || /[\\/:\x00-\x1f]/.test(next)) {
        throw new Error("请输入有效名称，不能包含路径分隔符或控制字符")
      }
      commit(next)
      void closeDialog(dialog)
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason)
      input.focus()
    }
  })
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
}

/**
 * 删除与不可撤销操作统一使用（DESIGN.md §7）：一个 .ui-dialog[data-size=sm]，标题、可选的一句说明和一排按钮。
 * 返回被点按钮的 value；Esc、点遮罩或右上角关闭都算 "cancel"。有「取消」时焦点先落在它上面，否则落在主按钮。
 */
export function ask(options: { title: string; prompt?: string; detail?: string; deletion?: boolean; actions: AskAction[] }): Promise<string> {
  const { dialog, body, footer, focusDefault } = createDialog({ title: options.title, size: "sm", variant: "ask" })
  if (options.deletion) dialog.dataset.deleteConfirmation = ""
  if (options.prompt) dialog.dataset.layout = "confirmation"
  const card = element("section", "ui-confirmation-card")
  if (options.detail || options.prompt) {
    body.tabIndex = 0
    if (options.prompt) card.append(Object.assign(element("h3"), { textContent: options.prompt }))
    ;(options.prompt ? card : body).append(Object.assign(element("p"), { textContent: options.detail ?? "" }))
    if (options.prompt) body.append(card)
  } else {
    body.remove()
  }
  for (const action of options.actions) {
    const button = element("button", "ui-button")
    button.value = action.value
    button.textContent = action.label
    if (action.variant) button.dataset.variant = action.variant
    if (options.prompt && action.value !== "cancel") card.append(button)
    else footer.append(button)
  }
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue || "cancel"), { once: true }))
}

export async function confirmDeletion(title: string, detail = "删除后可撤销恢复。", confirmLabel = "删除"): Promise<boolean> {
  if (document.querySelector('dialog[open][data-delete-confirmation]')) return false
  return await ask({ title, detail, deletion: true, actions: [
    { value: "cancel", label: "取消" }, { value: "delete", label: confirmLabel, variant: "danger" },
  ] }) === "delete"
}

/** Select an existing resource without writing until confirmation. */
export function chooseReferenceValue(label: string, current: string, choices: ReadonlyArray<ListPickerChoice>, commit: (value: string) => void): void {
  openListPicker({
    title: `选择${label}`,
    searchLabel: `搜索${label}`,
    listLabel: label,
    current,
    choices,
    commit,
  })
}
