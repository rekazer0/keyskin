import type { AiSkinImageDraft } from "./ai-skin-images.ts"
import { IniDocument, normalizeKeySections } from "./ini.ts"

const utf8Encoder = new TextEncoder()
const MAX_INFO_LINE_BYTES = 127

function parseRect(value: string | undefined): [number, number, number, number] | undefined {
  const parts = value?.split(",").map((part) => Number(part.trim()))
  return parts?.length === 4 && parts.every(Number.isInteger) ? parts as [number, number, number, number] : undefined
}

function validateInfoTxtLine(path: string, key: string, value: string): void {
  if (!/(?:^|\/)Info\.txt$/i.test(path)) return
  const bytes = utf8Encoder.encode(`${key}=${value}`).byteLength
  if (bytes > MAX_INFO_LINE_BYTES) {
    throw new Error(
      `Info.txt 单行 "${key}=..." 占 ${bytes} 字节，超过百度安卓上限 ${MAX_INFO_LINE_BYTES} 字节（会导致 SkinSysIO.readInfo 溢出并提示不兼容），请精简内容`,
    )
  }
}

function validateTilDocument(path: string, document: IniDocument): void {
  if (!/\.til$/i.test(path)) return
  const isToolbarAtlas = /\/logo\/pop_menu_icons\.til$/i.test(path)
  let maxIndex = 0
  for (const section of document.sections()) {
    const match = /^IMG(\d+)$/i.exec(section)
    if (!match) continue
    const index = Number(match[1])
    if (index > maxIndex) maxIndex = index
    const rawSource = document.get(section, "SOURCE_RECT")
    const source = parseRect(rawSource)
    if (!source || source[0] < 0 || source[1] < 0 || source[2] <= 0 || source[3] <= 0) {
      throw new Error(`${path} [${section}] 的 SOURCE_RECT 无效（须为 x,y,w,h 整数且 w,h > 0）：${rawSource ?? "缺失"}`)
    }
    const rawInner = document.get(section, "INNER_RECT")
    if (rawInner !== undefined) {
      const inner = parseRect(rawInner)
      if (!inner || inner[2] <= 0 || inner[3] <= 0
        || inner[0] < source[0] || inner[1] < source[1]
        || inner[0] + inner[2] > source[0] + source[2]
        || inner[1] + inner[3] > source[1] + source[3]) {
        throw new Error(
          `${path} [${section}] 的 INNER_RECT (${rawInner}) 越出 SOURCE_RECT (${rawSource})；百度 .til 的 INNER_RECT 必须使用整张 PNG 图集的绝对坐标，而非相对切片坐标`,
        )
      }
    }
  }
  if (!maxIndex) return
  const tileNum = Number(document.get("GLOBAL", "TILE_NUM"))
  const required = isToolbarAtlas ? maxIndex + 1 : maxIndex
  if (!Number.isInteger(tileNum) || tileNum < required) {
    throw new Error(
      isToolbarAtlas
        ? `${path} 的 [GLOBAL] TILE_NUM (${document.get("GLOBAL", "TILE_NUM") ?? "缺失"}) 必须严格大于最大切片编号 IMG${maxIndex}（至少为 ${required}），否则百度安卓 LogoIconSource 会忽略该图标`
        : `${path} 的 [GLOBAL] TILE_NUM (${document.get("GLOBAL", "TILE_NUM") ?? "缺失"}) 必须 ≥ 最大切片编号 IMG${maxIndex}`,
    )
  }
}

type AiSkinFileSyntax = "ini" | "json"

export type AiSkinEditableFile = {
  path: string
  syntax: AiSkinFileSyntax
  text: string
}

type AiSkinWorkspaceLimits = {
  maxChangedFiles: number
  maxReadChars: number
  maxTotalChars: number
}

type AiSkinTextDraft = AiSkinEditableFile & { before: string; after: string; created?: boolean }
export type AiSkinSoundDraft = { path: string; syntax: "sound"; before?: Uint8Array; after: Uint8Array; created?: boolean }

export type AiSkinDraftChange = AiSkinTextDraft | AiSkinImageDraft | AiSkinSoundDraft

const defaultLimits: AiSkinWorkspaceLimits = {
  maxChangedFiles: 24,
  maxReadChars: 16_000,
  maxTotalChars: 10_000_000,
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && value! > 0 ? value! : fallback
}

function singleLine(label: string, value: string, max = 16_384): void {
  if (!value || /[\r\n]/.test(value)) throw new Error(`${label}必须是非空单行文本`)
  if (value.length > max) throw new Error(`${label}过长`)
}

// Walks "/"-separated keys to the container holding the last one; "" addresses the root.
function jsonSlot(root: unknown, pointer: string): { parent: unknown; key?: string } | undefined {
  const keys = pointer.split("/").filter(Boolean)
  let parent = root
  for (const key of keys.slice(0, -1)) {
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) return
    parent = (parent as Record<string, unknown>)[key]
  }
  if (!keys.length) return { parent: root }
  return parent && typeof parent === "object" ? { parent, key: keys[keys.length - 1] } : undefined
}

export class AiSkinWorkspace {
  private readonly files = new Map<string, AiSkinEditableFile>()
  private readonly original = new Map<string, string>()
  private readonly createdPaths = new Set<string>()
  private readonly readPaths = new Set<string>()
  private readonly limits: AiSkinWorkspaceLimits
  private readonly iniPolicy: "first" | "last" | "bds"

  constructor(files: readonly AiSkinEditableFile[], limits: Partial<AiSkinWorkspaceLimits> = {}, iniPolicy: "first" | "last" | "bds" = "first") {
    this.iniPolicy = iniPolicy
    this.limits = {
      maxChangedFiles: positiveInteger(limits.maxChangedFiles, defaultLimits.maxChangedFiles),
      maxReadChars: positiveInteger(limits.maxReadChars, defaultLimits.maxReadChars),
      maxTotalChars: positiveInteger(limits.maxTotalChars, defaultLimits.maxTotalChars),
    }
    let total = 0
    for (const file of files) {
      const segments = file.path.split(/[\\/]/)
      if (!file.path || file.path.startsWith("/") || segments.includes("..") || this.files.has(file.path)) {
        throw new Error(`AI 可编辑文件路径无效或重复：${file.path}`)
      }
      total += file.text.length
      if (total > this.limits.maxTotalChars) throw new Error("AI 可编辑项目超过文本大小上限")
      const entry = { ...file }
      this.files.set(file.path, entry)
      this.original.set(file.path, file.text)
    }
  }

  listFiles(prefix = ""): Array<{ path: string; syntax: AiSkinFileSyntax; chars: number }> {
    if (prefix.includes("..") || prefix.startsWith("/")) throw new Error("不允许访问项目外路径")
    return [...this.files.values()]
      .filter((file) => file.path.startsWith(prefix))
      .sort((left, right) => left.path.localeCompare(right.path))
      .map((file) => ({ path: file.path, syntax: file.syntax, chars: file.text.length }))
  }

  readFile(path: string, offset = 0, limit = this.limits.maxReadChars): { text: string; truncated: boolean; totalChars: number } {
    const file = this.requireFile(path)
    this.readPaths.add(path)
    const start = Number.isInteger(offset) ? Math.max(0, offset) : 0
    const requested = Number.isInteger(limit) ? Math.max(1, limit) : this.limits.maxReadChars
    const length = Math.min(requested, this.limits.maxReadChars)
    const text = file.text.slice(start, start + length)
    return { text, truncated: start + text.length < file.text.length, totalChars: file.text.length }
  }

  listIniSections(path: string, prefix = ""): { sections: string[]; total: number; truncated: boolean } {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能读取 INI 配置")
    const document = IniDocument.parse(file.text, this.iniPolicy)
    const upper = prefix.trim().toUpperCase()
    const matched = document.sections().filter((name) => !upper || name.toUpperCase().startsWith(upper))
    const limit = 200
    return { sections: matched.slice(0, limit), total: matched.length, truncated: matched.length > limit }
  }

  readIniSections(path: string, sections: readonly string[]): { sections: Record<string, Record<string, string>>; missing: string[] } {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能读取 INI 配置")
    const document = IniDocument.parse(file.text, this.iniPolicy)
    const existing = new Set(document.sections())
    const result: Record<string, Record<string, string>> = {}
    const missing: string[] = []
    for (const section of new Set(sections)) {
      if (!existing.has(section)) {
        missing.push(section)
        continue
      }
      result[section] = Object.fromEntries(document.entries(section).map((entry) => [entry.key, entry.value]))
    }
    this.readPaths.add(path)
    return { sections: result, missing }
  }

  setIniValue(path: string, section: string, key: string, value: string): "created" | "updated" | "unchanged" {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能修改 INI 配置")
    this.requireRead(path)
    if (/\r|\n|\[|\]/.test(section)) throw new Error("配置节名称无效")
    singleLine("配置键", key, 512)
    singleLine("配置值", value)
    validateInfoTxtLine(path, key, value)
    const document = IniDocument.parse(file.text, this.iniPolicy)
    if (section && !document.sections().includes(section)) throw new Error(`配置节不存在：${section}`)
    const created = document.get(section, key) === undefined
    if (!document.set(section, key, value)) return "unchanged"
    validateTilDocument(path, document)
    this.applyMutation(file, document.toString())
    return created ? "created" : "updated"
  }

  setIniValues(
    path: string,
    changes: readonly { section: string; key: string; value: string }[],
  ): { created: number; updated: number; unchanged: number } {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能修改 INI 配置")
    this.requireRead(path)
    const document = IniDocument.parse(file.text, this.iniPolicy)
    const existing = new Set(document.sections())
    let created = 0
    let updated = 0
    let unchanged = 0
    for (const { section, key, value } of changes) {
      if (/\r|\n|\[|\]/.test(section)) throw new Error("配置节名称无效")
      singleLine("配置键", key, 512)
      singleLine("配置值", value)
      validateInfoTxtLine(path, key, value)
      if (section && !existing.has(section)) throw new Error(`配置节不存在：${section}`)
      const isNew = document.get(section, key) === undefined
      if (!document.set(section, key, value)) unchanged += 1
      else if (isNew) created += 1
      else updated += 1
    }
    if (created || updated) {
      validateTilDocument(path, document)
      this.applyMutation(file, document.toString())
    }
    return { created, updated, unchanged }
  }

  removeIniValue(path: string, section: string, key: string): boolean {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能修改 INI 配置")
    this.requireRead(path)
    singleLine("配置键", key, 512)
    const document = IniDocument.parse(file.text, this.iniPolicy)
    if (!document.remove(section, key)) return false
    this.applyMutation(file, document.toString())
    return true
  }

  addIniSection(path: string, section: string, entries: readonly { key: string; value: string }[]): string {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能修改 INI 配置")
    this.requireRead(path)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(section)) throw new Error("配置节名称无效")
    for (const entry of entries) {
      singleLine("配置键", entry.key, 512)
      singleLine("配置值", entry.value)
    }
    const document = IniDocument.parse(file.text, this.iniPolicy)
    if (document.sections().includes(section)) throw new Error(`配置节已存在：${section}`)
    document.appendSection(section, entries)
    const renamed = normalizeKeySections(document)
    const style = Number(section.match(/^STYLE(\d+)$/)?.[1])
    const styleCount = Number(document.get("GLOBAL", "STYLE_NUM"))
    if (style > 0 && (Number.isNaN(styleCount) || style > styleCount)) document.set("GLOBAL", "STYLE_NUM", String(style))
    const anim = Number(section.match(/^ANIM(\d+)$/)?.[1])
    const animCount = Number(document.get("GLOBAL", "ANIM_NUM"))
    if (anim > 0 && (Number.isNaN(animCount) || anim > animCount)) document.set("GLOBAL", "ANIM_NUM", String(anim))
    const img = Number(section.match(/^IMG(\d+)$/i)?.[1])
    if (img > 0 && /\.til$/i.test(path)) {
      const required = /\/logo\/pop_menu_icons\.til$/i.test(path) ? img + 1 : img
      const tileCount = Number(document.get("GLOBAL", "TILE_NUM"))
      if (Number.isNaN(tileCount) || required > tileCount) document.set("GLOBAL", "TILE_NUM", String(required))
    }
    validateTilDocument(path, document)
    this.applyMutation(file, document.toString())
    return renamed.get(section) ?? section
  }

  /** Creates a new INI/TIL file inside the workspace (e.g. anim.ini, logo.ini, or particle .til). */
  createFile(path: string, syntax: AiSkinFileSyntax, text: string): void {
    const clean = path.trim()
    const segments = clean.split(/[\\/]/)
    if (!clean || clean.startsWith("/") || clean.includes("\\") || segments.includes("..") || segments.includes(".")) {
      throw new Error(`新建文件路径无效：${path}`)
    }
    if (syntax !== "ini" || !/\.(?:ini|til)$/i.test(clean)) {
      throw new Error("目前只允许新建 .ini 或 .til 配置文件（例如 anim.ini、logo.ini 或切片 .til）")
    }
    if (this.files.has(clean)) throw new Error(`文件已存在：${clean}`)
    if (/\.til$/i.test(clean)) validateTilDocument(clean, IniDocument.parse(text, this.iniPolicy))
    const changed = new Set(this.changes().map((change) => change.path))
    changed.add(clean)
    if (changed.size > this.limits.maxChangedFiles) throw new Error("已达到本轮可修改文件数量上限")
    const total = [...this.files.values()].reduce((sum, entry) => sum + entry.text.length, 0) + text.length
    if (total > this.limits.maxTotalChars) throw new Error("修改后的项目超过文本大小上限")
    this.files.set(clean, { path: clean, syntax, text })
    this.original.set(clean, "")
    this.createdPaths.add(clean)
    this.readPaths.add(clean)
  }

  removeIniSections(path: string, sections: readonly string[]): Record<string, string> {
    const file = this.requireFile(path)
    if (file.syntax !== "ini") throw new Error("该工具只能修改 INI 配置")
    this.requireRead(path)
    const document = IniDocument.parse(file.text, this.iniPolicy)
    const missing = sections.filter((section) => !document.sections().includes(section))
    if (missing.length) throw new Error(`配置节不存在：${missing.join("、")}`)
    document.removeSections(sections)
    const renamed = normalizeKeySections(document)
    this.applyMutation(file, document.toString())
    return Object.fromEntries(renamed)
  }

  replaceText(path: string, oldText: string, newText: string, expectedOccurrences = 1): number {
    const file = this.requireFile(path)
    this.requireRead(path)
    if (!oldText) throw new Error("待替换文本不能为空")
    if (oldText.length > 50_000 || newText.length > 50_000) throw new Error("单次替换文本过长")
    if (!Number.isInteger(expectedOccurrences) || expectedOccurrences < 1 || expectedOccurrences > 20) {
      throw new Error("替换次数必须在 1 到 20 之间")
    }
    const occurrences = file.text.split(oldText).length - 1
    if (occurrences !== expectedOccurrences) {
      throw new Error(`待替换文本应出现 ${expectedOccurrences} 次，实际出现 ${occurrences} 次`)
    }
    const next = file.text.split(oldText).join(newText)
    if (file.syntax === "json") {
      try {
        const parsed: unknown = JSON.parse(next)
        if (!parsed || typeof parsed !== "object") throw new Error("not object")
      } catch {
        throw new Error("替换后的 JSON 配置无效")
      }
    }
    this.applyMutation(file, next)
    return occurrences
  }

  /** Lists keys (for objects) or length/sample indices (for arrays) at a JSON path without dumping huge subtrees. */
  listJsonKeys(path: string, pointer = ""): { type: string; keys?: string[]; length?: number; total: number; truncated: boolean } {
    const root = this.jsonRoot(path)
    const found = jsonSlot(root, pointer)
    if (!found || (found.key !== undefined && !Object.hasOwn(found.parent as object, found.key))) {
      throw new Error(`JSON 路径不存在：${pointer}`)
    }
    const target = found.key === undefined ? root : (found.parent as Record<string, unknown>)[found.key]
    if (Array.isArray(target)) {
      return { type: "array", length: target.length, total: target.length, truncated: false }
    }
    if (target && typeof target === "object") {
      const allKeys = Object.keys(target as Record<string, unknown>)
      const limit = 200
      return { type: "object", keys: allKeys.slice(0, limit), total: allKeys.length, truncated: allKeys.length > limit }
    }
    return { type: target === null ? "null" : typeof target, total: 0, truncated: false }
  }

  /** Reads values inside a JSON file by "/"-separated paths such as "keys/3/rect" or "ss_1/118". */
  readJsonPaths(path: string, pointers: readonly string[]): { values: Record<string, unknown>; missing: string[] } {
    const root = this.jsonRoot(path)
    const values: Record<string, unknown> = {}
    const missing: string[] = []
    for (const pointer of new Set(pointers)) {
      const found = jsonSlot(root, pointer)
      if (found && (found.key === undefined || Object.hasOwn(found.parent as object, found.key))) {
        values[pointer] = found.key === undefined ? root : (found.parent as Record<string, unknown>)[found.key]
      } else missing.push(pointer)
    }
    this.readPaths.add(path)
    return { values, missing }
  }

  /** Replaces one existing object member or array element, or adds a member to an existing object. */
  setJsonValue(path: string, pointer: string, valueJson: string): "created" | "updated" | "unchanged" {
    const { created, updated } = this.setJsonValues(path, [{ pointer, valueJson }])
    return created ? "created" : updated ? "updated" : "unchanged"
  }

  /** Applies multiple JSON path writes in one parse/serialize pass. */
  setJsonValues(
    path: string,
    changes: readonly { pointer: string; valueJson: string }[],
  ): { created: number; updated: number; unchanged: number } {
    const file = this.requireFile(path)
    this.requireRead(path)
    const root = this.jsonRoot(path)
    let created = 0
    let updated = 0
    let unchanged = 0
    for (const { pointer, valueJson } of changes) {
      const found = jsonSlot(root, pointer)
      if (!found || found.key === undefined) throw new Error(`JSON 路径无效：${pointer}`)
      const parent = found.parent as Record<string, unknown>
      if (Array.isArray(parent) && !Object.hasOwn(parent, found.key)) throw new Error(`数组下标不存在：${pointer}`)
      let value: unknown
      try {
        value = JSON.parse(valueJson)
      } catch {
        throw new Error("valueJson 不是有效 JSON")
      }
      const isNew = !Object.hasOwn(parent, found.key)
      const previous = isNew ? undefined : JSON.stringify(parent[found.key])
      parent[found.key] = value
      if (!isNew && previous === JSON.stringify(value)) unchanged += 1
      else if (isNew) created += 1
      else updated += 1
    }
    if (created || updated) this.applyMutation(file, JSON.stringify(root, null, 2))
    return { created, updated, unchanged }
  }

  changes(): AiSkinTextDraft[] {
    return [...this.files.values()].flatMap((file) => {
      if (this.createdPaths.has(file.path)) return [{ ...file, before: "", after: file.text, created: true }]
      const before = this.original.get(file.path)!
      return before === file.text ? [] : [{ ...file, before, after: file.text }]
    })
  }

  private jsonRoot(path: string): unknown {
    const file = this.requireFile(path)
    if (file.syntax !== "json") throw new Error("该工具只能用于 JSON 配置")
    return JSON.parse(file.text)
  }

  private requireFile(path: string): AiSkinEditableFile {
    const file = this.files.get(path)
    if (!file) throw new Error(`不允许访问未授权项目文件：${path}`)
    return file
  }

  private requireRead(path: string): void {
    if (!this.readPaths.has(path)) throw new Error(`修改前必须先读取文件：${path}`)
  }

  private applyMutation(file: AiSkinEditableFile, next: string): void {
    if (next === file.text) return
    const changed = new Set(this.changes().map((change) => change.path))
    if (next === this.original.get(file.path)) changed.delete(file.path)
    else changed.add(file.path)
    if (changed.size > this.limits.maxChangedFiles) throw new Error("已达到本轮可修改文件数量上限")
    const total = [...this.files.values()].reduce(
      (sum, entry) => sum + (entry === file ? next.length : entry.text.length),
      0,
    )
    if (total > this.limits.maxTotalChars) throw new Error("修改后的项目超过文本大小上限")
    file.text = next
  }
}
