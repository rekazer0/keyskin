// Where an open Sogou skin keeps what the editor shows. A Sogou skin has no layouts: the canvas lists
// the boards of Sogou's official skeleton (`<theme>/skin/<orientation>/py_9.ini`, held apart from the
// document and never saved); everything the user sees as source or edits is one of the skin's own files.

import { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import { documentPackage } from "../ssf/ssf-package.ts"
import { parseSsfOpeningAnimation } from "../ssf/ssf-backlight.ts"
import { ssfKeyBinding, ssfQwerty, type SsfKeyBinding } from "../ssf/ssf-keymap.ts"
import { ssfResolutionTwins } from "../ssf/ssf-resolutions.ts"
import { ssfForeground, ssfSoundSection } from "../ssf/ssf-parts.ts"
import type { SsfPackage, SsfTheme } from "../ssf/ssf-package.ts"
import { orientation, theme } from "./dom"
import { appState } from "./state"


/** Parse the open SSF archive once per revision for both document and preview consumers. */
export function ssfDocumentPackage(archive: SkinArchive): SsfPackage {
  const cached = appState.ssfPackage
  if (cached?.archive === archive && cached.revision === archive.revision) return cached.pkg
  const pkg = documentPackage(archive)
  appState.ssfPackage = { archive, revision: archive.revision, pkg }
  return pkg
}
export const SSF_SOUNDS_PATH = "default/sound_android.ini"

/** The open Sogou skin as a package; undefined for other formats or a skin missing its main files. */
export function ssfPackage(): SsfPackage | undefined {
  const archive = appState.archive
  if (archive?.format !== "ssf") return
  try {
    return ssfDocumentPackage(archive)
  } catch {
    return undefined
  }
}

export function ssfTheme(): SsfTheme {
  return theme.value === "dark" ? "dark" : "light"
}

export function ssfOpeningAnimation() {
  const pkg = ssfPackage()
  return pkg && parseSsfOpeningAnimation(pkg, ssfTheme())
}

/** Folder (with trailing slash) holding the current look's phoneSkin.ini / keys.ini / anim.ini. */
export function ssfThemeFolder(): string | undefined {
  return ssfPackage()?.folder(ssfTheme())
}

export function ssfSkinPath(): string | undefined {
  const folder = ssfThemeFolder()
  return folder && `${folder}phoneSkin.ini`
}

export function ssfKeysPath(): string | undefined {
  const folder = ssfThemeFolder()
  return folder && `${folder}keys.ini`
}

/** A Sogou file as an INI document; an absent file reads as empty so sections can be added to it. */
export function ssfDocument(path: string): IniDocument {
  return IniDocument.parse(appState.archive?.isText(path) ? appState.archive.getText(path) : "")
}

/** Sogou's official skeleton laid out for the open skin (ssf-preview.ts); undefined for other documents. */
export function ssfSkeleton(): SkinArchive | undefined {
  const skeleton = appState.ssfSkeleton
  return appState.archive?.format === "ssf" && skeleton?.archive === appState.archive ? skeleton.boards : undefined
}

/** A skeleton board of the current look and orientation. */
export function isSsfBoardPath(path: string): boolean {
  const folder = `${theme.value}/skin/${orientation.value}/`
  return Boolean(ssfSkeleton()?.isText(path)) && path.startsWith(folder)
    && /\.ini$/i.test(path) && !/\/gen\.ini$/i.test(path) && !path.slice(folder.length).includes("/")
}

/** A skeleton board as the canvas lays it out. */
export function ssfBoardDocument(path: string): IniDocument | undefined {
  const skeleton = ssfSkeleton()
  return skeleton?.isText(path) ? IniDocument.parse(skeleton.getText(path)) : undefined
}

/** The Sogou classes canvas key `section` of the open board is drawn from. */
function ssfSectionBinding(section: string): { section: string; action: string; sourceSection?: string; binding: SsfKeyBinding } | undefined {
  const document = appState.layoutDocument
  if (!document || !isSsfBoardPath(appState.layoutPath)) return
  const action = document.get(section, "CENTER")?.trim()
  const sourceSection = document.get(section, "SSF_SECTION")?.trim()
  const layout = appState.layoutPath.split("/").pop()!
  return action ? { section, action, sourceSection, binding: ssfKeyBinding(layout, action, orientation.value === "land", sourceSection, document.get(section, "SSF_BG"), document.get(section, "SSF_FG")) } : undefined
}

/** The Sogou classes the selected canvas key is drawn from. */
export function ssfSelectedBindings(): Array<{ section: string; action: string; sourceSection?: string; binding: SsfKeyBinding }> {
  return appState.selectedKeySections.flatMap((section) => ssfSectionBinding(section) ?? [])
}

/** The file canvas key `section` plays, read from the skin's own sound_android.ini: its class's `sound`, else `[Key]`. */
export function ssfKeySoundPath(section: string): string | undefined {
  const pkg = ssfPackage()
  if (!pkg) return
  const sounds = pkg.ini(SSF_SOUNDS_PATH)
  const owner = ssfSoundSection(sounds, ssfSectionBinding(section)?.binding) ?? ssfSoundSection(sounds, undefined)
  const sound = owner && sounds.get(owner, "sound")?.trim()
  return sound ? pkg.soundPath(ssfTheme(), sound) : undefined
}

/** 26-key boards read their own `_Qwerty` / `_Latin` classes (the preview decides the same way). */
export function ssfQwertyBoard(path = appState.layoutPath): boolean {
  return ssfQwerty(path)
}

export function ssfForegroundOffset(section: string, dx: number, dy: number): { path: string; before: string; after: string }[] {
  const archive = appState.archive!, layout = appState.layoutDocument!, folder = ssfThemeFolder()
  const layoutName = appState.layoutPath.split("/").pop()!
  const binding = ssfKeyBinding(layoutName, layout.get(section, "CENTER")?.trim() ?? "", orientation.value === "land",
    layout.get(section, "SSF_SECTION"), layout.get(section, "SSF_BG"), layout.get(section, "SSF_FG"))
  if (!folder || !binding) throw new Error("这个搜狗前景没有可调整的位置")
  const skinPath = `${folder}phoneSkin.ini`
  const paths = [skinPath, ...ssfResolutionTwins(archive.names(), skinPath, ssfPackage()?.folder("light").split("/")[1] || undefined)]
  return paths.flatMap((path, index) => {
    const keysPath = path.replace(/phoneSkin\.ini$/, "keys.ini")
    if (index && !archive.isText(keysPath)) return []
    const before = archive.getText(keysPath), keys = IniDocument.parse(before)
    const foreground = ssfForeground(IniDocument.parse(archive.getText(path)), keys, binding)
    if (foreground?.kind !== "keys") {
      if (!index) throw new Error("只有配置了前景图片的搜狗按键可以拖动位置")
      return []
    }
    const rect = foreground.rect
    if (!rect || rect[2] <= rect[0] || rect[3] <= rect[1]) {
      if (!index) throw new Error("这个搜狗前景没有可平移的 FG_RECT")
      return []
    }
    keys.set(foreground.owner, "FG_RECT", rect.map((value, i) => Number((value + (i % 2 ? dy : dx)).toFixed(8))).join(","))
    return [{ path: keysPath, before, after: keys.toString() }]
  })
}

/** 保留图片配置原拉伸参数，只替换文件名或样式段名。 */
export function withFile(value: string | undefined, file: string): string {
  const rest = value?.split(",").slice(1) ?? []
  return [file, ...rest].join(",")
}

/** 按搜狗状态回退规则读取图片配置（PRESSED 回退 NORMAL，ICON_PRESSED 回退 ICON）。 */
export function stateImage(document: IniDocument, section: string, key: string): string | undefined {
  return document.get(section, key) ?? document.get(section, key === "ICON_PRESSED" ? "ICON" : "NORMAL")
}
