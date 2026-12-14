import { bindListboxKeys, element, emptyState, iconButton } from "../dom-element.ts"
import { closeDialog } from "../motion.ts"
import { createDialog } from "../dialog.ts"
import { constrainedCanvasSize } from "../preview-draw.ts"
import { paintPreview } from "../preview-paint.ts"
import { foregroundLayer, foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { styleAddCard } from "../style-card.ts"
import { measurePreviewRegions } from "./canvas-interaction"
import { confirmDeletion } from "./ask"
import { openActionMenu } from "./context-menu"
import { canDeleteLayer, deleteLayer } from "./canvas-layer-delete"
import { orientation, theme } from "./dom"
import { isEditing } from "./edit-history"
import { requestEditMode } from "./mobile-layout"
import { appState } from "./state"
import { exportLayerPng, renderLayerStyles } from "./panel-layer-styles"

export type CanvasLayerScope = "overall" | PreviewLayer

export function openCanvasLayerPicker(trigger: HTMLButtonElement, scopes: readonly CanvasLayerScope[], current: CanvasLayerScope,
  pressed: boolean, nextSlot: number | undefined, apply: (scope: CanvasLayerScope, count?: number) => void): void {
  const { dialog, subtitleEl, body } = createDialog({
    title: "图层",
    subtitle: "",
    headingClass: "ui-dialog-title",
    variant: "canvas-layers",
    mobileSheet: true,
    footer: false,
  })
  const summary = subtitleEl!
  const strip = element("div", "ui-layer-strip")
  const list = element("div", "ui-listbox")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-orientation", "horizontal")
  list.ariaLabel = "选择图层"
  strip.append(list)
  body.append(strip)

  const label = (scope: CanvasLayerScope) => scope === "overall" ? "整体" : previewLayerInfo(scope).label
  const cards = new Map<CanvasLayerScope, { button: HTMLButtonElement; stage: HTMLElement }>()
  let selected = current
  let count: number | undefined
  function select(scope: CanvasLayerScope, focus = false): void {
    selected = scope
    summary.textContent = `共 ${cards.size} 个图层 · 当前「${label(scope)}」`
    for (const [name, { button }] of cards) {
      button.ariaSelected = String(name === scope)
      button.tabIndex = name === scope ? 0 : -1
      if (name === scope && focus) button.focus()
    }
  }
  const { archive, layoutPath } = appState
  const direction = orientation.value, appearance = theme.value
  const currentDocument = () => appState.archive === archive && appState.layoutPath === layoutPath &&
    orientation.value === direction && theme.value === appearance
  const confirm = () => { void closeDialog(dialog, "apply") }
  let pendingDelete: PreviewLayer | undefined
  let pendingReplace: PreviewLayer | undefined

  function openMenu(scope: CanvasLayerScope, button: HTMLButtonElement, x: number, y: number): void {
    const title = label(scope)
    const actions = [iconButton("download", "导出为 PNG…", () => exportLayerPng(title,
      () => dialog.open && currentDocument(), async () => {
        if (scope === "overall") return (await renderPickerLayers(pressed)).get(scope)!
        return (await renderLayerStyles(pressed, undefined, undefined, scope)).get(scope)!.canvas
      }))]
    if (scope !== "overall") {
      const replace = iconButton("image-down", "替换样式…", () => {
        if (!isEditing()) { requestEditMode(); return }
        pendingReplace = scope
        void closeDialog(dialog, "replace")
      })
      actions.push(replace)
      const remove = iconButton("trash-2", "删除图层…", async () => {
        if (!isEditing()) { requestEditMode(); return }
        if (!await confirmDeletion(`删除「${title}」？`) || !dialog.open || !currentDocument()) return
        pendingDelete = scope
        void closeDialog(dialog, "delete")
      })
      remove.disabled = !canDeleteLayer(scope)
      actions.push(remove)
    }
    openActionMenu(button, x, y, `${title}操作`, actions)
  }
  function addCard(scope: CanvasLayerScope): void {
    const button = element("button", "ui-style-card")
    button.type = "button"
    button.setAttribute("role", "option")
    const caption = element("span")
    caption.textContent = label(scope)
    const stage = element("span", "ui-layer-preview-stage")
    stage.setAttribute("aria-hidden", "true")
    button.append(caption, stage)
    button.addEventListener("click", () => { select(scope); confirm() })
    button.addEventListener("contextmenu", event => {
      event.preventDefault()
      openMenu(scope, button, event.clientX, event.clientY)
    })
    button.addEventListener("keydown", event => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
      event.preventDefault()
      const box = button.getBoundingClientRect()
      openMenu(scope, button, box.left, box.bottom)
    })
    cards.set(scope, { button, stage })
    list.append(button)
  }
  for (const scope of scopes) addCard(scope)
  if (nextSlot !== undefined) strip.append(styleAddCard(() => {
    count = nextSlot + 1
    selected = foregroundLayer(nextSlot)
    confirm()
  }, "新建图层"))
  select(current)
  bindListboxKeys(list, option => {
    for (const [scope, { button }] of cards) if (button === option) select(scope, true)
  })
  dialog.addEventListener("close", () => {
    trigger.ariaExpanded = "false"
    if (currentDocument()) {
      if (dialog.returnValue === "apply") apply(selected, count)
      if (dialog.returnValue === "delete" && pendingDelete) deleteLayer(pendingDelete)
      if (dialog.returnValue === "replace" && pendingReplace) {
        const scope = pendingReplace
        void import("./layout-image-dialog").then(({ openLayoutImageDialog, targetForPreviewLayer }) => {
          if (currentDocument()) openLayoutImageDialog({ ...targetForPreviewLayer(scope, pressed), trigger })
        })
        return
      }
    }
    trigger.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  trigger.ariaExpanded = "true"
  cards.get(current)?.button.focus({ preventScroll: true })
  cards.get(current)?.button.scrollIntoView({ block: "nearest", inline: "nearest" })

  void renderPickerLayers(pressed, 320).then(layers => {
    if (!dialog.open) return
    for (const [scope, canvas] of layers) cards.get(scope)?.stage.append(canvas)
  }).catch(() => {
    if (dialog.open) for (const { stage } of cards.values()) stage.append(emptyState("image-off"))
  })
}

async function renderPickerLayers(pressed: boolean, limit?: number) {
  const regions = measurePreviewRegions()
  const panel = regions.find(({ type }) => type === "keyboard")?.box
  const candidate = regions.find(({ type }) => type === "candidate")
  const toolbar = regions.find(({ type }) => type === "toolbar")
  const rendered = await renderLayerStyles(pressed, limit, limit)
  const layers = new Map<CanvasLayerScope, HTMLCanvasElement>()
  for (const [layer, { canvas }] of rendered) layers.set(layer, canvas)
  const keyboard = rendered.get("keyboard")!.canvas
  const boxes = regions.map(({ box }) => box)
  const left = boxes.length ? Math.min(...boxes.map(box => box.left)) : 0
  const top = boxes.length ? Math.min(...boxes.map(box => box.top)) : 0
  const width = boxes.length ? Math.max(...boxes.map(box => box.right)) - left : keyboard.width
  const height = boxes.length ? Math.max(...boxes.map(box => box.bottom)) - top : keyboard.height
  const scaleX = !limit && panel ? keyboard.width / panel.width : 1
  const scaleY = !limit && panel ? keyboard.height / panel.height : 1
  const size = constrainedCanvasSize(width * scaleX, height * scaleY, limit, limit)
  if (size.width * size.height > 16_000_000) throw new Error("图层尺寸过大，无法按原尺寸导出")
  const sx = size.width / width, sy = size.height / height
  const panelRect = panel ? [(panel.left - left) * sx, (panel.top - top) * sy, panel.width * sx, panel.height * sy] as const :
    [0, 0, size.width, size.height] as const
  const overall = Object.assign(element("canvas"), size)
  const context = overall.getContext("2d")!
  context.drawImage(keyboard, ...panelRect)
  async function paintRegion(context: CanvasRenderingContext2D, region: NonNullable<typeof candidate>) {
    const { source, box, type } = region
    context.save()
    context.translate((box.left - left) * sx, (box.top - top) * sy)
    context.scale(box.width * sx / source.panelWidth, box.height * sy / source.surfaceHeight)
    context.beginPath()
    context.rect(0, 0, source.panelWidth, source.surfaceHeight)
    context.clip()
    if (type === "toolbar") await paintPreview(source, { toolbar: context, pressed })
    else await paintPreview(source, () => context, { layer: "keyboard", pressed })
    context.restore()
  }
  if (candidate) {
    await paintRegion(context, candidate)
    const merged = Object.assign(element("canvas"), size)
    merged.getContext("2d")!.drawImage(overall, 0, 0)
    layers.set("keyboard", merged)
  }
  const slot = (layer: PreviewLayer) => foregroundSlot(layer) ?? -1
  for (const [layer, { canvas }] of [...rendered].sort(([a], [b]) => slot(a) - slot(b))) {
    if (layer !== "keyboard") context.drawImage(canvas, ...panelRect)
  }
  if (toolbar) {
    const foreground = Object.assign(element("canvas"), size)
    const foregroundContext = foreground.getContext("2d")!
    foregroundContext.drawImage(rendered.get("foreground")!.canvas, ...panelRect)
    const iconContext = Object.assign(element("canvas"), size).getContext("2d")!
    await paintRegion(iconContext, toolbar)
    context.drawImage(iconContext.canvas, 0, 0)
    foregroundContext.drawImage(iconContext.canvas, 0, 0)
    layers.set("foreground", foreground)
  }
  layers.set("overall", overall)
  return layers
}
