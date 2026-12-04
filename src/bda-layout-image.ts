import { type BdaStyleRef, type BdaKey } from "./bda.ts"
import { decodeBdaAppearance } from "./bda-decode.ts"
import { rawFields, encodedField, encodeVarint, join, replaceField, removeFields } from "./bda-encode.ts"
import { decodedBdaAppearancePart, applyDecodedBdaAppearancePart } from "./bda-source.ts"
import { type LayoutImagePlan } from "./layout-image.ts"
import { encodePng } from "./ssf/ssf-png.ts"

const integer = (field: number, value: number) => encodedField(field, 0, encodeVarint(value))
const message = (field: number, value: Uint8Array) => encodedField(field, 2, value)
const imageAtom = (id: string) => message(1, join([integer(1, 0), message(2, new TextEncoder().encode(id))]))

type PanelSource = {
  backStyle?: BdaStyleRef
  wholeBackStyle?: BdaStyleRef
  keys: Record<string, Partial<BdaKey>>
  cand?: { candBarStyle?: BdaStyleRef }
}

/** Each slice is its own PNG in BDA; innerRect is a stretch region, never an atlas crop. */
export function applyBdaLayoutImage(
  path: string,
  bytes: Uint8Array,
  panelName: string,
  plan: LayoutImagePlan,
  keyNames: ReadonlyMap<string, string>,
  base: string,
): { bytes: Uint8Array; resources: Map<string, Uint8Array> } {
  const appearance = decodeBdaAppearance(bytes)
  if (!appearance.panels.has(panelName)) throw new Error("当前布局没有 BDA 外观配置。")
  const resources = new Map<string, Uint8Array>()
  const resourceID = (index: number) => `${base}_${index}`
  let output = bytes
  let nextID = Math.max(0, ...appearance.imageStyles.keys()) + 1
  const originalStyle = (ref: BdaStyleRef | undefined, highlighted?: boolean): Uint8Array => {
    if (!ref) return new Uint8Array()
    if (ref.type === "image") {
      const entry = rawFields(output).filter((field) => field.number === 1 && field.bytes &&
        rawFields(field.bytes).some((item) => item.number === 1 && item.varint === ref.key)).at(-1)
      return entry?.bytes ? rawFields(entry.bytes).find((field) => field.number === 2)?.bytes ?? new Uint8Array() : new Uint8Array()
    }
    if (ref.type !== "color") return new Uint8Array()
    const style = appearance.colorStyles.get(ref.key)
    const atom = (color: number) => {
      const id = `${base}_color_${(color >>> 0).toString(16).padStart(8, "0")}`
      resources.set(id, encodePng({ width: 1, height: 1, data: Uint8Array.of(color >>> 16 & 255, color >>> 8 & 255, color & 255, color >>> 24) }))
      return imageAtom(id)
    }
    const normal = style?.normalColor ?? 0
    return highlighted ? message(1, atom(normal)) : message(2, atom(style?.highlightColor ?? normal))
  }
  const transparent = () => {
    const id = `${base}_transparent`
    if (!resources.has(id)) resources.set(id, encodePng({ width: 1, height: 1, data: new Uint8Array(4) }))
    return id
  }
  const addImage = (index: number | undefined, from?: BdaStyleRef, highlighted?: boolean, isolateNormal = false): BdaStyleRef => {
    let style = originalStyle(from, highlighted)
    // Keep an implicit pressed fallback before replacing the normal image.
    const normal = rawFields(style).find((field) => field.number === 1)?.bytes
    const setAtom = (field: number, atom: Uint8Array) => {
      const old = rawFields(style).find((item) => item.number === field)?.bytes ?? new Uint8Array()
      // Old stretch, inset, opacity and tint must not distort the new slice; unknown fields survive.
      style = replaceField(style, field, 2, join([removeFields(old, new Set([1, 2, 3, 4, 5])), atom]))
    }
    if (highlighted === true && !normal) setAtom(1, imageAtom(transparent()))
    const id = index === undefined ? transparent() : resourceID(index)
    const slice = plan.slices.find(slice => slice.index === index)
    const inner = slice?.inner
    const atom = inner ? join([imageAtom(id), message(2, join([
      message(1, join([integer(1, inner[0] - slice.source[0]), integer(2, inner[1] - slice.source[1])])),
      message(2, join([integer(1, inner[2]), integer(2, inner[3])])),
    ]))]) : imageAtom(id)
    if (highlighted !== true) setAtom(1, atom)
    if (highlighted !== false) setAtom(2, atom)
    else if (!rawFields(style).some((field) => field.number === 2)) {
      if (normal) style = replaceField(style, 2, 2, normal)
      else if (isolateNormal) setAtom(2, imageAtom(transparent()))
    }
    const ref = { type: "image" as const, key: nextID++ }
    output = join([output, message(1, join([integer(1, ref.key), message(2, style)]))])
    return ref
  }
  const { target, foregroundSlot: slot } = plan
  const replacingLayer = plan.replaceLayer || plan.layerPressed !== undefined
  let emptySlot: BdaStyleRef | undefined
  const part = { kind: "panel" as const, name: panelName }
  const source = JSON.parse(decodedBdaAppearancePart(bytes, part)) as PanelSource
  if (target === "panel") {
    const owner = source.wholeBackStyle ? "wholeBackStyle" : "backStyle"
    const ref = addImage(plan.panelIndex!, replacingLayer ? source[owner] : undefined, plan.layerPressed, replacingLayer)
    source[owner] = ref
    if (!replacingLayer) source.backStyle = ref
  } else if (target === "candidate") {
    // A legacy candidate file is shared by every layout of this appearance; keep that scope in BDA.
    const ref = addImage(plan.panelIndex!, replacingLayer ? source.cand?.candBarStyle ?? source.backStyle : undefined, plan.layerPressed, replacingLayer)
    for (const name of replacingLayer ? [panelName] : appearance.panels.keys()) {
      const candidatePart = { kind: "panel" as const, name }
      const panel = JSON.parse(decodedBdaAppearancePart(output, candidatePart)) as PanelSource
      panel.cand = { ...panel.cand, candBarStyle: ref }
      output = applyDecodedBdaAppearancePart(path, output, JSON.stringify(panel), candidatePart)
    }
    return { bytes: output, resources }
  } else {
    for (const key of plan.keys) {
      const name = keyNames.get(key.section)
      const index = plan.indices.get(key.section)
      if (!name) {
        if (replacingLayer) continue
        throw new Error(`无法找到 ${key.section} 对应的 BDA 按键。`)
      }
      const owner = source.keys[name] ?? (source.keys[name] = {})
      if (target.startsWith("key")) {
        const field = target === "key-highlight" && owner.backStyleState ? "backStyleState" : "backStyle"
        owner[field] = addImage(index, owner[field], target === "key-highlight", replacingLayer)
      } else {
        const pressed = target === "fore-highlight"
        const previous = slot === undefined ? undefined : owner.foreStyles?.[slot]
        if (index === undefined && previous?.type !== "image" && previous?.type !== "color") continue
        owner.foreStyles ??= []
        owner.foreStyleOffsets ??= []
        const position = slot ?? owner.foreStyles.length
        while (owner.foreStyles.length < position) owner.foreStyles.push(emptySlot ??= addImage(undefined))
        while (owner.foreStyleOffsets.length <= position) owner.foreStyleOffsets.push({ x: 0, y: 0 })
        owner.foreStyleOffsets[position] = { x: 0, y: 0 }
        owner.foreStyles[position] = addImage(index, previous, pressed, slot !== undefined && !previous)
      }
    }
  }
  output = applyDecodedBdaAppearancePart(path, output, JSON.stringify(source), part)
  return { bytes: output, resources }
}
