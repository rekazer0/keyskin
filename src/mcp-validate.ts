import { IniDocument } from "./ini.ts"
import type { McpSkinSnapshot } from "./mcp-bridge.ts"
import { pngSize } from "./png-size.ts"

export interface McpValidationIssue {
  path: string
  code: string
  message: string
}

export interface McpValidationReport {
  ok: boolean
  format: McpSkinSnapshot["format"]
  errors: McpValidationIssue[]
  warnings: McpValidationIssue[]
  checked: { files: number; images: number }
}

const utf8Encoder = new TextEncoder()
const MAX_INFO_LINE_BYTES = 127
const MAX_BDS_IMAGES = 128

function parseRect(value: string | undefined): [number, number, number, number] | undefined {
  const parts = value?.split(",").map((part) => Number(part.trim()))
  return parts?.length === 4 && parts.every(Number.isInteger) ? parts as [number, number, number, number] : undefined
}

/** 面向 MCP 外部客户端与 AI 设计的真机兼容性预检（不修改归档，纯只读）。 */
export function validateMcpSkin(snapshot: McpSkinSnapshot): McpValidationReport {
  const errors: McpValidationIssue[] = []
  const warnings: McpValidationIssue[] = []
  const filesByPath = new Map(snapshot.files.map((file) => [file.path, file]))
  const imagesByPath = new Map(snapshot.images.map((image) => [image.path, image]))

  for (const file of snapshot.files) {
    if (file.syntax === "json") {
      try {
        JSON.parse(file.text)
      } catch (error) {
        errors.push({ path: file.path, code: "invalid_json", message: `JSON 语法无效：${error instanceof Error ? error.message : String(error)}` })
      }
    }
  }

  if (snapshot.format !== "bdi" && snapshot.format !== "bds") {
    return {
      ok: errors.length === 0,
      format: snapshot.format,
      errors,
      warnings,
      checked: { files: snapshot.files.length, images: snapshot.images.length },
    }
  }

  // 1. Info.txt
  for (const file of snapshot.files) {
    if (!/(?:^|\/)Info\.txt$/i.test(file.path)) continue
    for (const rawLine of file.text.split(/\r?\n/)) {
      const bytes = utf8Encoder.encode(rawLine).byteLength
      if (bytes > MAX_INFO_LINE_BYTES) {
        errors.push({
          path: file.path,
          code: "info_line_too_long",
          message: `单行占 ${bytes} UTF-8 字节，超过百度安卓上限 ${MAX_INFO_LINE_BYTES} 字节（SkinSysIO.readInfo 会溢出报错不兼容）`,
        })
      }
    }
    const name = IniDocument.parse(file.text).get("", "Name")?.trim()
    if (name && /\.(?:bds|bdi)$/i.test(name)) {
      warnings.push({ path: file.path, code: "info_name_extension", message: `Name="${name}" 包含文件后缀，建议只写展示名称` })
    }
  }

  // 2. .til slicing & PNG bounds
  const tilSlicesByPath = new Map<string, Set<number>>()
  for (const file of snapshot.files) {
    if (!/\.til$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text)
    const isToolbar = /\/logo\/pop_menu_icons\.til$/i.test(file.path)
    const pngPath = file.path.replace(/\.til$/i, ".png")
    const png = imagesByPath.get(pngPath)
    const dims = png ? pngSize(png.bytes) : undefined
    const slices = new Set<number>()
    let maxIndex = 0

    for (const section of doc.sections()) {
      const match = /^IMG(\d+)$/i.exec(section)
      if (!match) continue
      const index = Number(match[1])
      slices.add(index)
      if (index > maxIndex) maxIndex = index

      const rawSource = doc.get(section, "SOURCE_RECT")
      const source = parseRect(rawSource)
      if (!source || source[0] < 0 || source[1] < 0 || source[2] <= 0 || source[3] <= 0) {
        errors.push({ path: file.path, code: "til_invalid_source_rect", message: `[${section}] SOURCE_RECT 无效：${rawSource ?? "缺失"}` })
        continue
      }
      if (dims && (source[0] + source[2] > dims[0] || source[1] + source[3] > dims[1])) {
        errors.push({
          path: file.path,
          code: "til_out_of_bounds",
          message: `[${section}] SOURCE_RECT=${rawSource} 越出 ${pngPath} 实际尺寸 (${dims[0]}×${dims[1]})`,
        })
      }
      const rawInner = doc.get(section, "INNER_RECT")
      if (rawInner !== undefined) {
        const inner = parseRect(rawInner)
        if (!inner || inner[2] <= 0 || inner[3] <= 0
          || inner[0] < source[0] || inner[1] < source[1]
          || inner[0] + inner[2] > source[0] + source[2]
          || inner[1] + inner[3] > source[1] + source[3]) {
          errors.push({
            path: file.path,
            code: "til_inner_rect_outside_source",
            message: `[${section}] INNER_RECT=${rawInner} 越出 SOURCE_RECT=${rawSource}（必须使用整张 PNG 图集的绝对坐标，否则百度安卓崩溃）`,
          })
        }
      }
    }
    tilSlicesByPath.set(file.path.toLowerCase(), slices)

    if (maxIndex > 0) {
      const tileNum = Number(doc.get("GLOBAL", "TILE_NUM"))
      const required = isToolbar ? maxIndex + 1 : maxIndex
      if (!Number.isInteger(tileNum) || tileNum < required) {
        errors.push({
          path: file.path,
          code: isToolbar ? "toolbar_tile_num_too_small" : "til_tile_num_too_small",
          message: isToolbar
            ? `pop_menu_icons.til 的 TILE_NUM=${doc.get("GLOBAL", "TILE_NUM") ?? "缺失"} 须严格大于最大切片 IMG${maxIndex}（至少 ${required}）`
            : `TILE_NUM=${doc.get("GLOBAL", "TILE_NUM") ?? "缺失"} 小于最大切片 IMG${maxIndex}`,
        })
      }
      if (isToolbar && doc.get("GLOBAL", "USE_ALPHA")?.trim() !== "1") {
        warnings.push({ path: file.path, code: "toolbar_missing_use_alpha", message: "pop_menu_icons.til 建议在 [GLOBAL] 设置 USE_ALPHA=1" })
      }
    }
  }

  // 3. Android BDS toolbar icons activation (logo.ini + gen.ini [LOGO])
  if (snapshot.format === "bds") {
    for (const theme of ["light", "dark"]) {
      const pngPath = `${theme}/skin/res/logo/pop_menu_icons.png`
      const tilPath = `${theme}/skin/res/logo/pop_menu_icons.til`
      const hasPng = imagesByPath.has(pngPath)
      const hasTil = filesByPath.has(tilPath)
      if (!hasPng && !hasTil) continue
      if (!hasPng || !hasTil) {
        errors.push({
          path: hasPng ? tilPath : pngPath,
          code: "toolbar_atlas_incomplete",
          message: `${theme} 主题的工具栏图集缺少成对的 ${hasPng ? ".til" : ".png"} 文件`,
        })
      }
      for (const orient of ["port", "land"]) {
        const genPath = `${theme}/skin/${orient}/gen.ini`
        const genFile = filesByPath.get(genPath)
        if (!genFile) continue
        const gen = IniDocument.parse(genFile.text)
        const logoName = gen.get("LOGO", "LAYOUT_NAME")?.trim()
        if (!logoName) {
          errors.push({
            path: genPath,
            code: "toolbar_missing_gen_logo",
            message: "已提供 pop_menu_icons，但 gen.ini 缺少 [LOGO] LAYOUT_NAME=logo，百度安卓不会加载自定义工具栏图标",
          })
          continue
        }
        const logoPath = `${theme}/skin/${orient}/${logoName}.ini`
        const logoFile = filesByPath.get(logoPath)
        if (!logoFile) {
          errors.push({
            path: logoPath,
            code: "toolbar_missing_logo_ini",
            message: `gen.ini 声明了 [LOGO] LAYOUT_NAME=${logoName}，但缺少 ${logoPath}（需包含 [GLOBAL] VERSION=1）`,
          })
          continue
        }
        if (IniDocument.parse(logoFile.text).get("GLOBAL", "VERSION")?.trim() !== "1") {
          errors.push({
            path: logoPath,
            code: "toolbar_logo_version_missing",
            message: `${logoPath} 缺少 [GLOBAL] VERSION=1，百度安卓 LogoLoader 不会加载 pop_menu_icons`,
          })
        }
      }
    }
  }

  // 4. default.css checks
  for (const file of snapshot.files) {
    if (!/default\.css$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text)
    const sections = doc.sections()
    if (sections.length && sections[0] !== "GLOBAL") {
      errors.push({ path: file.path, code: "css_global_not_first", message: "[GLOBAL] 必须位于 default.css 首节，否则真机可能空白" })
    }
    const styleIds = sections.flatMap((section) => /^STYLE(\d+)$/.test(section) ? [Number(section.slice(5))] : [])
    const maxStyle = styleIds.length ? Math.max(...styleIds) : 0
    const styleNum = Number(doc.get("GLOBAL", "STYLE_NUM"))
    if (maxStyle > 0 && (!Number.isInteger(styleNum) || styleNum < maxStyle)) {
      errors.push({
        path: file.path,
        code: "css_style_num_too_small",
        message: `[GLOBAL] STYLE_NUM=${doc.get("GLOBAL", "STYLE_NUM") ?? "缺失"} 小于最大样式编号 STYLE${maxStyle}`,
      })
    }
    const theme = file.path.split("/")[0]
    const localRes = file.path.slice(0, file.path.lastIndexOf("/")).toLowerCase()
    const sharedRes = `${theme}/skin/res`.toLowerCase()
    let fontWeightCount = 0
    for (const section of sections) {
      if (!/^STYLE\d+$/.test(section)) continue
      if (doc.get(section, "FONT_WEIGHT") !== undefined) fontWeightCount += 1
      for (const key of ["NM_IMG", "HL_IMG"] as const) {
        const ref = doc.get(section, key)
        if (!ref || !ref.includes(",")) continue
        const [name, tileStr] = ref.split(",").map((part) => part.trim())
        const tileId = Number(tileStr)
        if (!name || !Number.isInteger(tileId)) continue
        const slices = tilSlicesByPath.get(`${localRes}/${name.toLowerCase()}.til`) ?? tilSlicesByPath.get(`${sharedRes}/${name.toLowerCase()}.til`)
        if (slices && !slices.has(tileId)) {
          errors.push({ path: file.path, code: "css_missing_tile", message: `[${section}] ${key}=${ref} 引用的切片 IMG${tileId} 不存在` })
        }
      }
    }
    if (fontWeightCount > 0) {
      warnings.push({ path: file.path, code: "css_font_weight_unused", message: `有 ${fontWeightCount} 个样式含 FONT_WEIGHT（客户端不按字重解析）` })
    }
  }

  // 5. anim.ini checks
  for (const file of snapshot.files) {
    if (!/(?:^|\/)anim\.ini$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text)
    let maxAnim = 0
    for (const section of doc.sections()) {
      const match = /^ANIM(\d+)$/i.exec(section)
      if (!match) continue
      const id = Number(match[1])
      if (id > maxAnim) maxAnim = id
      const buildList = doc.get(section, "BUILD_LIST")?.trim()
      if (buildList) {
        const items = buildList.split(",").map((item) => item.trim()).filter(Boolean)
        const buildNum = Number(doc.get(section, "BUILD_NUM"))
        if (!Number.isInteger(buildNum) || buildNum !== items.length) {
          errors.push({
            path: file.path,
            code: "anim_build_num_mismatch",
            message: `[${section}] BUILD_NUM=${doc.get(section, "BUILD_NUM") ?? "缺失"} 与 BUILD_LIST 项数 (${items.length}) 不一致`,
          })
        }
      }
    }
    if (maxAnim > 0) {
      const animNum = Number(doc.get("GLOBAL", "ANIM_NUM"))
      if (!Number.isInteger(animNum) || animNum < maxAnim) {
        errors.push({
          path: file.path,
          code: "anim_num_too_small",
          message: `[GLOBAL] ANIM_NUM=${doc.get("GLOBAL", "ANIM_NUM") ?? "缺失"} 小于最大动画编号 ANIM${maxAnim}`,
        })
      }
    }
  }

  // 6. BDS 128 image file cap warning
  if (snapshot.format === "bds") {
    for (const theme of ["light", "dark"]) {
      const prefix = `${theme}/skin/res/`
      const count = snapshot.images.filter((img) => img.path.startsWith(prefix) && !img.path.slice(prefix.length).includes("/")).length
      if (count > MAX_BDS_IMAGES) {
        warnings.push({
          path: prefix,
          code: "bds_image_count_exceeds_128",
          message: `${theme} 主题根 res/ 有 ${count} 张 PNG，超过百度安卓 128 张上限（导出时会自动合图，建议尽量主动合图）`,
        })
      }
    }
  }

  return {
    ok: errors.length === 0,
    format: snapshot.format,
    errors,
    warnings,
    checked: { files: snapshot.files.length, images: snapshot.images.length },
  }
}
