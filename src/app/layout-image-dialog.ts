import { actionButton, element, selectControl } from "../dom-element.ts"
import { createDialog } from "../dialog.ts"
import { createIcon } from "../icons.ts"
import { closeDialog } from "../motion.ts"
import { type LayoutImageTarget } from "../layout-image.ts"
import { alphaMask, detectGridCells } from "../layout-scan.ts"
import { isPng } from "../png-size.ts"
import { foregroundSlot, layerImageTarget, type PreviewLayer } from "../preview-planes.ts"
import { designPixelBudget } from "../raster-budget.ts"
import { palmBoardLabel } from "../palm/palm-labels.ts"
import { sxiAddressPointer } from "../palm/sxi-json.ts"
import { type TileRect } from "../tiles.ts"
import { preview, source } from "./canvas-interaction"
import { artworkGuard, artworkKeys, deviceArtworkSize } from "./canvas-layer-artwork"
import { orientation, theme } from "./dom"
import { isEditing } from "./edit-history"
import { pngImage } from "./file-operations"
import { layoutLabel } from "./file-tree"
import { replaceLayoutImage } from "./layout-image-replace"
import { isLayerImagePath } from "./skin-path"
import { appState } from "./state"
import { type LayoutImageConfig } from "./types"

export type LayoutImageDialogOptions = {
  target?: LayoutImageTarget
  foregroundSlot?: number
  sections?: readonly string[]
  single?: boolean
  file?: { name: string; read: () => Promise<Uint8Array> }
  trigger?: HTMLElement | null
}

type LoadedArtwork = {
  name: string
  bytes: Uint8Array
  image: ImageBitmap
  width: number
  height: number
  kind: "single" | "keys" | "panel"
  cells: TileRect[]
}

const TARGET_OPTIONS: ReadonlyArray<{ value: LayoutImageTarget; label: string; mobileLabel: string }> = [
  { value: "panel", label: "键盘背景", mobileLabel: "当前面板 · 键盘背景" },
  { value: "key-normal", label: "按键", mobileLabel: "当前面板 · 按键正常背景" },
  { value: "key-highlight", label: "按下", mobileLabel: "当前面板 · 按键按下背景" },
  { value: "fore-normal", label: "前景", mobileLabel: "当前面板 · 按键前景" },
  { value: "fore-highlight", label: "按下前景", mobileLabel: "当前面板 · 按键按下前景" },
  { value: "candidate", label: "候选栏", mobileLabel: "当前主题 · 候选栏背景" },
]

const CONFIG_OPTIONS: ReadonlyArray<{ value: LayoutImageConfig; label: string; description: string }> = [
  { value: "none", label: "按布局切片", description: "保持当前布局，整图按面板尺寸缩放后按按键区域切片。" },
  { value: "single", label: "单键平铺", description: "将整张素材直接应用到每个目标按键，不按面板裁切。" },
  { value: "image-follows-layout", label: "图片跟随布局", description: "识别图片自身的按键区域并切片，拉伸贴到现有按键，不改布局。" },
  { value: "layout-follows-image", label: "布局跟随图片", description: "识别图片中的按键网格，将当前布局键位改写为图片网格再导入切片。" },
]

function layoutTitle(path: string): string {
  const pointer = sxiAddressPointer(path)
  return pointer ? palmBoardLabel(pointer[3]) : layoutLabel(path.split("/").pop() || "布局")
}

function defaultContext(): { target: LayoutImageTarget; slot?: number } {
  const pressed = appState.previewLayerPressed
  if (appState.selectedCandidate) return { target: "candidate" }
  const layer = preview.selectionLayer
  if (layer) {
    return { target: layerImageTarget(layer, pressed), slot: foregroundSlot(layer) }
  }
  if (appState.selectedKeySections.length) {
    return { target: pressed ? "key-highlight" : "key-normal" }
  }
  return { target: "panel" }
}

function scanArtworkCells(image: ImageBitmap): TileRect[] {
  const scale = Math.min(1, 512 / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0, width, height)
  const mask = alphaMask(ctx.getImageData(0, 0, width, height).data, width, height)
  const cells = detectGridCells(mask, width, height)
  if (scale === 1) return cells
  return cells.map(([x, y, w, h]) => [
    Math.round(x / scale),
    Math.round(y / scale),
    Math.max(1, Math.round(w / scale)),
    Math.max(1, Math.round(h / scale)),
  ])
}

export function openLayoutImageDialog(options: LayoutImageDialogOptions = {}): void {
  const archive = appState.archive
  if (!archive || !isEditing() || appState.fileOperationRunning) return
  if (document.getElementById("layout-image-dialog")) return
  source.commit()

  const initial = defaultContext()
  const fixedLayout = archive.format === "ssf" || archive.format === "bda"
  const supportsMultiForeground = archive.format !== "ssf"
  const selectedSlotInitial = "foregroundSlot" in options
    ? options.foregroundSlot
    : initial.slot ?? (supportsMultiForeground ? 0 : undefined)
  const foregroundCount = Math.max(1, preview.planes?.foregroundCount ?? preview.foregroundCount, (selectedSlotInitial ?? -1) + 1)
  const themeLabel = theme.value === "dark" ? "深色" : "浅色"
  const orientationLabel = orientation.value === "land" ? "横屏" : "竖屏"
  const selectedKeys = options.sections ? [...options.sections] : [...appState.selectedKeySections]
  const panelKeys = artworkKeys()

  let target: LayoutImageTarget = options.target ?? initial.target
  let config: LayoutImageConfig = options.single ? "single" : "none"
  let userChoseConfig = Boolean(options.single)
  let selectedSlot: number | undefined = selectedSlotInitial
  let loaded: LoadedArtwork | undefined
  let loadTicket = 0
  let applying = false
  let dragDepth = 0

  const { dialog, form, body, footer, focusDefault } = createDialog({
    id: "layout-image-dialog",
    className: "layout-image-dialog",
    title: "替换键盘样式",
    subtitle: `当前布局：${layoutTitle(appState.layoutPath)}（${themeLabel} · ${orientationLabel}）`,
    formClass: "ui-form",
    mobileSheet: true,
  })
  dialog.querySelector(".ui-dialog-header p")!.id = "layout-image-layout"
  dialog.setAttribute("aria-describedby", "layout-image-scope")

  const fileInput = element("input")
  fileInput.id = "layout-image-open"
  fileInput.type = "file"
  fileInput.accept = ".png,.psd,image/png"
  fileInput.hidden = true

  const dropButton = Object.assign(element("button", "layout-image-file"), {
    id: "layout-image-file",
    type: "button",
  })
  const previewCanvas = element("canvas", "ui-checker")
  previewCanvas.id = "layout-image-preview"
  previewCanvas.setAttribute("aria-label", "待替换的键盘图片预览")
  previewCanvas.hidden = true
  const uploadIcon = createIcon("plus", 20)
  uploadIcon.classList.add("system-symbol")
  const fileLabel = element("span")
  fileLabel.id = "layout-image-file-label"
  fileLabel.textContent = "选择或拖入 PNG / PSD"
  const sizeNote = element("small")
  sizeNote.id = "layout-image-size"
  dropButton.append(previewCanvas, uploadIcon, fileLabel, sizeNote)

  const mobileTargetRow = element("label", "ui-field ui-mobile-form-field")
  const { root: mobileTargetControl, select: mobileTargetSelect } = selectControl(
    TARGET_OPTIONS.map(({ value, mobileLabel }) => [value, mobileLabel] as const),
    { id: "mobile-layout-image-target", value: target },
  )
  mobileTargetRow.append(Object.assign(element("span"), { textContent: "替换位置" }), mobileTargetControl)

  const targetsFieldset = element("fieldset", "layout-image-targets")
  targetsFieldset.id = "layout-image-targets"
  targetsFieldset.append(Object.assign(element("legend"), { textContent: "替换位置" }))
  const targetInputs: HTMLInputElement[] = []
  for (const option of TARGET_OPTIONS) {
    const label = element("label", "ui-list-item")
    const input = element("input")
    input.type = "radio"
    input.name = "layout-image-target"
    input.value = option.value
    input.checked = option.value === target
    targetInputs.push(input)
    label.append(input, Object.assign(element("span"), { textContent: option.label }))
    targetsFieldset.append(label)
  }

  const slotOptions = [
    ...Array.from({ length: foregroundCount }, (_, index) => [String(index), `前景 ${index + 1}`] as const),
    ["append", "新增前景层"] as const,
  ]
  const slotField = element("label", "ui-field layout-image-slot-field")
  const { root: slotControl, select: slotSelect } = selectControl(slotOptions, {
    id: "layout-image-foreground-slot",
    value: selectedSlot === undefined ? "append" : String(Math.min(selectedSlot, foregroundCount - 1)),
  })
  slotField.append(Object.assign(element("span"), { textContent: "前景层" }), slotControl)

  const mobileConfigRow = element("label", "ui-field ui-mobile-form-field")
  const { root: mobileConfigControl, select: mobileConfigSelect } = selectControl(
    CONFIG_OPTIONS.map(({ value, label }) => [value, label] as const),
    { id: "mobile-layout-image-config", value: config },
  )
  mobileConfigRow.append(Object.assign(element("span"), { textContent: "匹配方式" }), mobileConfigControl)

  const configFieldset = element("fieldset", "layout-image-config")
  configFieldset.id = "layout-image-config"
  configFieldset.append(Object.assign(element("legend"), { textContent: "匹配方式" }))
  const configGroup = element("div", "ui-segmented")
  configGroup.dataset.fill = ""
  configGroup.setAttribute("role", "group")
  configGroup.setAttribute("aria-label", "匹配方式")
  const configButtons: HTMLButtonElement[] = []
  for (const option of CONFIG_OPTIONS) {
    const button = Object.assign(element("button"), { type: "button", textContent: option.label })
    button.dataset.layoutImageConfig = option.value
    button.title = option.description
    button.setAttribute("aria-pressed", String(option.value === config))
    configButtons.push(button)
    configGroup.append(button)
  }
  configFieldset.append(configGroup)

  const scopeNote = element("p", "ui-field-note")
  scopeNote.id = "layout-image-scope"
  const errorNote = element("p", "ui-field-error")
  errorNote.id = "layout-image-error"
  errorNote.setAttribute("role", "alert")
  errorNote.hidden = true

  body.append(fileInput, dropButton, mobileTargetRow, targetsFieldset, slotField, mobileConfigRow, configFieldset, scopeNote, errorNote)

  const cancel = actionButton("取消", { onClick: () => void closeDialog(dialog, "cancel") })
  const apply = actionButton("应用替换", { type: "submit", variant: "primary", disabled: true })
  apply.id = "layout-image-apply"
  apply.value = "apply"
  footer.append(cancel, apply)

  const showErrorText = (message = "") => {
    errorNote.textContent = message
    errorNote.hidden = !message
  }

  const targetKeys = () => {
    if (!selectedKeys.length) return panelKeys
    const selected = new Set(selectedKeys)
    return panelKeys.filter(key => selected.has(key.section))
  }

  const drawPreview = () => {
    if (!loaded) {
      previewCanvas.hidden = true
      return
    }
    const maxW = 560, maxH = 220
    const scale = Math.min(1, maxW / loaded.width, maxH / loaded.height)
    const width = Math.max(1, Math.round(loaded.width * scale))
    const height = Math.max(1, Math.round(loaded.height * scale))
    previewCanvas.width = width
    previewCanvas.height = height
    previewCanvas.hidden = false
    const ctx = previewCanvas.getContext("2d")!
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(loaded.image, 0, 0, width, height)
    if (target === "panel" || target === "candidate" || config === "single") return
    const styles = getComputedStyle(dialog)
    const stroke = styles.getPropertyValue(config === "none" ? "--selection" : "--accent").trim()
    ctx.save()
    ctx.strokeStyle = stroke
    ctx.lineWidth = Math.max(1, Math.min(2, width / 260))
    if (config === "none") {
      const panelW = preview.panelWidth || 1, panelH = preview.panelHeight || 1
      for (const { rect } of targetKeys()) {
        ctx.strokeRect(
          rect.x / panelW * width,
          rect.y / panelH * height,
          rect.width / panelW * width,
          rect.height / panelH * height,
        )
      }
    } else {
      for (const [x, y, w, h] of loaded.cells) {
        ctx.strokeRect(x * scale, y * scale, w * scale, h * scale)
      }
    }
    ctx.restore()
  }

  const scopeText = (): string => {
    if (target === "panel") return "替换当前布局的完整背景。"
    if (target === "candidate") return "替换当前主题候选栏的背景图片。"
    const count = targetKeys().length
    const base = selectedKeys.length
      ? `已选中 ${selectedKeys.length} 个按键，将只替换这些按键。`
      : `未选中按键，将替换当前布局的全部按键（${count} 个）。`
    const modeDetail = config === "single"
      ? "整张图片将完整应用到每个目标按键。"
      : config === "image-follows-layout"
        ? (loaded ? `识别到 ${loaded.cells.length} 个图片网格单元，将拉伸贴入按键，不改布局。` : "将识别图片中的按键网格并贴入现有按键，不改布局。")
        : config === "layout-follows-image"
          ? (loaded ? `识别到 ${loaded.cells.length} 个图片网格单元，将改写当前键位与面板尺寸。` : "将识别图片网格并改写当前键盘键位与面板尺寸。")
          : ""
    const ssfHint = archive.format === "ssf" && target.startsWith("fore") ? "搜狗按键只有一层前景，图片会替换现有前景。" : ""
    return [base, modeDetail, ssfHint].filter(Boolean).join("")
  }

  const syncForm = () => {
    const isKeyTarget = target !== "panel" && target !== "candidate"
    if (fixedLayout && config === "layout-follows-image") config = "none"
    mobileTargetSelect.value = target
    for (const input of targetInputs) input.checked = input.value === target
    slotField.hidden = !supportsMultiForeground || !(target === "fore-normal" || target === "fore-highlight")
    configFieldset.disabled = !isKeyTarget
    mobileConfigSelect.disabled = !isKeyTarget
    mobileConfigSelect.value = config
    for (const option of mobileConfigSelect.options) {
      option.disabled = fixedLayout && option.value === "layout-follows-image"
    }
    for (const button of configButtons) {
      const value = button.dataset.layoutImageConfig as LayoutImageConfig
      button.hidden = fixedLayout && value === "layout-follows-image"
      button.setAttribute("aria-pressed", String(value === config))
    }
    if (loaded) {
      const kindText = loaded.kind === "single"
        ? "单键素材"
        : loaded.cells.length >= 2
          ? `识别到 ${loaded.cells.length} 个按键区域`
          : "整盘图片"
      sizeNote.textContent = `${loaded.width} × ${loaded.height} · ${kindText}`
    } else {
      sizeNote.textContent = "也可按住 Alt 拖到画布打开此窗口"
    }
    fileLabel.hidden = Boolean(loaded)
    scopeNote.textContent = scopeText()
    apply.disabled = !loaded || applying || !isEditing() || appState.archive !== archive
    drawPreview()
  }

  const loadArtwork = async (name: string, read: () => Promise<Uint8Array>) => {
    if (!isLayerImagePath(name)) {
      showErrorText("只支持 PNG 或含合成图的 PSD 图片")
      return
    }
    const ticket = ++loadTicket
    showErrorText("")
    try {
      const raw = await read()
      const bytes = /\.psd$/i.test(name) ? (await import("../psd-skin-import.ts")).flattenLayerPsd(raw) : raw
      if (!isPng(bytes) || bytes.length < 24) throw new Error("请选择有效的 PNG 或 PSD 图片")
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      designPixelBudget()(header.getUint32(16) * header.getUint32(20))
      const bitmap = await pngImage(bytes)
      if (!dialog.open || ticket !== loadTicket) {
        bitmap.close()
        return
      }
      const kind = deviceArtworkSize(bitmap)
      const cells = scanArtworkCells(bitmap)
      loaded?.image.close()
      loaded = { name, bytes, image: bitmap, width: bitmap.width, height: bitmap.height, kind, cells }
      if (!userChoseConfig && target !== "panel" && target !== "candidate") {
        config = kind === "single" ? "single" : "none"
      }
      syncForm()
    } catch (error) {
      if (dialog.open && ticket === loadTicket) {
        showErrorText(error instanceof Error ? error.message : String(error))
      }
    }
  }

  const acceptFile = (file?: File) => {
    if (!file) return
    void loadArtwork(file.name, async () => new Uint8Array(await file.arrayBuffer()))
  }

  dropButton.addEventListener("click", () => fileInput.click())
  fileInput.addEventListener("change", () => {
    acceptFile(fileInput.files?.[0])
    fileInput.value = ""
  })
  dropButton.addEventListener("dragenter", event => {
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    dragDepth += 1
    dropButton.classList.add("drop-target")
  })
  dropButton.addEventListener("dragover", event => {
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  })
  dropButton.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (!dragDepth) dropButton.classList.remove("drop-target")
  })
  dropButton.addEventListener("drop", event => {
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    event.stopPropagation()
    dragDepth = 0
    dropButton.classList.remove("drop-target")
    acceptFile(event.dataTransfer.files[0])
  })
  dialog.addEventListener("dragover", event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  })
  dialog.addEventListener("drop", event => {
    if (!event.dataTransfer?.types.includes("Files")) return
    event.preventDefault()
    event.stopPropagation()
    acceptFile(event.dataTransfer.files[0])
  })

  const setTarget = (next: LayoutImageTarget) => {
    target = next
    if (!userChoseConfig && loaded && target !== "panel" && target !== "candidate") {
      config = loaded.kind === "single" ? "single" : "none"
    }
    showErrorText("")
    syncForm()
  }
  for (const input of targetInputs) {
    input.addEventListener("change", () => {
      if (input.checked) setTarget(input.value as LayoutImageTarget)
    })
  }
  mobileTargetSelect.addEventListener("change", () => setTarget(mobileTargetSelect.value as LayoutImageTarget))

  slotSelect.addEventListener("change", () => {
    selectedSlot = slotSelect.value === "append" ? undefined : Number(slotSelect.value)
  })

  const setConfig = (next: LayoutImageConfig) => {
    if (configFieldset.disabled || fixedLayout && next === "layout-follows-image") return
    config = next
    userChoseConfig = true
    showErrorText("")
    syncForm()
  }
  for (const button of configButtons) {
    button.addEventListener("click", () => setConfig(button.dataset.layoutImageConfig as LayoutImageConfig))
  }
  mobileConfigSelect.addEventListener("change", () => setConfig(mobileConfigSelect.value as LayoutImageConfig))

  const guard = artworkGuard()
  form.addEventListener("submit", event => {
    const submitter = event.submitter as HTMLButtonElement | null
    if (submitter?.value !== "apply") return
    event.preventDefault()
    if (applying || !loaded) return
    applying = true
    apply.textContent = "正在应用…"
    showErrorText("")
    syncForm()
    const current = loaded
    const sections = target === "panel" || target === "candidate" ? [] : selectedKeys
    const slot = target.startsWith("fore") && supportsMultiForeground ? selectedSlot : undefined
    const pressed = target === "panel" || target === "candidate" ? undefined : target === "key-highlight" || target === "fore-highlight"
    void replaceLayoutImage({
      target,
      bytes: current.bytes,
      width: current.width,
      height: current.height,
      sections,
      config: target === "panel" || target === "candidate" ? "none" : config,
      layer: {
        check: guard,
        pressed,
        foregroundSlot: slot,
        single: target !== "panel" && target !== "candidate" && config === "single",
      },
    }).then(() => {
      void closeDialog(dialog, "apply")
    }, error => {
      showErrorText(`替换失败：${error instanceof Error ? error.message : String(error)}`)
    }).finally(() => {
      applying = false
      apply.textContent = "应用替换"
      syncForm()
    })
  })

  const dropHandler = (name: string, read: () => Promise<Uint8Array>) => {
    void loadArtwork(name, read)
  }
  appState.layoutImageDrop = dropHandler
  dialog.addEventListener("close", () => {
    if (appState.layoutImageDrop === dropHandler) appState.layoutImageDrop = undefined
    loaded?.image.close()
    loaded = undefined
    if (options.trigger?.isConnected) options.trigger.focus({ preventScroll: true })
  }, { once: true })

  syncForm()
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
  if (options.file) void loadArtwork(options.file.name, options.file.read)
}

export function targetForPreviewLayer(layer: PreviewLayer, pressed = appState.previewLayerPressed): { target: LayoutImageTarget; foregroundSlot?: number } {
  return { target: layerImageTarget(layer, pressed), foregroundSlot: foregroundSlot(layer) }
}
