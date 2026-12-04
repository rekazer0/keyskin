import { bdaStyleID, bdaStyleRef } from "../bda.ts"
import { addBdaStyle, updateBdaStyle } from "../bda-encode.ts"
import { decodeBdaAppearance } from "../bda-decode.ts"
import { renderBdaStyleEditor } from "../bda-editor.ts"
import { element, iconButton } from "../dom-element.ts"
import { IniDocument } from "../ini.ts"
import { nextStyleID } from "../layout-image.ts"
import { closeDialog } from "../motion.ts"
import { addPalmStyle, setPalmTile } from "../palm/palm-style-edit.ts"
import { SXI_SKIN_PATH, parseSkinJson } from "../palm/sxi-json.ts"
import { updateTileSlice, withTileHeader } from "../tiles.ts"
import { bindDialog } from "./ask"
import { currentBdaAppearance, refreshBdaLayout, refreshSelectedBdaSource, visualResolver } from "./bda-documents"
import { mobilePortraitQuery, source } from "./canvas-interaction"
import { setSourceValue, styleConfigPath } from "./config-context"
import { asset, deviceShell, sourceEditor, sourceName, workspaceImageFigure } from "./dom"
import { commitBytes, groupUndoChanges, isEditing, updateDirty } from "./edit-history"
import { showImage } from "./file-operations"
import { populateKeyInspector } from "./key-inspector"
import { refreshPreview } from "./preview-render"
import { renderStyleResourceDetail } from "./resource-inspector"
import { appState } from "./state"
import { createImageStyleReference, duplicateStyle, editStyleConfig, styleKind, stylePickerLabel } from "./style-picker"
import { editSxi } from "./sxi-fields"
import { palmTheme } from "./sxi-documents"
import { palmStyle } from "./sxi-styles"
import { bdaImageResourceID, drawAtlas, loadTiles, populateTileInspector, syncAtlasWorkspace } from "./tile-editing"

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
      refreshBdaLayout(appState.layoutPath)
      refreshSelectedBdaSource()
    }
    refreshPreview()
    populateKeyInspector()
    updateDirty()
  }
  const bda = archive.format === "bda" ? currentBdaAppearance() : undefined
  const ref = bda && bdaStyleRef(id)
  if (kind === "image") {
    const visual = await visualResolver()?.resolve(id, highlighted).catch(() => undefined)
    if (!current() || appState.atlasStyleEdit) return
    const path = visual?.imagePath
    if (path && archive.isImage(path)) {
      const workspaceNodes = [asset, deviceShell, sourceEditor, workspaceImageFigure]
      const hidden = workspaceNodes.map(node => node.hidden)
      const oldName = sourceName.textContent, oldSource = source.value, sourceDisabled = source.disabled
      const oldPath = appState.selectedResourcePath
      const oldSlice = appState.selectedTileIndex
      appState.atlasStyleEdit = {
        restore() {
          appState.selectedResourcePath = oldPath
          if (oldPath) showImage(oldPath)
          loadTiles(oldPath)
          appState.selectedTileIndex = oldSlice
          workspaceNodes.forEach((node, index) => { node.hidden = hidden[index] })
          sourceName.textContent = oldName
          source.disabled = sourceDisabled
          setSourceValue(oldSource)
          syncAtlasWorkspace()
          refresh()
        },
        allStyles,
        saveAs() {
          if (!current()) return "当前皮肤已切换"
          try {
            return groupUndoChanges(() => {
              const edits = appState.atlasEdits
              if (bda && ref) {
                const staged = edits?.get(bda.path)
                const draft = staged?.kind === "bytes" ? staged.after ?? bda.bytes : bda.bytes
                const added = addBdaStyle(bda.bytes, ref.type, ref.key, draft)
                commitBytes(bda.path, bda.bytes, added.bytes)
                rebind(bdaStyleID(added.ref))
                return
              }
              if (!edits?.size) {
                const next = duplicateStyle(id)
                if (!next) return "无法另存样式"
                rebind(next)
                return
              }
              const slice = appState.slices.find(item => item.index === appState.selectedTileIndex)
              if (!slice) return "请选择要另存的切片"
              const staged = edits.get(path)
              const bytes = staged?.kind === "bytes" ? staged.after : archive.getBytes(path)
              if (!bytes) return "找不到图片资源"
              const base = path.replace(/\.png$/i, "")
              let copy = `${base}_copy`
              for (let index = 2; archive.getBytes(`${copy}.png`) || archive.getBytes(`${copy}.til`); index++) copy = `${base}_copy${index}`
              if (!createImageStyleReference(input, id, `${bdaImageResourceID(copy)},${slice.index}`, highlighted)) return "无法另存样式"
              commitBytes(`${copy}.png`, undefined, bytes)
              if (archive.format === "sxi") editSxi(skin => setPalmTile(skin, `${copy}.png`, slice))
              else {
                const tiles = IniDocument.parse("")
                updateTileSlice(tiles, slice)
                commitBytes(`${copy}.til`, undefined, new TextEncoder().encode(withTileHeader(tiles).toString()))
              }
            })
          } catch (error) { return error instanceof Error ? error.message : String(error) }
        },
      }
      appState.selectedResourcePath = path
      showImage(path)
      deviceShell.hidden = hidden[1]
      asset.hidden = hidden[0]
      loadTiles(path)
      appState.selectedTileIndex = ref
        ? appState.bdaTileUsages.find(usage => usage.ref.key === ref.key && usage.highlighted === highlighted)?.index ?? appState.selectedTileIndex
        : visual.atlasTile?.index ?? appState.slices.find(slice => slice.source.every((value, index) => value === visual.source?.[index]))?.index ?? appState.slices[0]?.index
      populateTileInspector()
      drawAtlas()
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
  const palm = archive.format === "sxi" ? parseSkinJson(archive.getText(SXI_SKIN_PATH)) : undefined
  if (!ref && !(ini?.sections().includes(section) || palm && palmStyle(id, palm))) return allStyles()
  const dialog = element("dialog", "ui-dialog")
  dialog.id = "style-reference-editor"
  const textEditor = kind !== "anim"
  if (textEditor) dialog.dataset.variant = "typography"
  const form = element("form", "ui-form")
  form.method = "dialog"
  const header = element("header", "ui-dialog-header")
  const title = element("h2")
  const name = `编辑${textEditor ? "文字" : "动画"}样式`
  const label = stylePickerLabel(id)
  title.textContent = name
  dialog.setAttribute("aria-label", `${name} · ${label}`)
  const heading = element("div", "ui-dialog-title")
  heading.append(title, Object.assign(element("span", "ui-badge"), { textContent: label }))
  const back = iconButton("arrow-left", "全部样式", () => { void closeDialog(dialog, "styles") })
  header.append(back, heading)
  const body = element("div", "ui-dialog-body")
  const fields = textEditor ? element("div", "ui-dialog-fields") : body
  if (textEditor) body.append(fields)
  else body.dataset.layout = "stack"
  const footer = element("footer", "ui-dialog-footer")
  const status = element("span", "ui-dialog-status ui-field-error")
  status.setAttribute("role", "status")
  const saveAs = Object.assign(element("button", "ui-button"), { type: "submit", value: "save-as", textContent: "另存为新样式" })
  const save = Object.assign(element("button", "ui-button"), { type: "submit", value: "save", textContent: "保存" })
  save.dataset.variant = "primary"
  const cancel = Object.assign(element("button", "ui-button"), { type: "button", textContent: "取消", autofocus: true })
  cancel.addEventListener("click", () => { void closeDialog(dialog, "cancel") })
  footer.append(status, cancel, saveAs, save)
  const types = element("div", "ui-segmented mobile-style-editor-types")
  if (textEditor) {
    types.setAttribute("role", "group")
    types.setAttribute("aria-label", "样式内容")
    for (const [index, type] of ["文字", "图片", "切片"].entries()) {
      const button = Object.assign(element("button"), { type: "button", textContent: type, disabled: index > 0 })
      button.setAttribute("aria-pressed", String(index === 0))
      types.append(button)
    }
  }
  form.append(header)
  if (textEditor) form.append(types)
  form.append(body, footer)
  dialog.append(form)
  let bytes = bda?.bytes
  const render = () => {
    if (ref && bytes) renderBdaStyleEditor(fields, {
      appearance: decodeBdaAppearance(bytes), ref, editable: true, resolver: visualResolver(),
      onStyleChange: (_, key, value) => {
        try { bytes = updateBdaStyle(bytes!, ref, key, value); status.textContent = ""; render() }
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
        const added = copy ? addBdaStyle(bda.bytes, ref.type, ref.key, bytes) : undefined
        if (added) next = bdaStyleID(added.ref)
        commitBytes(bda.path, bda.bytes, added?.bytes ?? bytes)
      } else if (palm) editSxi(skin => {
        const draft = palmStyle(id, palm)
        if (!draft) return
        if (copy) {
          const { id: _id, ...model } = draft
          next = addPalmStyle(skin, palmTheme(), model)
        } else {
          const original = palmStyle(id, skin)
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
  bindDialog(dialog)
  header.querySelector(".ui-mobile-back")?.remove()
  const badge = heading.querySelector("span")!
  const close = header.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!
  const info = ini?.get(section, "INFO")?.trim()
  const syncMobileHeader = () => {
    const mobile = mobilePortraitQuery.matches
    title.textContent = mobile ? "文字样式" : name
    badge.textContent = mobile && info ? `${label} · ${info}` : label
    close.hidden = mobile
    if (mobile) header.append(cancel, save)
    else {
      saveAs.before(cancel)
      footer.append(save)
    }
  }
  if (textEditor) {
    syncMobileHeader()
    mobilePortraitQuery.addEventListener("change", syncMobileHeader)
  }
  dialog.addEventListener("close", () => {
    mobilePortraitQuery.removeEventListener("change", syncMobileHeader)
    dialog.remove()
    if (dialog.returnValue === "styles" && current()) allStyles()
  }, { once: true })
  document.body.append(dialog)
  render()
  dialog.showModal()
}
