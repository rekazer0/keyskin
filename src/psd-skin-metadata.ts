export const psdBoardNames = ["py_9", "py_26", "num_9", "symbol"] as const
export const psdKeyActions = ["center", "up", "down", "left", "right", "hold", "holdSymbols"] as const
export const psdAssetsGroup = "原始图片素材"
export const psdPanelGroup = "键盘面板"
const namespace = "urn:keyskin:psd:1"

export type PsdBox = [x: number, y: number, width: number, height: number]
export type PsdSkinKey = { section: string; rect: PsdBox; touch?: PsdBox; actions: string[] }
export type PsdSkinBoard = {
  name: string
  board: typeof psdBoardNames[number]
  theme: "light" | "dark"
  direction: "port" | "land"
  panel: PsdBox
  keys: PsdSkinKey[]
}

export function writePsdSkinMetadata(boards: PsdSkinBoard[]): string {
  const json = JSON.stringify(boards).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:ks="${namespace}"><ks:boards>${json}</ks:boards></rdf:Description></rdf:RDF></x:xmpmeta>`
}

function isBox(value: unknown, empty = false): value is PsdBox {
  return Array.isArray(value) && value.length === 4 && value.every(n => Number.isInteger(n) && Math.abs(n) <= 30_000)
    && value[2] >= (empty ? 0 : 1) && value[3] >= (empty ? 0 : 1)
    && value[2] * value[3] <= 16_000_000
}

export function readPsdSkinMetadata(xmp?: string): PsdSkinBoard[] {
  if (!xmp || xmp.length > 2_000_000) throw new Error("请选择由新版键设导出的 PSD 设计稿")
  const xml = new DOMParser().parseFromString(xmp, "application/xml")
  const manifest = xml.getElementsByTagNameNS(namespace, "boards")[0]?.textContent
  if (!manifest) throw new Error("PSD 缺少键位信息，请使用新版键设导出的设计稿，并在 Photoshop 保存时保留元数据")
  const boards: unknown = JSON.parse(manifest)
  if (!Array.isArray(boards) || !boards.length || boards.length > 16) throw new Error("PSD 布局信息无效")
  const seen = new Set<string>()
  for (const board of boards) {
    if (!board || typeof board.name !== "string" || !psdBoardNames.includes(board.board) ||
        !["light", "dark"].includes(board.theme) || !["port", "land"].includes(board.direction) ||
        !isBox(board.panel) || board.panel[0] < 0 || board.panel[1] < 0 ||
        !Array.isArray(board.keys) || board.keys.length > 512) throw new Error("PSD 布局信息无效")
    const id = `${board.theme}/${board.direction}/${board.board}`
    if (seen.has(id)) throw new Error("PSD 包含重复布局")
    seen.add(id)
    const sections = new Set<string>()
    for (const key of board.keys) {
      if (!key || typeof key.section !== "string" || !/^(?:KEY|ICON|LIST:)\d+$/i.test(key.section) || sections.has(key.section) ||
          !isBox(key.rect) || key.touch !== undefined && !isBox(key.touch, true) ||
          !Array.isArray(key.actions) || key.actions.length !== psdKeyActions.length ||
          !key.actions.every((value: unknown) => typeof value === "string" && value.length <= 512 && !/[\r\n\0]/.test(value))) {
        throw new Error("PSD 键位信息无效")
      }
      sections.add(key.section)
    }
  }
  return boards
}
