import { bindListboxKeys, element, emptyState } from "../dom-element"
import { releaseOnRemove } from "../dom-lifecycle"
import { retinaThumbnail } from "../atlas"
import { tilePreviewDestination, type TileRect } from "../tiles"
import { appState } from "./state"
import type { BdaTileUsage } from "./types"
import { imageResourceDetail, imageResourcePreview, imageResourcePreviewFrame, imageResourcePreviewNote, resourceDetail, resourceMeta, resourceName, soundResourceDetail, styleResourceDetail } from "./dom"
import { selectResourceImage } from "./resource-inspector"
import { bdaImageTiles, drawAtlas, populateTileInspector, resourceImageSlices } from "./tile-editing"
import { section } from "./property-rows"
import { currentBdaAppearance } from "./bda-documents"
import { openImageParameters } from "./source-panel"
import { palmTilePointer } from "../palm/palm-style-edit.ts"
import { SXI_SKIN_PATH } from "../palm/sxi-json.ts"

export function openResourceImageParameters(path: string, index: number, usage?: BdaTileUsage): void {
  if (appState.archive?.format === "bda") {
    const appearancePath = currentBdaAppearance()?.path
    if (usage && appearancePath) openImageParameters(appearancePath, ["imageStyles", String(usage.ref.key), usage.highlighted ? "highlightImage" : "normalImage"])
  } else if (appState.archive?.format === "sxi") {
    const pointer = palmTilePointer(path)
    if (pointer) openImageParameters(SXI_SKIN_PATH, pointer)
  } else {
    openImageParameters(path.replace(/\.png$/i, ".til"), `IMG${index}`)
  }
}

/** 单击只读预览；双击或 Enter 复用图集编辑器。 */
export function showImageBrowser(path: string): void {
  const count = appState.selectedResourceGalleryPaths.length
  resourceDetail.hidden = false
  imageResourceDetail.hidden = false
  styleResourceDetail.hidden = true
  soundResourceDetail.hidden = true
  imageResourcePreview.hidden = false
  imageResourcePreviewFrame.hidden = false
  imageResourcePreview.querySelector(".ui-empty")?.remove()
  delete imageResourcePreview.dataset.empty
  resourceName.textContent = count > 1 ? `已选 ${count}` : path.split("/").pop() ?? path
  resourceMeta.textContent = count > 1 ? "" : path
  const bytes = appState.archive?.getBytes(path)
  const bda = appState.archive?.format === "bda" ? bdaImageTiles(path) : undefined
  const slices = bda?.slices ?? resourceImageSlices(path)
  const host = imageResourcePreview.querySelector<HTMLElement>("#image-resource-slices")!
  host.replaceChildren()
  imageResourcePreviewFrame.replaceChildren()
  imageResourcePreviewNote.textContent = ""
  if (!bytes) { imageResourcePreviewFrame.append(emptyState("image-off")); return }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }))
  const image = Object.assign(element("img"), { alt: path.split("/").pop() ?? path })
  const current = () => image.isConnected && appState.archive?.getBytes(path) === bytes
  image.addEventListener("load", () => {
    if (!current()) return
    imageResourcePreviewNote.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${slices.length ? `${slices.length} 个切片` : "整张图片"}`
    if (!slices.length) return
    const parameters = Object.assign(element("button", "ui-button"), { type: "button", textContent: "编辑图片参数" })
    parameters.dataset.size = "sm"
    const canOpenParameters = count <= 1
    let selected = slices[0].index
    const usages = new Map(bda?.usages.map(usage => [usage.index, usage]))
    parameters.addEventListener("click", () => openResourceImageParameters(path, selected, usages.get(selected)))
    const list = element("div", "ui-resource-grid")
    list.setAttribute("role", "listbox")
    list.setAttribute("aria-label", "图片切片")
    const choose = (card: HTMLElement) => {
      selected = Number(card.dataset.sliceIndex)
      for (const option of list.querySelectorAll<HTMLElement>('[role="option"]')) {
        option.setAttribute("aria-selected", String(option === card))
        option.tabIndex = option === card ? 0 : -1
      }
      card.focus({ preventScroll: true })
    }
    // 保留所有键盘选项；只有视口附近的切片持有高分屏位图。
    const sources = new Map<HTMLCanvasElement, TileRect>()
    const visibility = new IntersectionObserver(entries => {
      if (!list.isConnected) return
      const active = current()
      for (const entry of entries) {
        const canvas = entry.target as HTMLCanvasElement
        if (!entry.isIntersecting || !active) {
          if (canvas.width) canvas.width = canvas.height = 0
        } else if (!canvas.width) {
          const source = sources.get(canvas)!
          retinaThumbnail(canvas, 128, 128)
          const dest = tilePreviewDestination(source[2], source[3], canvas.width)
          canvas.getContext("2d")?.drawImage(image, ...source, dest.x, dest.y, dest.width, dest.height)
        }
      }
    }, { rootMargin: "200px" })
    for (const slice of slices) {
      const card = element("div", "ui-image-card")
      card.setAttribute("role", "option")
      card.setAttribute("aria-selected", String(canOpenParameters && slice.index === selected))
      card.tabIndex = list.childElementCount ? -1 : 0
      card.dataset.sliceIndex = String(slice.index)
      const preview = element("span", "ui-image-card-preview ui-checker")
      const canvas = element("canvas")
      canvas.width = canvas.height = 0
      sources.set(canvas, slice.source)
      visibility.observe(canvas)
      preview.append(canvas, Object.assign(element("span", "ui-image-card-size"), { textContent: `${slice.source[2]} × ${slice.source[3]}` }))
      const caption = element("span", "ui-image-card-caption")
      caption.append(Object.assign(element("strong"), { textContent: usages.get(slice.index)?.label ?? `IMG${slice.index}` }))
      card.title = `${slice.source.join(", ")}`
      card.append(preview, caption)
      const open = () => {
        selectResourceImage(path)
        appState.selectedTileIndex = slice.index
        populateTileInspector()
        drawAtlas()
      }
      card.addEventListener("click", () => choose(card))
      card.addEventListener("dblclick", open)
      card.addEventListener("keydown", event => {
        if (event.key === "Enter") { event.preventDefault(); open() }
        if (event.key === " ") { event.preventDefault(); choose(card) }
      })
      list.append(card)
    }
    bindListboxKeys(list, choose)
    host.append(section("切片", [list], { count: String(slices.length), actions: canOpenParameters ? [parameters] : undefined }))
    releaseOnRemove(list, () => {
      visibility.disconnect()
      for (const canvas of sources.keys()) if (canvas.width) canvas.width = canvas.height = 0
    })
  })
  image.addEventListener("error", () => {
    if (current()) imageResourcePreviewFrame.replaceChildren(emptyState("image-off"))
  })
  image.src = url
  imageResourcePreviewFrame.append(image)
  releaseOnRemove(image, () => URL.revokeObjectURL(url))
}

export function clearImageBrowser(): void {
  imageResourcePreview.dataset.empty = "true"
  imageResourcePreview.hidden = false
  imageResourceDetail.hidden = false
  styleResourceDetail.hidden = true
  soundResourceDetail.hidden = true
  resourceDetail.hidden = !document.body.classList.contains("resource-workspace")
  resourceName.textContent = "图片"
  resourceMeta.textContent = ""
  imageResourcePreviewFrame.replaceChildren()
  imageResourcePreviewFrame.hidden = true
  imageResourcePreviewNote.textContent = ""
  imageResourcePreview.querySelector("#image-resource-slices")!.replaceChildren()
  if (!imageResourcePreview.querySelector(".ui-empty")) imageResourcePreview.prepend(emptyState("image"))
}
