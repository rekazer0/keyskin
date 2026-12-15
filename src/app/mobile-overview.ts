import { element } from "../dom-element"
import { playReveal } from "../motion"
import { files } from "./dom"
import { railButton, revealActiveRailButton } from "./mobile-layout"
import { bindNavigationKeys } from "./navigation-keys"
import { mobilePortraitQuery } from "./platform"

// 分组栏只控制桌面概览中哪些行可见，不复制文件条目或它们的操作。
export function wireMobileOverview(project: HTMLElement): () => void {
  const rail = element("div", "inspector-rail")
  const nav = element("nav")
  nav.id = "mobile-overview-groups"
  nav.ariaLabel = "概览分组"
  rail.append(nav)
  bindNavigationKeys(nav, "button", true)
  new ResizeObserver(() => revealActiveRailButton(nav)).observe(rail)
  let overview: HTMLElement | undefined
  let selected: Element | null = null
  const expanded = new Map<HTMLDetailsElement, boolean>()
  function reset() {
    for (const [group, open] of expanded) group.open = open
    expanded.clear()
    rail.remove()
    nav.replaceChildren()
    overview = undefined
    selected = null
  }
  mobilePortraitQuery.addEventListener("change", reset)

  return () => {
    const root = files.querySelector<HTMLElement>(".sidebar-overview")
    if (!root) return
    const current = root.querySelector('[aria-current="true"]')
    const selectedGroup = current?.closest<HTMLElement>("[data-overview-group]")?.dataset.overviewGroup ?? "皮肤"
    if (root === overview) {
      if (current && current !== selected) {
        nav.querySelector<HTMLButtonElement>(`[data-group="${CSS.escape(selectedGroup)}"][aria-pressed="false"]`)?.click()
      }
      selected = current
      return
    }
    reset()
    overview = root
    selected = current
    const groups = new Map<string, HTMLElement[]>()
    for (const item of root.children) {
      if (!(item instanceof HTMLElement)) continue
      const key = item.dataset.overviewGroup ?? "皮肤"
      if (item.hidden && !("openingAnimation" in item.dataset && groups.has(key))) continue
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item)
      if (item instanceof HTMLDetailsElement) {
        expanded.set(item, item.open)
        item.open = true
      }
    }
    if (!groups.size) return
    const activate = (key: string, animate: boolean) => {
      for (const [name, items] of groups) {
        for (const item of items) item.toggleAttribute("data-overview-active", name === key)
      }
      for (const button of nav.querySelectorAll("button")) button.ariaPressed = String(button.dataset.group === key)
      files.scrollTop = 0
      revealActiveRailButton(nav)
      if (animate) playReveal(root)
    }
    for (const [key, items] of groups) {
      const label = items[0].querySelector(":scope > summary .nav-label")?.textContent || key
      const button = railButton(label)
      // 五字分类在窄侧栏中排成两行，完整名称保留在标题和无障碍标签中。
      if (label.length === 5 && label[2] === "与") {
        button.ariaLabel = label
        button.querySelector(".inspector-group-label")!.textContent = label.replace("与", "")
      }
      button.dataset.group = key
      button.addEventListener("click", () => activate(key, true))
      nav.append(button)
    }
    project.append(rail)
    const fallback = groups.has("键盘布局") ? "键盘布局" : [...groups.keys()][0]
    activate(current && groups.has(selectedGroup) ? selectedGroup : fallback, false)
  }
}
