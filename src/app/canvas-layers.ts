import type { LayerMultiSelect } from "../preview.ts"
import { foregroundLayer, foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { createIcon } from "../icons.ts"
import { usesAppleShortcuts } from "../dom-element.ts"
import { cssTimeMs } from "../motion.ts"
import { foregroundOffset, paddedRect, visiblePreviewItems, type Rect } from "../preview-items.ts"
import { foregroundLayerRect } from "../preview-draw.ts"
import { pointerMove, pointerUp } from "../preview-pointer.ts"
import { isListCell } from "../layout.ts"
import { appState } from "./state"
import { mobileLayoutQuery, preview, scheduleSelectionInspectorSync, toolbarPreview } from "./canvas-interaction"
import { candidateArea, canvasWrap, deviceShell, mode, previewExploded, quickInspector, settingsWorkspace, toolbarStrip, workspaceNavigation } from "./dom"
import { isEditing } from "./edit-history"
import { composePng, showError, showStatus } from "./file-operations"
import { isTextEditingTarget, keyEventElement, moveSelectedKeys, resizeSelectedKeys, runKeyClipboardShortcut, selectedRects, selectParentObject } from "./key-editing"
import { highlightPreviewLayer, isLayerImagePath, previewLayerTarget, replacePreviewLayer } from "./preview-layer-files"
import { artworkCanvas, artworkFrame, artworkGuard, artworkKeys, captureArtwork, captureClipboardArtwork, captureLayerSelection, cutArtworkStyle, deviceArtworkSize, layerSelectionItems, layerPointAt, loadLayerArtwork, pasteLayerArtwork, saveLayerArtwork, writeLayerArtwork, type ClipboardArtwork, type LayerArtworkTarget } from "./canvas-layer-artwork"
import { clearTransformDrafts, createLayerEditFrame, layerMoveSnap, place, previewTransforms, renderOverlay, sampleSource, saveTransform, saveTransforms, transformFrames, type LayerEditFrame, type Transform } from "./canvas-layer-transform"
import { replaceLayoutImage } from "./layout-image-replace"
import { requestEditMode } from "./mobile-layout"
import { openCanvasLayerPicker, type CanvasLayerScope as Scope } from "./canvas-layer-picker"

const baseScopes = ["overall", "keyboard", "background"] as const
const scopeName = (scope: Scope) => scope === "overall" ? "整体" :
  `${foregroundSlot(scope) === undefined ? "" : "按键"}${previewLayerInfo(scope).label}`
const contains = (rect: Rect, x: number, y: number) => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height
const isLayerSurface = (element: Element | null) => Boolean(element?.closest("#panel-viewport, .ui-exploded-preview-surface, #preview-exploded:not([inert])"))

function available(): boolean {
  const page = workspaceNavigation.querySelector('[aria-current="page"][data-workspace-page]')?.getAttribute("data-workspace-page")
  return Boolean(appState.archive && !deviceShell.hidden && !canvasWrap.classList.contains("empty") && !appState.layoutOverview &&
    settingsWorkspace.hidden && (!page || page === "overview" || page === "source"))
}

const interactive = () => available() && !document.querySelector("dialog[open]")

function stage(layer?: PreviewLayer): HTMLElement | null {
  if (canvasWrap.hasAttribute("data-exploded-preview")) {
    return previewExploded.querySelector(`#preview-layer-${layer ?? "background"}:not([inert]) [data-preview-source="preview"]`)
  }
  return preview.canvas.parentElement
}

export function wireCanvasLayers(): void {
  let scope: Scope = "overall"
  let scopeBeforePlanePick: Scope | undefined
  let projectedMove: { id: number; surface: HTMLElement } | undefined
  let busy = false
  const frames = new Map<string, LayerEditFrame>()
  let clipboard: { archive: typeof appState.archive; artwork: ClipboardArtwork; preferred: boolean } | undefined
  let gesture: { selection: LayerEditFrame; id: number; start: ReturnType<typeof layerPointAt>; grip: string; check: () => void; edits: Transform[]; snap?: ReturnType<typeof layerMoveSnap> } | undefined
  let flash: { scope: Scope; cue: HTMLElement; plane?: HTMLElement } | undefined
  let focusedPlane: HTMLElement | undefined
  let styleDrop: HTMLElement | undefined
  let drag: { identity: string | File; image?: ImageBitmap; size?: ReturnType<typeof deviceArtworkSize>; latest: PointerLocation; previewKey?: string } | undefined
  type PointerLocation = { clientX: number; clientY: number; target: EventTarget | null }
  type DropTarget = LayerArtworkTarget | { section: string; icon: Rect; native: boolean; stretch: boolean }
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
  status.append(createIcon("layers", 16), caption, activeName, createIcon("chevron-down", 14))
  deviceShell.before(status)
  let statusArchive: typeof appState.archive, statusPath: string
  let emptySlots = 0
  const focusCanvas = document.createElement("canvas")
  focusCanvas.className = "ui-canvas-layer-overlay"
  focusCanvas.dataset.layerFocus = ""
  focusCanvas.setAttribute("aria-hidden", "true")
  const dropPreview = document.createElement("canvas")
  dropPreview.className = "ui-canvas-layer-overlay"
  dropPreview.dataset.drop = ""
  dropPreview.setAttribute("aria-hidden", "true")
  const actualLayer = () => scope === "overall" || !isEditing() ? undefined : scope
  const foregroundCount = () => preview.planes?.foregroundCount ?? Math.max(preview.foregroundCount, emptySlots)
  const scopes = (): Scope[] => [...baseScopes, ...Array.from({ length: foregroundCount() }, (_, slot) => foregroundLayer(slot))]
  const selectedStyles = () => appState.previewLayerSelection?.layer === actualLayer() ? appState.previewLayerSelection : undefined
  const selectedSections = () => {
    const styles = selectedStyles()
    return styles?.artwork ? styles.sections : appState.selectedKeySections
  }
  const currentSections = () => actualLayer() === "keyboard" ? [""] : selectedSections()
  function refreshFrames(layer: PreviewLayer | undefined, surface: HTMLElement | null, sections: readonly string[], layoutChanged: boolean): void {
    const keyRects = !layer && sections.length ? selectedRects() : []
    const selected = new Set(sections)
    for (const [section, item] of frames) {
      if (!surface || !selected.has(section) || item.surface !== surface || item.target?.layer !== layer || layoutChanged) {
        item.overlay.remove()
        frames.delete(section)
      }
    }
    if (surface) for (const section of sections) {
      const previous = frames.get(section)
      const keyRect = keyRects && keyRects.find(rect => rect.section === section)
      const target = layer ? { layer, section: section || undefined } : undefined
      const frame = target ? artworkFrame(target) : keyRect
      if (!frame || frame.width <= 0 || frame.height <= 0) {
        previous?.overlay.remove()
        frames.delete(section)
        continue
      }
      const id = JSON.stringify([appState.archive?.revision, preview.skinState, appState.previewLayerPressed, frame, preview.devicePixelWidth])
      if (previous?.id === id) continue
      const overlay = previous?.overlay ?? createLayerEditFrame()
      overlay.dataset.section = section
      const ink = selectedStyles()?.artwork?.get(section)
      const current: LayerEditFrame = { id, keySection: keyRect ? section : undefined, target, frame, bounds: ink ?? frame,
        surface, overlay }
      frames.set(section, current)
      // Keep the last dragged outline until the newly written artwork has been measured.
      if (!previous || !target) renderOverlay(current)
      if (target) void captureArtwork(target, frame).then(artwork => {
        if (frames.get(section) !== current) return
        current.artwork = artwork
        current.bounds = artwork.source && sampleSource(current, artwork.source) ? artwork.source.rect : artwork.bounds
        renderOverlay(current)
      }).catch(() => { if (frames.get(section) === current) renderOverlay(current) })
    }
    const existing = preview.selectionFrames
    if (existing?.size === frames.size && [...frames].every(([key, { overlay }]) => existing.get(key)?.overlay === overlay)) return
    if (!existing && !frames.size) return
    preview.selectionFrames = frames.size ? new Map([...frames].map(([key, { keySection, overlay }]) => [key, {
      overlay, follow: keySection ? (rect: Rect) => place(overlay, rect) : undefined,
    }])) : undefined
    preview.draw()
  }

  function refresh(): void {
    if (projectedMove && (!preview.planes || !projectedMove.surface.isConnected || !available())) finish()
    if (gesture) return
    if (scopeBeforePlanePick !== undefined && !canvasWrap.hasAttribute("data-exploded-preview")) {
      scope = scopeBeforePlanePick
      scopeBeforePlanePick = undefined
    }
    const layoutChanged = statusArchive !== appState.archive || statusPath !== appState.layoutPath
    if (layoutChanged || (!preview.planes && preview.foregroundCount >= emptySlots)) emptySlots = 0
    if (!scopes().includes(scope)) scope = foregroundCount() ? "foreground" : "overall"
    const editing = isEditing()
    const visible = editing && available()
    status.hidden = !visible
    const name = scopeName(scope)
    if (name !== activeName.textContent) {
      activeName.textContent = name
      status.ariaLabel = `图层 ${name}`
    }
    statusArchive = appState.archive
    statusPath = appState.layoutPath
    if (!visible || layoutChanged || flash && (flash.scope !== scope || flash.cue.parentElement !== stage(actualLayer()))) clearFlash()
    const activeLayer = visible ? actualLayer() : undefined
    const previousSelection = editing ? undefined : appState.previewLayerSelection
    if (previousSelection) appState.previewLayerSelection = undefined
    if (preview.selectionLayer !== activeLayer || previousSelection) {
      preview.selectionLayer = activeLayer
      scheduleSelectionInspectorSync(previousSelection?.source ?? preview)
    }
    refreshFocus(activeLayer)
    refreshFrames(activeLayer, visible ? stage(activeLayer) : null, visible ? currentSections() : [], layoutChanged)
    previousSelection?.source.draw()
  }

  function refreshFocus(layer?: PreviewLayer): void {
    const exploded = canvasWrap.dataset.explodedPreview === "3d"
    const plane = layer && exploded ? previewExploded.querySelector<HTMLElement>(`#preview-layer-${layer}`) ?? undefined : undefined
    if (plane !== focusedPlane) {
      focusedPlane?.removeAttribute("data-layer-focus")
      if (plane) plane.dataset.layerFocus = ""
      focusedPlane = plane
    }
    const flatLayer = preview.planes ? undefined : layer
    if (preview.layerFocus?.layer === flatLayer) return
    if (flatLayer) {
      preview.layerFocus = { layer: flatLayer, canvas: focusCanvas, sections: new Set() }
      focusCanvas.dataset.layerFocus = flatLayer
      if (!focusCanvas.isConnected) preview.canvas.parentElement?.append(focusCanvas)
    } else {
      preview.layerFocus = undefined
      focusCanvas.remove()
    }
    preview.draw()
  }

  function clearFlash(): void {
    flash?.cue.remove()
    flash?.plane?.removeAttribute("data-layer-flash")
    flash = undefined
  }

  function pulse(): void {
    clearFlash()
    if (canvasWrap.dataset.explodedPreview === "flat" || !cssTimeMs(getComputedStyle(canvasWrap).getPropertyValue("--canvas-layer-highlight-duration"))) return
    const layer = actualLayer()
    const surface = stage(layer)
    if (!surface) return
    const plane = layer ? surface.closest<HTMLElement>(".ui-exploded-preview-plane") ?? undefined : undefined
    const cue = document.createElement("div")
    const current = flash = { scope, cue, plane }
    cue.className = "ui-canvas-layer-overlay"
    cue.dataset.flash = ""
    cue.setAttribute("aria-hidden", "true")
    const finish = () => { if (flash === current) clearFlash() }
    cue.addEventListener("animationend", finish, { once: true })
    cue.addEventListener("animationcancel", finish, { once: true })
    if (plane) plane.dataset.layerFlash = ""
    surface.append(cue)
  }

  function syncLayerSelection(): void {
    const previous = appState.previewLayerSelection?.source
    const layer = actualLayer()
    if (appState.selectedCandidate || appState.selectedPath !== appState.layoutPath) {
      preview.setSelected([])
      preview.onSelect([])
    }
    if (!preview.planes && appState.previewLayerSelection?.artwork) selectParentObject()
    const sections = layer === "keyboard" ? [] : appState.selectedKeySections
    appState.previewLayerSelection = preview.planes && layer && (layer === "keyboard" || sections.length)
      ? { source: preview, layer, sections } : undefined
    if (previous && previous !== preview) previous.draw()
    preview.draw()
    scheduleSelectionInspectorSync(preview)
  }

  function selectScope(next: Scope): void {
    scopeBeforePlanePick = undefined
    if (scope === next) return
    scope = next
    refresh()
    syncLayerSelection()
    pulse()
    if (next !== "overall" && foregroundSlot(next) !== undefined) selectLayerItems("all", false)
  }

  function stepScope(direction: 1 | -1): void {
    const layers = scopes()
    selectScope(layers[(layers.indexOf(scope) + direction + layers.length) % layers.length])
  }

  const canSwipe = () => mobileLayoutQuery.matches && isEditing() && interactive() && !gesture && !projectedMove && !busy
  let swipe: { id: number; x: number; y: number; horizontal?: boolean } | undefined
  let suppressSwipeClick = false
  canvasWrap.addEventListener("pointerdown", event => {
    swipe = undefined
    suppressSwipeClick = false
    if (event.pointerType !== "touch" || !event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.altKey || event.shiftKey || !canSwipe()) return
    const control = (event.target as Element).closest("button, input, select, label, a, summary, [role=button]")
    if (control && !control.matches(".ui-exploded-preview-key")) return
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }, true)
  canvasWrap.addEventListener("pointermove", event => {
    if (swipe?.id !== event.pointerId) return
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y
    if (swipe.horizontal === undefined && Math.hypot(dx, dy) > 12) {
      swipe.horizontal = Math.abs(dx) > Math.abs(dy) * 1.5 &&
        !preview.editTouch?.longPress && !toolbarPreview.editTouch?.longPress
    }
    // Let the initial direction decide between a 3D orbit and a layer swipe.
    if (swipe.horizontal !== false && canvasWrap.dataset.explodedPreview === "3d") event.stopPropagation()
  }, true)
  canvasWrap.addEventListener("pointerup", event => {
    if (swipe?.id !== event.pointerId) return
    const { x, y, horizontal } = swipe
    swipe = undefined
    const dx = event.clientX - x, dy = event.clientY - y
    if (horizontal === false || Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy) * 1.5 ||
      preview.editTouch?.longPress || toolbarPreview.editTouch?.longPress || !canSwipe()) return
    suppressSwipeClick = true
    preview.cancelEditTouch()
    toolbarPreview.cancelEditTouch()
    stepScope(dx < 0 ? 1 : -1)
  }, true)
  canvasWrap.addEventListener("pointercancel", event => { if (swipe?.id === event.pointerId) swipe = undefined }, true)
  canvasWrap.addEventListener("click", event => {
    if (!suppressSwipeClick || event.detail === 0) return
    suppressSwipeClick = false
    event.preventDefault()
    event.stopPropagation()
  }, true)

  status.addEventListener("click", () => {
    if (!isEditing() || !interactive() || gesture || projectedMove || busy) return
    const { archive, layoutPath, previewLayerPressed } = appState
    const canAdd = !canvasWrap.hasAttribute("data-exploded-preview") && archive?.format !== "ssf" && artworkKeys().length > 0
    openCanvasLayerPicker(status, scopes(), scope, previewLayerPressed, canAdd ? foregroundCount() : undefined, (next, count) => {
      if (!isEditing() || !available() || archive !== appState.archive || layoutPath !== appState.layoutPath) return
      if (count !== undefined) emptySlots = count
      selectScope(next)
    })
  })

  function selectAllInLayer(): void {
    if (selectLayerItems("all")) return
    const sections = [...new Set(visiblePreviewItems(preview.keys, preview.skinState, Boolean(preview.planes))
      .filter(key => key.editable).flatMap(key => key.sections))]
    preview.setSelected(sections)
    preview.onSelect(sections)
    syncLayerSelection()
    showStatus(sections.length ? `已选中 ${sections.length} 个按键 · 整体` : "整体没有可选择的内容")
  }

  function selectLayerItems(action: LayerMultiSelect, report = true): boolean {
    const layer = actualLayer()
    if (!layer) return false
    if (!interactive() || !isEditing() || gesture || busy) return true
    if (!stage(layer)) {
      if (report) showStatus(`当前图层不可见 · ${scopeName(layer)}`)
      return true
    }
    const { archive, layoutPath, previewLayerSelection, selectedKeySections, previewLayerPressed } = appState
    const revision = archive?.revision, exploded = preview.planes, skinState = preview.skinState
    void captureLayerSelection(layer).then(items => {
      if (archive !== appState.archive || revision !== archive?.revision || layoutPath !== appState.layoutPath ||
        previewLayerSelection !== appState.previewLayerSelection || selectedKeySections !== appState.selectedKeySections ||
        previewLayerPressed !== appState.previewLayerPressed || skinState !== preview.skinState || layer !== actualLayer() ||
        exploded !== preview.planes || !stage(layer) || !interactive() || !isEditing() || gesture || busy) return
      const existing = layer === "keyboard" && selectedStyles() ? [""] : selectedSections()
      const artwork = layerSelectionItems(layer, items, action, existing, preview.selectionAnchor)
      if (!artwork) return
      const mobileMultiSelect = preview.mobileMultiSelect || action !== "all" && "section" in action && action.keep === true
      if (action !== "all" && !("section" in action && action.range))
        preview.selectionAnchor = "section" in action ? action.section : [...artwork.keys()].at(-1)
      preview.setSelected([])
      preview.mobileMultiSelect = mobileMultiSelect && artwork.size > 0
      preview.onSelect([])
      appState.previewLayerSelection = artwork.size ? { source: preview, layer, sections: layer === "keyboard" ? [] : [...artwork.keys()], artwork } : undefined
      preview.draw()
      refresh()
      if (action === "all" && report) showStatus(artwork.size ? `已选中 ${artwork.size} 个样式 · ${scopeName(layer)}` : `${scopeName(layer)}没有可选择的内容`)
    }, error => showError(error, "选择图层样式"))
    return true
  }
  preview.onLayerMultiSelect = selectLayerItems
  function doEdit(action: () => Promise<unknown>, message?: string): void {
    if (busy || !isEditing()) return
    busy = true
    void action().then(() => {
      if (message) showStatus(message)
    }, error => showError(error, "图层操作")).finally(() => {
      busy = false
      refresh()
    })
  }

  function layerClipboard(key: string, file?: File): boolean {
    const layer = actualLayer()
    if (!["c", "x", "v"].includes(key)) return false
    if (!layer) {
      if (!runKeyClipboardShortcut(key, true)) return false
      showStatus(`${{ c: "已复制", x: "已剪切", v: "已粘贴" }[key]} · 整体`)
      return true
    }
    const archive = appState.archive
    if (key === "v") {
      if (!stage(layer)) return false
      const copied = clipboard?.archive === archive ? clipboard : undefined
      const external = !copied?.preferred ? file : undefined
      const artwork = external ? undefined : copied?.artwork
      if (!external && !artwork) { showStatus("剪贴板中没有图层图片"); return true }
      const sections = selectedSections()
      const check = artworkGuard()
      doEdit(async () => {
        const verify = () => {
          check()
          if (layer !== actualLayer() || sections !== selectedSections()) throw new Error("当前图层或选区已改变，请重试")
        }
        if (await pasteLayerArtwork(layer, sections, verify, external, artwork)) showStatus(`已粘贴 · ${scopeName(layer)}`)
      })
      return true
    }
    const current = frames.size === 1 ? frames.values().next().value : undefined
    const target = current?.target
    if (!current || !target) { showStatus(layer === "keyboard" ? "当前键盘背景不可编辑" : "请先选中单个样式"); return true }
    const check = artworkGuard()
    doEdit(async () => {
      const artwork = await captureClipboardArtwork(target, current.frame)
      if (artwork.normal.empty && (artwork.highlight?.empty ?? true)) throw new Error(`${scopeName(layer)}没有素材`)
      check()
      if (key === "x") {
        if (artwork.style) cutArtworkStyle(target, artwork.style)
        else await saveLayerArtwork(target, artworkCanvas(current.frame), check)
      }
      clipboard = { archive, artwork, preferred: document.hasFocus() }
    }, `${key === "c" ? "已复制" : "已剪切"} · ${scopeName(layer)}`)
    return true
  }

  const onLayerCanvas = (element: Element | null) => isLayerSurface(element) || element === canvasWrap
  const isTextField = (element: Element | null) => Boolean(keyEventElement(element)?.closest("input, textarea, select, [contenteditable]"))
  const takesClipboard = (element: Element | null) => !isTextField(element) && (onLayerCanvas(element) || !isTextEditingTarget(element))
  // An in-app copy wins over an older system image until the user switches away.
  window.addEventListener("blur", () => { if (clipboard) clipboard.preferred = false })
  window.addEventListener("paste", event => {
    const target = event.target instanceof Element ? event.target : null
    if (event.defaultPrevented || !interactive() || !isEditing() || !actualLayer() || !takesClipboard(target)) return
    const file = [...event.clipboardData?.files ?? []].find(file =>
      /^image\/(?:png|jpeg|tiff|bmp|webp|gif)$/i.test(file.type) || isLayerImagePath(file.name))
    if (layerClipboard("v", file)) event.preventDefault()
  }, true)

  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || !isEditing() || !interactive()) return
    const target = event.target instanceof Element ? event.target : null
    const onCanvas = onLayerCanvas(target)
    if (event.key === "Escape" && (gesture || projectedMove || (onCanvas || target === document.body) && !isTextField(target) && selectedStyles()?.artwork)) {
      if (gesture || projectedMove) finish()
      else selectParentObject()
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.repeat &&
      (target === document.body || onCanvas && !target?.closest(".ui-canvas-layer-grip, .ui-exploded-preview-label"))) {
      if (busy || gesture || projectedMove) return
      event.preventDefault()
      stepScope(event.shiftKey ? -1 : 1)
      return
    }
    if (projectedMove || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.repeat) return
    const key = event.key.toLowerCase()
    if (key === "a") {
      if ((!onCanvas && target !== document.body) || isTextField(target)) return
      event.preventDefault()
      if (!gesture && !busy) selectAllInLayer()
    } else if (takesClipboard(target)) {
      if (key === "v" && actualLayer() && (usesAppleShortcuts() ? event.metaKey : event.ctrlKey)) {
        // Let the native paste event carry the clipboard files, without pasting a whole key in the global handler.
        event.stopPropagation()
      } else if (layerClipboard(key)) event.preventDefault()
    }
  }, true)

  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      !interactive() || !isEditing() || appState.resourceConfigActive || appState.atlasEdits || isTextEditingTarget(event.target)) return
    const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
    if (!direction) return
    const distance = event.shiftKey ? 10 : 1
    const dx = direction[0] * distance, dy = direction[1] * distance
    if (!actualLayer()) {
      if (!preview.canMoveKeys() || !appState.selectedKeySections.length) return
      event.preventDefault()
      if (!gesture && !preview.editDrag) moveSelectedKeys(dx, dy, appState.selectedKeySections, event.repeat)
      return
    }
    const current = frames.size === 1 ? frames.values().next().value : undefined
    const target = current?.target
    if (!current || !target || busy || gesture || preview.editDrag) return
    event.preventDefault()
    const check = artworkGuard()
    doEdit(async () => {
      const artwork = current.artwork ?? await captureArtwork(target, current.frame)
      if (artwork.empty) return
      const { bounds } = artwork
      const moved = { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
      await saveTransform(target, { selection: { ...current, artwork, bounds }, bounds: moved }, check)
    })
  })
  function start(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || busy || gesture || projectedMove || !interactive() || !isEditing() ||
      canvasWrap.classList.contains("preview-space-pan")) return
    const target = event.target as Element
    const moveKey = !event.shiftKey && (canvasWrap.dataset.explodedPreview === "3d"
      ? (event.metaKey || event.altKey) && !event.ctrlKey
      : (event.ctrlKey || event.metaKey) && !event.altKey)
    if (preview.planes && !actualLayer() && moveKey && preview.canMoveKeys() && !preview.pointerInteractionLocked) {
      const button = target.closest<HTMLElement>(".ui-exploded-preview-key[data-section]")
      const surface = button?.closest<HTMLElement>(`[data-preview-source="${preview.canvas.id}"]`)
      const key = preview.keys.find(key => key.section === button?.dataset.section && key.editable && !isListCell(key.section))
      if (surface && key) {
        const start = layerPointAt(event, surface)
        if (!Number.isFinite(start.x + start.y)) return
        const { pointerId: id, clientX, clientY } = event
        preview.marquee = { pointerId: id, start, clientX, clientY, key, move: true }
        projectedMove = { id, surface }
        event.preventDefault()
        event.stopPropagation()
        canvasWrap.setPointerCapture(id)
        return
      }
    }
    const single = frames.size === 1 ? frames.values().next().value : undefined
    const move = single?.target && moveKey && single.surface.contains(target)
    const handle = move ? undefined : target.closest<HTMLElement>(".ui-canvas-layer-grip")
    const box = handle?.closest<HTMLElement>(".ui-canvas-layer-edit")
    if (box && !actualLayer()) refresh()
    const current = box ? frames.get(box.dataset.section ?? "") : single
    const grip = move ? "move" : handle?.dataset.grip, guide = handle?.dataset.guide
    if (!current || !grip || current.target && (!current.artwork || move && current.artwork.empty) || guide && !current.artwork?.hasImage) return
    if (frames.size > 1 && [...frames.values()].some(frame => frame.target && !frame.artwork)) return
    const start = layerPointAt(event, current.surface)
    if (!Number.isFinite(start.x + start.y) || move && !contains(current.frame, start.x, start.y)) return
    event.preventDefault()
    event.stopPropagation()
    if (move) canvasWrap.dataset.layerGuideDrag = "move"
    else if (guide) canvasWrap.dataset.layerGuideDrag = guide
    if (handle) canvasWrap.setPointerCapture(event.pointerId)
    gesture = { id: event.pointerId, selection: current, grip, start, check: artworkGuard(), edits: [], snap: move ? layerMoveSnap(current) : undefined }
  }
  canvasWrap.addEventListener("keydown", event => {
    const handle = (event.target as HTMLElement).closest<HTMLElement>(".ui-canvas-layer-grip[data-guide]")
    const axis = handle?.dataset.guide, grip = handle?.dataset.grip
    if (!grip || busy || gesture || !isEditing() || !interactive() || event.ctrlKey || event.metaKey || event.altKey) return
    const [back, forward] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
    const delta = (event.key === back ? -1 : event.key === forward ? 1 : 0) * (event.shiftKey ? 10 : 1)
    if (!delta || [...frames.values()].some(frame => frame.target && !frame.artwork)) return
    event.preventDefault()
    event.stopPropagation()
    const check = artworkGuard()
    doEdit(() => saveTransforms(transformFrames([...frames.values()], grip, delta, delta, false, false), check))
  })
  canvasWrap.addEventListener("pointerdown", start, true)
  canvasWrap.addEventListener("pointermove", event => {
    const moving = projectedMove
    if (moving?.id === event.pointerId) return pointerMove(preview, event, () => layerPointAt(event, moving.surface))
    const active = gesture
    if (!active || event.pointerId !== active.id) return
    const p = layerPointAt(event, active.selection.surface)
    const dx = p.x - active.start.x, dy = p.y - active.start.y
    if (!active.edits.length) {
      if (Math.hypot(dx, dy) < 1) return
      canvasWrap.setPointerCapture(event.pointerId)
    }
    const delta = active.snap?.move(dx, dy, p.displaySize) ?? { x: dx, y: dy }
    active.edits = transformFrames([...frames.values()], active.grip, delta.x, delta.y, event.shiftKey)
    const edit = active.edits.length === 1 ? active.edits[0] : undefined
    const target = edit?.selection.target
    const format = appState.archive?.format
    if (active.grip === "move" && edit && target?.section && foregroundSlot(target.layer) !== undefined &&
      !preview.planes && (format === "bdi" || format === "bds")) {
      const { x, y, width, height } = edit.bounds
      const key = artworkKeys().reverse().find(key => contains(key.rect, x + width / 2, y + height / 2))
      if (key?.section !== target.section) edit.drop = key
    }
    previewTransforms(active.edits)
  }, true)

  function finish(event?: PointerEvent): void {
    if (projectedMove && (!event || projectedMove.id === event.pointerId)) {
      const { surface } = projectedMove
      projectedMove = undefined
      if (event?.type === "pointerup") pointerUp(preview, event, () => layerPointAt(event, surface))
      else preview.cancelPointerInteraction()
    }
    const active = gesture
    if (!active || event && active.id !== event.pointerId) return
    gesture = undefined
    delete canvasWrap.dataset.layerGuideDrag
    // The browser releases capture on pointerup; keeping it through Escape avoids an unintended key click.
    const { selection: current, edits, snap } = active
    snap?.clear()
    if (event?.type !== "pointerup" || !edits.length || snap && edits[0].bounds.x === current.bounds.x && edits[0].bounds.y === current.bounds.y) {
      clearTransformDrafts()
      for (const frame of frames.values()) renderOverlay(frame)
      if (event?.type === "pointerup" && active.grip === "move" && !preview.planes && current.target)
        selectLayerItems({ section: current.target.section ?? "" })
      return
    }
    if (!current.target) {
      clearTransformDrafts()
      resizeSelectedKeys(edits.flatMap(({ selection, bounds }) => selection.keySection ? [{ ...bounds, section: selection.keySection }] : []))
      refresh()
      return
    }
    doEdit(async () => {
      try {
        const moved = await saveTransforms(edits, active.check)
        if (moved?.section) {
          scope = moved.layer
          emptySlots = Math.max(emptySlots, foregroundSlot(moved.layer)! + 1)
          preview.selectionAnchor = moved.section
          preview.setSelected([moved.section])
          preview.onSelect([moved.section])
        }
      }
      catch (error) {
        for (const frame of frames.values()) renderOverlay(frame)
        throw error
      } finally { clearTransformDrafts() }
    })
  }
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) canvasWrap.addEventListener(name, finish, true)

  function candidatePoint(event: PointerLocation) {
    const format = appState.archive?.format
    if ((format !== "bdi" && format !== "bds") || toolbarStrip.hidden || deviceShell.inert ||
      !(event.target instanceof Element) || !candidateArea.contains(event.target)) return
    const point = toolbarPreview.point(event)
    if (point.x >= 0 && point.x < toolbarPreview.panelWidth && point.y >= 0 && point.y < toolbarPreview.panelHeight) return point
  }

  function destination(event: PointerLocation, size?: ReturnType<typeof deviceArtworkSize>): DropTarget | undefined {
    const el = event.target instanceof Element ? event.target : null
    if (!interactive() || !el || !canvasWrap.contains(el)) return
    const point = candidatePoint(event)
    if (point) {
      const key = toolbarPreview.hit(point)
      if (!key || !/^ICON\d+$/i.test(key.section) || !["F31", "F8", "F9"].includes(key.center.trim())) return
      const sceneKey = toolbarPreview.drawnScene?.keys.find(item => item.section === key.section)
      const image = sceneKey?.layers(appState.previewLayerPressed).fore.find(layer => layer.kind === "image")
      const area = paddedRect(key)
      const original = toolbarPreview.lastRenderCache?.visuals.get(key.section)?.fore[0]?.source ?? [0, 0, area.width, area.height]
      // Legacy iOS fits images into a square even when the visible artwork is not square.
      const side = image && Math.max(image.rect.width, image.rect.height)
      const icon = sceneKey?.selectionRect ?? (image && side ? foregroundLayerRect(image.rect, [0, 0, side, side], [0, 0]) : undefined) ??
        key.foreRect ?? foregroundLayerRect(area, original, foregroundOffset(toolbarPreview.offsets, key, 0, area))
      if (icon.width > 0 && icon.height > 0) return { section: key.section, icon, native: Boolean(sceneKey), stretch: !sceneKey && Boolean(key.foreRect) }
      return
    }
    const hit = previewLayerTarget(el)
    if (hit?.region && hit.region.dataset.previewSource !== "preview") return
    const layer = hit?.layer ?? actualLayer() ?? (size === "panel" ? "keyboard" : "background")
    const surface = stage(layer)
    if (!surface || !hit && !isLayerSurface(el)) return
    if (layer === "keyboard" || size !== "single") return { layer }
    const p = layerPointAt(event, surface)
    const keys = artworkKeys()
    const key = [...keys].reverse().find(key => contains(key.rect, p.x, p.y))
    // A full layer label intentionally covers all keys; a single-key drop requires a key hit.
    if (!key) return el.closest(".ui-exploded-preview-label") ? { layer } : undefined
    return { layer, section: key.section }
  }

  function styleDropTarget(target: EventTarget | null): HTMLElement | undefined {
    if (!interactive() || !(target instanceof Element)) return
    if (!appState.selectedKeySections.length || !appState.selectedKeySections.every(section => /^KEY\d+$/.test(section))) return
    return target.closest<HTMLElement>(".ui-style-state[data-artwork-layer]") ?? undefined
  }

  function clearDrop(): void {
    highlightPreviewLayer()
    styleDrop?.removeAttribute("data-layer-drop")
    styleDrop = undefined
    drag?.image?.close()
    drag = undefined
    dropPreview.remove()
    canvasWrap.removeAttribute("data-layer-dragging")
  }

  function drawDrop(): void {
    const active = drag
    const target = active && destination(active.latest, active.size)
    const icon = target && "icon" in target ? target : undefined
    const current = target && ("icon" in target ? target.icon : artworkFrame(target))
    const surface = target && ("icon" in target ? toolbarStrip : stage(target.layer))
    if (!active || !target || !current || !surface) { dropPreview.remove(); return }
    const previewKey = JSON.stringify([target, current, Boolean(active.image)])
    if (active.previewKey === previewKey && dropPreview.parentElement === surface) return
    active.previewKey = previewKey
    dropPreview.width = Math.max(1, Math.round(current.width))
    dropPreview.height = Math.max(1, Math.round(current.height))
    const ctx = dropPreview.getContext("2d")!
    if (active.image) {
      const { width, height } = dropPreview
      const scale = Math.min(width / active.image.width, height / active.image.height)
      const fit = icon && !icon.stretch
      const w = fit ? active.image.width * scale : width, h = fit ? active.image.height * scale : height
      ctx.drawImage(active.image, (width - w) / 2, (height - h) / 2, w, h)
    }
    if ("layer" in target && target.layer !== "keyboard" && !target.section) {
      ctx.strokeStyle = getComputedStyle(canvasWrap).getPropertyValue("--selection").trim()
      for (const { rect } of artworkKeys()) ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
    }
    place(dropPreview, current, icon ? toolbarPreview.logicalSize() : undefined)
    surface.append(dropPreview)
  }

  function over(event: PointerLocation, identity?: string | File, read?: () => Promise<Uint8Array>): void {
    const card = styleDropTarget(event.target)
    if (card && isEditing()) {
      if (styleDrop !== card) {
        clearDrop()
        styleDrop = card
        card.setAttribute("data-layer-drop", "")
      }
      return
    }
    if (!destination(event) || !isEditing()) {
      clearDrop()
      highlightPreviewLayer(event.target instanceof Element ? previewLayerTarget(event.target) : undefined)
      return
    }
    if (drag && drag.identity === (identity ?? "")) {
      drag.latest = event
      drawDrop()
      return
    }
    clearDrop()
    canvasWrap.dataset.layerDragging = ""
    const active = { identity: identity ?? "", latest: event } as NonNullable<typeof drag>
    drag = active
    if (identity && read) void loadLayerArtwork(typeof identity === "string" ? identity : identity.name, read).then(image => {
      if (drag !== active) { image.close(); return }
      active.image = image
      active.size = deviceArtworkSize(image)
      drawDrop()
    }).catch(() => {})
    drawDrop()
  }

  function drop(event: PointerLocation, name: string, read: () => Promise<Uint8Array>): boolean {
    const card = styleDropTarget(event.target)
    const hit = event.target instanceof Element ? previewLayerTarget(event.target) : undefined
    clearDrop()
    if (card) {
      if (!isEditing()) { requestEditMode(); return true }
      const layer = card.dataset.artworkLayer as PreviewLayer
      const pressed = card.hasAttribute("data-artwork-pressed")
      const sections = [...appState.selectedKeySections]
      const guard = artworkGuard()
      const check = () => {
        guard()
        const current = appState.selectedKeySections
        if (!card.isConnected || current.length !== sections.length || sections.some((section, i) => current[i] !== section)) {
          throw new Error("当前选中的按键样式已改变，请重新拖入素材")
        }
      }
      doEdit(async () => {
        const image = await loadLayerArtwork(name, read)
        try {
          check()
          await writeLayerArtwork(layer, image, sections, { check, pressed, single: deviceArtworkSize(image) === "single" })
        } finally { image.close() }
      })
      return true
    }
    const initial = destination(event)
    if (!initial) {
      if (interactive() && candidatePoint(event)) return true
      if (!hit) return false
      replacePreviewLayer(hit, name, read)
      return true
    }
    if (!isEditing()) { requestEditMode(); return true }
    const check = artworkGuard()
    doEdit(async () => {
      const image = await loadLayerArtwork(name, read)
      try {
        check()
        if ("icon" in initial) {
          const scale = initial.native || initial.stretch ? 1 : Math.min(initial.icon.width / image.width, initial.icon.height / image.height)
          const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale))
          const bytes = await composePng(width, height, [{ image, rect: [0, 0, width, height] }])
          await replaceLayoutImage({ target: appState.previewLayerPressed ? "fore-highlight" : "fore-normal", bytes, width, height,
            sections: [initial.section], layer: { check, candidateIcon: true, single: true, nativeSize: true, foregroundSlot: 0 } })
          return
        }
        const target = destination(event, deviceArtworkSize(image))
        if (!target || "icon" in target) throw new Error("请将素材拖到目标按键上")
        await saveLayerArtwork(target, image, check)
      } finally { image.close() }
    }, "已替换图层素材")
    return true
  }

  appState.canvasLayerFiles = { over, drop, clear: clearDrop }
  const fileDragOver = (event: DragEvent) => {
    const data = event.dataTransfer
    if (!data?.types.includes("Files")) return
    if (!styleDropTarget(event.target) && !destination(event) && !previewLayerTarget(event.target as Element)) { clearDrop(); return }
    const file = data.files[0]
    if (file && !isLayerImagePath(file.name)) return
    const type = data.items[0]?.type
    if (!file && type && !/png|photoshop|octet-stream/.test(type)) return
    event.preventDefault()
    data.dropEffect = "copy"
    over(event, file, file && (async () => new Uint8Array(await file.arrayBuffer())))
  }
  for (const host of [canvasWrap, quickInspector]) {
    host.addEventListener("dragover", fileDragOver)
    host.addEventListener("dragleave", event => {
      const next = event.relatedTarget as Node | null
      if (!host.contains(next) || styleDrop && !styleDrop.contains(next)) clearDrop()
    })
  }
  document.addEventListener("dragend", clearDrop)
  canvasWrap.addEventListener("canvas-layer-refresh", refresh)
  preview.onForegroundCountChange = refresh
  canvasWrap.addEventListener("canvas-layer-pick", event => {
    const layer = (event as CustomEvent<PreviewLayer>).detail
    const changed = scope !== layer
    if (changed) scopeBeforePlanePick ??= scope
    scope = layer
    if (changed && available()) pulse()
    refresh()
  })
  mode.addEventListener("change", () => { finish(); refresh() })
  const observer = new MutationObserver(refresh)
  observer.observe(canvasWrap, { attributes: true, attributeFilter: ["data-exploded-preview", "class", "data-layout-overview"] })
  observer.observe(deviceShell, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(previewExploded, { childList: true })
  observer.observe(workspaceNavigation, { subtree: true, attributes: true, attributeFilter: ["aria-current"] })
}
