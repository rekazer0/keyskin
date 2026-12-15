import { element, searchField } from "../dom-element"
import { settingsWorkspace } from "./dom"

export function wireSettingsSearch(tabs: HTMLButtonElement[], reveal: (target: Element) => void): void {
  const sidebar = settingsWorkspace.querySelector<HTMLElement>(".settings-sidebar")!
  const categories = sidebar.querySelector<HTMLElement>(".settings-categories")!
  const results = element("div", "settings-results")
  results.hidden = true
  results.id = "settings-results"
  results.setAttribute("role", "listbox")
  results.setAttribute("aria-label", "匹配的设置")
  const field = searchField({ label: "搜索设置", onInput: render })
  const input = field.querySelector("input")!
  input.placeholder = "搜索设置"
  input.setAttribute("aria-controls", results.id)
  sidebar.prepend(field)
  sidebar.append(results)

  function clear(): void {
    if (input.value) field.querySelector("button")!.click()
  }

  function select(option?: HTMLElement): void {
    results.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false")
    if (!option) return input.removeAttribute("aria-activedescendant")
    option.setAttribute("aria-selected", "true")
    input.setAttribute("aria-activedescendant", option.id)
    option.scrollIntoView({ block: "nearest" })
  }

  function render(query: string): void {
    categories.hidden = Boolean(query)
    results.hidden = !query
    results.replaceChildren()
    select()
    if (!query) return
    const matches = (label: string) => label.toLowerCase().includes(query.toLowerCase())
    for (const tab of tabs) {
      if (tab.hidden) continue
      const page = document.getElementById(tab.getAttribute("aria-controls")!)!
      const category = tab.textContent!.trim()
      const add = (label: string, target: HTMLElement) => {
        const option = element("button", "ui-list-item")
        option.type = "button"
        option.tabIndex = -1
        option.id = `settings-match-${results.childElementCount}`
        option.setAttribute("role", "option")
        option.setAttribute("aria-selected", "false")
        const copy = element("span", "ui-list-item-text")
        copy.textContent = label
        if (label !== category) {
          const group = target.closest(".settings-group")
          const heading = group?.ariaLabelledByElements?.[0]?.textContent ?? group?.querySelector("h3")?.textContent
          const context = heading && heading !== label ? `${category} · ${heading}` : category
          copy.append(Object.assign(element("small"), { textContent: context }))
        }
        option.append(copy)
        option.addEventListener("click", () => {
          clear()
          tab.click()
          reveal(target)
          const control = target.querySelectorAll<HTMLElement>('input, select, button, summary, a[href]')
          const focus = [...control].find(node => !node.matches(":disabled, [tabindex='-1']") && node.getClientRects().length)
          const destination = focus ?? tab
          destination.focus({ preventScroll: true })
          if (target !== page) target.scrollIntoView({ block: "center" })
        })
        results.append(option)
      }
      if (matches(category)) add(category, page)
      // Only index labels. Account information, paths and credential values stay out of search.
      for (const row of page.querySelectorAll<HTMLElement>(".settings-group, .model-visibility, .settings-row, .mcp-config-cell, .model-field, .model-choices-section, .source-directory-setting")) {
        if (row.closest("[hidden]:not(.settings-page, .settings-group)")) continue
        const view = row.matches(".settings-group") && row.getAttribute("aria-labelledby")
        if (view && page.id === "settings-model-section") {
          const title = document.getElementById(view)!.textContent!
          if (matches(title)) add(title, row)
        }
        const label = row.querySelector(":scope > span:first-child, :scope > .model-subsection-head > span, h3")
        if (!label) continue
        const copy = label.cloneNode(true) as HTMLElement
        for (const note of copy.querySelectorAll("small, a, .ui-badge")) note.remove()
        const title = copy.textContent!.trim()
        if (title && matches(title) && title !== category) add(title, row)
      }
    }
    if (!results.childElementCount) {
      results.append(Object.assign(element("p"), { textContent: "没有匹配的设置" }))
    } else select(results.querySelector("button")!)
  }

  input.addEventListener("keydown", event => {
    if (event.isComposing || !["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return
    event.preventDefault()
    const current = results.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (!current) return
    if (event.key === "Enter") current.click()
    else select((event.key === "ArrowDown" ? current.nextElementSibling ?? results.firstElementChild
      : current.previousElementSibling ?? results.lastElementChild) as HTMLElement)
  })
  document.addEventListener("keydown", event => {
    if (settingsWorkspace.hidden || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f" || !input.getClientRects().length) return
    event.preventDefault()
    input.select()
  })
  settingsWorkspace.addEventListener("settings-exit", clear)
  const narrow = matchMedia("(max-width: 760px)")
  const syncOrientation = () => {
    clear()
    categories.setAttribute("aria-orientation", narrow.matches ? "horizontal" : "vertical")
    categories.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  narrow.addEventListener("change", syncOrientation)
  syncOrientation()
}
