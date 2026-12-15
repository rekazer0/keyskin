import { safeSkinName, skinFileName } from "../export.ts"
import type { SkinArchive } from "../skin.ts"
import { element } from "../dom-element.ts"
import { documentName } from "./dom"
import { appState } from "./state"
import { commitBatch, updateDirty } from "./edit-history"
import { palmInspector } from "./format-modules"
import { stripSkinExtension, SXI_SKIN_PATH } from "./skin-path"
import { syncFileTreeName } from "./file-tree"
import { setSourceValue } from "./config-context"
import { populateKeyInspector } from "./key-inspector"

export function normalizedSkinName(value: string): string {
  return safeSkinName(stripSkinExtension(value.trim())).replace(/^\.+$/, "")
}

// 包内名称不含扩展名。百度双主题可能同时有根目录和各主题的副本。
export function skinNameChanges(archive: SkinArchive, name: string) {
  if (archive.format === "sxi" && palmInspector) {
    const before = archive.getText(SXI_SKIN_PATH)
    const skin = palmInspector.parseSkinJson(before)
    const info = (skin.info ??= {})
    if (typeof info !== "object" || Array.isArray(info) || info.name === name) return []
    info.name = name
    return [{ kind: "text" as const, path: SXI_SKIN_PATH, before, after: palmInspector.encodeSkinJson(skin) }]
  }
  const sogou = archive.format === "ssf"
  const paths = sogou ? ["phoneTheme.ini"] : ["Info.txt", "light/skin/Info.txt", "dark/skin/Info.txt"]
  return paths.flatMap(path => {
    if (!archive.isText(path)) return []
    const before = archive.getText(path)
    const info = archive.readIni(path, before)
    if (!info.set(sogou ? "General" : "", sogou ? "skin_name" : "Name", name)) return []
    return [{ kind: "text" as const, path, before, after: info.toString() }]
  })
}

export function renameDocument(value: string): void {
  const archive = appState.archive
  const name = normalizedSkinName(value)
  if (!archive || !name || name === stripSkinExtension(documentName.textContent ?? "")) return
  const changes = skinNameChanges(archive, name)
  commitBatch(changes, skinFileName(name, archive.format))
  syncFileTreeName()
  if (archive.format === "sxi") palmInspector?.refreshSxiDocument()
  else {
    const selected = changes.find(change => change.path === appState.selectedPath)
    if (selected) {
      appState.selectedDocument = archive.readIni(selected.path, selected.after)
      setSourceValue(selected.after)
      populateKeyInspector()
    }
    updateDirty()
  }
}

export function bindDocumentTitle(title: HTMLElement): void {
  const edit = () => {
    const archive = appState.archive
    if (!archive || title.hidden || title.getAttribute("role") !== "button") return
    const input = element("input", "ui-input")
    input.type = "text"
    input.value = title.textContent?.trim() ?? ""
    input.setAttribute("aria-label", "皮肤名称")
    input.enterKeyHint = "done"
    title.hidden = true
    title.after(input)
    const finish = (save: boolean) => {
      input.onblur = null
      input.remove()
      title.hidden = false
      if (save && appState.archive === archive) renameDocument(input.value)
    }
    input.addEventListener("keydown", event => {
      if (event.isComposing || event.key !== "Enter" && event.key !== "Escape") return
      event.preventDefault()
      finish(event.key === "Enter")
      title.focus({ preventScroll: true })
    })
    input.onblur = () => finish(true)
    input.focus({ preventScroll: true })
    input.select()
  }
  title.addEventListener("click", edit)
  title.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    edit()
  })
}
