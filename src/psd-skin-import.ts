import { ColorMode, getLayerCanvas, getLayerImageData, readPsd, type Layer } from "ag-psd"
import { strToU8 } from "fflate"
import { SkinArchive } from "./skin.ts"
import { encodePng } from "./ssf/ssf-png.ts"
import { crc32 } from "./zip-write.ts"
import { psdAssetsGroup, psdKeyActions, psdPanelGroup, readPsdSkinMetadata, type PsdBox } from "./psd-skin-metadata.ts"
import { designPixelBudget } from "./psd-design.ts"

export function isPsdFile(bytes: Uint8Array): boolean {
  return bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53
}

export function flattenLayerPsd(bytes: Uint8Array): Uint8Array {
  if (!isPsdFile(bytes) || bytes.length < 26 || bytes.length > 200_000_000) throw new Error("PSD 文件无效或过大")
  const header = new DataView(bytes.buffer, bytes.byteOffset, 26)
  if (header.getUint16(4) !== 1 || header.getUint16(22) !== 8 || header.getUint16(24) !== ColorMode.RGB) {
    throw new Error("请选择 8 位 RGB 的 PSD 文件")
  }
  designPixelBudget()(header.getUint32(14) * header.getUint32(18))
  const { imageData } = readPsd(bytes, { useImageData: true, skipLayerImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 224_000_000 })
  if (!imageData || imageData.data.BYTES_PER_ELEMENT !== 1) throw new Error("PSD 缺少合成图像，请启用兼容性后重新保存")
  return encodePng({ width: imageData.width, height: imageData.height, data: new Uint8Array(imageData.data) })
}

function layerBounds(layer: Layer): PsdBox {
  const left = layer.left ?? 0, top = layer.top ?? 0
  return [left, top, (layer.right ?? left) - left, (layer.bottom ?? top) - top]
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) throw new Error("无法创建 PSD 导入画布")
  return context
}

function visibleLayers(group?: Layer): Layer[] {
  if (!group || group.hidden) return []
  return group.children ? group.children.flatMap(visibleLayers) : [group]
}

function union(layers: Layer[]): PsdBox | undefined {
  const boxes = layers.map(layerBounds).filter(([, , w, h]) => w > 0 && h > 0)
  if (!boxes.length) return
  const left = Math.min(...boxes.map(([x]) => x)), top = Math.min(...boxes.map(([, y]) => y))
  return [left, top, Math.max(...boxes.map(([x, , w]) => x + w)) - left, Math.max(...boxes.map(([, y, , h]) => y + h)) - top]
}

export async function importSkinPsd(bytes: Uint8Array, name: string, onBoard?: (done: number, total: number) => Promise<void>): Promise<SkinArchive> {
  if (!isPsdFile(bytes) || bytes.length < 26 || bytes.length > 200_000_000) throw new Error("PSD 文件无效或超出导入大小上限")
  const header = new DataView(bytes.buffer, bytes.byteOffset, 26)
  if (header.getUint16(4) !== 1 || header.getUint16(22) !== 8 || header.getUint16(24) !== ColorMode.RGB) {
    throw new Error("请使用 8 位 RGB 的 PSD 设计稿")
  }
  const psd = readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 224_000_000, imageResourcesWhitelist: ["xmpMetadata"] })
  const boards = readPsdSkinMetadata(psd.imageResources?.xmpMetadata)
  const hasDark = boards.some(board => board.theme === "dark")
  const root = (theme: string) => hasDark ? `${theme}/` : ""
  const files = new Map<string, Uint8Array>()
  const generals = new Map<string, { width: number; height: number; candidate: string[]; offsets: Map<string, number> }>()
  const text = (path: string, value: string) => files.set(path, strToU8(value))
  const styles = new Map<string, Map<string, number>>()
  const imageCache = new Map<string, { base: string; bytes: Uint8Array }[]>()
  let pixels = 0, nextImage = 0
  const reserve = (width: number, height: number) => {
    pixels += width * height
    if (!width || !height || width > 30_000 || height > 30_000 || width * height > 16_000_000 || pixels > 110_000_000) {
      throw new Error("PSD 图层超出原尺寸导入容量上限")
    }
  }
  const addImage = (theme: string, width: number, height: number, data: Uint8Array, label = "") => {
    const encoded = encodePng({ width, height, data })
    const id = `${encoded.length}:${crc32(encoded)}`
    const cache = imageCache.get(id) ?? []
    let image = cache.find(entry => entry.bytes.every((byte, index) => byte === encoded[index]))
    if (!image) {
      image = { base: `psd_${++nextImage}${label ? `_${label}` : ""}`, bytes: encoded }
      cache.push(image)
      imageCache.set(id, cache)
    }
    files.set(`${root(theme)}res/${image.base}.png`, image.bytes)
    return image.base
  }
  const drawStyle = (theme: string, layers: Layer[], [left, top, width, height]: PsdBox): number | undefined => {
    const visible = layers.filter(layer => {
      const [x, y, w, h] = layerBounds(layer)
      return w > 0 && h > 0 && x < left + width && x + w > left && y < top + height && y + h > top
    })
    if (!visible.length) return
    reserve(width, height)
    const ctx = canvasContext(width, height)
    try {
      for (const layer of visible) {
        const [x, y, w, h] = layerBounds(layer)
        reserve(w, h)
        const raster = getLayerCanvas(layer)
        if (!raster) continue
        ctx.globalAlpha = layer.opacity ?? 1
        ctx.drawImage(raster, x - left, y - top)
        raster.width = 0
      }
      const { data } = ctx.getImageData(0, 0, width, height)
      if (!data.some((value, index) => index % 4 === 3 && value !== 0)) return
      const base = addImage(theme, width, height, new Uint8Array(data.buffer))
      const map = styles.get(theme) ?? new Map<string, number>()
      styles.set(theme, map)
      const style = map.get(base) ?? map.size + 1
      if (!map.has(base)) {
        map.set(base, style)
        text(`${root(theme)}res/${base}.til`, `[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,${width},${height}\n`)
      }
      return style
    } finally {
      ctx.canvas.width = 0
    }
  }

  for (const [index, board] of boards.entries()) {
    const { theme, direction, panel: [left, top, width, height] } = board
    if (left + width > psd.width || top + height > psd.height) throw new Error("PSD 布局超出画布，请保留原始画布尺寸")
    const groups = psd.children?.filter(layer => layer.name === board.name && layer.children) ?? []
    if (groups.length !== 1) throw new Error(`PSD 缺少布局分组或分组重名：${board.name}`)
    const layers = visibleLayers(groups[0].children?.find(layer => layer.name === psdPanelGroup))
    const keyLayers = new Map<string, { back: Layer[]; fore: Layer[] }>()
    const panelLayers: Layer[] = []
    const sections = new Set(board.keys.map(key => key.section))
    for (const layer of layers) {
      const match = layer.name?.match(/^((?:KEY|ICON|LIST:)\d+) · (背景|前景 \d+)$/i)
      if (!match || !sections.has(match[1])) {
        panelLayers.push(layer)
      } else {
        const entry = keyLayers.get(match[1]) ?? { back: [], fore: [] }
        entry[match[2] === "背景" ? "back" : "fore"].push(layer)
        keyLayers.set(match[1], entry)
      }
    }
    if (!styles.has(theme)) styles.set(theme, new Map())
    const folder = `${root(theme)}${direction}`
    const general = generals.get(folder) ?? { width, height, candidate: [], offsets: new Map<string, number>() }
    generals.set(folder, general)
    const prefix = `psd_${board.board}`
    const out = ["[PANEL]", `SIZE=${width},${height}`, `KEY_NUM=${board.keys.length}`]
    const back = drawStyle(theme, panelLayers, board.panel)
    if (back) out.push(`BACK_STYLE=${back}`)
    const bar = visibleLayers(groups[0].children?.find(layer => layer.name === "候选栏背景"))
    const barBounds = union(bar)
    if (barBounds && board.board !== "symbol") {
      const [, y, , h] = barBounds
      const candidateStyle = drawStyle(theme, bar, [left, y, width, h])
      if (candidateStyle) {
        const candidate = [`LAYOUT_NAME=${prefix}`, `VIEW_RECT=0,0,${width},${h}`, "TYPE=4"]
        if (!general.candidate.length) general.candidate = candidate
        out.push("[CAND]", ...candidate)
        text(`${folder}/${prefix}.cnd`, `[CAND]\nBACK_STYLE=${candidateStyle}\n`)
      }
    }
    for (const [index, key] of board.keys.entries()) {
      const [x, y, w, h] = key.rect
      const entry = keyLayers.get(key.section)
      const background = entry && drawStyle(theme, entry.back, [left + x, top + y, w, h])
      const foreBounds = entry && union(entry.fore)
      if (foreBounds) {
        // Matching parity lets the native integer offset center the pixels without a half-pixel shift.
        foreBounds[2] += Math.abs(w - foreBounds[2]) % 2
        foreBounds[3] += Math.abs(h - foreBounds[3]) % 2
      }
      const foreground = entry && foreBounds && drawStyle(theme, entry.fore, foreBounds)
      out.push(`[KEY${index + 1}]`, `VIEW_RECT=${key.rect}`, "PERSIST=3")
      if (key.touch) out.push(`TOUCH_RECT=${key.touch}`)
      if (background) out.push(`BACK_STYLE=${background}`)
      if (foreground && foreBounds) {
        const [fx, fy, fw, fh] = foreBounds
        const position = `${fx - left - x + (fw - w) / 2},${fy - top - y + (fh - h) / 2}`
        const offset = general.offsets.get(position) ?? general.offsets.size + 1
        general.offsets.set(position, offset)
        out.push(`FORE_STYLE=${foreground}`, `POS_TYPE=${offset}`)
      }
      key.actions.forEach((action, slot) => {
        if (action) out.push(`${slot === 6 ? "HOLDSYM" : psdKeyActions[slot].toUpperCase()}=${action}`)
      })
    }
    text(`${folder}/${board.board}.ini`, `${out.join("\n")}\n`)
    await onBoard?.(index + 1, boards.length)
  }

  const assets = psd.children?.find(layer => layer.name === psdAssetsGroup)?.children ?? []
  const fallbackTheme = boards.some(board => board.theme === "light") ? "light" : "dark"
  for (const layer of assets) {
    const [, , width, height] = layerBounds(layer)
    if (width <= 0 || height <= 0) continue
    reserve(width, height)
    const image = getLayerImageData(layer)
    if (!image) continue
    const theme = /^(light|dark)\//.exec(layer.name ?? "")?.[1] ?? fallbackTheme
    const target = boards.some(board => board.theme === theme) ? theme : fallbackTheme
    const label = (layer.name ?? "").split("/").pop()!.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_-]/gu, "_").slice(0, 64)
    addImage(target, width, height, new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength), label)
  }
  for (const [folder, { width, height, candidate, offsets }] of generals) {
    text(`${folder}/gen.ini`, ["[PANEL]", `SIZE=${width},${height}`, `OFFSET_NUM=${offsets.size}`,
      "[MORE]", "SYM_LAYOUT=symbol", "GRID=4,4", ...(candidate.length ? ["[CAND]", ...candidate] : []),
      ...[...offsets].flatMap(([position, id]) => [`[OFFSET${id}]`, `POS=${position}`]), ""].join("\n"))
  }
  for (const [theme, map] of styles) {
    text(`${root(theme)}res/default.css`, `[GLOBAL]\nSTYLE_NUM=${map.size}\n\n` +
      [...map].map(([base, style]) => `[STYLE${style}]\nNM_IMG=${base},1\nHL_IMG=${base},1\n`).join("\n"))
  }
  text("Info.txt", `Name=${name.replace(/[\r\n\0]/g, " ")}\r\nStyle=default\r\nSupportPlatform=A\r\nSkinFlags=1\r\nSkinType=1\r\nSupportDarkMode=${Number(hasDark)}\r\n`)
  return SkinArchive.fromFiles(files, "bds")
}
