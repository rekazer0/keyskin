import { ColorMode, getLayerCanvas, getLayerImageData, readPsd, type Layer, type Psd } from "ag-psd"
import { strFromU8, strToU8, unzipSync } from "fflate"
import { SkinArchive } from "./skin.ts"
import { encodePng, type RgbaImage } from "./png-codec.ts"
import { crc32 } from "./zip-write.ts"
import { isPsdFile, maxPsdBytes, maxPsdLayerPixels, maxPsdLayouts, psdAssetsGroup, psdBoardId, psdBubbleGroup, psdBundleMarker, psdKeyActions, psdPanelGroup, psdToolbarGroup,
  readPsdSkinMetadata, type PsdBox, type PsdLayoutInfo, type PsdSkinKey } from "./psd-skin-metadata.ts"
import { isZipEntryEncrypted, MAX_UNPACKED_BYTES, parseZip } from "./skin-zip.ts"
import { logoLayout, writeAndroidMenuAtlas } from "./ios-toolbar.ts"
import { DEFAULT_PANEL_HEIGHT, DEFAULT_PANEL_WIDTH } from "./keyboard.ts"
import { designPixelBudget } from "./psd-design.ts"

export function flattenLayerPsd(bytes: Uint8Array): Uint8Array {
  if (!isPsdFile(bytes) || bytes.length < 26 || bytes.length > maxPsdBytes) throw new Error("PSD 文件无效或过大")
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

function visibleLayers(group?: Layer, opacity = 1): Layer[] {
  if (!group || group.hidden) return []
  const alpha = opacity * (group.opacity ?? 1)
  return group.children ? group.children.flatMap(child => visibleLayers(child, alpha)) : [{ ...group, opacity: alpha }]
}

function union(layers: Layer[]): PsdBox | undefined {
  const boxes = layers.map(layerBounds).filter(([, , w, h]) => w > 0 && h > 0)
  if (!boxes.length) return
  const left = Math.min(...boxes.map(([x]) => x)), top = Math.min(...boxes.map(([, y]) => y))
  return [left, top, Math.max(...boxes.map(([x, , w]) => x + w)) - left, Math.max(...boxes.map(([, y, , h]) => y + h)) - top]
}

function readSkinDesign(bytes: Uint8Array) {
  if (!isPsdFile(bytes) || bytes.length < 26 || bytes.length > maxPsdBytes) throw new Error("PSD 文件无效或超出导入大小上限")
  const header = new DataView(bytes.buffer, bytes.byteOffset, 26)
  if (header.getUint16(4) !== 1 || header.getUint16(22) !== 8 || header.getUint16(24) !== ColorMode.RGB) {
    throw new Error("请使用 8 位 RGB 的 PSD 设计稿")
  }
  const psd = readPsd(bytes, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, totalMemoryLimit: 224_000_000, imageResourcesWhitelist: ["xmpMetadata"] })
  return { psd, boards: readPsdSkinMetadata(psd.imageResources?.xmpMetadata) }
}

function readPsdBundle(bytes: Uint8Array): Uint8Array[] {
  if (bytes.byteLength > MAX_UNPACKED_BYTES) throw new Error("PSD ZIP 超出导入容量上限")
  const { entries } = parseZip(bytes)
  const marker = entries.find(entry => entry.name === psdBundleMarker)
  const psds = entries.filter(entry => /\.psd$/i.test(entry.name) && !entry.name.startsWith("__MACOSX/") && !entry.name.split("/").pop()!.startsWith("._"))
  const selected = [...psds, ...(marker ? [marker] : [])]
  if (!marker || marker.uncompressedSize > 32 || !psds.length || psds.length > maxPsdLayouts ||
      new Set(selected.map(entry => entry.name)).size !== selected.length ||
      selected.reduce((total, entry) => total + entry.uncompressedSize, 0) > MAX_UNPACKED_BYTES ||
      selected.some(entry => entry.uncompressedSize > maxPsdBytes || isZipEntryEncrypted(entry))) {
    throw new Error("请选择键设导出的 PSD ZIP 设计稿")
  }
  const names = new Set(selected.map(entry => entry.name))
  const files = unzipSync(bytes, { filter: entry => names.has(entry.name) })
  if (strFromU8(files[psdBundleMarker] ?? new Uint8Array()) !== "KeySkin PSD 1\n") throw new Error("PSD ZIP 设计稿版本无效")
  return psds.map(entry => files[entry.name])
}

type General = { width: number; height: number; candidate: string[]; offsets: Map<string, number>; hasKeyboard?: boolean }

function boardLayers(psd: Psd, board: PsdLayoutInfo): Layer[] {
  const [left, top, width, height] = board.panel
  if (left + width > psd.width || top + height > psd.height) throw new Error("PSD 布局超出画布，请保留原始画布尺寸")
  const groups = psd.children?.filter(layer => layer.name === board.name && layer.children) ?? []
  if (groups.length !== 1) throw new Error(`PSD 缺少布局分组或分组重名：${board.name}`)
  const group = groups[0]
  return group.hidden ? [] : group.children!
}

function byKey(layers: Layer[], keys: PsdSkinKey[]) {
  const slots = new Map<string, Map<number, Layer[]>>()
  const panel: Layer[] = []
  const sections = new Set(keys.map(key => key.section))
  for (const layer of layers) {
    const match = layer.name?.match(/^((?:KEY|ICON|LIST:)\d+) · (背景|前景 (\d+))$/i)
    const slot = match?.[3] ? Number(match[3]) : 0
    if (!match || !sections.has(match[1]) || slot > 128) {
      panel.push(layer)
      continue
    }
    const layers = slots.get(match[1]) ?? new Map<number, Layer[]>()
    const items = layers.get(slot) ?? []
    items.push(layer)
    layers.set(slot, items)
    slots.set(match[1], layers)
  }
  return { slots, panel }
}

export async function importSkinPsd(bytes: Uint8Array, name: string, bundle: boolean,
  onBoard?: (done: number, total: number) => Promise<void>): Promise<SkinArchive> {
  const designs = (bundle ? readPsdBundle(bytes) : [bytes]).map(readSkinDesign)
  const boards = designs.flatMap(({ psd, boards }) => boards.map(board => ({ psd, board })))
  if (boards.length > maxPsdLayouts || new Set(boards.map(({ board }) => psdBoardId(board).toLowerCase())).size !== boards.length) {
    throw new Error("PSD 包含重复布局或布局过多")
  }
  const hasDark = boards.some(({ board }) => board.theme === "dark")
  const root = (theme: string) => hasDark ? `${theme}/` : ""
  const files = new Map<string, Uint8Array>()
  const generals = new Map<string, General>()
  const text = (path: string, value: string) => files.set(path, strToU8(value))
  const styles = new Map<string, Map<string, { id: number; fields: Record<string, string> }>>()
  const imageCache = new Map<string, { base: string; bytes: Uint8Array }[]>()
  let pixels = 0, nextImage = 0
  const reserve = (width: number, height: number) => {
    pixels += width * height
    if (width <= 0 || height <= 0 || width > 30_000 || height > 30_000 || width * height > 16_000_000 || pixels > maxPsdLayerPixels) {
      throw new Error("PSD 图层超出原尺寸导入容量上限")
    }
  }
  const addImage = (theme: string, imageData: RgbaImage, label = "") => {
    const encoded = encodePng(imageData)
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
  const rasterize = (layers: Layer[], [left, top, width, height]: PsdBox): RgbaImage | undefined => {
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
      if (data.some((value, index) => index % 4 === 3 && value !== 0)) return { width, height, data: new Uint8Array(data.buffer) }
    } finally {
      ctx.canvas.width = 0
    }
  }
  const imageStyle = (theme: string, image: RgbaImage) => {
    const base = addImage(theme, image)
    const path = `${root(theme)}res/${base}.til`
    if (!files.has(path)) text(path, `[GLOBAL]\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,${image.width},${image.height}\n`)
    return `${base},1`
  }
  const addStyle = (theme: string, normal?: RgbaImage, pressed = normal, extra: Record<string, string> = {}) => {
    const fields = { ...extra }
    if (normal) fields.NM_IMG = imageStyle(theme, normal)
    if (pressed) fields.HL_IMG = imageStyle(theme, pressed)
    if (!Object.keys(fields).length) return
    const map = styles.get(theme) ?? new Map()
    styles.set(theme, map)
    const key = JSON.stringify(fields)
    const style = map.get(key) ?? { id: map.size + 1, fields }
    map.set(key, style)
    return style.id
  }
  const drawStyle = (theme: string, layers: Layer[], rect: PsdBox) => addStyle(theme, rasterize(layers, rect))
  const restoreKeyStyles = (theme: string, rect: PsdBox, key: PsdSkinKey, general: General, slots?: Map<number, Layer[]>) => {
    if (!slots) return []
    const [left, top] = rect
    const [x, y, w, h] = key.rect
    const back = drawStyle(theme, slots.get(0) ?? [], [left + x, top + y, w, h])
    const lines = back ? [`BACK_STYLE=${back}`] : []
    const foregrounds: number[] = [], offsets: number[] = []
    for (const [slot, layers] of slots) {
      if (!slot) continue
      const bounds = union(layers)
      if (!bounds) continue
      // Matching parity keeps the native integer offset from moving a layer by half a pixel.
      bounds[2] += Math.abs(w - bounds[2]) % 2
      bounds[3] += Math.abs(h - bounds[3]) % 2
      const fore = drawStyle(theme, layers, bounds)
      if (!fore) continue
      const [fx, fy, fw, fh] = bounds
      const position = `${fx - left - x + (fw - w) / 2},${fy - top - y + (fh - h) / 2}`
      const id = general.offsets.get(position) ?? general.offsets.size + 1
      general.offsets.set(position, id)
      foregrounds[slot - 1] = fore
      offsets[slot - 1] = id
    }
    if (foregrounds.length) {
      const slots = Array.from(foregrounds, id => id || 0)
      lines.push(`FORE_STYLE=${slots.join(",")}`, `POS_TYPE=${Array.from(offsets, id => id || 0).join(",")}`)
    }
    return lines
  }

  const toolbarThemes = new Set<string>()
  const bubbles = new Set(boards.flatMap(({ board }) => board.kind === "bubble" ? [psdBoardId(board)] : []))
  for (const { psd, board } of boards) {
    if (board.kind !== "toolbar") continue
    const { theme, panel: [left, top] } = board
    const group = boardLayers(psd, board).find(layer => layer.name === psdToolbarGroup)
    const layers = visibleLayers(group)
    const tiles = board.icons.flatMap(icon => {
      const [x, y, w, h] = icon.rect
      const image = rasterize(layers.filter(layer => layer.name === icon.name), [left + x, top + y, w, h])
      if (!image) return []
      if (icon.index !== undefined) return [{ index: icon.index, image }]
      addImage(theme, image, "toolbar")
      return []
    })
    if (tiles.length) {
      const width = Math.max(...tiles.map(({ image }) => image.width))
      const height = tiles.reduce((sum, { image }) => sum + image.height, 0)
      reserve(width, height)
      writeAndroidMenuAtlas(files, `${root(theme)}res/logo`, tiles)
      toolbarThemes.add(theme)
    }
  }

  for (const [index, { psd, board }] of boards.entries()) {
    const { theme, direction, panel: [left, top, width, height] } = board
    const folder = `${root(theme)}${direction}`
    if (!styles.has(theme)) styles.set(theme, new Map())
    const general = generals.get(folder) ?? { width, height, candidate: [], offsets: new Map<string, number>() }
    generals.set(folder, general)
    if (board.kind === "bubble") {
      const group = boardLayers(psd, board).find(layer => layer.name === psdBubbleGroup)
      const layers = visibleLayers(group)
      const ids = new Map(board.icons.map((icon, index) => [icon.id, index + 1]))
      const [hold, up, down, l, r, bar, arrow] = board.bindings.map(id => id == null ? undefined : ids.get(id))
      const out = ["[GLOBAL]", `ICON_NUM=${board.icons.length}`, "[HINT]", ...(hold ? [`BACK_ICON=${hold}`] : []), "[DRAW]"]
      for (const [key, id] of [["ICON_UP", up], ["ICON_DN", down], ["ICON_LT", l], ["ICON_RT", r]]) if (id) out.push(`${key}=${id}`)
      out.push("[BAR]")
      if (bar) out.push(`BACK_ICON=${bar}`)
      if (arrow) out.push(`ARROW_ICON=${arrow}`)
      if (board.cellSize) out.push(`CELL_SIZE=${board.cellSize}`)
      if (board.cell && group && !group.hidden) {
        const [x, y, w, h] = board.cell
        const cell: PsdBox = [left + x, top + y, w, h]
        const normal = rasterize(layers.filter(layer => layer.name === "候选格 · 正常"), cell)
        const pressed = rasterize((group.children ?? []).filter(layer => layer.name === "候选格 · 按下"), cell)
        const style = addStyle(theme, normal, pressed)
        if (style) out.push(`CELL_STYLE=${style}`)
      }
      for (const icon of board.icons) {
        const [x, y, w, h] = icon.rect
        const rect: PsdBox = [left + x, top + y, w, h]
        const layerName = `ICON${icon.id} · `
        const back = drawStyle(theme, layers.filter(layer => layer.name === `${layerName}背景`), rect)
        const fore = rasterize(layers.filter(layer => layer.name?.startsWith(`${layerName}前景 `)), rect)
        const font: Record<string, string> = {}
        if (icon.font?.size) font.FONT_SIZE = String(icon.font.size)
        if (icon.font?.color) font.NM_COLOR = icon.font.color
        if (icon.font?.pressedColor) font.HL_COLOR = icon.font.pressedColor
        const style = addStyle(theme, fore, fore, font)
        out.push(`[ICON${ids.get(icon.id)}]`, `SIZE=${w},${h}`, `POS=${icon.position}`, `PADDING=${icon.padding}`)
        if (back) out.push(`BACK_STYLE=${back}`)
        if (style) out.push(`FORE_STYLE=${style}`)
      }
      text(`${folder}/${board.file}.pop`, `${out.join("\n")}\n`)
    } else if (board.kind !== "toolbar") {
      if (!general.hasKeyboard) Object.assign(general, { width, height, hasKeyboard: true })
      const groups = boardLayers(psd, board)
      const { slots, panel } = byKey(visibleLayers(groups.find(layer => layer.name === psdPanelGroup)), board.keys)
      const prefix = `psd_${board.board}`
      const out = ["[PANEL]", `SIZE=${width},${height}`, `KEY_NUM=${board.keys.length}`]
      const back = drawStyle(theme, panel, board.panel)
      if (back) out.push(`BACK_STYLE=${back}`)
      const bar = visibleLayers(groups.find(layer => layer.name === "候选栏背景"))
      const barBounds = union(bar)
      if (board.candidate || barBounds && board.board !== "symbol") {
        const bounds: PsdBox = board.candidate?.rect ?? [left, barBounds![1], width, barBounds![3]]
        const [, , cw, ch] = bounds
        if (bounds[0] < 0 || bounds[1] < 0 || bounds[0] + cw > psd.width || bounds[1] + ch > psd.height) throw new Error("PSD 候选栏超出画布")
        const keys = board.candidate?.keys ?? []
        const icons = byKey(visibleLayers(groups.find(layer => layer.name === "候选栏与工具栏")), keys)
        const style = drawStyle(theme, [...bar, ...icons.panel.filter(layer => layer.name === "背景")], bounds)
        const addToolbar = toolbarThemes.has(theme) && !keys.some(key => key.actions[0] === "F14")
        const candidate = [`LAYOUT_NAME=${prefix}`, `VIEW_RECT=0,0,${cw},${ch}`, "TYPE=4"]
        if (!general.candidate.length) general.candidate = candidate
        out.push("[CAND]", ...candidate)
        const content = ["[CAND]", `ICON_NUM=${keys.length + Number(addToolbar)}`]
        if (style) content.push(`BACK_STYLE=${style}`)
        keys.forEach((key, i) => {
          const [x, y, w, h] = key.rect
          content.push(`[ICON${i + 1}]`, `SIZE=${w},${h}`, `POS=${x},${y}`, "ANCHOR_TYPE=1", `KEY=${key.actions[0]}`,
            ...restoreKeyStyles(theme, bounds, key, general, icons.slots.get(key.section)))
        })
        if (addToolbar) {
          const margin = Math.round(cw / 7)
          content.push(`[ICON${keys.length + 1}]`, `SIZE=${cw - margin * 2},${ch}`, `POS=${margin},0`, "ANCHOR_TYPE=1", "KEY=F14")
        }
        text(`${folder}/${prefix}.cnd`, `${content.join("\n")}\n`)
      }
      if (board.hint && bubbles.has(`${theme}/${direction}/${board.hint}.pop`)) out.push("[HINT]", `LAYOUT_NAME=${board.hint}`, "TYPE=0")
      for (const [index, key] of board.keys.entries()) {
        out.push(`[KEY${index + 1}]`, `VIEW_RECT=${key.rect}`, "PERSIST=3", ...restoreKeyStyles(theme, board.panel, key, general, slots.get(key.section)))
        if (key.touch) out.push(`TOUCH_RECT=${key.touch}`)
        key.actions.forEach((action, slot) => {
          if (action) out.push(`${slot === 6 ? "HOLDSYM" : psdKeyActions[slot].toUpperCase()}=${action}`)
        })
      }
      text(`${folder}/${board.board}.ini`, `${out.join("\n")}\n`)
    }
    await onBoard?.(index + 1, boards.length)
  }

  const fallbackTheme = boards.some(({ board }) => board.theme === "light") ? "light" : "dark"
  for (const { psd } of designs) {
    const assets = psd.children?.find(layer => layer.name === psdAssetsGroup)?.children ?? []
    for (const layer of assets) {
      const [, , width, height] = layerBounds(layer)
      if (width <= 0 || height <= 0) continue
      reserve(width, height)
      const image = getLayerImageData(layer)
      if (!image) continue
      const theme = /^(light|dark)\//.exec(layer.name ?? "")?.[1] ?? fallbackTheme
      const target = boards.some(({ board }) => board.theme === theme) ? theme : fallbackTheme
      const label = (layer.name ?? "").split("/").pop()!.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_-]/gu, "_").slice(0, 64)
      addImage(target, { width, height, data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength) }, label)
    }
  }
  for (const [folder, { width, height, candidate, offsets, hasKeyboard }] of generals) {
    const theme = folder.startsWith("dark/") ? "dark" : "light"
    const logo = toolbarThemes.has(theme)
    if (logo) text(`${folder}/logo.ini`, logoLayout("", ""))
    const symbol = files.has(`${folder}/symbol.ini`)
    text(`${folder}/gen.ini`, ["[PANEL]", `SIZE=${hasKeyboard ? width : DEFAULT_PANEL_WIDTH},${hasKeyboard ? height : DEFAULT_PANEL_HEIGHT}`, `OFFSET_NUM=${offsets.size}`,
      ...(symbol ? ["[MORE]", "SYM_LAYOUT=symbol", "GRID=4,4"] : []), ...(candidate.length ? ["[CAND]", ...candidate] : []),
      ...(logo ? ["[LOGO]", "LAYOUT_NAME=logo"] : []),
      ...[...offsets].flatMap(([position, id]) => [`[OFFSET${id}]`, `POS=${position}`]), ""].join("\n"))
  }
  for (const [theme, map] of styles) {
    text(`${root(theme)}res/default.css`, `[GLOBAL]\nSTYLE_NUM=${map.size}\n\n` +
      [...map.values()].map(({ id, fields }) => [`[STYLE${id}]`, ...Object.entries(fields).map(([key, value]) => `${key}=${value}`), ""].join("\n")).join("\n"))
  }
  text("Info.txt", `Name=${name.replace(/[\r\n\0]/g, " ")}\r\nStyle=default\r\nSupportPlatform=A\r\nSkinFlags=1\r\nSkinType=1\r\nSupportDarkMode=${Number(hasDark)}\r\n`)
  return SkinArchive.fromFiles(files, "bds")
}
