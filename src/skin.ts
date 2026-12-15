import { indexSkinFiles, fileBytes, type SkinFile } from "./skin-file-index.ts"
import { sameBytes } from "./bytes.ts"
import { strFromU8, strToU8, zipSync } from "fflate"
import type { ExportFormat } from "./export.ts"
import { IniDocument } from "./ini.ts"
import { bdiTilesForAndroid, sortIosTiles } from "./ios-tiles.ts"
import { parseZip, patchZip, zipArchiveAsync, validateArchiveLimits, MAX_FILES, safePath, MAX_UNPACKED_BYTES, unpackArchive, unpackArchiveSync, isZipEntryEncrypted, hasEncryptedCentralEntries, addZipEntry } from "./skin-zip.ts"
import { normalizeArchive } from "./skin-zip-repair.ts"
import { strictUtf8, withoutTextNoise } from "./skin-text.ts"

const SXI_SKIN_PATH = "skin.json"
const SXI_INFO_PATH = "info.json"

let sxiInfoMirror: ((bytes: Uint8Array) => Uint8Array | undefined) | undefined

export function registerSxiInfoMirror(mirror: (bytes: Uint8Array) => Uint8Array | undefined): void {
  sxiInfoMirror = mirror
}

const TEXT_EXTENSIONS = new Set(["ini", "css", "til", "cnd", "pop", "txt", "plist"])

type PackageLayout =
  | "bdi-dual"
  | "bdi-single"
  | "bds-dual"
  | "bds-single"
  | "bda-dual"
  | "bda-single"
  | "ssf"
  | "sxi"
  | "it"
  | "itx"
  | "legacy-ios"

type BdaTheme = "light" | "dark"
type PackageInfo = { layout: PackageLayout; bdaRoots?: Map<BdaTheme, string>; sxiNested?: boolean }

function bdaThemeRoots(files: Map<string, SkinFile>): Map<BdaTheme, string> | undefined {
  const names = [...files.keys()]
  const roots = [...new Set(names.flatMap((name) => {
    const match = name.match(/^(?:(.*)\/)?(?:land|port)\/\d*appearanceConfig$/)
    return match ? [match[1] ?? ""] : []
  }))]
  if (!roots.length) return

  // A complete skin copied below another skin is a resource, not another editable theme.
  const candidates = roots.filter((root) => !roots.some((parent) => parent !== root && (!parent || root.startsWith(`${parent}/`))))
  const result = new Map<BdaTheme, string>()
  for (const theme of ["light", "dark"] as const) {
    if (candidates.includes(theme)) result.set(theme, theme)
  }

  const infoPaths = ["Info.txt", ...candidates.filter(Boolean).map((root) => `${root}/Info.txt`)]
  const declared = infoPaths.flatMap((path) => {
    const bytes = fileBytes(files.get(path))
    const value = bytes && strFromU8(bytes).match(/^AtomSkinName=(.*)$/mi)?.[1]
    return value ? value.split(",").map((item) => item.trim()).filter(Boolean) : []
  })
  const declaredRoots = [...new Set(declared.flatMap((value) => {
    const root = candidates.find((candidate) => candidate === value || candidate.split("/").pop() === value)
    return root === undefined ? [] : [root]
  }))]
  for (const [index, theme] of (["light", "dark"] as const).entries()) {
    if (!result.has(theme) && declaredRoots[index] !== undefined) result.set(theme, declaredRoots[index])
  }

  for (const theme of ["light", "dark"] as const) {
    const root = `skin_${theme}`
    if (!result.has(theme) && candidates.includes(root) && ![...result.values()].includes(root)) result.set(theme, root)
  }
  const used = new Set(result.values())
  // undeclared theme semantics use stable path order; add a theme picker if such packages appear.
  const remaining = candidates.filter((root) => !used.has(root)).sort()
  for (const theme of ["light", "dark"] as const) {
    if (!result.has(theme) && remaining.length) result.set(theme, remaining.shift()!)
  }
  return result
}

function packageInfo(files: Map<string, SkinFile>, formatHint?: ExportFormat): PackageInfo {
  const names = [...files.keys()]
  const bdaRoots = bdaThemeRoots(files)
  if (formatHint === "bda" && !bdaRoots) throw new Error("BDA 皮肤缺少 port/land appearanceConfig")
  if (bdaRoots) return { layout: bdaRoots.size > 1 ? "bda-dual" : "bda-single", bdaRoots }

  // Check for Xunfei format (.it/.itx)
  if (formatHint === "it" || formatHint === "itx") return { layout: formatHint }

  // A Sogou phone skin keeps its own folder layout, so its paths are used as they are. Without a
  // file name (Android content:// URIs) its phoneTheme.ini identifies it.
  if (formatHint === "ssf" || !formatHint && names.includes("phoneTheme.ini")) return { layout: "ssf" }
  // Palm `.sxi` keeps its own tree. Palm's exporter nests it under `light/skin/`, while this
  // editor's converter writes the flat `light/` form, so both spellings have to be read.
  if (files.has(SXI_SKIN_PATH) || formatHint === "sxi") {
    return { layout: "sxi", sxiNested: names.some((name) => /^(?:dark|light)\/skin\//.test(name)) }
  }
  const bdsLayout = names.some((name) => /^(?:dark|light)\/(?:land|port|res)\//.test(name)) ? "bds-dual"
    : names.some((name) => /^(?:land|port|res)\//.test(name)) ? "bds-single" : undefined
  const infoPath = names.find((name) => /^info\.txt$/i.test(name))
  const rootInfo = infoPath && fileBytes(files.get(infoPath))
  // Some BDS packages retain a second tree under skin/. Android uses the root layout.
  if (bdsLayout && (formatHint === "bds" || !formatHint && rootInfo &&
    /^SupportPlatform[ \t]*=[ \t]*A[ \t]*\r?$/mi.test(strFromU8(withoutTextNoise(rootInfo) ?? rootInfo)))) return { layout: bdsLayout }
  if (names.some((name) => /^skin\/(?:dark|light)\/skin\//.test(name))) return { layout: "bdi-dual" }
  if (names.some((name) => /^skin\/(?:land|port|res)\//.test(name))) return { layout: "bdi-single" }
  if (bdsLayout) return { layout: bdsLayout }
  return { layout: "legacy-ios" }
}

// 单主题的根元数据和显式主题副本各自保留路径，其余 light/skin/ 内容属于嵌套目录。
const lightMetadata = /^light\/skin\/(?:Info\.txt|demo\.png)$/

function canonicalPath(path: string, layout: PackageLayout, bdaRoots?: Map<BdaTheme, string>): string {
  if (layout === "ssf" || layout === "it" || layout === "itx") return path
  // Hand-made packages ship info.txt / INFO.TXT; the IME only reads Info.txt, so conversions must rename it.
  path = path.replace(/(^|\/)info\.txt$/i, "$1Info.txt")
  if (layout === "bdi-dual") {
    if (path === "skin/") return ""
    if (path === "skin/Info.txt") return "Info.txt"
    if (path === "skin/demo.png") return "demo.png"
    const themed = path.match(/^skin\/(dark|light)\/skin(?:\/(.*))?$/)
    if (themed) return `${themed[1]}/skin/${themed[2] ?? ""}`
    const themeDirectory = path.match(/^skin\/(dark|light)\/$/)
    if (themeDirectory) return `${themeDirectory[1]}/skin/`
    return path.replace(/^skin\//, "")
  }
  if (layout === "bdi-single") {
    if (path === "skin/") return "light/skin/"
    if (path === "skin/Info.txt") return "Info.txt"
    if (path === "skin/demo.png") return "demo.png"
    return path.startsWith("skin/") ? `light/skin/${path.slice(5)}` : path
  }
  if (layout === "bda-dual" || layout === "bda-single") {
    for (const [theme, root] of bdaRoots ?? []) {
      if (root && path === `${root}/`) return `${theme}/skin/`
      if (root && path.startsWith(`${root}/`)) return `${theme}/skin/${path.slice(root.length + 1)}`
      if (!root && lightMetadata.test(path)) return path
      if (!root && path !== "Info.txt" && path !== "demo.png") return `${theme}/skin/${path}`
    }
    return path
  }
  if (layout === "bds-dual" || layout === "sxi") {
    const themed = path.match(/^(dark|light)(?:\/(.*))?$/)
    if (themed) {
      // Palm's own `.sxi` trees already carry `light/skin/`; adding a second `skin/` there
      // leaves every resource unreachable, which blanks the whole preview.
      if (layout === "sxi" && (themed[2] === "skin" || themed[2]?.startsWith("skin/"))) return path
      return `${themed[1]}/skin/${themed[2] ?? ""}`
    }
  }
  if (layout === "bds-single") {
    // A source workspace keeps the original flat light paths and writes newly created dark files under dark/skin/.
    if (path === "Info.txt" || path === "demo.png" || lightMetadata.test(path) || /^(?:dark\/)?skin\//.test(path)) return path
    return `light/skin/${path}`
  }
  return path
}

function rawPath(path: string, layout: PackageLayout, bdaRoots?: Map<BdaTheme, string>, sxiNested?: boolean): string {
  if (layout === "bdi-dual") {
    if (path === "Info.txt" || path === "demo.png") return `skin/${path}`
    return path.replace(/^(dark|light)\/skin\//, "skin/$1/skin/")
  }
  if (layout === "bdi-single") {
    if (path === "Info.txt" || path === "demo.png") return `skin/${path}`
    const candidate = path.replace(/^light\/skin\//, "skin/")
    return candidate !== path && canonicalPath(candidate, layout, bdaRoots) === path ? candidate : path
  }
  if (layout === "bda-dual" || layout === "bda-single") {
    const themed = path.match(/^(light|dark)\/skin\/(.*)$/)
    if (!themed) return path
    const root = bdaRoots?.get(themed[1] as BdaTheme) ?? themed[1]
    if (!root) return canonicalPath(themed[2], layout, bdaRoots) === path ? themed[2] : path
    return `${root}/${themed[2]}`
  }
  if (layout === "bds-dual" || layout === "sxi") {
    if (layout === "sxi" && sxiNested) return path
    const candidate = path.replace(/^(dark|light)\/skin\//, "$1/")
    return candidate !== path && canonicalPath(candidate, layout, bdaRoots) === path ? candidate : path
  }
  if (layout === "bds-single") {
    const candidate = path.replace(/^light\/skin\//, "")
    return candidate !== path && canonicalPath(candidate, layout, bdaRoots) === path ? candidate : path
  }
  return path
}

function setInfoField(bytes: Uint8Array, key: string, value: string): Uint8Array {
  let text = strFromU8(bytes)
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const field = new RegExp(`^${key}=.*$`, "mi")
  if (field.test(text)) text = text.replace(field, `${key}=${value}`)
  else text = `${text}${text && !text.endsWith("\n") && !text.endsWith("\r") ? eol : ""}${key}=${value}${eol}`
  return strToU8(text)
}

function removeInfoField(bytes: Uint8Array, key: string): Uint8Array {
  const text = strFromU8(bytes).replace(new RegExp(`^${key}=.*(?:\\r?\\n|$)`, "mi"), "")
  return strToU8(text)
}

function targetPath(path: string, format: ExportFormat, single: boolean): string | undefined {
  if (format === "bdi") {
    if (path === "Info.txt" || path === "demo.png") return `skin/${path}`
    const themed = path.match(/^(dark|light)\/skin\/(.*)$/)
    if (single && themed?.[1] === "light") return `skin/${themed[2]}`
    return themed ? `skin/${themed[1]}/skin/${themed[2]}` : `skin/${path}`
  }
  if (/^(?:dark|light)\/skin\/(?:Info\.txt|demo\.png)$/.test(path)) return
  const themed = path.match(/^(dark|light)\/skin\/(.*)$/)
  if (single && themed?.[1] === "light") return themed[2]
  return themed ? `${themed[1]}/${themed[2]}` : path
}

/** BDA and SSF each have their own configuration format; only BDI and BDS repackage into each other. */
function assertRepackable(from: ExportFormat, to: ExportFormat | undefined): void {
  if (!to || to === from) return
  if (from === "bda" || to === "bda") throw new Error("BDA 与 BDI/BDS 使用不同配置格式，不能转换")
  if (from === "ssf" || to === "ssf") throw new Error("搜狗皮肤与百度皮肤使用不同配置格式，需要经过转换")
  if (from === "sxi" || to === "sxi") throw new Error("手心皮肤（.sxi）需要转换后导出，不能直接改包")
  if (from === "it" || from === "itx" || to === "it" || to === "itx") throw new Error("讯飞皮肤（.it/.itx）仅支持导入，不支持直接改包")
}

export class SkinArchive {
  private files: Map<string, SkinFile>
  private originals: Map<string, SkinFile>
  private sourceBytes: Uint8Array
  private sourceZip?: ReturnType<typeof parseZip>
  private layout: PackageLayout
  private bdaRoots?: Map<BdaTheme, string>
  private sxiNested: boolean
  private canonicalToRaw = new Map<string, string>()
  private rawToCanonical = new Map<string, string>()
  private cachedNames?: string[]
  private changedRaw = new Set<string>()
  readonly changed = new Set<string>()
  /** Bumped whenever file contents or paths change, so callers can skip redundant redraws. */
  revision = 0

  private constructor(files: Map<string, SkinFile>, sourceBytes: Uint8Array, formatHint?: ExportFormat, indexedZip?: ReturnType<typeof parseZip>) {
    this.files = files
    this.originals = new Map(files)
    this.sourceBytes = indexedZip ? sourceBytes : sourceBytes.slice()
    const info = packageInfo(files, formatHint)
    this.layout = info.layout
    this.bdaRoots = info.bdaRoots
    this.sxiNested = info.sxiNested ?? false
    this.rebuildPathMap()
    try {
      this.sourceZip = indexedZip ?? parseZip(this.sourceBytes)
    } catch {
      // 只能通过本地头恢复时，另存必须重建目录。
      this.sourceBytes = new Uint8Array()
    }
  }

  private rebuildPathMap(): void {
    this.canonicalToRaw.clear()
    this.rawToCanonical.clear()
    for (const raw of this.files.keys()) {
      const canonical = canonicalPath(raw, this.layout, this.bdaRoots)
      if (canonical && !this.canonicalToRaw.has(canonical)) {
        this.canonicalToRaw.set(canonical, raw)
        this.rawToCanonical.set(raw, canonical)
      }
    }
  }

  get format(): ExportFormat {
    if (this.layout === "ssf") return "ssf"
    if (this.layout === "sxi") return "sxi"
    if (this.layout === "it" || this.layout === "itx") return this.layout
    if (this.layout.startsWith("bda")) return "bda"
    return this.layout.startsWith("bds") ? "bds" : "bdi"
  }

  static open(bytes: Uint8Array, formatHint?: ExportFormat): SkinArchive {
    const sourceBytes = normalizeArchive(bytes)
    validateArchiveLimits(sourceBytes)

    const unpacked = unpackArchiveSync(sourceBytes)
    const names = Object.keys(unpacked)
    if (names.length > MAX_FILES) throw new Error(`皮肤包含过多文件（${names.length}）`)

    let total = 0
    const files = new Map<string, Uint8Array>()
    for (const name of names) {
      if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)
      const data = unpacked[name]
      total += data.byteLength
      if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
      files.set(name, data)
    }
    return new SkinArchive(files, sourceBytes, formatHint)
  }

  static async openAsync(
    bytes: Uint8Array,
    formatHint?: ExportFormat,
    onProgress?: (value: number) => void,
  ): Promise<SkinArchive> {
    const sourceBytes = normalizeArchive(bytes)
    validateArchiveLimits(sourceBytes)

    const indexed = indexSkinFiles(sourceBytes, sourceBytes !== bytes)
    if (indexed) {
      const archive = new SkinArchive(indexed.files, indexed.bytes, formatHint, indexed.zip)
      onProgress?.(1)
      return archive
    }
    const unpacked = await unpackArchive(sourceBytes, onProgress)
    const names = Object.keys(unpacked)
    if (names.length > MAX_FILES) throw new Error(`皮肤包含过多文件（${names.length}）`)

    let total = 0
    const files = new Map<string, Uint8Array>()
    for (const name of names) {
      if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)
      total += unpacked[name].byteLength
      if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
      files.set(name, unpacked[name])
    }
    onProgress?.(1)
    return new SkinArchive(files, sourceBytes, formatHint)
  }

  static fromSourceFiles(files: Array<{ path: string; data: Uint8Array }>, formatHint?: ExportFormat): SkinArchive {
    return SkinArchive.fromFiles(new Map(files.map(({ path, data }) => [path, data])), formatHint)
  }

  /** 转换器已经持有文件时直接建档，避免为了创建对象先压缩、再整包解压。 */
  static fromFiles(files: ReadonlyMap<string, Uint8Array>, formatHint?: ExportFormat): SkinArchive {
    if (files.size > MAX_FILES) throw new Error(`皮肤包含过多文件（${files.size}）`)
    let total = 0
    for (const [name, data] of files) {
      if (!safePath(name)) throw new Error(`皮肤包含不安全路径：${name}`)
      total += data.byteLength
      if (total > MAX_UNPACKED_BYTES) throw new Error("皮肤解压后超过 256 MB")
    }
    return new SkinArchive(new Map([...files].map(([name, data]) => [name, data.slice()])), new Uint8Array(), formatHint)
  }

  names(): string[] {
    this.cachedNames ??= [...this.canonicalToRaw.keys()].sort()
    return this.cachedNames.slice()
  }

  sourceFiles(): Array<{ path: string; data: Uint8Array }> {
    return [...this.files.entries()]
      .filter(([path]) => !path.endsWith("/"))
      .map(([path, data]) => ({ path, data: fileBytes(data).slice() }))
  }

  sourcePaths(): string[] {
    return [...this.files.keys()].filter((path) => !path.endsWith("/"))
  }

  sourceByteLength(): number {
    let total = 0
    for (const data of this.files.values()) total += data.byteLength
    return total
  }
  zipEncryptedPaths(): string[] {
    return this.sourceZip?.entries.filter(isZipEntryEncrypted).map((entry) => entry.name) ?? []
  }

  private unpackedFiles(): Record<string, Uint8Array> {
    return Object.fromEntries([...this.files].map(([name, data]) => [name, fileBytes(data)]))
  }

  normalizedBytes(): Uint8Array {
    // 同一份文件表必须得到同一份字节。缺省 mtime 取当前时间，而 ZIP 的 DOS 时间精度是 2 秒。
    return zipSync(this.unpackedFiles(), { level: 6, mtime: Date.UTC(1980, 6, 1) })
  }

  sourcePath(path: string): string {
    return this.canonicalToRaw.get(path) ?? rawPath(path, this.layout, this.bdaRoots, this.sxiNested)
  }

  getSourceBytes(path: string): Uint8Array | undefined {
    return fileBytes(this.files.get(path))
  }

  canonicalSourcePath(path: string): string {
    return this.rawToCanonical.get(path) ?? canonicalPath(path, this.layout, this.bdaRoots)
  }

  private resolvePath(path: string): string {
    // 删除根布局后，不允许相同拼写的原始路径接管规范路径。原始文件仍可用 getSourceBytes 读取。
    if (path.startsWith("light/skin/") && (this.layout === "bds-single" || this.bdaRoots?.get("light") === "")) return path
    return this.canonicalToRaw.has(path) ? path : this.rawToCanonical.get(path) ?? path
  }

  hasFile(path: string): boolean {
    return this.canonicalToRaw.has(this.resolvePath(path))
  }

  isText(path: string): boolean {
    const extension = path.split(".").pop()?.toLowerCase() ?? ""
    return this.hasFile(path) && (TEXT_EXTENSIONS.has(extension) || this.layout === "sxi" && extension === "json")
  }

  isImage(path: string): boolean {
    return this.hasFile(path) && path.toLowerCase().endsWith(".png")
  }

  isBdaConfig(path: string): boolean {
    return this.format === "bda" && /\/\d*(?:appearance|animation|lightAnimation|sound|switch|sticker|scene)Config$/.test(path)
  }

  getBytes(path: string): Uint8Array | undefined {
    const raw = this.canonicalToRaw.get(this.resolvePath(path))
    return raw === undefined ? undefined : fileBytes(this.files.get(raw))
  }

  /** Read the declared name or author from the package metadata. */
  infoField(field: "Name" | "Author"): string | undefined {
    if (this.format === "sxi") {
      try {
        const value = JSON.parse(this.getText(SXI_SKIN_PATH)).info?.[field.toLowerCase()]
        return typeof value === "string" ? value.trim() || undefined : undefined
      } catch {
        return undefined
      }
    }
    const [paths, section, key] = this.format === "ssf"
      ? [["phoneTheme.ini"], "General", `skin_${field.toLowerCase()}`]
      : [["Info.txt", "light/skin/Info.txt", "dark/skin/Info.txt"], "", field]
    for (const path of paths) {
      const bytes = this.getBytes(path)
      const name = bytes && this.readIni(path, strFromU8(withoutTextNoise(bytes) ?? bytes)).get(section, key)?.trim()
      if (name) return name
    }
  }

  getText(path: string): string {
    const bytes = this.getBytes(path)
    if (!bytes) throw new Error(`文件不存在：${path}`)
    return strFromU8(withoutTextNoise(bytes) ?? bytes)
  }

  readIni(path: string, text = this.getText(path)): IniDocument {
    return IniDocument.parse(text, this.format === "bds" ? "bds" : "first")
  }

  /** getText drops a UTF-8 byte order mark; a file that has one keeps it, so an edit only changes what was edited. */
  setText(path: string, text: string): void {
    const current = this.getBytes(path)
    const marked = current?.[0] === 0xef && current[1] === 0xbb && current[2] === 0xbf && !text.startsWith("\uFEFF")
    this.setBytes(path, strToU8(marked ? `\uFEFF${text}` : text))
  }

  setBytes(path: string, bytes: Uint8Array): void {
    const target = this.resolvePath(path)
    let raw = this.sourcePath(target)
    const owner = this.rawToCanonical.get(raw)
    if (owner !== undefined && owner !== target) {
      if (this.files.has(target)) throw new Error(`路径映射冲突：${path}`)
      raw = target
    }
    const current = fileBytes(this.files.get(raw))
    if (current && sameBytes(current, bytes)) {
      return
    }
    const isNewPath = !this.canonicalToRaw.has(target)
    this.files.set(raw, bytes)
    this.revision++
    this.canonicalToRaw.set(target, raw)
    this.rawToCanonical.set(raw, target)
    if (isNewPath) this.cachedNames = undefined
    if (this.layout === "sxi" && target === SXI_SKIN_PATH) this.syncSxiInfo(bytes)
    const original = fileBytes(this.originals.get(raw))
    if (original && sameBytes(original, bytes)) {
      this.changed.delete(target)
      this.changedRaw.delete(raw)
    } else {
      this.changed.add(target)
      this.changedRaw.add(raw)
    }
  }

  // `info.json` mirrors `skin.json`'s `info`, as the Palm converter writes it.
  private syncSxiInfo(bytes: Uint8Array): void {
    if (!this.canonicalToRaw.has(SXI_INFO_PATH) || !sxiInfoMirror) return
    try {
      const info = sxiInfoMirror(bytes)
      if (info !== undefined) this.setBytes(SXI_INFO_PATH, info)
    } catch {
      // Callers validate skin.json before committing it; keep the stale mirror otherwise.
    }
  }

  delete(path: string): void {
    const target = this.resolvePath(path)
    const raw = this.canonicalToRaw.get(target)
    if (raw === undefined) return
    this.files.delete(raw)
    this.revision++
    this.canonicalToRaw.delete(target)
    this.rawToCanonical.delete(raw)
    this.cachedNames = undefined
    if (this.originals.has(raw)) {
      this.changed.add(target)
    } else {
      this.changed.delete(target)
    }
    this.changedRaw.delete(raw)
  }

  markSaved(bytes?: Uint8Array, format = this.format, expectedRevision = this.revision): void {
    if (bytes && this.revision !== expectedRevision) {
      const saved = SkinArchive.open(bytes, format)
      this.originals = new Map()
      this.sourceBytes = bytes.slice()
      this.sourceZip = undefined
      this.changed.clear()
      this.changedRaw.clear()
      const savedCanonical = new Set(saved.canonicalToRaw.keys())
      for (const [canonical, raw] of this.canonicalToRaw) {
        const original = saved.getBytes(canonical)
        const current = fileBytes(this.files.get(raw))
        if (original) this.originals.set(raw, original)
        if (!original || !current || !sameBytes(original, current)) {
          this.changed.add(canonical)
          if (current) this.changedRaw.add(raw)
        }
        savedCanonical.delete(canonical)
      }
      // 保存期间删除的文件也要保留基准，撤销删除时才能识别已写入的内容。
      for (const canonical of savedCanonical) {
        this.originals.set(this.sourcePath(canonical), saved.files.get(saved.sourcePath(canonical))!)
        this.changed.add(canonical)
      }
      return
    }
    if (bytes) {
      if (format !== this.format || this.layout === "legacy-ios") {
        const reopened = SkinArchive.open(bytes, format)
        this.files = reopened.files
        this.originals = reopened.originals
        this.sourceBytes = reopened.sourceBytes
        this.sourceZip = reopened.sourceZip
        this.layout = reopened.layout
        this.bdaRoots = reopened.bdaRoots
        this.sxiNested = reopened.sxiNested
        this.canonicalToRaw = reopened.canonicalToRaw
        this.rawToCanonical = reopened.rawToCanonical
        this.cachedNames = undefined
        this.revision++
      } else {
        this.originals = new Map(this.files)
        this.sourceBytes = bytes.slice()
        // Keep the source workspace's original paths; its ZIP paths differ after theme promotion.
        this.sourceZip = this.needsThemeRepack() ? undefined : parseZip(bytes)
      }
      this.changedRaw.clear()
      this.changed.clear()
      return
    }
    this.originals = new Map(this.files)
    this.changedRaw.clear()
    this.changed.clear()
  }

  private needsThemeRepack(): boolean {
    return this.layout.endsWith("-single") && ["light", "dark"].every(theme =>
      this.names().some(path => path.startsWith(`${theme}/skin/`) && !path.endsWith("/")))
  }

  /** A single-root BDA with a newly created appearance must be emitted with two sibling roots. */
  promotedBdaFiles(): Record<string, Uint8Array> | undefined {
    if (this.layout !== "bda-single" || !this.needsThemeRepack()) return
    const ios = [...this.bdaRoots!.values()].some(root => /^skin_(light|dark)$/.test(root)) ||
      (this.isText("Info.txt") && /^SupportPlatform=I\s*$/mi.test(this.getText("Info.txt")))
    const prefix = ios ? "skin_" : ""
    const files = new Map<string, Uint8Array>()
    for (const path of this.names()) {
      const destination = path.replace(/^(light|dark)\/skin\//, `${prefix}$1/`)
      let bytes = this.getBytes(path)!
      if (/(^|\/)Info\.txt$/.test(path)) {
        bytes = setInfoField(setInfoField(bytes, "SupportDarkMode", "1"), "AtomSkinName", `${prefix}light,${prefix}dark`)
      }
      if (files.has(destination)) throw new Error(`外观目录与已有文件路径重复：${destination}`)
      files.set(destination, bytes)
    }
    return Object.fromEntries(files)
  }

  conversionBytes(path: string): Uint8Array | undefined {
    const bytes = this.getBytes(path)
    if (!bytes) return bytes
    const style = /(?:^|\/)default\.css$/i.test(path)
    const bdsIni = this.format === "bds" && /\.(?:ini|css|til|cnd|pop)$/i.test(path)
    if (!style && !bdsIni) return bytes
    const clean = withoutTextNoise(bytes) ?? bytes
    let text: string
    try { text = strictUtf8.decode(clean) } catch { return bytes }
    const document = this.readIni(path, text)
    const merged = bdsIni ? document.mergedIniText(true) : document.mergedStyleText()
    return merged === undefined ? bytes : strToU8(merged)
  }

  private packagedFiles(format: ExportFormat): Record<string, Uint8Array> {
    const bdiToBds = format === "bds" && this.format === "bdi"
    const output = new Map<string, Uint8Array>()
    const promoted = this.needsThemeRepack()
    const single = this.layout.endsWith("single") && !promoted
    const add = (name: string, data: Uint8Array) => addZipEntry(output, name, data)

    for (const path of this.names()) {
      if (path.endsWith("/")) continue
      // 单主题 BDI 只有一份元数据，根文件优先，缺失时再采用主题副本。
      if (single && format === "bdi" && lightMetadata.test(path) && this.hasFile(path.slice("light/skin/".length))) continue
      const destination = targetPath(path, format, single)
      const source = format === this.format ? this.getBytes(path) : this.conversionBytes(path)
      if (!destination || !source) continue
      let data = source
      // 转成 Android 包时一并清掉文本文件里的假 BOM 和结尾 NUL，否则下游按 UTF-8 解析会丢掉首个段。
      if (bdiToBds && this.isText(path)) data = withoutTextNoise(data) ?? data
      if (bdiToBds && /\.til$/i.test(path)) data = bdiTilesForAndroid(path, data)
      if (format === "bdi" && this.format === "bds" && /\/(?:port|land)\/[^/]+\.(?:ini|cnd|pop)$/.test(path)) {
        const document = this.readIni(path, strFromU8(data))
        let changed = false
        for (const { section, key, value } of document.entries()) {
          if (key !== "POS_TYPE" || !value.split(",").some((part) => !part.trim())) continue
          // Android treats empty offset slots as centred; iOS can drop the entire key instead.
          changed = document.set(section, key, value.split(",").map((part) => part.trim() || "0").join(",")) || changed
        }
        if (changed) data = strToU8(document.toString())
      }
      if (path === "Info.txt" || /\/(?:Info\.txt)$/.test(path)) {
        if (promoted) data = setInfoField(data, "SupportDarkMode", "1")
        data = setInfoField(data, "SupportPlatform", format === "bdi" ? "I" : "A")
        if (format === "bds" && path === "Info.txt") data = setInfoField(data, "Style", "default")
        if (format === "bdi") data = removeInfoField(data, "Style")
      }
      add(destination, data)
    }

    // iOS packages repeat Info.txt inside each theme folder; BDS sources only have the root copy.
    const rootInfo = format === "bdi" ? output.get("skin/Info.txt") : undefined
    if (rootInfo && !single) {
      for (const theme of ["light", "dark"]) {
        if (output.has(`skin/${theme}/skin/`) && !output.has(`skin/${theme}/skin/Info.txt`)) {
          output.set(`skin/${theme}/skin/Info.txt`, rootInfo)
        }
      }
    }

    return Object.fromEntries(output)
  }

  private packagedBytes(format: ExportFormat): Uint8Array {
    const files = new Map(Object.entries(this.packagedFiles(format)))
    if (format === "bdi" && this.format === "bds") sortIosTiles(files)
    return zipSync(Object.fromEntries(files), { level: 6 })
  }

  private async packagedFilesAsync(format: ExportFormat, notes?: string[]): Promise<Map<string, Uint8Array>> {
    const files = new Map(Object.entries(this.packagedFiles(format)))
    if (format === "bds" && this.format === "bdi") {
      const [
        { isLegacyAnimationConfig, normalizeLegacyAnimationCounts },
        { bdiPinyinListSymbols },
        { adaptIosToolbarGeometry },
        { adaptBdiPanels },
      ] = await Promise.all([
        import("./legacy-animation.ts"),
        import("./preview-items.ts"),
        import("./ios-toolbar-geometry.ts"),
        import("./bdi-panel-export.ts"),
      ])
      for (const [path, data] of [...files]) {
        if (isLegacyAnimationConfig(path)) {
          const text = strFromU8(data)
          const normalized = normalizeLegacyAnimationCounts(text)
          if (normalized !== text) files.set(path, strToU8(normalized))
        } else if (/\/py_9\.ini$/i.test(path)) {
          const layout = IniDocument.parse(strFromU8(data))
          const general = files.get(path.replace(/py_9\.ini$/i, "gen.ini"))
          const symbols = bdiPinyinListSymbols(path, layout, general && IniDocument.parse(strFromU8(general)))
          if (symbols) {
            layout.set("LIST", "NAMES", symbols)
            layout.set("LIST", "VALUES", symbols)
            files.set(path, strToU8(layout.toString()))
          }
        }
      }
      adaptIosToolbarGeometry(files)
      adaptBdiPanels(files, notes)
    }
    return files
  }

  /** Repackages files for another layout (such as BDI → BDS geometry & panels) without adapting sounds or Android menu atlases. */
  async packagedBytesAsync(format: ExportFormat, notes?: string[]): Promise<Uint8Array> {
    assertRepackable(this.format, format)
    const files = await this.packagedFilesAsync(format, notes)
    if (format === "bdi" && this.format === "bds") sortIosTiles(files)
    return zipArchiveAsync(Object.fromEntries(files))
  }

  /** Same repackaged tree as `packagedBytesAsync`, kept directly in memory without a ZIP compress/decompress round-trip. */
  async packagedArchiveAsync(format: ExportFormat, notes?: string[]): Promise<SkinArchive> {
    assertRepackable(this.format, format)
    const files = await this.packagedFilesAsync(format, notes)
    if (format === "bdi" && this.format === "bds") sortIosTiles(files)
    return SkinArchive.fromFiles(files, format)
  }

  // 本地头回退恢复的文件不能连同损坏的中央目录或假加密标记一起写回。
  private canReuseSource(): boolean {
    const entries = this.sourceZip?.entries
    if (!this.sourceBytes.length || (entries && !entries.length && this.originals.size)) return false
    return !entries?.some(entry => isZipEntryEncrypted(entry) || (entry.method !== 0 && entry.method !== 8))
      && !hasEncryptedCentralEntries(this.sourceBytes)
  }

  /** `warnings` collects key sounds the target cannot play; `notes` (by default the same list) what packaging for iOS adjusted. */
  async toBytesAsync(format?: ExportFormat, warnings?: string[], notes = warnings): Promise<Uint8Array> {
    assertRepackable(this.format, format)

    const sameFormat = !format || format === this.format
    // 源包的加密标记只是打包器伪装时，按解包后的内容重新压缩；原始字节不能复用。
    const reuseSource = this.canReuseSource()
    if (reuseSource && this.changed.size === 0 && sameFormat && this.layout !== "legacy-ios") {
      return this.sourceBytes.slice()
    }
    // Avoid fflate's one-worker-per-large-file async ZIP path, which can exhaust WebView workers.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    if ((format === "bdi" || format === "bds") && (format !== this.format || this.layout === "legacy-ios")) {
      return this.platformBytesAsync(format, warnings, format === "bdi" && this.layout.startsWith("bds"), notes)
    }
    if (this.format !== "bdi") {
      if (this.needsThemeRepack()) return zipArchiveAsync(this.promotedBdaFiles() ?? this.packagedFiles(this.format))
      if (!this.sourceZip || (sameFormat && !reuseSource)) return zipArchiveAsync(this.unpackedFiles())
    } else if (sameFormat) {
      if (this.changed.size > 0) {
        const { refreshIosLogo } = await import("./ios-toolbar.ts")
        refreshIosLogo(this)
      }
      if (!reuseSource) return zipArchiveAsync(this.unpackedFiles())
    }
    return this.toBytes(format)
  }

  /** Packages for a BDI/BDS platform, pointing key sounds at a format that platform plays (AIFF / OGG). */
  async platformBytesAsync(format: "bdi" | "bds", warnings?: string[], fromAndroid = false, notes = warnings): Promise<Uint8Array> {
    assertRepackable(this.format, format)
    const files = await this.packagedFilesAsync(format, notes)
    if (format === "bds" && this.format === "bdi") {
      // An iOS BDI on Android: Android draws the candidate bar's function icons from res/logo/pop_menu_icons,
      // which only the iOS plists and 1.0 artwork describe. Without it Baidu draws an empty function bar.
      const { adaptAndroidToolbar } = await import("./ios-toolbar.ts")
      adaptAndroidToolbar(files, notes)
    }
    // An Android BDS on iOS: without LOGO entry points iOS draws faint default toolbar icons.
    if (fromAndroid) {
      const { adaptIosToolbar } = await import("./ios-toolbar.ts")
      await adaptIosToolbar(files, notes)
    }
    if (format === "bdi" && this.format === "bds") sortIosTiles(files)
    const { adaptPackageSounds } = await import("./sounds.ts")
    const adapted = await adaptPackageSounds(files, format)
    warnings?.push(...adapted.warnings)
    return zipArchiveAsync(Object.fromEntries(files))
  }

  toBytes(format?: ExportFormat): Uint8Array {
    assertRepackable(this.format, format)

    if (format && (format !== this.format || this.layout === "legacy-ios")) {
      return this.packagedBytes(format)
    }
    // 带加密标记的源包不能复用原始字节，按解包后的内容重新压缩成干净 ZIP。
    const reuseSource = this.canReuseSource()
    if (reuseSource && this.changed.size === 0) return this.sourceBytes.slice()
    if (this.needsThemeRepack()) return zipSync(this.promotedBdaFiles() ?? this.packagedFiles(this.format), { level: 6 })
    const sourceZip = this.sourceZip
    if (!reuseSource || !sourceZip) {
      return zipSync(this.unpackedFiles(), { level: 6 })
    }

    const changes = new Map<string, Uint8Array | undefined>()
    const sourceNames = new Set(sourceZip.entries.map((entry) => entry.name))
    for (const name of sourceNames) if (!this.files.has(name)) changes.set(name, undefined)
    for (const [name, data] of this.files) {
      if (!sourceNames.has(name) || this.changedRaw.has(name)) changes.set(name, fileBytes(data))
    }
    return patchZip(sourceZip, changes)
  }
}
