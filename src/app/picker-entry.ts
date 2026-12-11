import { resourceImagePaths } from "../resources.ts"
import { type TileRect } from "../tiles.ts"
import { orientation, theme } from "./dom"
import { showError } from "./file-operations"
import { sogouDocuments } from "./format-modules"
import { appState } from "./state"
import { type StyleImagePickerTarget } from "./types"

type ImagePickersModule = typeof import("./image-pickers")
type StylePickerModule = typeof import("./style-picker")

let pickers: { imageMod: ImagePickersModule; styleMod: StylePickerModule } | undefined
let loadingPickers: Promise<{ imageMod: ImagePickersModule; styleMod: StylePickerModule }> | undefined

export function pickableImagePaths(): string[] {
  const archive = appState.archive
  const names = archive?.names() ?? []
  if (archive?.format !== "ssf") return resourceImagePaths(names, theme.value, orientation.value)
  const pkg = sogouDocuments!.ssfPackage()
  const roots = [sogouDocuments!.ssfThemeFolder(), pkg && `${pkg.resolution}/`, "default/", "default/res/"].filter((root): root is string => Boolean(root))
  return names.filter((path) => /\.(?:png|webp|jpe?g)$/i.test(path)
    && roots.some((root) => path.startsWith(root) && !path.slice(root.length).includes("/")))
}

export async function ensurePickers(): Promise<{ imageMod: ImagePickersModule; styleMod: StylePickerModule }> {
  if (pickers) return pickers
  loadingPickers ??= Promise.all([
    import("./image-pickers"),
    import("./style-picker"),
  ]).then(async ([imageMod, styleMod]) => {
    await imageMod.wirePickers()
    pickers = { imageMod, styleMod }
    return pickers
  }).catch((error) => {
    loadingPickers = undefined
    throw error
  })
  return loadingPickers
}

export function openStylePicker(input: HTMLInputElement, highlighted = false, initialImages = false, fullscreen = false): void {
  if (input.disabled) return
  if (pickers) {
    pickers.styleMod.openStylePicker(input, highlighted, initialImages, fullscreen)
    return
  }
  const archive = appState.archive
  void ensurePickers().then(({ styleMod }) => {
    if (appState.archive === archive && !input.disabled) styleMod.openStylePicker(input, highlighted, initialImages, fullscreen)
  }).catch((error) => showError(error, "加载样式选择器"))
}

export function openAnimationStylePicker(current: string, choices: ReadonlyMap<string, string>, commit: (animation: string) => void): void {
  if (pickers) {
    pickers.styleMod.openAnimationStylePicker(current, choices, commit)
    return
  }
  const archive = appState.archive
  void ensurePickers().then(({ styleMod }) => {
    if (appState.archive === archive) styleMod.openAnimationStylePicker(current, choices, commit)
  }).catch((error) => showError(error, "加载动画样式选择器"))
}

export function openImageSlicePicker(path: string, target: StyleImagePickerTarget, selectedSource?: TileRect): void {
  if (!appState.archive?.isImage(path)) return
  if (pickers) {
    pickers.imageMod.openImageSlicePicker(path, target, selectedSource)
    return
  }
  const archive = appState.archive
  void ensurePickers().then(({ imageMod }) => {
    if (appState.archive === archive && archive.isImage(path)) imageMod.openImageSlicePicker(path, target, selectedSource)
  }).catch((error) => showError(error, "加载图片切片选择器"))
}

export function openImagePickerList(): void {
  if (!appState.archive || (!appState.pickerTarget && !appState.resourcePickerSelect)) return
  if (pickers) {
    pickers.imageMod.openImagePickerList()
    return
  }
  const archive = appState.archive
  void ensurePickers().then(({ imageMod }) => {
    if (appState.archive === archive) imageMod.openImagePickerList()
  }).catch((error) => showError(error, "加载图片选择器"))
}

export async function showPickerWindow(
  view: "image" | "list" | "styles",
  title: string,
  width: number,
  height: number,
  fullscreen = false,
): Promise<void> {
  const { imageMod } = await ensurePickers()
  return imageMod.showPickerWindow(view, title, width, height, fullscreen)
}

export function clearImageSlicePicker(): void {
  pickers?.imageMod.clearImageSlicePicker()
}

export function createImageStyleReference(target: HTMLInputElement, currentID: string, value: string, highlighted: boolean): boolean {
  return pickers?.styleMod.createImageStyleReference(target, currentID, value, highlighted) ?? false
}

export function duplicateStyle(styleID: string): string | undefined {
  return pickers?.styleMod.duplicateStyle(styleID)
}
