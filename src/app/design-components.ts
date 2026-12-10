import { parseColor, type ToolbarVisual, type Visual } from "../atlas.ts"
import { actionDescription } from "../actions.ts"
import { ANDROID_TOOLBAR_ICONS } from "../android-toolbar.ts"
import { bdaStyleID, type BdaAppearance } from "../bda.ts"
import { TOOLBAR_FUNCTIONS } from "../toolbar-functions.ts"
import { defaultToolbarIcon, drawVisual } from "../preview-draw.ts"
import { type LegacyHint, type LegacyHintIcon } from "../preview-hints.ts"
import { layoutRaster, type SkinDesignLayout } from "../psd-design.ts"
import { psdBubbleGroup, psdToolbarGroup, type PsdBox, type PsdBubble, type PsdLayoutInfo, type PsdToolbar } from "../psd-skin-metadata.ts"
import { visualResolver } from "./document-context"
import { toolbarPreview } from "./canvas-interaction"
import { sogouPreview } from "./format-modules"
import { appState } from "./state"

export type DesignVariant = Pick<PsdLayoutInfo, "theme" | "direction">
type ToolbarSource = { label: string; style: string; index?: number }
type DesignSpec = DesignVariant & { name: string }
type BubbleVisual = {
  id: string
  icon: LegacyHintIcon
  back?: Visual
  fore: Visual[]
  font?: PsdBubble["icons"][number]["font"]
}

export function variantLabel({ theme, direction }: DesignVariant): string {
  return `${theme === "light" ? "浅色" : "深色"} · ${direction === "port" ? "竖屏" : "横屏"}`
}

/** Place assets at original pixel size with space between their editable cells. */
function placeAssets(sizes: number[][]): { width: number; height: number; boxes: PsdBox[] } {
  const gap = 12
  const target = Math.max(...sizes.map(([w]) => w), Math.ceil(Math.sqrt(sizes.reduce((sum, [w, h]) => sum + (w + gap) * (h + gap), 0))))
  let x = 0, y = 0, row = 0, width = 0
  const boxes = sizes.map(([w, h]): PsdBox => {
    if (x && x + w > target) { x = 0; y += row + gap; row = 0 }
    const box: PsdBox = [x, y, w, h]
    width = Math.max(width, x + w)
    x += w + gap
    row = Math.max(row, h)
    return box
  })
  return { width, height: y + row, boxes }
}

const rect = ([x, y, width, height]: PsdBox) => ({ x, y, width, height })

const toolbarName = (visual: ToolbarVisual) => visual.label || visual.imagePath?.split("/").pop() || "图标"
function toolbarIndex(visual: ToolbarVisual): number | undefined {
  if (visual.atlas) return visual.atlas.index
  return TOOLBAR_FUNCTIONS.find(([, , id, label]) => visual.menu?.id === id || toolbarName(visual) === label)?.[0]
    ?? ({ 移动光标: 25, 收起键盘: 67 } as Record<string, number>)[toolbarName(visual)]
}

export function bdaToolbarSources(appearance: BdaAppearance): ToolbarSource[] {
  const sources = new Map<string, ToolbarSource>()
  for (const panel of appearance.panels.values()) {
    if (!panel.cand) continue
    for (const [name, key] of [...panel.cand.candKeys, ...panel.cand.menuKeys]) {
      if (sources.has(name)) continue
      const style = key.foreStyles.find(style => style.type === "image") ?? key.backStyle
      if (style?.type !== "image") continue
      const action = name.replace(/^CAND_/, "")
      const functionInfo = TOOLBAR_FUNCTIONS.find(([, functionAction]) => functionAction === action)
      const index = functionInfo?.[0] ?? (action === "F8" ? 67 : action === "MENU_PASTE" ? 50 : undefined)
      sources.set(name, { label: functionInfo?.[3] ?? actionDescription(action) ?? name, style: bdaStyleID(style), index })
    }
  }
  return [...sources.values()]
}

export async function captureToolbar(spec: DesignSpec & { sources?: ToolbarSource[] }, reserve: (pixels: number) => void): Promise<SkinDesignLayout> {
  const resolver = visualResolver()
  const available = spec.sources ? await Promise.all(spec.sources.map(async source => ({
    ...await resolver?.resolve(source.style, false), label: source.label,
    ...(source.index === undefined ? {} : { atlas: { path: "", index: source.index } }),
  }))) : appState.archive?.format === "ssf" ? await sogouPreview!.ssfToolbarImages()
    : await resolver?.resolveToolbarImages(Infinity) ?? []
  const visuals: ToolbarVisual[] = available.length ? available : ANDROID_TOOLBAR_ICONS.map(([index, label, defaultIcon]) => ({
    atlas: { index, path: "" }, label, defaultIcon,
  }))
  const fallbackColor = getComputedStyle(toolbarPreview.canvas).getPropertyValue(spec.theme === "light" ? "--android-toolbar-default-icon" : "--text").trim()
  const fallback: ImageBitmap[] = []
  try {
    const icons = await Promise.all(visuals.map(async (visual) => {
      if (visual.image || spec.sources) return visual
      const image = await defaultToolbarIcon(visual.defaultIcon ?? "image-off", 32, fallbackColor)
      if (image.image instanceof ImageBitmap) fallback.push(image.image)
      return { ...visual, ...image }
    }))
    const painted = icons.filter(icon => icon.image && icon.source)
    if (!painted.length) throw new Error(`没有可导出的${spec.name}`)
    const { width, height, boxes } = placeAssets(painted.map(icon => icon.source!.slice(2)))
    const raster = layoutRaster(spec.name, width, height, reserve)
    try {
      const capture = raster.surface(psdToolbarGroup, 0, height)
      const used = new Set<number>()
      const icons = painted.map((icon, i) => {
        const name = `${i + 1} · ${toolbarName(icon)}`
        const box = boxes[i]
        drawVisual(capture(name, rect(box)), icon, rect(box), true)
        const index = toolbarIndex(icon)
        if (index !== undefined && !used.has(index)) {
          used.add(index)
          return { name, index, rect: box }
        }
        return { name, rect: box }
      })
      const design: PsdToolbar = { ...spec, kind: "toolbar", panel: [0, 0, width, height], icons }
      return { ...raster.finish(), design }
    } finally {
      raster.dispose()
    }
  } finally {
    for (const bitmap of fallback) bitmap.close()
  }
}

function skinColor(color: string | undefined): string | undefined {
  if (!color) return
  const hex = /^#([\da-f]{6})$/i.exec(color)
  if (hex) return hex[1]
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(color)
  if (!rgba) return
  return [Math.round(Number(rgba[4] ?? 1) * 255), ...rgba.slice(1, 4).map(Number)].map(value => value.toString(16).padStart(2, "0")).join("")
}

export async function captureBubble(spec: DesignSpec & { file: string }, hint: LegacyHint, reserve: (pixels: number) => void): Promise<SkinDesignLayout> {
  const resolver = visualResolver()
  await resolver?.ready?.()
  const visual = (style: string, pressed = false) => style ? resolver?.resolve(style, pressed) : undefined
  const icons: BubbleVisual[] = await Promise.all([...hint.icons].map(async ([id, icon]) => {
    const foreStyles = icon.foreStyle.split(",").filter(Boolean)
    const text = foreStyles.map(style => resolver?.resolveText(style, false)).find(Boolean)
    const pressed = foreStyles.map(style => resolver?.resolveText(style, true)).find(Boolean)
    const fore = (await Promise.all(foreStyles.map(style => visual(style)))).filter((layer): layer is Visual => Boolean(layer?.image))
    return { id, icon, back: await visual(icon.backStyle), fore,
      font: text && { size: text.fontSize && Math.round(text.fontSize), color: skinColor(text.color), pressedColor: skinColor(pressed?.color) } }
  }))
  const barIcon = hint.barIcon ? hint.icons.get(hint.barIcon) : undefined
  const cellStyle = barIcon?.cellStyle ?? hint.cellStyle
  const [normal, pressed] = cellStyle ? await Promise.all([visual(cellStyle), visual(cellStyle, true)]) : []
  return renderBubble(spec, hint, icons, normal, pressed, reserve)
}

// The native Sogou popup preview uses the same artwork for tap and long press.
export async function captureSsfBubble(spec: DesignSpec & { file: string }, look: ReturnType<import("../ssf/ssf-look.ts").SsfLook["popup"]>,
  reserve: (pixels: number) => void): Promise<SkinDesignLayout> {
  const [w, h] = look.size
  const bitmap = look.back && await createImageBitmap(new Blob([new Uint8Array(look.back.normal.bytes)]))
  try {
    const back: Visual = bitmap ? { image: bitmap, source: [0, 0, bitmap.width, bitmap.height] } : { color: parseColor(look.color) }
    const icon: LegacyHintIcon = { size: [w, h], position: [0, look.offset], padding: [0, 0, 0, 0], backStyle: "", foreStyle: "" }
    const hint: LegacyHint = { icons: new Map([["1", icon], ["2", icon]]), holdIcon: "1", barIcon: "2" }
    const icons = [look.text, look.hold].map((font, i): BubbleVisual => ({
      id: String(i + 1), icon, back, fore: [],
      font: { size: Math.max(1, Math.round(h * (look.labelBox[3] - look.labelBox[1]) * 0.65)), color: font.normal, pressedColor: font.pressed },
    }))
    return renderBubble(spec, hint, icons, undefined, undefined, reserve)
  } finally {
    bitmap?.close()
  }
}

function renderBubble(spec: DesignSpec & { file: string }, hint: LegacyHint, visuals: BubbleVisual[], normal: Visual | undefined,
  pressed: Visual | undefined, reserve: (pixels: number) => void): SkinDesignLayout {
  if (!visuals.length) throw new Error(`没有可导出的${spec.name}`)
  const bar = visuals.find(({ id }) => id === hint.barIcon)?.icon
  const cellSize = bar?.cellSize ?? hint.cellSize
  const cellDimensions = cellSize ?? normal?.source?.slice(2) ?? pressed?.source?.slice(2) ?? [32, 32]
  const sizes = visuals.map(({ icon }) => [...icon.size])
  if (normal || pressed) sizes.push([...cellDimensions])
  const { width, height, boxes } = placeAssets(sizes.map(size => size.map(n => Math.max(1, Math.round(n)))))
  const raster = layoutRaster(spec.name, width, height, reserve)
  try {
    const capture = raster.surface(psdBubbleGroup, 0, height)
    const box = boxes[visuals.length]
    if (box) {
      drawVisual(capture("候选格 · 正常", rect(box)), normal, rect(box), true)
      drawVisual(capture("候选格 · 按下", rect(box)), pressed, rect(box), true)
    }
    const icons = visuals.map(({ id, icon, back, fore, font }, i) => {
      const box = boxes[i]
      drawVisual(capture(`ICON${id} · 背景`, rect(box)), back, rect(box), true)
      fore.forEach((visual, slot) => {
        const context = capture(`ICON${id} · 前景 ${slot + 1}`, rect(box))
        const { x, y, width, height } = rect(box)
        const [, , w, h] = visual.source ?? [0, 0, width, height]
        drawVisual(context, visual, { x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h }, false)
      })
      return { id, rect: box, position: icon.position.map(Math.round), padding: icon.padding.map(Math.round), font }
    })
    const ids = new Set(icons.map(icon => icon.id))
    const bindings = [hint.holdIcon, hint.upIcon, hint.downIcon, hint.leftIcon, hint.rightIcon, hint.barIcon, hint.arrowIcon]
      .map(id => id && ids.has(id) ? id : undefined)
    const result = raster.finish(layers => {
      // Keep the alternate cell state editable while the normal state is shown on the board.
      const layer = layers[0]?.children?.find(layer => layer.name === "候选格 · 按下")
      if (layer) layer.hidden = true
    })
    const design: PsdBubble = { ...spec, kind: "bubble", panel: [0, 0, width, height], icons, bindings, cell: box, cellSize: cellSize?.map(Math.round) }
    return { ...result, design }
  } finally {
    raster.dispose()
  }
}
