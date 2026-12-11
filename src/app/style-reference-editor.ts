import { bdaEditor, palmInspector } from "./format-modules"
import { uniqueCopyBase } from "../bytes.ts"
import { actionButton, element } from "../dom-element.ts"
import { IniDocument } from "../ini.ts"
import { nextStyleID } from "../style-properties.ts"
import { closeDialog } from "../motion.ts"
import { SXI_SKIN_PATH } from "./skin-path"
import { updateTileSlice, withTileHeader, type TileSlice } from "../tiles.ts"
import { createDialog, syncMobileDialogActions } from "../dialog.ts"
import { visualResolver } from "./document-context"
import { mobilePortraitQuery, source } from "./canvas-interaction"
import { setSourceValue, styleConfigPath } from "./config-context"
import { asset, deviceShell, sourceEditor, sourceName, workspaceImageFigure } from "./dom"
import { commitBytes, groupUndoChanges, isEditing, updateDirty } from "./edit-history"
import { showImage } from "./file-operations"
import { populateKeyInspector } from "./key-inspector"
import { refreshPreview } from "./preview-render"
import { renderStyleResourceDetail } from "./resource-entry"
import { appState } from "./state"
import { createImageStyleReference, duplicateStyle, ensurePickers } from "./picker-entry"
import { editStyleConfig, styleKind, stylePickerLabel } from "./style-document"
import { bdaImageResourceID, drawAtlas, ensureTileEditing, loadTiles, populateTileInspector, syncAtlasWorkspace } from "./tile-editing-entry"

async function openAtlasReferenceEditor(options: {
  path: string
  allStyles?(): void
  save(selected?: number): boolean
  saveAs?(): string | undefined
  onRestore?(): void
  initialSlice?(): number | undefined
}): Promise<boolean> {
  const archive = appState.archive
  if (!archive || !archive.isImage(options.path) || appState.atlasStyleEdit) return false
  await Promise.all([ensureTileEditing(), ensurePickers()])
  if (appState.archive !== archive || appState.atlasStyleEdit || !isEditing()) return false
  const workspaceNodes = [asset, deviceShell, sourceEditor, workspaceImageFigure]
  const hidden = workspaceNodes.map(node => node.hidden)
  const oldName = sourceName.textContent, oldSource = source.value, sourceDisabled = source.disabled
  const oldPath = appState.selectedResourcePath
  const oldSlice = appState.selectedTileIndex
  appState.atlasStyleEdit = {
    restore() {
      options.onRestore?.()
      appState.selectedResourcePath = oldPath
      if (oldPath) showImage(oldPath)
      loadTiles(oldPath)
      appState.selectedTileIndex = oldSlice
      workspaceNodes.forEach((node, index) => { node.hidden = hidden[index] })
      sourceName.textContent = oldName
      source.disabled = sourceDisabled
      setSourceValue(archive.isText(appState.selectedPath) ? archive.getText(appState.selectedPath) : oldSource)
      syncAtlasWorkspace()
      if (archive.format === "bda") {
        bdaEditor!.refreshBdaLayout(appState.layoutPath)
        bdaEditor?.refreshSelectedBdaSource()
      }
      refreshPreview()
      populateKeyInspector()
      updateDirty()
    },
    allStyles: options.allStyles,
    save: options.save,
    saveAs: options.saveAs,
  }
  appState.selectedResourcePath = options.path
  showImage(options.path)
  deviceShell.hidden = hidden[1]
  asset.hidden = hidden[0]
  loadTiles(options.path)
  const initial = options.initialSlice?.()
  if (initial !== undefined) appState.selectedTileIndex = initial
  populateTileInspector()
  drawAtlas()
  return true
}

/** SSF 图片预览点击后复用百度的「编辑切片」弹窗（含九宫格拉伸与尺寸调整）。 */
export async function openSsfAtlasReferenceEditor(options: {
  label: string
  path: string
  initialStretch?: [number, number, number, number]
  allStyles?(): void
  commitStretch(slice: TileSlice | undefined): boolean
  saveAs?(slice: TileSlice | undefined, editedBytes?: Uint8Array): string | undefined
}): Promise<boolean> {
  const archive = appState.archive
  if (!archive || archive.format !== "ssf" || !isEditing() || !archive.isImage(options.path) || appState.atlasStyleEdit) return false
  appState.ssfAtlasEdit = {
    label: options.label,
    imagePath: options.path,
    initialStretch: options.initialStretch,
    canStretch: true,
    commitStretch: options.commitStretch,
  }
  appState.ssfAtlasSlice = undefined
  const opened = await openAtlasReferenceEditor({
    path: options.path,
    allStyles: options.allStyles,
    save: () => options.commitStretch(appState.ssfAtlasSlice),
    saveAs: options.saveAs ? () => {
      const staged = appState.atlasEdits?.get(options.path)
      const bytes = staged?.kind === "bytes" ? staged.after : undefined
      return options.saveAs!(appState.ssfAtlasSlice, bytes)
    } : undefined,
    initialSlice: () => 1,
    onRestore: () => { appState.ssfAtlasEdit = undefined; appState.ssfAtlasSlice = undefined },
  })
  if (!opened) {
    appState.ssfAtlasEdit = undefined
    appState.ssfAtlasSlice = undefined
  }
  return opened
}

export async function editReferencedStyle(input: HTMLInputElement, allStyles: () => void, highlighted = false, textIndex?: number): Promise<void> {
  const id = input.value
  const archive = appState.archive
  if (!id || !archive || input.disabled || !isEditing()) return
  source.commit()
  const kind = styleKind(id)
  const ownerPath = appState.selectedPath
  const current = () => appState.archive === archive && appState.selectedPath === ownerPath && isEditing()
  const rebind = (next: string) => {
    input.value = next
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }
  const refresh = () => {
    if (archive.format === "bda") {
      bdaEditor!.refreshBdaLayout(appState.layoutPath)
      bdaEditor?.refreshSelectedBdaSource()
    }
    refreshPreview()
    populateKeyInspector()
    updateDirty()
  }
  const bda = archive.format === "bda" ? bdaEditor?.currentBdaAppearance() : undefined
  const ref = bda && bdaEditor?.bdaStyleRef(id)
  if (kind === "image") {
    await Promise.all([ensureTileEditing(), ensurePickers()])
    const visual = await visualResolver()?.resolve(id, highlighted).catch(() => undefined)
    if (!current() || appState.atlasStyleEdit) return
    const path = visual?.imagePath
    if (path && archive.isImage(path)) {
      let initialSlice: number | undefined
      const tileReference = (imagePath: string, sliceIndex: number): string => {
        const resourceID = bdaImageResourceID(imagePath)
        if (archive.format === "bdi" && appState.tileDocument) {
          const order = appState.tileDocument.sections().filter(name => /^IMG\d+$/i.test(name))
            .findIndex(name => Number(name.slice(3)) === sliceIndex)
          if (order >= 0) return `${resourceID},${order + 1}`
        }
        return `${resourceID},${sliceIndex}`
      }
      await openAtlasReferenceEditor({
        path,
        allStyles,
        save(selected?: number) {
          if (!current() || bda || selected === undefined || selected === initialSlice) return false
          if (!appState.slices.some(slice => slice.index === selected)) return false
          const value = tileReference(path, selected)
          if (archive.format === "sxi") {
            const before = archive.getText(SXI_SKIN_PATH)
            palmInspector!.editSxi(skin => palmInspector!.setPalmStyleImage(skin, [id], highlighted, value))
            return archive.getText(SXI_SKIN_PATH) !== before
          }
          return editStyleConfig(styles => {
            if (styles.hasSection(`STYLE${id}`)) styles.set(`STYLE${id}`, highlighted ? "HL_IMG" : "NM_IMG", value)
          })
        },
        saveAs() {
          if (!current()) return "当前皮肤已切换"
          try {
            return groupUndoChanges(() => {
              const edits = appState.atlasEdits
              if (bda && ref) {
                const staged = edits?.get(bda.path)
                const draft = staged?.kind === "bytes" ? staged.after ?? bda.bytes : bda.bytes
                const added = bdaEditor!.addBdaStyle(bda.bytes, ref.type, ref.key, draft)
                commitBytes(bda.path, bda.bytes, added.bytes)
                rebind(bdaEditor!.bdaStyleID(added.ref))
                return
              }
              const slice = appState.selectedTileGroup.length ? undefined : appState.slices.find(item => item.index === appState.selectedTileIndex)
              if (!edits?.size) {
                if (slice && slice.index !== initialSlice) {
                  if (!createImageStyleReference(input, id, tileReference(path, slice.index), highlighted)) return "无法另存样式"
                  return
                }
                const next = duplicateStyle(id)
                if (!next) return "无法另存样式"
                rebind(next)
                return
              }
              if (!slice) return "请选择要另存的切片"
              const staged = edits.get(path)
              const bytes = staged?.kind === "bytes" ? staged.after : archive.getBytes(path)
              if (!bytes) return "找不到图片资源"
              const copy = uniqueCopyBase(path.replace(/\.png$/i, ""), candidate => Boolean(archive.getBytes(`${candidate}.png`) || archive.getBytes(`${candidate}.til`)))
              const copySlice = archive.format === "bdi" ? { ...slice, index: 1 } : slice
              if (!createImageStyleReference(input, id, `${bdaImageResourceID(copy)},${copySlice.index}`, highlighted)) return "无法另存样式"
              commitBytes(`${copy}.png`, undefined, bytes)
              if (archive.format === "sxi") palmInspector!.editSxi(skin => palmInspector!.setPalmTile(skin, `${copy}.png`, copySlice))
              else {
                const tiles = IniDocument.parse("")
                updateTileSlice(tiles, copySlice)
                commitBytes(`${copy}.til`, undefined, new TextEncoder().encode(withTileHeader(tiles).toString()))
              }
            })
          } catch (error) { return error instanceof Error ? error.message : String(error) }
        },
        initialSlice: () => {
          initialSlice = ref
            ? appState.bdaTileUsages.find(usage => usage.ref.key === ref.key && usage.highlighted === highlighted)?.index ?? appState.selectedTileIndex
            : visual.atlasTile?.index ?? appState.slices.find(slice => slice.source.every((value, index) => value === visual.source?.[index]))?.index ?? appState.slices[0]?.index
          return initialSlice
        },
      })
      return
    }
    allStyles()
    return
  }
  if (document.querySelector("#style-reference-editor[open]")) return
  if (!["text", "color", "anim"].includes(kind)) return allStyles()
  const path = styleConfigPath()
  const section = `STYLE${id}`
  const ini = archive.isText(path) ? archive.readIni(path) : undefined
  const palm = archive.format === "sxi" ? palmInspector!.parseSkinJson(archive.getText(SXI_SKIN_PATH)) : undefined
  if (!ref && !(ini?.sections().includes(section) || palm && palmInspector!.palmStyle(id, palm))) return allStyles()
  const textEditor = kind !== "anim"
  const name = `编辑${textEditor ? "文字" : "动画"}样式`
  const label = stylePickerLabel(id)
  const { dialog, form, header, titleEl: title, badgeEl, body, footer, focusDefault } = createDialog({
    id: "style-reference-editor",
    title: name,
    badge: label,
    variant: textEditor ? "typography" : undefined,
    bodyLayout: textEditor ? undefined : "stack",
    formClass: "ui-form",
    back: { label: "全部样式", onClick: () => { void closeDialog(dialog, "styles") } },
  })
  const fields = textEditor ? element("div", "ui-dialog-fields") : body
  if (textEditor) body.append(fields)
  const status = element("span", "ui-dialog-status ui-field-error")
  status.setAttribute("role", "status")
  const saveAs = Object.assign(actionButton("另存为新样式", { type: "submit" }), { value: "save-as" })
  const save = Object.assign(actionButton("保存", { type: "submit", variant: "primary" }), { value: "save" })
  const cancel = actionButton("取消", { onClick: () => { void closeDialog(dialog, "cancel") } })
  footer.append(status, cancel, saveAs, save)
  let bytes = bda?.bytes
  const render = () => {
    if (ref && bytes) bdaEditor?.renderBdaStyleEditor(fields, {
      appearance: bdaEditor!.decodeBdaAppearance(bytes), ref, editable: true, resolver: visualResolver(),
      onStyleChange: (_, key, value) => {
        try { bytes = bdaEditor!.updateBdaStyle(bytes!, ref, key, value); status.textContent = ""; render() }
        catch (error) { status.textContent = error instanceof Error ? error.message : String(error) }
      },
    })
    else void renderStyleResourceDetail({ container: fields, id, refresh: render, textIndex, draft: { ini, palm, animated: !textEditor } })
    if (textEditor) {
      body.querySelector(":scope > .ui-typography-preview")?.remove()
      const preview = fields.querySelector(".ui-typography-preview")
      if (preview) {
        preview.classList.add("ui-checker")
        body.prepend(preview)
      }
    }
  }
  form.addEventListener("submit", event => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    if (!current() || status.textContent) { event.preventDefault(); return }
    const copy = (event.submitter as HTMLButtonElement | null)?.value === "save-as"
    groupUndoChanges(() => {
      let next: string | undefined
      if (ref && bda && bytes) {
        const added = copy ? bdaEditor!.addBdaStyle(bda.bytes, ref.type, ref.key, bytes) : undefined
        if (added) next = bdaEditor!.bdaStyleID(added.ref)
        commitBytes(bda.path, bda.bytes, added?.bytes ?? bytes)
      } else if (palm) palmInspector!.editSxi(skin => {
        const draft = palmInspector!.palmStyle(id, palm)
        if (!draft) return
        if (copy) {
          const { id: _id, ...model } = draft
          next = palmInspector!.addPalmStyle(skin, palmInspector!.palmTheme(), model)
        } else {
          const original = palmInspector!.palmStyle(id, skin)
          if (!original) return
          for (const key of Object.keys(original)) if (!Object.hasOwn(draft, key)) delete original[key]
          Object.assign(original, draft)
        }
      })
      else if (ini) editStyleConfig(styles => {
        const entries = ini.entries(section).map(({ key, value }) => ({ key, value }))
        if (copy) {
          next = String(nextStyleID(styles))
          styles.appendSection(`STYLE${next}`, entries)
        } else for (const { key, value } of entries) styles.set(section, key, value)
      })
      if (next) rebind(next)
    })
    refresh()
  })
  const badge = badgeEl!
  const close = header.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')
  const info = ini?.get(section, "INFO")?.trim()
  const syncMobileHeader = () => {
    const mobile = mobilePortraitQuery.matches
    title.textContent = mobile ? "文字样式" : name
    badge.textContent = mobile && info ? `${label} · ${info}` : label
    syncMobileDialogActions({ mobile, headerHost: header, footer, cancel, save, beforeCancel: saveAs, close })
  }
  if (textEditor) {
    syncMobileHeader()
    mobilePortraitQuery.addEventListener("change", syncMobileHeader)
  }
  dialog.addEventListener("close", () => {
    mobilePortraitQuery.removeEventListener("change", syncMobileHeader)
    if (dialog.returnValue === "styles" && current()) allStyles()
  }, { once: true })
  document.body.append(dialog)
  render()
  dialog.showModal()
  focusDefault()
}
