import { createIcon } from "../icons"
import { playEnter, playReveal } from "../motion"
import { mobilePortraitQuery } from "./canvas-interaction"
import { appState } from "./state"
import { mobileInspectorResize, mobileInspectorFullscreen, inspectorSourceToggle, quickInspector, inspectorPane, canvasWrap } from "./dom"
import { isEditing } from "./edit-history"
import { requestEditMode } from "./mobile-layout"
import { showError } from "./file-operations"

/** 同步停靠面板的选中对象，保留当前高度。 */
export function syncMobileInspectorDock(): boolean {
  const context = JSON.stringify([appState.selectedPath, appState.selectedKeySections, appState.selectedCandidate, appState.selectedToolbarSections])
  const changed = context !== appState.mobileInspectorContext
  if (changed) appState.mobileInspectorContext = context
  return changed
}

const minHeight = 32
const maxHeight = 90
let panelHeight = 50

export function resizeMobileInspector(value: number): void {
  panelHeight = Math.max(minHeight, Math.min(maxHeight, value))
  document.documentElement.style.setProperty("--_mobile-canvas-ratio", String(1 - panelHeight / 100))
  mobileInspectorResize.setAttribute("aria-valuenow", String(Math.round(panelHeight * 10) / 10))
}

export function collapseMobileInspector(): boolean {
  if (panelHeight === minHeight) return false
  resizeMobileInspector(minHeight)
  return true
}

function setFullscreen(active: boolean, animate = false): void {
  document.documentElement.toggleAttribute("data-mobile-inspector-fullscreen", active)
  mobileInspectorFullscreen.title = mobileInspectorFullscreen.ariaLabel = active ? "退出全屏" : "全屏显示"
  mobileInspectorFullscreen.replaceChildren(createIcon(active ? "chevron-down" : "maximize"))
  if (animate) {
    playEnter(mobileInspectorFullscreen.firstElementChild, "fast")
    playReveal(inspectorPane.querySelector("#quick-inspector:not([hidden]), #resource-inspector:not([hidden]), #source-editor:not([hidden]), #ai-design-panel:not([hidden])"), "base")
  }
}

export function exitMobileInspectorFullscreen(animate = false): boolean {
  if (!document.documentElement.hasAttribute("data-mobile-inspector-fullscreen")) return false
  setFullscreen(false, animate)
  return true
}

export function wireMobileInspector(): void {
  quickInspector.addEventListener("keydown", event => {
    const target = event.target as HTMLElement
    if (target.matches(".inspector-gesture > [role=button]") && ["Enter", " "].includes(event.key)) {
      event.preventDefault()
      target.click()
    }
  })
  quickInspector.addEventListener("click", event => {
    const target = event.target as Element
    const input = target.closest(".inspector-gesture")?.querySelector<HTMLInputElement>("input")
    if (!input || target.closest("input, button")) return
    event.preventDefault()
    if (!isEditing()) { requestEditMode(); return }
    if (input.disabled || input.readOnly) return
    void import("./gesture-recording").then(({ openGestureChooser }) => {
      if (input.isConnected && !input.disabled && !input.readOnly && isEditing()) openGestureChooser(input)
    }).catch(error => showError(error, "加载动作码选择"))
  })
  mobileInspectorFullscreen.addEventListener("click", () => {
    if (exitMobileInspectorFullscreen(true)) return
    if (appState.inspectorTab === "source" && !inspectorSourceToggle.hidden) inspectorSourceToggle.click()
    setFullscreen(true, true)
  })

  let drag: { id: number; startY: number; y: number; available: number; startHeight: number } | undefined
  let dragFrame = 0
  const resizeFromPointer = (y: number) => {
    if (drag) resizeMobileInspector(drag.startHeight + (drag.startY - y) / drag.available * 100)
  }
  mobileInspectorResize.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || !mobilePortraitQuery.matches) return
    const available = inspectorPane.getBoundingClientRect().bottom - canvasWrap.getBoundingClientRect().top
    if (available <= 0) return
    drag = { id: event.pointerId, startY: event.clientY, y: event.clientY, available, startHeight: panelHeight }
    mobileInspectorResize.dataset.dragging = "true"
    mobileInspectorResize.setPointerCapture(event.pointerId)
  })
  mobileInspectorResize.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return
    drag.y = event.clientY
    if (!dragFrame) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0
      if (drag) resizeFromPointer(drag.y)
    })
  })
  const endDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return
    if (dragFrame) cancelAnimationFrame(dragFrame)
    dragFrame = 0
    delete mobileInspectorResize.dataset.dragging
    if (event.type === "pointerup") resizeFromPointer(event.clientY)
    else resizeMobileInspector(drag.startHeight)
    drag = undefined
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) mobileInspectorResize.addEventListener(type, endDrag)
  mobileInspectorResize.addEventListener("keydown", event => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (event.key === "Home" || event.key === "End") resizeMobileInspector(event.key === "Home" ? minHeight : maxHeight)
    else resizeMobileInspector(panelHeight + (event.key === "ArrowUp" ? 1 : -1))
  })
}
