import { strToU8 } from "fflate"
import { sameBytes } from "./bytes.ts"
import { bdaAppearancePath, bdaConfigPath, bdaLayoutDocument, bdaStyleID, bdaPanelKeyName, type BdaAnimation, type BdaImageAnimation, type BdaImageAtom, type BdaPanel, type BdaResource, type BdaStyleRef } from "./bda.ts"
import { bdaColorHex } from "./bda-resolver.ts"
import { decodeBdaAnimation, decodeBdaAppearance, decodeBdaSoundConfig } from "./bda-decode.ts"
import { encodeAnimatedGif } from "./gif-encode.ts"
import { decodePng } from "./png-codec.ts"
import { buildLegacyMotion, legacyMotionIni, legacyStyleProp, type LegacyMotionBinding, type LegacyStyleProp } from "./bda-motion.ts"
import { IniDocument } from "./ini.ts"
import { scaleIniDocument } from "./panel-tools.ts"
import { SkinArchive } from "./skin.ts"
import { soundPathForFilename } from "./sound-paths.ts"
import { isPng, pngSize } from "./png-size.ts"
import { resolveFontReference } from "./font-files.ts"

/** Sound styles sit above the image/color/text ranges used by bdaStyleID. */
const SOUND_STYLE_BASE = 4_000_000
/** 面板级动效目标在 BDA target 里的常见写法。 */
const PANEL_TARGETS = ["PANEL", "KEYBOARD", "KEYBOARD_BG", "BG", "SKIN"]
const CAND_TARGETS = ["CAND", "CANDIDATE", "CAND_BAR", "CANDIDATE_BAR", "CAND_BG"]
const HINT_TARGETS = ["HINT", "BUBBLE", "POPUP", "HINT_BG"]
const LIST_TARGETS = ["LIST", "CAND_LIST", "LIST_BG"]
const STYLE_REFERENCE = /(?:^|_)STYLE$|^FIRST_(?:BACK|FORE)$/

type BdaConversion = { archive: SkinArchive; warnings: string[] }

function staticResourceID(resourceID: string, animation: BdaAnimation): string {
  return animation.sequences.get(resourceID)?.frames.find((frame) => frame.resourceID)?.resourceID ?? resourceID
}

function sourceImage(
  source: SkinArchive,
  theme: string,
  orientation: string,
  resourceID: string,
): { id: string; bytes: Uint8Array } | undefined {
  const id = resourceID.replace(/\.png$/i, "")
  const paths = [
    `${theme}/skin/${orientation}/res/${id}.png`,
    `${theme}/skin/res/${id}.png`,
  ]
  const path = paths.find((candidate) => source.isImage(candidate))
  const bytes = path && source.getBytes(path)
  return bytes ? { id, bytes } : undefined
}

function tile(width: number, height: number, inner?: BdaImageAtom["innerRect"]): Uint8Array {
  return strToU8([
    "[GLOBAL]",
    "TILE_NUM=1",
    "",
    "[IMG1]",
    `SOURCE_RECT=0,0,${width},${height}`,
    ...(inner ? [`INNER_RECT=${inner.x},${inner.y},${inner.width},${inner.height}`] : []),
    "",
  ].join("\n"))
}

function applyKeySounds(document: IniDocument, sounds: Map<string, string>, fallback: string | undefined): void {
  if (fallback) document.set("PANEL", "SOUND_STYLE", fallback)
  for (const section of document.sections().filter((name) => /^KEY\d+$/.test(name))) {
    const style = [document.get(section, "CENTER"), document.get(section, "DOWN")]
      .filter((value): value is string => Boolean(value))
      .map((action) => sounds.get(bdaPanelKeyName(action)))
      .find(Boolean)
    if (style && style !== fallback) document.set(section, "SOUND_STYLE", style)
  }
}

/** The base layout still names the official skin's styles wherever the BDA sets none; those are not in the output. */
function dropUnknownStyles(document: IniDocument, styles: Map<string, string[]>): void {
  for (const { section, key, value } of document.entries()) {
    if (!STYLE_REFERENCE.test(key)) continue
    const ids = value.split(",").map((id) => id.trim())
    const kept = ids.map((id) => !/^[1-9]\d*$/.test(id) || styles.has(`[STYLE${id}]`))
    if (kept.every(Boolean)) continue
    if (!kept.some(Boolean)) { document.remove(section, key); continue }
    document.set(section, key, ids.filter((_, index) => kept[index]).join(","))
    const offsets = key === "FORE_STYLE" ? document.get(section, "FORE_OFFSET")?.split(";") : undefined
    if (offsets) document.set(section, "FORE_OFFSET", offsets.filter((_, index) => kept[index] ?? true).join(";"))
  }
}

/**
 * FORE_OFFSET is how the editor lays a BDA key's layers on the base layout; the legacy format only
 * places a layer through POS_TYPE, an index into gen.ini's [OFFSETn].
 */
function namedOffsets(documents: IniDocument[], general: IniDocument): void {
  const indexes = new Map<string, number>()
  let last = 0
  for (const section of general.sections()) {
    const index = Number(/^OFFSET(\d+)$/.exec(section)?.[1])
    if (!index) continue
    last = Math.max(last, index)
    const position = general.get(section, "POS")?.replace(/\s/g, "")
    if (position && !indexes.has(position)) indexes.set(position, index)
  }
  for (const document of documents) {
    for (const { section, key, value } of document.entries()) {
      if (key !== "FORE_OFFSET") continue
      const types = value.split(";").map((part) => {
        const position = part.replace(/\s/g, "")
        let index = indexes.get(position)
        if (!index) {
          index = ++last
          indexes.set(position, index)
          general.appendSection(`OFFSET${index}`, [{ key: "POS", value: position }])
        }
        return index
      })
      document.set(section, "POS_TYPE", types.join(","))
      document.remove(section, "FORE_OFFSET")
    }
  }
  if (last) general.set("PANEL", "OFFSET_NUM", String(last))
}

/** 面板级动效目标（面板、候选栏、气泡、列表）覆盖到的样式。 */
function panelMotionStyles(panelName: string, panel: BdaPanel | undefined, target: string): BdaStyleRef[] {
  if (!panel) return []
  const upper = target.toUpperCase()
  const styles: BdaStyleRef[] = []
  if (upper === panelName.toUpperCase() || PANEL_TARGETS.includes(upper)) {
    styles.push(panel.backStyle!, panel.wholeBackStyle!, panel.inputRegionBackStyle!)
  }
  if (CAND_TARGETS.includes(upper) && panel.cand) {
    styles.push(panel.cand.candBarStyle!, panel.cand.candOnBarStyle!, panel.cand.cellBackStyle!)
  }
  if (HINT_TARGETS.includes(upper)) {
    for (const hint of panel.hints.values()) styles.push(hint.backStyle!, hint.barStyle!, hint.cellStyle!)
  }
  if (LIST_TARGETS.includes(upper)) {
    for (const list of panel.lists.values()) styles.push(list.backStyle!, list.cellBackStyle!, list.cellForeStyle!)
  }
  return styles.filter((style): style is BdaStyleRef => Boolean(style))
}

/** 旧版 default.css 是主题共享的：同一样式被横竖屏写了不同动效时保留第一份并提示。 */
function appendMotionRefs(
  themeStyles: Map<string, string[]>,
  motionRefs: Map<string, Map<LegacyStyleProp, number>>,
  conflicts: Set<string>,
  theme: string,
  warnings: string[],
): void {
  for (const [styleID, refs] of motionRefs) {
    const lines = themeStyles.get(`[STYLE${styleID}]`)
    if (!lines) continue
    for (const [prop, animation] of refs) lines.push(`${prop}=${animation}`)
  }
  if (conflicts.size) warnings.push(`${theme} 的横竖屏有 ${conflicts.size} 个样式动效不同，已分别保存在方向资源目录`)
}

export function convertBdaArchive(source: SkinArchive, base: SkinArchive, format: "bdi" | "bds" = "bds"): BdaConversion {
  if (source.format !== "bda") throw new Error("只能转换 BDA 皮肤")
  const sourceNames = source.names()
  const baseNames = base.names()
  const output = new Map<string, Uint8Array>()
  const warnings: string[] = []
  for (const path of ["Info.txt", "demo.png"]) {
    const bytes = source.getBytes(path)
    if (bytes) output.set(path, bytes)
  }

  for (const theme of ["light", "dark"] as const) {
    const soundStyles = new Map<string, string>()
    // Both orientations share the theme's default.css; BDA style keys are global, so they merge.
    const themeStyles = new Map<string, string[]>()
    // 旧版通过 CSS 样式的 PRESS_ANIM/SHOW_ANIM… 引用 anim.ini，样式在主题内共享。
    const motionRefs = new Map<string, Map<LegacyStyleProp, number>>()
    const motionConflicts = new Set<string>()
    let directionRefs = new Map<string, Map<LegacyStyleProp, number>>()
    const addMotionRef = (ref: BdaStyleRef | undefined, prop: LegacyStyleProp, animation: number) => {
      if (!ref) return
      const styleID = bdaStyleID(ref)
      const local = directionRefs.get(styleID) ?? new Map<LegacyStyleProp, number>()
      if (!local.has(prop)) local.set(prop, animation)
      directionRefs.set(styleID, local)
      const props = motionRefs.get(styleID) ?? new Map<LegacyStyleProp, number>()
      const existing = props.get(prop)
      if (existing === undefined) props.set(prop, animation)
      else if (existing !== animation) motionConflicts.add(`${styleID}:${prop}`)
      motionRefs.set(styleID, props)
    }
    for (const name of ["Info.txt", "demo.png"] as const) {
      const bytes = source.getBytes(`${theme}/skin/${name}`) ?? source.getBytes(name)
      if (bytes) output.set(`${theme}/skin/${name}`, bytes)
    }
    for (const orientation of ["port", "land"] as const) {
      const appearancePath = bdaAppearancePath(source, theme, orientation)
      const appearanceBytes = appearancePath && source.getBytes(appearancePath)
      if (!appearanceBytes) continue
      const appearance = decodeBdaAppearance(appearanceBytes)
      directionRefs = new Map()
      const directionStyles = new Map<string, string[]>()
      const animationPath = bdaConfigPath(source, theme, orientation, "animation")
      const animationBytes = animationPath && source.getBytes(animationPath)
      const animation = animationBytes
        ? decodeBdaAnimation(animationBytes)
        : { targets: [], sequences: new Map(), bindings: new Map(), targetBindings: new Map(), effects: new Map() }

      // Key name -> sound style ID; the target platform's own sound map wins, the other is a fallback.
      const keySounds = new Map<string, string>()
      const soundConfigPath = bdaConfigPath(source, theme, orientation, "sound")
        ?? bdaConfigPath(source, theme, orientation === "port" ? "land" : "port", "sound")
      const soundBytes = soundConfigPath && source.getBytes(soundConfigPath)
      if (soundBytes) {
        const config = decodeBdaSoundConfig(soundBytes)
        const sounds = (format === "bdi" ? [config.iosKeySounds, config.keySounds] : [config.keySounds, config.iosKeySounds])
          .find((map) => map.size) ?? new Map()
        for (const [key, resource] of sounds) {
          const path = resource.resourceID
            ? soundPathForFilename(sourceNames, theme, orientation, resource.resourceID)
            : undefined
          const bytes = path && source.getBytes(path)
          if (!path || !bytes) {
            warnings.push(`${theme}/${orientation} 的按键音 ${resource.resourceID || key} 缺少音频文件，已跳过`)
            continue
          }
          const originalName = path.split("/").pop()!
          let filename = originalName
          let suffix = 0
          while (output.has(`${theme}/skin/res/${filename}`)) {
            const existing = output.get(`${theme}/skin/res/${filename}`)!
            if (sameBytes(existing, bytes)) break
            filename = originalName.replace(/(\.[^.]+)$/, `_${orientation}_${++suffix}$1`)
          }
          let styleID = soundStyles.get(filename)
          if (!styleID) {
            styleID = String(SOUND_STYLE_BASE + soundStyles.size)
            soundStyles.set(filename, styleID)
          }
          output.set(`${theme}/skin/res/${filename}`, bytes)
          keySounds.set(key, styleID)
        }
      }
      // Only `default` applies to every key; any other entry (e.g. KEY_DELETE) is that key's own.
      const defaultSound = keySounds.get("default")

      const basePrefix = `light/skin/${orientation}/`
      const targetPrefix = `${theme}/skin/${orientation}/`
      // The base layout is drawn at its own width; BDA styles (font sizes, offsets) are in design-width units.
      const baseWidth = base.isText(`${basePrefix}gen.ini`)
        ? Number(IniDocument.parse(base.getText(`${basePrefix}gen.ini`)).get("PANEL", "SIZE")?.split(",")[0])
        : 0
      const ratio = appearance.designWidth && baseWidth ? appearance.designWidth / baseWidth : 1
      const baseDocument = (path: string) => {
        const document = IniDocument.parse(base.getText(path))
        return ratio === 1 ? document : scaleIniDocument(document, ratio, ratio)
      }
      // gen.ini, candidate bars and bubbles are shared by every panel: they take the main keyboard's styles.
      const sharedPanel = ["py_26", "py_9", "en_26", ...appearance.panels.keys()]
        .find((name) => appearance.panels.get(name)?.cand?.candBarStyle) ?? appearance.panels.keys().next().value
      const documents = new Map<string, IniDocument>()
      for (const path of baseNames) {
        if (!path.startsWith(basePrefix) || path.slice(basePrefix.length).includes("/")) continue
        const name = path.slice(basePrefix.length)
        if (name !== "gen.ini" && /\.ini$/i.test(name)) continue
        if (base.isText(path)) {
          documents.set(`${targetPrefix}${name}`, sharedPanel ? bdaLayoutDocument(baseDocument(path), appearance, sharedPanel) : baseDocument(path))
          continue
        }
        const bytes = base.getBytes(path)
        if (bytes) output.set(`${targetPrefix}${name}`, bytes)
      }
      // 动效目标要按导出后的布局段落解析，保留文档以便后面套用绑定。
      const layouts: Array<{ document: IniDocument; panelName: string }> = []
      for (const layout of appearance.panels.keys()) {
        const path = `${basePrefix}${layout}.ini`
        if (!base.isText(path)) {
          warnings.push(`${theme}/${orientation} 的 ${layout} 面板没有 BDS/BDI 基础布局，已跳过`)
          continue
        }
        const document = bdaLayoutDocument(baseDocument(path), appearance, layout)
        if (keySounds.size) applyKeySounds(document, keySounds, defaultSound)
        documents.set(`${targetPrefix}${layout}.ini`, document)
        layouts.push({ document, panelName: layout })
      }

      const addStyle = (header: string, lines: string[]) => {
        directionStyles.set(header, [...lines])
        // Each orientation reads its own default.css, so a style that differs between them loses nothing.
        if (!themeStyles.has(header)) themeStyles.set(header, lines)
      }
      const copied = new Map<string, string>()
      const imageSpec = (atom: BdaImageAtom | undefined): string | undefined => {
        const original = atom?.resource?.resourceID
        if (!original) return
        const resourceID = staticResourceID(original, animation)
        const image = sourceImage(source, theme, orientation, resourceID)
        if (!image) { warnings.push(`${theme}/${orientation} 缺少图片：${resourceID}`); return }
        const key = `${image.id}:${JSON.stringify(atom?.innerRect)}`
        let name = copied.get(key)
        if (!name) {
          const size = pngSize(image.bytes)
          if (!size) throw new Error("BDA 资源不是有效的 PNG")
          const til = tile(size[0], size[1], atom?.innerRect)
          name = image.id
          let suffix = 0
          const different = (path: string, bytes: Uint8Array) => {
            const existing = output.get(path)
            return existing !== undefined && !sameBytes(existing, bytes)
          }
          while (different(`${theme}/skin/res/${name}.png`, image.bytes) || different(`${theme}/skin/res/${name}.til`, til)) name = `${image.id}_${orientation}_${++suffix}`
          output.set(`${theme}/skin/res/${name}.png`, image.bytes)
          output.set(`${theme}/skin/res/${name}.til`, til)
          copied.set(key, name)
        }
        return `${name},1`
      }
      // 粒子动效的图片在旧版里必须指向 [STYLE*] 的 NM_IMG：优先复用外观里同图样式，否则新建样式。
      let nextParticleKey = Math.max(0, ...appearance.imageStyles.keys()) + 1
      const existingResourceStyles = new Map<string, number>()
      for (const [styleKey, style] of appearance.imageStyles) {
        const resId = style.normalImage?.resource?.resourceID
        if (resId && !existingResourceStyles.has(resId)) existingResourceStyles.set(resId, Number(bdaStyleID({ type: "image", key: styleKey })))
      }
      const particleStyles = new Map<string, number>()
      const particleStyle = (resource: BdaResource): number | undefined => {
        const resourceID = resource.resourceID
        if (!resourceID) return
        const existing = existingResourceStyles.get(resourceID)
        if (existing !== undefined) return existing
        const cached = particleStyles.get(resourceID)
        if (cached !== undefined) return cached
        const spec = imageSpec({ resource })
        if (!spec) return
        const styleID = Number(bdaStyleID({ type: "image", key: nextParticleKey++ }))
        addStyle(`[STYLE${styleID}]`, [`NM_IMG=${spec}`])
        particleStyles.set(resourceID, styleID)
        return styleID
      }
      const animationFile = (resource: BdaResource): string | undefined => {
        const name = (resource.resourceID ?? "").split("/").pop() ?? ""
        if (!/\.gif$/i.test(name)) return
        const paths = [`${theme}/skin/${orientation}/res/${name}`, `${theme}/skin/res/${name}`]
        const path = paths.find(candidate => source.getBytes(candidate))
        const bytes = path && source.getBytes(path)
        if (!bytes) return
        output.set(`${targetPrefix}res/${name}`, bytes)
        return name
      }

      for (const [key, style] of appearance.imageStyles) {
        const normal = imageSpec(style.normalImage)
        const highlighted = imageSpec(style.highlightImage) ?? normal
        addStyle(`[STYLE${bdaStyleID({ type: "image", key })}]`, [
          ...(normal ? [`NM_IMG=${normal}`] : []),
          ...(highlighted ? [`HL_IMG=${highlighted}`] : []),
        ])
      }
      for (const [key, style] of appearance.colorStyles) {
        addStyle(`[STYLE${bdaStyleID({ type: "color", key })}]`, [
          `NM_COLOR=${bdaColorHex(style.normalColor ?? 0)}`,
          `HL_COLOR=${bdaColorHex(style.highlightColor ?? style.normalColor ?? 0)}`,
        ])
      }
      // Only a key's own text is its label; a list, candidate or bubble style's text is a sample of the cells it styles.
      const labelStyles = new Set([...appearance.panels.values()]
        .flatMap((panel) => [...panel.keys.values(), ...(panel.cand?.candKeys.values() ?? [])])
        .flatMap((key) => key.foreStyles)
        .filter((ref) => ref.type === "text")
        .map((ref) => ref.key))
      for (const [key, style] of appearance.textStyles) {
        const reference = style.resource?.resourceID || style.fontName
        const path = reference && resolveFontReference(sourceNames, reference, [
          `${theme}/skin/${orientation}/res`, `${theme}/skin/res`, `${theme}/skin`,
        ], { extensions: true })
        let fontName = style.fontName
        if (path) {
          const bytes = source.getBytes(path)!
          const original = path.split("/").pop()!
          fontName = original
          let suffix = 0
          while (output.has(`${theme}/skin/res/${fontName}`)) {
            const existing = output.get(`${theme}/skin/res/${fontName}`)!
            if (sameBytes(existing, bytes)) break
            fontName = original.replace(/(\.[^.]+)$/, `_${orientation}_${++suffix}$1`)
          }
          output.set(`${theme}/skin/res/${fontName}`, bytes)
        } else if (style.resource?.resourceID) warnings.push(`${theme}/${orientation} 缺少字体：${reference}`)
        addStyle(`[STYLE${bdaStyleID({ type: "text", key })}]`, [
          // A BDA text style carries the label itself; legacy styles keep it in SHOW.
          ...(style.contentText && labelStyles.has(key) && !/[\r\n]/.test(style.contentText) ? [`SHOW=${style.contentText}`] : []),
          ...(fontName ? [`FONT_NAME=${fontName}`] : []),
          ...(style.fontSize ? [`FONT_SIZE=${style.fontSize}`] : []),
          `NM_COLOR=${bdaColorHex(style.normalColor ?? 0)}`,
          `HL_COLOR=${bdaColorHex(style.highlightColor ?? style.normalColor ?? 0)}`,
        ])
      }

      const convertedSequences = new Set<string>()
      const sequenceGif = (effect: BdaImageAnimation): string | undefined => {
        const frames: Array<{ image: ReturnType<typeof decodePng>; delayMs: number }> = []
        for (const frame of effect.sequence.frames) {
          const id = frame.resourceID?.trim()
          if (!id) continue
          const file = id.replace(/\.png$/i, "")
          const path = [
            `${theme}/skin/${orientation}/res/${id}`,
            `${theme}/skin/res/${id}`,
            `${theme}/skin/${orientation}/res/${file}.png`,
            `${theme}/skin/res/${file}.png`,
          ].find((candidate) => source.getBytes(candidate))
          const bytes = path && source.getBytes(path)
          if (!bytes || !isPng(bytes)) continue
          try {
            frames.push({ image: decodePng(bytes), delayMs: Math.max(16, frame.duration ?? 33) })
          } catch {
            // Skip malformed frame.
          }
        }
        if (!frames.length) return
        const safeName = effect.key.replace(/[^a-z0-9_-]/gi, "_").toLowerCase()
        const filename = `bda_seq_${safeName}.gif`
        const gifBytes = encodeAnimatedGif(frames, { maxSize: 180 })
        output.set(`${targetPrefix}res/${filename}`, gifBytes)
        output.set(`${theme}/skin/res/${filename}`, gifBytes)
        convertedSequences.add(effect.key)
        return filename
      }
      const motion = buildLegacyMotion(animation, { imageStyle: particleStyle, animationPath: animationFile, sequenceGif, randomize: format === "bds" })
      for (const warning of motion.warnings) warnings.push(`${theme}/${orientation}：${warning}`)
      const motionIni = legacyMotionIni(motion)
      if (motionIni) output.set(`${targetPrefix}res/anim.ini`, strToU8(motionIni))
      if (bdaConfigPath(source, theme, orientation, "lightAnimation")) {
        warnings.push(`${theme}/${orientation} 的轻量动画（lightAnimationConfig）旧版没有对应格式，已跳过`)
      }
      const unconvertedSequences = [...animation.sequences.keys()].filter((key) => !convertedSequences.has(key))
      if (unconvertedSequences.length) {
        warnings.push(`${theme}/${orientation} 的 ${unconvertedSequences.length} 个序列帧动画已降级为首帧静态图`)
      }

      // 预索引布局中的按键目标，避免每条动效绑定重复遍历所有布局和段。
      const keysByTarget = new Map<string, Array<{ backStyle?: BdaStyleRef; foreStyles: BdaStyleRef[] }>>()
      const mainKeys: Array<{ backStyle?: BdaStyleRef; foreStyles: BdaStyleRef[] }> = []
      const functionKeys: Array<{ backStyle?: BdaStyleRef; foreStyles: BdaStyleRef[] }> = []
      if (motion.bindings.length) {
        for (const { document, panelName } of layouts) {
          const panel = appearance.panels.get(panelName)
          if (!panel) continue
          for (const section of document.sectionSet()) {
            if (!/^(?:KEY|TIP)\d+$/.test(section)) continue
            const center = document.get(section, "CENTER")
            const down = document.get(section, "DOWN")
            const actions: string[] = []
            if (center) actions.push(center)
            if (down) actions.push(down)
            const names = actions.map((action) => bdaPanelKeyName(action))
            const key = names.map((name) => panel.keys.get(name)).find(Boolean)
            if (!key) continue
            const targets = new Set<string>([section.toUpperCase()])
            for (const a of actions) targets.add(a.toUpperCase())
            for (const n of names) targets.add(n.toUpperCase())
            for (const t of targets) {
              const bucket = keysByTarget.get(t)
              if (bucket) bucket.push(key)
              else keysByTarget.set(t, [key])
            }
            const main = names.some((name) => /^KEY_[A-Z0-9']$/i.test(name))
            ;(main ? mainKeys : functionKeys).push(key)
          }
        }
      }
      // 把 BDA 的目标/作用域绑定到旧版 CSS 用到的样式上。
      const applyBinding = (binding: LegacyMotionBinding): boolean => {
        const prop = legacyStyleProp(binding.event)
        if (!prop) return false
        const upper = binding.target.trim().toUpperCase()
        let matched = false
        for (const [panelName, panel] of appearance.panels) {
          const panelStyles = panelMotionStyles(panelName, panel, binding.target)
          if (panelStyles.length) matched = true
          for (const style of panelStyles) addMotionRef(style, prop, binding.animation)
        }
        const direct = keysByTarget.get(upper)
        const semanticList = upper === "MAIN_KEY" ? mainKeys : upper === "FUNCTION_KEY" ? functionKeys : undefined
        const applyToKeys = (list: Array<{ backStyle?: BdaStyleRef; foreStyles: BdaStyleRef[] }> | undefined) => {
          if (!list?.length) return
          matched = true
          for (let i = 0; i < list.length; i++) {
            const key = list[i]
            if (binding.scope === 0) {
              for (const style of key.foreStyles) addMotionRef(style, prop, binding.animation)
            } else if (binding.scope === 1) {
              addMotionRef(key.backStyle, prop, binding.animation)
            } else {
              addMotionRef(key.backStyle, prop, binding.animation)
              for (const style of key.foreStyles) addMotionRef(style, prop, binding.animation)
            }
          }
        }
        applyToKeys(direct)
        if (semanticList && semanticList !== direct) applyToKeys(semanticList)
        return matched
      }
      const unmatched = new Set<string>()
      for (const binding of motion.bindings) {
        if (!applyBinding(binding)) unmatched.add(binding.target)
      }
      if (unmatched.size) {
        warnings.push(`${theme}/${orientation} 的动效目标 ${[...unmatched].join("、")} 在导出布局里找不到对应按键或样式，已跳过`)
      }
      for (const [filename, styleID] of soundStyles) directionStyles.set(`[STYLE${styleID}]`, [`PRESS_SOUND_PATH=${filename}`])
      for (const document of documents.values()) dropUnknownStyles(document, directionStyles)
      const general = documents.get(`${targetPrefix}gen.ini`)
      if (general) namedOffsets([...documents.values()], general)
      for (const [path, document] of documents) output.set(path, strToU8(document.toString()))
      appendMotionRefs(directionStyles, directionRefs, new Set(), theme, warnings)
      const localSections = [...directionStyles].flatMap(([header, lines]) => [header, ...lines, ""])
      output.set(`${targetPrefix}res/default.css`, strToU8(`[GLOBAL]\nSTYLE_NUM=${directionStyles.size}\n\n${localSections.join("\n")}`))
    }
    if (!themeStyles.size && !soundStyles.size) continue
    for (const [filename, styleID] of soundStyles) themeStyles.set(`[STYLE${styleID}]`, [`PRESS_SOUND_PATH=${filename}`])
    appendMotionRefs(themeStyles, motionRefs, motionConflicts, theme, warnings)
    const sections = [...themeStyles].flatMap(([header, lines]) => [header, ...lines, ""])
    output.set(`${theme}/skin/res/default.css`, strToU8(`[GLOBAL]\nSTYLE_NUM=${themeStyles.size}\n\n${sections.join("\n")}`))
  }

  if (!output.size) throw new Error("BDA 中没有可转换的外观配置")
  return { archive: SkinArchive.fromFiles(output), warnings }
}
