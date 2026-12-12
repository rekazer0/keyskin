import { builtInProjectTemplateExtension } from "./operations.ts"
import { hydrateTemplateCardPreviews } from "./template-preview"
import { bindListboxKeys, element } from "./dom-element.ts"
import { createIcon } from "./icons.ts"

export function projectChoice(form: HTMLFormElement): string {
  return String(new FormData(form).get("project-template") ?? "")
}

export function initializeProjectChooser(form: HTMLFormElement): void {
  form.classList.add("project-chooser", "ui-form")
  const heading = form.querySelector("h2")!
  const header = form.querySelector("header")!
  header.className = "ui-dialog-header"
  const title = element("div")
  const count = element("span", "project-template-count")
  title.append(
    heading,
    count,
    Object.assign(element("p"), { textContent: "单击任意模板即可创建并开始编辑；社区模板仅供技术交流，请勿商用，如有侵权请联系作者下架。" }),
    Object.assign(element("p", "mobile-project-chooser-subtitle"), { textContent: "点选模板作为起点，创建后可自由编辑" }),
  )
  header.replaceChildren(title)

  const body = element("div", "ui-dialog-body project-chooser-body")
  const section = form.querySelector("fieldset")!
  const options = [...section.querySelectorAll<HTMLLabelElement>("label.project-template-option")]
  count.textContent = `${options.length} 个模板`
  const grid = element("div", "project-template-grid")
  grid.setAttribute("role", "listbox")
  grid.setAttribute("aria-label", "内置模板")
  for (const option of options) {
    const input = option.querySelector<HTMLInputElement>("input")!
    input.hidden = true
    option.className = "ui-project-card template-card project-template-card"
    option.dataset.template = input.value
    option.dataset.variant = "template"
    option.setAttribute("role", "option")
    option.title = "单击或按 Enter 新建皮肤"
    const preview = document.createElement("span")
    preview.className = "template-preview"
    preview.setAttribute("aria-hidden", "true")
    option.prepend(preview)
    const info = option.querySelector<HTMLSpanElement>("span:not(.template-preview)")!
    const row = element("span", "project-template-name")
    const check = createIcon("circle-check", 14)
    check.classList.add("project-template-check")
    row.append(info.querySelector("strong")!, check)
    const meta = element("span", "template-meta")
    const format = element("em")
    format.textContent = builtInProjectTemplateExtension(input.value)
    meta.append(info.querySelector("small")!, format)
    info.replaceChildren(row, meta)
    option.addEventListener("click", event => {
      event.preventDefault()
      input.checked = true
      syncSelection()
      const format = form.querySelector<HTMLOutputElement>("#mobile-new-format")
      if (format) format.value = `${builtInProjectTemplateExtension(input.value).replace(".", "").toUpperCase()} · 9 键`
      if (form.closest("#new-project-dialog")) return
      form.requestSubmit()
    })
    option.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        option.click()
      }
    })
    grid.append(option)
  }
  const syncSelection = () => {
    for (const option of options) {
      const selected = option.querySelector<HTMLInputElement>("input")!.checked
      option.setAttribute("aria-selected", String(selected))
      option.tabIndex = selected ? 0 : -1
    }
    const selected = options.find(option => option.querySelector<HTMLInputElement>("input")!.checked)
    const format = form.querySelector<HTMLOutputElement>("#mobile-new-format")
    if (format && selected) format.value = `${builtInProjectTemplateExtension(selected.dataset.template ?? "").replace(".", "").toUpperCase()} · 9 键`
  }
  bindListboxKeys(grid, option => {
    option.querySelector<HTMLInputElement>("input")!.checked = true
    syncSelection()
    option.focus()
    option.scrollIntoView({ block: "nearest" })
  })
  syncSelection()
  section.replaceChildren(grid)
  body.append(section)
  header.after(body)
  void hydrateTemplateCardPreviews(body, { lazy: true })
}
