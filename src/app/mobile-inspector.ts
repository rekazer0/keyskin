import { createIcon } from "../icons"
import { playEnter, playReveal } from "../motion"
import { mobilePortraitQuery } from "./canvas-interaction"
import { appState } from "./state"
import { mobileInspectorResize, mobileEditorToolbar, mobileInspectorFullscreen, quickInspector, inspectorPane, canvasWrap } from "./dom"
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
const toolbarDragThreshold = 6
let panelHeight = 50
let dragging = false
let lastDragEndedAt = -Infinity

export function isMobileInspectorDragging(): boolean {
  return dragging || performance.now() - lastDragEndedAt < 100
}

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
    const content = inspectorPane.hasAttribute("data-project-list") ? "#project-sidebar"
      : ":is(#source-editor, #ai-design-panel, #asset, #quick-inspector, #resource-inspector):not([hidden])"
    playReveal(inspectorPane.querySelector(content), "base")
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
    setFullscreen(true, true)
  })

  type DragState = {
    id: number
    target: HTMLElement
    startX: number
    startY: number
    y: number
    available: number
    startHeight: number
    active: boolean
    fromToolbar: boolean
  }
  let drag: DragState | undefined
  let dragFrame = 0
  let suppressToolbarClick = false
  let suppressClickTimer = 0
  const clearSuppressedClick = () => {
    suppressToolbarClick = false
    if (suppressClickTimer) {
      window.clearTimeout(suppressClickTimer)
      suppressClickTimer = 0
    }
  }
  const resizeFromPointer = (state: DragState, y: number) => {
    resizeMobileInspector(state.startHeight + (state.startY - y) / state.available * 100)
  }
  const canResize = () => mobilePortraitQuery.matches && mobileInspectorResize.getClientRects().length > 0
  const activateDrag = (state: DragState, event: PointerEvent) => {
    state.active = true
    dragging = true
    mobileInspectorResize.dataset.dragging = "true"
    try { state.target.setPointerCapture(event.pointerId) } catch {}
  }
  const startDrag = (target: HTMLElement, fromToolbar: boolean) => (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return
    clearSuppressedClick()
    lastDragEndedAt = -Infinity
    if (!canResize()) return
    const available = Math.min(inspectorPane.getBoundingClientRect().bottom, window.innerHeight) - canvasWrap.getBoundingClientRect().top
    if (available <= 0) return
    drag = {
      id: event.pointerId,
      target,
      startX: event.clientX,
      startY: event.clientY,
      y: event.clientY,
      available,
      startHeight: panelHeight,
      active: false,
      fromToolbar,
    }
    if (!fromToolbar) activateDrag(drag, event)
  }
  mobileInspectorResize.addEventListener("pointerdown", startDrag(mobileInspectorResize, false))
  mobileEditorToolbar.addEventListener("pointerdown", startDrag(mobileEditorToolbar, true))

  window.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return
    if (!drag.active) {
      const dx = Math.abs(event.clientX - drag.startX)
      const dy = Math.abs(event.clientY - drag.startY)
      if (dx >= toolbarDragThreshold && dx >= dy) {
        drag = undefined
        return
      }
      if (dy < toolbarDragThreshold || dy <= dx) return
      activateDrag(drag, event)
    }
    drag.y = event.clientY
    if (!dragFrame) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0
      if (drag?.active) resizeFromPointer(drag, drag.y)
    })
  })
  const endDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return
    const active = drag
    drag = undefined
    if (dragFrame) cancelAnimationFrame(dragFrame)
    dragFrame = 0
    if (!active.active) return
    dragging = false
    lastDragEndedAt = performance.now()
    delete mobileInspectorResize.dataset.dragging
    if (active.fromToolbar) {
      suppressToolbarClick = true
      suppressClickTimer = window.setTimeout(clearSuppressedClick, 300)
    }
    if (event.type === "pointerup") resizeFromPointer(active, event.clientY)
    else resizeMobileInspector(active.startHeight)
  }
  for (const type of ["pointerup", "pointercancel"] as const) window.addEventListener(type, endDrag)
  for (const target of [mobileInspectorResize, mobileEditorToolbar]) {
    target.addEventListener("lostpointercapture", event => {
      if (event.target === target && drag?.active && drag.target === target) endDrag(event)
    })
  }
  mobileEditorToolbar.addEventListener("click", event => {
    if (!suppressToolbarClick) return
    clearSuppressedClick()
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
  mobileInspectorResize.addEventListener("keydown", event => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (event.key === "Home" || event.key === "End") resizeMobileInspector(event.key === "Home" ? minHeight : maxHeight)
    else resizeMobileInspector(panelHeight + (event.key === "ArrowUp" ? 1 : -1))
  })
}
