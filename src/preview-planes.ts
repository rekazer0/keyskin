import { bindListboxKeys } from "./dom-element.ts"
import { createIcon } from "./icons.ts"
import { bdaAnimationBindingsForKey } from "./preview-animation.ts"
import { constrainedCanvasSize, drawKeySelection, drawSelectionOutline, setCanvasSize } from "./preview-draw.ts"
import { isAdditiveSelection, isTouchLongPress, keyAnimationStyles, type PreviewItem, type Rect } from "./preview-items.ts"
import type { NativeScene } from "./native-scene.ts"
import type { Preview } from "./preview.ts"

export const previewLayers = {
  keyboard: { label: "键盘背景", icon: "keyboard" },
  background: { label: "按键背景", icon: "key-round" },
  foreground: { label: "前景", icon: "image" },
  sound: { label: "音效", icon: "volume-2" },
  animation: { label: "动画", icon: "clapperboard" },
} as const
export type PreviewLayer = keyof typeof previewLayers
export type KeyPlane = (slot: number, rect?: Rect, wireframe?: boolean) => CanvasRenderingContext2D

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

/** Each source draws into regions of the same planes, in panel coordinates. */
export class PreviewPlanes {
  private readonly surfaces = new Map<PreviewLayer, Surface>()
  private frame = 0

  constructor(
    private readonly preview: Preview,
    private readonly name: string,
    private readonly layers: Record<PreviewLayer, HTMLDivElement>,
    private readonly ready: () => void,
    private readonly sound: (key: PreviewItem) => string | undefined,
    private readonly selected: () => { layer: PreviewLayer; sections: readonly string[] } | undefined,
    private readonly onPick: (layer: PreviewLayer, sections: string[], panel: boolean) => void,
    private readonly sourceType: "candidate" | "toolbar" | "keyboard",
    readonly pressed: () => boolean,
  ) {}

  paint(
    keys: PreviewItem[],
    paintPanel: ((context: CanvasRenderingContext2D) => void) | undefined,
    paintKey: (key: PreviewItem, plane: KeyPlane) => void,
    paintTop?: (context: CanvasRenderingContext2D) => void,
    scene?: NativeScene,
  ): void {
    this.frame++
    const keyboard = this.surface("keyboard")
    const back = this.surface("background")
    const fore = this.surface("foreground")
    const soundLayer = this.surface("sound")
    const animationLayer = this.surface("animation")
    const { legacyAnimation, animation, panelAnimationStyle } = this.preview
    for (const { context } of this.surfaces.values()) this.clearCanvas(context)
    paintPanel?.(keyboard.context)
    const selected = this.selected()
    const selectionKeys: PreviewItem[] = []
    const panelRect = { x: 0, y: 0, width: this.preview.panelWidth, height: this.preview.surfaceHeight }
    if (this.sourceType === "keyboard") this.target(keyboard, "", panelRect, !paintPanel, selected?.layer === "keyboard" && !selected.sections.length, previewLayers.keyboard.label)
    for (const key of keys) {
      const area = this.visibleRect(this.preview.editRect(key))
      const picked = Boolean(selected?.sections.includes(key.section))
      const selectedOn = (surface: Surface) => picked && selected?.layer === surface.layer
      let hasBack = false
      let hasFore = false
      const label = key.show.trim() || key.center.trim()
      paintKey(key, (slot, rect, wireframe) => {
        const surface = slot ? fore : back
        if (key.editable && area) {
          const bounds = rect ? this.visibleRect(rect) : area
          this.target(surface, key.section, area, wireframe || !bounds, selectedOn(surface), label)
        }
        if (slot) hasFore = true
        else hasBack = true
        return surface.context
      })
      if (!key.editable || !area) continue
      if (!hasBack) this.target(back, key.section, area, true, selectedOn(back), label)
      if (!hasFore) this.target(fore, key.section, area, true, selectedOn(fore), label)
      const sound = this.sound(key)
      this.target(soundLayer, key.section, area, true, selectedOn(soundLayer), label, sound ? previewLayers.sound.icon : undefined, sound?.split("/").at(-1))
      const animated = keyAnimationStyles(key, panelAnimationStyle).some(style => legacyAnimation?.has(style)) ||
        bdaAnimationBindingsForKey(animation, key).length || scene?.effects?.pressDuration(key.section, 0)
      this.target(animationLayer, key.section, area, true, selectedOn(animationLayer), label, animated ? previewLayers.animation.icon : undefined)
      if (picked) selectionKeys.push(key)
    }
    paintTop?.(fore.context)
    if (selected) {
      const context = this.surfaces.get(selected.layer)!.context
      if (selected.layer === "keyboard" && !selected.sections.length) {
        const color = getComputedStyle(this.preview.canvas).getPropertyValue("--guide-selected").trim()
        drawSelectionOutline(context, panelRect, color)
      }
      for (const key of selectionKeys) drawKeySelection(this.preview, context, key, scene)
    }
    for (const surface of this.surfaces.values()) this.finishTargets(surface)
  }

  position(box: DOMRect, scene: { left: number; top: number }): void {
    for (const { element } of this.surfaces.values()) {
      element.hidden = !box.width || !box.height
      if (element.hidden) continue
      Object.assign(element.style, {
        left: `${box.left - scene.left}px`, top: `${box.top - scene.top}px`,
        width: `${box.width}px`, height: `${box.height}px`,
      })
    }
  }

  clear(): void {
    for (const { element, context } of this.surfaces.values()) {
      context.canvas.width = context.canvas.height = 0
      element.remove()
    }
    this.surfaces.clear()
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
    element.ariaLabel = `${previewLayers[layer].label} · ${this.name}`
    const canvas = document.createElement("canvas")
    canvas.setAttribute("aria-hidden", "true")
    element.append(canvas)
    const created: Surface = { element, layer, context: canvas.getContext("2d")!, targets: new Map() }
    this.surfaces.set(layer, created)
    this.layers[layer].append(element)
    bindListboxKeys(element, (option, event) => {
      option.focus({ preventScroll: true })
      this.pick(created, option.dataset.section ?? "", event)
    })
    this.ready()
    return created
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

  private target(surface: Surface, section: string, rect: Rect, wireframe: boolean, selected: boolean, label: string, icon?: string, detail?: string): void {
    let target = surface.targets.get(section)
    if (!target) {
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
        const touchMultiselect = Boolean(longPress || touch && surface.touchMultiSelect && this.selected()?.layer === surface.layer)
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
      surface.element.append(button)
      target = { button, rect, frame: 0 }
      surface.targets.set(section, target)
    }
    if (target.frame === this.frame) return
    target.frame = this.frame
    target.rect = rect
    const { button } = target
    button.ariaLabel = [label !== section && label, section, detail].filter(Boolean).join(" · ")
    if (button.firstElementChild?.getAttribute("data-pen-icon") !== icon) button.replaceChildren(...(icon ? [createIcon(icon)] : []))
    button.toggleAttribute("data-wireframe", wireframe)
    button.ariaSelected = String(selected)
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
    if (this.preview.pointerInteractionLocked || this.preview.planes !== this || this.layers[layer].inert) return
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
