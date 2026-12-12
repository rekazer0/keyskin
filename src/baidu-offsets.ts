import type { IniDocument } from "./ini.ts"
import { parseOffset } from "./preview-items.ts"

type Offset = [number, number]

export function baiduOffsetWriter(general: IniDocument) {
  const ids = new Map<string, number>()
  let last = 0, count = Number(general.get("PANEL", "OFFSET_NUM")) || 0
  for (const section of general.sections()) {
    const id = Number(/^OFFSET(\d+)$/.exec(section)?.[1])
    if (!id) continue
    last = Math.max(last, id)
    const pos = parseOffset(general.get(section, "POS"))?.join(",")
    if (pos && !ids.has(pos)) ids.set(pos, id)
  }
  return (layout: IniDocument, section: string, offsets: ReadonlyArray<Offset | undefined>): void => {
    const refs = layout.get(section, "POS_TYPE")?.split(",") ?? []
    const explicit = layout.get(section, "FORE_OFFSET")?.split(";") ?? []
    offsets.forEach((offset, slot) => {
      if (!offset || !Number.isFinite(offset[0]) || !Number.isFinite(offset[1])) return
      const pos = offset.map(Math.round).join(",")
      let id = ids.get(pos)
      if (id === undefined) {
        id = ++last
        if (!general.hasSection("PANEL")) general.appendSection("PANEL", [])
        general.appendSection(`OFFSET${id}`, [{ key: "POS", value: pos }])
        ids.set(pos, id)
      }
      if (id > count) {
        if (!general.hasSection("PANEL")) general.appendSection("PANEL", [])
        general.set("PANEL", "OFFSET_NUM", String(count = id))
      }
      while (refs.length <= slot) refs.push("0")
      refs[slot] = String(id)
      if (slot < explicit.length) explicit[slot] = ""
    })
    const foregrounds = layout.get(section, "FORE_STYLE")?.split(",").length ?? 0
    while (refs.length < foregrounds) refs.push("0")
    layout.set(section, "POS_TYPE", refs.map(ref => ref.trim() || "0").join(","))
    while (explicit.at(-1) === "") explicit.pop()
    if (explicit.length) layout.set(section, "FORE_OFFSET", explicit.join(";"))
    else layout.remove(section, "FORE_OFFSET")
  }
}
