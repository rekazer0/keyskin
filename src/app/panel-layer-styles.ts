import { element, emptyState } from "../dom-element.ts"
import { createIcon } from "../icons.ts"
import { constrainedCanvasSize } from "../preview-draw.ts"
import { paintPreview } from "../preview-paint.ts"
import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { writeToChosenFile } from "./archive-io"
import { bindDialog } from "./ask"
import { preview } from "./canvas-interaction"
import { canvasWrap, documentName, quickInspector } from "./dom"
import { isEditing } from "./edit-history"
import { runFileOperation, showFileOperationProgress } from "./file-operations"
import { requestEditMode } from "./mobile-layout"
import { isLayerImagePath, replaceLayerImage } from "./preview-layer-files"
import { section } from "./property-rows"
import { appState } from "./state"

export async function renderLayerStyles(pressed: boolean, maxWidth?: number, maxHeight?: number, only?: PreviewLayer) {
  const panel = preview.logicalSize()
  const { width, height } = constrainedCanvasSize(panel.width, panel.height, maxWidth, maxHeight)
  const layers = new Map<PreviewLayer, CanvasRenderingContext2D>()
  const scratch = only ? element("canvas").getContext("2d")! : undefined
  if (scratch) scratch.canvas.width = scratch.canvas.height = 1
  const layer = (name: PreviewLayer) => {
    if (only && name !== only) return scratch!
    const existing = layers.get(name)
    if (existing) return existing
    const canvas = element("canvas", "ui-checker")
    canvas.width = width
    canvas.height = height
    canvas.setAttribute("aria-hidden", "true")
    const context = canvas.getContext("2d")!
    context.scale(width / panel.width, height / panel.height)
    layers.set(name, context)
    return context
  }
  if (only) layer(only)
  await paintPreview(preview, { pressed, layer })
  return layers
}

export function exportLayerPng(title: string, current: () => boolean, render: () => Promise<HTMLCanvasElement>): void {
  if (!current()) return
  const name = documentName.textContent?.trim().replace(/\.[^.]+$/, "") || "皮肤"
  void runFileOperation("导出", async () => {
    showFileOperationProgress()
    const panel = preview.logicalSize()
    if (panel.width * panel.height > 16_000_000) throw new Error("图层尺寸过大，无法按原尺寸导出")
    const canvas = await render()
    try {
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        image => image ? resolve(image) : reject(new Error("无法生成图层图片")), "image/png"))
      const bytes = new Uint8Array(await blob.arrayBuffer())
      return current() && Boolean(await writeToChosenFile(`${name}-${title}.png`, bytes, "PNG 图像"))
    } finally { canvas.width = 0 }
  })
}

function openLayerPreview(layer: PreviewLayer, pressed: boolean, trigger: HTMLButtonElement): void {
  const { archive, layoutPath } = appState
  const title = trigger.ariaLabel!
  const dialog = element("dialog", "ui-dialog")
  dialog.dataset.size = "lg"
  dialog.dataset.variant = "layer-preview"
  dialog.ariaLabel = title
  const form = element("form")
  const header = element("header", "ui-dialog-header")
  const heading = element("div", "ui-dialog-title")
  heading.append(Object.assign(element("h2"), { textContent: title }))
  header.append(heading)
  const body = element("div", "ui-dialog-body")
  const stage = element("div", "ui-layer-preview-stage ui-checker")
  body.append(stage)
  const footer = element("footer", "ui-dialog-footer")
  const status = element("span", "ui-dialog-status")
  status.setAttribute("role", "status")
  status.textContent = "拖入 PNG 或 PSD 替换素材"
  const file = element("input")
  file.type = "file"
  file.accept = ".png,.psd"
  file.hidden = true
  const current = () => dialog.open && appState.archive === archive && appState.layoutPath === layoutPath
  const replace = (image?: File) => {
    if (!image || !current()) return
    if (!isLayerImagePath(image.name)) { status.textContent = "请选择 PNG 或 PSD"; return }
    status.textContent = "拖入 PNG 或 PSD 替换素材"
    replaceLayerImage(layer, pressed, image.name, async () => new Uint8Array(await image.arrayBuffer()), current)
  }
  const replaceButton = Object.assign(element("button", "ui-button"), { type: "button" })
  replaceButton.append(createIcon("upload", 14), "替换素材…")
  replaceButton.addEventListener("click", () => { if (isEditing()) file.click(); else requestEditMode() })
  file.addEventListener("change", () => { replace(file.files?.[0]); file.value = "" })
  stage.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    stage.setAttribute("data-layer-drop", "")
  })
  stage.addEventListener("dragleave", event => {
    if (!(event.relatedTarget instanceof Node) || !stage.contains(event.relatedTarget)) stage.removeAttribute("data-layer-drop")
  })
  stage.addEventListener("drop", event => {
    event.preventDefault()
    event.stopPropagation()
    stage.removeAttribute("data-layer-drop")
    replace(event.dataTransfer?.files[0])
  })
  const download = Object.assign(element("button", "ui-button"), { type: "button", disabled: true })
  download.dataset.variant = "primary"
  download.append(createIcon("download", 14), "下载 PNG…")
  download.addEventListener("click", () => exportLayerPng(title, current,
    async () => (await renderLayerStyles(pressed, undefined, undefined, layer)).get(layer)!.canvas))
  footer.append(status, file, replaceButton, download)
  form.append(header, body, footer)
  dialog.append(form)
  bindDialog(dialog)
  let revision = 0
  const draw = async () => {
    const frame = ++revision
    try {
      const canvas = (await renderLayerStyles(pressed, 1280, 960, layer)).get(layer)?.canvas
      if (!current() || frame !== revision) return
      stage.replaceChildren(canvas ?? emptyState("image-off", "无法预览图层"))
      download.disabled = !canvas
    } catch {
      if (current() && frame === revision) {
        stage.replaceChildren(emptyState("image-off", "无法预览图层"))
        download.disabled = true
      }
    }
  }
  dialog.addEventListener("close", () => {
    canvasWrap.removeEventListener("canvas-layer-refresh", draw)
    dialog.remove()
    document.getElementById(trigger.id)?.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  canvasWrap.addEventListener("canvas-layer-refresh", draw)
  void draw()
}

function createGroup(): HTMLElement {
  const grid = element("div", "ui-layer-preview-grid")
  const group = section("图层样式", [grid])
  group.id = "panel-layer-styles"
  let visible = false
  let { archive, layoutPath } = appState
  let revision = 0
  let rendered = -1

  async function draw(): Promise<void> {
    if (!visible || group.hidden || rendered === revision) return
    const frame = rendered = revision
    try {
      const only = group.dataset.previewLayer as PreviewLayer | undefined
      const [normal, pressed] = await Promise.all([
        renderLayerStyles(false, 640, 480, only),
        only === "keyboard" ? new Map<PreviewLayer, CanvasRenderingContext2D>() : renderLayerStyles(true, 640, 480, only),
      ])
      if (frame !== revision) return
      const layers = [...new Set([...normal.keys(), ...pressed.keys()])]
        .sort((a, b) => (foregroundSlot(a) ?? -1) - (foregroundSlot(b) ?? -1))
      const rows = layers.map(layer => {
        const row = element("div", "ui-layer-preview-row")
        const { label, icon } = previewLayerInfo(layer)
        const caption = element("span")
        caption.append(createIcon(icon, 14), label)
        row.append(caption)
        const size = (normal.get(layer) ?? pressed.get(layer))!.canvas
        for (const [highlighted, state, surfaces] of [[false, "正常", normal], [true, "按下", pressed]] as const) {
          if (highlighted && layer === "keyboard") break
          const button = element("button", "ui-button")
          button.type = "button"
          button.id = `panel-layer-preview-${layer}-${highlighted ? "pressed" : "normal"}`
          button.dataset.variant = "quiet"
          button.ariaLabel = layer === "keyboard" ? label : `${label} · ${state}`
          button.setAttribute("aria-haspopup", "dialog")
          if (layer !== "keyboard") button.append(state)
          button.append(surfaces.get(layer)?.canvas ?? size.cloneNode())
          button.addEventListener("click", () => openLayerPreview(layer, highlighted, button))
          row.append(button)
        }
        return row
      })
      const focused = grid.contains(document.activeElement) ? document.activeElement?.id : undefined
      grid.replaceChildren(...rows)
      if (focused) document.getElementById(focused)?.focus({ preventScroll: true })
    } catch {
      if (frame === revision) grid.replaceChildren(emptyState("image-off", "无法预览图层"))
    }
  }

  function refresh(): void {
    if (archive !== appState.archive || layoutPath !== appState.layoutPath) {
      ({ archive, layoutPath } = appState)
      grid.replaceChildren()
    }
    revision++
    void draw()
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    void draw()
  })
  observer.observe(group)
  canvasWrap.addEventListener("canvas-layer-refresh", refresh)
  group.addEventListener("canvas-layer-refresh", () => {
    grid.replaceChildren()
    refresh()
  })
  quickInspector.append(group)
  return group
}

export function syncPanelLayerStyles(available: boolean, layer?: PreviewLayer): void {
  const group = quickInspector.querySelector<HTMLElement>("#panel-layer-styles") ?? (available ? createGroup() : undefined)
  if (!group) return
  group.hidden = !available
  if (group.dataset.previewLayer === layer) return
  if (layer) group.dataset.previewLayer = layer
  else delete group.dataset.previewLayer
  group.dispatchEvent(new Event("canvas-layer-refresh"))
}
