export type NavigationKeysOptions = {
  horizontal?: boolean
  selectOnMove?: boolean | ((target: HTMLButtonElement) => boolean)
}

export function bindNavigationKeys(container: HTMLElement, selector: string, option: boolean | NavigationKeysOptions = false): void {
  const { horizontal, selectOnMove } = typeof option === "boolean"
    ? { horizontal: option, selectOnMove: option }
    : { horizontal: option.horizontal ?? Boolean(option.selectOnMove), selectOnMove: option.selectOnMove ?? false }
  const keys = ["ArrowUp", "ArrowDown", "Home", "End"]
  if (horizontal) keys.push("ArrowLeft", "ArrowRight")
  container.addEventListener("keydown", event => {
    const key = event.key
    if (event.defaultPrevented || event.isComposing || !keys.includes(key)) return
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(selector)].filter(button => !button.disabled && button.getClientRects().length)
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1
      : (index + (["ArrowDown", "ArrowRight"].includes(key) ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault()
    const target = buttons[next]
    const shouldSelect = typeof selectOnMove === "function" ? selectOnMove(target) : selectOnMove
    if (shouldSelect) target.click()
    target.focus()
  })
}

export function bindPageReorder(group: HTMLElement, pages: HTMLButtonElement[]): void {
  const storageKey = "workspace-navigation-order"
  const ordered = () => Array.from(group.children) as HTMLButtonElement[]
  const visibleOrdered = () => ordered().filter(button => !button.hidden)
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]")
    if (Array.isArray(saved) && saved.length) {
      const keys = new Set([...saved, ...pages.map(page => page.dataset.workspacePage)])
      for (const key of keys) {
        const page = pages.find(button => button.dataset.workspacePage === key)
        if (page) group.append(page)
      }
    }
  } catch { /* 损坏或不可用的本机存储不影响导航。 */ }
  const place = (page: HTMLButtonElement, before: Element | null) => {
    if (page.nextElementSibling === before) return
    const focused = document.activeElement === page
    group.insertBefore(page, before)
    if (focused) page.focus({ preventScroll: true })
    try { localStorage.setItem(storageKey, JSON.stringify(ordered().map(button => button.dataset.workspacePage))) }
    catch { /* 存储不可用时仍可在当前窗口排序。 */ }
  }
  for (const page of pages) page.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown")
  group.addEventListener("keydown", event => {
    const page = event.target as HTMLButtonElement
    if (!event.altKey || !pages.includes(page) || page.hidden || !["ArrowUp", "ArrowDown"].includes(event.key)) return
    event.preventDefault()
    const visible = visibleOrdered()
    const index = visible.indexOf(page)
    const sibling = event.key === "ArrowUp" ? visible[index - 1] : visible[index + 1]
    if (sibling) place(page, event.key === "ArrowUp" ? sibling : sibling.nextElementSibling)
    page.scrollIntoView({ block: "nearest" })
  })

  let gesture: { page: HTMLButtonElement; id: number; x: number; y: number; top: number; offsetY: number; active: boolean } | undefined
  let frame = 0
  let suppressClick = false
  const clearMarker = () => group.querySelector("[data-insert]")?.removeAttribute("data-insert")
  const cancel = () => {
    if (!gesture) return
    const { page, id } = gesture
    gesture = undefined
    cancelAnimationFrame(frame)
    frame = 0
    page.removeAttribute("data-reordering")
    page.style.removeProperty("translate")
    clearMarker()
    if (group.hasPointerCapture(id)) group.releasePointerCapture(id)
  }
  const targetAt = (x: number, y: number) => {
    const { left, right, top, bottom } = group.getBoundingClientRect()
    if (x < left || x >= right || y < top || y >= bottom) return
    const others = visibleOrdered().filter(page => page !== gesture?.page)
    const before = others.find(page => {
      const { top, height } = page.getBoundingClientRect()
      return y < top + height / 2
    }) ?? null
    return { before, marker: before ?? others.at(-1)!, top, bottom }
  }
  const preview = () => {
    frame = 0
    if (!gesture?.active) return
    clearMarker()
    const { page, x, y, top, offsetY } = gesture
    const target = targetAt(x, y)
    if (!target) {
      page.style.removeProperty("translate")
      return
    }
    if (page.nextElementSibling !== target.before) target.marker.dataset.insert = target.before ? "before" : "after"
    const height = page.offsetHeight
    const draggedTop = Math.max(target.top, Math.min(y - offsetY, target.bottom - height))
    const scroll = group.scrollTop
    page.style.translate = `0 ${draggedTop + scroll - top}px`
    const edge = height / 2
    const delta = Math.max(0, y - target.bottom + edge) - Math.max(0, target.top + edge - y)
    if (delta) group.scrollTop += delta / 4
    if (group.scrollTop !== scroll) frame = requestAnimationFrame(preview)
  }
  group.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return
    cancel()
    suppressClick = false
    if (event.pointerType !== "mouse") return
    const page = (event.target as Element).closest<HTMLButtonElement>("[data-workspace-page]:enabled")
    if (!page) return
    const { pointerId: id, clientX: x, clientY: y } = event
    const { top } = page.getBoundingClientRect()
    gesture = { page, id, x, y, top: top + group.scrollTop, offsetY: y - top, active: false }
  })
  window.addEventListener("pointermove", event => {
    if (!gesture || gesture.id !== event.pointerId) return
    const { clientX: x, clientY: y } = event
    if (!gesture.active) {
      if (Math.abs(y - gesture.y) < 6) return
      if (gesture.page.disabled || !group.getClientRects().length) return cancel()
      gesture.active = suppressClick = true
      gesture.page.dataset.reordering = ""
      group.setPointerCapture(gesture.id)
    }
    Object.assign(gesture, { x, y })
    if (!frame) frame = requestAnimationFrame(preview)
  })
  window.addEventListener("pointerup", event => {
    if (!gesture || gesture.id !== event.pointerId) return
    const { active, page } = gesture
    const target = active && !page.disabled && targetAt(event.clientX, event.clientY)
    cancel()
    if (target) place(page, target.before)
  })
  window.addEventListener("pointercancel", event => { if (gesture?.id === event.pointerId) cancel() })
  group.addEventListener("lostpointercapture", event => { if (event.target === group && gesture?.id === event.pointerId) cancel() })
  window.addEventListener("blur", cancel)
  window.addEventListener("keydown", event => {
    if (!gesture?.active || event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }, true)
  group.addEventListener("contextmenu", event => { if (gesture) event.preventDefault() })
  group.addEventListener("click", event => {
    if (!suppressClick || !event.detail) return
    event.preventDefault()
    event.stopPropagation()
  }, true)
}
