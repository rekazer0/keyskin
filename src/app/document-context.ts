import type { SkinArchive } from "../skin.ts"
import { declaredSkinPlatform } from "../export.ts"
import { theme, orientation, layout } from "./dom"
import { appState } from "./state"
import { syncSegmentedControls } from "./mobile-layout"
import { variantCopyPaths } from "../panel-tools.ts"
import { showError, showStatus } from "./file-operations"
import { renderFiles } from "./file-tree"
import { updateDirty, commitBatch } from "./edit-history"
import { bdaEditor, palmInspector } from "./format-modules"
import { layoutSource } from "./config-context"
import { IniDocument } from "../ini.ts"
import { type VisualResolver, AtlasResolver } from "../atlas.ts"

export function preferredPath(): string {
  return `${theme.value}/skin/${orientation.value}/${layout.value}`
}

export function selectedVariant(): { theme: "light" | "dark"; orientation: "port" | "land" } {
  const match = appState.layoutPath.match(/^(light|dark)\/skin\/(port|land)\//)
  return {
    theme: (match?.[1] as "light" | "dark") ?? theme.value as "light" | "dark",
    orientation: (match?.[2] as "port" | "land") ?? orientation.value,
  }
}

function preferredVariantExists(path: string): boolean {
  return appState.archive?.format === "bda"
    ? bdaEditor!.bdaAvailableLayoutPaths().includes(path)
    : Boolean(appState.archive?.names().includes(path))
}

export function createMissingVariant(path: string): boolean {
  if (!appState.archive || preferredVariantExists(path)) return true
  const { theme: sourceTheme, orientation: sourceOrientation } = selectedVariant()
  const targetTheme = theme.value as "light" | "dark"
  const targetOrientation = orientation.value
  const label = sourceTheme !== targetTheme
    ? `${targetTheme === "dark" ? "深色" : "浅色"}布局`
    : `${targetOrientation === "land" ? "横屏" : "竖屏"}布局`
  const copies = variantCopyPaths(appState.archive.names(), sourceTheme, sourceOrientation, targetTheme, targetOrientation)
  if (!copies.some(({ target }) => target === path)) {
    theme.value = sourceTheme
    orientation.value = sourceOrientation
    syncSegmentedControls()
    showError(new Error("当前配置没有可复制的对应布局"), `创建${label}`)
    return false
  }
  commitVariantCopies(copies, label)
  renderFiles()
  return true
}

export function createSkinTheme(target: string): boolean {
  const archive = appState.archive
  if (!archive) return false
  const label = `${target === "dark" ? "深色" : "浅色"}目录`
  const copies = variantCopyPaths(archive.names(), theme.value, orientation.value, target, orientation.value)
  if (!copies.length) {
    showError(new Error("当前外观没有可复制的文件"), `创建${label}`)
    return false
  }
  if (copies.some(({ target }) => archive.getSourceBytes(archive.sourcePath(target)))) {
    showError(new Error("目标路径已被其他文件占用"), `创建${label}`)
    return false
  }
  commitVariantCopies(copies, label)
  return true
}

function commitVariantCopies(copies: ReturnType<typeof variantCopyPaths>, label: string): void {
  const archive = appState.archive!
  commitBatch(copies.map(({ source, target }) => ({ kind: "bytes", path: target, before: archive.getBytes(target), after: archive.getBytes(source)!.slice() })))
  updateDirty()
  showStatus(`已创建${label}`)
}

export function textDocument(path: string): IniDocument | undefined {
  const source = layoutSource()
  if (source?.isText(path)) return IniDocument.parse(source.getText(path))
  return bdaEditor?.bdaTextDocument(path)
}

/** Palm documents resolve styles from skin.json itself; Sogou boards draw with the official skeleton's styles. */
export function visualResolver(): VisualResolver | undefined {
  const source = layoutSource()
  if (!appState.archive || !source) return
  const appearancePath = appState.archive.format === "bda" ? bdaEditor!.bdaAppearancePath(appState.archive, theme.value, orientation.value) : undefined
  const appearanceBytes = appearancePath ? appState.archive.getBytes(appearancePath) : undefined
  // 新建解析器会重新解析样式、重新解码全部 PNG；归档内容（revision）与主题方向不变时复用，保留位图缓存。
  const key = [appState.archive, appState.archive.revision, appState.bdaBase, appState.bdaBase?.revision, source, appearanceBytes, theme.value, orientation.value]
  if (appState.cachedVisualResolver?.key.every((value, index) => value === key[index])) return appState.cachedVisualResolver.resolver
  // A BDA without this look's appearanceConfig has nothing to draw; it never falls back to the INI atlas.
  if (appState.archive.format === "bda" && !appearanceBytes) return
  const resolver = appearanceBytes
    ? new bdaEditor!.BdaResolver(appState.archive, appearanceBytes, appState.bdaBase, theme.value, orientation.value)
    : appState.archive.format === "sxi"
      ? new palmInspector!.PalmStyles(appState.archive, palmInspector!.palmSkin(appState.archive), theme.value === "dark" ? "night" : "default", orientation.value === "land" ? "land" : "port")
      : new AtlasResolver(source, theme.value, orientation.value)
  appState.cachedVisualResolver = { key, resolver }
  return resolver
}

export function skinPlatform(archive: SkinArchive): "ios" | "android" {
  return archive.format === "bda" ? bdaEditor!.bdaPlatform(archive) === "ios" ? "ios" : "android" : declaredSkinPlatform(archive)
}
