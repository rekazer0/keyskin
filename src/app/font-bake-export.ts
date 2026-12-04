// 导出 BDI/BDS 时把按键文字切成字体图片（规则见 font-bake.ts）。编辑器里的皮肤始终保持文字，
// 只有写出去的皮肤包被改写；打开带切片的皮肤时询问是否还原成文字。
import { IniDocument } from "../ini.ts"
import { SkinArchive } from "../skin.ts"
import { parseTextTransform, TEXT_TRANSFORM, withTextTransform, type TextTransform } from "../text-transform.ts"
import { designPixelBudget } from "../psd-design.ts"
import { canvasFontFamily, embeddedFontPath, fontWeight, isTransparentColor, loadEmbeddedFont, parseColor, releaseEmbeddedFonts, withTextShadow } from "../atlas.ts"
import { fontSearchDirectories, resolveFontReference, skinStylePaths, themeOfPath } from "../font-files.ts"
import {
  bakeableStyles,
  bakedImageBase,
  bakedTileText,
  keyForegroundStyleIDs,
  layoutsUsingStyle,
  packTiles,
  usesBakedFontImage,
  withBakedStyles,
  withoutBakedStyles,
} from "../font-bake.ts"
import { composePng, updateFileOperationProgress, waitForInterfacePaint } from "./file-operations"
import { ask } from "./ask"

/** 文字样式的向下阴影（BORDER_COLOR / BORDER_SIZE）：客户端只在旧版安卓绘制，切片时按同一参数画进图片。 */
function textShadow(fields: Record<string, string>): { color: string; size: number } | undefined {
  const size = Number(fields.BORDER_SIZE)
  const color = parseColor(fields.BORDER_COLOR)
  return Number.isFinite(size) && size > 0 && color && !isTransparentColor(color) ? { color, size } : undefined
}

/** 一段按键文字：按 FONT_SIZE 画在透明底上，以文字中线居中，与真机前景图的居中方式一致。 */
function renderLabel(
  text: string,
  font: string,
  fontSize: number,
  color: string,
  shadow: { color: string; size: number } | undefined,
  transform: TextTransform | undefined,
  reserve: (pixels: number) => void,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")
  if (!context) throw new Error("无法创建文字画布")
  context.font = font
  // 阴影向下偏移并带模糊：四周留出同样的余量，切片居中后文字仍然是居中的。
  const pad = shadow ? Math.ceil(shadow.size + shadow.size / 5) + 2 : 2
  const [sx, sy, dx, dy] = transform ?? [1, 1, 0, 0]
  context.textAlign = "center"
  context.textBaseline = "middle"
  const metrics = context.measureText(text)
  const halfWidth = Math.max(metrics.width / 2, metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxRight)
  const halfHeight = Math.max(fontSize * 0.75, metrics.actualBoundingBoxAscent, metrics.actualBoundingBoxDescent)
  const width = Math.ceil(2 * (halfWidth * sx + Math.abs(dx) + pad))
  const height = Math.ceil(2 * (halfHeight * sy + Math.abs(dy) + pad))
  reserve(width * height)
  canvas.width = Math.max(1, width)
  canvas.height = Math.max(1, height)
  // 改尺寸会重置画布状态，字体与对齐要在之后设置。
  context.font = font
  context.fillStyle = color
  context.textAlign = "center"
  context.textBaseline = "middle"
  withTextTransform(context, canvas.width / 2, canvas.height / 2, transform, (x, y) =>
    withTextShadow(context, shadow && { shadowColor: shadow.color, shadowSize: shadow.size }, () => context.fillText(text, x, y)))
  return canvas
}

/**
 * 把一份 CSS 里百度安卓画不出来的按键文字切成图片，直接改写 archive；返回切出的文字数。
 * 要切的：用了皮肤字体（样式 FONT_PATH / FONT_NAME 指向的字体文件，否则 GLOBAL FONT_PATH）、设了字重、
 * 设了文字阴影、在画布调整过大小，或之前切过的样式。只写系统字体名的不切。
 */
async function bakeStyle(archive: SkinArchive, path: string): Promise<void> {
  const css = archive.getText(path)
  const names = archive.names()
  const layouts = layoutsUsingStyle(names, path).map((layout) => archive.getText(layout))
  const candidates = bakeableStyles(css, keyForegroundStyleIDs(layouts))
  if (!candidates.length) return
  const embedded = (reference: string | undefined, extensions = false) => {
    const file = embeddedFontPath(names, path, reference, extensions)
    return file ? loadEmbeddedFont(archive, file) : undefined
  }
  const globalReference = IniDocument.parse(css).get("GLOBAL", "FONT_PATH")?.trim()
  const globalPath = globalReference && resolveFontReference(names, globalReference, fontSearchDirectories(path))
  const globalFont = globalPath ? loadEmbeddedFont(archive, globalPath) : undefined
  const styles = candidates.flatMap((style) => {
    const transform = parseTextTransform(style.fields[TEXT_TRANSFORM])
    const systemFont = transform && archive.format === "bdi" ? style.fields.FONT_NAME?.trim() : undefined
    const font = embedded(style.fields.FONT_PATH) ?? embedded(style.fields.FONT_NAME, true) ?? (systemFont ? undefined : globalFont)
    const weight = fontWeight(style.fields.FONT_WEIGHT)
    const shadow = textShadow(style.fields)
    return font || weight || shadow || transform || style.baked ? [{ ...style, font, systemFont, weight, shadow, transform }] : []
  })
  if (!styles.length) return
  updateFileOperationProgress(88, "正在把按键文字切成字体图片…")
  await waitForInterfacePaint()
  await Promise.all(styles.map(({ font }) => font?.ready))
  const fallbackColor = themeOfPath(path) === "dark" ? "#f5f5f7" : "#17191c"
  const labels: HTMLCanvasElement[] = []
  const labelTiles = new Map<string, number>()
  const reserve = designPixelBudget()
  const tiles = styles.map(({ id, fields, font, systemFont, weight, shadow, transform }) => {
    const text = fields.SHOW
    const fontSize = Number(fields.FONT_SIZE) > 0 ? Number(fields.FONT_SIZE) : 24
    const canvasFont = `${weight ?? ""} ${fontSize}px ${canvasFontFamily(font?.family ?? systemFont)}`.trim()
    const normalColor = parseColor(fields.NM_COLOR) ?? fallbackColor
    const highlightColor = parseColor(fields.HL_COLOR) ?? normalColor
    const tileFor = (color: string) => {
      const key = JSON.stringify([text, canvasFont, color, shadow, transform])
      const existing = labelTiles.get(key)
      if (existing !== undefined) return existing
      const index = labels.push(renderLabel(text, canvasFont, fontSize, color, shadow, transform, reserve))
      labelTiles.set(key, index)
      return index
    }
    return { id, normal: tileFor(normalColor), highlight: tileFor(highlightColor) }
  })
  const atlas = packTiles(labels)
  reserve(atlas.width * atlas.height)
  const base = bakedImageBase(path)
  archive.setBytes(`${base}.png`, await composePng(atlas.width, atlas.height, labels.map((image, index) => ({ image, rect: atlas.rects[index] }))))
  archive.setBytes(`${base}.til`, new TextEncoder().encode(bakedTileText(atlas.rects)))
  archive.setText(path, withBakedStyles(css, tiles))
}

/**
 * 导出的 BDI/BDS 把输入法不能解析的按键字体和字重切成图片。
 * 与背景、图集合用同一份导出副本，全部处理完才打包。
 */
export async function bakeExportedFonts(archive: SkinArchive): Promise<void> {
  try {
    for (const path of skinStylePaths(archive.names())) await bakeStyle(archive, path)
  } finally {
    releaseEmbeddedFonts(archive)
  }
}

/** 打开带字体切片的皮肤时询问是否还原成可编辑的文字；还原记为未保存的修改，保存时按当时的字体重新切片。 */
export async function offerBakedFontRestore(archive: SkinArchive): Promise<void> {
  if (archive.format !== "bds" && archive.format !== "bdi") return
  const restores = skinStylePaths(archive.names()).flatMap((path) => {
    const text = withoutBakedStyles(archive.getText(path))
    return text === undefined ? [] : [{ path, text }]
  })
  if (!restores.length) return
  const choice = await ask({
    title: "还原按键文字？",
    detail: `这个皮肤的按键文字是导出时切成的图片。还原后可以直接修改文字、字号、颜色和文字阴影，导出 ${archive.format.toUpperCase()} 时会重新切片。`,
    actions: [
      { value: "cancel", label: "保留图片" },
      { value: "restore", label: "还原文字", variant: "primary" },
    ],
  })
  if (choice !== "restore") return
  for (const { path, text } of restores) {
    archive.setText(path, text)
    if (!usesBakedFontImage(text)) {
      archive.delete(`${bakedImageBase(path)}.png`)
      archive.delete(`${bakedImageBase(path)}.til`)
    }
  }
}
