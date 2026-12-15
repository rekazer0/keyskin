type IniEntry = {
  section: string
  key: string
  value: string
}

type Line = {
  raw: string
  ending: string
  section?: string
  key?: string
  prefix?: string
  value?: string
}

type SectionBlock = {
  name: string
  lines: Line[]
}

type DuplicatePolicy = "first" | "last" | "bds"

// BDS 允许分段补写样式、布局等字段，但同编号动画可改换类型，旧段的 BUILD_LIST 等不能继承。
function replacesSection(policy: DuplicatePolicy, section: string): boolean {
  return policy === "bds" && /^ANIM\d+$/i.test(section)
}

type EntryIndex = Map<string, Map<string, Line>>

type ParsedTemplate = {
  blocks: SectionBlock[]
  defaultEnding: string
  sectionList: string[]
  sectionSet: Set<string>
  indexes?: Partial<Record<DuplicatePolicy, EntryIndex>>
  sectionLines?: Map<string, Line[]>
}

const WS_CHAR = /^\s$/

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 11 || code === 12 || code === 160 || code === 0xfeff
}

function skipWs(text: string, start: number): number {
  const len = text.length
  let i = start
  while (i < len) {
    const c = text.charCodeAt(i)
    if (isWhitespaceCode(c) || (c > 127 && WS_CHAR.test(text[i]))) i++
    else break
  }
  return i
}

function parseTemplate(source: string): ParsedTemplate {
  const preamble: SectionBlock = { name: "", lines: [] }
  const blocks: SectionBlock[] = [preamble]
  let currentBlock = preamble
  let section = ""
  let defaultEnding = ""
  const sectionList: string[] = []
  const sectionSet = new Set<string>()

  const len = source.length
  let pos = 0
  while (pos < len) {
    // Scan to next CR or LF without regex allocations.
    let end = pos
    while (end < len) {
      const c = source.charCodeAt(end)
      if (c === 10 || c === 13) break
      end++
    }
    let ending = ""
    let nextPos = end
    if (end < len) {
      const c = source.charCodeAt(end)
      if (c === 13) {
        if (end + 1 < len && source.charCodeAt(end + 1) === 10) {
          ending = "\r\n"
          nextPos = end + 2
        } else {
          ending = "\r"
          nextPos = end + 1
        }
      } else {
        ending = "\n"
        nextPos = end + 1
      }
      if (!defaultEnding) defaultEnding = ending
    }
    const raw = source.slice(pos, nextPos)
    const content = end === nextPos ? raw : source.slice(pos, end)
    pos = nextPos

    const first = skipWs(content, 0)
    if (first < content.length) {
      const ch = content.charCodeAt(first)
      if (ch === 91) { // '['
        const close = content.indexOf("]", first + 1)
        if (close > first + 1) {
          section = content.slice(first + 1, close)
          const line: Line = { raw, ending, section }
          currentBlock = { name: section, lines: [line] }
          blocks.push(currentBlock)
          if (!sectionSet.has(section)) {
            sectionSet.add(section)
            sectionList.push(section)
          }
          continue
        }
      } else if (ch !== 59 && ch !== 35) { // not ';' or '#'
        const eq = content.indexOf("=", first)
        if (eq > 0) {
          const key = content.slice(first, eq).trim()
          const valStart = skipWs(content, eq + 1)
          currentBlock.lines.push({
            raw,
            ending,
            section,
            key,
            prefix: content.slice(0, valStart),
            value: content.slice(valStart),
          })
          continue
        }
      }
    }
    currentBlock.lines.push({ raw, ending })
  }

  return {
    blocks,
    defaultEnding: defaultEnding || "\n",
    sectionList,
    sectionSet,
  }
}

// 同一文本在一次交互中会被反复解析；缓存解析结果并采用写时复制（CoW），
// 只读解析零拷贝且复用索引，首次修改时再克隆，保证各文档互不影响。
const parseCache = new Map<string, ParsedTemplate>()
const PARSE_CACHE_LIMIT = 64

function sectionIndex(index: EntryIndex, section: string): Map<string, Line> {
  let keys = index.get(section)
  if (!keys) {
    keys = new Map()
    index.set(section, keys)
  }
  return keys
}

function buildIndex(blocks: SectionBlock[], duplicateKeys: DuplicatePolicy): EntryIndex {
  const index: EntryIndex = new Map()
  for (let b = 0; b < blocks.length; b++) {
    const { name, lines } = blocks[b]
    const keys = sectionIndex(index, name)
    if (keys.size && replacesSection(duplicateKeys, name)) keys.clear()
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.key === undefined) continue
      if (duplicateKeys !== "first" || !keys.has(line.key)) keys.set(line.key, line)
    }
  }
  return index
}

function removeKeyLines(lines: Line[], key: string): void {
  let write = 0
  for (const line of lines) {
    if (line.key !== key) lines[write++] = line
  }
  lines.length = write
}

function buildSectionLines(blocks: SectionBlock[]): Map<string, Line[]> {
  const map = new Map<string, Line[]>()
  for (let b = 0; b < blocks.length; b++) {
    const lines = blocks[b].lines
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.key === undefined || line.section === undefined) continue
      const list = map.get(line.section)
      if (list) list.push(line)
      else map.set(line.section, [line])
    }
  }
  return map
}

function assertValidIniValue(value: string): void {
  if (value.includes("\n") || value.includes("\r")) {
    throw new RangeError("INI value must not contain CR or LF")
  }
}

function assertValidIniKey(key: string): void {
  const trimmed = key.trim()
  if (
    !trimmed ||
    trimmed !== key ||
    key.includes("=") ||
    key.includes("\n") ||
    key.includes("\r") ||
    key.charCodeAt(0) === 91 ||
    key.charCodeAt(0) === 59 ||
    key.charCodeAt(0) === 35
  ) {
    throw new RangeError(`Invalid INI key: ${JSON.stringify(key)}`)
  }
}

function assertValidIniSection(section: string): void {
  if (!section || section.includes("]") || section.includes("\n") || section.includes("\r")) {
    throw new RangeError(`Invalid INI section: ${JSON.stringify(section)}`)
  }
}

/** 前景、位置和动效按图层一一对应，空位不能挤掉后面的索引。 */
export function layerSlots(value: string | undefined): string[] {
  return value?.trim() ? value.split(",").map(token => token.trim() || "0") : []
}

export class IniDocument {
  private blocks: SectionBlock[]
  private template?: ParsedTemplate
  private shared: boolean
  private defaultEnding?: string
  // get/set 每次交互调用数千次，按 段+键 建索引代替线性查找；增删改时原地增量维护。
  private index?: EntryIndex
  // 样式库对每个段调用 entries(section)，按段分组索引行。
  private sectionLines?: Map<string, Line[]>
  private sectionBlocks?: Map<string, SectionBlock[]>
  private sectionList?: string[]
  // 检查器每次重建都要判断几百次“这个段在不在”（style-properties.ts）；按段建一次集合。
  private sectionSetCache?: Set<string>
  // 结构版本号，供 tiles.ts 等缓存段名映射时做 O(1) 失效检测。
  private _sectionVersion = 0

  private readonly duplicateKeys: DuplicatePolicy

  private constructor(template: ParsedTemplate, duplicateKeys: DuplicatePolicy) {
    this.blocks = template.blocks
    this.template = template
    this.shared = true
    this.defaultEnding = template.defaultEnding
    this.sectionList = template.sectionList
    this.sectionSetCache = template.sectionSet
    this.duplicateKeys = duplicateKeys
  }

  /** 供依赖段列表顺序的外部只读缓存判断段结构是否发生过变化。 */
  get sectionVersion(): number {
    return this._sectionVersion
  }

  private detach(): void {
    if (!this.shared) return
    const nextBlocks = new Array<SectionBlock>(this.blocks.length)
    for (let b = 0; b < this.blocks.length; b++) {
      const src = this.blocks[b]
      const srcLines = src.lines
      const dstLines = new Array<Line>(srcLines.length)
      for (let i = 0; i < srcLines.length; i++) dstLines[i] = { ...srcLines[i] }
      nextBlocks[b] = { name: src.name, lines: dstLines }
    }
    this.blocks = nextBlocks
    this.template = undefined
    this.shared = false
    this.index = undefined
    this.sectionLines = undefined
    this.sectionBlocks = undefined
    this.sectionList = this.sectionList ? [...this.sectionList] : undefined
    this.sectionSetCache = this.sectionSetCache ? new Set(this.sectionSetCache) : undefined
  }

  private invalidate(): void {
    this.index = undefined
    this.sectionLines = undefined
    this.sectionBlocks = undefined
    this.sectionList = undefined
    this.sectionSetCache = undefined
    this.defaultEnding = undefined
    this._sectionVersion++
  }

  private getEnding(): string {
    if (this.defaultEnding !== undefined) return this.defaultEnding
    for (let b = 0; b < this.blocks.length; b++) {
      const lines = this.blocks[b].lines
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].ending) {
          this.defaultEnding = lines[i].ending
          return this.defaultEnding
        }
      }
    }
    this.defaultEnding = "\n"
    return "\n"
  }

  private getSectionBlocks(): Map<string, SectionBlock[]> {
    if (!this.sectionBlocks) {
      const map = new Map<string, SectionBlock[]>()
      for (let b = 0; b < this.blocks.length; b++) {
        const block = this.blocks[b]
        const list = map.get(block.name)
        if (list) list.push(block)
        else map.set(block.name, [block])
      }
      this.sectionBlocks = map
    }
    return this.sectionBlocks
  }

  private lookup(section: string, key: string): Line | undefined {
    if (!this.index) {
      if (this.shared && this.template) {
        const indexes = this.template.indexes ??= {}
        this.index = indexes[this.duplicateKeys] ??= buildIndex(this.blocks, this.duplicateKeys)
      } else {
        this.index = buildIndex(this.blocks, this.duplicateKeys)
      }
    }
    return this.index.get(section)?.get(key)
  }

  static parse(source: string, duplicateKeys: DuplicatePolicy = "first"): IniDocument {
    let cached = parseCache.get(source)
    if (!cached) {
      cached = parseTemplate(source)
      if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.delete(parseCache.keys().next().value!)
      parseCache.set(source, cached)
    }
    return new IniDocument(cached, duplicateKeys)
  }

  /** 复制或重新载入源码时沿用原文档的重复定义规则。 */
  reparse(source = this.toString()): IniDocument {
    return IniDocument.parse(source, this.duplicateKeys)
  }

  get(section: string, key: string): string | undefined {
    return this.lookup(section, key)?.value
  }

  set(section: string, key: string, value: string): boolean {
    assertValidIniKey(key)
    assertValidIniValue(value)
    // 等号后的前导空白是排版前缀，和 parseTemplate 的读取规则一致。
    value = value.trimStart()
    let line = this.lookup(section, key)
    if (line) {
      if (line.value === value) return false
      if (this.shared) {
        this.detach()
        line = this.lookup(section, key)!
      }
      line.value = value
      line.raw = `${line.prefix}${value}${line.ending}`
      return true
    }

    if (section !== "" && !this.hasSection(section)) return false
    this.detach()
    const blocksForSection = this.getSectionBlocks().get(section)
    if (!blocksForSection) return false
    const block = this.duplicateKeys === "bds" ? blocksForSection.at(-1) : blocksForSection[0]
    if (!block) return false

    const lines = block.lines
    const minIndex = section === "" ? 0 : 1
    let insertAt = lines.length
    // The blank lines that separate this section from the next one stay below the new entry.
    while (insertAt > minIndex && lines[insertAt - 1].raw.trim() === "") insertAt--
    const ending = this.getEnding()
    const previous = lines[insertAt - 1]
    if (previous && previous.ending === "") {
      previous.ending = ending
      previous.raw += ending
    }
    const prefix = `${key}=`
    const created: Line = {
      raw: `${prefix}${value}${ending}`,
      ending,
      section,
      key,
      prefix,
      value,
    }
    lines.splice(insertAt, 0, created)
    if (this.index) sectionIndex(this.index, section).set(key, created)
    if (this.sectionLines) {
      if (blocksForSection.length === 1) {
        const list = this.sectionLines.get(section)
        if (list) list.push(created)
        else this.sectionLines.set(section, [created])
      } else {
        this.sectionLines = undefined
      }
    }
    return true
  }

  remove(section: string, key: string): boolean {
    if (!this.lookup(section, key)) return false
    this.detach()
    const blocksForSection = this.getSectionBlocks().get(section)
    if (!blocksForSection) return false
    if (replacesSection(this.duplicateKeys, section)) removeKeyLines(blocksForSection.at(-1)!.lines, key)
    else for (const { lines } of blocksForSection) removeKeyLines(lines, key)
    this.index?.get(section)?.delete(key)
    const list = this.sectionLines?.get(section)
    if (list) removeKeyLines(list, key)
    return true
  }

  entries(section?: string): IniEntry[] {
    const out: IniEntry[] = []
    if (section !== undefined) {
      const lines = this.linesOf(section)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.key || line.section === undefined || line.value === undefined) continue
        if (this.duplicateKeys === "bds" && this.lookup(line.section, line.key) !== line) continue
        out.push({ section: line.section, key: line.key, value: line.value })
      }
      return out
    }
    for (let b = 0; b < this.blocks.length; b++) {
      const lines = this.blocks[b].lines
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.key || line.section === undefined || line.value === undefined) continue
        if (this.duplicateKeys === "bds" && this.lookup(line.section, line.key) !== line) continue
        out.push({ section: line.section, key: line.key, value: line.value })
      }
    }
    return out
  }

  private linesOf(section: string): Line[] {
    if (!this.sectionLines) {
      if (this.shared && this.template) {
        this.template.sectionLines ??= buildSectionLines(this.blocks)
        this.sectionLines = this.template.sectionLines
      } else {
        this.sectionLines = buildSectionLines(this.blocks)
      }
    }
    return this.sectionLines.get(section) ?? []
  }

  private ensureSections(): string[] {
    if (!this.sectionList) {
      const list: string[] = []
      const seen = new Set<string>()
      for (let b = 1; b < this.blocks.length; b++) {
        const name = this.blocks[b].name
        if (!seen.has(name)) {
          seen.add(name)
          list.push(name)
        }
      }
      this.sectionList = list
      this.sectionSetCache = seen
    }
    return this.sectionList
  }

  sections(): string[] {
    return [...this.ensureSections()]
  }

  /** `sections()` 的集合形式：要判断多个段在不在时用它，别每次复制段名数组再建 Set。 */
  sectionSet(): ReadonlySet<string> {
    if (!this.sectionSetCache) {
      this.ensureSections()
      this.sectionSetCache ??= new Set(this.sectionList)
    }
    return this.sectionSetCache
  }

  hasSection(section: string): boolean {
    return this.sectionSet().has(section)
  }

  appendSection(section: string, entries: readonly { key: string; value: string }[]): void {
    assertValidIniSection(section)
    for (let i = 0; i < entries.length; i++) {
      assertValidIniKey(entries[i].key)
      assertValidIniValue(entries[i].value)
    }
    this.detach()
    const ending = this.getEnding()
    for (let b = this.blocks.length - 1; b >= 0; b--) {
      const lines = this.blocks[b].lines
      if (lines.length) {
        const previous = lines[lines.length - 1]
        if (previous.ending === "") {
          previous.ending = ending
          previous.raw += ending
        }
        break
      }
    }
    const blockLines: Line[] = [{ raw: `[${section}]${ending}`, ending, section }]
    const block: SectionBlock = { name: section, lines: blockLines }
    this.blocks.push(block)
    if (this.sectionBlocks) {
      const list = this.sectionBlocks.get(section)
      if (list) list.push(block)
      else this.sectionBlocks.set(section, [block])
    }
    const isNew = !this.sectionSet().has(section)
    if (isNew) {
      this.sectionList?.push(section)
      this.sectionSetCache?.add(section)
      this._sectionVersion++
    }
    const keys = this.index && sectionIndex(this.index, section)
    if (keys && replacesSection(this.duplicateKeys, section)) keys.clear()
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const value = entry.value.trimStart()
      const line: Line = {
        raw: `${entry.key}=${value}${ending}`,
        ending,
        section,
        key: entry.key,
        prefix: `${entry.key}=`,
        value,
      }
      blockLines.push(line)
      if (keys && (this.duplicateKeys !== "first" || !keys.has(entry.key))) keys.set(entry.key, line)
      if (this.sectionLines) {
        const lines = this.sectionLines.get(section)
        if (lines) lines.push(line)
        else this.sectionLines.set(section, [line])
      }
    }
  }

  removeSections(sections: readonly string[]): boolean {
    if (!sections.length) return false
    const selected = new Set(sections)
    let any = false
    for (let b = 0; b < this.blocks.length; b++) {
      const block = this.blocks[b]
      if (selected.has(block.name) && block.lines.length > 0) {
        any = true
        break
      }
    }
    if (!any) return false
    this.detach()
    const nextBlocks: SectionBlock[] = []
    if (selected.has("")) nextBlocks.push({ name: "", lines: [] })
    else nextBlocks.push(this.blocks[0])
    for (let b = 1; b < this.blocks.length; b++) {
      if (!selected.has(this.blocks[b].name)) nextBlocks.push(this.blocks[b])
    }
    this.blocks = nextBlocks
    this.invalidate()
    return true
  }

  /**
   * 按原序号重编号时保留 0 或 1 起点；按文件顺序重编号时从 1 起算。
   * 不移动段。返回 旧段名→新段名 的映射（仅含改名的段）。
   */
  renumberSections(prefix: string, order: "index" | "file" = "index"): Map<string, string> {
    const pattern = new RegExp(`^${prefix}(\\d+)$`, order === "file" ? "i" : "")
    const numbered: Array<{ section: string; index: number }> = []
    const allSections = this.ensureSections()
    for (let i = 0; i < allSections.length; i++) {
      const section = allSections[i]
      const match = section.match(pattern)
      if (match) numbered.push({ section, index: Number(match[1]) })
    }
    if (order === "index") numbered.sort((a, b) => a.index - b.index)
    const start = order === "file" ? 1 : Math.min(1, numbered[0]?.index ?? 1)
    const renamed = new Map<string, string>()
    for (let offset = 0; offset < numbered.length; offset++) {
      const { section } = numbered[offset]
      const next = `${prefix}${start + offset}`
      if (next !== section) renamed.set(section, next)
    }
    if (!renamed.size) return renamed
    this.detach()
    for (let b = 1; b < this.blocks.length; b++) {
      const block = this.blocks[b]
      const next = renamed.get(block.name)
      if (!next) continue
      const oldName = block.name
      block.name = next
      const lines = block.lines
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line.section !== oldName) continue
        if (line.key === undefined) line.raw = line.raw.replace(`[${oldName}]`, `[${next}]`)
        line.section = next
      }
    }
    this.invalidate()
    return renamed
  }

  /** 跨格式写出时合并重复段与重复键，避免目标平台用不同的优先级重新解释它们。 */
  mergedIniText(allSections = false): string | undefined {
    const lastBlock = new Map<string, number>()
    for (let b = 1; b < this.blocks.length; b++) {
      const name = this.blocks[b].name
      if (replacesSection(this.duplicateKeys, name)) lastBlock.set(name, b)
    }
    const groups = new Map<string, Line[]>()
    const outBlocks: Line[][] = [[]]
    let block = outBlocks[0]
    let changed = false
    for (let b = 0; b < this.blocks.length; b++) {
      const name = this.blocks[b].name
      if (b > 0 && lastBlock.has(name) && lastBlock.get(name) !== b) {
        changed = true
        continue
      }
      const srcLines = this.blocks[b].lines
      for (let i = 0; i < srcLines.length; i++) {
        const line = srcLines[i]
        if (line.section !== undefined && line.key === undefined) {
          const merge = allSections ? line.section !== "" : /^STYLE\d+$/.test(line.section)
          const previous = merge && groups.get(line.section)
          if (previous) {
            block = previous
            changed = true
            continue
          }
          block = []
          outBlocks.push(block)
          if (merge) groups.set(line.section, block)
        }
        if (line.key && line.section !== undefined && (allSections || groups.has(line.section)) && this.lookup(line.section, line.key) !== line) {
          changed = true
          continue
        }
        block.push(line)
      }
    }
    if (!changed) return
    const ending = this.getEnding()
    const flat: Line[] = []
    for (let b = 0; b < outBlocks.length; b++) {
      const bl = outBlocks[b]
      for (let i = 0; i < bl.length; i++) flat.push(bl[i])
    }
    const parts = new Array<string>(flat.length)
    const last = flat.length - 1
    for (let i = 0; i < flat.length; i++) {
      const line = flat[i]
      parts[i] = !line.ending && i < last ? line.raw + ending : line.raw
    }
    return parts.join("")
  }

  /** 跨格式写出时合并重复样式，避免目标平台用不同的优先级重新解释它们。 */
  mergedStyleText(): string | undefined {
    return this.mergedIniText(false)
  }

  toString(): string {
    const parts: string[] = []
    for (let b = 0; b < this.blocks.length; b++) {
      const lines = this.blocks[b].lines
      for (let i = 0; i < lines.length; i++) parts.push(lines[i].raw)
    }
    return parts.join("")
  }
}

// 工具书 V6「皮肤制作规范」：KEY 段按序号连续排列，并回到 [PANEL] 修正 KEY_NUM。
export function normalizeKeySections(document: IniDocument): Map<string, string> {
  const renamed = document.renumberSections("KEY")
  if (document.get("PANEL", "KEY_NUM") !== undefined) {
    document.set("PANEL", "KEY_NUM", String(document.sections().filter((section) => /^KEY\d+$/.test(section)).length))
  }
  return renamed
}
