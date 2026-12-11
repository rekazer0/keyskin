import { WHOLE_IMAGE_INDEX } from "../tiles.ts"
import { cloneJson } from "../clone-json.ts"
import { bdaEditor, palmInspector, sogouDocuments, sogouInspector, legacyInspector, loadAnimationInspector } from "./format-modules"
import { showError } from "./file-operations"
import { appState } from "./state"
import { visualResolver } from "./document-context"
import { IniDocument } from "../ini.ts"
import { availableStyleIDs, canAddStyle, editStyleConfig, recentStyleScope, rememberStyle, styleConfigDocument, styleKind, stylePickerLabel, styleSoundFile } from "./style-document"
import { type StyleKind } from "./types"
import { isStyleReferenceKey, styleReferenceForeground, styleWriteTarget, styleReferenceKey, openStyleReferenceEditor, refreshStyleReferenceThumbnails, updateStylePreviews, layoutAnimationFields, styleUsages, replaceStyleReferences } from "./style-references"
import { commitBytes, groupUndoChanges, isEditing } from "./edit-history"
import { updateBdaRefs } from "./key-inspector"
import { bdaImageResourceID } from "./tile-editing-entry"
import { theme, orientation } from "./dom"
import { openImageSlicePicker, applyImageSliceSelection, imageDataURL, showPickerWindow, closePickerWindow, emitToPicker, clearImageSlicePicker } from "./image-pickers"
import { type Visual } from "../atlas.ts"
import { mobilePortraitQuery } from "./canvas-interaction"
import { selectFile } from "./navigation"
import { renderResourceInspector } from "./resource-entry"
import { resourceImagePaths } from "../resources.ts"
import { soundPathForFilename } from "../sound-paths.ts"
import { type StyleLibraryPayload, type StyleLibraryVisual, type StyleLibraryPreview } from "../picker-window.ts"
import { SkinArchive } from "../skin.ts"
import { nextStyleID } from "../style-properties.ts"
import { asObject, type JsonObject } from "../json-value.ts"

export { availableStyleIDs, canAddStyle, editStyleConfig, styleConfigDocument, styleKind, stylePickerLabel, styleSoundFile, refreshStyleReferenceThumbnails, updateStylePreviews }

/** 新建一个样式，编号自动取下一个（BDI/BDS 写 default.css，手心写 skin.json）；给了动画编号时按下播放它。返回新编号。 */
export function addStyle(pressAnimation?: number): string | undefined {
  if (!canAddStyle() || !isEditing()) return
  let id: string | undefined
  if (appState.archive?.format === "sxi") palmInspector!.editSxi((skin) => { id = palmInspector!.addPalmStyle(skin, palmInspector!.palmTheme(), pressAnimation === undefined ? {} : { s_5: { "1": pressAnimation } }) })
  else editStyleConfig((styles) => {
    id = String(nextStyleID(styles))
    styles.appendSection(`STYLE${id}`, pressAnimation === undefined ? [] : [{ key: "PRESS_ANIM", value: String(pressAnimation) }])
  })
  return id
}

/** 复制一个样式的全部属性到下一个编号；返回新编号。 */
export function duplicateStyle(styleID: string): string | undefined {
  if (!canAddStyle() || !isEditing() || !availableStyleIDs().includes(styleID)) return
  let id: string | undefined
  if (appState.archive?.format === "sxi") palmInspector!.editSxi((skin) => {
    const model = cloneJson(palmInspector!.palmStyle(styleID, skin) ?? {}) as JsonObject
    delete model.id
    id = palmInspector!.addPalmStyle(skin, palmInspector!.palmTheme(), model)
  })
  else editStyleConfig((styles) => {
    id = String(nextStyleID(styles))
    styles.appendSection(`STYLE${id}`, styles.entries(`STYLE${styleID}`).map(({ key, value }) => ({ key, value })))
  })
  return id
}

/** 删除没有被引用的样式；可撤销；确认由操作入口负责。被引用（含文字回退）的样式不能删。 */
export function removeStyle(styleID: string): boolean {
  return removeStyleIDs([styleID]) > 0
}

/** 当前样式表中未被任何适用布局引用的样式，一次撤销恢复全部。 */
export function removeUnusedStyles(): number {
  return removeStyleIDs(availableStyleIDs())
}

export function removeStyleIDs(candidates: string[]): number {
  if (!canAddStyle() || !isEditing()) return 0
  const available = new Set(availableStyleIDs())
  const ids = [...new Set(candidates)].filter(id => available.has(id) && !styleUsages(id).length)
  if (!ids.length) return 0
  if (ids.includes(appState.selectedStyleID)) appState.selectedStyleID = ""
  if (ids.some(id => appState.selectedResourceGalleryPath === `STYLE${id}`)) appState.selectedResourceGalleryPath = ""
  if (appState.archive?.format === "sxi") palmInspector!.editSxi(skin => { for (const id of ids) palmInspector!.removePalmStyle(skin, palmInspector!.palmTheme(), palmInspector!.palmOrientation(), id) })
  else if (!editStyleConfig(styles => { styles.removeSections(ids.map(id => `STYLE${id}`)) })) return 0
  return ids.length
}

/** 由引用字段推断应优先展示的样式类型，打开样式库时据此预选筛选。 */
function styleKindForKey(key: string): StyleKind | "all" {
  if (key === "HW_FORE_STYLE") return "text"
  return "all"
}

export function styleLibraryCategories(): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>()
  if (appState.archive?.format === "sxi") {
    for (const id of availableStyleIDs()) result.set(id, palmInspector!.palmStyleCategories(id))
    return result
  }
  const prefix = `${theme.value}/skin/${orientation.value}/`
  const documents = appState.archive?.format === "bda" ? [appState.layoutDocument] :
    (appState.archive?.names() ?? []).filter(path => path.startsWith(prefix) && /\.(ini|cnd|pop)$/i.test(path))
      .map(path => path === appState.layoutPath ? appState.layoutDocument : IniDocument.parse(appState.archive!.getText(path)))
  for (const document of documents) for (const { section, key, value } of document?.entries() ?? []) {
    if (!isStyleReferenceKey(key)) continue
    const category = /CAND|INPUT|CELL/.test(section + key) ? "candidate" : styleReferenceForeground(key) ? "foreground" : section === "PANEL" ? "panel" : "key"
    for (const id of value.split(",").map(value => value.trim()).filter(Boolean)) {
      const categories = result.get(id) ?? new Set<string>()
      categories.add(category)
      result.set(id, categories)
    }
  }
  return result
}

export function applyStyleLibrarySelection(toStyle = false, replaceAll = false): void {
  const target = appState.stylePickerTarget
  const selected = appState.styleLibrarySelected
  const imageTarget = appState.pickerTarget
  if (imageTarget?.selectImage && selected && isEditing()) {
    if (selected.imagePath) openImageSlicePicker(selected.imagePath, imageTarget)
    else if (selected.styleID && styleKind(selected.styleID) === "image") {
      void visualResolver()?.resolve(selected.styleID, false).then(visual => {
        if (!visual?.imagePath || appState.pickerTarget !== imageTarget || !isEditing()) return
        clearImageSlicePicker()
        imageTarget.selectImage!(visual.imagePath, visual.source)
      })
    }
    return
  }
  if (!target || target.disabled || !selected || !isEditing()) return
  const animations = animationStyleChoices.get(target)
  if (animations && (!selected.styleID || !animations.has(selected.styleID) || replaceAll)) return
  if (layoutAnimationFields.has(styleReferenceKey(target)) && (!selected.styleID || styleKind(selected.styleID) !== "anim")) return
  if (target.dataset.ssfAnimationPath && !selected.styleID) return
  if (target.dataset.ssfImagePath) {
    if (!selected.styleID) return
    const currentID = target.value.trim()
    if (replaceAll) {
      if (!currentID || currentID === selected.styleID) return
      void sogouInspector?.replaceSsfImageStyleReferences(target, currentID, selected.styleID)
        .then(ok => { if (ok) closeStylePicker() })
      return
    }
    target.value = selected.styleID
    target.dispatchEvent(new Event("input", { bubbles: true }))
    target.dispatchEvent(new Event("change", { bubbles: true }))
    closeStylePicker()
    return
  }
  if (selected.styleID) {
    const ref = bdaEditor?.bdaStyleRef(selected.styleID)
    if (target.dataset.bdaStyleType && ref?.type !== target.dataset.bdaStyleType) return
    if (replaceAll) {
      const currentID = target.value.split(",")[0]?.trim()
      if (!currentID || currentID === "0" || !availableStyleIDs().includes(selected.styleID)) return
      if (!replaceStyleReferences(currentID, selected.styleID)) return
    } else {
      target.value = selected.styleID
      target.dispatchEvent(new Event("input", { bubbles: true }))
      target.dispatchEvent(new Event("change", { bubbles: true }))
    }
    rememberStyle(selected.styleID)
    closeStylePicker()
  } else if (selected.imagePath) {
    if (target.dataset.bdaStyleType && target.dataset.bdaStyleType !== "image") return
    const styleID = target.value.split(",")[0]?.trim() ?? ""
    const highlighted = appState.styleLibraryHighlighted
    const directImage = appState.styleLibraryInitialImages && availableStyleIDs().includes(styleID)
    if (!toStyle && !directImage) {
      if (appState.archive?.format === "bda") {
        if (createImageStyleReference(target, styleID, bdaImageResourceID(selected.imagePath), highlighted)) closeStylePicker()
      } else {
        const source = appState.archive
        openImageSlicePicker(selected.imagePath, {
          source: styleReferenceForeground(styleReferenceKey(target)) ? "FORE_STYLE" : "BACK_STYLE",
          property: appState.styleLibraryHighlighted ? "HL_IMG" : "NM_IMG",
          selectReference: value => { if (appState.archive === source) createImageStyleReference(target, styleID, value, highlighted) },
        })
        if (mobilePortraitQuery.matches && appState.pickerSlices.length <= 1) {
          void applyImageSliceSelection(appState.pickerSlices[0]?.index ?? WHOLE_IMAGE_INDEX)
        }
      }
      return
    }
    if (appState.archive?.format === "bda") {
      const ref = bdaEditor?.bdaStyleRef(styleID)
      if (ref?.type !== "image") return
      if (updateBdaRefs([ref], appState.styleLibraryHighlighted ? "HL_IMG" : "NM_IMG", bdaImageResourceID(selected.imagePath))) {
        closeStylePicker()
        void refreshStyleReferenceThumbnails()
      }
    } else {
      const image = styleWriteTarget(styleReferenceForeground(styleReferenceKey(target)) ? "FORE_STYLE" : "BACK_STYLE", highlighted ? "HL_IMG" : "NM_IMG", [styleID])
      openImageSlicePicker(selected.imagePath, image)
      if (directImage && appState.pickerTarget === image && appState.pickerSlices.length <= 1) {
        void applyImageSliceSelection(appState.pickerSlices[0]?.index ?? WHOLE_IMAGE_INDEX)
      }
    }
  }
}

export function createImageStyleReference(target: HTMLInputElement, currentID: string, value: string, highlighted: boolean): boolean {
  if (!isEditing() || target.disabled) return false
  const property = highlighted ? "HL_IMG" : "NM_IMG"
  // 新建样式和替换引用是用户的一次操作，撤销时一起还原。
  return groupUndoChanges(() => {
    let id: string | undefined
    if (appState.archive?.format === "bda") {
      const info = bdaEditor?.currentBdaAppearance()
      if (!info) return false
      const ref = bdaEditor?.bdaStyleRef(currentID)
      const added = bdaEditor!.addBdaStyle(info.bytes, "image", ref?.type === "image" ? ref.key : undefined)
      commitBytes(info.path, info.bytes, bdaEditor!.updateBdaStyle(added.bytes, added.ref, property, value))
      id = bdaEditor!.bdaStyleID(added.ref)
    } else if (appState.archive?.format === "sxi") {
      palmInspector!.editSxi(skin => {
        const model = cloneJson(palmInspector!.palmStyle(currentID, skin) ?? {}) as JsonObject
        delete model.id
        model.s_2 = { ...asObject(model.s_2), [property === "HL_IMG" ? "hl" : "normal"]: value }
        id = palmInspector!.addPalmStyle(skin, palmInspector!.palmTheme(), model)
      })
    } else editStyleConfig(styles => {
      id = String(nextStyleID(styles))
      styles.appendSection(`STYLE${id}`, styles.entries(`STYLE${currentID}`).map(({ key, value }) => ({ key, value })))
      styles.set(`STYLE${id}`, property, value)
    })
    if (!id) return false
    rememberStyle(id)
    target.value = id
    target.dispatchEvent(new Event("input", { bubbles: true }))
    target.dispatchEvent(new Event("change", { bubbles: true }))
    return true
  })
}

function closeStylePicker(): void {
  closePickerWindow()
}

export function editStyleLibrarySelection(): void {
  const selected = appState.styleLibrarySelected
  if (!selected) return
  closeStylePicker()
  const target = appState.stylePickerTarget
  if (selected.styleID && target?.dataset.ssfSound) {
    const path = sogouDocuments?.ssfPackage()?.soundPath(sogouDocuments.ssfTheme(), selected.styleID)
    if (path) {
      selectFile(sogouDocuments!.SSF_SOUNDS_PATH, "overview", "sound")
      appState.selectedSoundID = `file:${path}`
      renderResourceInspector()
    }
  } else if (selected.styleID && target?.dataset.ssfAnimationPath) {
    const { ssfAnimationPath, ssfAnimationField } = target.dataset
    const id = selected.styleID, archive = appState.archive
    void import("./ssf-animation-picker").then(({ editSsfAnimation }) => {
      if (appState.archive === archive) editSsfAnimation(ssfAnimationPath, ssfAnimationField!, id)
    }).catch(error => showError(error, "加载搜狗动画"))
  }
  else if (selected.styleID) openStyleReferenceEditor(selected.styleID)
  else if (selected.imagePath) selectFile(selected.imagePath, "overview")
}

export function openStylePicker(input: HTMLInputElement, highlighted = false, initialImages = false, fullscreen = false): void {
  if (input.disabled) return
  appState.styleLibraryHighlighted = highlighted
  appState.styleLibraryInitialImages = initialImages
  appState.stylePickerTarget = input
  appState.pickerTarget = undefined
  appState.styleLibrarySelected = undefined
  const animation = layoutAnimationFields.has(styleReferenceKey(input)) || Boolean(input.dataset.ssfAnimationPath)
  const openLibrary = (full: boolean) => void showPickerWindow("styles", "全部样式", 1100, 760, full)
  if (!fullscreen && mobilePortraitQuery.matches && animation && ["bdi", "bds"].includes(appState.archive?.format ?? "")) {
    const archive = appState.archive
    void import("./mobile-motion-picker.ts").then(({ openMobileMotionPicker }) => {
      if (appState.archive === archive && appState.stylePickerTarget === input) openMobileMotionPicker(input, () => openLibrary(true))
    }).catch(() => {
      if (appState.archive === archive && appState.stylePickerTarget === input) openLibrary(true)
    })
  }
  else openLibrary(fullscreen)
}

const animationStyleChoices = new WeakMap<HTMLInputElement, ReadonlyMap<string, string>>()

/** 样式属性引用动画编号；从样式卡中挑选，但不把样式编号写入动画字段。 */
export function openAnimationStylePicker(current: string, choices: ReadonlyMap<string, string>, commit: (animation: string) => void): void {
  if (!isEditing()) return
  const archive = appState.archive
  const revision = archive?.revision
  const input = document.createElement("input")
  input.value = [...choices].find(([, animation]) => animation === current)?.[0] ?? ""
  animationStyleChoices.set(input, choices)
  input.addEventListener("change", () => {
    const animation = choices.get(input.value)
    if (animation !== undefined && animation !== current && appState.archive === archive && archive?.revision === revision) commit(animation)
  })
  openStylePicker(input)
}

type StyleLibraryCache = {
  archive: SkinArchive
  signature: string
  session: string
  images: Map<string, () => string>
  bitmapKeys: Map<ImageBitmap, string>
  previews: Map<string, Promise<StyleLibraryPreview | undefined>>
  styles?: StyleLibraryPayload["styles"]
  imageList?: StyleLibraryPayload["images"]
  sounds?: StyleLibraryPayload["sounds"]
}
// 打开「全部样式」是高频操作：样式列表、预览和图片编码只依赖皮肤内容与主题方向，改动前反复打开都复用。
let styleLibraryCache: StyleLibraryCache | undefined

function memo(make: () => string): () => string {
  let value: string | undefined
  return () => value ??= make()
}

async function nativeStyleLibraryPayload(sliceBack: boolean): Promise<StyleLibraryPayload | undefined> {
  const target = appState.stylePickerTarget
  if (target?.dataset.ssfAnimationPath) return (await import("./ssf-animation-picker")).ssfAnimationLibraryPayload(target)
  if (target?.dataset.ssfImagePath) return sogouInspector?.ssfImageLibraryPayload(target)
  if (target?.dataset.ssfSound) return sogouInspector?.ssfSoundLibraryPayload(target)
  const imageSelection = Boolean(appState.pickerTarget?.selectImage)
  if (!appState.archive || !target && !imageSelection) return
  const source = appState.archive
  const revision = source.revision
  const key = target ? styleReferenceKey(target) : "FORE_STYLE"
  const styles = styleConfigDocument()
  const animations = target && animationStyleChoices.get(target)
  const animationOnly = Boolean(animations || layoutAnimationFields.has(key))
  const currentID = target?.value.split(",")[0]?.trim() ?? ""
  const targetType = source.format === "bda" ? target?.dataset.bdaStyleType : undefined
  const names = source.names()
  const ids = availableStyleIDs()
  if (styles && (source.format === "bdi" || source.format === "bds") && ids.some(id => styleKind(id, styles) === "anim")) {
    await loadAnimationInspector(source.format)
    if (source !== appState.archive || revision !== source.revision || target !== appState.stylePickerTarget) return
  }
  const resolver = visualResolver()
  const canAdd = canAddStyle()
  const signature = `${revision}|${theme.value}|${orientation.value}|${canAdd}`
  if (styleLibraryCache?.archive !== source || styleLibraryCache.signature !== signature) {
    styleLibraryCache = { archive: source, signature, session: crypto.randomUUID(), images: new Map(), bitmapKeys: new Map(), previews: new Map() }
  }
  const cache = styleLibraryCache
  const { session, images, bitmapKeys, previews } = cache
  const wireVisual = (visual: Visual | undefined): StyleLibraryVisual | null => {
    if (!visual) return null
    const { image, ...rest } = visual
    if (!image) return rest
    const bytes = visual.imagePath ? source.getBytes(visual.imagePath) : undefined
    const imageKey = bytes ? visual.imagePath! : bitmapKeys.get(image) ?? `bitmap:${bitmapKeys.size}`
    bitmapKeys.set(image, imageKey)
    if (!images.has(imageKey)) images.set(imageKey, memo(() => {
      if (bytes) return imageDataURL(bytes)
      const canvas = document.createElement("canvas")
      canvas.width = image.width
      canvas.height = image.height
      canvas.getContext("2d")?.drawImage(image, 0, 0)
      return canvas.toDataURL()
    }))
    return { ...rest, imageKey }
  }
  const valid = () => appState.archive === source && source.revision === revision
  appState.styleLibrarySession = {
    session,
    image: imageKey => valid() ? images.get(imageKey)?.() : undefined,
    preview: styleID => {
      if (!valid() || !ids.includes(styleID) || !resolver) return Promise.resolve(undefined)
      let preview = previews.get(styleID)
      if (!preview) {
        preview = (async () => {
          const animation = styleKind(styleID, styles) === "anim" && styles ? legacyInspector?.styleAnimationSources(styleID, styles) : undefined
          const particleVisuals: StyleLibraryPreview["particleVisuals"] = {}
          for (const id of animation?.particleIDs ?? []) particleVisuals[id] = wireVisual(await resolver.resolve(id, false).catch(() => undefined))
          const visuals = await Promise.all([false, true].map(pressed => resolver.resolve(styleID, pressed).catch(() => undefined)))
          return { session, styleID, visuals: visuals.map(wireVisual), particleVisuals,
            animationText: animation?.text, animationFiles: animation?.files, animationSections: animation?.sections }
        })().catch(() => undefined)
        previews.set(styleID, preview)
      }
      return preview
    },
  }
  const payload: StyleLibraryPayload = {
    session, sliceBack, imageSelection, initialImages: Boolean(target && appState.styleLibraryInitialImages),
    recentStyles: (appState.recentStyles.get(source)?.get(recentStyleScope()) ?? []).filter(id => ids.includes(id)),
    editable: isEditing() && !target?.disabled,
    canAdd: canAdd && !animationOnly, animationOnly, soundOnly: key === "SOUND_STYLE",
    foreground: styleReferenceForeground(key),
    kind: animationOnly ? "anim" : styleKindForKey(key), currentID,
    imagesCompatible: !animationOnly && (!targetType || targetType === "image"),
    replaceReferences: Boolean(currentID && currentID !== "0" && !imageSelection && !animations),
    applyToStyle: Boolean(currentID && ids.includes(currentID) && (!targetType || bdaEditor?.bdaStyleRef(currentID)?.type === "image")),
    bitmaps: {}, animationText: "", animationFiles: {}, particleVisuals: {}, styles: [], images: [], sounds: [],
  }
  if (payload.soundOnly) {
    payload.sounds = cache.sounds ??= ids.flatMap(styleID => {
      const filename = styleSoundFile(styleID, styles)
      return filename ? [{ styleID, filename, playable: Boolean(soundPathForFilename(names, theme.value, orientation.value, filename)) }] : []
    })
    return payload
  }
  // 只在发送时按引用字段筛选，缓存保持完整。
  const compatible = (styleID: string, kind: string) => imageSelection ? kind === "image" : !targetType || bdaEditor?.bdaStyleRef(styleID)?.type === targetType
  const setCards = (styles: StyleLibraryPayload["styles"], imageList: StyleLibraryPayload["images"]) => {
    payload.styles = styles.flatMap(style => {
      const animation = animations?.get(style.styleID)
      if ((animationOnly && style.kind !== "anim") || (animations && animation === undefined)) return []
      return [{ ...style, compatible: compatible(style.styleID, style.kind),
        summary: animation === undefined ? style.summary : `动画 ${animation}` }]
    })
    if (!animationOnly) payload.images = imageList
    return payload
  }
  if (cache.styles && cache.imageList) return setCards(cache.styles, cache.imageList)
  const imageCategories = new Map<string, Set<string>>()
  const categories = styleLibraryCategories()
  cache.styles = ids.map(styleID => {
    const uses = categories.get(styleID) ?? new Set<string>()
    const imagePaths = [false, true].flatMap(pressed => resolver?.imagePath?.(styleID, pressed) ?? [])
    for (const path of imagePaths) {
      const merged = imageCategories.get(path) ?? new Set<string>()
      for (const category of uses) merged.add(category)
      imageCategories.set(path, merged)
    }
    const kind = styleKind(styleID, styles)
    const sound = styleSoundFile(styleID, styles)
    return {
      styleID, label: stylePickerLabel(styleID), kind, categories: [...uses], imagePaths, visuals: [],
      info: styles?.get(`STYLE${styleID}`, "INFO")?.trim() || undefined,
      compatible: true,
      summary: kind === "anim" && styles ? legacyInspector?.styleAnimationSummary(styleID, styles) : undefined,
      textVisuals: kind === "text" ? [false, true].map(pressed => resolver?.resolveStyleText?.(styleID, pressed) ?? resolver?.resolveText(styleID, pressed)) : undefined,
      sound, soundPlayable: Boolean(sound && soundPathForFilename(names, theme.value, orientation.value, sound)),
    }
  })
  cache.imageList = resourceImagePaths(names, theme.value, orientation.value).map(path => {
    if (!images.has(path)) images.set(path, memo(() => imageDataURL(source.getBytes(path)!)))
    return { path, categories: [...imageCategories.get(path) ?? []] }
  })
  return setCards(cache.styles, cache.imageList)
}

export async function emitStyleLibrary(sliceBack = false): Promise<void> {
  const payload = await nativeStyleLibraryPayload(sliceBack)
  if (payload) await emitToPicker("style-library-data", payload)
}

export async function emitStyleLibraryPreview(request: { session: string; styleID: string }): Promise<void> {
  const session = appState.styleLibrarySession
  if (session?.session !== request.session) return
  const preview = await session.preview(request.styleID)
  if (appState.styleLibrarySession === session) await emitToPicker("style-library-preview-data", preview ?? { ...request, visuals: [], particleVisuals: {} })
}

export async function emitStyleLibraryImage(request: { session: string; key: string }): Promise<void> {
  const session = appState.styleLibrarySession
  if (session?.session === request.session) await emitToPicker("style-library-image-data", { ...request, dataURL: session.image(request.key) })
}

/** 弹窗里的新建：有可写的引用目标就应用并打开编辑器（关窗），否则留在弹窗里刷新。 */
export function addStyleFromLibrary(): void {
  const id = addStyle()
  if (!id) return
  const target = appState.stylePickerTarget
  if (target && !target.disabled) {
    appState.styleLibrarySelected = { styleID: id }
    applyStyleLibrarySelection()
    openStyleReferenceEditor(id)
  } else void emitStyleLibrary()
}
