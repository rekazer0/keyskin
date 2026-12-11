import { bytesToBase64 } from "../bytes.ts"
import { element } from "../dom-element.ts"
import { pngSize } from "../png-size.ts"
import { ssfFieldLabel } from "../ssf/ssf-labels.ts"
import { parseSsfImage } from "../ssf/ssf-package.ts"
import { styleKindIcon, styleReferenceAddButton, styleReferenceCard } from "../style-card.ts"
import type { StyleLibraryPayload, StyleLibraryPreview, StyleLibraryVisual } from "../picker-window"
import { openStylePicker } from "./picker-entry"
import { isEditing } from "./edit-history"
import { fieldCaption } from "./property-rows"
import { ssfDocument, ssfPackage, ssfTheme, stateImage, withFile } from "./ssf-documents"
import { showError } from "./file-operations"
import { keySoundSample } from "./style-card-preview"
import { appState } from "./state"

const ANIMATION_FIELDS = new Set(["ANIM_STYLE", "BG_ANIM", "FG_ANIM", "DECO_ANIM"])

function soundPath(value: string): string | undefined {
  return ssfPackage()?.soundPath(ssfTheme(), value)
}

function soundOptions(): string[] {
  return [...new Set((appState.archive?.names() ?? []).flatMap(path => {
    const match = path.match(/^default\/(?:res\/)?([^/]+)\.(?:wav|ogg|mp3)$/i)
    return match ? [match[1]] : []
  }))].sort()
}

function ssfImageSections(imagePath: string): string[] {
  const images = ssfDocument(imagePath)
  return images.sections().filter(id => ["NORMAL", "PRESSED"].some(key => parseSsfImage(images.get(id, key))?.file))
}

function ssfStyleIniPaths(folder: string, imagePath: string): string[] {
  return (appState.archive?.names() ?? [])
    .filter(path => path.startsWith(folder) && /\.ini$/i.test(path) && path !== imagePath && !/\/anim\.ini$/i.test(path))
}

export function openSsfImageStylePicker(imagePath: string, refKey: string, current: string, commit: (value: string) => void): void {
  if (!isEditing()) return
  const archive = appState.archive
  const input = element("input")
  input.value = current
  input.dataset.ssfImagePath = imagePath
  input.dataset.ssfRefKey = refKey
  input.addEventListener("change", () => {
    if (appState.archive === archive && isEditing() && input.value && input.value !== current && ssfImageSections(imagePath).includes(input.value)) {
      commit(input.value)
    }
  })
  openStylePicker(input)
}

export function ssfImageLibraryPayload(input: HTMLInputElement): StyleLibraryPayload | undefined {
  const archive = appState.archive
  const pkg = ssfPackage()
  const imagePath = input.dataset.ssfImagePath
  if (!archive || archive.format !== "ssf" || !pkg || !imagePath) return
  const revision = archive.revision
  const theme = ssfTheme()
  const folder = pkg.folder(theme)
  const currentID = input.value.trim()
  const images = ssfDocument(imagePath)
  const ids = ssfImageSections(imagePath)
  const idSet = new Set(ids)
  const categories = new Map<string, Set<string>>()
  for (const iniPath of ssfStyleIniPaths(folder, imagePath)) {
    const doc = ssfDocument(iniPath)
    const isCand = /cand/i.test(iniPath)
    for (const section of doc.sections()) {
      for (const { key, value } of doc.entries(section)) {
        const ref = value.split(",")[0]?.trim()
        if (!ref || !idSet.has(ref)) continue
        const set = categories.get(ref) ?? new Set<string>()
        set.add(isCand ? "candidate" : section === "RootView" || key === "BG_STYLE" ? "panel"
          : key === "FORE_STYLE" || /ICON/i.test(key) ? "foreground" : "key")
        categories.set(ref, set)
      }
    }
  }
  const session = crypto.randomUUID()
  const valid = () => appState.archive === archive && archive.revision === revision
  const imageURLs = new Map<string, string>()
  const previews = new Map<string, Promise<StyleLibraryPreview | undefined>>()
  appState.styleLibrarySession = {
    session,
    image(key) {
      if (!valid()) return undefined
      const cached = imageURLs.get(key)
      if (cached) return cached
      const bytes = archive.getBytes(key)
      if (!bytes) return undefined
      const mime = /\.webp$/i.test(key) ? "image/webp" : /\.jpe?g$/i.test(key) ? "image/jpeg" : "image/png"
      const url = `data:${mime};base64,${bytesToBase64(bytes)}`
      imageURLs.set(key, url)
      return url
    },
    preview(styleID) {
      if (!valid() || !idSet.has(styleID)) return Promise.resolve(undefined)
      let request = previews.get(styleID)
      if (!request) {
        request = Promise.resolve((() => {
          const visuals = (["NORMAL", "PRESSED"] as const).map((key): StyleLibraryVisual | null => {
            const ref = parseSsfImage(stateImage(images, styleID, key))
            const path = ref?.file ? pkg.path(theme, ref.file) : undefined
            const bytes = path ? archive.getBytes(path) : undefined
            const size = bytes ? pngSize(bytes) : undefined
            if (!path || !size) return null
            return { imageKey: path, source: [0, 0, size[0], size[1]] }
          })
          return { session, styleID, visuals, particleVisuals: {} }
        })())
        previews.set(styleID, request)
      }
      return request
    },
  }
  return {
    session, rawLabels: true, sliceBack: false,
    editable: isEditing() && !input.disabled, canAdd: false,
    soundOnly: false, foreground: input.dataset.ssfRefKey === "FORE_STYLE",
    kind: "image", currentID, imagesCompatible: false,
    replaceReferences: Boolean(currentID),
    bitmaps: {}, animationText: "", animationFiles: {}, particleVisuals: {},
    styles: ids.map(id => {
      const imagePaths = (["NORMAL", "PRESSED"] as const).flatMap(key => {
        const file = parseSsfImage(stateImage(images, id, key))?.file
        return file ? [file] : []
      })
      return {
        styleID: id, label: id, kind: "image",
        categories: [...(categories.get(id) ?? [])],
        imagePaths, visuals: [], compatible: true,
      }
    }),
    images: [], sounds: [],
  }
}

export async function replaceSsfImageStyleReferences(input: HTMLInputElement, from: string, to: string): Promise<boolean> {
  const archive = appState.archive
  const pkg = ssfPackage()
  const imagePath = input.dataset.ssfImagePath
  if (!archive || !pkg || !imagePath || !from || !to || from === to || !isEditing() || !ssfImageSections(imagePath).includes(to)) return false
  const folder = pkg.folder(ssfTheme())
  const { editSsfFiles } = await import("./ssf-fields")
  if (appState.archive !== archive || !isEditing() || !ssfImageSections(imagePath).includes(to)) return false
  return editSsfFiles(ssfStyleIniPaths(folder, imagePath), doc => {
    for (const section of doc.sections()) {
      for (const { key, value } of doc.entries(section)) {
        if (key === "CENTER" || key === "LABEL") continue
        if (value.split(",")[0]?.trim() === from) doc.set(section, key, withFile(value, to))
      }
    }
  })
}

function chooseSound(current: string, commit: (value: string) => void): void {
  if (!isEditing()) return
  const archive = appState.archive
  const input = element("input")
  input.value = current
  input.dataset.ssfSound = "true"
  input.addEventListener("change", () => {
    if (appState.archive === archive && isEditing() && soundOptions().includes(input.value)) commit(input.value)
  })
  openStylePicker(input)
}

export function ssfSoundLibraryPayload(input: HTMLInputElement): StyleLibraryPayload {
  return {
    sliceBack: false, editable: isEditing() && !input.disabled, canAdd: false,
    soundOnly: true, foreground: false, kind: "sound", currentID: input.value,
    imagesCompatible: false, bitmaps: {}, animationText: "", animationFiles: {}, particleVisuals: {},
    styles: [], images: [], sounds: soundOptions().map(value => {
      const path = soundPath(value)
      return { styleID: value, label: value, filename: path?.split("/").pop() ?? value, playable: Boolean(path) }
    }),
  }
}

/** 动画和音效同百度共用引用卡；文件名输入与配置提交仍使用搜狗原始值。 */
export function ssfMediaField(path: string, key: string, value: string, commit: (value: string) => void): HTMLElement | undefined {
  if (key !== "sound" && !ANIMATION_FIELDS.has(key)) return
  const row = element("div", "ui-field style-reference-field")
  const label = ssfFieldLabel(key)
  fieldCaption(row, key, label)
  const archive = appState.archive
  const withAnimationPicker = (run: (picker: typeof import("./ssf-animation-picker")) => void) => {
    void import("./ssf-animation-picker").then(picker => {
      if (row.isConnected && appState.archive === archive) run(picker)
    }).catch(error => showError(error, "加载搜狗动画"))
  }
  const choose = () => {
    if (key === "sound") chooseSound(value, commit)
    else withAnimationPicker(picker => picker.openSsfAnimationPicker(path, key, value, commit))
  }
  if (!value.trim()) {
    row.firstElementChild?.append(styleReferenceAddButton(`添加${label}`, choose, !isEditing()))
    return row
  }
  const name = element("input", "ui-style-ref-name")
  name.value = value
  name.title = value
  name.disabled = !isEditing()
  name.spellcheck = false
  name.setAttribute("aria-label", label)
  name.addEventListener("change", () => commit(name.value.trim()))
  const file = key === "sound" ? soundPath(value) : undefined
  const action = (edit: boolean) => {
    if (edit && key !== "sound") withAnimationPicker(picker => picker.editSsfAnimation(path, key, value))
    else choose()
  }
  const sample = key === "sound" ? keySoundSample(file?.split("/").pop() ?? value, file) : element("span")
  if (key !== "sound") withAnimationPicker(picker => sample.replaceWith(picker.ssfAnimationPreview(path, key, value)))
  row.append(styleReferenceCard({ name, reference: key === "sound" ? undefined : { label: "更换动画", run: action }, kind: styleKindIcon(key === "sound" ? "sound" : "anim"), disabled: !isEditing(),
    states: [{ label: `更换${key === "sound" ? "音效" : "动画"}`, content: sample,
      onClick: action,
    }],
    previewActions: key === "sound" ? undefined : [{ label: "更换动画", run: choose }, { label: "编辑动画", run: () => action(true) }],
    remove: { label: `移除${label}`, run: () => commit("") },
  }))
  return row
}
