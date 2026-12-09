import { PreviewPlanes, foregroundLayer, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { candidateBackgroundPreview, mobilePortraitQuery, preview, previewRegions, measurePreviewRegions, scheduleSelectionInspectorSync, toolbarPreview } from "./canvas-interaction"
import { canvasWrap, deviceShell, layoutOverviewToggle, previewExploded, previewLayerPress, previewModes, previewModeTrigger, previewCoordinates, candidateArea } from "./dom"
import { openLayoutOverview, closeLayoutOverview } from "./layout-overview-entry"
import { createIcon } from "../icons.ts"
import { setMobilePane } from "./mobile-layout"
import { selectParentObject } from "./key-editing"
import { highlightPreviewLayer, wirePreviewLayerFiles } from "./preview-layer-files"
import { appState } from "./state"
import { beginLayerViewport } from "./preview-render"
import { isEditing } from "./edit-history"

type LayerMode = "flat" | "3d"
const dragDegreesPerPixel = 0.5

function initialOrientation(): DOMMatrix {
  return new DOMMatrix().rotateAxisAngleSelf(1, 0, 0, 60).rotateAxisAngleSelf(0, 0, 1, -10)
}

export function wirePreviewModes(): () => void {
  wirePreviewLayerFiles()
  let frame = 0
  let generation = 0
  let mode: LayerMode | undefined
  let restoreViewport: (() => void) | undefined
  let geometry: { bounds: DOMRect; left: number; top: number; width: number; height: number; gap: number } | undefined
  let overviewClosing: Promise<void> | undefined
  let request = 0
  let view = new DOMMatrix()
  let orbit: { id: number; x: number; y: number } | undefined
  const controls = document.createElement("div")
  controls.className = "ui-exploded-preview-controls"
  const modeItems = [...previewModes.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")]
  function syncMenu(): void {
    const active = layoutOverviewToggle.ariaChecked === "true" ? "overview" : mode ?? "default"
    for (const item of modeItems) {
      const checked = String(item.dataset.previewMode === active)
      if (item.ariaChecked !== checked) item.ariaChecked = checked
    }
    const item = modeItems.find(item => item.dataset.previewMode === active)!
    const icon = item.querySelector<HTMLElement>("[data-icon]")!.dataset.icon!
    if (previewModeTrigger.querySelector("[data-pen-icon]")?.getAttribute("data-pen-icon") !== icon) {
      previewModeTrigger.replaceChildren(createIcon(icon, 16))
    }
    previewModeTrigger.title = previewModeTrigger.ariaLabel = `预览模式：${item.textContent!.trim()}`
  }
  const layers = new Map<PreviewLayer, { element: HTMLDivElement; control: HTMLDivElement }>()
  function plane(category: PreviewLayer): HTMLDivElement {
    const existing = layers.get(category)
    if (existing) return existing.element
    const element = document.createElement("div")
    element.className = "ui-exploded-preview-plane"
    element.id = `preview-layer-${category}`
    element.dataset.layer = category
    // Project the label separately so nearer planes cannot cover its hit area.
    const control = document.createElement("div")
    control.className = "ui-exploded-preview-plane ui-exploded-preview-control"
    const label = document.createElement("button")
    label.type = "button"
    label.className = "ui-button ui-exploded-preview-label"
    label.dataset.size = "sm"
    label.setAttribute("aria-controls", element.id)
    label.ariaPressed = "true"
    const { label: title, icon } = previewLayerInfo(category)
    label.append(createIcon(icon), title)
    label.addEventListener("click", () => {
      element.inert = !element.inert
      label.ariaPressed = String(!element.inert)
      label.firstElementChild!.replaceWith(createIcon(element.inert ? "eye-off" : icon))
      if (element.inert && appState.previewLayerSelection?.layer === category) selectParentObject()
    })
    control.append(label)
    layers.set(category, { element, control })
    return element
  }
  const regions = previewRegions.map(([source, name, type]) => ({ source, planes: new PreviewPlanes(source, name, plane,
    scheduleLayout,
    () => {
      if (!isEditing()) return
      const selection = appState.previewLayerSelection
      if (selection) return selection.source === source ? selection : undefined
      // In the overall view each key is represented by its outline on the background plane.
      if (source === preview && !preview.animationView && appState.selectedKeySections.length) {
        return { layer: "background", sections: appState.selectedKeySections }
      }
    },
    (layer, sections, panel) => {
      if (!isEditing()) return
      const previous = appState.previewLayerSelection?.source
      if (panel) {
        selectParentObject()
        if (mobilePortraitQuery.matches) setMobilePane("inspector")
      } else if (source.animationView) source.onAnimationKeys(sections)
      else source.onSelect(sections)
      appState.previewLayerSelection = panel || sections.length ? { source, layer, sections } : undefined
      if (source === preview && appState.previewLayerSelection) canvasWrap.dispatchEvent(new CustomEvent("canvas-layer-pick", { detail: layer }))
      source.setSelected(sections, source.joinedSelection)
      if (panel || !sections.length) source.draw()
      scheduleSelectionInspectorSync(source)
      if (previous && previous !== source) previous.draw()
    }, type) }))
  function setPressed(pressed: boolean): void {
    appState.previewLayerPressed = pressed
    previewLayerPress.ariaPressed = String(pressed)
    for (const { source } of regions) {
      source.pressPreview = pressed
      source.lastRenderCache = undefined
      void source.draw()
    }
    scheduleSelectionInspectorSync(appState.previewLayerSelection?.source ?? preview)
  }
  previewLayerPress.addEventListener("click", () => setPressed(!appState.previewLayerPressed))
  const opened = () => Boolean(mode)
  const available = () => !canvasWrap.classList.contains("empty") && !deviceShell.hidden && !appState.layoutOverview

  function scheduleViewport(): void {
    if (opened() && !frame) frame = requestAnimationFrame(layout)
  }

  function scheduleLayout(): void {
    geometry = undefined
    scheduleViewport()
  }

  function measureGeometry(): typeof geometry {
    const bounds = previewExploded.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const measured = measurePreviewRegions()
    const boxes = measured.map(({ box }) => box)
    if (!boxes.length || !layers.get("keyboard")?.element.querySelector("canvas")) return
    const left = Math.min(...boxes.map(box => box.left))
    const top = Math.min(...boxes.map(box => box.top))
    const width = Math.max(...boxes.map(box => box.right)) - left
    const height = Math.max(...boxes.map(box => box.bottom)) - top
    const gap = parseFloat(getComputedStyle(canvasWrap).getPropertyValue("--space-xl"))
    for (const { source, planes } of regions) planes.position(measured.find(region => region.source === source)?.box, { left, top })

    return { bounds, left, top, width, height, gap }
  }

  function layout(): void {
    frame = 0
    if (!mode || !available()) return
    const measuring = !geometry
    const scene = geometry ??= measureGeometry()
    if (!scene) return
    const { bounds, left, top, width, height, gap } = scene
    const count = preview.planes?.foregroundCount ?? 1
    const categories: PreviewLayer[] = ["keyboard", "background", ...Array.from({ length: count }, (_, index) => foregroundLayer(index))]
    for (const [layer, { element, control }] of layers) {
      if (categories.includes(layer)) continue
      element.remove()
      control.remove()
      layers.delete(layer)
    }
    const selection = appState.previewLayerSelection
    if (selection && !categories.includes(selection.layer)) {
      appState.previewLayerSelection = undefined
      scheduleSelectionInspectorSync(selection.source)
    }
    const depth = String(categories.length)
    if (previewExploded.style.getPropertyValue("--_exploded-label-depth") !== depth) previewExploded.style.setProperty("--_exploded-label-depth", depth)
    if (!controls.isConnected) previewExploded.append(controls)
    if (previewExploded.childElementCount !== categories.length + 1) {
      categories.forEach((category, index) => {
        const element = plane(category)
        element.style.setProperty("--_exploded-depth", String(index))
        const { control } = layers.get(category)!
        if (!element.isConnected) {
          controls.append(control)
          previewExploded.append(element)
        }
      })
    }
    if (mode === "flat") {
      const columns = mobilePortraitQuery.matches ? 2 : 3
      const rows = Math.ceil(categories.length / columns)
      const scale = Math.max(0.01, Math.min(1, (bounds.width * 0.92 - (columns - 1) * gap) / (columns * width),
        (bounds.height * 0.9 - rows * gap) / (rows * height)))
      const stepX = width * scale + gap, stepY = height * scale + gap
      categories.forEach((category, index) => {
        const row = Math.floor(index / columns)
        const count = Math.min(columns, categories.length - row * columns)
        place(category, (bounds.width - width * scale) / 2 + (index % columns - (count - 1) / 2) * stepX,
          (bounds.height + gap - height * scale) / 2 + (row - (rows - 1) / 2) * stepY, scale)
      })
    } else {
      previewExploded.toggleAttribute("data-back-facing", view.m33 < 0)
      const rise = height * 0.42
      const span = rise * (categories.length - 1)
      // The diameter encloses every rotated corner without changing zoom during a drag.
      const diameter = Math.hypot(width, height, span)
      const scale = Math.min(1, bounds.width * 0.88 / diameter, bounds.height * 0.82 / diameter)
      const corner = view.transformPoint({ x: -width / 2, y: -height / 2 })
      const camera = view.toString()
      categories.forEach((category, index) => {
        const offset = index * rise - span / 2
        // Each plane shares local X/Y and differs only along the transformed Z axis.
        place(category, bounds.width / 2 + (corner.x + view.m31 * offset) * scale,
          bounds.height / 2 + (corner.y + view.m32 * offset) * scale, scale, camera)
      })
    }
    if (canvasWrap.dataset.explodedPreview !== mode) {
      if (!canvasWrap.hasAttribute("data-exploded-preview")) void previewExploded.offsetWidth
      canvasWrap.dataset.explodedPreview = mode
      previewExploded.inert = false
      deviceShell.inert = true
    }

    function place(category: PreviewLayer, x: number, y: number, scale: number, camera = ""): void {
      const { control, element } = layers.get(category)!
      const { previewZoom: zoom, previewPanX, previewPanY } = appState
      const centerX = bounds.width / 2, centerY = bounds.height / 2
      const dx = bounds.left + centerX + (x - centerX) * zoom + previewPanX - left
      const dy = bounds.top + centerY + (y - centerY) * zoom + previewPanY - top
      const translation = `translate(${dx}px, ${dy}px)`
      if (mode === "3d") {
        const anchor = view.transformPoint({ x: 0, y: height / 2 })
        control.style.setProperty("--_exploded-transform", `translate(${dx + anchor.x * scale * zoom}px, ${dy + anchor.y * scale * zoom}px)`)
      } else control.style.setProperty("--_exploded-transform", translation)
      element.style.setProperty("--_exploded-transform", `${translation} scale(${scale * zoom}) ${camera}`)
      if (measuring) {
        const anchor = { left: `${left - bounds.left}px`, top: `${top - bounds.top}px` }
        if (mode === "flat") Object.assign(control.style, anchor)
        Object.assign(element.style, { ...anchor, width: `${width}px`, height: `${height}px` })
      }
    }
  }

  function setMode(next?: LayerMode): void {
    if (mode === next) return
    const wasOpen = opened()
    mode = next
    highlightPreviewLayer()
    finishOrbit()
    previewExploded.removeAttribute("data-instant")
    if (next === "3d") {
      view = initialOrientation()
      previewExploded.tabIndex = 0
      previewExploded.ariaLabel = "3D 图层视角"
      previewExploded.ariaDescription = "拖动或用方向键翻转，Ctrl 加左右拖动或用 [、] 顺逆时针旋转，Home 恢复默认视角。Esc 退出图层预览。编辑模式下，Tab 切到下一图层，Shift+Tab 切到上一图层"
    } else {
      previewExploded.removeAttribute("data-back-facing")
      previewExploded.removeAttribute("tabindex")
      previewExploded.ariaLabel = "图层预览"
      previewExploded.removeAttribute("aria-description")
    }
    const change = ++generation
    syncMenu()
    if (next) {
      if (!wasOpen) {
        restoreViewport = beginLayerViewport(() => {
          previewExploded.toggleAttribute("data-instant", true)
          scheduleViewport()
        })
        previewCoordinates.hidden = true
        appState.pendingPointerCoordinates = undefined
        for (const { source, planes } of regions) {
          source.planes = planes
          source.draw()
        }
      }
      scheduleLayout()
    } else {
      restoreViewport?.()
      restoreViewport = undefined
      for (const { source } of regions) source.planes = undefined
      if (appState.previewLayerSelection) {
        appState.previewLayerSelection = undefined
        scheduleSelectionInspectorSync(preview)
      }
      canvasWrap.removeAttribute("data-exploded-preview")
      previewExploded.inert = true
      deviceShell.inert = false
      void Promise.all(previewExploded.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))).then(() => {
        if (change !== generation) return
        previewExploded.replaceChildren()
        controls.replaceChildren()
        regions.forEach(({ planes }) => planes.clear())
        layers.clear()
      })
    }
  }

  function rotate(dx: number, dy: number, dz = 0, instant = false): void {
    const angle = Math.hypot(dx, dy, dz)
    if (!angle) return
    // Compose on screen axes so dragging follows the pointer at any orientation.
    view.preMultiplySelf(new DOMMatrix().rotateAxisAngleSelf(-dy / angle, dx / angle, dz / angle, angle))
    previewExploded.toggleAttribute("data-instant", instant)
    scheduleViewport()
  }

  function resetOrientation(): void {
    view = initialOrientation()
    previewExploded.removeAttribute("data-instant")
    scheduleViewport()
  }

  function finishOrbit(event?: PointerEvent): void {
    if (!orbit || event && event.pointerId !== orbit.id) return
    const { id } = orbit
    orbit = undefined
    delete previewExploded.dataset.orbiting
    if (previewExploded.hasPointerCapture(id)) previewExploded.releasePointerCapture(id)
  }

  previewExploded.addEventListener("pointerdown", event => {
    if (mode !== "3d" || event.button !== 0 || (event.target as Element).closest(".ui-exploded-preview-label")) return
    if (!event.isPrimary) { finishOrbit(); return } // Two fingers keep the existing canvas pinch gesture.
    orbit = { id: event.pointerId, x: event.clientX, y: event.clientY }
  })
  previewExploded.addEventListener("pointermove", event => {
    if (!orbit || event.pointerId !== orbit.id) return
    const dx = event.clientX - orbit.x, dy = event.clientY - orbit.y
    if (!previewExploded.hasAttribute("data-orbiting")) {
      if (Math.hypot(dx, dy) < 4) return
      // Capture only once moving: ordinary presses still land on the original key.
      previewExploded.setPointerCapture(event.pointerId)
      previewExploded.dataset.orbiting = ""
      appState.canvasWrapClickStart = undefined
    }
    orbit.x = event.clientX
    orbit.y = event.clientY
    if (event.ctrlKey) rotate(0, 0, dx * dragDegreesPerPixel, true)
    else rotate(dx * dragDegreesPerPixel, dy * dragDegreesPerPixel, 0, true)
  })
  previewExploded.addEventListener("pointerup", finishOrbit)
  previewExploded.addEventListener("pointercancel", finishOrbit)
  previewExploded.addEventListener("lostpointercapture", event => {
    if (event.target === previewExploded) finishOrbit(event)
  })
  previewExploded.addEventListener("pointerleave", event => {
    if (!previewExploded.hasPointerCapture(event.pointerId)) finishOrbit(event)
  })
  previewExploded.addEventListener("dblclick", event => {
    if (mode === "3d" && event.target === previewExploded) resetOrientation()
  })
  previewExploded.addEventListener("keydown", event => {
    if (mode !== "3d" || event.target !== previewExploded || event.ctrlKey || event.metaKey) return
    switch (event.key) {
      case "ArrowLeft": rotate(-10, 0); break
      case "ArrowRight": rotate(10, 0); break
      case "ArrowUp": rotate(0, -10); break
      case "ArrowDown": rotate(0, 10); break
      case "[": rotate(0, 0, -10); break
      case "]": rotate(0, 0, 10); break
      case "Home": resetOrientation(); break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  })

  for (const item of modeItems) item.addEventListener("click", async () => {
    previewModes.open = false
    previewModeTrigger.focus({ preventScroll: true })
    const next = item.dataset.previewMode
    const currentRequest = ++request
    if (overviewClosing) await overviewClosing
    if (currentRequest !== request) return
    if (next === "overview") {
      setMode()
      void openLayoutOverview()
      return
    }
    if (appState.layoutOverview) {
      overviewClosing = closeLayoutOverview().finally(() => { overviewClosing = undefined })
      await overviewClosing
    } else void closeLayoutOverview()
    if (currentRequest !== request || !available()) return
    appState.layoutOverviewReturn = false
    setMode(next === "flat" || next === "3d" ? next : undefined)
  })
  previewModes.addEventListener("toggle", () => { previewModeTrigger.ariaExpanded = String(previewModes.open) })
  previewModes.addEventListener("pointerenter", event => { if (event.pointerType === "mouse" && !mobilePortraitQuery.matches) previewModes.open = true })
  previewModes.addEventListener("pointerleave", event => { if (event.pointerType === "mouse" && !mobilePortraitQuery.matches) previewModes.open = false })
  new MutationObserver(syncMenu).observe(layoutOverviewToggle, { attributes: true, attributeFilter: ["aria-checked"] })
  function syncAvailability(): void {
    previewLayerPress.hidden = !available()
    if (previewLayerPress.hidden) {
      setMode()
      if (appState.previewLayerPressed) setPressed(false)
    } else scheduleLayout()
  }
  const mutations = new MutationObserver(syncAvailability)
  mutations.observe(canvasWrap, { attributes: true, attributeFilter: ["class", "data-layout-overview"] })
  mutations.observe(deviceShell, { attributes: true, attributeFilter: ["hidden", "style", "class"] })
  mutations.observe(candidateArea, { attributes: true, attributeFilter: ["hidden", "style"] })
  mutations.observe(candidateBackgroundPreview.canvas, { attributes: true, attributeFilter: ["hidden"] })
  mutations.observe(toolbarPreview.canvas.parentElement!, { attributes: true, attributeFilter: ["hidden"] })
  const resize = new ResizeObserver(scheduleLayout)
  resize.observe(canvasWrap)
  regions.forEach(({ source }) => resize.observe(source.canvas))
  syncAvailability()
  syncMenu()
  return () => setMode()
}
