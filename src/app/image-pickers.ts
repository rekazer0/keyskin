import { palmInspector, sogouDocuments } from "./format-modules"
import { asObject } from "../json-value.ts"
import { closeDialog } from "../motion.ts"
import { IniDocument } from "../ini.ts"
import { appState } from "./state"
import { styleConfigPath, effectiveKeyValue, currentSkinState, setSourceValue } from "./config-context"
import { isListCell } from "../layout.ts"
import { type StyleImagePickerTarget, type NativeResourcePickerPayload } from "./types"
import { setStyleField } from "../keyboard.ts"
import { commitBytes, commitText, updateDirty, updateHistoryButtons, isEditing } from "./edit-history"
import { pngImage, runFileOperation, showError } from "./file-operations"
import { refreshPreview } from "./preview-render"
import { renderStyleResourceDetail, uploadResourceImage } from "./resource-entry"
import { populateKeyInspector, selectedBdaRefs, updateBdaRefs } from "./key-inspector"
import { stylePickerLabel } from "./style-document"
import { emitStyleLibrary, emitStyleLibraryPreview, emitStyleLibraryImage, applyStyleLibrarySelection, editStyleLibrarySelection, addStyleFromLibrary, duplicateStyle } from "./style-picker"
import { playSoundPath } from "./canvas-interaction"
import { soundPathForFilename } from "../sound-paths.ts"
import { bindDialog } from "./ask"
import { clearMobilePickerPreview, previewMobilePickerSelection } from "./mobile-picker-preview"
import { pickableImagePaths } from "./picker-entry"
import { resourceImagePaths } from "../resources.ts"
import { theme, orientation, pickerDialog, pickerFrame } from "./dom"
import { nativePickerWindow, pickerEmitter, pickerListener } from "../picker-channel.ts"
import { type TileRect, nextTileIndex, WHOLE_IMAGE_INDEX, tileSlices, updateTileSlice, withTileHeader } from "../tiles.ts"

export { pickableImagePaths }

function selectedStyleImageSections(source: "BACK_STYLE" | "FORE_STYLE"): { document: IniDocument; path: string; sections: string[] } | undefined {
  if (!appState.archive || !appState.layoutDocument || !appState.selectedKeySections.length) return
  const path = styleConfigPath()
  if (!appState.archive.isText(path)) return
  const document = appState.archive.readIni(path)
  const sections = source === "BACK_STYLE"
    ? [...new Set(appState.selectedKeySections.flatMap((key) => {
        const backStyle = isListCell(key)
          ? appState.layoutDocument?.get("LIST", "BACK_STYLE") ?? ""
          : effectiveKeyValue(key, source) ?? ""
        const id = backStyle.split(",")[0]?.trim()
        return id && /^\d+$/.test(id) ? [`STYLE${id}`] : []
      }))]
    : [...new Set(appState.selectedKeySections.flatMap((key) => {
        const foreStyle = isListCell(key)
          ? appState.layoutDocument?.get("LIST", "FORE_STYLE") ?? ""
          : effectiveKeyValue(key, source) ?? ""
        // Images live in STYLE<id> only (STYLE<id/100> is a text fallback, see styleWriteTarget), and a
        // text layer of the same foreground must not turn into an image.
        return foreStyle.split(",").map((token) => `STYLE${token.trim()}`).filter((section) =>
          document.get(section, "NM_IMG") !== undefined || document.get(section, "HL_IMG") !== undefined)
      }))]
  return sections.length ? { document, path, sections } : undefined
}

function updateSelectedImageReference(target: StyleImagePickerTarget, value: string): boolean {
  if (!appState.archive) return false
  if (target.selectReference) {
    if (!isEditing()) return false
    clearImageSlicePicker()
    target.selectReference(value)
    return true
  }
  if (target.selectImage) {
    if (!isEditing()) return false
    const source = appState.pickerSlices.find(slice => slice.index === appState.pickerSelectedIndex)?.source
    const imagePath = appState.pickerPath
    clearImageSlicePicker()
    target.selectImage(imagePath, source)
    return true
  }
  const { document, path, sections } = target
  if (appState.archive.format === "sxi") {
    if (!isEditing()) return false
    const pressed = target.property === "HL_IMG"
    const ids = (sections ?? []).map((section) => section.replace(/^STYLE/, ""))
    const input = appState.stylePickerTarget
    if (!ids.length && input?.dataset.keyField !== "FORE_STYLE") return false
    let added: string | undefined
    palmInspector!.editSxi((skin) => {
      if (ids.length) return palmInspector!.setPalmStyleImage(skin, ids, pressed, value)
      // A new image layer on the selected keys: the foreground card's 添加, or an empty card.
      added = palmInspector!.addPalmStyle(skin, palmInspector!.palmTheme(), { s_2: { normal: value, ...pressed ? { hl: value } : {} } })
      const state = currentSkinState()
      for (const section of appState.selectedKeySections) {
        const pointer = palmInspector!.palmKeyPointer(skin, section, state)
        const model = pointer && asObject(palmInspector!.palmValue(skin, pointer))
        if (!model) throw new Error(`找不到手心按键 ${section}`)
        const fores = palmInspector!.palmKeyForegrounds(skin, section, state)
        if (input?.dataset.styleReferenceAppend === "true") fores.push(Number(added))
        else fores[Number(input?.dataset.styleReferenceIndex ?? 0)] = Number(added)
        model.b = { ...asObject(model.b), base_f: fores }
      }
    })
    if (added) {
      target.path = styleConfigPath()
      target.sections = [`STYLE${added}`]
    }
    if (appState.resourceInspectorMode === "style" && appState.resourceConfigActive) void renderStyleResourceDetail()
    return true
  }
  if (document && path && sections?.length) {
    const before = document.toString()
    setStyleField(document, sections, target.property, value)
    const text = document.toString()
    commitText(path, before, text)
    if (appState.selectedPath === path) setSourceValue(text)
    refreshPreview()
    if (appState.resourceInspectorMode === "style" && appState.resourceConfigActive) {
      void renderStyleResourceDetail()
    }
    populateKeyInspector()
    updateDirty()
    return true
  }
  if (appState.archive?.format === "bda") {
    const refs = target.source === "FORE_STYLE"
      ? selectedBdaRefs("FORE_STYLE", "image", "BACK_STYLE")
      : selectedBdaRefs("BACK_STYLE", "image")
    return updateBdaRefs(refs, target.property, value)
  }
  const context = selectedStyleImageSections(target.source)
  if (!appState.archive || !context) return false
  const before = context.document.toString()
  setStyleField(context.document, context.sections, target.property, value)
  const text = context.document.toString()
  commitText(context.path, before, text)
  if (appState.selectedPath === context.path) setSourceValue(text)
  refreshPreview()
  populateKeyInspector()
  updateDirty()
  return true
}

// 切片窗口标题栏显示所属样式：优先用引用目标里的 STYLE 段，其次退回资源检查器正在查看的样式。
export function imagePickerStyleName(target: StyleImagePickerTarget): string {
  const section = target.sections?.find((name) => /^STYLE\d+$/i.test(name))
  const styleID = section ? section.replace(/^STYLE/i, "") : appState.selectedStyleID
  return styleID ? `样式 ${stylePickerLabel(styleID)}` : ""
}

export function imageDataURL(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return `data:image/png;base64,${btoa(binary)}`
}

export const emitToPicker = pickerEmitter("image-picker", () => pickerFrame.contentWindow)
export const onPickerEvent = pickerListener(() => pickerFrame.contentWindow)

export async function emitPickerView(view: "image" | "list" | "styles"): Promise<void> {
  if (view === "list") await emitToPicker("image-picker-show-list")
  else if (view === "styles") await emitStyleLibrary()
  else if (appState.nativeImagePickerPayload) await emitToPicker("image-picker-data", appState.nativeImagePickerPayload)
}

// 图片切片、「全部图片」与「全部样式」共用一个窗口：桌面端是原生窗口，网页端和安卓是嵌着同一页面的弹窗。
export async function showPickerWindow(
  view: "image" | "list" | "styles",
  title: string,
  width: number,
  height: number,
  fullscreen = false,
): Promise<void> {
  if (!nativePickerWindow) {
    if (fullscreen) pickerDialog.dataset.size = "full"
    else if (!pickerDialog.open) delete pickerDialog.dataset.size
    appState.pickerRequestedView = view
    if (appState.pickerFrameReady) await emitPickerView(view)
    else if (!pickerDialog.open) {
      // 每次打开都重新加载，和桌面端每次新建窗口一样不带上一次的状态。
      pickerFrame.src = "picker.html"
      pickerDialog.showModal()
    }
    return
  }
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow")
  const existing = await WebviewWindow.getByLabel("image-picker")
  if (existing) {
    if (fullscreen) await existing.setFullscreen(true)
    await emitPickerView(view)
    await existing.setFocus()
    return
  }
  appState.pickerRequestedView = view
  new WebviewWindow("image-picker", {
    url: "picker.html",
    title,
    width,
    height,
    fullscreen,
    minWidth: 720,
    minHeight: 480,
    center: true,
    decorations: true,
    resizable: true,
  })
}

export function openImagePickerList(): void {
  if (!appState.archive || (!appState.pickerTarget && !appState.resourcePickerSelect)) return
  void showPickerWindow("list", "全部图片", 960, 680)
}

/** Images a style can use: Baidu res/ folders, or the folders a Sogou look looks images up in. */
function unusedPickerImagePathsFallback(): string[] {
  return resourceImagePaths([], theme.value, orientation.value)
}
void unusedPickerImagePathsFallback

export function resourcePickerPayload(): NativeResourcePickerPayload {
  return pickableImagePaths().flatMap((path) => {
    const bytes = appState.archive?.getBytes(path)
    return bytes ? [{ path, dataURL: imageDataURL(bytes) }] : []
  })
}

export function closePickerWindow(): void {
  if (nativePickerWindow) {
    void import("@tauri-apps/api/webviewWindow").then(({ WebviewWindow }) => WebviewWindow.getByLabel("image-picker"))
      .then((pickerWindow) => pickerWindow?.close())
  } else closeDialog(pickerDialog)
}

let pickersWired = false
export async function wirePickers(): Promise<void> {
  if (pickersWired) return
  pickersWired = true
  bindDialog(pickerDialog)
  pickerDialog.addEventListener("close", () => {
    clearMobilePickerPreview()
    appState.pickerFrameReady = false
    pickerFrame.src = "about:blank"
  })
  await Promise.all([
    onPickerEvent("picker-window-ready", () => {
      appState.pickerFrameReady = true
      void emitPickerView(appState.pickerRequestedView)
    }),
    onPickerEvent("picker-close", () => closeDialog(pickerDialog)),
    onPickerEvent<{ index: number; newStyle?: boolean }>("image-picker-select", ({ index, newStyle }) => {
      void applyImageSliceSelection(index, newStyle)
    }),
    // 切片窗口返回「全部样式」：留在同一个窗口里切视图。
    onPickerEvent("image-picker-back-styles", () => void emitStyleLibrary(true)),
    onPickerEvent<{ session: string; styleID: string }>("style-library-preview-request", request => void emitStyleLibraryPreview(request)),
    onPickerEvent<{ session: string; key: string }>("style-library-image-request", request => void emitStyleLibraryImage(request)),
    onPickerEvent<{ session?: string; styleID?: string; imagePath?: string }>("style-library-preview-selection", selected => void previewMobilePickerSelection(selected)),
    onPickerEvent<{ styleID?: string; imagePath?: string; toStyle?: boolean; replaceAll?: boolean }>("style-library-apply", (selected) => {
      clearMobilePickerPreview()
      appState.styleLibrarySelected = selected
      applyStyleLibrarySelection(selected.toStyle, selected.replaceAll)
    }),
    onPickerEvent<{ styleID?: string; imagePath?: string }>("style-library-edit", (selected) => {
      appState.styleLibrarySelected = selected
      editStyleLibrarySelection()
    }),
    onPickerEvent("style-library-add", addStyleFromLibrary),
    onPickerEvent<{ session: string; name: string; bytes: number[] }>("style-library-import", payload => {
      if (!isEditing() || payload.session !== appState.styleLibrarySession?.session || !Array.isArray(payload.bytes)) return
      void runFileOperation("导入图片", async () => {
        const path = await uploadResourceImage(new File([Uint8Array.from(payload.bytes)], payload.name))
        if (!path) return false
        await emitStyleLibrary()
        await emitToPicker("style-library-imported", { path })
        return true
      })
    }),
    onPickerEvent<{ styleID: string }>("style-library-duplicate", ({ styleID }) => { if (duplicateStyle(styleID)) void emitStyleLibrary() }),
    onPickerEvent<{ filename: string }>("style-library-play", ({ filename }) => {
      const path = appState.archive?.format === "ssf" ? sogouDocuments!.ssfPackage()?.soundPath(sogouDocuments!.ssfTheme(), filename)
        : soundPathForFilename(appState.archive?.names() ?? [], theme.value, orientation.value, filename)
      if (path) playSoundPath(path)
    }),
    onPickerEvent("image-picker-resources-request", () => void emitToPicker("image-picker-resources-data", resourcePickerPayload())),
    onPickerEvent<{ path: string }>("resource-picker-select", ({ path }) => selectImageResource(path)),
  ])
}

export function selectImageResource(path: string): void {
  const select = appState.resourcePickerSelect
  if (select) {
    const resourceID = path.split("/").pop()?.replace(/\.png$/i, "") ?? path
    clearImageSlicePicker()
    select(resourceID)
    return
  }
  if (appState.pickerTarget) openImageSlicePicker(path, appState.pickerTarget)
}

export function clearImageSlicePicker(): void {
  appState.pickerSlices = []
  appState.pickerPath = ""
  appState.pickerTarget = undefined
  appState.resourcePickerSelect = undefined
  appState.pickerSelectedIndex = undefined
  appState.nativeImagePickerPayload = undefined
  appState.pickerRequestedView = "image"
  closePickerWindow()
}

function pickerImageReference(index: number): string {
  const name = appState.pickerPath.split("/").pop()?.replace(/\.png$/i, "") ?? appState.pickerPath
  return index === WHOLE_IMAGE_INDEX ? name : `${name},${index}`
}

export async function applyImageSliceSelection(index: number, newStyle = false): Promise<void> {
  const archive = appState.archive
  const target = appState.pickerTarget
  const path = appState.pickerPath
  if (!archive || !target || !isEditing()) return
  if (index === WHOLE_IMAGE_INDEX ? appState.pickerSlices.length : !appState.pickerSlices.some(slice => slice.index === index)) return
  const apply = newStyle ? target.applyNewStyle : (value: string) => updateSelectedImageReference(target, value)
  if (!apply) return
  try {
    if (index === WHOLE_IMAGE_INDEX && !target.selectImage && (archive.format === "bdi" || archive.format === "bds" || archive.format === "sxi")) {
      const bytes = archive.getBytes(path)
      if (!bytes) return
      const revision = archive.revision
      const bitmap = await pngImage(bytes)
      const source: TileRect = [0, 0, bitmap.width, bitmap.height]
      bitmap.close()
      if (appState.archive !== archive || archive.revision !== revision || appState.pickerTarget !== target || appState.pickerPath !== path || !isEditing()) return
      const previous = appState.undoStack.at(-1)
      if (archive.format === "sxi") {
        index = 1
        palmInspector!.editSxi(skin => palmInspector!.setPalmTile(skin, path, { index, source }))
        if (!palmInspector!.palmTileSlices(palmInspector?.openPalmSkin(), path).some(slice => slice.index === index)) return
      } else {
        const tilePath = path.replace(/\.png$/i, ".til")
        const before = archive.getBytes(tilePath)
        const tiles = IniDocument.parse(before ? archive.getText(tilePath) : "")
        index = nextTileIndex(tiles)
        updateTileSlice(tiles, { index, source })
        const after = withTileHeader(tiles).toString()
        if (before) commitText(tilePath, archive.getText(tilePath), after)
        else commitBytes(tilePath, undefined, new TextEncoder().encode(after))
      }
      appState.pickerSlices = [{ index, source }]
      appState.pickerSelectedIndex = index
      if (appState.nativeImagePickerPayload) {
        appState.nativeImagePickerPayload.slices = appState.pickerSlices
        appState.nativeImagePickerPayload.selectedIndex = index
      }
      const applied = apply(pickerImageReference(index))
      // 自动补切片与应用图片是一笔操作，撤销时同时恢复。
      const changes = appState.undoStack.splice(previous ? appState.undoStack.indexOf(previous) + 1 : 0)
      if (changes.length) appState.undoStack.push(changes.length === 1 ? changes[0] : { kind: "batch", changes })
      updateHistoryButtons()
      if (appState.pickerTarget === target) {
        if (applied) clearImageSlicePicker()
        else await emitPickerView("image")
      }
      return
    }
    appState.pickerSelectedIndex = index
    if (apply(pickerImageReference(index)) && appState.pickerTarget === target) clearImageSlicePicker()
  } catch (error) {
    showError(error, "应用图片")
  }
}

export function openImageSlicePicker(path: string, target: StyleImagePickerTarget, selectedSource?: TileRect): void {
  if (!appState.archive?.isImage(path)) return
  const bytes = appState.archive.getBytes(path)
  if (!bytes) return
  appState.pickerPath = path
  appState.pickerTarget = target
  const tilePathForPicker = path.replace(/\.png$/i, ".til")
  appState.pickerSlices = appState.archive.format === "sxi" ? palmInspector!.palmTileSlices(palmInspector?.openPalmSkin(), path)
    : appState.archive.isText(tilePathForPicker) ? tileSlices(IniDocument.parse(appState.archive.getText(tilePathForPicker))) : []
  appState.pickerSelectedIndex = !appState.pickerSlices.length && selectedSource
    ? WHOLE_IMAGE_INDEX
    : appState.pickerSlices.find((slice) => selectedSource && slice.source.join(",") === selectedSource.join(","))?.index
  appState.nativeImagePickerPayload = {
    path,
    dataURL: imageDataURL(bytes),
    slices: appState.pickerSlices,
    selectedIndex: appState.pickerSelectedIndex,
    editable: isEditing(),
    styleName: imagePickerStyleName(target),
    canApplyNewStyle: Boolean(target.applyNewStyle),
    // 行内缩略图传入的是未挂载的克隆输入框，只要有引用目标就能回到样式库。
    styleLibrary: Boolean(appState.stylePickerTarget),
  }
  void showPickerWindow("image", "图片切片", 1100, 760)
}
