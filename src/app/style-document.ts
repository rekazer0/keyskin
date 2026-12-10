import type { IniDocument } from "../ini.ts"
import { asObject } from "../json-value.ts"
import type { SkinArchive } from "../skin.ts"
import { isStyleAnimationField } from "../style-animation-fields.ts"
import { setSourceValue, styleConfigPath } from "./config-context"
import { orientation, theme } from "./dom"
import { commitText, isEditing, updateDirty } from "./edit-history"
import { bdaEditor, palmInspector } from "./format-modules"
import { refreshPreview } from "./preview-render"
import { appState } from "./state"
import type { StyleKind } from "./types"

/**
 * 检查器每重建一次，就会把同一份配置问几十次（每个文字属性、每个样式层各一次）。20k 行的
 * default.css 解析一次再加建索引约 2ms，重复几十次就是选中按键时那一下卡顿。这里按 路径+字节
 * 缓存一份**只读**文档；要写回的地方仍然用 `archive.readIni`，改不到缓存里的实例。
 */
const documents = new WeakMap<SkinArchive, Map<string, { bytes: Uint8Array; text: string; format: string; document: IniDocument }>>()

export function cachedIniDocument(path: string, archive = appState.archive): IniDocument | undefined {
  if (!archive) return
  let files = documents.get(archive)
  if (!archive.isText(path)) {
    files?.delete(path)
    return
  }
  if (!files) documents.set(archive, files = new Map())
  const bytes = archive.getBytes(path)!
  const cached = files.get(path)
  if (cached?.format === archive.format && cached.bytes === bytes) return cached.document
  const text = archive.getText(path)
  const document = cached?.format === archive.format && cached.text === text ? cached.document : archive.readIni(path, text)
  files.set(path, { bytes, text, format: archive.format, document })
  return document
}

export const recentStyleScope = () => `${theme.value}|${orientation.value}|${styleConfigPath()}`

export function rememberStyle(id: string): void {
  const archive = appState.archive
  if (!archive) return
  const scopes = appState.recentStyles.get(archive) ?? new Map<string, string[]>()
  const scope = recentStyleScope()
  scopes.set(scope, [id, ...scopes.get(scope) ?? []].filter((value, index, ids) => ids.indexOf(value) === index).slice(0, 12))
  appState.recentStyles.set(archive, scopes)
}

export function stylePickerLabel(styleID: string): string {
  return appState.archive?.format === "bda" ? String(bdaEditor?.bdaStyleRef(styleID)?.key ?? styleID) : styleID
}

export function availableStyleIDs(): string[] {
  if (!appState.archive) return []
  if (appState.archive.format === "bda") {
    const appearance = bdaEditor?.currentBdaAppearance()?.appearance
    if (!appearance) return []
    return [
      ...[...appearance.imageStyles.keys()].map((key) => bdaEditor!.bdaStyleID({ type: "image", key })),
      ...[...appearance.colorStyles.keys()].map((key) => bdaEditor!.bdaStyleID({ type: "color", key })),
      ...[...appearance.textStyles.keys()].map((key) => bdaEditor!.bdaStyleID({ type: "text", key })),
    ]
  }
  if (appState.archive.format === "sxi") return palmInspector!.palmStyleIDs()
  return (styleConfigDocument()?.sections() ?? [])
    .flatMap((section) => section.match(/^STYLE(\d+)$/)?.[1] ?? [])
    .sort(new Intl.Collator(undefined, { numeric: true }).compare)
}

/** 按样式内容判定类型：动画优先，其次图片、文字、纯颜色和音效；INFO 只是备注，不算属性。 */
export function styleKind(styleID: string, styles = styleConfigDocument()): StyleKind {
  if (appState.archive?.format === "bda") return bdaEditor?.bdaStyleRef(styleID)?.type ?? "empty"
  if (appState.archive?.format === "sxi") return palmInspector!.palmStyleKind(styleID)
  const keys = new Set(styles?.entries(`STYLE${styleID}`).filter((entry) => entry.key !== "INFO" && entry.value.trim()).map((entry) => entry.key) ?? [])
  const has = (pattern: RegExp) => [...keys].some((key) => pattern.test(key))
  if ([...keys].some(isStyleAnimationField)) return "anim"
  if (has(/^(?:NM|HL)_IMG$/)) return "image"
  if (styles?.get(`STYLE${styleID}`, "SHOW") !== undefined || has(/^(?:FONT(?:_|$)|BOLD$|ITALIC$|UNDERLINE$|STRIKE)/)) return "text"
  if (has(/^(?:NM|HL)_COLOR$/)) return "color"
  if (keys.has("PRESS_SOUND_PATH")) return "sound"
  return keys.size ? "text" : "empty"
}

/** The press sound file a style plays: default.css PRESS_SOUND_PATH, or a Palm style's `s_4.path_1`. */
export function styleSoundFile(styleID: string, styles = styleConfigDocument()): string | undefined {
  if (appState.archive?.format === "sxi") return palmInspector!.palmStyleSound(styleID)
  return styles?.get(`STYLE${styleID}`, "PRESS_SOUND_PATH")?.trim() || undefined
}

/** Whether new styles can be added: BDI/BDS to their default.css, Palm to skin.json; BDA styles are typed. */
export function canAddStyle(): boolean {
  const archive = appState.archive
  return archive?.format === "sxi" ? Boolean(asObject(palmInspector?.openPalmSkin()?.[palmInspector!.palmTheme()])) : Boolean(archive?.isText(styleConfigPath()) && archive.format !== "bda")
}

/** default.css 的只读视图：检查器一次重建会问几十次，交给 style-document.ts 的缓存。 */
export function styleConfigDocument(): IniDocument | undefined {
  return cachedIniDocument(styleConfigPath())
}

function nextStyleConfigID(styles: IniDocument): number {
  let max = 0
  for (const section of styles.sections()) {
    const match = /^STYLE(\d+)$/.exec(section)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max + 1
}

/**
 * default.css 的一次改动：一个撤销步骤，源码编辑器正显示它时同步。STYLE_NUM 记的是最大编号，
 * 新建超过它就跟上，删掉的正是它就退到剩下的最大编号。
 */
export function editStyleConfig(change: (styles: IniDocument) => void): boolean {
  const path = styleConfigPath()
  if (!appState.archive?.isText(path) || !isEditing()) return false
  const styles = appState.archive.readIni(path)
  const before = styles.toString()
  const counter = Number(styles.get("GLOBAL", "STYLE_NUM") ?? -1)
  const had = styles.sections().includes(`STYLE${counter}`)
  change(styles)
  const ids = styles.sections().flatMap((section) => /^STYLE(\d+)$/.exec(section)?.[1] ?? []).map(Number)
  const max = Math.max(0, ...ids)
  if (!Number.isFinite(counter) || max > counter || had && !ids.includes(counter)) styles.set("GLOBAL", "STYLE_NUM", String(max))
  const text = styles.toString()
  if (text === before) return false
  commitText(path, before, text)
  if (appState.selectedPath === path) setSourceValue(text)
  refreshPreview()
  updateDirty()
  return true
}

export { nextStyleConfigID }
