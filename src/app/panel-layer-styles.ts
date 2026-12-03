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

async function renderStyles(pressed: boolean, maxWidth?: number, maxHeight?: number, only?: PreviewLayer) {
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

function openLayerPreview(layer: PreviewLayer, pressed: boolean, group: HTMLElement): void {
  const { archive, layoutPath } = appState
  const label = previewLayerInfo(layer).label
  const title = layer === "keyboard" ? label : `${label} · ${pressed ? "按下" : "正常"}`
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
  download.addEventListener("click", () => {
    if (!current()) return
    const name = documentName.textContent?.trim().replace(/\.[^.]+$/, "") || "皮肤"
    void runFileOperation("导出", async () => {
      showFileOperationProgress()
      const panel = preview.logicalSize()
      if (panel.width * panel.height > 16_000_000) throw new Error("图层尺寸过大，无法按原尺寸下载")
      const { canvas } = (await renderStyles(pressed, undefined, undefined, layer)).get(layer)!
      try {
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          image => image ? resolve(image) : reject(new Error("无法生成图层图片")), "image/png"))
        if (!current()) return false
        return Boolean(await writeToChosenFile(`${name}-${title}.png`, new Uint8Array(await blob.arrayBuffer()), "PNG 图像"))
      } finally { canvas.width = 0 }
    })
  })
  footer.append(status, file, replaceButton, download)
  form.append(header, body, footer)
  dialog.append(form)
  bindDialog(dialog)
  let revision = 0
  const draw = async () => {
    const frame = ++revision
    try {
      const canvas = (await renderStyles(pressed, 1280, 960, layer)).get(layer)?.canvas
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
    group.querySelector<HTMLButtonElement>(`[data-layer="${layer}"]`)?.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  canvasWrap.addEventListener("canvas-layer-refresh", draw)
  void draw()
}

function createGroup(): HTMLElement {
  const grid = element("div", "ui-layer-preview-grid")
  const states = element("span", "ui-segmented")
  states.dataset.size = "sm"
  states.setAttribute("role", "group")
  states.ariaLabel = "图层状态"
  const group = section("图层样式", [grid], { actions: [states] })
  group.id = "panel-layer-styles"
  let visible = false
  let { archive, layoutPath } = appState
  let pressed = false
  let revision = 0
  let rendered = -1

  async function draw(): Promise<void> {
    if (!visible || group.hidden || rendered === revision) return
    const frame = rendered = revision
    const state = pressed
    try {
      const layers = await renderStyles(state, 640, 480)
      if (frame !== revision) return
      const buttons = [...layers].sort(([a], [b]) => (foregroundSlot(a) ?? -1) - (foregroundSlot(b) ?? -1))
        .map(([name, { canvas }]) => {
          const button = element("button", "ui-button")
          button.type = "button"
          button.dataset.layer = name
          button.dataset.variant = "quiet"
          button.setAttribute("aria-haspopup", "dialog")
          const caption = element("span")
          const { label, icon } = previewLayerInfo(name)
          caption.append(createIcon(icon, 14), label)
          button.append(caption, canvas)
          button.addEventListener("click", () => openLayerPreview(name, state, group))
          return button
        })
      const focused = grid.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.layer : undefined
      grid.replaceChildren(...buttons)
      if (focused) buttons.find(button => button.dataset.layer === focused)?.focus({ preventScroll: true })
    } catch {
      if (frame === revision) grid.replaceChildren(emptyState("image-off", "无法预览图层"))
    }
  }

  const stateButtons = ["正常", "按下"].map((label, index) => {
    const button = Object.assign(element("button"), { type: "button", textContent: label, ariaPressed: String(!index) })
    button.addEventListener("click", () => {
      if (!setPressed(Boolean(index))) return
      refresh()
    })
    return button
  })
  states.append(...stateButtons)
  function setPressed(next: boolean): boolean {
    if (pressed === next) return false
    pressed = next
    stateButtons.forEach((button, index) => { button.ariaPressed = String(Boolean(index) === next) })
    grid.replaceChildren()
    return true
  }
  function refresh(): void {
    if (archive !== appState.archive || layoutPath !== appState.layoutPath) {
      ({ archive, layoutPath } = appState)
      setPressed(false)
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
  quickInspector.append(group)
  return group
}

export function syncPanelLayerStyles(available: boolean): void {
  const group = quickInspector.querySelector<HTMLElement>("#panel-layer-styles") ?? (available ? createGroup() : undefined)
  if (group) group.hidden = !available
}
