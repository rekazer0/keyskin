import { createIcon } from "../icons.ts"
import type { PreviewLayer } from "../preview-planes.ts"
import { mobileLayoutQuery, preview, toolbarPreview } from "./canvas-interaction"
import { $, canvasWrap, deviceShell, mode, quickInspector, settingsWorkspace, workspaceNavigation } from "./dom"
import { isEditing } from "./edit-history"
import { isTextEditingTarget, keyEventElement } from "./key-editing"
import { isLayerImagePath } from "./skin-path"
import { appState } from "./state"

export const baseScopes = ["overall", "keyboard", "background"] as const

export type CanvasLayersHandle = {
  openPicker: () => Promise<void>
  stepScope: (direction: 1 | -1) => void
  selectAll: () => void
  pickLayer: (layer: PreviewLayer) => void
  handleDragOver: (event: DragEvent) => void
  handleKeyDown: (event: KeyboardEvent) => void
  handleArrowKeyDown: (event: KeyboardEvent) => void
}

export const isLayerSurface = (element: Element | null) => Boolean(element?.closest("#panel-viewport, .ui-exploded-preview-surface, #preview-exploded:not([inert])"))

export function isCanvasLayersAvailable(): boolean {
  const page = mobileLayoutQuery.matches ? undefined : workspaceNavigation.querySelector('[aria-current="page"][data-workspace-page]')?.getAttribute("data-workspace-page")
  return Boolean(appState.archive && !deviceShell.hidden && !canvasWrap.classList.contains("empty") && !appState.layoutOverview &&
    settingsWorkspace.hidden && (!page || page === "overview" || page === "source"))
}

const interactive = () => isCanvasLayersAvailable() && !document.querySelector("dialog[open]")

export function wireCanvasLayers(): void {
  const status = document.createElement("button")
  status.className = "ui-button ui-canvas-layer-status"
  status.type = "button"
  status.hidden = true
  status.setAttribute("aria-haspopup", "dialog")
  status.ariaExpanded = "false"
  const caption = document.createElement("span")
  caption.textContent = "图层"
  const activeName = document.createElement("strong")
  activeName.ariaLive = "polite"
  activeName.textContent = "整体"
  status.ariaLabel = "图层 整体"
  const position = document.createElement("span")
  position.className = "ui-canvas-layer-position"
  const progress = document.createElement("progress")
  progress.setAttribute("aria-hidden", "true")
  function showPosition(current: number, total: number): void {
    if (progress.max !== total) progress.max = total
    if (progress.value !== current) progress.value = current
    status.ariaDescription = `第 ${current} 项，共 ${total} 项`
  }
  const chevron = createIcon("chevron-down", 14)
  chevron.classList.add("ui-canvas-layer-chevron")
  position.append(activeName, progress)
  status.append(createIcon("layers", 14), caption, position, chevron)
  const placeStatus = () => {
    const anchor = mobileLayoutQuery.matches ? $('.preview-choice[data-mobile-choice="orientation"]') : deviceShell
    anchor.before(status)
  }
  placeStatus()
  mobileLayoutQuery.addEventListener("change", placeStatus)

  let loaded: CanvasLayersHandle | undefined
  let loading: Promise<CanvasLayersHandle> | undefined
  const ac = new AbortController()

  function syncShellStatus(): void {
    const active = isEditing() && isCanvasLayersAvailable()
    status.hidden = !active
    if (active) showPosition(1, baseScopes.length + (preview.planes?.foregroundCount ?? preview.foregroundCount))
    if (active && (appState.selectedKeySections.length || appState.selectedToolbarSections.length || appState.selectedCandidate)) {
      void loadCanvasLayers()
    }
  }

  function loadCanvasLayers(): Promise<CanvasLayersHandle> {
    if (loaded) return Promise.resolve(loaded)
    loading ??= import("./canvas-layers").then(({ initCanvasLayers }) => {
      ac.abort()
      observer.disconnect()
      loaded = initCanvasLayers({ status, activeName, showPosition })
      return loaded
    }).catch((error) => {
      loading = undefined
      throw error
    })
    return loading
  }

  const { signal } = ac
  status.addEventListener("click", () => {
    if (!isEditing() || !interactive()) return
    void loadCanvasLayers().then((handle) => handle.openPicker())
  }, { signal })

  canvasWrap.addEventListener("canvas-layer-refresh", syncShellStatus, { signal })
  canvasWrap.addEventListener("canvas-layer-pick", (event) => {
    const layer = (event as CustomEvent<PreviewLayer>).detail
    void loadCanvasLayers().then((handle) => handle.pickLayer(layer))
  }, { signal })

  const onLayerCanvas = (element: Element | null) => isLayerSurface(element) || element === canvasWrap
  const isTextField = (element: Element | null) => Boolean(keyEventElement(element)?.closest("input, textarea, select, [contenteditable]"))

  // Keep keydown listeners registered at startup so capture/bubble ordering vs canvas-and-inspector stays unchanged.
  window.addEventListener("keydown", (event) => {
    if (loaded) { loaded.handleKeyDown(event); return }
    if (event.defaultPrevented || event.isComposing || !isEditing() || !interactive()) return
    const target = event.target instanceof Element ? event.target : null
    const onCanvas = onLayerCanvas(target)
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.repeat &&
      (target === document.body || onCanvas && !target?.closest(".ui-canvas-layer-grip, .ui-exploded-preview-label"))) {
      event.preventDefault()
      const direction: 1 | -1 = event.shiftKey ? -1 : 1
      void loadCanvasLayers().then((handle) => handle.stepScope(direction))
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.repeat &&
      event.key.toLowerCase() === "a" && (onCanvas || target === document.body) && !isTextField(target)) {
      event.preventDefault()
      void loadCanvasLayers().then((handle) => handle.selectAll())
    }
  }, true)

  window.addEventListener("keydown", (event) => {
    if (loaded) { loaded.handleArrowKeyDown(event); return }
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      !interactive() || !isEditing() || appState.resourceConfigActive || appState.atlasEdits || isTextEditingTarget(event.target)) return
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) || !preview.canMoveKeys() || !appState.selectedKeySections.length) return
    event.preventDefault()
    const { key, shiftKey, repeat } = event
    void loadCanvasLayers().then((handle) => handle.handleArrowKeyDown(new KeyboardEvent("keydown", { key, shiftKey, repeat })))
  })

  let swipe: { id: number; x: number; y: number; horizontal?: boolean } | undefined
  canvasWrap.addEventListener("pointerdown", (event) => {
    swipe = undefined
    if (event.pointerType !== "touch" || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.altKey || event.shiftKey || !mobileLayoutQuery.matches || !isEditing() || !interactive()) return
    const control = (event.target as Element).closest("button, input, select, label, a, summary, [role=button]")
    if (control && !control.matches(".ui-exploded-preview-key")) return
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }, { capture: true, signal })
  canvasWrap.addEventListener("pointermove", (event) => {
    if (swipe?.id !== event.pointerId) return
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y
    if (swipe.horizontal === undefined && Math.hypot(dx, dy) > 12) {
      swipe.horizontal = Math.abs(dx) > Math.abs(dy) * 1.5 && !preview.editTouch?.longPress && !toolbarPreview.editTouch?.longPress
    }
  }, { capture: true, signal })
  canvasWrap.addEventListener("pointerup", (event) => {
    if (swipe?.id !== event.pointerId) return
    const { x, y, horizontal } = swipe
    swipe = undefined
    const dx = event.clientX - x, dy = event.clientY - y
    if (horizontal === false || Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy) * 1.5 ||
      preview.editTouch?.longPress || toolbarPreview.editTouch?.longPress || !mobileLayoutQuery.matches || !isEditing() || !interactive()) return
    preview.cancelEditTouch()
    toolbarPreview.cancelEditTouch()
    const direction: 1 | -1 = dx < 0 ? 1 : -1
    void loadCanvasLayers().then((handle) => handle.stepScope(direction))
  }, { capture: true, signal })
  canvasWrap.addEventListener("pointercancel", () => { swipe = undefined }, { capture: true, signal })

  const handleFileDragOver = (event: DragEvent) => {
    const data = event.dataTransfer
    if (!data?.types.includes("Files")) return
    const file = data.files[0]
    if (file && !isLayerImagePath(file.name)) return
    const type = data.items[0]?.type
    if (!file && type && !/png|photoshop|octet-stream/.test(type)) return
    event.preventDefault()
    data.dropEffect = "copy"
    void loadCanvasLayers().then((handle) => handle.handleDragOver(event))
  }
  for (const host of [canvasWrap, quickInspector]) {
    host.addEventListener("dragover", handleFileDragOver, { signal })
  }
  appState.canvasLayerFiles = {
    over: (event, file, read) => {
      void loadCanvasLayers().then(() => appState.canvasLayerFiles?.over(event, file, read))
    },
    drop: (event, file, read) => {
      void loadCanvasLayers().then(() => appState.canvasLayerFiles?.drop(event, file, read))
      return false
    },
    clear: () => {},
  }

  mode.addEventListener("change", syncShellStatus, { signal })
  const observer = new MutationObserver(() => {
    syncShellStatus()
    if (canvasWrap.hasAttribute("data-exploded-preview")) void loadCanvasLayers()
  })
  observer.observe(canvasWrap, { attributes: true, attributeFilter: ["data-exploded-preview", "class", "data-layout-overview"] })
  observer.observe(deviceShell, { attributes: true, attributeFilter: ["hidden", "data-mode"] })
  observer.observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(workspaceNavigation, { subtree: true, attributes: true, attributeFilter: ["aria-current"] })
  syncShellStatus()
}
