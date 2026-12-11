import { bindListboxKeys } from "./dom-element.ts"
import { constrainedCanvasSize, drawKeySelection, drawSelectionOutline, setCanvasSize } from "./preview-draw.ts"
import { isAdditiveSelection, isTouchLongPress, type PreviewItem, type Rect } from "./preview-items.ts"
import type { LayoutImageTarget } from "./layout-image.ts"
import type { NativeScene } from "./native-scene.ts"
import type { Preview } from "./preview.ts"

const backgroundLayers = {
  keyboard: { label: "键盘背景", icon: "keyboard" },
  background: { label: "按键背景", icon: "key-round" },
} as const
export type PreviewLayer = keyof typeof backgroundLayers | "foreground" | `foreground-${number}`

export function foregroundSlot(layer?: PreviewLayer): number | undefined {
  if (layer === "foreground") return 0
  if (layer?.startsWith("foreground-")) return Number(layer.slice("foreground-".length)) - 1
}

export function foregroundLayer(slot: number): PreviewLayer {
  return slot === 0 ? "foreground" : `foreground-${slot + 1}`
}

export function previewLayerInfo(layer: PreviewLayer) {
  return layer === "keyboard" || layer === "background" ? backgroundLayers[layer]
    : { label: `前景 ${foregroundSlot(layer)! + 1}`, icon: "image" }
}

export function layerImageTarget(layer: PreviewLayer, pressed: boolean): LayoutImageTarget {
  return layer === "keyboard" ? "panel" : foregroundSlot(layer) !== undefined ?
    (pressed ? "fore-highlight" : "fore-normal") : (pressed ? "key-highlight" : "key-normal")
}

export type KeyPlane = (slot: number, rect?: Rect, wireframe?: boolean) => CanvasRenderingContext2D

export type PreviewLayerSelection = { layer: PreviewLayer; sections: string[]; artwork?: ReadonlyMap<string, Rect> }

const lastHit = new WeakMap<Element, { x: number; y: number; button: HTMLButtonElement }>()

type Target = { button: HTMLButtonElement; frame: number; rect: Rect }
type Surface = {
  element: HTMLDivElement
  layer: PreviewLayer
  context: CanvasRenderingContext2D
  targets: Map<string, Target>
  anchor?: string
  touchMultiSelect?: boolean
}
/**
 * A hit target whose DOM is written after the planes are drawn: canvas text ops force a style
 * recalc, so the document has to stay clean while a paint walks the keys.
 */
type PendingTarget = { surface: Surface; target: Target; section: string; wireframe: boolean; selected: boolean; label: string }

/** Each source draws into regions of the same planes, in panel coordinates. */
export class PreviewPlanes {
  private readonly surfaces = new Map<PreviewLayer, Surface>()
  private readonly pendingSurfaces: Surface[] = []
  private readonly pendingTargets: PendingTarget[] = []
  private frame = 0
  private readonly preview: Preview
  private readonly name: string
  private readonly plane: (layer: PreviewLayer) => HTMLDivElement
  private readonly ready: () => void
  private readonly selected: () => PreviewLayerSelection | undefined
  private readonly onPick: (layer: PreviewLayer, sections: string[], panel: boolean) => void
  readonly sourceType: "candidate" | "keyboard" | "toolbar"
  foregroundCount = 1

  constructor(
    preview: Preview,
    name: string,
    plane: (layer: PreviewLayer) => HTMLDivElement,
    ready: () => void,
    selected: () => PreviewLayerSelection | undefined,
    onPick: (layer: PreviewLayer, sections: string[], panel: boolean) => void,
    sourceType: PreviewPlanes["sourceType"],
  ) {
    this.preview = preview
    this.name = name
    this.plane = plane
    this.ready = ready
    this.selected = selected
    this.onPick = onPick
    this.sourceType = sourceType
  }

  paintToolbar(paint: (context: CanvasRenderingContext2D) => void): void {
    const { context } = this.surface("foreground")
    this.clearCanvas(context)
    paint(context)
    this.flushDom()
  }

  paint(
    keys: PreviewItem[],
    paintPanel: ((context: CanvasRenderingContext2D) => void) | undefined,
    paintKey: (key: PreviewItem, plane: KeyPlane) => void,
    paintTop?: (context: CanvasRenderingContext2D) => void,
    scene?: NativeScene,
  ): void {
    this.frame++
    this.pendingSurfaces.length = 0
    this.pendingTargets.length = 0
    const keyboard = this.surface("keyboard")
    if (this.sourceType === "candidate") {
      this.clearCanvas(keyboard.context)
      paintPanel?.(keyboard.context)
      this.flushDom()
      return
    }
    const back = this.surface("background")
    const fore = this.surface("foreground")
    let foregroundCount = 1
    for (const { context } of this.surfaces.values()) this.clearCanvas(context)
    paintPanel?.(keyboard.context)
    const selected = this.selected()
    const selectionKeys: PreviewItem[] = []
    const panelRect = { x: 0, y: 0, width: this.preview.panelWidth, height: this.preview.surfaceHeight }
    this.target(keyboard, "", panelRect, !paintPanel, selected?.layer === "keyboard" && !selected.sections.length, previewLayerInfo("keyboard").label)
    for (const key of keys) {
      const area = this.visibleRect(this.preview.editRect(key))
      const picked = selected?.sections.includes(key.section)
      let hasBack = false
      let hasSelectedTarget = false
      const slots = new Set<number>()
      const label = key.show.trim() || key.center.trim()
      const target = (surface: Surface, wireframe: boolean) => {
        if (!key.editable || !area) return
        const active = Boolean(picked && selected?.layer === surface.layer)
        this.target(surface, key.section, area, wireframe, active, label)
        hasSelectedTarget ||= active
      }
      const foreground = (slot: number) => {
        slots.add(slot)
        foregroundCount = Math.max(foregroundCount, slot)
        return this.surface(foregroundLayer(slot - 1))
      }
      paintKey(key, (slot, rect, wireframe) => {
        const surface = slot ? foreground(slot) : back
        if (!slot) hasBack = true
        target(surface, Boolean(wireframe || rect && !this.visibleRect(rect)))
        return surface.context
      })
      key.foreStyles.forEach((style, index) => {
        if (style && style !== "0" && !slots.has(index + 1)) target(foreground(index + 1), true)
      })
      if (!hasBack) target(back, true)
      if (!slots.has(1)) target(fore, true)
      if (hasSelectedTarget) selectionKeys.push(key)
    }
    paintTop?.(fore.context)
    const context = selected && this.surfaces.get(selected.layer)?.context
    if (selected && context) {
      if (selected.layer === "keyboard" && !selected.sections.length && !selected.artwork && !this.preview.selectionFrames?.has("")) {
        drawSelectionOutline(this.preview, context, panelRect, "--guide-selected")
      }
      if (!selected.artwork) for (const key of selectionKeys) drawKeySelection(this.preview, context, key, scene)
    }
    this.flushDom()
    for (const [layer, surface] of this.surfaces) {
      if ((foregroundSlot(layer) ?? -1) >= foregroundCount) {
        this.removeSurface(surface)
        this.surfaces.delete(layer)
      } else this.finishTargets(surface)
    }
    if (this.foregroundCount !== foregroundCount) {
      this.foregroundCount = foregroundCount
      this.ready()
    }
  }

  position(box: DOMRect | undefined, scene: { left: number; top: number }): void {
    for (const { element } of this.surfaces.values()) {
      element.hidden = !box
      if (!box) continue
      Object.assign(element.style, {
        left: `${box.left - scene.left}px`, top: `${box.top - scene.top}px`,
        width: `${box.width}px`, height: `${box.height}px`,
      })
    }
  }

  clear(): void {
    for (const surface of this.surfaces.values()) this.removeSurface(surface)
    this.surfaces.clear()
    this.pendingSurfaces.length = 0
    this.pendingTargets.length = 0
    this.foregroundCount = 1
  }

  private removeSurface({ element, context }: Surface): void {
    context.canvas.width = context.canvas.height = 0
    element.remove()
  }

  private surface(layer: PreviewLayer): Surface {
    let surface = this.surfaces.get(layer)
    if (surface) return surface
    const element = document.createElement("div")
    element.className = "ui-exploded-preview-surface"
    element.dataset.previewSource = this.preview.canvas.id
    element.setAttribute("role", "listbox")
    element.setAttribute("aria-orientation", "horizontal")
    element.setAttribute("aria-multiselectable", "true")
    element.ariaLabel = `${previewLayerInfo(layer).label} · ${this.name}`
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d")!
    this.clearCanvas(context)
    canvas.setAttribute("aria-hidden", "true")
    element.append(canvas)
    const created: Surface = { element, layer, context, targets: new Map() }
    this.surfaces.set(layer, created)
    bindListboxKeys(element, (option, event) => {
      option.focus({ preventScroll: true })
      this.pick(created, option.dataset.section ?? "", event)
    })
    this.pendingSurfaces.push(created)
    return created
  }

  /** Attach everything a paint queued, once its canvases are drawn. */
  private flushDom(): void {
    for (const surface of this.pendingSurfaces.splice(0)) {
      const plane = this.plane(surface.layer)
      if (this.sourceType === "keyboard") plane.prepend(surface.element)
      else plane.append(surface.element)
      this.ready()
    }
    for (const { surface, target, section, wireframe, selected, label } of this.pendingTargets.splice(0)) {
      const { button } = target
      if (!button.isConnected) surface.element.append(button)
      button.ariaLabel = [label !== section && label, section].filter(Boolean).join(" · ")
      button.toggleAttribute("data-wireframe", wireframe)
      button.ariaSelected = String(selected)
    }
  }

  private clearCanvas(context: CanvasRenderingContext2D): void {
    const { width, height } = this.preview.canvas
    const size = constrainedCanvasSize(width, height, 1280, 960)
    setCanvasSize(context.canvas, size.width, size.height)
    context.resetTransform()
    context.clearRect(0, 0, size.width, size.height)
    context.setTransform(size.width / this.preview.panelWidth, 0, 0, size.height / this.preview.surfaceHeight, 0, 0)
    context.imageSmoothingQuality = "high"
  }

  private visibleRect(rect: Rect): Rect | undefined {
    const { panelWidth, surfaceHeight } = this.preview
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y)
    const width = Math.min(panelWidth, rect.x + rect.width) - x, height = Math.min(surfaceHeight, rect.y + rect.height) - y
    if (width > 0 && height > 0) return { x, y, width, height }
  }

  private target(surface: Surface, section: string, rect: Rect, wireframe: boolean, selected: boolean, label: string): void {
    let target = surface.targets.get(section)
    if (!target) {
      target = { button: this.createTarget(surface, section), rect, frame: 0 }
      surface.targets.set(section, target)
    }
    if (target.frame === this.frame) return
    target.frame = this.frame
    target.rect = rect
    this.pendingTargets.push({ surface, target, section, wireframe, selected, label })
  }

  private createTarget(surface: Surface, section: string): HTMLButtonElement {
    const button = document.createElement("button")
      button.type = "button"
      button.className = "ui-exploded-preview-key"
      button.setAttribute("role", "option")
      if (section) button.dataset.section = section
      else button.dataset.panel = ""
      let touchStart: PointerEvent | undefined
      let releasedAt: PointerEvent | undefined
      button.addEventListener("pointerdown", event => {
        touchStart = event.isPrimary && event.pointerType === "touch" ? event : undefined
        releasedAt = undefined
      })
      button.addEventListener("pointercancel", () => { touchStart = releasedAt = undefined })
      button.addEventListener("contextmenu", event => {
        if (touchStart && section) event.preventDefault()
      })
      button.addEventListener("pointerup", event => { releasedAt = event })
      button.addEventListener("click", event => {
        // Click coordinates can be rounded outside the hit area of a projected key.
        const pointer = releasedAt ?? event
        const touch = releasedAt?.pointerType === "touch"
        const longPress = touch && touchStart && isTouchLongPress(touchStart.pointerType, pointer.timeStamp - touchStart.timeStamp,
          Math.hypot(pointer.clientX - touchStart.clientX, pointer.clientY - touchStart.clientY))
        touchStart = releasedAt = undefined
        const activeLayer = this.preview.selectionLayer
        const touchMultiselect = Boolean(longPress || touch && activeLayer && this.surfaces.get(activeLayer)?.touchMultiSelect && this.selected()?.layer === activeLayer)
        const stack = button.closest("[data-exploded-preview='3d']")
        if (stack && event.detail && !isAdditiveSelection(event) && !touchMultiselect) {
          const { clientX: x, clientY: y } = pointer
          const previous = lastHit.get(stack)
          const hits = [...new Set(document.elementsFromPoint(x, y).map(element =>
            element.closest<HTMLButtonElement>(".ui-exploded-preview-key")).filter(hit => hit && stack.contains(hit)))]
          hits.sort((a, b) => Number(a?.hasAttribute("data-panel")) - Number(b?.hasAttribute("data-panel")))
          const index = previous && Math.hypot(previous.x - x, previous.y - y) < 4 ? hits.indexOf(previous.button) : -1
          const next = index < 0 ? button : hits[(index + 1) % hits.length] ?? button
          lastHit.set(stack, { x, y, button: next })
          if (next !== button) {
            next.focus({ preventScroll: true })
            next.click()
            return
          }
        }
        this.pick(surface, section, event, touchMultiselect, Boolean(longPress))
      })
    return button
  }

  private finishTargets(surface: Surface): void {
    const { panelWidth, surfaceHeight } = this.preview
    const coincident = new Map<string, Target[]>()
    for (const [section, target] of surface.targets) {
      if (target.frame !== this.frame) {
        target.button.remove()
        surface.targets.delete(section)
        continue
      }
      const { x, y, width, height } = target.rect
      const id = section ? `${x}:${y}:${width}:${height}` : "panel"
      const group = coincident.get(id)
      if (group) group.push(target)
      else coincident.set(id, [target])
    }
    // Independent S0 buttons can occupy exactly the same rectangle. Give each
    // a portion of that hit area without moving the skin artwork.
    for (const group of coincident.values()) group.forEach(({ button, rect }, index) => {
      const width = rect.width / group.length
      Object.assign(button.style, {
        left: `${(rect.x + index * width) / panelWidth * 100}%`, top: `${rect.y / surfaceHeight * 100}%`,
        width: `${width / panelWidth * 100}%`, height: `${rect.height / surfaceHeight * 100}%`,
      })
    })
    const targets = [...surface.targets.values()]
    const tabbable = targets.find(({ button }) => button === document.activeElement) ??
      targets.find(({ button }) => button.ariaSelected === "true") ?? targets[0]
    for (const target of targets) target.button.tabIndex = target === tabbable ? 0 : -1
  }

  private pick(surface: Surface, section: string, event: Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">,
    touchMultiselect = false, longPress = false): void {
    const { layer, anchor } = surface
    if (this.preview.pointerInteractionLocked || this.preview.planes !== this || surface.element.parentElement?.inert) return
    const activeLayer = this.preview.selectionLayer
    if (activeLayer && activeLayer !== layer && (isAdditiveSelection(event) || touchMultiselect)) return
    const current = this.selected()
    const existing = current?.layer === layer ? current.sections : []
    const ordered = event.shiftKey && existing.length && anchor ? [...surface.targets.keys()] : []
    const from = anchor ? ordered.indexOf(anchor) : -1
    const to = ordered.indexOf(section)
    const range = from >= 0 && to >= 0
    let sections = section ? [section] : []
    if (range) sections = ordered.slice(Math.min(from, to), Math.max(from, to) + 1)
    else if (section && (isAdditiveSelection(event) || touchMultiselect)) {
      if (!existing.includes(section)) sections = [...existing, section]
      else sections = longPress ? [...existing] : existing.filter(key => key !== section)
    }
    if (!range) surface.anchor = section || undefined
    surface.touchMultiSelect = touchMultiselect && sections.length > 0
    this.onPick(layer, sections, !section)
  }
}
