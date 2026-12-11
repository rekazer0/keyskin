// Sogou `op.ini` backlight animations (`[KeyBackgroundAnimationInfo]`), opening animations
// (`[OpInfo]` / `[StartItem*]`) and floating overlays (`[PopAnimItem*]`).
//
// In Sogou Android/iOS (`theme_bg_type=4`), each theme status (`status1` / `status2`) has a
// `KeyBgAnimation*` entry listing frame-sequence clips (`time_delay` ms + `image_list` PNGs)
// and per-board keycode maps (`key_info_9key`, `key_info_14key`, `key_info_26key`). Pressing a
// key plays its clip centered on the key, underneath the semi-transparent key caps.

import type { IniDocument } from "../ini.ts"
import { ssfBoard } from "./ssf-keymap.ts"
import type { SsfPackage, SsfTheme } from "./ssf-package.ts"

export type SsfBacklightBoard = "9key" | "14key" | "26key"

// Sogou draws op.ini frame pixels at half size in skin coordinates (500 px → 250 on the 1080 board).
export const SSF_BACKLIGHT_FRAME_SCALE = 0.5

export type SsfBacklightClip = {
  section: string
  timeDelay: number
  /** Raw image names as written in `image_list`. */
  rawFrames: string[]
  /** Resolved archive paths (missing frames omitted; extensionless names try `.png`/`.webp`). */
  framePaths: string[]
  /** Single `transparent.png` placeholder clips used on function keys to disable backlight. */
  noop: boolean
}

export type SsfBacklightThemeConfig = {
  itemSection: string
  timeStatus?: string
  keyboardBg?: string
  popAnimItem?: string
  /** Clip section name → clip definition. */
  clips: Map<string, SsfBacklightClip>
  /** Ordered list of clip section names from `key_bg_animation_data`. */
  clipOrder: string[]
  /** Board kind → mapping section name (e.g. `Day26KeyBgAnimationInfo`). */
  boardSections: Partial<Record<SsfBacklightBoard, string>>
  /** Board kind → (Sogou keycode → clip section name). */
  keyMaps: Record<SsfBacklightBoard, Map<number, string>>
}

export type SsfOpeningConfig = {
  section: string
  picPath: string
  resolvedPath?: string
  sound?: string
  soundPath?: string
  timeStatus?: string
}

export type SsfPopAnimConfig = {
  section: string
  picPath: string
  resolvedPath?: string
  loopCount: number
  timeStatus?: string
}

export type SsfVideoBgConfig = {
  section: string
  videoPath: string
  resolvedPath?: string
  keyboardBg?: string
  keyboardBgPath?: string
  timeStatus?: string
}

const NINE_KEY_CODES: Record<string, number> = {
  "'": 49, "…": 49, "*": 49, "1": 49,
  b: 50, "2": 50,
  e: 51, "3": 51,
  h: 52, "4": 52,
  k: 53, "5": 53,
  n: 54, "6": 54,
  q: 55, "7": 55,
  u: 56, "8": 56,
  x: 57, "9": 57,
  "0": 48,
}

const NINE_KEY_SECTION_CODES: Record<string, number> = {
  Key_PunctPY: 49, Key_1_py9: 49, Key_Punct: 49, Key_1: 49,
  Key_ABC: 50, Key_2: 50,
  Key_DEF: 51, Key_3: 51,
  Key_GHI: 52, Key_4: 52,
  Key_JKL: 53, Key_5: 53,
  Key_MNO: 54, Key_6: 54,
  Key_PQRS: 55, Key_7: 55,
  Key_TUV: 56, Key_8: 56,
  Key_WXYZ: 57, Key_9: 57,
  Key_0_py9: 48, Key_Edits: 48, Key_Edits_en9: 48, Key_0: 48,
}

const SHARED_FUNCTION_CODES: Record<string, number> = {
  F36: -5,
  F40: -105,
  F1: -25,
  F6: -23,
  "Z+num_26_1": -23,
  F38: 32,
  F16: -20,
  F15: -20,
  F39: 10,
  F10: -1,
  F11: -1,
}

const KEY_LABELS_COMMON: Record<number, string> = {
  [-1]: "大小写 / 分词",
  [-5]: "删除",
  [-20]: "中英切换",
  [-23]: "数字",
  [-25]: "符号",
  [-105]: "重输",
  [-10001]: "逗号",
  [-10002]: "句号",
  10: "回车",
  32: "空格",
}

const KEY_LABELS_9KEY: Record<number, string> = {
  48: "0 / 编辑",
  49: "1 / 标点",
  50: "2 / ABC",
  51: "3 / DEF",
  52: "4 / GHI",
  53: "5 / JKL",
  54: "6 / MNO",
  55: "7 / PQRS",
  56: "8 / TUV",
  57: "9 / WXYZ",
}

const KEY_LABELS_14KEY: Record<number, string> = {
  113: "QW", 101: "ER", 116: "TY", 117: "UI", 111: "OP",
  97: "AS", 100: "DF", 103: "GH", 106: "JK", 108: "L",
  122: "ZX", 99: "CV", 98: "BN", 109: "M",
}

export function splitSsfList(value: string | undefined): string[] {
  return (value ?? "").split(",").map((part) => part.trim()).filter(Boolean)
}

export function ssfBacklightFrames(op: IniDocument, section: string): string[] {
  return splitList(op.get(section, "image_list"))
}

const splitList = splitSsfList

/** Which `key_info_*` table in `op.ini` a layout board belongs to. */
export function ssfBacklightBoardKind(layoutName: string): SsfBacklightBoard | undefined {
  const bare = layoutName.replace(/\.ini$/i, "").split("/").pop()!.toLowerCase().replace(/_(?:split|union)(?:_left)?$/, "")
  if (/^py_14/.test(bare)) return "14key"
  const board = ssfBoard(layoutName)
  if (board === "py9" || board === "en9" || board === "num9" || board === "bh") return "9key"
  if (board === "py26" || board === "en26" || board === "num26") return "26key"
  return undefined
}

/** Maps a layout key (`CENTER` action and optional `SSF_SECTION`) to Sogou's `animation_key_<code>`. */
export function ssfBacklightKeyCode(layoutName: string, action: string, sourceSection?: string): number | undefined {
  const boardKind = ssfBacklightBoardKind(layoutName)
  if (!boardKind) return undefined
  const trimmed = action.trim()
  if (trimmed in SHARED_FUNCTION_CODES) return SHARED_FUNCTION_CODES[trimmed]
  if (boardKind === "9key") {
    const bareSection = sourceSection?.replace(/_(?:Land|Multi)(?=_|$)/g, "")
    if (bareSection && bareSection in NINE_KEY_SECTION_CODES) return NINE_KEY_SECTION_CODES[bareSection]
    const lower = trimmed.toLowerCase()
    if (lower in NINE_KEY_CODES) return NINE_KEY_CODES[lower]
    return undefined
  }
  if (trimmed === "'") return -1
  if (trimmed === "，" || trimmed === ",") return -10001
  if (trimmed === "。" || trimmed === ".") return -10002
  if (/^[a-z]$/i.test(trimmed)) return trimmed.toLowerCase().charCodeAt(0)
  return undefined
}

/** Human-readable Chinese label for a Sogou `animation_key_<code>` entry. */
export function ssfBacklightKeyLabel(keyCode: number, boardKind?: SsfBacklightBoard): string {
  if (keyCode in KEY_LABELS_COMMON) return KEY_LABELS_COMMON[keyCode]
  if (boardKind === "9key" && keyCode in KEY_LABELS_9KEY) return `按键 ${KEY_LABELS_9KEY[keyCode]}`
  if (boardKind === "14key" && keyCode in KEY_LABELS_14KEY) return `按键 ${KEY_LABELS_14KEY[keyCode]}`
  if (keyCode >= 97 && keyCode <= 122) return `按键 ${String.fromCharCode(keyCode).toUpperCase()}`
  if (keyCode >= 48 && keyCode <= 57) return `按键 ${String.fromCharCode(keyCode)}`
  return `按键 ${keyCode}`
}

/** Resolves a frame name in `op.ini`, tolerating missing `.png`/`.webp` extensions like `effects4_28`. */
export function resolveSsfBacklightImagePath(pkg: SsfPackage, theme: SsfTheme, rawName: string): string | undefined {
  const name = rawName.trim()
  if (!name) return undefined
  const candidates = /\.\w+$/.test(name) ? [name] : [name, `${name}.png`, `${name}.webp`]
  for (const candidate of candidates) {
    const found = pkg.path(theme, candidate)
    if (found) return found
  }
  return undefined
}

/** Status folder name (`status1`, `status2`) of a theme, or undefined for single-folder skins. */
export function ssfThemeStatusName(pkg: SsfPackage, theme: SsfTheme): string | undefined {
  const folder = pkg.folder(theme)
  const parts = folder.split("/").filter(Boolean)
  return parts.length >= 2 ? parts[1] : undefined
}

function matchesStatus(itemStatus: string | undefined, statusName: string | undefined, theme: SsfTheme, section: string): boolean {
  if (itemStatus && statusName) return itemStatus.toLowerCase() === statusName.toLowerCase()
  if (itemStatus) return theme === "dark" ? /2|night|dark/i.test(itemStatus) : /1|day|light/i.test(itemStatus)
  return theme === "dark" ? /night|dark/i.test(section) : !/night|dark/i.test(section)
}

export function isNoopBacklightFrames(rawFrames: readonly string[]): boolean {
  return rawFrames.length === 0 || rawFrames.every((name) => /^transparent(?:\.png)?$/i.test(name.trim()))
}

export const DEFAULT_SSF_BACKLIGHT_DELAY = 28

export function readSsfBacklightDelay(op: IniDocument, section: string, fallback = DEFAULT_SSF_BACKLIGHT_DELAY): number {
  const raw = Number(op.get(section, "time_delay")?.trim())
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

export function parseSsfBacklightClip(op: IniDocument, section: string, pkg: SsfPackage, theme: SsfTheme): SsfBacklightClip {
  const timeDelay = readSsfBacklightDelay(op, section, 33)
  const rawFrames = splitList(op.get(section, "image_list"))
  const framePaths = rawFrames.flatMap((name) => {
    const resolved = resolveSsfBacklightImagePath(pkg, theme, name)
    return resolved ? [resolved] : []
  })
  return { section, timeDelay, rawFrames, framePaths, noop: isNoopBacklightFrames(rawFrames) }
}

/** Reads `[KeyBackgroundAnimationInfo]` for `theme` from `op.ini`. */
export function parseSsfBacklight(pkg: SsfPackage, theme: SsfTheme, opDocument?: IniDocument): SsfBacklightThemeConfig | undefined {
  const op = opDocument ?? (pkg?.files?.has("op.ini") ? pkg.ini("op.ini") : undefined)
  if (!op || !op.hasSection("KeyBackgroundAnimationInfo")) return undefined
  const items = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  if (!items.length) return undefined
  const statusName = ssfThemeStatusName(pkg, theme)
  const itemSection = items.find((section) => matchesStatus(op.get(section, "time_status")?.trim(), statusName, theme, section))
    ?? (theme === "dark" ? items[1] : items[0])
    ?? items[0]
  if (!itemSection || !op.hasSection(itemSection)) return undefined

  const clipOrder = splitList(op.get(itemSection, "key_bg_animation_data"))
  const clips = new Map<string, SsfBacklightClip>()
  for (const name of clipOrder) {
    if (op.hasSection(name)) clips.set(name, parseSsfBacklightClip(op, name, pkg, theme))
  }

  const boardSections: Partial<Record<SsfBacklightBoard, string>> = {}
  const keyMaps: Record<SsfBacklightBoard, Map<number, string>> = {
    "9key": new Map(),
    "14key": new Map(),
    "26key": new Map(),
  }
  const boardFields: ReadonlyArray<[SsfBacklightBoard, string]> = [
    ["9key", "key_info_9key"],
    ["14key", "key_info_14key"],
    ["26key", "key_info_26key"],
  ]
  for (const [board, field] of boardFields) {
    const mapSection = op.get(itemSection, field)?.trim()
    if (!mapSection) continue
    boardSections[board] = mapSection
    if (!op.hasSection(mapSection)) continue
    for (const { key, value } of op.entries(mapSection)) {
      const match = key.match(/^animation_key_(-?\d+)$/)
      const clipName = value.trim()
      if (!match || !clipName) continue
      keyMaps[board].set(Number(match[1]), clipName)
      if (!clips.has(clipName) && op.hasSection(clipName)) {
        clips.set(clipName, parseSsfBacklightClip(op, clipName, pkg, theme))
        if (!clipOrder.includes(clipName)) clipOrder.push(clipName)
      }
    }
  }

  return {
    itemSection,
    timeStatus: op.get(itemSection, "time_status")?.trim() || undefined,
    keyboardBg: op.get(itemSection, "keyboard_bg")?.trim() || undefined,
    popAnimItem: op.get(itemSection, "pop_anim_item")?.trim() || undefined,
    clips,
    clipOrder,
    boardSections,
    keyMaps,
  }
}

const OPENING_ITEM = "pop_start_item"
// Sogou reads only pop_start_item; keep the original list available when playback is disabled.
const DISABLED_OPENING_ITEM = "keyskin_disabled_pop_start_item"

function openingItems(op: IniDocument, includeDisabled = false): string[] {
  const active = splitList(op.get("OpInfo", OPENING_ITEM))
  return includeDisabled && !active.length ? splitList(op.get("OpInfo", DISABLED_OPENING_ITEM)) : active
}

export function ssfOpeningEnabled(op: IniDocument): boolean {
  return openingItems(op).length > 0
}

export function setSsfOpeningEnabled(op: IniDocument, enabled: boolean): void {
  if (enabled === ssfOpeningEnabled(op)) return
  const from = enabled ? DISABLED_OPENING_ITEM : OPENING_ITEM
  const to = enabled ? OPENING_ITEM : DISABLED_OPENING_ITEM
  const value = op.get("OpInfo", from)
  if (!value || !splitList(value).length) return
  op.set("OpInfo", to, value)
  while (op.remove("OpInfo", from)) { /* Remove duplicate activation keys as well. */ }
}

function openingSection(pkg: SsfPackage, theme: SsfTheme, op: IniDocument, items: string[], editing: boolean): string | undefined {
  const statusName = ssfThemeStatusName(pkg, theme)
  const matching = items.find((name) => matchesStatus(op.get(name, "time_status")?.trim(), statusName, theme, name))
  const fallback = (theme === "dark" ? items[1] : items[0]) ?? items[0]
  if (matching) return matching
  if (fallback && (!editing || !statusName || !op.get(fallback, "time_status")?.trim())) return fallback
}

export function setSsfOpeningImage(pkg: SsfPackage, theme: SsfTheme, op: IniDocument, picPath: string): void {
  const items = openingItems(op, true)
  let section = openingSection(pkg, theme, op, items, true)
  if (!section) {
    let index = 1
    while (op.hasSection(`StartItem${index}`)) index++
    section = `StartItem${index}`
    if (!op.hasSection("OpInfo")) op.appendSection("OpInfo", [])
    if (!items.length && op.get("OpInfo", "pop_start_times") === undefined) op.set("OpInfo", "pop_start_times", "2")
    op.set("OpInfo", ssfOpeningEnabled(op) ? OPENING_ITEM : DISABLED_OPENING_ITEM, [...items, section].join(","))
  }
  if (!op.hasSection(section)) {
    const status = ssfThemeStatusName(pkg, theme)
    op.appendSection(section, status ? [{ key: "time_status", value: status }] : [])
  }
  op.set(section, "pic_path", picPath)
}

/** The editor also reads disabled references and keeps explicit light/dark assignments separate. */
export function parseSsfOpeningAnimation(pkg: SsfPackage, theme: SsfTheme, opDocument?: IniDocument, forEditing = false): SsfOpeningConfig | undefined {
  const op = opDocument ?? (pkg?.files?.has("op.ini") ? pkg.ini("op.ini") : undefined)
  if (!op || !op.hasSection("OpInfo")) return undefined
  const section = openingSection(pkg, theme, op, openingItems(op, forEditing), forEditing)
  if (!section || !op.hasSection(section)) return undefined
  const picPath = op.get(section, "pic_path")?.trim()
  if (!picPath) return undefined
  const sound = op.get(section, "sound")?.trim() || undefined
  return {
    section,
    picPath,
    resolvedPath: resolveSsfBacklightImagePath(pkg, theme, picPath),
    sound,
    soundPath: sound ? pkg.soundPath(theme, sound) : undefined,
    timeStatus: op.get(section, "time_status")?.trim() || undefined,
  }
}

/** Reads `[PopAnimItem*]` referenced by `KeyBgAnimation*` or matching `theme`. */
export function parseSsfPopAnim(pkg: SsfPackage, theme: SsfTheme, opDocument?: IniDocument): SsfPopAnimConfig | undefined {
  const op = opDocument ?? (pkg.files.has("op.ini") ? pkg.ini("op.ini") : undefined)
  if (!op) return undefined
  const backlight = parseSsfBacklight(pkg, theme, op)
  const statusName = ssfThemeStatusName(pkg, theme)
  const section = backlight?.popAnimItem
    ?? op.sections().find((name) => /^PopAnimItem/i.test(name) && matchesStatus(op.get(name, "time_status")?.trim(), statusName, theme, name))
  if (!section || !op.hasSection(section)) return undefined
  const picPath = op.get(section, "pic_path")?.trim()
  if (!picPath) return undefined
  const loop = Number(op.get(section, "loop_count")?.trim())
  return {
    section,
    picPath,
    resolvedPath: resolveSsfBacklightImagePath(pkg, theme, picPath),
    loopCount: Number.isFinite(loop) ? loop : -1,
    timeStatus: op.get(section, "time_status")?.trim() || undefined,
  }
}

/** Resolves a video file referenced by `op.ini` `[VideoItem*]` (`video_path`). */
export function resolveSsfVideoPath(pkg: SsfPackage, theme: SsfTheme, rawName: string): string | undefined {
  const name = rawName.trim()
  if (!name) return undefined
  const candidates = /\.\w+$/.test(name) ? [name] : [name, `${name}.mp4`, `${name}.webm`]
  for (const candidate of candidates) {
    const found = pkg.path(theme, candidate)
    if (found) return found
    if (pkg.files.has(candidate)) return candidate
    const lower = candidate.toLowerCase()
    for (const file of pkg.files.keys()) {
      if (file.toLowerCase() === lower || file.toLowerCase().endsWith(`/${lower}`)) return file
    }
  }
  return undefined
}

/** Reads `[VideoInfo]` / `[VideoItem*]` dynamic video background matching `theme`. */
export function parseSsfVideoBackground(pkg: SsfPackage, theme: SsfTheme, opDocument?: IniDocument): SsfVideoBgConfig | undefined {
  const op = opDocument ?? (pkg?.files?.has("op.ini") ? pkg.ini("op.ini") : undefined)
  if (!op || !op.hasSection("VideoInfo")) return undefined
  const items = splitList(op.get("VideoInfo", "video_item"))
  if (!items.length) return undefined
  const statusName = ssfThemeStatusName(pkg, theme)
  const section = items.find((name) => matchesStatus(op.get(name, "time_status")?.trim(), statusName, theme, name))
    ?? (theme === "dark" ? items[1] : items[0])
    ?? items[0]
  if (!section || !op.hasSection(section)) return undefined
  const videoPath = op.get(section, "video_path")?.trim()
  if (!videoPath) return undefined
  const keyboardBg = op.get(section, "keyboard_bg")?.trim() || undefined
  return {
    section,
    videoPath,
    resolvedPath: resolveSsfVideoPath(pkg, theme, videoPath),
    keyboardBg,
    keyboardBgPath: keyboardBg ? resolveSsfBacklightImagePath(pkg, theme, keyboardBg) : undefined,
    timeStatus: op.get(section, "time_status")?.trim() || undefined,
  }
}

/** All backlight clip section names defined anywhere in `op.ini` (for inspector classification). */
export function ssfBacklightClipSections(op: IniDocument): Set<string> {
  const clips = new Set<string>()
  const items = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  for (const item of items) {
    for (const clip of splitList(op.get(item, "key_bg_animation_data"))) clips.add(clip)
    for (const field of ["key_info_9key", "key_info_14key", "key_info_26key"]) {
      const mapSection = op.get(item, field)?.trim()
      if (!mapSection) continue
      for (const { key, value } of op.entries(mapSection)) {
        if (/^animation_key_-?\d+$/.test(key) && value.trim()) clips.add(value.trim())
      }
    }
  }
  for (const section of op.sections()) {
    if (op.get(section, "image_list") !== undefined) clips.add(section)
  }
  return clips
}

/** Which board kind a `key_info_*` mapping section in `op.ini` corresponds to. */
export function ssfBacklightMapBoardKind(op: IniDocument, section: string): SsfBacklightBoard | undefined {
  const items = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  for (const item of items) {
    if (op.get(item, "key_info_9key")?.trim() === section) return "9key"
    if (op.get(item, "key_info_14key")?.trim() === section) return "14key"
    if (op.get(item, "key_info_26key")?.trim() === section) return "26key"
  }
  if (/9key/i.test(section)) return "9key"
  if (/14key/i.test(section)) return "14key"
  if (/26key/i.test(section)) return "26key"
  return undefined
}

/** Ensures `[General] theme_bg_type=4`, `[KeyBackgroundAnimationInfo]`, and the theme's `KeyBgAnimation*` section exist. */
export function ensureSsfBacklightItem(op: IniDocument, theme: SsfTheme, statusName?: string, keyboardBg = "bj.png"): string {
  if (!op.hasSection("General")) op.appendSection("General", [{ key: "theme_bg_type", value: "4" }])
  else if (!op.get("General", "theme_bg_type")?.trim()) op.set("General", "theme_bg_type", "4")

  const existing = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  const matched = existing.find((section) => matchesStatus(op.get(section, "time_status")?.trim(), statusName, theme, section))
  if (matched && op.hasSection(matched)) return matched

  const itemSection = theme === "dark" ? "KeyBgAnimationNight" : "KeyBgAnimationDay"
  const nextItems = [...new Set([...existing, itemSection])]
  if (!op.hasSection("KeyBackgroundAnimationInfo")) {
    op.appendSection("KeyBackgroundAnimationInfo", [{ key: "key_bg_animation_item", value: nextItems.join(",") }])
  } else {
    op.set("KeyBackgroundAnimationInfo", "key_bg_animation_item", nextItems.join(","))
  }
  if (!op.hasSection(itemSection)) {
    const entries: Array<{ key: string; value: string }> = [
      { key: "key_bg_animation_data", value: "" },
      { key: "keyboard_bg", value: keyboardBg },
    ]
    if (statusName) entries.push({ key: "time_status", value: statusName })
    op.appendSection(itemSection, entries)
  }
  return itemSection
}

function boardField(board: SsfBacklightBoard): string {
  return board === "9key" ? "key_info_9key" : board === "14key" ? "key_info_14key" : "key_info_26key"
}

function defaultMapSection(theme: SsfTheme, board: SsfBacklightBoard): string {
  const prefix = theme === "dark" ? "Night" : "Day"
  const kind = board === "9key" ? "9Key" : board === "14key" ? "14Key" : "26Key"
  return `${prefix}${kind}BgAnimationInfo`
}

/** Binds or clears (`""`) a key's backlight animation in `op.ini`. */
export function setSsfKeyBacklight(
  op: IniDocument,
  theme: SsfTheme,
  board: SsfBacklightBoard,
  keyCode: number,
  clipSection: string,
  statusName?: string,
  keyboardBg = "bj.png",
): void {
  const trimmed = clipSection.trim()
  const keyName = `animation_key_${keyCode}`
  if (!trimmed) {
    const items = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
    const item = items.find((section) => matchesStatus(op.get(section, "time_status")?.trim(), statusName, theme, section))
    const mapSection = item && op.get(item, boardField(board))?.trim()
    if (mapSection && op.hasSection(mapSection)) op.remove(mapSection, keyName)
    return
  }
  const item = ensureSsfBacklightItem(op, theme, statusName, keyboardBg)
  const field = boardField(board)
  let mapSection = op.get(item, field)?.trim()
  if (!mapSection) {
    mapSection = defaultMapSection(theme, board)
    op.set(item, field, mapSection)
  }
  if (!op.hasSection(mapSection)) op.appendSection(mapSection, [{ key: keyName, value: trimmed }])
  else op.set(mapSection, keyName, trimmed)
}

/** Creates a new backlight clip section in `op.ini` and registers it in `key_bg_animation_data`. */
export function createSsfBacklightClip(
  op: IniDocument,
  theme: SsfTheme,
  options: { statusName?: string; baseName?: string; timeDelay?: number; frames?: string[]; keyboardBg?: string } = {},
): string {
  const item = ensureSsfBacklightItem(op, theme, options.statusName, options.keyboardBg)
  const base = options.baseName ?? (theme === "dark" ? "NightKeyBgAnimation" : "DayKeyBgAnimation")
  let index = 1
  while (op.hasSection(`${base}${index}`)) index++
  const section = `${base}${index}`
  op.appendSection(section, [
    { key: "time_delay", value: String(Math.max(1, Math.round(options.timeDelay ?? DEFAULT_SSF_BACKLIGHT_DELAY))) },
    { key: "image_list", value: (options.frames ?? []).join(",") },
  ])
  const list = splitList(op.get(item, "key_bg_animation_data"))
  if (!list.includes(section)) op.set(item, "key_bg_animation_data", [...list, section].join(","))
  return section
}

/** Duplicates an existing backlight clip in `op.ini` and registers the copy. */
export function duplicateSsfBacklightClip(op: IniDocument, theme: SsfTheme, sourceSection: string, statusName?: string): string {
  const delay = readSsfBacklightDelay(op, sourceSection)
  const frames = splitList(op.get(sourceSection, "image_list"))
  const base = sourceSection.replace(/\d+$/, "") || (theme === "dark" ? "NightKeyBgAnimation" : "DayKeyBgAnimation")
  return createSsfBacklightClip(op, theme, { statusName, baseName: base, timeDelay: delay, frames })
}

/** Deletes a backlight clip section and cleans up references in `key_bg_animation_data` and `key_info_*`. */
export function deleteSsfBacklightClip(op: IniDocument, clipSection: string): void {
  const items = splitList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  for (const item of items) {
    const list = splitList(op.get(item, "key_bg_animation_data"))
    if (list.includes(clipSection)) {
      op.set(item, "key_bg_animation_data", list.filter((name) => name !== clipSection).join(","))
    }
    for (const field of ["key_info_9key", "key_info_14key", "key_info_26key"]) {
      const mapSection = op.get(item, field)?.trim()
      if (!mapSection || !op.hasSection(mapSection)) continue
      for (const { key, value } of op.entries(mapSection)) {
        if (value.trim() === clipSection) op.remove(mapSection, key)
      }
    }
  }
  op.removeSections([clipSection])
}

/** Updates a clip's `image_list` preserving natural order. */
export function setSsfBacklightClipFrames(op: IniDocument, clipSection: string, frames: readonly string[]): void {
  if (!op.hasSection(clipSection)) op.appendSection(clipSection, [{ key: "time_delay", value: String(DEFAULT_SSF_BACKLIGHT_DELAY) }, { key: "image_list", value: frames.join(",") }])
  else op.set(clipSection, "image_list", frames.join(","))
}

/** Updates a clip's `time_delay` (ms per frame). */
export function setSsfBacklightClipDelay(op: IniDocument, clipSection: string, timeDelay: number): void {
  const value = String(Math.max(1, Math.round(timeDelay)))
  if (!op.hasSection(clipSection)) op.appendSection(clipSection, [{ key: "time_delay", value }, { key: "image_list", value: "" }])
  else op.set(clipSection, "time_delay", value)
}

/** Natural filename sorter so `effects3_2.png` sorts before `effects3_10.png`. */
export function compareFrameNames(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" })
}
