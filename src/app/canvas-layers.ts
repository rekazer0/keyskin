import { alphaMask, detectGridCells } from "../layout-scan.ts"
import { createDragSnap, type DragGuide } from "../layout.ts"
import { foregroundLayer, foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { createIcon } from "../icons.ts"
import { usesAppleShortcuts } from "../dom-element.ts"
import { cssTimeMs } from "../motion.ts"
import { drawNineSliceImage, foregroundLayerRect, setCanvasSize } from "../preview-draw.ts"
import { paintGuides } from "../preview-drag-guides.ts"
import { foregroundOffset, paddedRect, type Rect } from "../preview-items.ts"
import type { TileRect } from "../tiles.ts"
import { appState } from "./state"
import { preview, scheduleSelectionInspectorSync, toolbarPreview } from "./canvas-interaction"
import { candidateArea, canvasWrap, deviceShell, mode, previewExploded, settingsWorkspace, toolbarStrip, workspaceNavigation } from "./dom"
import { isEditing } from "./edit-history"
import { composePng, showError, showStatus } from "./file-operations"
import { isTextEditingTarget, keyEventElement, resizeSelectedKeys, runKeyClipboardShortcut, selectedRects } from "./key-editing"
import { highlightPreviewLayer, isLayerImagePath, previewLayerTarget, replaceLayerImage, replacePreviewLayer } from "./preview-layer-files"
import { artworkCanvas, artworkFrame, artworkGuard, artworkKeys, captureArtwork, loadClipboardArtwork, loadLayerArtwork, saveLayerArtwork, type LayerArtwork, type LayerArtworkTarget } from "./canvas-layer-artwork"
import { moveForeground } from "./canvas-foreground-offset"
import { requestEditMode } from "./mobile-layout"
import { replaceLayoutImage } from "./layout-image-replace"

const baseScopes = ["overall", "keyboard", "background"] as const
type Scope = "overall" | PreviewLayer
const scopeName = (scope: Scope) => scope === "overall" ? "整体" :
  `${foregroundSlot(scope) === undefined ? "" : "按键"}${previewLayerInfo(scope).label}`
const contains = (rect: Rect, x: number, y: number) => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height
const tuple = ({ x, y, width, height }: Rect): TileRect => [x, y, width, height]
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
const isLayerSurface = (element: Element | null) => Boolean(element?.closest("#panel-viewport, .ui-exploded-preview-surface, #preview-exploded:not([inert])"))

function available(): boolean {
  const page = workspaceNavigation.querySelector('[aria-current="page"][data-workspace-page]')?.getAttribute("data-workspace-page")
  return Boolean(appState.archive && !deviceShell.hidden && !canvasWrap.classList.contains("empty") && !appState.layoutOverview &&
    settingsWorkspace.hidden && (!page || page === "overview"))
}

const interactive = () => available() && !document.querySelector("dialog[open]")

function stage(layer?: PreviewLayer): HTMLElement | null {
  if (canvasWrap.hasAttribute("data-exploded-preview")) {
    return previewExploded.querySelector(`#preview-layer-${layer ?? "background"}:not([inert]) [data-preview-source="preview"]`)
  }
  return preview.canvas.parentElement
}

function pointAt(event: { clientX: number; clientY: number }, surface: HTMLElement) {
  const box = surface.getBoundingClientRect()
  const plane = surface.closest(".ui-exploded-preview-plane")
  if (!plane) return { x: (event.clientX - box.left) / box.width * preview.panelWidth,
    y: (event.clientY - box.top) / box.height * preview.surfaceHeight, displaySize: box }
  const a = new DOMMatrix(getComputedStyle(plane).transform)
  const inverse = new DOMMatrix([a.a, a.b, a.c, a.d, 0, 0]).invertSelf()
  const p = new DOMPoint(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2).matrixTransform(inverse)
  const width = surface.clientWidth, height = surface.clientHeight
  return { x: (p.x / width + 0.5) * preview.panelWidth, y: (p.y / height + 0.5) * preview.surfaceHeight,
    displaySize: { width: width * Math.hypot(a.a, a.b), height: height * Math.hypot(a.c, a.d) } }
}

function place(node: HTMLElement, { x, y, width, height }: Rect, size = preview.logicalSize()): void {
  Object.assign(node.style, { left: `${x / size.width * 100}%`, top: `${y / size.height * 100}%`,
    width: `${width / size.width * 100}%`, height: `${height / size.height * 100}%` })
}

function resized(rect: Rect, grip: string, dx: number, dy: number, shift: boolean): Rect {
  const left = grip.includes("w"), top = grip.includes("n")
  let width = Math.max(1, rect.width + dx * (left ? -1 : 1))
  let height = Math.max(1, rect.height + dy * (top ? -1 : 1))
  if (shift) {
    const sx = width / rect.width, sy = height / rect.height
    const scale = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy
    width = rect.width * scale
    height = rect.height * scale
  }
  return { x: rect.x + (left ? rect.width - width : 0), y: rect.y + (top ? rect.height - height : 0), width, height }
}

function deviceArtworkSize(image: ImageBitmap): "single" | "keys" | "panel" {
  if (!artworkKeys().length) return "panel"
  // ponytail: dimensions and alpha gutters distinguish panel-sized artwork from a single key; ambiguous images use the hovered key.
  const scale = Math.min(1, 256 / Math.max(image.width, image.height))
  const canvas = artworkCanvas({ x: 0, y: 0, width: image.width * scale, height: image.height * scale })
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  const { width, height } = canvas
  ctx.drawImage(image, 0, 0, width, height)
  const mask = alphaMask(ctx.getImageData(0, 0, width, height).data, width, height)
  const panelAspect = preview.panelWidth / preview.surfaceHeight
  const aspectError = Math.abs(Math.log(image.width / image.height / panelAspect))
  if (aspectError < 0.4 && detectGridCells(mask, width, height).length >= 2) return "keys"
  if (image.width >= preview.panelWidth * 0.65 && image.height >= preview.surfaceHeight * 0.58) return aspectError < 0.18 ? "panel" : "keys"
  return "single"
}

export function wireCanvasLayers(): void {
  let scope: Scope = "overall"
  let busy = false
  let selection: { id: string; target?: LayerArtworkTarget; frame: Rect; bounds: Rect; artwork?: LayerArtwork; surface: HTMLElement } | undefined
  let clipboard: { archive: typeof appState.archive; artwork: LayerArtwork; preferred: boolean } | undefined
  let gesture: { id: number; selection: NonNullable<typeof selection>; start: ReturnType<typeof pointAt>; grip: string; bounds: Rect;
    snap?: ReturnType<typeof createDragSnap>; stretch?: TileRect; check: () => void; changed: boolean } | undefined
  let flash: { scope: Scope; surface: HTMLElement; cue?: HTMLCanvasElement; plane?: HTMLElement } | undefined
  let drag: { identity: string | File; image?: ImageBitmap; size?: ReturnType<typeof deviceArtworkSize>; latest: PointerLocation; previewKey?: string } | undefined
  let cardDrop: HTMLElement | undefined
  type PointerLocation = { clientX: number; clientY: number; target: EventTarget | null }
  type DropTarget = LayerArtworkTarget | { section: string; icon: Rect; native: boolean; stretch: boolean }

  const status = document.createElement("div")
  status.className = "ui-canvas-layer-status"
  status.hidden = true
  const indicator = document.createElement("output")
  const caption = document.createElement("span")
  caption.textContent = "图层"
  const activeName = document.createElement("strong")
  indicator.append(createIcon("layers", 16), caption, activeName)
  status.append(indicator)
  canvasWrap.append(status)
  let statusArchive: typeof appState.archive, statusPath: string

  const overlay = document.createElement("div")
  overlay.className = "ui-canvas-layer-edit"
  overlay.setAttribute("role", "group")
  overlay.ariaLabel = "图层尺寸与拉伸"
  const grips = ["nw", "ne", "sw", "se", "left", "right", "top", "bottom"]
  for (const grip of grips) {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "ui-canvas-layer-grip"
    button.dataset.grip = grip
    if (grip.length > 2) button.dataset.guide = grip === "left" || grip === "right" ? "x" : "y"
    button.ariaLabel = ({ nw: "左上缩放", ne: "右上缩放", sw: "左下缩放", se: "右下缩放", left: "拉伸区域左线", right: "拉伸区域右线", top: "拉伸区域上线", bottom: "拉伸区域下线" })[grip]!
    overlay.append(button)
  }
  const dropPreview = document.createElement("canvas")
  dropPreview.className = "ui-canvas-layer-overlay"
  dropPreview.dataset.drop = ""
  dropPreview.setAttribute("aria-hidden", "true")
  const alignment = document.createElement("canvas")
  alignment.className = "ui-canvas-layer-overlay"
  alignment.dataset.alignment = ""
  alignment.setAttribute("aria-hidden", "true")

  const actualLayer = () => scope === "overall" ? undefined : scope
  const scopes = (): Scope[] => [...baseScopes, ...Array.from({ length: preview.planes?.foregroundCount ?? preview.foregroundCount },
    (_, slot) => foregroundLayer(slot))]
  const supported = () => canvasWrap.dataset.explodedPreview !== "flat"
  const currentSelection = (): typeof selection => {
    const layer = actualLayer()
    const sections = appState.selectedKeySections
    if (layer !== "keyboard" && sections.length !== 1) return
    if (!layer && !selectedRects().some(rect => rect.section === sections[0])) return
    const target = layer ? { layer, section: layer === "keyboard" ? undefined : sections[0] } : undefined
    const frame = target ? artworkFrame(target) : selectedRects()[0]
    const surface = stage(layer)
    if (!frame || !surface || frame.width <= 0 || frame.height <= 0) return
    const id = JSON.stringify([appState.layoutPath, appState.archive?.revision, preview.skinState, appState.previewLayerPressed, layer, sections, frame, preview.devicePixelWidth])
    return { id, target, frame, bounds: frame, surface }
  }

  function stretchRegion({ frame, bounds, artwork }: NonNullable<typeof selection>, stretch = artwork?.stretch): TileRect {
    return stretch ?? [bounds.x - frame.x + bounds.width / 4, bounds.y - frame.y + bounds.height / 4, bounds.width / 2, bounds.height / 2]
  }

  function adjustedStretch(current: NonNullable<typeof selection>, grip: string, dx: number, dy: number): TileRect {
    const [x, y, width, height] = stretchRegion(current)
    const left = grip === "left" ? clamp(x + dx, 0, x + width - 1) : x
    const top = grip === "top" ? clamp(y + dy, 0, y + height - 1) : y
    const right = grip === "right" ? clamp(x + width + dx, left + 1, current.frame.width) : x + width
    const bottom = grip === "bottom" ? clamp(y + height + dy, top + 1, current.frame.height) : y + height
    return [left, top, right - left, bottom - top].map(Math.round) as TileRect
  }

  function renderOverlay(current: NonNullable<typeof selection>, bounds = current.bounds, stretch = current.artwork?.stretch): void {
    if (overlay.parentElement !== current.surface) current.surface.append(overlay)
    place(overlay, bounds)
    const { frame } = current
    const [x, y, width, height] = stretchRegion({ ...current, bounds }, stretch)
    const coord = (part: number, start: number, length: number) => `${clamp((part - start) / length, 0, 1) * 100}%`
    overlay.style.setProperty("--_guide-left", coord(frame.x + x, bounds.x, bounds.width))
    overlay.style.setProperty("--_guide-right", coord(frame.x + x + width, bounds.x, bounds.width))
    overlay.style.setProperty("--_guide-top", coord(frame.y + y, bounds.y, bounds.height))
    overlay.style.setProperty("--_guide-bottom", coord(frame.y + y + height, bounds.y, bounds.height))
    overlay.toggleAttribute("data-fixed", !current.target && ["bda", "ssf"].includes(appState.archive?.format ?? ""))
    for (const button of overlay.querySelectorAll("button")) button.hidden = button.hasAttribute("data-guide") ? !current.artwork?.hasImage : overlay.hasAttribute("data-fixed")
  }

  function renderAlignment(surface: HTMLElement, guides: readonly DragGuide[], displaySize: { width: number; height: number }): void {
    if (!guides.length) { alignment.remove(); return }
    if (alignment.parentElement !== surface) surface.append(alignment)
    const scale = globalThis.devicePixelRatio || 1
    setCanvasSize(alignment, Math.max(1, Math.round(displaySize.width * scale)), Math.max(1, Math.round(displaySize.height * scale)))
    const context = alignment.getContext("2d")!
    const size = preview.logicalSize()
    context.resetTransform()
    context.clearRect(0, 0, alignment.width, alignment.height)
    context.scale(alignment.width / size.width, alignment.height / size.height)
    paintGuides(context, guides, size, displaySize)
  }

  function refresh(): void {
    if (gesture) return
    if (!scopes().includes(scope)) scope = "foreground"
    const visible = available() && supported()
    status.hidden = !visible
    const name = scopeName(scope)
    const layoutChanged = statusArchive !== appState.archive || statusPath !== appState.layoutPath
    if (name !== activeName.textContent) activeName.textContent = name
    statusArchive = appState.archive
    statusPath = appState.layoutPath
    if (!visible || layoutChanged || flash && (flash.scope !== scope || flash.surface !== stage(actualLayer()))) clearFlash()
    const current = visible && isEditing() ? currentSelection() : undefined
    if (!current) {
      selection = undefined
      overlay.remove()
      if (preview.selectionFrame) { preview.selectionFrame = undefined; preview.draw() }
      return
    }
    if (selection?.id === current.id && selection.surface === current.surface) return
    selection = current
    renderOverlay(current)
    preview.selectionFrame = { section: current.target ? current.target.section ?? "" : appState.selectedKeySections[0],
      follow: current.target ? undefined : rect => place(overlay, rect) }
    preview.draw()
    if (current.target) void captureArtwork(current.target, current.frame).then(artwork => {
      if (selection !== current || gesture) return
      current.artwork = artwork
      current.bounds = artwork.bounds
      renderOverlay(current)
    }).catch(() => {})
  }

  function clearFlash(): void {
    flash?.cue?.remove()
    flash?.plane?.removeAttribute("data-layer-flash")
    flash = undefined
  }

  function pulse(): void {
    clearFlash()
    if (!cssTimeMs(getComputedStyle(canvasWrap).getPropertyValue("--canvas-layer-highlight-duration"))) return
    const layer = actualLayer()
    const surface = stage(layer)
    if (!surface) return
    const plane = surface.closest<HTMLElement>(".ui-exploded-preview-plane") ?? undefined
    const current = flash = { scope, surface, plane }
    const startFlash = (cue: HTMLCanvasElement, focused: boolean) => {
      if (flash !== current) return
      flash.cue = cue
      cue.className = "ui-canvas-layer-overlay"
      cue.dataset.flash = focused ? "layer" : ""
      cue.setAttribute("aria-hidden", "true")
      const finish = () => { if (flash === current) clearFlash() }
      cue.addEventListener("animationend", finish, { once: true })
      cue.addEventListener("animationcancel", finish, { once: true })
      if (plane && focused) plane.dataset.layerFlash = ""
      surface.append(cue)
    }
    if (plane || !layer) startFlash(document.createElement("canvas"), Boolean(layer))
    else void captureArtwork({ layer }, artworkFrame({ layer })!, false).then(
      ({ canvas }) => startFlash(canvas, true), () => startFlash(document.createElement("canvas"), false),
    )
  }

  function doEdit(action: () => Promise<void>, message?: string): void {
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
    const current = currentSelection()
    const target = current?.target
    if (!current || !target) { showStatus(layer === "keyboard" ? "当前键盘背景不可编辑" : "请先选中一个按键"); return true }
    const check = artworkGuard()
    const archive = appState.archive
    if (key === "v") {
      const copied = clipboard?.archive === archive ? clipboard : undefined
      const external = !copied?.preferred ? file : undefined
      const artwork = external ? undefined : copied?.artwork
      if (!external && !artwork) { showStatus("剪贴板中没有图层图片"); return true }
      doEdit(async () => {
        const bitmap = external && await loadClipboardArtwork(external)
        try {
          const image = bitmap ?? artwork!.canvas
          const canvas = artworkCanvas(current.frame)
          canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height)
          const stretch = artwork?.stretch?.map((n, i) => Math.round(n * (i % 2 ? canvas.height / image.height : canvas.width / image.width))) as TileRect | undefined
          await saveLayerArtwork(target, canvas, check, stretch)
        } finally { bitmap?.close() }
      }, `已粘贴 · ${scopeName(layer)}`)
    } else doEdit(async () => {
      const artwork = await captureArtwork(target, current.frame)
      if (artwork.empty) throw new Error(`${scopeName(layer)}没有素材`)
      check()
      if (key === "x") await saveLayerArtwork(target, artworkCanvas(current.frame), check)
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
    if (event.defaultPrevented || !interactive() || !supported() || !isEditing() || !actualLayer() || !takesClipboard(target)) return
    const file = [...event.clipboardData?.files ?? []].find(file =>
      /^image\/(?:png|jpeg|tiff|bmp|webp|gif)$/i.test(file.type) || isLayerImagePath(file.name))
    if (layerClipboard("v", file)) event.preventDefault()
  }, true)

  window.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || !interactive() || !supported()) return
    const target = event.target instanceof Element ? event.target : null
    const onCanvas = onLayerCanvas(target)
    if (!isEditing() && event.key !== "Tab") return
    if (event.key === "Escape" && gesture) { finish(); event.preventDefault(); event.stopPropagation(); return }
    if (event.key === "Tab" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.repeat &&
      (target === document.body || onCanvas && !target?.closest(".ui-canvas-layer-grip, .ui-exploded-preview-label"))) {
      if (busy || gesture) return
      event.preventDefault()
      const layers = scopes()
      scope = layers[(layers.indexOf(scope) + 1) % layers.length]
      if (preview.planes) {
        const previous = appState.previewLayerSelection?.source
        const layer = actualLayer()
        const sections = layer === "keyboard" ? [] : appState.selectedKeySections
        appState.previewLayerSelection = layer && (layer === "keyboard" || sections.length) ? { source: preview, layer, sections } : undefined
        if (previous && previous !== preview) previous.draw()
        preview.draw()
        scheduleSelectionInspectorSync(preview)
      }
      pulse()
      refresh()
      return
    }
    const current = selection
    if (onCanvas && actualLayer() && current?.target?.section && foregroundSlot(current.target.layer) !== undefined &&
      current.artwork && !current.artwork.empty && !busy && !gesture && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
      if (direction) {
        const { target } = current
        const step = event.shiftKey ? 10 : 1
        const check = artworkGuard()
        event.preventDefault()
        event.stopPropagation()
        doEdit(async () => moveForeground(target, direction[0] * step, direction[1] * step, check))
        return
      }
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.repeat || !takesClipboard(target)) return
    const key = event.key.toLowerCase()
    if (key === "v" && actualLayer() && (usesAppleShortcuts() ? event.metaKey : event.ctrlKey)) {
      // Let the native paste event carry the clipboard files, without pasting a whole key in the global handler.
      event.stopPropagation()
    } else if (layerClipboard(key)) event.preventDefault()
  }, true)

  function start(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || busy || gesture || !interactive() || !supported() || !isEditing() ||
      canvasWrap.classList.contains("preview-space-pan")) return
    const handle = (event.target as HTMLElement).closest<HTMLElement>(".ui-canvas-layer-grip")
    const grip = handle?.dataset.grip
    const current = selection
    if (!current || !grip && !(current.target && (event.ctrlKey || event.metaKey) && isLayerSurface(event.target as Element))) return
    if (current.target && (!current.artwork || !grip && current.artwork.empty) || handle?.dataset.guide && !current.artwork?.hasImage) return
    const start = pointAt(event, current.surface)
    if (!grip && !contains(current.frame, start.x, start.y)) return
    event.preventDefault()
    event.stopPropagation()
    if (handle?.dataset.guide) canvasWrap.dataset.layerGuideDrag = handle.dataset.guide
    if (!grip) canvasWrap.dataset.layerGuideDrag = "move"
    canvasWrap.setPointerCapture(event.pointerId)
    gesture = { id: event.pointerId, selection: current, grip: grip ?? "move", start, bounds: current.bounds,
      snap: grip ? undefined : createDragSnap([current.bounds], [current.frame]), check: artworkGuard(), changed: false }
  }

  overlay.addEventListener("keydown", event => {
    const handle = event.target as HTMLButtonElement
    const axis = handle.dataset.guide, grip = handle.dataset.grip
    const current = selection
    if (!grip || !axis || !current?.target || !current.artwork?.hasImage || busy || gesture || !interactive()) return
    const [back, forward] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
    const delta = event.key === back ? -1 : event.key === forward ? 1 : 0
    if (!delta || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    const { target, artwork } = current
    const stretch = adjustedStretch(current, grip, axis === "x" ? delta : 0, axis === "y" ? delta : 0)
    const check = artworkGuard()
    doEdit(() => saveLayerArtwork(target, artwork.canvas, check, stretch))
  })

  canvasWrap.addEventListener("pointerdown", start, true)
  canvasWrap.addEventListener("pointermove", event => {
    if (!gesture || event.pointerId !== gesture.id) return
    const active = gesture
    const { selection: current, start, grip } = active
    const { bounds, frame, artwork } = current
    const p = pointAt(event, current.surface)
    const delta = { x: p.x - start.x, y: p.y - start.y }
    const slot = active.snap && current.target?.section ? foregroundSlot(current.target.layer) : undefined
    if (!active.changed && Math.hypot(delta.x, delta.y) < 1) return
    const snapped = active.snap?.({ x: Math.round(delta.x), y: Math.round(delta.y) }, preview.snapThreshold(p.displaySize))
    const { x: dx, y: dy } = snapped ?? delta
    active.changed = true
    if (snapped) renderAlignment(current.surface, snapped.guides, p.displaySize)
    if (grip === "move") active.bounds = { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
    else if (grip.length === 2) active.bounds = resized(bounds, grip, dx, dy, event.shiftKey)
    else {
      active.stretch = adjustedStretch(current, grip, dx, dy)
    }
    if (artwork && current.target) {
      if (slot !== undefined && current.target.section)
        preview.layerMoveDraft = { section: current.target.section, slot, dx, dy }
      else preview.layerDraft = { ...current.target, rect: frame, image: draftImage(active) }
      void preview.draw()
    }
    renderOverlay(current, active.bounds, active.stretch ?? movedStretch(active))
  }, true)

  function movedStretch({ selection: current, bounds }: NonNullable<typeof gesture>): TileRect | undefined {
    const inner = current.artwork?.stretch
    if (!inner) return
    const old = current.bounds, frame = current.frame
    const x = bounds.width / old.width, y = bounds.height / old.height
    return [bounds.x - frame.x + (inner[0] + frame.x - old.x) * x,
      bounds.y - frame.y + (inner[1] + frame.y - old.y) * y, inner[2] * x, inner[3] * y].map(Math.round) as TileRect
  }

  function draftImage({ selection: current, bounds }: NonNullable<typeof gesture>): HTMLCanvasElement {
    const { frame, artwork } = current
    const canvas = artworkCanvas(frame)
    const x = bounds.width / current.bounds.width, y = bounds.height / current.bounds.height
    const ctx = canvas.getContext("2d")!
    const rect = { x: bounds.x - frame.x + (frame.x - current.bounds.x) * x,
      y: bounds.y - frame.y + (frame.y - current.bounds.y) * y, width: frame.width * x, height: frame.height * y }
    if (artwork?.stretch && (x !== 1 || y !== 1)) {
      drawNineSliceImage(ctx, { image: artwork.canvas, source: [0, 0, artwork.canvas.width, artwork.canvas.height], inner: artwork.stretch }, rect)
    } else if (artwork) ctx.drawImage(artwork.canvas, ...tuple(rect))
    return canvas
  }

  function finish(event?: PointerEvent): void {
    const active = gesture
    if (!active || event && active.id !== event.pointerId) return
    gesture = undefined
    delete canvasWrap.dataset.layerGuideDrag
    alignment.remove()
    if (canvasWrap.hasPointerCapture(active.id)) canvasWrap.releasePointerCapture(active.id)
    if (preview.layerDraft || preview.layerMoveDraft) {
      preview.layerDraft = preview.layerMoveDraft = undefined
      void preview.draw()
    }
    const { selection: current, bounds } = active
    renderOverlay(current)
    if (event?.type !== "pointerup" || !active.changed || (active.snap && bounds.x === current.bounds.x && bounds.y === current.bounds.y)) return
    if (!current.target) {
      const rect = selectedRects()[0]
      if (rect) resizeSelectedKeys([{ ...bounds, section: rect.section }])
      refresh()
      return
    }
    const target = current.target
    if (active.grip === "move" && target.section && foregroundSlot(target.layer) !== undefined) {
      doEdit(async () => moveForeground(target, Math.round(bounds.x - current.bounds.x), Math.round(bounds.y - current.bounds.y), active.check))
      return
    }
    doEdit(() => saveLayerArtwork(target, draftImage(active), active.check, active.stretch ?? movedStretch(active)))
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
    if (!interactive() || !supported() || !el || !canvasWrap.contains(el)) return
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
    const p = pointAt(event, surface)
    const keys = artworkKeys()
    const key = [...keys].reverse().find(key => contains(key.rect, p.x, p.y))
    // A full layer label intentionally covers all keys; a single-key drop requires a key hit.
    if (!key) return el.closest(".ui-exploded-preview-label") ? { layer } : undefined
    return { layer, section: key.section }
  }

  function clearDrop(): void {
    highlightPreviewLayer()
    cardDrop?.removeAttribute("data-layer-drop")
    cardDrop = undefined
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

  function cardDestination(target: EventTarget | null): HTMLElement | undefined {
    if (!interactive() || !(target instanceof Element)) return
    return target.closest<HTMLElement>(".ui-style-state[data-key-layer-drop]") ?? undefined
  }

  function over(event: PointerLocation, identity?: string | File, read?: () => Promise<Uint8Array>): void {
    const card = cardDestination(event.target)
    if (card && isEditing()) {
      if (cardDrop !== card) {
        clearDrop()
        cardDrop = card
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
    const hit = event.target instanceof Element ? previewLayerTarget(event.target) : undefined
    clearDrop()
    const card = cardDestination(event.target)
    const section = card?.dataset.keyLayerSection
    if (card && section) {
      const layer = card.dataset.keyLayerDrop as PreviewLayer
      replaceLayerImage(layer, card.hasAttribute("data-key-layer-pressed"), name, read,
        () => appState.selectedPath === appState.layoutPath && appState.selectedKeySections.length === 1 &&
          appState.selectedKeySections[0] === section, { section })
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
            sections: [initial.section], layer: { check, candidateIcon: true, single: true, foregroundSlot: 0 } })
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
  document.addEventListener("dragover", event => {
    const data = event.dataTransfer
    if (!data?.types.includes("Files")) return
    const target = event.target instanceof Element ? event.target : null
    if (!cardDestination(target) && !destination(event) && !previewLayerTarget(target)) { clearDrop(); return }
    const file = data.files[0]
    if (file && !isLayerImagePath(file.name)) { clearDrop(); return }
    const type = data.items[0]?.type
    if (!file && type && !/png|psd|photoshop|octet-stream/.test(type)) { clearDrop(); return }
    event.preventDefault()
    data.dropEffect = "copy"
    over(event, file, file && (async () => new Uint8Array(await file.arrayBuffer())))
  })
  canvasWrap.addEventListener("dragleave", event => { if (!canvasWrap.contains(event.relatedTarget as Node | null)) clearDrop() })
  document.addEventListener("dragleave", event => {
    if (cardDrop && (!(event.relatedTarget instanceof Node) || !cardDrop.contains(event.relatedTarget))) clearDrop()
  })
  document.addEventListener("dragend", clearDrop)
  canvasWrap.addEventListener("canvas-layer-refresh", refresh)
  preview.onForegroundCountChange = refresh
  canvasWrap.addEventListener("canvas-layer-pick", event => {
    if (!supported()) return
    const layer = (event as CustomEvent<PreviewLayer>).detail
    const changed = scope !== layer
    scope = layer
    if (changed && available()) pulse()
    refresh()
  })
  mode.addEventListener("change", () => { if (gesture) finish(); refresh() })
  const observer = new MutationObserver(refresh)
  observer.observe(canvasWrap, { attributes: true, attributeFilter: ["data-exploded-preview", "class", "data-layout-overview"] })
  observer.observe(deviceShell, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(settingsWorkspace, { attributes: true, attributeFilter: ["hidden"] })
  observer.observe(previewExploded, { childList: true })
  observer.observe(workspaceNavigation, { subtree: true, attributes: true, attributeFilter: ["aria-current"] })
}
