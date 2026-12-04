import { ColorMode, readPsd, writePsdUint8Array } from "ag-psd"
import { iconButton } from "../dom-element.ts"
import type { LayoutImageTarget } from "../layout-image.ts"
import { paintPreview } from "../preview-paint.ts"
import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import { designPixelBudget, layoutRaster } from "../psd-design.ts"
import { isPsdFile } from "../psd-skin-import.ts"
import { encodePng, isPng } from "../ssf/ssf-png.ts"
import { writeToChosenFile } from "./archive-io"
import { candidateBackgroundPreview, preview, source } from "./canvas-interaction"
import { openActionMenu } from "./context-menu"
import { canvasWrap, documentName, orientation, previewExploded, theme } from "./dom"
import { isEditing } from "./edit-history"
import { pngImage, runFileOperation, showFileOperationProgress, showStatus } from "./file-operations"
import { replaceLayoutImage } from "./layout-image-replace"
import { requestEditMode } from "./mobile-layout"
import { appState } from "./state"

export const isLayerImagePath = (path: string): boolean => /\.(png|psd)$/i.test(path)

type LayerTarget = { plane: HTMLElement; layer: PreviewLayer; region?: HTMLElement }

export function previewLayerTarget(target: Element | null): LayerTarget | undefined {
  if (!canvasWrap.hasAttribute("data-exploded-preview") || previewExploded.inert || !target || !previewExploded.contains(target)) return
  const label = target.closest(".ui-exploded-preview-label")
  const plane = label ? document.getElementById(label.getAttribute("aria-controls") ?? "") :
    target.closest<HTMLElement>(".ui-exploded-preview-plane[data-layer]")
  if (plane && !plane.inert) return { plane, layer: plane.dataset.layer as PreviewLayer,
    region: target.closest<HTMLElement>(".ui-exploded-preview-surface") ?? undefined }
}

function material(target: LayerTarget) {
  const { layer, region } = target
  if (region && region.dataset.previewSource !== preview.canvas.id) {
    if (layer === "keyboard" && region.dataset.previewSource === candidateBackgroundPreview.canvas.id) {
      return { layer, preview: candidateBackgroundPreview, label: "候选栏背景", target: "candidate" as const }
    }
    return
  }
  return { layer, preview, label: previewLayerInfo(layer).label, target: layerImageTarget(layer, appState.previewLayerPressed) }
}

function layerImageTarget(layer: PreviewLayer, pressed: boolean): LayoutImageTarget {
  return layer === "keyboard" ? "panel" : foregroundSlot(layer) !== undefined ?
    (pressed ? "fore-highlight" : "fore-normal") : (pressed ? "key-highlight" : "key-normal")
}

export function highlightPreviewLayer(target?: LayerTarget): void {
  const destination = target && material(target)
  const marked = target && destination && isEditing() && appState.archive ?
    (destination.target === "candidate" ? target.region : target.plane) : undefined
  const previous = previewExploded.querySelector("[data-layer-drop]")
  if (previous !== marked) {
    previous?.removeAttribute("data-layer-drop")
    marked?.setAttribute("data-layer-drop", "")
  }
}

export function replacePreviewLayer(target: LayerTarget, name: string, read: () => Promise<Uint8Array>): void {
  const destination = material(target)
  if (!destination) { showStatus("此图层不支持替换图片"); return }
  const pressed = appState.previewLayerPressed
  replaceLayerImage(destination.layer, pressed, name, read,
    () => appState.previewLayerPressed === pressed && target.plane.isConnected && !previewExploded.inert && !target.plane.inert,
    destination.target)
}

export function replaceLayerImage(layer: PreviewLayer, pressed: boolean, name: string, read: () => Promise<Uint8Array>,
  isCurrent: () => boolean, target = layerImageTarget(layer, pressed)): void {
  const archive = appState.archive
  if (!isLayerImagePath(name) || !archive) {
    showStatus("此图层不支持替换图片")
    return
  }
  if (!isEditing()) { requestEditMode(); return }
  if (archive.format === "ssf" && pressed && layer === "keyboard") {
    showStatus("搜狗皮肤不支持单独替换按下状态的键盘或候选栏背景")
    return
  }
  source.commit()
  const { revision } = archive
  const { layoutPath } = appState
  const skinState = preview.skinState
  const appearance = theme.value, direction = orientation.value
  const check = () => {
    if (appState.archive !== archive || archive.revision !== revision || appState.layoutPath !== layoutPath ||
      theme.value !== appearance || orientation.value !== direction || preview.skinState !== skinState || !isCurrent() || !isEditing()) {
      throw new Error("当前图层已改变，请重新拖入素材")
    }
  }
  void runFileOperation("替换图层素材", async () => {
    try {
      let bytes = await read()
      if (/\.psd$/i.test(name)) bytes = flattenLayerPsd(bytes)
      else if (!isPng(bytes)) throw new Error("请选择有效的 PNG 图片")
      const image = await pngImage(bytes)
      const { width, height } = image
      image.close()
      check()
      await replaceLayoutImage({ target, bytes, width, height, sections: [], layer: { check, pressed, foregroundSlot: foregroundSlot(layer) } })
      return true
    } catch (error) {
      showFileOperationProgress()
      throw error
    }
  })
}

export function flattenLayerPsd(bytes: Uint8Array): Uint8Array {
  if (!isPsdFile(bytes) || bytes.length < 26 || bytes.length > 200_000_000) throw new Error("PSD 文件无效或过大")
  const header = new DataView(bytes.buffer, bytes.byteOffset, 26)
  if (header.getUint16(4) !== 1 || header.getUint16(22) !== 8 || header.getUint16(24) !== ColorMode.RGB) {
    throw new Error("请选择 8 位 RGB 的 PSD 文件")
  }
  designPixelBudget()(header.getUint32(14) * header.getUint32(18))
  const { imageData } = readPsd(bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 224_000_000 })
  if (!imageData || imageData.data.BYTES_PER_ELEMENT !== 1) throw new Error("PSD 缺少合成图像，请启用兼容性后重新保存")
  return encodePng({ width: imageData.width, height: imageData.height, data: new Uint8Array(imageData.data) })
}

export function wirePreviewLayerFiles(): void {
  const openMenu = (anchor: HTMLElement, x: number, y: number, target = previewLayerTarget(anchor)) => {
    const destination = target && material(target)
    if (!destination || !appState.archive) return
    const actions = (["PNG", "PSD"] as const).map(format => iconButton("download", `导出为 ${format}…`, () => {
      void runFileOperation("导出", async () => {
        showFileOperationProgress()
        const source = destination.preview
        const width = Math.round(source.panelWidth), height = Math.round(source.surfaceHeight)
        const raster = layoutRaster(destination.label, width, height, designPixelBudget())
        let bytes: Uint8Array
        try {
          await paintPreview(source, raster.surface(destination.label, 0, height), { layer: destination.layer, pressed: appState.previewLayerPressed })
          const { image, layers } = raster.finish()
          bytes = format === "PSD" ? writePsdUint8Array({ width, height, imageData: image, children: layers }, { noBackground: true }) :
            encodePng({ width, height, data: new Uint8Array(image.data) })
        } finally { raster.dispose() }
        const name = documentName.textContent?.trim().replace(/\.[^.]+$/, "") || "皮肤"
        return Boolean(await writeToChosenFile(`${name}-${destination.label}.${format.toLowerCase()}`, bytes, `${format} 图像`))
      })
    }))
    const replace = iconButton("upload", "替换素材…", () => {
      if (!isEditing()) { requestEditMode(); return }
      const archive = appState.archive, path = appState.layoutPath, pressed = appState.previewLayerPressed
      const appearance = theme.value, direction = orientation.value, skinState = preview.skinState
      const input = document.createElement("input")
      input.type = "file"
      input.accept = ".png,.psd"
      input.hidden = true
      document.body.append(input)
      input.addEventListener("cancel", () => input.remove(), { once: true })
      input.addEventListener("change", () => {
        const file = input.files?.[0]
        input.remove()
        if (file && target && archive === appState.archive && path === appState.layoutPath && pressed === appState.previewLayerPressed &&
          theme.value === appearance && orientation.value === direction && preview.skinState === skinState && previewLayerTarget(anchor)) {
          replacePreviewLayer(target, file.name, async () => new Uint8Array(await file.arrayBuffer()))
        }
      }, { once: true })
      input.click()
    })
    openActionMenu(anchor, x, y, `${destination.label}操作`, [...actions, replace])
  }
  previewExploded.addEventListener("contextmenu", event => {
    const target = event.target as HTMLElement
    // macOS dispatches a context menu when the Ctrl-drag starts.
    if (canvasWrap.dataset.explodedPreview === "3d" && event.ctrlKey && event.button === 0 &&
      !target.closest(".ui-exploded-preview-label")) {
      event.preventDefault()
      return
    }
    const hit = previewLayerTarget(target)
    if (!hit) return
    event.preventDefault()
    const anchor = target.closest<HTMLElement>("button") ?? previewExploded.querySelector<HTMLElement>(`[aria-controls="${hit.plane.id}"]`)
    if (anchor) openMenu(anchor, event.clientX, event.clientY, hit)
  })
  previewExploded.addEventListener("keydown", event => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
    const anchor = event.target as HTMLElement
    if (!previewLayerTarget(anchor)) return
    event.preventDefault()
    const box = anchor.getBoundingClientRect()
    openMenu(anchor, box.left, box.bottom)
  })
}
