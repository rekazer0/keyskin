import { iconButton } from "../dom-element"
import { mobilePortraitQuery } from "./canvas-interaction"
import { appState } from "./state"
import { mobileInspectorResize, quickInspector, inspectorPane } from "./dom"
import { cssTimeMs } from "../motion"
import { wireGestureRecording } from "./gesture-recording"

/** 同步停靠面板的选中对象，保留当前档位。 */
export function syncMobileInspectorDock(): boolean {
  const context = JSON.stringify([appState.selectedPath, appState.selectedKeySections, appState.selectedCandidate, appState.selectedToolbarSections])
  const changed = context !== appState.mobileInspectorContext
  if (changed) appState.mobileInspectorContext = context
  return changed
}

const detents = [32, 50, 90] as const
const detentLabels = ["探出", "半开", "全开"] as const

export function resizeMobileInspector(value: number): void {
  const index = value < 41 ? 0 : value < 70 ? 1 : 2
  document.documentElement.dataset.mobilePanel = ["peek", "normal", "expanded"][index]
  mobileInspectorResize.setAttribute("aria-valuenow", String(detents[index]))
  mobileInspectorResize.setAttribute("aria-valuetext", detentLabels[index])
}

function cssPixels(root: HTMLElement, name: string): number {
  return parseFloat(getComputedStyle(root).getPropertyValue(name)) || 0
}

export function wireMobileInspector(): void {
  wireGestureRecording(quickInspector)
  const root = document.documentElement
  const header = inspectorPane.querySelector<HTMLElement>(".key-inspector-title")!
  const collapse = iconButton("chevron-down", "收起属性", () => {
    resizeMobileInspector(32)
    mobileInspectorResize.focus({ preventScroll: true })
  })
  collapse.classList.add("mobile-inspector-collapse")
  header.append(collapse)
  resizeMobileInspector(50)

  const currentIndex = () => detents.indexOf(Number(mobileInspectorResize.getAttribute("aria-valuenow")) as typeof detents[number])
  const step = (amount: number) => resizeMobileInspector(detents[Math.max(0, Math.min(2, currentIndex() + amount))])
  const available = () => Math.max(1, root.clientHeight - cssPixels(root, "--titlebar-height") - cssPixels(root, "--mobile-toolbar-height"))
  const clampCanvas = (height: number) => Math.max(80, Math.min(available() - 120, height))
  let drag: { id: number; y: number; top: number; moved: boolean } | undefined
  let suppressClick = false
  let clickTimer = 0
  let dragFrame = 0
  let dragTop = 0
  let dragCanvas = 0
  mobileInspectorResize.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || !mobilePortraitQuery.matches) return
    suppressClick = false
    drag = { id: event.pointerId, y: event.clientY, top: mobileInspectorResize.offsetTop, moved: false }
    dragTop = drag.top
    dragCanvas = available() * 0.5
    mobileInspectorResize.setPointerCapture(event.pointerId)
  })
  mobileInspectorResize.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return
    const delta = event.clientY - drag.y
    if (!drag.moved && Math.abs(delta) < 8) return
    if (!drag.moved) {
      drag.moved = true
      clearTimeout(clickTimer)
    }
    dragTop = drag.top + delta
    dragCanvas = clampCanvas(dragTop - cssPixels(root, "--titlebar-height") - cssPixels(root, "--mobile-toolbar-height") + 12)
    if (!dragFrame) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0
      root.style.setProperty("--_mobile-canvas-height", `${dragCanvas}px`)
    })
  })
  const endDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return
    suppressClick = drag.moved
    drag = undefined
    if (dragFrame) cancelAnimationFrame(dragFrame)
    dragFrame = 0
    const ratio = dragCanvas / available()
    const nearest = ratio < 0.31 ? 32 : ratio < 0.59 ? 50 : 90
    root.style.removeProperty("--_mobile-canvas-height")
    if (suppressClick) resizeMobileInspector(nearest)
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) mobileInspectorResize.addEventListener(type, endDrag)
  mobileInspectorResize.addEventListener("keydown", event => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    clearTimeout(clickTimer)
    if (event.key === "Home" || event.key === "End") resizeMobileInspector(event.key === "Home" ? 90 : 32)
    else step(event.key === "ArrowUp" ? -1 : 1)
  })
  const toggle = () => resizeMobileInspector(currentIndex() === 0 ? 50 : 32)
  mobileInspectorResize.addEventListener("click", event => {
    if (event.detail === 0) toggle()
    else if (!suppressClick) {
      clearTimeout(clickTimer)
      const delay = cssTimeMs(getComputedStyle(root).getPropertyValue("--double-click-delay"))
      clickTimer = window.setTimeout(toggle, delay)
    }
    suppressClick = false
  })
  mobileInspectorResize.addEventListener("dblclick", () => {
    clearTimeout(clickTimer)
    resizeMobileInspector(32)
  })
}
