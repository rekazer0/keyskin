export const psdKeyActions = ["center", "up", "down", "left", "right", "hold", "holdSymbols"] as const
export const psdAssetsGroup = "原始图片素材"
export const psdPanelGroup = "键盘面板"
export const psdToolbarGroup = "工具栏图标"
export const psdBubbleGroup = "气泡样式"
export { isPsdFile, psdBundleMarker } from "./psd-file.ts"
export const maxPsdLayouts = 256
export const maxPsdBytes = 200_000_000
export const maxPsdLayerPixels = 110_000_000
const namespace = "urn:keyskin:psd:1"

export type PsdBox = [x: number, y: number, width: number, height: number]
type PsdLayout = {
  name: string
  theme: "light" | "dark"
  direction: "port" | "land"
  panel: PsdBox
}
export type PsdSkinKey = { section: string; rect: PsdBox; touch?: PsdBox; actions: string[] }
export type PsdSkinBoard = PsdLayout & {
  kind?: "keyboard"
  board: string
  keys: PsdSkinKey[]
  hint?: string
  candidate?: { rect: PsdBox; keys: PsdSkinKey[] }
}
export type PsdToolbar = PsdLayout & {
  kind: "toolbar"
  icons: { name: string; index?: number; rect: PsdBox }[]
}
export type PsdBubble = PsdLayout & {
  kind: "bubble"
  file: string
  icons: { id: string; rect: PsdBox; position: number[]; padding: number[]; font?: { size?: number; color?: string; pressedColor?: string } }[]
  bindings: (string | undefined)[]
  cell?: PsdBox
  cellSize?: number[]
}
export type PsdLayoutInfo = PsdSkinBoard | PsdToolbar | PsdBubble

export function psdBoardId(board: PsdLayoutInfo): string {
  if (board.kind === "toolbar") return `${board.theme}/toolbar`
  return `${board.theme}/${board.direction}/${board.kind === "bubble" ? `${board.file}.pop` : `${board.board}.ini`}`
}

export function writePsdSkinMetadata(boards: PsdLayoutInfo[]): string {
  const json = JSON.stringify(boards).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:ks="${namespace}"><ks:boards>${json}</ks:boards></rdf:Description></rdf:RDF></x:xmpmeta>`
}

export const psdLayoutBasename = (value: unknown): value is string =>
  typeof value === "string" && value === value.trim() && /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,79}$/u.test(value)

function tuple(value: unknown, size: number): value is number[] {
  return Array.isArray(value) && value.length === size && value.every(n => Number.isInteger(n) && Math.abs(n) <= 30_000)
}

function isBox(value: unknown, empty = false): value is PsdBox {
  return tuple(value, 4) && value[2] >= (empty ? 0 : 1) && value[3] >= (empty ? 0 : 1)
    && value[2] * value[3] <= 16_000_000
}

function contains(outer: PsdBox, box: unknown): box is PsdBox {
  return isBox(box) && box[0] >= 0 && box[1] >= 0 && box[0] + box[2] <= outer[2] && box[1] + box[3] <= outer[3]
}

function validKeys(keys: unknown): boolean {
  if (!Array.isArray(keys) || keys.length > 512) return false
  const sections = new Set<string>()
  for (const key of keys) {
    if (!key || typeof key.section !== "string" || !/^(?:KEY|ICON|LIST:)\d+$/i.test(key.section) || sections.has(key.section) ||
        !isBox(key.rect) || key.touch !== undefined && !isBox(key.touch, true) ||
        !Array.isArray(key.actions) || key.actions.length !== psdKeyActions.length ||
        !key.actions.every((value: unknown) => typeof value === "string" && value.length <= 512 && !/[\r\n\0]/.test(value))) return false
    sections.add(key.section)
  }
  return true
}

function validBubble(board: PsdBubble): boolean {
  if (!psdLayoutBasename(board.file) || !Array.isArray(board.icons) || !board.icons.length || board.icons.length > 128 ||
      !Array.isArray(board.bindings) || board.bindings.length !== 7 ||
      board.cell !== undefined && !contains(board.panel, board.cell) || board.cellSize !== undefined && !tuple(board.cellSize, 2)) return false
  const ids = new Set<string>()
  for (const icon of board.icons) {
    if (!icon || !psdLayoutBasename(icon.id) || ids.has(icon.id) || !contains(board.panel, icon.rect) ||
        !tuple(icon.position, 2) || !tuple(icon.padding, 4)) return false
    const font = icon.font
    if (font !== undefined && (!font || typeof font !== "object" ||
        font.size !== undefined && (!Number.isInteger(font.size) || font.size <= 0 || font.size > 30_000) ||
        [font.color, font.pressedColor].some(color => color !== undefined && (typeof color !== "string" || !/^(?:[\da-f]{6}|[\da-f]{8})$/i.test(color))))) return false
    ids.add(icon.id)
  }
  return board.bindings.every(id => id == null || ids.has(id))
}

function validToolbar(board: PsdToolbar): boolean {
  if (!Array.isArray(board.icons) || !board.icons.length || board.icons.length > 256) return false
  const names = new Set<string>(), indices = new Set<number>()
  for (const icon of board.icons) {
    if (!icon || typeof icon.name !== "string" || names.has(icon.name) || !contains(board.panel, icon.rect)) return false
    if (icon.index !== undefined) {
      if (!Number.isInteger(icon.index) || icon.index < 1 || icon.index > 255 || indices.has(icon.index)) return false
      indices.add(icon.index)
    }
    names.add(icon.name)
  }
  return true
}

export function readPsdSkinMetadata(xmp?: string): PsdLayoutInfo[] {
  if (!xmp || xmp.length > 8_000_000) throw new Error("请选择由新版键设导出的 PSD 设计稿")
  const xml = new DOMParser().parseFromString(xmp, "application/xml")
  const manifest = xml.getElementsByTagNameNS(namespace, "boards")[0]?.textContent
  if (!manifest) throw new Error("PSD 缺少布局信息，请在 Photoshop 保存时保留元数据")
  const boards: unknown = JSON.parse(manifest)
  if (!Array.isArray(boards) || !boards.length || boards.length > maxPsdLayouts) throw new Error("PSD 布局信息无效")
  const seen = new Set<string>()
  for (const board of boards) {
    if (!board || typeof board.name !== "string" || !["light", "dark"].includes(board.theme) || !["port", "land"].includes(board.direction) ||
        !isBox(board.panel) || board.panel[0] < 0 || board.panel[1] < 0) throw new Error("PSD 布局信息无效")
    if (board.kind === "toolbar" ? !validToolbar(board)
      : board.kind === "bubble" ? !validBubble(board)
      : board.kind !== undefined && board.kind !== "keyboard" ||
        !psdLayoutBasename(board.board) || /^(gen|logo)$/i.test(board.board) || !validKeys(board.keys) ||
        board.hint !== undefined && !psdLayoutBasename(board.hint) ||
        board.candidate !== undefined && (!board.candidate || !isBox(board.candidate.rect) || !validKeys(board.candidate.keys))) {
      throw new Error("PSD 布局或图层信息无效")
    }
    const id = psdBoardId(board).toLowerCase()
    if (seen.has(id)) throw new Error("PSD 包含重复布局")
    seen.add(id)
  }
  return boards
}
