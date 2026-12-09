import { theme, orientation, layout } from "./dom"
import { appState } from "./state"
import { scaleIniDocument } from "../panel-tools.ts"
import { showError } from "./file-operations"
import { updateDirty, isEditing, commitBytes } from "./edit-history"
import { type BdaAppearance, bdaAppearancePath, type BdaAppearanceStyleGroup, type BdaAppearancePart, bdaLayoutDocument } from "../bda.ts"
import { decodeBdaAppearance } from "../bda-decode.ts"
import { decodedBdaAppearancePart, decodedBdaEditorSource, decodedBdaSource, applyDecodedBdaAppearancePart, bdaDecodedSourceEditable, applyDecodedBdaSource } from "../bda-source.ts"
import { bdaLayoutNames } from "../bda-resolver.ts"
import { deferNumberInputRefresh } from "../number-input-wheel.ts"
import { setSourceValue } from "./config-context"
import { preferredPath } from "./document-context"
import { source } from "./canvas-interaction"
import { refreshPreview } from "./preview-render"
import { populateKeyInspector } from "./key-inspector"
import { IniDocument } from "../ini.ts"

export function bdaBasePath(path = preferredPath()): string {
  return path.replace(/^(?:dark|light)\/skin\//, "light/skin/")
}

export function currentBdaAppearance(): { path: string; bytes: Uint8Array; appearance: BdaAppearance } | undefined {
  if (!appState.archive || appState.archive.format !== "bda") return
  const path = bdaAppearancePath(appState.archive, theme.value, orientation.value)
  const bytes = path && appState.archive.getBytes(path)
  return path && bytes ? { path, bytes, appearance: decodeBdaAppearance(bytes) } : undefined
}

export const bdaAppearanceStyleGroups = [
  ["imageStyles", "图片样式"],
  ["textStyles", "文字样式"],
] as const satisfies ReadonlyArray<readonly [BdaAppearanceStyleGroup, string]>

export function bdaAppearanceStylePath(group: BdaAppearanceStyleGroup): string {
  return `${theme.value}/skin/${orientation.value}/.appearance/${group}.json`
}

export function bdaAppearancePart(path: string): BdaAppearancePart | undefined {
  if (!appState.archive || appState.archive.format !== "bda") return
  const prefix = `${theme.value}/skin/${orientation.value}/`
  if (!path.startsWith(prefix)) return
  const style = path.slice(prefix.length).match(/^\.appearance\/(imageStyles|textStyles|colorStyles)\.json$/)
  if (style) return { kind: "styles", group: style[1] as BdaAppearanceStyleGroup }
  if (path.slice(prefix.length).includes("/")) return
  const panelName = path.slice(prefix.length).replace(/\.ini$/i, "")
  if (!/\.ini$/i.test(path) || !currentBdaAppearance()?.appearance.panels.has(panelName)) return
  return { kind: "panel", name: panelName }
}

export function isBdaAppearancePartPath(path: string): boolean {
  return Boolean(bdaAppearancePart(path))
}

export function refreshSelectedBdaSource(): void {
  if (deferNumberInputRefresh(refreshSelectedBdaSource, refreshSelectedBdaSource)) return
  if (!appState.archive || appState.archive.format !== "bda") return
  const part = bdaAppearancePart(appState.selectedPath)
  if (part) {
    const info = currentBdaAppearance()
    if (info) setSourceValue(part.kind === "styles" ? decodedBdaEditorSource(info.path, info.bytes) : decodedBdaAppearancePart(info.bytes, part))
    return
  }
  if (appState.archive.isBdaConfig(appState.selectedPath)) {
    const bytes = appState.archive.getBytes(appState.selectedPath)
    if (bytes) setSourceValue(decodedBdaEditorSource(appState.selectedPath, bytes))
    return
  }
  if (!isBdaVirtualTextPath(appState.selectedPath)) return
  const info = currentBdaAppearance()
  if (info) setSourceValue(decodedBdaSource(info.path, info.bytes, appState.selectedPath.split("/").pop()))
}

export function commitBdaSourceEdit(): void {
  if (!isEditing() || !appState.archive) return
  const part = bdaAppearancePart(appState.selectedPath)
  if (part) {
    const info = currentBdaAppearance()
    if (!info) return
    try {
      const after = part.kind === "styles"
        ? applyDecodedBdaSource(info.path, info.bytes, source.value)
        : applyDecodedBdaAppearancePart(info.path, info.bytes, source.value, part)
      commitBytes(info.path, info.bytes, after)
      refreshBdaLayout(appState.layoutPath)
      refreshSelectedBdaSource()
      refreshPreview()
      populateKeyInspector()
      updateDirty()
    } catch (error) {
      refreshSelectedBdaSource()
      showError(error, "编辑 appearanceConfig 片段")
    }
    return
  }
  if (!appState.archive.isBdaConfig(appState.selectedPath) || !bdaDecodedSourceEditable(appState.selectedPath)) return
  const before = appState.archive.getBytes(appState.selectedPath)
  if (!before) return
  try {
    const after = applyDecodedBdaSource(appState.selectedPath, before, source.value)
    commitBytes(appState.selectedPath, before, after)
    if (/appearanceConfig$/i.test(appState.selectedPath)) refreshBdaLayout(appState.layoutPath)
    setSourceValue(decodedBdaEditorSource(appState.selectedPath, after))
    refreshPreview()
    populateKeyInspector()
    updateDirty()
  } catch (error) {
    setSourceValue(decodedBdaEditorSource(appState.selectedPath, before))
    showError(error, "编辑 BDA JSON")
  }
}

export function bdaAvailableLayoutPaths(appearance = theme.value, direction = orientation.value): string[] {
  if (!appState.archive || appState.archive.format !== "bda") return []
  const path = bdaAppearancePath(appState.archive, appearance, direction)
  const appearanceBytes = path && appState.archive.getBytes(path)
  if (!appearanceBytes) return []
  const prefix = `${appearance}/skin/${direction}/`
  return bdaLayoutNames(appearanceBytes)
    .map((name) => `${prefix}${name.replace(/\.ini$/i, "")}.ini`)
    .filter((name) => appState.bdaBase?.isText(bdaBasePath(name)))
}

export function isBdaVirtualTextPath(path: string): boolean {
  return Boolean(appState.archive?.format === "bda" && appState.bdaBase?.isText(bdaBasePath(path)))
}

export function isBdaLayoutPath(path: string): boolean {
  return isBdaVirtualTextPath(path) && /\.ini$/i.test(path)
}

export function bdaTextDocument(path: string): IniDocument | undefined {
  if (isBdaVirtualTextPath(path)) {
    let base = IniDocument.parse(appState.bdaBase!.getText(bdaBasePath(path)))
    const info = currentBdaAppearance()
    const width = Number(base.get("PANEL", "SIZE")?.split(",")[0])
    if (info?.appearance.designWidth && width) {
      base = scaleIniDocument(base, info.appearance.designWidth / width, info.appearance.designWidth / width)
    }
    return info ? bdaLayoutDocument(base, info.appearance, layout.value) : base
  }
}

export function refreshBdaLayout(path = preferredPath()): boolean {
  const info = currentBdaAppearance()
  const basePath = bdaBasePath(path)
  if (!info || !appState.bdaBase?.isText(basePath)) return false
  appState.layoutPath = path
  let base = IniDocument.parse(appState.bdaBase.getText(basePath))
  const width = Number(base.get("PANEL", "SIZE")?.split(",")[0])
  if (info.appearance.designWidth && width) {
    base = scaleIniDocument(base, info.appearance.designWidth / width, info.appearance.designWidth / width)
  }
  appState.layoutDocument = bdaLayoutDocument(
    base,
    info.appearance,
    path.split("/").pop() ?? layout.value,
  )
  return true
}
