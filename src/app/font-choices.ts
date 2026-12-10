import { embeddedFontPath, loadEmbeddedFont, type EmbeddedFont } from "../atlas.ts"
import { isFontFile, skinFontFiles, skinStylePaths, themeOfPath } from "../font-files.ts"
import { styleConfigPath } from "./config-context"
import { theme } from "./dom"
import { sogouDocuments } from "./format-modules"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

export const SYSTEM_FONTS = [
  { value: "", label: "系统默认" }, { value: "sans-serif", label: "无衬线" }, { value: "serif", label: "衬线" }, { value: "monospace", label: "等宽" },
]

export type FontChoice = {
  value: string
  label: string
  detail?: string
  family?: string
  load?: (preview?: AbortSignal) => EmbeddedFont | undefined
  missing?: boolean
}

export async function resolveFontChoice(choice: FontChoice, preview?: AbortSignal): Promise<{ family?: string; loaded: boolean }> {
  if (choice.missing) return { loaded: false }
  if (!choice.load) return { family: choice.family, loaded: true }
  const font = choice.load(preview)
  return font && await font.ready ? { family: font.family, loaded: true } : { loaded: false }
}

/** 只有带 CSS 的百度皮肤（BDI/BDS）有字体文件与 FONT_PATH；BDA、搜狗、手心皮肤不显示这组控件。 */
export function fontStylePaths(scope = theme.value): string[] {
  const archive = appState.archive
  if (!archive || archive.format !== "bdi" && archive.format !== "bds") return []
  return skinStylePaths(archive.names()).filter(path => themeOfPath(path) === scope)
}

export function fontStylePath(scope = theme.value): string {
  return fontStylePaths(scope).find(path => path === styleConfigPath().replace(/^[^/]+/, scope)) ?? fontStylePaths(scope)[0] ?? styleConfigPath()
}

export function styleFontReference(scope = theme.value): string {
  return cachedIniDocument(fontStylePath(scope))?.get("GLOBAL", "FONT_PATH")?.trim() ?? ""
}

/** 字体候选与画布使用同一个文件解析器；系统字体仍可直接输入。 */
export function skinFontChoices(inherited = "", sourcePath = styleConfigPath()): FontChoice[] {
  const archive = appState.archive
  const files = archive?.names() ?? []
  const paths = new Map(files.map(path => [path.toLowerCase(), path]))
  const pkg = archive?.format === "ssf" ? sogouDocuments!.ssfPackage() : undefined
  const make = (value: string, label = value): FontChoice => {
    const reference = value || inherited
    const path = archive && (archive.format === "ssf" ? pkg?.path(sogouDocuments!.ssfTheme(), reference)
      : isFontFile(reference) && archive.getBytes(reference) ? reference : embeddedFontPath(paths, sourcePath, reference, true))
    return { value, label, detail: path, ...(path && archive ? { load: preview => loadEmbeddedFont(archive, path, preview) } : { family: reference || undefined }),
      missing: Boolean(reference && !path && isFontFile(reference)) }
  }
  if (archive?.format === "sxi" || archive?.format === "bda") return SYSTEM_FONTS.map(choice => make(choice.value, choice.label))
  const names = [...new Set(skinFontFiles(files).filter(path => !["bdi", "bds"].includes(archive?.format ?? "") || themeOfPath(path) === themeOfPath(sourcePath)).map(path => path.split("/").pop()!))]
  return [make("", inherited ? "继承皮肤字体" : "系统默认"), ...names.map(name => make(name))]
}

export function styleFontChoices(): FontChoice[] {
  return skinFontChoices(styleFontReference())
}
