import { actionButton, bindListboxKeys, element, iconButton } from "./dom-element.ts"
import { createIcon } from "./icons.ts"
import { closeDialog } from "./motion.ts"
import { bindDialog, createDialog, syncMobileDialogActions } from "./dialog.ts"
import { wheelZoomFactor } from "./wheel-zoom"
import { tilePreviewDestination, type TileSlice } from "./tiles"
import "./atlas-workspace.css"

type AtlasState = {
  active: boolean
  preview: boolean
  reference?: { allStyles?(): void; saveAs?(): string | undefined }
  styleActive: boolean
  soundActive: boolean
  styleSelected: boolean
  path: string
  width: number
  height: number
  slices: TileSlice[]
  selected?: TileSlice
  artwork?: HTMLImageElement | HTMLCanvasElement
  selectSlice?(index: number): void
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  feedback: string
  editable: boolean
  canUpload: boolean
  bda: boolean
  ssf?: boolean
  canStretch?: boolean
  guides: boolean
}

export function createAtlasWorkspace(actions: {
  begin(): void
  finish(action: string): void
  copy(): void
  /** 校验失败时返回错误文字，对话框保持打开并在框内显示。 */
  create(name: string, width: number, height: number): string | undefined
  import(files: File[]): void
  upload(file: File): Promise<string | undefined>
  autoSlice(): void
  guides(): void
  stretch(enabled: boolean): void
  redraw(): void
  history(direction: "undo" | "redo"): void
}) {
  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
  const list = get("#resource-list-view")
  const listHome = list.parentElement!
  const toolbar = get("#image-resource-detail > .tile-toolbar")
  const toolbarHome = toolbar.parentElement!
  const sidebar = get(".sidebar")
  const categories = get("#resource-page-sidebar")
  const workspace = get(".workspace")
  const canvasWrap = get(".canvas-wrap")
  const canvas = get("#atlas-canvas") as HTMLCanvasElement
  const image = get("#workspace-image")
  const figure = get("#workspace-image-figure")
  const figureHome = figure.parentElement!
  const inspector = get("#tile-inspector")
  const inspectorHome = inspector.parentElement!
  const sliceSize = get("#tile-size")
  const tilePreview = get("#tile-preview-wrap")
  const tilePreviewHome = document.createComment("atlas tile preview")
  tilePreview.before(tilePreviewHome)
  const dialog = element("dialog", "ui-dialog ui-image-editor atlas-workspace")
  dialog.id = "atlas-editor-dialog"
  dialog.dataset.variant = "atlas"
  dialog.setAttribute("aria-label", "编辑切片")
  const form = element("form", "ui-form")
  form.method = "dialog"
  form.noValidate = true
  const dialogHeader = element("header", "ui-dialog-header")
  const dialogTitle = element("div", "ui-dialog-title")
  dialogTitle.append(Object.assign(element("h2"), { textContent: "编辑切片" }))
  const imageParameters = Object.assign(element("button", "ui-button"), { type: "button", textContent: "编辑图片参数", hidden: true })
  imageParameters.addEventListener("click", () => { void closeDialog(dialog, "source") })
  const allStyles = iconButton("arrow-left", "全部样式", () => { void closeDialog(dialog, "styles") })
  allStyles.hidden = true
  const headerActions = element("div", "atlas-header-actions")
  dialogHeader.append(allStyles, dialogTitle, headerActions, imageParameters)
  const body = element("div", "ui-dialog-body")
  const stage = element("div", "ui-image-editor-preview")
  const sourceBar = element("div", "atlas-source-bar")
  const heading = element("div", "atlas-image-title")
  const title = element("strong")
  const meta = element("small")
  heading.append(title, meta)
  const upload = Object.assign(element("button", "ui-button"), { id: "atlas-upload", type: "button" })
  upload.append(createIcon("upload"), "上传并替换")
  const uploadInput = Object.assign(element("input"), { type: "file", accept: ".png,image/png", hidden: true })
  const uploadError = element("p", "ui-field-error atlas-upload-error")
  uploadError.setAttribute("role", "alert")
  sourceBar.append(heading, upload, uploadInput, uploadError)
  const surface = element("div", "atlas-stage")
  const controls = element("div", "ui-image-editor-controls")
  const sliceList = element("div", "mobile-atlas-slices")
  sliceList.setAttribute("role", "listbox")
  sliceList.setAttribute("aria-label", "图片切片")
  sliceList.setAttribute("aria-orientation", "horizontal")
  sliceList.hidden = true
  bindListboxKeys(sliceList, row => { row.click(); row.focus() })
  sliceList.addEventListener("wheel", event => {
    if (!event.cancelable || event.defaultPrevented || event.shiftKey || event.ctrlKey || event.metaKey) return
    const mode = event.deltaMode
    if (event.deltaX || !event.deltaY) return
    const unit = mode === WheelEvent.DOM_DELTA_PAGE ? sliceList.clientWidth : mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    const previous = sliceList.scrollLeft
    sliceList.scrollLeft += event.deltaY * unit
    if (sliceList.scrollLeft !== previous) event.preventDefault()
  }, { passive: false })
  let sliceSignature = ""
  let stripArtwork: AtlasState["artwork"]
  const wrap = element("div", "atlas-surface ui-checker")
  surface.append(wrap)
  stage.append(sourceBar, surface, sliceList)
  const result = element("section", "atlas-mobile-result")
  result.append(Object.assign(element("h3"), { textContent: "切片预览" }))
  result.hidden = true
  body.append(stage, controls, result)
  const footer = element("footer", "ui-dialog-footer")
  const status = element("span", "ui-dialog-status")
  status.setAttribute("role", "status")
  const cancel = Object.assign(element("button", "ui-button"), { type: "button", textContent: "取消", autofocus: true })
  const save = Object.assign(element("button", "ui-button"), { type: "submit", textContent: "保存", value: "save" })
  save.dataset.variant = "primary"
  const saveAs = Object.assign(element("button", "ui-button"), { type: "submit", textContent: "另存为新样式", value: "save-as", hidden: true })
  let uploading: File | undefined
  const syncWriteActions = () => {
    upload.disabled = save.disabled = saveAs.disabled = Boolean(uploading) || !state?.editable
  }
  upload.addEventListener("click", () => uploadInput.click())
  uploadInput.addEventListener("change", async () => {
    const file = uploadInput.files?.[0]
    uploadInput.value = ""
    if (!file || !dialog.open || upload.disabled) return
    uploading = file
    uploadError.textContent = ""
    syncWriteActions()
    const error = await actions.upload(file)
    if (uploading !== file) return
    uploading = undefined
    uploadError.textContent = error ?? ""
    syncWriteActions()
    if (dialog.open && document.activeElement === document.body) upload.focus({ preventScroll: true })
  })
  const discard = () => { void closeDialog(dialog, "cancel") }
  const back = iconButton("arrow-left", "关闭", discard)
  back.classList.add("atlas-mobile-back")
  dialogHeader.prepend(back)
  cancel.addEventListener("click", discard)
  form.addEventListener("submit", event => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    if (save.disabled || state?.feedback) return event.preventDefault()
    if ((event.submitter as HTMLButtonElement | null)?.value !== "save-as") return
    const error = state?.reference?.saveAs?.()
    if (!error) return
    event.preventDefault()
    status.classList.add("ui-field-error")
    status.textContent = error
  })
  footer.append(status, cancel, saveAs, save)
  form.append(dialogHeader, body, footer)
  dialog.append(form)
  bindDialog(dialog, discard)
  dialogHeader.lastElementChild?.classList.add("atlas-desktop-close")
  document.body.append(dialog)
  // 原图由浏览器合成，命中区域跟随原图，只有标注画布分配视口大小的像素。
  const viewport = Object.assign(element("canvas"), { id: "atlas-viewport", width: 1, height: 1 })
  viewport.setAttribute("aria-hidden", "true")
  canvas.after(viewport)
  const button = (id: string, label: string, icon: string, action: () => void) => Object.assign(iconButton(icon, label, action), { id })
  const copy = button("atlas-copy-image", "复制图片及切片", "copy", actions.copy)
  const createDialog = atlasCreateDialog(actions.create)
  const create = button("atlas-create-image", "新建图片", "plus", () => createDialog.open())
  const input = document.createElement("input")
  input.type = "file"
  input.multiple = true
  input.setAttribute("webkitdirectory", "")
  input.hidden = true
  input.addEventListener("change", () => {
    actions.import(Array.from(input.files ?? []).filter(file => /\.(png|til)$/i.test(file.name)))
    input.value = ""
  })
  const folder = button("atlas-import-folder", "导入图片目录", "folder-input", () => input.click())
  const extras = element("span", "atlas-resource-extras")
  extras.hidden = true
  extras.append(copy, create, folder, input)
  get("#resource-selection-actions").after(extras)
  const grid = button("atlas-grid", "显示切片网格", "grid-2x2", actions.guides)
  const autoSlice = button("atlas-auto-slice", "自动切片", "wand-sparkles", actions.autoSlice)
  const undo = button("atlas-undo", "撤销", "undo-2", () => actions.history("undo"))
  const redo = button("atlas-redo", "重做", "redo-2", () => actions.history("redo"))
  undo.setAttribute("aria-keyshortcuts", "Meta+Z Control+Z")
  redo.setAttribute("aria-keyshortcuts", "Meta+Shift+Z Control+Shift+Z Control+Y")
  for (const tool of [grid, autoSlice, undo, redo]) tool.dataset.variant = "filled"
  toolbar.append(grid, autoSlice, undo, redo)
  dialog.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.isComposing || !(event.metaKey || event.ctrlKey)) return
    if (event.target instanceof Element && event.target.closest('input:not([type="checkbox"]), textarea, [contenteditable]')) return
    const key = event.key.toLowerCase()
    if (key !== "z" && !(key === "y" && event.ctrlKey && !event.shiftKey)) return
    event.preventDefault()
    actions.history(key === "y" || event.shiftKey ? "redo" : "undo")
  })
  const sourceHeading = document.createElement("h3")
  sourceHeading.className = "atlas-source-heading"
  sourceHeading.textContent = "切片区域"
  get("#tile-source-fields").before(sourceHeading)
  const stretch = document.createElement("label")
  stretch.className = "atlas-stretch"
  stretch.innerHTML = '<span>按九宫格拉伸</span><input class="ui-switch" type="checkbox" role="switch" aria-label="按九宫格拉伸">'
  const toggle = stretch.querySelector("input")!
  toggle.addEventListener("change", () => actions.stretch(toggle.checked))
  // 开关决定下方拉伸边距是否生效，放在边距字段之前
  get("#tile-inner-title").before(stretch)
  // 与主画布同一个缩放控件（.preview-zoom-control）：缩小 / 适配 / 放大。
  const zoom = element("div", "preview-zoom-control glass-module")
  zoom.id = "atlas-zoom"
  zoom.setAttribute("aria-label", "图集缩放")
  let state: AtlasState | undefined
  let zoomValue = 1
  const zoomReadout = element("span", "atlas-zoom-readout")
  let fitted = true
  let panLocked = true
  let editorActive = false
  let lastPath = ""
  let panX = 0
  let panY = 0
  const setPan = (x: number, y: number) => {
    if (panX === x && panY === y) return
    panX = x
    panY = y
    if (dialog.dataset.mobileAtlas === "true" && !CSS.supports("translate", "0")) {
      image.style.transform = canvas.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
    } else image.style.translate = canvas.style.translate = `${Math.round(x)}px ${Math.round(y)}px`
    actions.redraw()
  }
  const resize = () => {
    if (!editorActive || !state?.width || !state.height) return
    if (fitted) {
      const padding = getComputedStyle(figure)
      const insetX = dialog.hasAttribute("data-mobile-atlas") ? parseFloat(padding.paddingLeft) + parseFloat(padding.paddingRight) : 64
      const insetY = dialog.hasAttribute("data-mobile-atlas") ? parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom) : 64
      zoomValue = Math.max(0.01, Math.min(1, (wrap.clientWidth - insetX) / state.width, (wrap.clientHeight - insetY) / state.height))
      setPan(0, 0)
    }
    image.style.width = canvas.style.width = `${Math.round(state.width * zoomValue)}px`
    image.style.height = canvas.style.height = `${Math.round(state.height * zoomValue)}px`
    image.dataset.sampling = zoomValue * devicePixelRatio > 1 ? "nearest" : "auto"
    const percentage = `${Math.round(zoomValue * 100)}%`
    if (zoomReadout.textContent !== percentage) zoomReadout.textContent = percentage
  }
  // 与主画布一致：以指针为锚点缩放，锚点下的图像位置保持不动
  const zoomBy = (factor: number, anchor?: { x: number; y: number }) => {
    const before = anchor && canvas.getBoundingClientRect()
    fitted = false
    zoomValue = Math.min(4, Math.max(0.05, zoomValue * factor))
    resize()
    if (anchor && before) {
      const after = canvas.getBoundingClientRect()
      setPan(
        panX + anchor.x - (after.left + (anchor.x - before.left) / before.width * after.width),
        panY + anchor.y - (after.top + (anchor.y - before.top) / before.height * after.height),
      )
    }
    actions.redraw()
  }
  const fit = button("atlas-zoom-fit", "适配", "scan", () => { fitted = true; resize(); actions.redraw() })
  fit.append(zoomReadout)
  const syncPanLock = () => {
    fit.ariaPressed = String(panLocked)
    fit.ariaLabel = fit.title = panLocked ? "图集已锁定（双击解锁）" : "适配图集（双击锁定）"
  }
  fit.addEventListener("dblclick", () => { panLocked = !panLocked; syncPanLock() })
  syncPanLock()
  zoom.append(button("atlas-zoom-out", "缩小", "minus", () => zoomBy(1 / 1.2)), fit, button("atlas-zoom-in", "放大", "plus", () => zoomBy(1.2)))
  surface.append(zoom)
  wrap.addEventListener("wheel", event => {
    if (!editorActive) return
    event.preventDefault()
    if (!panLocked) zoomBy(wheelZoomFactor(event), { x: event.clientX, y: event.clientY })
  }, { passive: false })
  // 解锁后可拖动画布；与主画布一样，空格左键或中键可临时平移。
  // 切片绘制、移动、缩放会捕获指针，此时不平移。
  let spaceHeld = false
  let candidate: { id: number; x: number; y: number } | undefined
  let pan: { id: number; x: number; y: number; panX: number; panY: number } | undefined
  dialog.addEventListener("keydown", event => {
    if (event.code !== "Space" || (event.target as Element).closest("input, textarea, select, [contenteditable]")) return
    spaceHeld = true
    if (event.target === canvas || wrap.matches(":hover")) event.preventDefault()
  })
  addEventListener("keyup", event => { if (event.code === "Space") spaceHeld = false })
  addEventListener("blur", () => { spaceHeld = false })
  const startPan = (event: PointerEvent) => {
    candidate = undefined
    fitted = false
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, panX, panY }
    wrap.setPointerCapture(event.pointerId)
    wrap.classList.add("atlas-panning")
  }
  wrap.addEventListener("pointerdown", event => {
    if (!editorActive || pan || !(event.button === 1 || event.button === 0 && spaceHeld)) return
    event.preventDefault()
    event.stopPropagation()
    canvas.focus({ preventScroll: true })
    startPan(event)
  }, { capture: true })
  wrap.addEventListener("pointerdown", event => {
    if (!editorActive || panLocked || pan || event.button !== 0 || event.pointerType === "touch"
      || event.ctrlKey || event.metaKey || event.shiftKey || canvas.hasPointerCapture(event.pointerId)) return
    candidate = { id: event.pointerId, x: event.clientX, y: event.clientY }
  })
  wrap.addEventListener("pointermove", event => {
    if (!(event.buttons & 1) && candidate?.id === event.pointerId) candidate = undefined
    if (!panLocked && candidate?.id === event.pointerId && Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) >= 3) {
      const start = candidate
      startPan(event)
      pan!.x = start.x
      pan!.y = start.y
    }
    if (pan?.id !== event.pointerId) return
    setPan(pan.panX + event.clientX - pan.x, pan.panY + event.clientY - pan.y)
  })
  const endPan = (event: PointerEvent) => {
    if (candidate?.id === event.pointerId) candidate = undefined
    if (pan?.id !== event.pointerId) return
    pan = undefined
    wrap.classList.remove("atlas-panning")
  }
  wrap.addEventListener("pointerup", endPan)
  wrap.addEventListener("pointercancel", endPan)
  wrap.addEventListener("lostpointercapture", endPan)
  let resizeFrame = 0
  const observer = new ResizeObserver(() => {
    if (!editorActive || resizeFrame) return
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; resize(); actions.redraw() })
  })
  observer.observe(wrap)
  observer.observe(canvas.parentElement!)
  const media = matchMedia("(min-width: 761px) and (min-height: 601px), (min-width: 951px)")
  const portrait = matchMedia("(max-width: 760px) and (orientation: portrait)")
  let finishing = false
  dialog.addEventListener("close", () => {
    uploading = undefined
    uploadError.textContent = ""
    finishing = true
    actions.finish(dialog.returnValue)
    finishing = false
  })
  const isDesktopEditor = () => media.matches && !canvasWrap.classList.contains("empty")
  let desktopEditor = isDesktopEditor()
  const update = (next: AtlasState) => {
    state = next
    form.dataset.readonly = String(!next.editable)
    desktopEditor = isDesktopEditor()
    const mobileEditor = portrait.matches && Boolean(next.selectSlice)
    editorActive = Boolean(next.path) && (Boolean(next.reference) || (desktopEditor || mobileEditor) && next.active)
    allStyles.hidden = !next.reference?.allStyles
    saveAs.hidden = !next.reference?.saveAs
    upload.hidden = !next.canUpload
    syncWriteActions()
    const mobileAtlas = portrait.matches && editorActive
    if (mobileAtlas) {
      if (dialog.dataset.mobileAtlas !== "true") dialog.dataset.mobileAtlas = "true"
    } else delete dialog.dataset.mobileAtlas
    back.hidden = !mobileAtlas || Boolean(next.reference)
    syncMobileDialogActions({ mobile: mobileAtlas, headerHost: headerActions, footer, cancel, save, beforeCancel: saveAs })
    if (mobileAtlas && imageParameters.parentElement !== body) body.append(imageParameters)
    else if (!mobileAtlas && imageParameters.previousElementSibling !== headerActions) headerActions.after(imageParameters)
    if (mobileAtlas && tilePreview.parentElement !== result) result.append(tilePreview)
    else if (!mobileAtlas && tilePreview.parentElement === result) tilePreviewHome.after(tilePreview)
    result.hidden = !mobileAtlas || !next.selected
    if (mobileAtlas && next.selected) result.firstElementChild!.textContent = next.selected.inner ? "拉伸结果" : "切片预览"

    sliceList.hidden = !editorActive || !next.selectSlice || !next.slices.length || Boolean(next.ssf)
    if (!sliceList.hidden) {
      const artwork = next.artwork
      const url = artwork instanceof HTMLImageElement ? artwork.src : next.path
      const signature = `${url}|${next.slices.map(({ index, source }) => `${index}:${source.join(",")}`).join("|")}`
      if (signature !== sliceSignature || artwork !== stripArtwork) {
        sliceSignature = signature
        stripArtwork = artwork
        sliceList.replaceChildren(...next.slices.map(({ index, source: [x, y, width, height] }) => {
          const option = Object.assign(element("button", "ui-list-item"), { type: "button" })
          option.dataset.sliceIndex = String(index)
          option.setAttribute("role", "option")
          option.setAttribute("aria-label", `切片 #${index}，${width} × ${height}`)
          const thumbnail = Object.assign(element("canvas", "ui-checker"), { width: 96, height: 96 })
          thumbnail.setAttribute("aria-hidden", "true")
          if (artwork && width > 0 && height > 0) {
            const rect = tilePreviewDestination(width, height, thumbnail.width)
            thumbnail.getContext("2d")?.drawImage(artwork, x, y, width, height, rect.x, rect.y, rect.width, rect.height)
          }
          option.append(thumbnail, Object.assign(element("small"), { textContent: `#${index}` }))
          option.addEventListener("click", () => state?.selectSlice?.(index))
          return option
        }))
      }
      for (const option of sliceList.querySelectorAll<HTMLButtonElement>("button")) {
        const selected = Number(option.dataset.sliceIndex) === next.selected?.index
        option.setAttribute("aria-selected", String(selected))
        option.tabIndex = selected || !next.selected && option === sliceList.firstElementChild ? 0 : -1
      }
    }
    extras.hidden = !desktopEditor || !next.active || !next.preview
    imageParameters.hidden = !next.selected || Boolean(next.reference) || next.dirty || Boolean(next.ssf)
    const message = next.feedback || (next.dirty ? (next.ssf ? "有未保存的图片修改" : "有未保存的切片修改") : "")
    status.classList.toggle("ui-field-error", Boolean(next.feedback))
    if (status.textContent !== message) status.textContent = message
    const libraryActive = desktopEditor && (next.active || next.styleActive || next.soundActive)
    document.body.classList.toggle("resource-workspace", libraryActive)
    get("#resource-gallery").dataset.variant = libraryActive ? "cards" : ""
    document.body.classList.toggle("style-workspace", desktopEditor && next.styleActive)
    if (libraryActive) {
      if (categories.parentElement !== sidebar) sidebar.append(categories)
      if (list.parentElement !== workspace) workspace.append(list)
      list.hidden = false
    } else if (list.parentElement !== listHome) {
      list.append(categories)
      listHome.prepend(list)
      list.hidden = next.active && Boolean(next.path) || next.styleActive && next.styleSelected
    }
    if (editorActive) {
      if (figure.parentElement !== wrap) wrap.append(figure)
      if (inspector.parentElement !== controls) controls.append(inspector)
      if (toolbar.parentElement !== surface) surface.prepend(toolbar)
      if (!dialog.open && !finishing) {
        actions.begin()
        dialog.returnValue = ""
        dialog.showModal()
      }
      if (desktopEditor && next.active) list.hidden = false
    } else {
      if (dialog.open) discard()
      if (figure.parentElement === wrap) figureHome.append(figure)
      if (inspector.parentElement === controls) inspectorHome.append(inspector)
      if (toolbar.parentElement !== toolbarHome) toolbarHome.prepend(toolbar)
      canvas.style.removeProperty("width")
      canvas.style.removeProperty("height")
      canvas.style.removeProperty("translate")
      canvas.style.removeProperty("transform")
      image.removeAttribute("style")
      if (viewport.width !== 1) viewport.width = 1
      if (viewport.height !== 1) viewport.height = 1
    }
    const slice = next.selected
    sliceSize.hidden = !editorActive || !slice
    sliceSize.textContent = slice ? `${slice.source[2]} × ${slice.source[3]}` : ""
    title.textContent = next.path.split("/").pop() || "图片"
    title.title = next.path
    meta.textContent = next.path ? next.ssf ? `${next.width} × ${next.height}` : mobileAtlas ? `${next.slices.length} 个切片` : `${next.width} × ${next.height} · ${next.slices.length} 个切片` : ""
    sourceHeading.textContent = next.ssf ? "图片区域" : "切片区域"
    const modeControl = toolbar.querySelector<HTMLElement>(".tile-mode-control")
    if (modeControl) modeControl.hidden = Boolean(next.ssf)
    const canStretch = !next.bda && (!next.ssf || Boolean(next.canStretch))
    toggle.checked = Boolean(slice?.inner)
    toggle.disabled = !slice || !next.editable || !canStretch
    stretch.hidden = !canStretch
    copy.disabled = !next.editable
    create.disabled = folder.disabled = !next.editable
    autoSlice.hidden = Boolean(next.ssf)
    autoSlice.disabled = !next.path || !next.editable || next.bda || Boolean(next.ssf)
    const historyFocus = document.activeElement
    undo.hidden = redo.hidden = !editorActive
    undo.disabled = !next.editable || !next.canUndo
    redo.disabled = !next.editable || !next.canRedo
    if (editorActive && (historyFocus === undo && undo.disabled || historyFocus === redo && redo.disabled)) {
      (undo.disabled ? redo.disabled ? cancel : redo : undo).focus({ preventScroll: true })
    }
    grid.setAttribute("aria-pressed", String(next.guides))
    if (lastPath !== next.path) { lastPath = next.path; fitted = true }
    resize()
  }
  const syncLayout = () => { if (state) { update(state); actions.redraw() } }
  media.addEventListener("change", syncLayout)
  portrait.addEventListener("change", syncLayout)
  new MutationObserver(() => {
    if (desktopEditor !== isDesktopEditor()) syncLayout()
  }).observe(canvasWrap, { attributes: true, attributeFilter: ["class"] })
  return { update, viewportCanvas: () => editorActive ? viewport : undefined }
}

/** 新建图片：.ui-dialog，校验错误显示在框内，通过前不关闭。 */
function atlasCreateDialog(create: (name: string, width: number, height: number) => string | undefined): { open(): void } {
  const { dialog, form, body, footer, focusDefault } = createDialog({
    id: "atlas-create-dialog",
    title: "新建图片",
    subtitle: "透明 PNG",
    size: "sm",
    formClass: "ui-form",
    ephemeral: false,
  })
  const input = (name: string, label: string, value: string, type = "text") => {
    const control = Object.assign(element("input", "ui-input"), { name, value, type, required: true })
    control.setAttribute("aria-label", label)
    if (type === "number") Object.assign(control, { min: "1", max: "8192" })
    return control
  }
  const field = (label: string, control: HTMLInputElement) => {
    const row = element("label", "ui-field")
    row.append(Object.assign(element("span"), { textContent: label }), control)
    return row
  }
  const name = input("name", "图片名称", "image.png")
  const width = input("width", "图片宽度", "512", "number")
  const height = input("height", "图片高度", "512", "number")
  const error = element("p", "ui-field-error")
  error.setAttribute("role", "alert")
  error.hidden = true
  body.append(field("名称", name), field("宽", width), field("高", height), error)
  const cancel = actionButton("取消", { onClick: () => void closeDialog(dialog, "cancel") })
  const confirm = Object.assign(actionButton("新建", { type: "submit", variant: "primary" }), { value: "create" })
  footer.append(cancel, confirm)
  form.addEventListener("submit", (event) => {
    if (event.submitter !== confirm) return
    event.preventDefault()
    const message = create(name.value.trim(), Number(width.value), Number(height.value))
    error.textContent = message ?? ""
    error.hidden = !message
    if (!message) void closeDialog(dialog)
  })
  form.addEventListener("input", () => { error.hidden = true })
  document.body.append(dialog)
  return {
    open: () => {
      name.value = "image.png"
      width.value = "512"
      height.value = "512"
      error.hidden = true
      dialog.showModal()
      focusDefault()
    },
  }
}

