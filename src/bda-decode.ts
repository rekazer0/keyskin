import { type ProtoField, type BdaResource, type BdaStyleRef, type BdaScaledOffset, type BdaRect, type BdaImageAtom, type BdaImageStyle, type BdaTextStyle, type BdaColorStyle, type BdaKey, type BdaBar, type BdaTab, type BdaCorpusList, type BdaGamePanel, type BdaSwitch, type BdaCand, type BdaList, type BdaHint, type BdaInputTile, type BdaGrid, type BdaPanel, type BdaColorPalette, type BdaAppearance, type BdaAnimation, type BdaNumberRange, type BdaVectorRange, type BdaAnimationEffect, type BdaTransformAnimation, type BdaGroupAnimation, type BdaResourceAnimation, type BdaAnimationSequence, type BdaEmitterAnimation, type BdaAnimationBinding, type BdaSoundConfig } from "./bda.ts"

export const decoder = new TextDecoder("utf-8", { fatal: true })

export function readProtoVarint(bytes: Uint8Array, start: number): { value: number; next: number } {
  const len = bytes.length
  let offset = start
  if (offset >= len) throw new Error("无效的 protobuf varint")
  let byte = bytes[offset++]
  if (byte < 0x80) return { value: byte, next: offset }
  let value = byte & 0x7f
  for (let shift = 7; shift <= 21; shift += 7) {
    if (offset >= len) throw new Error("无效的 protobuf varint")
    byte = bytes[offset++]
    value |= (byte & 0x7f) << shift
    if (byte < 0x80) return { value, next: offset }
  }
  let big = BigInt(value)
  let shift = 28n
  for (let count = 4; offset < len && count < 10; count++) {
    byte = bytes[offset++]
    big |= BigInt(byte & 0x7f) << shift
    if (!(byte & 0x80)) {
      return { value: big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : Number(BigInt.asIntN(32, big)), next: offset }
    }
    shift += 7n
  }
  throw new Error("无效的 protobuf varint")
}

export function fields(bytes: Uint8Array): ProtoField[] {
  const result: ProtoField[] = []
  const len = bytes.length
  let offset = 0
  let view: DataView | undefined
  const varint = (): number => {
    if (offset >= len) throw new Error("无效的 protobuf varint")
    const b0 = bytes[offset]
    if (b0 < 0x80) { offset++; return b0 }
    const parsed = readProtoVarint(bytes, offset)
    offset = parsed.next
    return parsed.value
  }

  while (offset < len) {
    const tag = varint()
    const number = Math.floor(tag / 8)
    const wire = tag & 7
    if (number <= 0) throw new Error("无效的 protobuf 字段")
    if (wire === 0) result.push({ number, wire, varint: varint() })
    else if (wire === 1) {
      offset += 8
      result.push({ number, wire })
    } else if (wire === 2) {
      const length = varint()
      if (length < 0 || length > len - offset) throw new Error("无效的 protobuf 字段长度")
      // Zero-copy subarray: decoded structs never retain raw protobuf slices.
      result.push({ number, wire, bytes: bytes.subarray(offset, offset + length) })
      offset += length
    } else if (wire === 5) {
      if (offset + 4 > len) throw new Error("不完整的 protobuf 字段")
      view ??= new DataView(bytes.buffer, bytes.byteOffset, len)
      result.push({ number, wire, fixed32: view.getFloat32(offset, true) })
      offset += 4
    } else throw new Error(`不支持的 protobuf wire type：${wire}`)
    if (offset > len) throw new Error("不完整的 protobuf 字段")
  }
  return result
}

function message(field: ProtoField | undefined): ProtoField[] {
  return field?.bytes ? fields(field.bytes) : []
}

function string(field: ProtoField | undefined): string {
  if (!field?.bytes) return ""
  try {
    return decoder.decode(field.bytes)
  } catch {
    return ""
  }
}

function decodeString(bytes: Uint8Array | undefined): string {
  if (!bytes) return ""
  try {
    return decoder.decode(bytes)
  } catch {
    return ""
  }
}

function first(items: ProtoField[], number: number): ProtoField | undefined {
  for (let i = 0; i < items.length; i++) if (items[i].number === number) return items[i]
}

function float(value: ProtoField[], number: number): number {
  return first(value, number)?.fixed32 ?? 0
}

function resource(field: ProtoField | undefined): BdaResource | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  if (!value.length) return
  let type = 0, resourceID = "", seenType = false, seenId = false
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !seenType) { type = f.varint ?? 0; seenType = true }
    else if (f.number === 2 && !seenId) { resourceID = decodeString(f.bytes); seenId = true }
  }
  return { type, resourceID }
}

const STYLE_REF_TYPES = ["image", "color", "text"] as const

function styleRef(field: ProtoField | undefined): BdaStyleRef | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  if (!value.length) return
  let typeIdx = 0, key = 0, seenType = false, seenKey = false
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !seenType) { typeIdx = f.varint ?? 0; seenType = true }
    else if (f.number === 2 && !seenKey) { key = f.varint ?? 0; seenKey = true }
  }
  return { type: STYLE_REF_TYPES[typeIdx] ?? "image", key }
}

function scaledOffset(field: ProtoField | undefined): BdaScaledOffset | undefined {
  if (!field) return
  const value = message(field)
  let x = 0, y = 0, seenX = false, seenY = false
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !seenX) { x = f.fixed32 ?? 0; seenX = true }
    else if (f.number === 2 && !seenY) { y = f.fixed32 ?? 0; seenY = true }
  }
  return { x, y }
}

function rect(field: ProtoField | undefined): BdaRect | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  if (!value.length) return
  let origField: ProtoField | undefined, sizeField: ProtoField | undefined
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !origField) origField = f
    else if (f.number === 2 && !sizeField) sizeField = f
  }
  const original = message(origField), size = message(sizeField)
  return {
    x: first(original, 1)?.varint ?? float(original, 3),
    y: first(original, 2)?.varint ?? float(original, 4),
    width: first(size, 1)?.varint ?? float(size, 3),
    height: first(size, 2)?.varint ?? float(size, 4),
  }
}

function imageAtom(field: ProtoField | undefined): BdaImageAtom | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  if (!value.length) return
  let f1: ProtoField | undefined, f2: ProtoField | undefined, f3: ProtoField | undefined
  let alpha: number | undefined, filterColor: number | undefined, seen4 = false, seen5 = false
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !f1) f1 = f
    else if (f.number === 2 && !f2) f2 = f
    else if (f.number === 3 && !f3) f3 = f
    else if (f.number === 4 && !seen4) { alpha = f.fixed32; seen4 = true }
    else if (f.number === 5 && !seen5) { filterColor = f.varint; seen5 = true }
  }
  const inset = message(f3)
  return {
    resource: resource(f1),
    innerRect: rect(f2),
    contentInset: inset.length ? { top: float(inset, 1), left: float(inset, 2), bottom: float(inset, 3), right: float(inset, 4) } : undefined,
    alpha,
    filterColor,
  }
}

function imageStyle(field: ProtoField | undefined): BdaImageStyle {
  const value = message(field)
  let f1: ProtoField | undefined, f2: ProtoField | undefined, f3: ProtoField | undefined
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !f1) f1 = f
    else if (f.number === 2 && !f2) f2 = f
    else if (f.number === 3 && !f3) f3 = f
  }
  const font = message(f3)
  return {
    normalImage: imageAtom(f1),
    highlightImage: imageAtom(f2),
    fontInfo: font.length ? {
      fontSize: first(font, 1)?.varint,
      normalColor: first(font, 2)?.varint,
      highlightColor: first(font, 3)?.varint,
      contentText: first(font, 4) ? string(first(font, 4)) : undefined,
      scaledOffset: scaledOffset(first(font, 5)),
      drawType: first(font, 6)?.varint,
    } : undefined,
  }
}

function textStyle(field: ProtoField | undefined): BdaTextStyle {
  const value = message(field)
  let f1: ProtoField | undefined, f2: ProtoField | undefined, f3: ProtoField | undefined
  let f4: ProtoField | undefined, f5: ProtoField | undefined, f6: ProtoField | undefined
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !f1) f1 = f
    else if (f.number === 2 && !f2) f2 = f
    else if (f.number === 3 && !f3) f3 = f
    else if (f.number === 4 && !f4) f4 = f
    else if (f.number === 5 && !f5) f5 = f
    else if (f.number === 6 && !f6) f6 = f
  }
  return {
    resource: resource(f1), fontName: f2 ? string(f2) : undefined, fontSize: f3?.varint,
    normalColor: f4?.varint, highlightColor: f5?.varint, contentText: f6 ? string(f6) : undefined,
  }
}

function colorStyle(field: ProtoField | undefined): BdaColorStyle {
  const value = message(field)
  let normalColor: number | undefined, highlightColor: number | undefined, seen1 = false, seen2 = false
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !seen1) { normalColor = f.varint; seen1 = true }
    else if (f.number === 2 && !seen2) { highlightColor = f.varint; seen2 = true }
  }
  return { normalColor, highlightColor }
}

function key(field: ProtoField | undefined): BdaKey {
  const value = message(field)
  let backStyle: BdaStyleRef | undefined, seenBack = false, backStyleState: BdaStyleRef | undefined, seenBackState = false
  const foreStyles: BdaStyleRef[] = [], foreStyleOffsets: BdaScaledOffset[] = []
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !seenBack) { backStyle = styleRef(f); seenBack = true }
    else if (f.number === 2) { const s = styleRef(f); if (s) foreStyles.push(s) }
    else if (f.number === 3) { const o = scaledOffset(f); if (o) foreStyleOffsets.push(o) }
    else if (f.number === 4 && !seenBackState) { backStyleState = styleRef(f); seenBackState = true }
  }
  return { backStyle, foreStyles, foreStyleOffsets, backStyleState }
}

function bar(field: ProtoField | undefined): BdaBar | undefined {
  const value = message(field)
  return value.length ? { backStyle: styleRef(first(value, 1)) } : undefined
}

function tab(field: ProtoField | undefined): BdaTab | undefined {
  const value = message(field)
  return value.length ? {
    backStyle: styleRef(first(value, 1)),
    cellForeStyle: styleRef(first(value, 2)),
    cellBackStyle: styleRef(first(value, 3)),
    decoratorBackStyle: styleRef(first(value, 4)),
  } : undefined
}

function corpusList(field: ProtoField | undefined): BdaCorpusList | undefined {
  const value = message(field)
  return value.length ? {
    backStyle: styleRef(first(value, 1)),
    cellForeStyle: styleRef(first(value, 2)),
    cellBackStyle: styleRef(first(value, 3)),
    corpusSecondTab: tab(first(value, 4)),
  } : undefined
}

function addStringMapEntry<T>(map: Map<string, T>, field: ProtoField, decode: (val: ProtoField | undefined) => T): void {
  if (field.wire !== 2 || !field.bytes) return
  const entry = fields(field.bytes)
  let k: ProtoField | undefined
  let v: ProtoField | undefined
  for (let i = 0; i < entry.length; i++) {
    const f = entry[i]
    if (f.number === 1 && !k) k = f
    else if (f.number === 2 && !v) v = f
  }
  map.set(string(k), decode(v))
}

function gamePanel(field: ProtoField | undefined): BdaGamePanel | undefined {
  const value = message(field)
  if (!value.length) return
  let f1: ProtoField | undefined, f2: ProtoField | undefined, f3: ProtoField | undefined, f4: ProtoField | undefined
  const keys = new Map<string, BdaKey>()
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !f1) f1 = f
    else if (f.number === 2 && !f2) f2 = f
    else if (f.number === 3 && !f3) f3 = f
    else if (f.number === 4 && !f4) f4 = f
    else if (f.number === 5) addStringMapEntry(keys, f, key)
  }
  return { backStyle: styleRef(f1), corpusFirstTab: tab(f2), corpusList: corpusList(f3), functionBar: bar(f4), keys }
}

function switchStyle(field: ProtoField | undefined): BdaSwitch | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  return {
    normalBack: styleRef(first(value, 1)),
    selectBack: styleRef(first(value, 2)),
    normalFore: styleRef(first(value, 3)),
    selectFore: styleRef(first(value, 4)),
  }
}

function cand(field: ProtoField | undefined): BdaCand | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  const candKeys = new Map<string, BdaKey>()
  const menuKeys = new Map<string, BdaKey>()
  const single = new Array<ProtoField | undefined>(17)
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 10) addStringMapEntry(candKeys, f, key)
    else if (f.number === 12) addStringMapEntry(menuKeys, f, key)
    else if (f.number >= 1 && f.number <= 16 && !single[f.number]) single[f.number] = f
  }
  return {
    candBarStyle: styleRef(single[1]),
    candOnBarStyle: styleRef(single[2]),
    cellBackStyle: styleRef(single[3]),
    cellForeStyle: styleRef(single[4]),
    firstCellForeStyle: styleRef(single[5]),
    firstCellBackStyle: styleRef(single[6]),
    subCandCellForeStyle: styleRef(single[7]),
    subCandCellBackStyle: styleRef(single[8]),
    switch: switchStyle(single[9]),
    candKeys,
    subCandBackStyle: styleRef(single[11]),
    menuKeys,
    aiIcon: single[13] ? key(single[13]) : undefined,
    accessoryBackStyle: styleRef(single[14]),
    gridLeftForeStyle: styleRef(single[15]),
    gridRightForeStyle: styleRef(single[16]),
  }
}

function list(field: ProtoField | undefined): BdaList {
  const value = message(field)
  let f1: ProtoField | undefined, f2: ProtoField | undefined, f3: ProtoField | undefined
  const foreStyles: BdaStyleRef[] = [], foreStyleOffsets: BdaScaledOffset[] = []
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1 && !f1) f1 = f
    else if (f.number === 2 && !f2) f2 = f
    else if (f.number === 3 && !f3) f3 = f
    else if (f.number === 4) { const s = styleRef(f); if (s) foreStyles.push(s) }
    else if (f.number === 5) { const o = scaledOffset(f); if (o) foreStyleOffsets.push(o) }
  }
  return { backStyle: styleRef(f1), cellBackStyle: styleRef(f2), cellForeStyle: styleRef(f3), foreStyles, foreStyleOffsets }
}

function hint(field: ProtoField | undefined): BdaHint {
  const value = message(field)
  const single = new Array<ProtoField | undefined>(7)
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number >= 1 && f.number <= 6 && !single[f.number]) single[f.number] = f
  }
  return {
    offset: scaledOffset(single[1]),
    backStyle: styleRef(single[2]),
    barStyle: styleRef(single[3]),
    barOffset: scaledOffset(single[4]),
    foreStyle: styleRef(single[5]),
    cellStyle: styleRef(single[6]),
  }
}

function inputTile(field: ProtoField | undefined): BdaInputTile | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  return {
    backStyle: styleRef(first(value, 1)),
    textStyle: styleRef(first(value, 2)),
  }
}

function grid(field: ProtoField | undefined): BdaGrid | undefined {
  if (!field?.bytes) return
  const value = fields(field.bytes)
  return {
    backStyle: styleRef(first(value, 1)),
    cellForeStyle: styleRef(first(value, 2)),
    cellBackStyle: styleRef(first(value, 3)),
  }
}

function panel(field: ProtoField | undefined): BdaPanel {
  const value = message(field)
  const hints = new Map<string, BdaHint>()
  const lists = new Map<string, BdaList>()
  const keys = new Map<string, BdaKey>()
  const single = new Array<ProtoField | undefined>(13)
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    if (f.number === 1) addStringMapEntry(hints, f, hint)
    else if (f.number === 2) addStringMapEntry(lists, f, list)
    else if (f.number === 3) addStringMapEntry(keys, f, key)
    else if (f.number >= 4 && f.number <= 12 && !single[f.number]) single[f.number] = f
  }
  return {
    hints,
    lists,
    keys,
    cand: cand(single[4]),
    input: inputTile(single[5]),
    more: grid(single[6]),
    backStyle: styleRef(single[7]),
    shouldBgBlur: single[8] ? single[8].varint !== 0 : undefined,
    trackColor: single[9]?.varint,
    wholeBackStyle: styleRef(single[10]),
    shouldKeySlotting: single[11] ? single[11].varint !== 0 : undefined,
    inputRegionBackStyle: styleRef(single[12]),
  }
}

const paletteFields = [
  "labelColor", "secondaryLabelColor", "tertiaryLabelColor", "quaternaryLabelColor", "brandColor",
  "systemBackgroundColor", "secondarySystemBackgroundColor", "tertiarySystemBackgroundColor",
  "elevatedSystemBackgroundColor", "secondaryElevatedSystemBackgroundColor", "tertiaryElevatedSystemBackgroundColor",
  "systemGroupedBackgroundColor", "secondarySystemGroupedBackgroundColor", "tertiarySystemGroupedBackgroundColor",
  "separatorColor", "opaqueSeparatorColor", "systemFillColor", "secondarySystemFillColor", "tertiarySystemFillColor",
  "quaternarySystemFillColor", "maskColor", "maskBlurColor", "bulletWindowColor", "opaqueBulletWindowColor",
  "editBlueColor", "editDeepBlueColor", "editRedColor",
] as const satisfies readonly (keyof BdaColorPalette)[]

function colorPalette(field: ProtoField | undefined): BdaColorPalette | undefined {
  const value = message(field)
  if (!value.length) return
  const result: BdaColorPalette = {}
  for (let i = 0; i < value.length; i++) {
    const f = value[i]
    const idx = f.number - 1
    if (idx >= 0 && idx < paletteFields.length) {
      const name = paletteFields[idx]
      if (result[name] === undefined && f.varint !== undefined) result[name] = f.varint
    }
  }
  return result
}

function addNumericMapEntry<T>(map: Map<number, T>, field: ProtoField, decode: (val: ProtoField | undefined) => T): void {
  if (field.wire !== 2 || !field.bytes) return
  const entry = fields(field.bytes)
  let k: ProtoField | undefined
  let v: ProtoField | undefined
  for (let i = 0; i < entry.length; i++) {
    const f = entry[i]
    if (f.number === 1 && !k) k = f
    else if (f.number === 2 && !v) v = f
  }
  map.set(k?.varint ?? 0, decode(v))
}

// SkinArchive 未修改的文件返回同一个 Uint8Array，按实例缓存；结果是共享对象，调用方不得修改。
const decodedAppearances = new WeakMap<Uint8Array, BdaAppearance>()

export function decodeBdaAppearance(bytes: Uint8Array): BdaAppearance {
  let appearance = decodedAppearances.get(bytes)
  if (!appearance) decodedAppearances.set(bytes, appearance = decodeBdaAppearanceUncached(bytes))
  return appearance
}

export function decodeBdaAppearanceUncached(bytes: Uint8Array): BdaAppearance {
  const root = fields(bytes)
  const imageStyles = new Map<number, BdaImageStyle>()
  const textStyles = new Map<number, BdaTextStyle>()
  const colorStyles = new Map<number, BdaColorStyle>()
  const panels = new Map<string, BdaPanel>()
  let f5: ProtoField | undefined
  let f6: ProtoField | undefined
  let f7: ProtoField | undefined
  let f8: ProtoField | undefined
  for (let i = 0; i < root.length; i++) {
    const f = root[i]
    switch (f.number) {
      case 1: addNumericMapEntry(imageStyles, f, imageStyle); break
      case 2: addNumericMapEntry(textStyles, f, textStyle); break
      case 3: addNumericMapEntry(colorStyles, f, colorStyle); break
      case 4: addStringMapEntry(panels, f, panel); break
      case 5: if (!f5) f5 = f; break
      case 6: if (!f6) f6 = f; break
      case 7: if (!f7) f7 = f; break
      case 8: if (!f8) f8 = f; break
    }
  }
  return {
    designWidth: f6?.varint,
    imageStyles,
    textStyles,
    colorStyles,
    panels,
    colorPalette: colorPalette(f5),
    gamePanel: gamePanel(f7),
    dragBar: bar(f8),
  }
}

const SIMPLE_KINDS = ["group", "alpha", "scale", "shift", "rotate"] as const
const COMPLEX_KINDS = ["frame", "image", "emitter", "lottie", "video"] as const

export function decodeBdaAnimation(bytes: Uint8Array): BdaAnimation {
  const root = fields(bytes)
  // proto int32 的负数是二进制补码 varint，按 32 位有符号还原。
  const int32 = (field: ProtoField | undefined): number => {
    const value = field?.varint ?? 0
    return value > 0x7fffffff ? value - 0x1_0000_0000 : value
  }
  const numberRange = (field: ProtoField | undefined): BdaNumberRange => {
    const value = message(field)
    const min = int32(first(value, 1))
    const max = first(value, 2)
    return [min, max ? int32(max) : min]
  }
  const vectorRange = (field: ProtoField | undefined): BdaVectorRange => {
    const value = message(field)
    return [numberRange(first(value, 1)), numberRange(first(value, 2))]
  }
  const range = (field: ProtoField | undefined): BdaNumberRange => {
    const value = message(field)
    const location = float(value, 1)
    return [location, location + float(value, 2)]
  }
  const common = (value: ProtoField[]) => ({
    repeatCount: first(value, 1)?.varint ?? 0,
    repeatMode: first(value, 2)?.varint ?? 0,
    delay: first(value, 3)?.varint ?? 0,
    removeOnFinish: (first(value, 4)?.varint ?? 0) !== 0,
    duration: first(value, 7)?.varint ?? 0,
    interpolation: first(value, 8)?.varint ?? 0,
  })
  const intPair = (field: ProtoField | undefined): [number, number] | undefined => {
    const value = message(field)
    if (!value.length) return
    return [int32(first(value, 1)), int32(first(value, 2))]
  }
  const intpolXY = (field: ProtoField | undefined): [number, number] | undefined => {
    const value = message(field)
    if (!value.length) return
    return [first(value, 1)?.varint ?? 0, first(value, 2)?.varint ?? 0]
  }
  const decodeTransform = (kind: BdaTransformAnimation["kind"], keyName: string, value: ProtoField[]): BdaTransformAnimation => {
    const scalar = kind === "alpha" || kind === "rotate"
    const f9 = first(value, 9)
    const f10 = first(value, 10)
    const pixel = kind === "shift" && f9 !== undefined && f10 !== undefined
    const pivot = kind === "scale" || kind === "rotate"
    const from = pixel ? vectorRange(f9) : scalar
      ? [numberRange(first(value, 5)), numberRange(first(value, 5))] as BdaVectorRange
      : vectorRange(first(value, 5))
    const to = pixel ? vectorRange(f10) : scalar
      ? [numberRange(first(value, 6)), numberRange(first(value, 6))] as BdaVectorRange
      : vectorRange(first(value, 6))
    return {
      kind, key: keyName, ...common(value), from, to,
      relative: kind === "scale" || kind === "shift" && !pixel,
      ...(kind === "scale" || kind === "shift" ? { interpolationXY: intpolXY(first(value, 11)) } : {}),
      ...(pivot ? { pivotPx: intPair(f9), pivot: intPair(f10) } : {}),
    }
  }
  const decodeMedia = (kind: BdaResourceAnimation["kind"], keyName: string, value: ProtoField[]): BdaResourceAnimation => ({
    kind, key: keyName,
    repeatCount: first(value, 1)?.varint ?? 0,
    removeOnFinish: (first(value, 2)?.varint ?? 0) !== 0,
    resource: resource(first(value, 3)),
    startRepeatFrame: first(value, 4)?.varint,
    placeholder: kind === "video" ? resource(first(value, 5)) : undefined,
  })

  const effects = new Map<string, BdaAnimationEffect>()
  const sequences = new Map<string, BdaAnimationSequence>()
  const animationMap: Array<{ target: string; bindings: BdaAnimationBinding[]; delegate: string }> = []
  let designWidth: number | undefined
  let seenDesignWidth = false

  const unpackEntry = (field: ProtoField): [string, ProtoField | undefined] | undefined => {
    if (field.wire !== 2 || !field.bytes) return
    const entry = fields(field.bytes)
    let k: ProtoField | undefined
    let v: ProtoField | undefined
    for (let i = 0; i < entry.length; i++) {
      const f = entry[i]
      if (f.number === 1 && !k) k = f
      else if (f.number === 2 && !v) v = f
    }
    const keyName = string(k)
    return keyName ? [keyName, v] : undefined
  }

  for (let i = 0; i < root.length; i++) {
    const f = root[i]
    switch (f.number) {
      case 1: {
        const pair = unpackEntry(f)
        if (!pair) break
        const [target, listField] = pair
        const listFields = message(listField)
        const bindings: BdaAnimationBinding[] = []
        let delegate = ""
        let seenDelegate = false
        for (let j = 0; j < listFields.length; j++) {
          const lf = listFields[j]
          if (lf.number === 1) {
            const item = message(lf)
            const simple = first(item, 2)?.varint
            const complex = first(item, 3)?.varint
            const kind = simple !== undefined ? SIMPLE_KINDS[simple] : complex !== undefined ? COMPLEX_KINDS[complex] : undefined
            const k = string(first(item, 4))
            if (kind && k) {
              bindings.push({
                kind, key: k, scope: first(item, 1)?.varint ?? 0, event: first(item, 5)?.varint ?? 0,
                isolated: false, condition: string(first(item, 6)) || undefined,
              })
            }
          } else if (lf.number === 2) {
            const item = message(lf)
            const kind = COMPLEX_KINDS[first(item, 2)?.varint ?? 0]
            const k = string(first(item, 3))
            if (kind && k) {
              bindings.push({
                kind, key: k, scope: 0, event: first(item, 4)?.varint ?? 0, isolated: true,
                location: first(item, 1)?.varint ?? 0, condition: string(first(item, 5)) || undefined,
                removeOnInteraction: (first(item, 6)?.varint ?? 0) !== 0,
              })
            }
          } else if (lf.number === 3 && !seenDelegate) {
            delegate = string(lf)
            seenDelegate = true
          }
        }
        animationMap.push({ target, bindings, delegate })
        break
      }
      case 3: {
        const pair = unpackEntry(f)
        if (!pair) break
        const [keyName, v] = pair
        const value = message(v)
        const items: BdaGroupAnimation["items"] = []
        for (let j = 0; j < value.length; j++) {
          if (value[j].number !== 6) continue
          const item = message(value[j])
          const k = string(first(item, 2))
          if (k) items.push({ kind: SIMPLE_KINDS[first(item, 1)?.varint ?? 0] ?? "group", key: k })
        }
        effects.set(`group:${keyName}`, {
          kind: "group", key: keyName,
          buildMode: first(value, 1)?.varint ?? 0,
          repeatCount: first(value, 2)?.varint ?? 0,
          repeatMode: first(value, 3)?.varint ?? 0,
          removeOnFinish: (first(value, 4)?.varint ?? 0) !== 0,
          delay: first(value, 5)?.varint ?? 0,
          items,
        })
        break
      }
      case 4: { const p = unpackEntry(f); if (p) effects.set(`alpha:${p[0]}`, decodeTransform("alpha", p[0], message(p[1]))); break }
      case 5: { const p = unpackEntry(f); if (p) effects.set(`scale:${p[0]}`, decodeTransform("scale", p[0], message(p[1]))); break }
      case 6: { const p = unpackEntry(f); if (p) effects.set(`shift:${p[0]}`, decodeTransform("shift", p[0], message(p[1]))); break }
      case 7: { const p = unpackEntry(f); if (p) effects.set(`rotate:${p[0]}`, decodeTransform("rotate", p[0], message(p[1]))); break }
      case 8: { const p = unpackEntry(f); if (p) effects.set(`frame:${p[0]}`, decodeMedia("frame", p[0], message(p[1]))); break }
      case 9: {
        const pair = unpackEntry(f)
        if (!pair) break
        const [keyName, v] = pair
        const value = message(v)
        const frames: BdaAnimationSequence["frames"] = []
        for (let j = 0; j < value.length; j++) {
          if (value[j].number !== 5) continue
          const frame = message(value[j])
          frames.push({ resourceID: resource(first(frame, 1))?.resourceID, duration: first(frame, 2)?.varint })
        }
        const sequence = { name: keyName, frames }
        sequences.set(keyName, sequence)
        effects.set(`image:${keyName}`, {
          kind: "image", key: keyName, sequence,
          repeatCount: first(value, 1)?.varint ?? 0,
          repeatMode: first(value, 2)?.varint ?? 0,
          removeOnFinish: (first(value, 4)?.varint ?? 0) !== 0,
          loopForever: (first(value, 6)?.varint ?? 0) !== 0,
          startRepeatFrame: first(value, 7)?.varint ?? 0,
        })
        break
      }
      case 10: {
        const pair = unpackEntry(f)
        if (!pair) break
        const [keyName, v] = pair
        const value = message(v)
        const edge = message(first(value, 12))
        const resources: BdaResource[] = []
        const paths: BdaEmitterAnimation["paths"] = []
        for (let j = 0; j < value.length; j++) {
          const ef = value[j]
          if (ef.number === 13) {
            const item = resource(ef)
            if (item) resources.push(item)
          } else if (ef.number === 25) {
            const pathFields = message(ef)
            const elements: BdaEmitterAnimation["paths"][number]["elements"] = []
            for (let k = 0; k < pathFields.length; k++) {
              if (pathFields[k].number !== 1) continue
              const item = message(pathFields[k])
              elements.push({
                type: first(item, 1)?.varint ?? 0,
                point1: intPair(first(item, 2)),
                point2: intPair(first(item, 3)),
                point3: intPair(first(item, 4)),
              })
            }
            paths.push({ elements })
          }
        }
        effects.set(`emitter:${keyName}`, {
          kind: "emitter", key: keyName,
          repeatCount: first(value, 3)?.varint ?? 0,
          repeatMode: first(value, 4)?.varint ?? 0,
          removeOnFinish: (first(value, 5)?.varint ?? 0) !== 0,
          duration: float(value, 6),
          birthRate: first(value, 7)?.varint ?? 0,
          totalNumber: first(value, 8)?.varint ?? 0,
          emitRegion: [float(edge, 2), float(edge, 1), float(edge, 4), float(edge, 3)],
          resources,
          life: range(first(value, 14)), rotation: range(first(value, 15)), spin: range(first(value, 16)),
          scale: range(first(value, 17)), scaleSpeed: range(first(value, 18)), alpha: range(first(value, 19)),
          alphaSpeed: range(first(value, 20)), velocity: range(first(value, 21)),
          velocityDirection: range(first(value, 22)), acceleration: range(first(value, 23)),
          accelerationDirection: range(first(value, 24)),
          finishAfterPractices: first(value, 9)?.varint ?? 0,
          keepParticlesOnRemove: first(value, 10)?.varint ?? 0,
          mirrorUp: first(value, 11)?.varint ?? 0,
          paths,
          emitterType: first(value, 26)?.varint ?? 0,
        })
        break
      }
      case 11: { const p = unpackEntry(f); if (p) effects.set(`lottie:${p[0]}`, decodeMedia("lottie", p[0], message(p[1]))); break }
      case 12: if (!seenDesignWidth) { designWidth = f.varint; seenDesignWidth = true } break
      case 13: { const p = unpackEntry(f); if (p) effects.set(`video:${p[0]}`, decodeMedia("video", p[0], message(p[1]))); break }
    }
  }

  const direct = new Map<string, BdaAnimationBinding[]>()
  const delegates = new Map<string, string>()
  for (let i = 0; i < animationMap.length; i++) {
    const { target, bindings, delegate } = animationMap[i]
    direct.set(target, bindings)
    if (delegate) delegates.set(target, delegate)
  }
  const targetBinding = (target: string, seen = new Set<string>()): BdaAnimationBinding[] => {
    if (seen.has(target)) return []
    const own = direct.get(target) ?? []
    seen.add(target)
    const delegate = delegates.get(target)
    return delegate ? [...own, ...targetBinding(delegate, seen)] : [...own]
  }
  const targetBindings = new Map<string, BdaAnimationBinding[]>()
  const bindings = new Map<string, string>()
  const targets: string[] = new Array(animationMap.length)
  for (let i = 0; i < animationMap.length; i++) {
    const { target } = animationMap[i]
    targets[i] = target
    const resolved = targetBinding(target)
    targetBindings.set(target, resolved)
    const image = resolved.find((binding) => binding.kind === "image")
    if (image) bindings.set(target, image.key)
  }
  return { designWidth, targets, sequences, targetBindings, effects, bindings }
}

export function decodeBdaSoundConfig(bytes: Uint8Array): BdaSoundConfig {
  const root = fields(bytes)
  const keySounds = new Map<string, BdaResource>()
  const iosKeySounds = new Map<string, BdaResource>()
  for (let i = 0; i < root.length; i++) {
    const f = root[i]
    if ((f.number !== 1 && f.number !== 3) || f.wire !== 2 || !f.bytes) continue
    const entry = fields(f.bytes)
    const k = string(first(entry, 1))
    const v = resource(first(entry, 2))
    if (k && v) (f.number === 1 ? keySounds : iosKeySounds).set(k, v)
  }
  return { keySounds, iosKeySounds }
}
