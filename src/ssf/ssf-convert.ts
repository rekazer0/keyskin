// Entry points for Sogou skin documents and conversion, kept apart from the editor so they can be tested directly.

import { SkinArchive } from "../skin.ts"
import { SsfPackage, documentPackage } from "./ssf-package.ts"
export { documentPackage, ssfDocumentBytes } from "./ssf-package.ts"
export { ssfSkeleton } from "./ssf-skeleton.ts"

/** The Sogou canvas/BDI/BDS skeleton and the native BDA template. */
export type SsfTemplates = { bda: SkinArchive; sogou: SkinArchive }
type Converted = { bytes: Uint8Array; warnings: string[] }

/** 转换分几步：每步之间让出一帧，重活开始前先让进度框出现在屏幕上。 */
type ConversionReport = (fraction: number, detail: string) => Promise<void>

/** Converts an SSF document into a Baidu package of `format`. */
export async function convertSsfDocument(
  archive: SkinArchive,
  format: "bdi" | "bds" | "bda",
  templates: SsfTemplates,
  report: ConversionReport = async () => {},
): Promise<Converted> {
  const pkg = documentPackage(archive)
  const { SsfMotion } = await import("./ssf-motion.ts")
  const animated = new Map<import("./ssf-package.ts").SsfTheme, NonNullable<Awaited<ReturnType<typeof SsfMotion.animatedExport>>>>()
  for (const theme of pkg.themes.keys()) {
    const renderer = await SsfMotion.animatedExport(pkg, theme)
    if (renderer) animated.set(theme, renderer)
  }
  if (format === "bda") {
    await report(0.2, "正在转换按键样式…")
    const [{ convertSsfToBda }, { applySsfBacklightToBda, applySsfDecorationToBda, hasSsfBacklight }] = await Promise.all([
      import("./ssf-to-bda.ts"), import("./ssf-backlight-to-bda.ts"),
    ])
    const { archive: converted, warnings } = convertSsfToBda(pkg, templates.bda)
    const hasAnim = [...pkg.files.keys()].some(path => /(^|\/)anim\.ini$/i.test(path))
    const hasBacklight = hasSsfBacklight(pkg)
    const extraWarnings: string[] = []
    if (hasAnim) {
      await report(0.55, "正在转换按键动效…")
      const [{ convertSsfToBaidu }, { applyLegacyBaiduMotion }] = await Promise.all([
        import("./ssf-to-baidu.ts"), import("../legacy-to-bda-motion.ts"),
      ])
      const legacy = convertSsfToBaidu(pkg, templates.sogou, Number(pkg.resolution), "bds", false, { backlight: false, opening: false })
      await report(0.75, "正在写入动效配置…")
      extraWarnings.push(...legacy.warnings, ...applyLegacyBaiduMotion(legacy.archive, converted))
    }
    if (hasBacklight) {
      await report(0.85, "正在转换背光图片序列…")
      applySsfBacklightToBda(pkg, converted, extraWarnings)
    }
    if (animated.size) {
      await report(0.92, "正在转换动态装饰图片序列…")
      applySsfDecorationToBda(pkg, converted, animated, extraWarnings)
    }
    if (hasAnim || hasBacklight || animated.size) {
      return { bytes: converted.toBytes(), warnings: [...new Set([
        ...warnings.filter(warning => !warning.startsWith("按键动画（anim.ini）暂不转换")), ...extraWarnings,
      ])] }
    }
    return { bytes: converted.toBytes(), warnings }
  }
  await report(0.25, `正在转换为 ${format.toUpperCase()}…`)
  const [{ convertSsfToBaidu }, { syncKeyStateTips }, { adaptSsfNativeToolbar }, { parseSsfOpeningAnimation, parseSsfPopAnim }, { ssfPanelGif }] = await Promise.all([
    import("./ssf-to-baidu.ts"), import("./ssf-state-tips.ts"), import("./ssf-native-toolbar.ts"),
    import("./ssf-backlight.ts"), import("./ssf-baidu-frames.ts"),
  ])
  const panelGifs = new Map<string, Uint8Array>()
  for (const theme of pkg.themes.keys()) {
    const opening = parseSsfOpeningAnimation(pkg, theme)
    const pop = opening?.resolvedPath ? undefined : parseSsfPopAnim(pkg, theme)
    const path = opening?.resolvedPath ?? pop?.resolvedPath
    const source = path && /\.webp$/i.test(path) ? pkg.files.get(path) : undefined
    const gif = source && await ssfPanelGif(source, Boolean(pop && pop.loopCount < 0))
    if (path && gif) panelGifs.set(path, gif)
  }
  // Keep the SSF canvas geometry and artwork; the toolbar moves into Baidu's native F14 container and logo icons.
  const { archive: converted, warnings } = convertSsfToBaidu(pkg, templates.sogou, Number(pkg.resolution), format, true,
    { animated, panelGifs })
  syncKeyStateTips(converted)
  adaptSsfNativeToolbar(converted, pkg, format, warnings)
  if (format === "bds") for (const theme of pkg.themes.keys()) {
    const prefix = `${theme}/skin/`
    // Android reads anim.ini beside the direction-local stylesheet and can load its GIFs from shared res.
    for (const orientation of ["port", "land"]) {
      if (!converted.isText(`${prefix}${orientation}/gen.ini`)) continue
      for (const name of ["default.css", "anim.ini"]) {
        const shared = converted.getBytes(`${prefix}res/${name}`)
        const local = `${prefix}${orientation}/res/${name}`
        if (shared && !converted.getBytes(local)) converted.setBytes(local, shared)
      }
    }
  }
  await report(0.7, `正在打包 ${format.toUpperCase()} 皮肤…`)
  // Platform packaging also re-encodes the Sogou WAV key sounds into what the target IME plays.
  return { bytes: await converted.platformBytesAsync(format, warnings), warnings }
}

/** Reuse the BDA template for static appearance; map motion directly from the Baidu source. */
export async function convertLegacyToBda(archive: SkinArchive, template: SkinArchive): Promise<Converted> {
  const [{ convertBaiduToSsf }, { convertSsfToBda }, { applyLegacyBaiduMotion }] = await Promise.all([
    import("./baidu-to-ssf.ts"), import("./ssf-to-bda.ts"), import("../legacy-to-bda-motion.ts"),
  ])
  const ssf = await convertBaiduToSsf(archive, { animations: false })
  const bda = convertSsfToBda(await SsfPackage.open(ssf.bytes), template)
  const motionWarnings = applyLegacyBaiduMotion(archive, bda.archive)
  return { bytes: bda.archive.toBytes(), warnings: [...new Set([...ssf.warnings, ...bda.warnings, ...motionWarnings])] }
}

/** Converts any editable Baidu skin to `.ssf`; BDA goes through the official BDS base layout first. */
export async function exportSsf(archive: SkinArchive, bdaBase: SkinArchive | undefined, sogouTemplate?: SkinArchive): Promise<Converted> {
  // 官方骨架决定每个按键类的显示尺寸：按它缩图，包里不再存客户端用不到的分辨率。
  const { convertBaiduToSsf } = await import("./baidu-to-ssf.ts")
  const options = sogouTemplate ? { keySizes: (await import("./ssf-key-sizes.ts")).sogouKeySizes(sogouTemplate) } : undefined
  if (archive.format !== "bda") return convertBaiduToSsf(archive, options)
  if (!bdaBase) throw new Error("无法加载 BDA 官方基础布局")
  const { convertBdaArchive } = await import("../bda-convert.ts")
  const converted = convertBdaArchive(archive, bdaBase)
  const result = await convertBaiduToSsf(converted.archive, options)
  // BDA-only panels (split / one-handed landscape boards) have no Sogou counterpart either.
  const warnings = converted.warnings.filter((warning) => !warning.includes("没有 BDS/BDI 基础布局"))
  return { bytes: result.bytes, warnings: [...warnings, ...result.warnings] }
}
