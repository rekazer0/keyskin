import "./webview-compat"
import { bindScrollbarActivity } from "./motion"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { LogicalSize } from "@tauri-apps/api/dpi"
import { bindSlicePickerZoom, drawSlicePicker, MAX_SLICE_ZOOM, MIN_SLICE_ZOOM, pickableSlices, slicePickerLabel } from "./slice-picker-canvas.ts"
import { tileSliceAt, type TileSlice } from "./tiles.ts"
import { drawVisualPreview, retinaThumbnail, type Visual } from "./atlas.ts"
import { hydrateIcons } from "./icons.ts"
import { nativePickerWindow, pickerEmitter, pickerListener } from "./picker-channel.ts"
import { imageResourceCard, soundStyleSample, styleAddCard, styleCard, styleCategory, styleFilterButtons, styleMatches, styleTypeOptions, styleUsageOptions, textStyleSample } from "./style-card"
import { animationPlayer } from "./animation-player"
import { emptyClip, iniPreviewClip } from "./animation-preview-model"
import type { SceneLayer, SceneLayers } from "./native-scene"
import type { Rect } from "./preview-items"
import { IniDocument } from "./ini"
import type { TextVisual, VisualResolver } from "./atlas"
import { bindListActionKeys, bindListboxKeys, emptyState, hydrateShortcuts, listToolbar, searchField } from "./dom-element"
import type { NativeImagePickerPayload } from "./app/types"

type ResourcePayload = { path: string; dataURL: string }[]

// 位图不能跨窗口传，图片以 bitmaps 里的 data URL 传过来，由 imageKey 引用。
export type StyleLibraryVisual = Omit<Visual, "image"> & { imageKey?: string }
type LibrarySceneLayer = Exclude<SceneLayer, { kind: "image" }> | { kind: "image"; rect: Rect; visual: StyleLibraryVisual }
export type SsfLibraryAnimation = {
  text: string
  skin: string
  keys: string
  sogouWidth: number
  screenWidth: number
  board: { width: number; height: number }
  field?: string
  key?: { section: string; rect: Rect; layers: { back: LibrarySceneLayer[]; fore: LibrarySceneLayer[]; groups?: number[] }[] }
  images: Record<string, StyleLibraryVisual>
}
export type StyleLibraryPayload = {
  recentStyles?: string[]
  rawLabels?: boolean
  ssfAnimation?: SsfLibraryAnimation
  session?: string
  sliceBack: boolean
  editable: boolean
  canAdd: boolean
  animationOnly?: boolean
  initialImages?: boolean
  imageSelection?: boolean
  soundOnly: boolean
  foreground: boolean
  kind: string
  currentID: string
  imagesCompatible: boolean
  applyToStyle?: boolean
  replaceReferences?: boolean
  bitmaps: Record<string, string>
  bds?: boolean
  animationText: string
  animationFiles: Record<string, number[]>
  particleVisuals: Record<string, StyleLibraryVisual | null>
  styles: {
    styleID: string
    label: string
    info?: string
    kind: string
    categories: string[]
    compatible: boolean
    imagePaths: string[]
    visuals: Array<StyleLibraryVisual | null>
    animationSections?: string[]
    summary?: string
    textVisuals?: Array<TextVisual | undefined>
    sound?: string
    soundPlayable?: boolean
  }[]
  images: { path: string; categories: string[] }[]
  sounds: { styleID: string; label?: string; filename: string; playable: boolean }[]
}

export type StyleLibraryPreview = {
  session: string
  styleID: string
  visuals: Array<StyleLibraryVisual | null>
  animationText?: string
  animationFiles?: Record<string, number[]>
  animationSections?: string[]
  particleVisuals: Record<string, StyleLibraryVisual | null>
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
hydrateIcons()
hydrateShortcuts()
bindScrollbarActivity(document)
// 取色器窗口跟随系统深浅色，与主窗口一样通过 data-app-theme 切换 token。
const systemDark = matchMedia("(prefers-color-scheme: dark)")
const syncTheme = () => { document.documentElement.dataset.appTheme = systemDark.matches ? "dark" : "light" }
syncTheme()
systemDark.addEventListener("change", syncTheme)
const syncChecker = () => document.documentElement.toggleAttribute("data-soft-checker", localStorage.getItem("canvas-background") === "checkerboard-soft")
syncChecker()
window.addEventListener("storage", (event) => { if (!event.key || event.key === "canvas-background") syncChecker() })
const title = $("#picker-title")
const styleName = $("#picker-style")
const count = $("#picker-count")
const back = $("#picker-back") as HTMLButtonElement
const search = $("#resource-search") as HTMLInputElement
const searchBox = searchField({ label: "搜索", input: search, onInput: () => { if (view === "styles" || view === "resources") renderLibrary() } })
const imageView = $("#image-picker-view")
const canvas = $("#picker-canvas") as HTMLCanvasElement
const stage = $(".picker-canvas-stage")
const sliceSelect = $<HTMLSelectElement>("#picker-slice")
const sliceApply = $<HTMLButtonElement>("#picker-apply")
const sliceApplyNewStyle = $<HTMLButtonElement>("#picker-apply-new-style")
const sliceActions = $(".picker-slice-actions")
const libraryView = $("#style-library-view")
const libraryGrid = $("#style-library-grid")
const libraryScroll = $("#style-library-scroll")
const libraryEmpty = $("#style-library-empty")
const libraryKinds = $("#style-library-kinds")
const libraryFilters = $("#style-library-filters")
const libraryModes = $("#style-library-modes")
const libraryPreview = $("#style-library-preview")
const libraryPreviewImage = $("#style-library-preview-image")
const libraryApply = $("#style-library-apply") as HTMLButtonElement
const libraryApplyToStyle = $("#style-library-apply-to-style") as HTMLButtonElement
const libraryReplaceAll = $("#style-library-replace-all") as HTMLButtonElement
const libraryImport = $("#style-library-import") as HTMLButtonElement
const libraryNew = $("#style-library-new") as HTMLButtonElement
const libraryImportInput = $("#style-library-import-input") as HTMLInputElement
// 新建在网格末尾的虚线卡；工具条只放复制（⌘D 同）。
const libraryToolbar = listToolbar({ duplicate: { label: "复制样式", run: () => { if (librarySelected?.styleID) emitLibrary("style-library-duplicate", librarySelected) } } })
const libraryDuplicate = libraryToolbar.querySelector("button")!
$(".style-library-bar").append(libraryToolbar)
bindListActionKeys(libraryGrid, libraryToolbar)
const emitMain = pickerEmitter("main", () => parent)
const onMain = pickerListener(() => parent)

let imagePayload: NativeImagePickerPayload | undefined
let image: HTMLImageElement | undefined
let fit = 0
let zoom = 1
let resources: ResourcePayload = []
let resourcesLoaded = false
let view: "empty" | "image" | "resources" | "styles" = "empty"
let library: StyleLibraryPayload | undefined
let libraryMode: "styles" | "images" = "styles"
let libraryKind = "all"
let libraryFilter = "all"
let librarySelected: { styleID?: string; imagePath?: string } | undefined
const libraryBitmaps = new Map<string, Promise<ImageBitmap | undefined>>()
let libraryAnimations: IniDocument | undefined
// 几千张卡片全插进文档时，WebKit 打开和滚动都要重排、逐张算可见性；网格只放可见的几行，上下用 padding 占位。
const LIBRARY_BUFFER = 800
let libraryItems: LibraryCard[] = []
let libraryStart = 0
let libraryColumns = 0
let libraryPitch = 0
let libraryFrame = 0
const previewRequests = new Map<string, { promise: Promise<void>; done(): void }>()
const imageRequests = new Map<string, { promise: Promise<string | undefined>; done(src?: string): void }>()

async function loadLibraryStyle(style: StyleLibraryPayload["styles"][number]): Promise<void> {
  if (!library?.session) return
  let request = previewRequests.get(style.styleID)
  if (!request) {
    let done!: () => void
    const promise = new Promise<void>(resolve => { done = resolve })
    request = { promise, done }
    previewRequests.set(style.styleID, request)
    void emitMain("style-library-preview-request", { session: library.session, styleID: style.styleID })
  }
  await request.promise
}

function libraryImageURL(key: string): Promise<string | undefined> {
  if (library?.bitmaps[key]) return Promise.resolve(library.bitmaps[key])
  if (!library?.session) return Promise.resolve(undefined)
  let request = imageRequests.get(key)
  if (!request) {
    let done!: (src?: string) => void
    const promise = new Promise<string | undefined>(resolve => { done = resolve })
    request = { promise, done }
    imageRequests.set(key, request)
    void emitMain("style-library-image-request", { session: library.session, key })
  }
  return request.promise
}

/** 换视图时清空搜索（同步清除按钮）。 */
function clearSearch(): void {
  if (!search.value) return
  search.value = ""
  search.dispatchEvent(new Event("input"))
}

function setWindowTitle(text: string): void {
  if (nativePickerWindow) void getCurrentWindow().setTitle(text)
}

// 窗口高度不固定：测量页面内容高度后调整窗口高度，跟随图片大小变动（宽度保持不变）
async function fitWindowHeight(): Promise<void> {
  if (!nativePickerWindow) return
  const payload = imagePayload
  const appWindow = getCurrentWindow()
  const [inner, outer] = await Promise.all([appWindow.innerSize(), appWindow.outerSize()])
  if (view !== "image" || payload !== imagePayload) return
  const scaleFactor = inner.height / window.innerHeight
  const chrome = (outer.height - inner.height) / scaleFactor
  // documentElement.scrollHeight 不小于视口高度，窗口只会变大不会缩小，所以量 body
  // 画布区域铺满窗口并内部滚动，按画布本身（加内边距）算内容高度
  const padding = parseFloat(getComputedStyle(stage).paddingTop) * 2
  const content = $(".picker-toolbar").offsetHeight + Math.max(300, canvas.offsetHeight + padding) + sliceActions.offsetHeight
  void appWindow.setSize(new LogicalSize(outer.width / scaleFactor, Math.ceil(content + chrome)))
}

function fitSliceImage(): void {
  if (fit || view !== "image" || !image?.naturalWidth) return
  const padding = parseFloat(getComputedStyle(stage).paddingTop) * 2
  const height = nativePickerWindow ? 760 - $(".picker-toolbar").offsetHeight - sliceActions.offsetHeight : stage.clientHeight
  fit = Math.min(Math.max(1, stage.clientWidth - padding) / image.naturalWidth, Math.max(1, height - padding) / image.naturalHeight)
  drawImage()
  void fitWindowHeight()
}

function drawImage(): void {
  if (!fit || !image?.naturalWidth || !imagePayload) return
  drawSlicePicker(canvas, image, pickableSlices(imagePayload.slices, image), imagePayload.selectedIndex, fit * zoom)
}

function selectSlice(index: number | undefined): void {
  if (!imagePayload) return
  imagePayload.selectedIndex = index
  sliceSelect.value = index === undefined ? "" : String(index)
  sliceApply.disabled = !imagePayload.editable || index === undefined
  sliceApplyNewStyle.disabled = sliceApply.disabled
  drawImage()
}

function sliceAtPointer(event: MouseEvent): TileSlice | undefined {
  if (!imagePayload?.editable || !image?.naturalWidth) return
  const bounds = canvas.getBoundingClientRect()
  const point = {
    x: (event.clientX - bounds.left) / bounds.width * image.naturalWidth,
    y: (event.clientY - bounds.top) / bounds.height * image.naturalHeight,
  }
  return tileSliceAt(pickableSlices(imagePayload.slices, image), point)
}

function showEmptyView(): void {
  view = "empty"
  imageView.hidden = true
  libraryView.hidden = true
  searchBox.hidden = true
  back.hidden = true
  styleName.hidden = true
  count.hidden = true
}

function showSliceView(): void {
  view = "image"
  imageView.hidden = false
  libraryView.hidden = true
  searchBox.hidden = true
  back.hidden = !imagePayload
  back.title = imagePayload?.styleLibrary ? "返回全部样式" : "返回全部图片"
  if (imagePayload) title.textContent = imagePayload.path.split("/").pop() ?? imagePayload.path
  styleName.hidden = !styleName.textContent
  count.textContent = String(imagePayload?.slices.length ?? 0)
  count.hidden = !imagePayload?.slices.length
  setWindowTitle("图片切片")
  fitSliceImage()
}

/** 为样式或切片选一张图片：和「全部图片」同一个网格，单击即选中，选完由主窗口决定切图还是关窗。 */
function showResourceList(): void {
  view = "resources"
  imageView.hidden = true
  libraryView.hidden = false
  searchBox.hidden = false
  back.hidden = !imagePayload
  back.title = "返回图片切片"
  styleName.hidden = true
  clearSearch()
  renderLibrary()
  // 资源列表按需拉取，避免每次打开切片窗口都编码全部图片。
  if (!resources.length) void emitMain("image-picker-resources-request")
}

function releaseLibraryBitmaps(): void {
  for (const bitmap of libraryBitmaps.values()) void bitmap.then((image) => image?.close())
  libraryBitmaps.clear()
}

function libraryBitmap(key: string | undefined): Promise<ImageBitmap | undefined> {
  if (!key) return Promise.resolve(undefined)
  let bitmap = libraryBitmaps.get(key)
  if (!bitmap) {
    bitmap = libraryImageURL(key).then(async dataURL => {
      if (!dataURL) return
      const image = new Image()
      image.src = dataURL
      await image.decode()
      return createImageBitmap(image)
    }).catch(() => undefined)
    libraryBitmaps.set(key, bitmap)
  }
  return bitmap
}

async function drawLibraryVisual(canvas: HTMLCanvasElement, visual: StyleLibraryVisual | null, foreground: boolean): Promise<void> {
  if (!visual) return
  const { imageKey, ...rest } = visual
  const payload = library
  const image = await libraryBitmap(imageKey)
  if (canvas.isConnected && library === payload) drawVisualPreview(canvas, [{ ...rest, image }], foreground)
}

function libraryButtons(selector: string): HTMLButtonElement[] {
  return Array.from(libraryView.querySelectorAll<HTMLButtonElement>(selector))
}

function emitLibrary(event: string, payload: unknown = {}): void {
  void emitMain(event, payload)
}

type LibraryTarget = { styleID?: string; imagePath?: string }
type LibraryCard = { key: string; build(): HTMLElement }

function buildLibraryCard(index: number): HTMLElement {
  const item = libraryItems[index]!
  const card = item.build()
  // 滚出窗口再滚回来的卡片是新建的，选中状态按 librarySelected 补上。
  if (item.key && item.key === (librarySelected?.styleID ?? librarySelected?.imagePath)) card.setAttribute("aria-selected", "true")
  return card
}

function libraryCardAt(index: number): HTMLElement | undefined {
  return libraryGrid.children[index - libraryStart] as HTMLElement | undefined
}

/** 按滚动位置换上可见的行，保留仍在窗口里的卡片；列数或行高变了就整窗重建。 */
function renderLibraryWindow(): void {
  libraryFrame = 0
  // 视图隐藏时量不出列数和行高，保留现有卡片，重新显示时 ResizeObserver 会再排一次。
  if (!libraryScroll.clientHeight) return
  for (let pass = 0; pass < 2; pass++) {
    // 先量完再改 DOM：清空网格后再读 scrollTop，浏览器会按变矮的高度把滚动位置截掉。
    const style = getComputedStyle(libraryGrid)
    const columns = Math.max(1, style.gridTemplateColumns.split(" ").length)
    const sample = libraryGrid.firstElementChild as HTMLElement | null
    const pitch = sample?.offsetHeight ? sample.offsetHeight + (parseFloat(style.rowGap) || 0) : libraryPitch || 200
    const padding = parseFloat(libraryGrid.style.getPropertyValue("--_library-before")) || 0
    const top = libraryScroll.scrollTop - (parseFloat(style.paddingTop) - padding)
    if (columns === libraryColumns && Math.abs(pitch - libraryPitch) < 1 && pass) return
    if (columns !== libraryColumns || Math.abs(pitch - libraryPitch) >= 1) {
      libraryColumns = columns
      libraryPitch = pitch
      libraryGrid.replaceChildren()
      libraryStart = 0
    }
    const rows = Math.ceil(libraryItems.length / columns)
    const firstRow = Math.min(rows, Math.max(0, Math.floor((top - LIBRARY_BUFFER) / pitch)))
    const lastRow = Math.min(rows, Math.max(firstRow, Math.ceil((top + libraryScroll.clientHeight + LIBRARY_BUFFER) / pitch)))
    const start = firstRow * columns
    const end = Math.min(libraryItems.length, lastRow * columns)
    const rendered = libraryStart + libraryGrid.children.length
    if (end <= libraryStart || start >= rendered) {
      libraryGrid.replaceChildren()
      libraryStart = start
    } else {
      for (let index = libraryStart; index < start; index++) libraryGrid.firstElementChild?.remove()
      for (let index = end; index < rendered; index++) libraryGrid.lastElementChild?.remove()
      libraryGrid.prepend(...Array.from({ length: Math.max(0, libraryStart - start) }, (_, offset) => buildLibraryCard(start + offset)))
      libraryStart = start
    }
    const from = libraryStart + libraryGrid.children.length
    libraryGrid.append(...Array.from({ length: Math.max(0, end - from) }, (_, offset) => buildLibraryCard(from + offset)))
    libraryGrid.style.setProperty("--_library-before", `${firstRow * pitch}px`)
    libraryGrid.style.setProperty("--_library-after", `${(rows - lastRow) * pitch}px`)
  }
}

function scheduleLibraryWindow(): void {
  libraryFrame ||= requestAnimationFrame(renderLibraryWindow)
}
libraryScroll.addEventListener("scroll", scheduleLibraryWindow, { passive: true })
new ResizeObserver(scheduleLibraryWindow).observe(libraryScroll)

/** 单击选中并在底部预览；选中只用 aria-selected 表示。 */
function previewLibraryItem(card: HTMLElement, selected: LibraryTarget): void {
  if (!library) return
  librarySelected = selected
  emitLibrary("style-library-preview-selection", { ...selected, session: library.session })
  libraryGrid.querySelector<HTMLElement>('[aria-selected="true"]')?.setAttribute("aria-selected", "false")
  card.setAttribute("aria-selected", "true")
  libraryPreviewImage.replaceChildren()
  const style = library.styles.find((item) => item.styleID === selected.styleID)
  const sound = library.sounds.find((item) => item.styleID === selected.styleID)
  libraryPreview.dataset.variant = !selected.imagePath && (sound || style?.kind === "sound") ? "sound" : ""
  libraryPreviewImage.classList.toggle("ui-checker", libraryPreview.dataset.variant !== "sound")
  if (selected.imagePath) {
    const image = new Image()
    image.alt = selected.imagePath.split("/").pop() ?? selected.imagePath
    void libraryImageURL(selected.imagePath).then(src => { if (src && image.isConnected) image.src = src })
    libraryPreviewImage.append(image)
  } else if (sound) {
    libraryPreviewImage.append(librarySound(sound.filename, sound.playable))
  } else if (style?.kind === "sound") {
    libraryPreviewImage.append(librarySound(style.sound!, Boolean(style.soundPlayable)))
  } else if (style?.kind === "anim") {
    const selection = librarySelected
    void libraryAnimationPlayers(style).then(players => {
      if (librarySelected === selection) libraryPreviewImage.append(...players)
    })
  } else {
    for (const index of [0, 1]) {
      const canvas = retinaThumbnail(document.createElement("canvas"), 180, 120)
      if (style) void loadLibraryStyle(style).then(() => drawLibraryVisual(canvas, style.visuals[index], false))
      libraryPreviewImage.append(canvas)
    }
  }
  $("#style-library-preview-title").textContent = selected.imagePath?.split("/").pop() ?? (sound?.label ?? (library.rawLabels ? (style?.label ?? selected.styleID ?? "") : `样式 ${style?.label ?? selected.styleID}`))
  $("#style-library-preview-meta").textContent = selected.imagePath ?? (style?.kind === "anim" ? style.summary ?? "" : sound?.filename ?? style?.sound ?? "")
  const compatible = selected.imagePath ? library.imagesCompatible : library.imageSelection ? style?.kind === "image" : Boolean(style?.compatible ?? sound)
  const replacing = Boolean(selected.styleID && library.replaceReferences)
  libraryApply.textContent = replacing ? "更换" : "应用"
  libraryApply.disabled = !compatible || !library.editable
  libraryReplaceAll.hidden = !replacing
  libraryReplaceAll.disabled = libraryApply.disabled || selected.styleID === library.currentID
  libraryApplyToStyle.hidden = !selected.imagePath || !library.applyToStyle || Boolean(library.imageSelection || library.initialImages)
  libraryApplyToStyle.disabled = !library.editable
  // 不兼容时只禁用并说明原因，不改按钮文字。
  libraryApply.title = compatible ? "" : "样式类型不兼容"
  libraryDuplicate.disabled = !selected.styleID || !library.canAdd || !library.editable
  libraryPreview.hidden = false
}

function libraryTextResolver(style: StyleLibraryPayload["styles"][number]): VisualResolver {
  return {
    resolve: async () => undefined,
    resolveToolbarImages: async () => [],
    resolveText: (_id, highlighted) => style.textVisuals?.[Number(highlighted)],
    resolveStyleText: (_id, highlighted) => {
      const visual = style.textVisuals?.[Number(highlighted)]
      return visual ? { ...visual, text: "text" in visual ? String(visual.text) : "键设 Aa" } : undefined
    },
  }
}

async function libraryAnimationPlayers(style: StyleLibraryPayload["styles"][number]): Promise<HTMLElement[]> {
  const payload = library
  await loadLibraryStyle(style)
  if (library !== payload) return []
  if (payload?.ssfAnimation) {
    const data = payload.ssfAnimation
    if (!data.key) return []
    const visual = async ({ imageKey, ...rest }: StyleLibraryVisual): Promise<Visual> => ({ ...rest, image: await libraryBitmap(imageKey) })
    const layers = await Promise.all(data.key.layers.map(async (layers): Promise<SceneLayers> => {
      const hydrate = (items: LibrarySceneLayer[]) => Promise.all(items.map(async layer => layer.kind === "image" ? { ...layer, visual: await visual(layer.visual) } : layer))
      return { ...layers, back: await hydrate(layers.back), fore: await hydrate(layers.fore) }
    }))
    const key = { ...data.key, layers: (pressed: boolean) => layers[Number(pressed)] }
    const { SsfMotion } = await import("./ssf/ssf-motion")
    const motion = await SsfMotion.fromDocument({
      sogouWidth: data.sogouWidth, skin: IniDocument.parse(data.skin), keys: IniDocument.parse(data.keys),
      file: async name => name && data.images[name] ? visual(data.images[name]) : undefined,
    }, data.board, IniDocument.parse(data.text), data.screenWidth)
    const effects = motion.effects([{ section: key.section, rect: key.rect, binding: { sections: [], defaults: [], keyClass: "char" } }], { section: style.styleID, field: data.field })
    return effects ? [animationPlayer({ thumbnail: true, key: style.styleID, clip: emptyClip(), native: async () => ({ key, effects }) })] : []
  }
  if (!payload?.animationText) return []
  const document = libraryAnimations ??= IniDocument.parse(payload.animationText, payload.bds ? "bds" : "first")
  const resolver: VisualResolver = {
    resolve: async id => {
      const visual = payload.particleVisuals[id]
      if (!visual) return
      const { imageKey, ...rest } = visual
      return { ...rest, image: await libraryBitmap(imageKey) }
    },
    resolveText: () => undefined,
    resolveToolbarImages: async () => [],
  }
  return (style.animationSections ?? []).map(section => animationPlayer({
    thumbnail: true, key: section, clip: iniPreviewClip(document, section, { fillBefore: true }), resolver,
    readFile: path => payload.animationFiles[path] ? new Uint8Array(payload.animationFiles[path]) : undefined,
  }))
}

function librarySound(filename: string, playable: boolean): HTMLElement {
  return soundStyleSample(filename, playable ? () => emitLibrary("style-library-play", { filename }) : undefined)
}

/** 卡片的单击 / 双击 / ⌘ 单击：选中预览、应用、编辑；选图片时单击就是选定。 */
function bindLibraryCard(card: HTMLElement, target: LibraryTarget, chooser: boolean): void {
  card.addEventListener("click", (event) => {
    if (chooser) emitLibrary("resource-picker-select", { path: target.imagePath })
    else if (event.metaKey || event.ctrlKey) emitLibrary("style-library-edit", target)
    else previewLibraryItem(card, target)
  })
  if (!chooser) card.addEventListener("dblclick", () => { if (!libraryApply.disabled) emitLibrary("style-library-apply", target) })
}

function libraryCards(payload: StyleLibraryPayload | undefined, chooser: boolean, images: boolean, query: string): LibraryCard[] {
  if (chooser) return resources.filter(({ path }) => path.toLowerCase().includes(query)).map(({ path, dataURL }) => ({ key: path, build: () => {
    const card = imageResourceCard({ path, src: dataURL })
    card.setAttribute("aria-selected", String(path === imagePayload?.path))
    bindLibraryCard(card, { imagePath: path }, true)
    return card
  } }))
  if (!payload) return []
  if (payload.soundOnly) {
    return payload.sounds.filter(({ styleID, filename }) => !query || styleID.toLowerCase().includes(query) || filename.toLowerCase().includes(query)).map(({ styleID, label, filename, playable }) => ({ key: styleID, build: () => {
      const card = styleCard({ id: styleID, label: label ?? `STYLE${styleID}`, kind: "sound", sound: () => librarySound(filename, playable) })
      bindLibraryCard(card, { styleID }, false)
      return card
    } }))
  }
  if (images) {
    return payload.images.filter(({ path, categories }) => path.toLowerCase().includes(query) && (libraryFilter === "all" || categories.includes(libraryFilter))).map(({ path }) => ({ key: path, build: () => {
      const card = imageResourceCard({ path, load: () => libraryImageURL(path) })
      bindLibraryCard(card, { imagePath: path }, false)
      return card
    } }))
  }
  return payload.styles.filter(style => (libraryFilter !== "recent" || payload.recentStyles?.includes(style.styleID)) && styleMatches({ ...style, search: [style.styleID, style.label, style.info, style.summary, ...style.imagePaths].join(" ") }, libraryKind, libraryFilter === "recent" ? "all" : libraryFilter, query)).map((style) => ({ key: style.styleID, build: () => {
    const card = styleCard({
      id: style.styleID, label: payload.rawLabels || payload.ssfAnimation ? style.label : `STYLE${style.label}`, info: style.info, kind: style.kind,
      draw: (canvas, highlighted) => style.kind === "text"
        ? textStyleSample(canvas, libraryTextResolver(style), style.styleID, highlighted)
        : loadLibraryStyle(style).then(() => drawLibraryVisual(canvas, style.visuals[Number(highlighted)], Boolean(payload.foreground))),
      animation: () => style.kind === "anim" ? libraryAnimationPlayers(style) : [], summary: style.summary,
      sound: style.kind === "sound" && style.sound ? () => librarySound(style.sound!, Boolean(style.soundPlayable)) : undefined,
    })
    bindLibraryCard(card, { styleID: style.styleID }, false)
    return card
  } }))
}

function renderLibrary(): void {
  const payload = library
  const chooser = view === "resources"
  const animationOnly = Boolean(payload?.animationOnly)
  libraryPreview.hidden = true
  librarySelected = undefined
  if (!chooser && payload) emitLibrary("style-library-preview-selection", { session: payload.session })
  libraryDuplicate.disabled = true
  libraryToolbar.hidden = chooser || (!animationOnly && (!payload?.canAdd || !payload.editable))
  const sound = Boolean(payload?.soundOnly)
  libraryView.dataset.soundOnly = String(sound)
  libraryImport.hidden = chooser || !payload || sound
  libraryImport.disabled = animationOnly || !payload?.editable || !payload.imagesCompatible
  libraryNew.hidden = chooser || !payload || Boolean(payload.imageSelection) || sound
  libraryNew.disabled = animationOnly || !payload?.canAdd || !payload.editable
  libraryNew.dataset.variant = animationOnly ? "" : "primary"
  const images = chooser || libraryMode === "images" && !sound
  title.textContent = images ? "全部图片" : "全部样式"
  setWindowTitle(title.textContent)
  for (const button of libraryButtons("[data-library-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.libraryMode === libraryMode))
    button.disabled = (sound || animationOnly) && button.dataset.libraryMode === "images"
  }
  libraryModes.hidden = chooser || sound || Boolean(payload?.initialImages) || Boolean(payload?.rawLabels && !payload.imagesCompatible)
  libraryKinds.replaceChildren(styleFilterButtons(styleTypeOptions, "libraryKind", libraryKind, value => {
    if (value === libraryKind) return
    libraryKind = value
    renderLibrary()
  }))
  for (const button of libraryButtons("[data-library-kind]")) button.disabled = animationOnly && button.dataset.libraryKind !== "anim"
  const usageOptions = [...styleUsageOptions, ...(payload?.recentStyles?.length && !images ? [["recent", "最近使用"] as const] : [])]
  libraryFilters.replaceChildren(styleFilterButtons(usageOptions, "libraryFilter", libraryFilter, value => { libraryFilter = value; renderLibrary() }))
  libraryKinds.hidden = images || sound || Boolean(payload?.rawLabels)
  libraryFilters.hidden = sound || Boolean(payload?.rawLabels && !payload.styles.some(s => s.categories.length))
  const query = search.value.trim().toLowerCase().replace(/^#/, "")
  const cards = libraryCards(payload, chooser, images, query)
  libraryItems = payload && !chooser && !images && payload.canAdd && payload.editable
    ? [...cards, { key: "", build: () => styleAddCard(() => emitLibrary("style-library-add")) }] : cards
  libraryGrid.replaceChildren()
  libraryColumns = 0
  libraryScroll.scrollTop = 0
  renderLibraryWindow()
  // 选中项（切片窗口的当前图片、引用卡进来的当前样式）可能在几千张之后：先滚到它所在的行再渲染窗口。
  const selectedKey = chooser ? imagePayload?.path : !images ? payload?.currentID : undefined
  const selectedIndex = selectedKey ? cards.findIndex(card => card.key === selectedKey) : -1
  if (selectedIndex >= 0) {
    libraryScroll.scrollTop = Math.floor(selectedIndex / libraryColumns) * libraryPitch - (libraryScroll.clientHeight - libraryPitch) / 2
    renderLibraryWindow()
  }
  // 数量只在标题旁出现一次。
  count.textContent = String(cards.length)
  count.hidden = !(chooser ? resourcesLoaded : payload)
  libraryEmpty.replaceChildren(emptyState(query ? "search-x" : images ? "image-off" : "layers"))
  libraryEmpty.hidden = cards.length > 0 || !(chooser ? resourcesLoaded : payload)
  // 打开时定位当前样式（检查器的引用卡单击进来），预览栏里可以应用或改切片。
  const current = !chooser && selectedIndex >= 0 ? libraryCardAt(selectedIndex) : undefined
  if (current) {
    current.click()
    current.scrollIntoView({ block: "nearest" })
  }
}

function showStyleLibrary(payload?: StyleLibraryPayload): void {
  const reset = view !== "styles" || Boolean(payload)
  view = "styles"
  imageView.hidden = true
  libraryView.hidden = false
  searchBox.hidden = false
  styleName.hidden = true
  back.title = "返回图片切片"
  if (payload) {
    if (payload.session && payload.session === library?.session) {
      // 皮肤没改过的同一批数据（例如从切片返回）：已加载的预览、位图和解析过的动画都留着。
      const loaded = new Map(library.styles.map(style => [style.styleID, style]))
      for (const style of payload.styles) {
        const previous = loaded.get(style.styleID)
        if (previous) Object.assign(style, { visuals: previous.visuals, animationSections: previous.animationSections })
      }
      payload.animationText ||= library.animationText
      Object.assign(payload.animationFiles, library.animationFiles)
      Object.assign(payload.particleVisuals, library.particleVisuals)
    } else {
      for (const request of previewRequests.values()) request.done()
      for (const request of imageRequests.values()) request.done()
      previewRequests.clear()
      imageRequests.clear()
      libraryAnimations = undefined
      releaseLibraryBitmaps()
    }
    library = payload
    libraryMode = !payload.animationOnly && (payload.imageSelection || payload.initialImages) ? "images" : "styles"
    libraryKind = styleCategory(payload.kind)
    libraryFilter = "all"
  } else if (reset) library = undefined
  if (reset) clearSearch()
  // 切片窗口会按图片高度收窄，样式库需要足够的可视面积。
  if (nativePickerWindow && (window.innerWidth < 960 || window.innerHeight < 680)) {
    void getCurrentWindow().setSize(new LogicalSize(Math.max(window.innerWidth, 1100), Math.max(window.innerHeight, 760)))
  }
  renderLibrary()
}

function showImage(payload: NativeImagePickerPayload): void {
  imagePayload = payload
  styleName.textContent = payload.styleName ?? ""
  sliceApply.disabled = true
  sliceApplyNewStyle.disabled = true
  sliceApplyNewStyle.hidden = !payload.canApplyNewStyle
  sliceActions.toggleAttribute("data-new-style", Boolean(payload.canApplyNewStyle))
  sliceSelect.disabled = true
  sliceSelect.replaceChildren(new Option("选择切片", ""))
  sliceSelect.options[0]!.disabled = true
  canvas.tabIndex = payload.editable ? 0 : -1
  canvas.hidden = true
  const source = new Image()
  image = source
  fit = 0
  zoom = 1
  showSliceView()
  source.onload = () => {
    if (image !== source) return
    const slices = pickableSlices(payload.slices, source)
    for (const { index, source: [, , width, height] } of slices) {
      sliceSelect.add(new Option(`${slicePickerLabel(index)} · ${width} × ${height}`, String(index)))
    }
    sliceSelect.disabled = !payload.editable
    canvas.hidden = false
    selectSlice(slices.find(slice => slice.index === payload.selectedIndex)?.index)
    fitSliceImage()
  }
  source.src = payload.dataURL
}

document.title = "图片切片"
showEmptyView()
back.addEventListener("click", () => {
  if (view === "image" && imagePayload?.styleLibrary) {
    showStyleLibrary()
    void emitMain("image-picker-back-styles")
  } else if (view === "image") showResourceList()
  else if (imagePayload) showSliceView()
})
for (const button of libraryButtons("[data-library-mode]")) {
  button.addEventListener("click", () => {
    libraryMode = button.dataset.libraryMode as "styles" | "images"
    libraryFilter = "all"
    clearSearch()
    renderLibrary()
  })
}
libraryApply.addEventListener("click", () => { if (librarySelected) emitLibrary("style-library-apply", librarySelected) })
libraryNew.addEventListener("click", () => emitLibrary("style-library-add"))
libraryImport.addEventListener("click", () => { libraryImportInput.value = ""; libraryImportInput.click() })
libraryImportInput.addEventListener("change", async () => {
  const file = libraryImportInput.files?.[0]
  if (!file || libraryImport.disabled || !library?.editable) return
  const session = library.session
  void emitMain("style-library-import", { session, name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] })
})
libraryApplyToStyle.addEventListener("click", () => { if (librarySelected) emitLibrary("style-library-apply", { ...librarySelected, toStyle: true }) })
libraryReplaceAll.addEventListener("click", () => { if (librarySelected?.styleID) emitLibrary("style-library-apply", { ...librarySelected, replaceAll: true }) })
$("#style-library-edit").addEventListener("click", () => { if (librarySelected) emitLibrary("style-library-edit", librarySelected) })
$("#style-library-cancel").addEventListener("click", () => void emitMain("picker-close"))
function closeLibraryPreview(): void {
  libraryPreview.hidden = true
  librarySelected = undefined
  if (library) emitLibrary("style-library-preview-selection", { session: library.session })
  libraryGrid.querySelector<HTMLElement>('[aria-selected="true"]')?.setAttribute("aria-selected", "false")
}
$("#style-library-preview-close").addEventListener("click", closeLibraryPreview)
bindListboxKeys(libraryGrid, (card) => {
  card.click()
  card.focus()
})
// 网页端没有原生标题栏，关闭按钮和 Esc 都交给主页面收起弹窗。
const closeButton = $("#picker-close") as HTMLButtonElement
closeButton.hidden = nativePickerWindow
closeButton.addEventListener("click", () => void emitMain("picker-close"))
// 更换样式时，底部预览是选择器的一部分，不单独响应 Esc。
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing) return
  if (!library?.replaceReferences && !libraryView.hidden && !libraryPreview.hidden) return closeLibraryPreview()
  if (nativePickerWindow) void getCurrentWindow().close()
  else void emitMain("picker-close")
})
systemDark.addEventListener("change", drawImage)
bindSlicePickerZoom(stage, canvas, (factor) => {
  zoom = Math.min(MAX_SLICE_ZOOM, Math.max(MIN_SLICE_ZOOM, zoom * factor))
  drawImage()
})
sliceSelect.addEventListener("change", () => selectSlice(Number(sliceSelect.value)))
function applySlice(newStyle = false): void {
  const index = imagePayload?.selectedIndex
  if (view === "image" && imagePayload?.editable && index !== undefined) void emitMain("image-picker-select", { index, newStyle })
}
sliceApply.addEventListener("click", () => applySlice())
sliceApplyNewStyle.addEventListener("click", () => applySlice(true))
canvas.addEventListener("click", (event) => {
  const slice = sliceAtPointer(event)
  if (slice) selectSlice(slice.index)
})
canvas.addEventListener("dblclick", (event) => {
  if (sliceAtPointer(event)?.index === imagePayload?.selectedIndex) sliceApply.click()
})
canvas.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.repeat && !event.isComposing) sliceApply.click()
})

// Start the handshake only after the native or frame listeners are registered.
void (async () => {
  await onMain<NativeImagePickerPayload>("image-picker-data", (payload) => showImage(payload))
  await onMain("image-picker-show-list", () => showResourceList())
  await onMain<StyleLibraryPayload>("style-library-data", (payload) => showStyleLibrary(payload))
  await onMain<{ path: string }>("style-library-imported", ({ path }) => {
    libraryMode = "images"
    libraryFilter = "all"
    clearSearch()
    renderLibrary()
    const index = libraryItems.findIndex(card => card.key === path)
    if (index < 0) return
    libraryScroll.scrollTop = Math.floor(index / libraryColumns) * libraryPitch
    renderLibraryWindow()
    libraryCardAt(index)?.click()
  })
  await onMain<StyleLibraryPreview>("style-library-preview-data", payload => {
    if (library?.session !== payload.session) return
    const style = library.styles.find(style => style.styleID === payload.styleID)
    if (style) {
      style.visuals = payload.visuals
      style.animationSections = payload.animationSections
    }
    if (payload.animationText) library.animationText = payload.animationText
    Object.assign(library.animationFiles, payload.animationFiles)
    Object.assign(library.particleVisuals, payload.particleVisuals)
    previewRequests.get(payload.styleID)?.done()
  })
  await onMain<{ session: string; key: string; dataURL?: string }>("style-library-image-data", payload => {
    if (library?.session === payload.session) imageRequests.get(payload.key)?.done(payload.dataURL)
  })
  await onMain<ResourcePayload>("image-picker-resources-data", (payload) => {
    resources = payload
    resourcesLoaded = true
    if (view === "resources") renderLibrary()
  })
  void emitMain("picker-window-ready")
})()
