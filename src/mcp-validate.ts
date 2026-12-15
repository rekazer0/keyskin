import { IniDocument, layerSlots } from "./ini.ts"
import type { McpSkinSnapshot } from "./mcp-bridge.ts"
import { pngSize } from "./png-size.ts"
import { foregroundLayerRect } from "./preview-draw.ts"
import { isFullPanelPreviewItem, isLayeredKey, offsetFromSection, paddedRect, previewItems, type Rect } from "./preview-items.ts"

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

  if (snapshot.format === "ssf") {
    const themeFile = filesByPath.get("phoneTheme.ini")
    if (themeFile) {
      const doc = IniDocument.parse(themeFile.text)
      if (!doc.get("General", "skin_name")?.trim()) {
        warnings.push({ path: themeFile.path, code: "info_missing_name", message: "phoneTheme.ini 的 [General] 缺少 skin_name（皮肤名称）" })
      }
      if (!doc.get("General", "skin_author")?.trim()) {
        warnings.push({ path: themeFile.path, code: "info_missing_author", message: "phoneTheme.ini 的 [General] 缺少 skin_author（作者信息）" })
      }
    }
  } else if (snapshot.format === "sxi") {
    const infoFile = filesByPath.get("skin.json/info")
    if (infoFile) {
      try {
        const info = JSON.parse(infoFile.text) as Record<string, unknown>
        if (typeof info?.name !== "string" || !info.name.trim()) {
          warnings.push({ path: infoFile.path, code: "info_missing_name", message: "skin.json/info 缺少 name（皮肤名称）" })
        }
        if (typeof info?.author !== "string" || !info.author.trim()) {
          warnings.push({ path: infoFile.path, code: "info_missing_author", message: "skin.json/info 缺少 author（作者信息）" })
        }
      } catch {
        // invalid_json already reported above
      }
    }
  }

  if (snapshot.format !== "bdi" && snapshot.format !== "bds" && snapshot.format !== "bda") {
    return {
      ok: errors.length === 0,
      format: snapshot.format,
      errors,
      warnings,
      checked: { files: snapshot.files.length, images: snapshot.images.length },
    }
  }

  const iniPolicy = snapshot.format === "bds" ? "bds" : "first"

  // 1. Info.txt (BDI / BDS / BDA)
  const infoDocs: Array<{ path: string; name: string; author: string }> = []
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
    const parsed = IniDocument.parse(file.text, iniPolicy)
    const name = parsed.get("", "Name")?.trim() ?? ""
    const author = parsed.get("", "Author")?.trim() ?? ""
    infoDocs.push({ path: file.path, name, author })
    if (!name) {
      warnings.push({ path: file.path, code: "info_missing_name", message: "Info.txt 缺少 Name（皮肤名称）" })
    } else if (/\.(?:bds|bdi|bda)$/i.test(name)) {
      warnings.push({ path: file.path, code: "info_name_extension", message: `Name="${name}" 包含文件后缀，建议只写展示名称` })
    }
    if (!author) {
      warnings.push({ path: file.path, code: "info_missing_author", message: "Info.txt 缺少 Author（作者信息）" })
    }
  }
  if (infoDocs.length > 1) {
    const [first, ...rest] = infoDocs
    for (const other of rest) {
      if ((first.name && other.name && first.name !== other.name) || (first.author && other.author && first.author !== other.author)) {
        warnings.push({
          path: other.path,
          code: "info_theme_mismatch",
          message: `${other.path} 的 Name/Author 与 ${first.path} 不一致，建议保持多份 Info.txt 同步`,
        })
      }
    }
  }

  if (snapshot.format === "bda") {
    return {
      ok: errors.length === 0,
      format: snapshot.format,
      errors,
      warnings,
      checked: { files: snapshot.files.length, images: snapshot.images.length },
    }
  }

  // 2. .til slicing & PNG bounds
  const tilSlicesByPath = new Map<string, Set<number>>()
  const tilRectsByPath = new Map<string, Map<number, [number, number, number, number]>>()
  for (const file of snapshot.files) {
    if (!/\.til$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text, iniPolicy)
    const isToolbar = /\/logo\/pop_menu_icons\.til$/i.test(file.path)
    const pngPath = file.path.replace(/\.til$/i, ".png")
    const png = imagesByPath.get(pngPath)
    const dims = png ? pngSize(png.bytes) : undefined
    const slices = new Set<number>()
    const rects = new Map<number, [number, number, number, number]>()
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
      rects.set(index, source)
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
    tilRectsByPath.set(file.path.toLowerCase(), rects)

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
        const gen = IniDocument.parse(genFile.text, iniPolicy)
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
        if (IniDocument.parse(logoFile.text, iniPolicy).get("GLOBAL", "VERSION")?.trim() !== "1") {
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
  const cssByPath = new Map<string, IniDocument>()
  for (const file of snapshot.files) {
    if (!/default\.css$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text, iniPolicy)
    cssByPath.set(file.path.toLowerCase(), doc)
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
    const doc = IniDocument.parse(file.text, iniPolicy)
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

  // 5b. gen.ini OFFSET_NUM checks
  const genByDir = new Map<string, IniDocument>()
  for (const file of snapshot.files) {
    if (!/(?:^|\/)gen\.ini$/i.test(file.path)) continue
    const doc = IniDocument.parse(file.text, iniPolicy)
    const dir = file.path.slice(0, file.path.lastIndexOf("/") + 1).toLowerCase()
    genByDir.set(dir, doc)
    let maxOffset = 0
    for (const section of doc.sections()) {
      const match = /^OFFSET(\d+)$/i.exec(section)
      if (match) maxOffset = Math.max(maxOffset, Number(match[1]))
    }
    if (maxOffset > 0) {
      const rawOffsetNum = doc.get("PANEL", "OFFSET_NUM")
      const offsetNum = Number(rawOffsetNum)
      if (rawOffsetNum !== undefined && (!Number.isInteger(offsetNum) || offsetNum < maxOffset)) {
        errors.push({
          path: file.path,
          code: "gen_offset_num_too_small",
          message: `[PANEL] OFFSET_NUM=${rawOffsetNum} 小于最大偏移编号 OFFSET${maxOffset}，百度安卓不会加载超出编号的偏移`,
        })
      }
    }
  }

  // 5c. Layout STAT_STYLE/TIP shadowing and BDS cross-key Z-order occlusion checks
  const VOICE_STATES = new Set([34, 36, 37])
  const ACTION_STATES = new Set([4, 17, 21, 23, 27])
  const overlap = (a: Rect, b: Rect) =>
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 2 &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 2

  for (const file of snapshot.files) {
    const layoutMatch = /^(.*?)(port|land)\/(?!gen\.ini$|logo\.ini$)[^/]+\.ini$/i.exec(file.path)
    if (!layoutMatch) continue
    const doc = IniDocument.parse(file.text, iniPolicy)
    if (!doc.hasSection("PANEL")) continue
    const sections = doc.sections()
    const keySections = sections.filter((section) => /^KEY\d+$/i.test(section))
    if (!keySections.length) continue

    // STAT_STYLE / TIP shadowing check
    for (const section of keySections) {
      const stat = doc.get(section, "STAT_STYLE")
      if (!stat) continue
      const pairs = [...stat.matchAll(/(?:^|\|)\s*S(\d+)_(\d+)\s*(?=\||$)/g)]
        .map((match) => ({ state: Number(match[1]), tip: `TIP${match[2]}` }))
        .filter(({ tip }) => doc.hasSection(tip))
      if (!pairs.length) continue

      const voiceTips = pairs.filter(({ state }) => VOICE_STATES.has(state))
      const voiceStates = new Set(voiceTips.map(({ state }) => state))
      const keyBack = doc.get(section, "BACK_STYLE")?.split(",")[0]?.trim()
      if (voiceStates.has(34) && voiceStates.has(36)) {
        const tips = [...new Set(voiceTips.map(({ tip }) => tip))]
        const tipBacks = tips.map((tip) => doc.get(tip, "BACK_STYLE")?.split(",")[0]?.trim())
        if (keyBack && tipBacks.every(Boolean) && !tipBacks.includes(keyBack)) {
          warnings.push({
            path: file.path,
            code: "stat_style_tip_shadows_key",
            message: `[${section}] 的 BACK_STYLE=${keyBack} 被常驻空格状态 ${tips.join("/")} 的 BACK_STYLE 完全覆盖，真机不会生效，请同步更新对应 TIP 节`,
          })
        }
        const keyFores = layerSlots(doc.get(section, "FORE_STYLE")).filter((id) => id && id !== "0")
        const tipForeLists = tips.map((tip) => doc.get(tip, "FORE_STYLE"))
        if (keyFores.length && tipForeLists.every((value) => value !== undefined)) {
          const tipForeUnion = new Set(tipForeLists.flatMap((value) => layerSlots(value).filter((id) => id && id !== "0")))
          const shadowed = keyFores.filter((id) => !tipForeUnion.has(id))
          if (shadowed.length) {
            warnings.push({
              path: file.path,
              code: "stat_style_tip_shadows_key",
              message: `[${section}] 的前景 STYLE${shadowed.join("/STYLE")} 未同步到常驻状态 ${tips.join("/")} 的 FORE_STYLE，真机和预览都会被覆盖隐藏`,
            })
          }
        }
      }

      const actionTips = [...new Set(pairs.filter(({ state }) => ACTION_STATES.has(state)).map(({ tip }) => tip))]
      if (keyBack && actionTips.length >= 2) {
        const tipBacks = actionTips.map((tip) => doc.get(tip, "BACK_STYLE")?.split(",")[0]?.trim())
        if (tipBacks.every(Boolean) && !tipBacks.includes(keyBack)) {
          warnings.push({
            path: file.path,
            code: "stat_style_tip_shadows_key",
            message: `[${section}] 的 BACK_STYLE=${keyBack} 未同步到输入状态 ${actionTips.join("/")}（搜索/发送/完成等），在对应输入框下会回退原样式`,
          })
        }
      }
    }

    // BDS cross-key foreground occlusion by higher-numbered KEYm
    if (snapshot.format !== "bds") continue
    const [, root, orient] = layoutMatch
    const dir = `${root}${orient}/`.toLowerCase()
    const genDoc = genByDir.get(dir)
    const size = (doc.get("PANEL", "SIZE") || genDoc?.get("PANEL", "SIZE"))?.split(",").map(Number)
    const panelW = size?.[0] && Number.isFinite(size[0]) ? size[0] : 1080
    const panelH = size?.[1] && Number.isFinite(size[1]) ? size[1] : 585
    const localRes = `${root}${orient}/res`.toLowerCase()
    const sharedRes = `${root}res`.toLowerCase()
    const css = cssByPath.get(`${localRes}/default.css`) ?? cssByPath.get(`${sharedRes}/default.css`)
    if (!css) continue

    const parsedKeys = previewItems(doc, panelW, panelH, genDoc, false, true)
      .filter((item) => /^KEY(\d+)$/i.test(item.section) && item.rect.y < panelH && !isFullPanelPreviewItem(item, panelW, panelH))
    const stackedS0 = parsedKeys.some(isLayeredKey)
    if (stackedS0) continue

    const numbered = parsedKeys.map((item) => ({ item, num: Number(item.section.slice(3)) }))
    for (const { item: key, num } of numbered) {
      const area = paddedRect(key)
      for (const [slot, styleId] of key.foreStyles.entries()) {
        if (!styleId || styleId === "0") continue
        const ref = css.get(`STYLE${styleId}`, "NM_IMG")
        if (!ref || !ref.includes(",")) continue
        const [name, tileStr] = ref.split(",").map((part) => part.trim())
        const tileId = Number(tileStr)
        if (!name || !Number.isInteger(tileId)) continue
        const sourceRect = tilRectsByPath.get(`${localRes}/${name.toLowerCase()}.til`)?.get(tileId)
          ?? tilRectsByPath.get(`${sharedRes}/${name.toLowerCase()}.til`)?.get(tileId)
        if (!sourceRect) continue
        const offset = key.foreOffsets[slot] ?? offsetFromSection(genDoc, `OFFSET${key.positionTypes[slot] ?? ""}`, area)
        const dest = foregroundLayerRect(area, sourceRect, offset)
        const overflows = dest.x < key.rect.x - 2 || dest.y < key.rect.y - 2
          || dest.x + dest.width > key.rect.x + key.rect.width + 2
          || dest.y + dest.height > key.rect.y + key.rect.height + 2
        if (!overflows) continue
        const occluders = numbered
          .filter(({ item: other, num: otherNum }) => otherNum > num && overlap(dest, other.rect))
          .map(({ item: other }) => other.section)
        if (occluders.length) {
          warnings.push({
            path: file.path,
            code: "cross_key_fore_occluded",
            message: `[${key.section}] 的跨键前景 STYLE${styleId} 溢出到更高编号按键 ${occluders.join("、")}，百度安卓按编号升序绘制会被其遮挡；建议改挂到编号更大的键上`,
          })
        }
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
