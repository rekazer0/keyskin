import { confirmDeletion } from "./ask"
import { type StyleImagePickerTarget, type SoundEntry } from "./types"
import { appState } from "./state"
import { source, mobileLayoutQuery, mobilePortraitQuery, keySoundBuffers, releaseKeySound } from "./canvas-interaction"
import { openImagePickerList, openImageSlicePicker, pickableImagePaths } from "./picker-entry"
import { type BdaStyleRef } from "../bda.ts"
import { updateBdaRefs } from "./key-inspector"
import { isEditing, commitText, updateDirty, commitBytes } from "./edit-history"
import { visualResolver } from "./document-context"
import { logoImageFolder, resourceImagePaths } from "../resources.ts"
import { theme, orientation, resourceName, resourceMeta, imageResourceDetail, styleResourceDetail, styleDetailPreviews, styleDetailFields, styleDetailNormal, styleDetailHighlighted, resourceListView, resourceDetail, resourceInspector, tileModeButtons, resourceGallery, resourceCategory, resourceSearch, resourceListTitle, resourceCount, resourceUploadButton, resourceSelectionActions, imageResourcePreview, soundResourceDetail, resourceDownloadButton, resourceRenameButton, resourceDeleteButton, resourceUploadInput, sourceName } from "./dom"
import { selectFile } from "./navigation"
import { populateTileInspector, drawAtlas, ensureTileEditing, loadTiles, syncAtlasWorkspace, setDrawingTile } from "./tile-editing-entry"
import { styleConfigPath, setSourceValue, scrollSelectedSource } from "./config-context"
import { IniDocument } from "../ini.ts"
import { bdaEditor, palmInspector, legacyInspector, loadAnimationInspector } from "./format-modules"
import { drawVisualPreview, parseColor, retinaThumbnail, thumbnailRecycler, type VisualResolver } from "../atlas.ts"
import { argbColor } from "../native-scene.ts"
import { translatedConfigLabel } from "./document-inspector"
import { refreshPreview } from "./preview-render"
import { soundPathForFilename, soundResourcePaths, SOUND_ACCEPT, isSoundPath } from "../sound-paths.ts"
import { availableStyleIDs, canAddStyle, styleKind, styleConfigDocument, styleSoundFile } from "./style-document"
import { addStyle, duplicateStyle, removeStyleIDs, styleLibraryCategories } from "./style-picker"
import { styleUsages } from "./style-references"
import { SXI_SKIN_PATH } from "./skin-path"
import { asObject, type JsonObject } from "../json-value.ts"
import { pngObjectURL } from "../image-preview"
import { hideImageWorkspace, pngImage, showImage, showError, showStatus } from "./file-operations"
import { updateInspectorView, updateSourceHighlight } from "./source-panel"
import { previewStyleAnimation } from "./animation-entry"
import { configField } from "./config-value-control"
import { field, section as sectionNode } from "./property-rows"
import { baiduTypographyRows } from "./text-styles"
import { keySoundSample } from "./style-card-preview"
import { imageResourceCard, styleAddCard, styleCard, styleCategory, styleMatches, styleTypeOptions, textStylePreview, textStyleSample } from "../style-card"
import { isStyleAnimationField, STYLE_ANIM_FIELDS } from "../style-animation-fields.ts"
import { bindListActionKeys, emptyState, listToolbar } from "../dom-element.ts"
import { releaseOnRemove } from "../dom-lifecycle.ts"
import { appendResourceCards, clearResourceWindow } from "./resource-grid-window"
import { bindResourceCard, selectGalleryItem, syncResourceSelection } from "./resource-gallery"
import { replaceResourceFile } from "./resource-transfer"
import type { Change } from "../history"
import { renderResourceCatalogSearch, renderStyleFilters, resourceStyleMatchesUsage, sortResources, updateResourcePage } from "./resource-page"
import { renderSoundLibrary } from "./sound-library"

export function openStyleImageResourceChooser(target: StyleImagePickerTarget): void {
  appState.resourcePickerSelect = undefined
  appState.pickerTarget = target
  openImagePickerList()
}

export function openImageResourceChooser(onSelect: (resourceID: string) => void): void {
  appState.pickerTarget = undefined
  appState.resourcePickerSelect = onSelect
  openImagePickerList()
}

export function replaceBdaStyleImage(ref: BdaStyleRef, highlighted: boolean): void {
  if (ref.type !== "image" || !isEditing()) return
  const archive = appState.archive
  const path = bdaEditor?.currentBdaAppearance()?.path
  openImageResourceChooser(resourceID => {
    if (appState.archive !== archive || bdaEditor?.currentBdaAppearance()?.path !== path || !isEditing()) return
    const property = highlighted ? "HL_IMG" : "NM_IMG"
    if (updateBdaRefs([ref], property, resourceID) && appState.resourceConfigActive) void renderStyleResourceDetail()
  })
}

function editBdaStyleImageSlice(ref: BdaStyleRef, highlighted: boolean): void {
  const info = bdaEditor?.currentBdaAppearance()
  const style = ref.type === "image" ? info?.appearance.imageStyles.get(ref.key) : undefined
  const atom = highlighted ? style?.highlightImage : style?.normalImage
  const resourceID = atom?.resource?.resourceID.replace(/\.png$/i, "")
  if (!info || !resourceID) return
  const path = resourceImagePaths(appState.archive?.names() ?? [], theme.value, orientation.value)
    .find((candidate) => candidate.split("/").pop()?.replace(/\.png$/i, "") === resourceID)
  if (!path) return
  const { selectedPath, selectedStyleID, styleReturnPath, styleReturnCandidate } = appState
  const archive = appState.archive
  void ensureTileEditing().then(() => {
    if (appState.archive !== archive) return
    selectFile(info.path, "overview", "image")
    appState.bdaSliceReturn = { path: selectedPath, styleID: selectedStyleID, styleReturnPath, styleReturnCandidate }
    selectResourceImage(path)
    appState.selectedTileIndex = appState.bdaTileUsages.find((usage) =>
      usage.ref.type === ref.type && usage.ref.key === ref.key && usage.highlighted === highlighted)?.index
      ?? appState.selectedTileIndex
    populateTileInspector()
    drawAtlas()
  }).catch((error) => showError(error, "加载切片编辑器"))
}

export function chooseStyleImageSlice(property: "NM_IMG" | "HL_IMG", editSlice: boolean): void {
  if (!isEditing() || styleDetailPreviews.hidden) return
  if (appState.archive?.format === "bda") {
    const ref = { type: "image", key: Number(appState.selectedStyleID) } as const
    if (editSlice) editBdaStyleImageSlice(ref, property === "HL_IMG")
    else replaceBdaStyleImage(ref, property === "HL_IMG")
    return
  }
  const target = styleSectionTarget(appState.selectedStyleID, property)
  const image = appState.archive?.format === "sxi"
    ? palmInspector!.palmStyleImage(appState.selectedStyleID, property === "HL_IMG")
    : styleConfigDocument()?.get(`STYLE${appState.selectedStyleID}`, property)
  const current = image?.split(",")[0]?.trim()
  const imagePath = resourceImagePaths(appState.archive?.names() ?? [], theme.value, orientation.value)
    .find((candidate) => candidate.split("/").pop()?.replace(/\.png$/i, "") === current)
  appState.stylePickerTarget = undefined
  if (imagePath && target) openImageSlicePicker(imagePath, target)
  else if (target) openStyleImageResourceChooser(target)
}

function styleSectionTarget(styleID: string, property: "NM_IMG" | "HL_IMG"): StyleImagePickerTarget | undefined {
  const path = styleConfigPath()
  // A Palm style's images are written in skin.json by its id (image-pickers.ts).
  if (appState.archive?.format === "sxi") return palmInspector!.palmStylePointer(styleID) ? { source: "BACK_STYLE", property, path, sections: [`STYLE${styleID}`] } : undefined
  if (!appState.archive?.isText(path)) return
  return {
    source: "BACK_STYLE",
    property,
    document: IniDocument.parse(appState.archive.getText(path)),
    path,
    sections: [`STYLE${styleID}`],
  }
}

async function renderStyleImagePreviews(resolver: VisualResolver | undefined, id: string | undefined): Promise<void> {
  styleDetailPreviews.hidden = id === undefined
  if (id === undefined) return
  for (const button of styleDetailPreviews.querySelectorAll("button")) button.disabled = !isEditing()
  if (!resolver) return
  const { archive, selectedStyleID, selectedPath } = appState
  const visuals = await Promise.all([false, true].map(highlighted => resolver.resolve(id, highlighted).catch(() => undefined)))
  if (appState.archive !== archive || appState.selectedStyleID !== selectedStyleID || appState.selectedPath !== selectedPath) return
  drawVisualPreview(retinaThumbnail(styleDetailNormal, 128, 88), [visuals[0]], false)
  drawVisualPreview(retinaThumbnail(styleDetailHighlighted, 128, 88), [visuals[1]], false)
}

/** The library, the animation workspace and the reference editor share these fields. */
export async function renderStyleResourceDetail(embedded?: {
  container: HTMLElement; id: string; refresh(): void
  textIndex?: number
  draft?: { ini?: IniDocument; palm?: JsonObject; animated: boolean }
}): Promise<void> {
  const styleID = embedded?.id ?? appState.selectedStyleID
  const fieldsHost = embedded?.container ?? styleDetailFields
  const draft = embedded?.draft
  const appearancePart = bdaEditor?.bdaAppearancePart(appState.selectedPath)
  const appearanceInfo = bdaEditor?.currentBdaAppearance()
  if (!embedded && appState.archive?.format === "bda" && appearancePart?.kind === "styles" && appearanceInfo && styleID) {
    const type = appearancePart.group === "imageStyles" ? "image" : appearancePart.group === "textStyles" ? "text" : "color"
    const ref: BdaStyleRef = { type, key: Number(styleID) }
    resourceName.textContent = `STYLE ${styleID}`
    resourceMeta.textContent = appearancePart.group
    imageResourceDetail.hidden = true
    styleResourceDetail.hidden = appState.inspectorTab === "source"
    soundResourceDetail.hidden = true
    const resolver = visualResolver()
    bdaEditor?.renderBdaStyleEditor(fieldsHost, {
      appearance: appearanceInfo.appearance,
      ref,
      resolver,
      editable: isEditing(),
      onStyleChange: (styleRef, property, value) => { if (updateBdaRefs([styleRef], property, value) && appState.resourceConfigActive) void renderStyleResourceDetail() },
      onEditSlice: editBdaStyleImageSlice,
    })
    return renderStyleImagePreviews(resolver, type === "image" ? bdaEditor!.bdaStyleID(ref) : undefined)
  }
  const path = styleConfigPath()
  const palm = appState.archive?.format === "sxi" ? palmInspector!.palmStylePointer(styleID) : undefined
  const stylesDocument = palm ? undefined : draft?.ini ?? styleConfigDocument()
  if (!styleID || !stylesDocument && !palm) return
  const section = `STYLE${styleID}`
  const existing = stylesDocument?.entries(section) ?? []
  const kind = (draft?.animated ?? Boolean(embedded)) ? "anim" : styleKind(styleID, stylesDocument)
  const animated = kind === "anim"
  const textStyle = styleCategory(kind) === "text"
  const empty = kind === "empty"
  const resolver = embedded || animated ? undefined : visualResolver()
  const textPreview = resolver && kind === "text" ? textStylePreview(resolver, styleID) : undefined
  if (!embedded) {
    resourceName.textContent = section
    resourceMeta.textContent = palm ? `${SXI_SKIN_PATH} · ${palm.join(".")}` : path
    imageResourceDetail.hidden = true
    styleResourceDetail.hidden = appState.inspectorTab === "source"
    soundResourceDetail.hidden = true
    fieldsHost.replaceChildren()
    if (kind === "image" || empty) {
      const archive = appState.archive
      await renderStyleImagePreviews(resolver, styleID)
      if (appState.archive !== archive || appState.selectedStyleID !== styleID || styleConfigPath() !== path) return
    } else styleDetailPreviews.hidden = true
  }
  if (palm) {
    const target = animated ? [...palm, "s_5"] : palm
    const group = palmInspector!.renderSxiGroup(animated ? "动画" : "样式", [{
      targets: [target],
      draft: draft?.palm && embedded ? { skin: draft.palm, refresh: embedded.refresh } : undefined,
      expect: animated ? palmInspector!.PALM_ANIMATION_EVENTS.map(([key]) => key) : undefined,
      only: animated ? palmInspector!.PALM_ANIMATION_EVENTS.map(([key]) => key) : kind === "image" ? ["s_2"]
        : kind === "sound" ? ["s_4"] : textStyle ? ["s_1", "s_3"] : undefined,
    }], { code: target.slice(1).join("."), typographyPreview: !textPreview })
    fieldsHost.replaceChildren(...textPreview ? [textPreview] : [], ...group ? [group] : [])
    return
  }
  if (!stylesDocument) return
  const archive = appState.archive!
  if (animated && !legacyInspector && (archive.format === "bdi" || archive.format === "bds")) {
    try {
      await loadAnimationInspector(archive.format)
    } catch (error) {
      showError(error, "加载动画样式")
      return
    }
    if (appState.archive !== archive || styleConfigPath() !== path || !embedded && appState.selectedStyleID !== styleID) return
  }
  fieldsHost.replaceChildren(...textPreview ? [textPreview] : [], ...animated && (!embedded || draft) ? legacyInspector?.styleAnimationPlayers(styleID, stylesDocument) ?? [] : [])
  const fontKeys = ["FONT_NAME", "FONT_SIZE", "FONT_WEIGHT", "FONT_CLEARTYPE"]
  const colorKeys = ["NM_COLOR", "HL_COLOR", "BORDER_COLOR", "BORDER_SIZE"]
  const contentKeys = ["SHOW", "INFO"]
  const textKeys = [...fontKeys, ...colorKeys]
  const isSound = (key: string) => key.endsWith("SOUND_PATH")
  const isExtraText = (key: string) => /^(?:FONT(?:_|$)|BORDER_|BOLD$|ITALIC$|UNDERLINE$|STRIKE)/.test(key)
  const keys = [...new Set([...contentKeys, "PRESS_SOUND_PATH", ...STYLE_ANIM_FIELDS, ...existing.map(({ key }) => key)])]
    .filter(key => animated ? isStyleAnimationField(key) : kind === "sound" ? isSound(key)
      : textStyle ? contentKeys.includes(key) || isExtraText(key) : empty && key !== "NM_IMG" && key !== "HL_IMG")
  const groups = [
    ["content", "内容与说明", (key: string) => contentKeys.includes(key)],
    ["typography", "文字", isExtraText],
    ["animation", "动画", isStyleAnimationField],
    ["sound", "音效", isSound],
    ["advanced", "扩展", () => true],
  ] as const
  const groupRows = new Map<string, HTMLElement[]>(groups.map(([id]) => [id, []]))
  const files = kind === "sound" || empty ? currentSoundEntries().map((entry) => entry.filename) : []
  const write = (key: string, next: string) => {
    if (draft?.ini && embedded) {
      if (draft.ini.set(section, key, next)) embedded.refresh()
      return
    }
    if (!appState.archive?.isText(path) || !isEditing()) return
    const current = IniDocument.parse(appState.archive.getText(path))
    const before = current.toString()
    if (current.get(section, key) === undefined && !next) return
    if (!current.set(section, key, next)) return
    commitText(path, before, current.toString())
    if (!embedded) setSourceValue(current.toString())
    refreshPreview()
    if (embedded) embedded.refresh()
    else void renderStyleResourceDetail()
    updateDirty()
  }
  if (textStyle || empty) {
    groupRows.get("typography")!.push(...baiduTypographyRows(key => [stylesDocument.get(section, key) ?? ""], write, textKeys, isEditing(), "", { sample: stylesDocument.get(section, "SHOW"), showPreview: !textPreview && kind !== "color" }))
  }
  const textIndex = embedded?.textIndex ?? 1
  for (const key of keys) {
    if (textKeys.includes(key)) continue
    const label = key === "SHOW" ? `显示文字${textIndex > 1 ? textIndex : ""}` : translatedConfigLabel(key)
    const value = stylesDocument.get(section, key) ?? ""
    const commit = (next: string) => write(key, next)
    const options = { key, label, commit, rowKey: [path, section, key] }
    let row: HTMLElement
    if (key.endsWith("SOUND_PATH")) {
      const sample = keySoundSample(value || undefined, soundPathForFilename(archive.names(), theme.value, orientation.value, value))
      row = field({ ...options, spec: { kind: "sound", value, files, sample } })
    } else {
      // 百度配置值的类型化控件（颜色、开关……）。
      row = configField(section, key, label, value, isEditing(), commit, options.rowKey) ?? field({ ...options, spec: { kind: "text", value } })
      legacyInspector?.decorateStyleAnimationField(row, styleID, key, value, !draft)
    }
    groupRows.get(groups.find(([, , matches]) => matches?.(key))![0])!.push(row)
  }
  for (const [id, title] of groups) {
    const rows = groupRows.get(id)!
    if (!rows.length) continue
    const group = sectionNode(title, rows)
    group.dataset.styleDetailGroup = id
    fieldsHost.append(group)
  }
  if (!embedded && mobilePortraitQuery.matches && kind === "image" && !fieldsHost.childElementCount) {
    const note = document.createElement("p")
    note.className = "ui-field-note mobile-style-detail-hint"
    note.textContent = "点按上方预览可更换正常或按下状态的图片切片"
    fieldsHost.append(note)
  }
}

export function selectStyleResource(styleID: string): void {
  source.commit()
  let galleryID = `STYLE${styleID}`
  if (appState.archive?.format === "bda") {
    const part = bdaEditor?.bdaAppearancePart(appState.selectedPath)
    const appearance = bdaEditor?.currentBdaAppearance()?.appearance
    if (part?.kind !== "styles" || !appearance) return
    const styles = part.group === "imageStyles"
      ? appearance.imageStyles
      : part.group === "textStyles"
        ? appearance.textStyles
        : appearance.colorStyles
    if (!styles.has(Number(styleID))) return
    if (usesResourceStyleCategories()) galleryID = `STYLE${bdaEditor!.bdaStyleID({ type: part.group === "imageStyles" ? "image" : part.group === "textStyles" ? "text" : "color", key: Number(styleID) })}`
  } else if (!availableStyleIDs().includes(styleID)) return
  appState.selectedStyleID = styleID
  resourceListView.hidden = !document.body.classList.contains("style-workspace")
  selectGalleryItem(galleryID)
  resourceDetail.hidden = false
  resourceInspector.scrollTop = 0
  void renderStyleResourceDetail()
  updateInspectorView()
  updateSourceHighlight()
  scrollSelectedSource()
}

export function selectResourceImage(path: string): void {
  if (!appState.archive?.isImage(path)) return
  appState.selectedResourcePath = path
  appState.selectedResourceGalleryPath = path
  imageResourcePreview.hidden = true
  resourceListView.hidden = true
  resourceDetail.hidden = false
  resourceInspector.scrollTop = 0
  resourceName.textContent = path.split("/").pop() ?? path
  resourceMeta.textContent = path
  imageResourceDetail.hidden = false
  styleResourceDetail.hidden = true
  appState.tileMode = "select"
  tileModeButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.tileMode === appState.tileMode)))
  showImage(path)
  loadTiles(path)
  if (appState.slices.length && (document.body.classList.contains("resource-workspace") || mobileLayoutQuery.matches)) {
    appState.selectedTileIndex = appState.slices[0].index
    populateTileInspector()
    drawAtlas()
  }
  syncAtlasWorkspace()
  selectGalleryItem(path)
}

function listHeader(title: string, count: number): void {
  resourceListTitle.textContent = title
  resourceCount.textContent = String(count)
  resourceSearch.setAttribute("aria-label", `搜索${title}`)
  resourceCategory.parentElement!.hidden = true
  updateResourcePage(title, count)
}

function setUploadAction(label: string): void {
  const caption = resourceUploadButton.querySelector("span:last-child")
  if (caption) caption.textContent = label
  resourceUploadButton.setAttribute("aria-label", label)
  resourceUploadButton.removeAttribute("title")
}

function browsingResources(): boolean {
  return document.body.classList.contains("resource-workspace")
}

function usesResourceStyleCategories(): boolean {
  return browsingResources() || mobileLayoutQuery.matches || appState.resourceConfigActive
}

function styleGalleryEmptyState(category: string, query: string): HTMLElement {
  if (appState.resourcePageStatistics?.types[category]) {
    return query ? emptyState("search-x", "无搜索结果") : emptyState("search-x", "没有符合筛选条件的样式")
  }
  const type = category === "all" ? "" : styleTypeOptions.find(([value]) => value === category)?.[1] ?? ""
  return emptyState("layers", `暂无${type}样式`)
}

function sameTextPreview(resolver: VisualResolver, id: string): boolean {
  return JSON.stringify(resolver.resolveText(id, false)) === JSON.stringify(resolver.resolveText(id, true))
}

function sameStylePreview(id: string, styles: IniDocument | undefined): boolean {
  const imageRef = (value: unknown) => typeof value === "string" ? value.trim().replace(/\s*,\s*/g, ",") : undefined
  if (styles) {
    const section = `STYLE${id}`
    const normal = styles.get(section, "NM_IMG")
    const color = styles.get(section, "NM_COLOR")
    return imageRef(normal) === imageRef(styles.get(section, "HL_IMG") ?? normal)
      && parseColor(color)?.toLowerCase() === parseColor(styles.get(section, "HL_COLOR") ?? color)?.toLowerCase()
  }
  const style = palmInspector!.palmStyle(id)
  const image = asObject(style?.s_2)
  const fill = asObject(style?.s_1)
  return imageRef(image?.normal) === imageRef(image?.hl ?? image?.normal)
    && (fill?.for_back !== true || argbColor(fill.c_normal)?.toLowerCase() === argbColor(fill.c_hl ?? fill.c_normal)?.toLowerCase())
}

function prepareStyleGalleryShell(count: number): void {
  listHeader("样式", count)
  resourceUploadButton.hidden = true
  resourceDownloadButton.hidden = true
  resourceDeleteButton.hidden = true
  soundResourceDetail.hidden = true
  resourceListView.hidden = Boolean(appState.selectedStyleID) && !document.body.classList.contains("style-workspace")
  resourceDetail.hidden = !appState.selectedStyleID
  resourceGallery.setAttribute("role", "listbox")
  resourceGallery.setAttribute("aria-label", "样式")
}

async function renderStyleResourceGallery(galleryCanvas: ReturnType<typeof thumbnailRecycler>): Promise<void> {
  if (appState.archive?.format === "bda") {
    await renderBdaStyleResourceGallery(galleryCanvas)
    return
  }
  const stylesDocument = styleConfigDocument()
  if (!appState.archive || !stylesDocument && appState.archive.format !== "sxi") return
  renderStyleFilters()
  const query = resourceSearch.value.trim().toLowerCase()
  const category = usesResourceStyleCategories() ? appState.resourceStyleType : resourceCategory.value
  // What a style says about itself: INFO / SHOW in default.css, a Palm style's text (`s_1.text`).
  const notes = (styleID: string) => stylesDocument
    ? stylesDocument.entries(`STYLE${styleID}`).filter((entry) => entry.key === "INFO" || entry.key === "SHOW").map((entry) => entry.value)
    : [String(asObject(palmInspector!.palmStyle(styleID)?.s_1)?.text ?? "")]
  const categories = appState.styleUsageFilter !== "all" ? styleLibraryCategories() : undefined
  const styleIDs = sortResources(availableStyleIDs().filter((styleID) => {
    if (!resourceStyleMatchesUsage(styleID)) return false
    return styleMatches({
      kind: category === "all" ? "all" : styleKind(styleID, stylesDocument),
      categories: categories?.get(styleID) ?? [],
      search: query ? [styleID, ...notes(styleID), styleSoundFile(styleID, stylesDocument)].join(" ") : "",
    }, category, appState.styleUsageFilter, query)
  }))
  const archive = appState.archive
  if (!legacyInspector && (archive.format === "bdi" || archive.format === "bds") &&
      styleIDs.some(id => styleKind(id, stylesDocument) === "anim")) {
    await loadAnimationInspector(archive.format)
    if (appState.archive === archive && appState.resourceConfigActive && appState.resourceInspectorMode === "style" && !appState.resourceCatalog) renderResourceInspector()
    return
  }
  prepareStyleGalleryShell(styleIDs.length)
  const resolver = visualResolver()
  if (!resolver) return
  const editable = canAddStyle() && isEditing()
  styleListToolbar.hidden = !editable
  const names = appState.archive.names()
  appendResourceCards(styleIDs.map(id => `STYLE${id}`), index => {
    const styleID = styleIDs[index]
    const kind = styleKind(styleID, stylesDocument)
    const soundFilename = kind === "sound" ? styleSoundFile(styleID, stylesDocument) : undefined
    const soundPath = soundFilename ? soundPathForFilename(names, theme.value, orientation.value, soundFilename) : undefined
    const button = styleCard({
      id: styleID, label: `STYLE${styleID}`, kind,
      stateLayout: (kind === "text" ? sameTextPreview(resolver, styleID) : sameStylePreview(styleID, stylesDocument)) ? "single" : "joined",
      info: stylesDocument?.get(`STYLE${styleID}`, "INFO")?.trim() || undefined,
      canvas: galleryCanvas,
      draw: async (canvas, highlighted) => {
        if (kind === "text") await textStyleSample(canvas, resolver, styleID, highlighted)
        else drawVisualPreview(canvas, [await resolver.resolve(styleID, highlighted).catch(() => undefined)], false)
      },
      animation: () => kind === "anim" && stylesDocument ? legacyInspector?.styleAnimationPlayers(styleID, stylesDocument, true) ?? [] : [],
      summary: kind === "anim" && stylesDocument ? legacyInspector?.styleAnimationSummary(styleID, stylesDocument) : undefined,
      sound: kind === "sound" ? () => keySoundSample(soundFilename, soundPath) : undefined,
    })
    button.classList.add("resource-item", "style-resource-item")
    button.dataset.path = `STYLE${styleID}`
    if (kind === "anim") button.addEventListener("mouseenter", () => previewStyleAnimation([styleID]))
    bindResourceCard(button, `STYLE${styleID}`, () => selectStyleResource(styleID), () => {
      if (document.body.classList.contains("style-workspace")) selectStyleResource(styleID)
    })
    return button
  }, editable ? styleAddCard(() => {
    const id = addStyle()
    if (id) showStyle(id)
  }) : undefined)
  if (!styleIDs.length) resourceGallery.prepend(styleGalleryEmptyState(category, query))
  syncResourceSelection()
  if (!appState.selectedStyleID && document.body.classList.contains("style-workspace") && styleIDs.length) selectStyleResource(styleIDs[0])
}

// 新建在网格末尾；复制与删除集中在工具条，快捷键共用同一动作。
const styleListToolbar = listToolbar({
  duplicate: { label: "复制样式", run: () => {
    const id = appState.selectedStyleID && duplicateStyle(appState.selectedStyleID)
    if (id) showStyle(id)
  } },
  remove: { label: "删除样式", run: async () => {
    const archive = appState.archive
    const revision = archive?.revision
    const ids = appState.selectedResourceGalleryPaths.map(path => path.replace(/^STYLE/, ""))
    if (!ids.length || !await confirmDeletion(`删除 ${ids.length} 个样式？`) || appState.archive !== archive || archive?.revision !== revision) return
    if (removeStyleIDs(ids)) renderResourceInspector()
  } },
})
styleListToolbar.hidden = true
resourceSelectionActions.append(styleListToolbar)
bindListActionKeys(resourceGallery, resourceSelectionActions)

/** 新建或复制出的样式：重画列表并选中它。 */
export function showStyle(styleID: string): void {
  appState.selectedResourceGalleryPath = `STYLE${styleID}`
  appState.selectedResourceGalleryPaths = [appState.selectedResourceGalleryPath]
  renderResourceInspector()
  selectStyleResource(styleID)
}

async function renderBdaStyleResourceGallery(galleryCanvas: ReturnType<typeof thumbnailRecycler>): Promise<void> {
  const info = bdaEditor?.currentBdaAppearance()
  const part = bdaEditor?.bdaAppearancePart(appState.selectedPath)
  if (!info || part?.kind !== "styles") return
  const definitions = {
    imageStyles: { type: "image", styles: info.appearance.imageStyles },
    textStyles: { type: "text", styles: info.appearance.textStyles },
    colorStyles: { type: "color", styles: info.appearance.colorStyles },
  } as const
  const definition = definitions[part.group]
  const sharedCategories = usesResourceStyleCategories()
  const group = styleCategory(definition.type)
  const category = sharedCategories ? appState.resourceStyleType : group
  renderStyleFilters(group)
  resourceCategory.dataset.styleCategories = "bda"
  resourceCategory.replaceChildren(...bdaEditor!.bdaAppearanceStyleGroups.map(([value, label]) => new Option(label, value)))
  resourceCategory.value = group === "text" ? "textStyles" : "imageStyles"
  const query = resourceSearch.value.trim().toLowerCase()
  const categories = appState.styleUsageFilter !== "all" ? styleLibraryCategories() : undefined
  const entries = sortResources((sharedCategories ? Object.values(definitions) : Object.values(definitions).filter(({ type }) => styleCategory(type) === group)).flatMap(({ type, styles }) =>
    [...styles.keys()].map(key => ({ type, key }))).filter(ref => styleMatches({ kind: ref.type, categories: categories?.get(bdaEditor!.bdaStyleID(ref)) ?? [], search: String(ref.key) }, category, appState.styleUsageFilter, query)), ref => String(ref.key))
  prepareStyleGalleryShell(entries.length)
  const resolver = visualResolver()
  const choose = (ref: BdaStyleRef) => {
    const nextGroup = ref.type === "image" ? "imageStyles" : ref.type === "text" ? "textStyles" : "colorStyles"
    const current = bdaEditor?.bdaAppearancePart(appState.selectedPath)
    if (current?.kind !== "styles" || nextGroup !== current.group) {
      appState.selectedBdaStyleGroup = nextGroup
      appState.selectedPath = bdaEditor!.bdaAppearanceStylePath(nextGroup)
      sourceName.textContent = `${info.path} · ${nextGroup} · 解码源码`
    }
    selectStyleResource(String(ref.key))
  }
  appendResourceCards(entries.map(ref => `STYLE${sharedCategories ? bdaEditor!.bdaStyleID(ref) : ref.key}`), index => {
    const ref = entries[index]
    const image = info.appearance.imageStyles.get(ref.key)
    const color = info.appearance.colorStyles.get(ref.key)
    const id = bdaEditor!.bdaStyleID(ref)
    const merged = ref.type === "text" ? resolver && sameTextPreview(resolver, id)
      : ref.type === "image" ? JSON.stringify(image?.normalImage) === JSON.stringify(image?.highlightImage ?? image?.normalImage)
      : (color?.normalColor ?? 0) === (color?.highlightColor ?? color?.normalColor ?? 0)
    const button = styleCard({
      id, label: `STYLE ${ref.key}`, kind: ref.type,
      stateLayout: merged ? "single" : "joined",
      canvas: galleryCanvas,
      draw: async (canvas, highlighted) => {
        if (ref.type === "text" && resolver) await textStyleSample(canvas, resolver, id, highlighted)
        else drawVisualPreview(canvas, [await resolver?.resolve(id, highlighted).catch(() => undefined)], false)
      },
    })
    button.classList.add("resource-item", "style-resource-item")
    bindResourceCard(button, `STYLE${sharedCategories ? bdaEditor!.bdaStyleID(ref) : ref.key}`, () => choose(ref), () => {
      if (document.body.classList.contains("style-workspace")) choose(ref)
    })
    return button
  })
  if (!entries.length) resourceGallery.append(styleGalleryEmptyState(category, query))
  syncResourceSelection()
  if (!appState.selectedStyleID && document.body.classList.contains("style-workspace") && entries.length) choose(entries[0])
}

export function currentSoundEntries(): SoundEntry[] {
  if (!appState.archive) return []
  const names = appState.archive.names()
  // 搜狗的音效都放在 default/ 下。
  const paths = appState.archive.format === "ssf"
    ? names.filter((path) => path.startsWith("default/") && !path.slice(8).includes("/") && isSoundPath(path)).sort()
    : soundResourcePaths(names, theme.value, orientation.value)
  return paths.map((path) => {
    const filename = path.split("/").pop() ?? path
    return {
      id: `file:${path}`,
      label: filename,
      filename,
      path,
      usage: path.split("/").slice(0, -1).join("/"),
    }
  })
}

function renderSoundResourceGallery(): void {
  const archive = appState.archive
  if (!archive) return
  const entries = currentSoundEntries()
  const desktop = browsingResources()
  listHeader("音效", entries.length)
  resourceUploadInput.accept = SOUND_ACCEPT
  resourceUploadButton.hidden = !desktop
  if (desktop) setUploadAction("添加")
  resourceDownloadButton.hidden = true
  resourceDownloadButton.title = "下载选中按键音效"
  resourceDownloadButton.setAttribute("aria-label", resourceDownloadButton.title)
  resourceDeleteButton.hidden = true
  resourceRenameButton.hidden = true
  resourceListView.hidden = false
  imageResourceDetail.hidden = true
  styleResourceDetail.hidden = true
  renderSoundLibrary(entries, updateResourceActionButtons, desktop ? soundResourceDetail : undefined)
  soundResourceDetail.hidden = !desktop
  resourceDetail.hidden = !desktop
}

export function renderResourceInspector(): void | Promise<void> {
  if (!appState.archive) return
  clearResourceWindow()
  if (renderResourceCatalogSearch()) return
  syncAtlasWorkspace()
  const galleryCanvas = thumbnailRecycler(resourceGallery)
  const styleFilters = resourceListView.querySelector<HTMLElement>(".ui-style-filter-bar")
  if (styleFilters) styleFilters.hidden = appState.resourceInspectorMode !== "style"
  resourceGallery.replaceChildren()
  delete resourceGallery.dataset.kind
  resourceGallery.removeAttribute("role")
  styleListToolbar.hidden = true
  resourceRenameButton.hidden = appState.resourceInspectorMode !== "image"
  if (appState.resourceInspectorMode === "style") {
    resourceGallery.dataset.kind = "style"
    void renderStyleResourceGallery(galleryCanvas).catch(error => showError(error, "加载样式库"))
    return
  }
  if (appState.resourceInspectorMode === "sound") {
    return renderSoundResourceGallery()
  }
  resourceUploadInput.accept = ".png,image/png"
  resourceUploadButton.hidden = false
  setUploadAction("上传")
  soundResourceDetail.hidden = true
  resourceDownloadButton.hidden = false
  resourceDownloadButton.title = "下载选中图片"
  resourceDownloadButton.setAttribute("aria-label", resourceDownloadButton.title)
  resourceDeleteButton.hidden = false
  resourceDeleteButton.title = "删除选中图片"
  resourceDeleteButton.setAttribute("aria-label", resourceDeleteButton.title)
  const query = resourceSearch.value.trim().toLowerCase()
  const images = pickableImagePaths()
  const folder = appState.resourceImageFolder
  const scoped = folder ? images.filter(path => logoImageFolder(path) === folder) : images
  if (!scoped.length) appState.resourceImageFolder = ""
  const title = appState.resourceImageFolder.split("/").at(-1) || "图片"
  const paths = sortResources((scoped.length ? scoped : images).filter(path => !query || path.toLowerCase().includes(query)))
  listHeader(title, paths.length)
  const browsing = browsingResources()
  resourceListView.hidden = Boolean(appState.selectedResourcePath) && !browsing
  resourceDetail.hidden = !appState.selectedResourcePath && !browsing
  const archive = appState.archive
  appendResourceCards(paths, index => {
    const path = paths[index]
    let url: string | undefined
    const button = imageResourceCard({
      path,
      load: async () => {
        const bytes = archive.getBytes(path)
        if (!bytes) return
        return url ??= pngObjectURL(bytes)
      },
      til: archive.isText(path.replace(/\.png$/i, ".til")),
      slices: archive.format === "sxi" ? palmInspector!.palmTileSlices(palmInspector?.openPalmSkin(), path).length : undefined,
    })
    releaseOnRemove(button.querySelector("img")!, () => { if (url) URL.revokeObjectURL(url) })
    bindResourceCard(button, path, () => selectResourceImage(path))
    return button
  })
  if (!paths.length) resourceGallery.append(emptyState(query ? "search-x" : "image-off"))
  resourceGallery.setAttribute("role", "listbox")
  resourceGallery.setAttribute("aria-label", title)
  if (browsing && !appState.selectedResourceGalleryPath && paths[0]) {
    appState.selectedResourceGalleryPaths = [paths[0]]
    appState.selectedResourceGalleryPath = paths[0]
    appState.resourceSelectionAnchor = paths[0]
  }
  syncResourceSelection()
  updateResourceActionButtons()
  syncAtlasWorkspace()
  if (browsingResources()) refreshImageBrowser()
}

function refreshImageBrowser(): void {
  const archive = appState.archive
  void import("./resource-image-preview").then(({ showImageBrowser, clearImageBrowser }) => {
    if (archive !== appState.archive || !browsingResources() || appState.resourceInspectorMode !== "image" || appState.resourceCatalog) return
    const path = appState.selectedResourceGalleryPath
    if (path) showImageBrowser(path)
    else clearImageBrowser()
  }).catch(error => showError(error, "加载图片详情"))
}

let resourceInspectorWired = false

export function wireResourceInspector(): void {
  if (resourceInspectorWired) return
  resourceInspectorWired = true
  resourceGallery.addEventListener("resource-selection-change", () => {
    if (appState.resourceInspectorMode === "image" && browsingResources()) refreshImageBrowser()
  })
}

function focusSelectedResourceCard(): void {
  const path = appState.selectedResourceGalleryPath
  if (!path) return
  selectGalleryItem(path)
  resourceGallery.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus({ preventScroll: true })
}

export function showResourceList(): void {
  resourceListView.hidden = false
  resourceDetail.hidden = true
  resourceInspector.scrollTop = 0
  if (appState.resourceCatalog) {
    appState.selectedResourceCatalogItem = ""
    return
  }
  if (appState.resourceInspectorMode === "style") {
    appState.selectedStyleID = ""
    renderResourceInspector()
    if (mobileLayoutQuery.matches) focusSelectedResourceCard()
    return
  }
  setDrawingTile(false)
  const restoreFocus = mobileLayoutQuery.matches && appState.resourceInspectorMode === "image" && Boolean(appState.selectedResourcePath)
  appState.selectedResourcePath = ""
  hideImageWorkspace()
  appState.selectedTileGroup = []
  appState.tileSelectionAnchor = undefined
  appState.selectedTileIndex = undefined
  if (appState.selectedDocument) setSourceValue(appState.selectedDocument.toString())
  sourceName.textContent = appState.selectedPath
  populateTileInspector()
  syncAtlasWorkspace()
  if (restoreFocus) focusSelectedResourceCard()
  if (appState.resourceInspectorMode === "image" && browsingResources()) refreshImageBrowser()
}

export function updateResourceActionButtons(): void {
  const selected = appState.selectedResourceGalleryPaths
  const imageSelected = appState.resourceInspectorMode === "image" && selected.length > 0
  const soundSelected = appState.resourceInspectorMode === "sound"
    && selected.some(path => currentSoundEntries().some(entry => entry.id === path))
  resourceDownloadButton.disabled = !imageSelected && !soundSelected
  resourceRenameButton.disabled = !imageSelected || selected.length !== 1 || !isEditing()
  resourceDeleteButton.disabled = !imageSelected || !isEditing()
  resourceUploadButton.disabled = !isEditing()
  const styleSelected = appState.resourceInspectorMode === "style" && selected.length > 0 && isEditing() && canAddStyle()
  styleListToolbar.querySelector("button")!.disabled = !styleSelected || selected.length !== 1
  const uses = styleSelected ? selected.reduce((count, path) => count + styleUsages(path.replace(/^STYLE/, "")).length, 0) : 0
  const remove = styleListToolbar.querySelector<HTMLButtonElement>('[data-list-action="remove"]')!
  remove.disabled = !styleSelected || Boolean(uses)
  remove.title = uses ? `被 ${uses} 处引用` : "删除样式"
  syncAtlasWorkspace()
}

export async function prepareResourceImage(file: File, path?: string): Promise<Extract<Change, { kind: "bytes" }> & { after: Uint8Array }> {
  const archive = appState.archive!
  const filename = file.name.split(/[\\/]/).pop() ?? ""
  if (!/^[^\u0000-\u001f]+\.png$/i.test(filename)) throw new Error("请选择 PNG 图片")
  if (path === undefined) {
    const base = pickableImagePaths()[0]?.split("/").slice(0, -1).join("/") ?? `${theme.value}/skin/res`
    path = `${base}/${filename}`
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) throw new Error("图片不是有效的 PNG 文件")
  ;(await pngImage(bytes)).close()
  return { kind: "bytes", path, before: archive.getBytes(path)?.slice(), after: bytes }
}

export async function uploadResourceImage(file: File): Promise<string | undefined> {
  const archive = appState.archive
  if (!archive || !isEditing()) return
  const change = await prepareResourceImage(file)
  if (appState.archive !== archive || !isEditing()) return
  commitBytes(change.path, change.before, change.after)
  updateDirty()
  return change.path
}

export async function uploadKeySound(file: File, replacePath?: string): Promise<boolean> {
  if (replacePath) return replaceResourceFile(file, replacePath)
  if (!appState.archive || !isSoundPath(file.name)) throw new Error("按键音效仅支持 OGG、WAV、AIFF 或 MP3 文件")
  if (!isEditing()) return false
  const targetArchive = appState.archive
  const filename = file.name.split(/[\\/]/).pop() ?? file.name
  const base = currentSoundEntries()[0]?.path.split("/").slice(0, -1).join("/")
    ?? (targetArchive.format === "ssf" ? "default" : `${theme.value}/skin/res`)
  const targetPath = `${base}/${filename}`
  const beforeResource = appState.archive.getBytes(targetPath)?.slice()
  const resourceBytes = new Uint8Array(await file.arrayBuffer())
  if (appState.archive !== targetArchive || !isEditing()) return false
  keySoundBuffers.delete(targetPath)
  releaseKeySound()
  commitBytes(targetPath, beforeResource, resourceBytes)
  appState.selectedSoundID = `file:${targetPath}`
  appState.selectedResourceGalleryPaths = [appState.selectedSoundID]
  appState.selectedResourceGalleryPath = appState.selectedSoundID
  renderResourceInspector()
  updateDirty()
  showStatus(`按键音效文件已更新：${filename}`)
  return true
}
