import { appState } from "./state"
import { acceptDowngrade, conversionProgress, logShareExport, percentProgress, showFileOperationProgress, updateFileOperationProgress, waitForInterfacePaint } from "./file-operations"
import { type ExportFormat, summarizeWarnings } from "../export"
import { bdaCompatibilityWarnings, convertBdaPlatform, type BdaPlatform } from "../bda-platform"
import { SkinArchive } from "../skin.ts"
import { clientLog } from "../client-log"
import { bakeExportedFonts } from "./font-bake-export"
import { completeBdsPackage } from "../bds-package"
import { composeAtlasPng } from "../png-codec"
import { convertLegacyToBda, convertSsfDocument, exportSsf } from "../ssf/ssf-convert"
import { ssfTemplates } from "./ssf-preview"
import { loadSogouTemplate } from "./sogou-template"
import { exportTargetLabel } from "./archive-io"

/**
 * `bytes` is the file to write. `document` is the same package before the steps that only the written
 * file gets (labels cut into images, atlases): what the open document corresponds to.
 */
type ExportResult = { bytes: Uint8Array; document: Uint8Array; converted: boolean; warnings: string[] }
type PackagedResult = Omit<ExportResult, "document">

/** 导出百度皮肤时切片按键文字；BDS 另补齐百度安卓启用前检查的结构。 */
export async function exportArchive(format: ExportFormat, targetBdaPlatform?: Exclude<BdaPlatform, "unknown">): Promise<ExportResult | undefined> {
  showFileOperationProgress()
  await waitForInterfacePaint()
  logShareExport(`格式：${appState.archive?.format.toUpperCase() ?? "未打开皮肤"} → ${format.toUpperCase()}${targetBdaPlatform ? ` (${targetBdaPlatform})` : ""}`)
  const packaged = await exportArchiveBytes(format, targetBdaPlatform)
  const result: ExportResult = { ...packaged, document: packaged.bytes, warnings: summarizeWarnings(packaged.warnings) }
  logShareExport(`初始皮肤包：${result.bytes.byteLength} bytes · ${result.converted ? "已转换" : "未转换"} · ${result.warnings.length} 项警告`)
  for (const warning of result.warnings) logShareExport(warning, "WARN")
  if (result.converted && !await acceptDowngrade(`转换为${exportTargetLabel(format)}时将降级以下内容`, result.warnings)) return
  if (format !== "bds" && format !== "bdi") return result
  updateFileOperationProgress(88, "正在检查字体兼容性…")
  await waitForInterfacePaint()
  const archive = SkinArchive.open(result.bytes, format)
  await bakeExportedFonts(archive)
  if (format === "bds") {
    updateFileOperationProgress(88, "正在适配并打包 BDS 图片…")
    await waitForInterfacePaint()
    await completeBdsPackage(archive, composeAtlasPng)
  }
  updateFileOperationProgress(89, "正在压缩最终皮肤包…")
  const bytes = await archive.toBytesAsync(format)
  logShareExport(`最终皮肤包：${bytes.byteLength} bytes`)
  return { ...result, bytes }
}

const convertBdaArchive = (...args: Parameters<typeof import("../bda-convert.ts").convertBdaArchive>) =>
  import("../bda-convert.ts").then((mod) => mod.convertBdaArchive(...args))
const buildSxiZipAsync = (...args: Parameters<typeof import("../palm/palm-export.ts").buildSxiZipAsync>) =>
  import("../palm/palm-export.ts").then((mod) => mod.buildSxiZipAsync(...args))

async function exportArchiveBytes(format: ExportFormat, targetBdaPlatform?: Exclude<BdaPlatform, "unknown">): Promise<PackagedResult> {
  if (!appState.archive) throw new Error("当前没有可保存的皮肤")
  if (appState.archive.format === "it" || appState.archive.format === "itx") {
    throw new Error(`暂不支持导出或转换讯飞 ${appState.archive.format.toUpperCase()} 皮肤包（仅支持导入）`)
  }
  updateFileOperationProgress(22, `正在生成 ${format.toUpperCase()} 皮肤包…`)
  await waitForInterfacePaint()
  if (appState.archive.format === "ssf" && format === "sxi" || appState.archive.format === "sxi" && format === "ssf") {
    const report = conversionProgress(22, 78, `正在转换为${exportTargetLabel(format)}…`)
    await report(0.2)
    const { convertSsfSxi } = await import("../palm/ssf-sxi-convert.ts")
    const result = await convertSsfSxi(
      appState.archive,
      appState.archive.format === "ssf" ? await ssfTemplates() : undefined,
      (fraction, detail) => report(0.2 + fraction * 0.8, detail),
    )
    return { bytes: result.bytes, converted: true, warnings: result.warnings }
  }
  if (format === "sxi" && appState.archive.format !== "sxi") {
    const report = conversionProgress(22, 78, "正在导出手心皮肤…")
    await report(0)
    let source: SkinArchive = appState.archive
    const warnings: string[] = []
    // `.sxi` is INI-based, so a BDA source needs the official INI base layout first.
    if (appState.archive.format === "bda") {
      if (!appState.bdaBase) throw new Error("无法加载 BDA 官方基础布局")
      await report(0.45, "正在转换 BDA 配置…")
      const converted = await convertBdaArchive(appState.archive, appState.bdaBase)
      source = converted.archive
      warnings.push(...converted.warnings)
    }
    // 转换已经走过前一段；手心打包自己从 0 报到 1，接在它后面继续推进同一根进度条。
    // 打包流程本身每隔几毫秒让出主线程，进度更新不必再等两帧，否则大皮肤会多等一两秒。
    const start = source === appState.archive ? 0.2 : 0.45
    const update = percentProgress(22, 78, "正在导出手心皮肤…")
    const result = await buildSxiZipAsync(source, async (fraction, detail) => update(start + fraction * (1 - start), detail))
    return { bytes: result.bytes, converted: true, warnings: [...warnings, ...result.warnings] }
  }
  if (format === "bda" && appState.archive.format !== "bda") {
    const report = conversionProgress(22, 80, "正在准备 BDA 模板…")
    await report(0.02)
    const templates = await ssfTemplates()
    await report(0.15, "正在转换 BDA 配置…")
    const result = appState.archive.format === "ssf"
      ? await convertSsfDocument(appState.archive, format, templates, (fraction, detail) => report(0.15 + fraction * 0.8, detail))
      : appState.archive.format === "sxi"
        ? await (await import("../palm/sxi-to-baidu.ts")).convertSxiToBda(appState.archive, templates.bda)
        : await convertLegacyToBda(appState.archive, templates.bda)
    if (appState.archive.format === "bdi" || appState.archive.format === "bds") {
      result.warnings.unshift("新版 BDA 使用官方面板布局，原皮肤的按键位置、自定义布局和手势可能无法保留")
    }
    if (targetBdaPlatform !== "ios") return { ...result, converted: true }
    await report(0.97, "正在生成 iOS BDA 皮肤包…")
    const bytes = await convertBdaPlatform(SkinArchive.open(result.bytes, "bda"), "ios").toBytesAsync()
    return { ...result, bytes, converted: true }
  }
  if (appState.archive.format === "ssf" && (format === "bdi" || format === "bds")) {
    const report = conversionProgress(22, 80, `正在准备 ${format.toUpperCase()} 模板…`)
    await report(0.02)
    const result = await convertSsfDocument(appState.archive, format, await ssfTemplates(), (fraction, detail) => report(0.05 + fraction * 0.9, detail))
    return { ...result, converted: true }
  }
  if (appState.archive.format === "sxi" && (format === "bdi" || format === "bds")) {
    await conversionProgress(22, 80, `正在转换为 ${format.toUpperCase()}…`)(0.2)
    const { convertSxiToBaidu } = await import("../palm/sxi-to-baidu.ts")
    return { ...await convertSxiToBaidu(appState.archive, format), converted: true }
  }
  if (format === "ssf") {
    if (appState.archive.format === "ssf") {
      return { bytes: await appState.archive.toBytesAsync("ssf"), converted: false, warnings: [] }
    }
    const report = conversionProgress(22, 78, "正在导出搜狗皮肤…")
    await report(0.3)
    // 官方骨架的按键尺寸决定导出图要保留多少像素；模板取不到时退回原尺寸。
    const sogouTemplate = await loadSogouTemplate().catch(() => undefined)
    const result = await exportSsf(appState.archive, appState.bdaBase, sogouTemplate)
    return { bytes: result.bytes, converted: true, warnings: result.warnings }
  }
  if (appState.archive.format === "bda" && format === "bda" && targetBdaPlatform) {
    const report = conversionProgress(22, 78, `正在生成 ${format.toUpperCase()} 皮肤包…`)
    await report(0.3)
    const result = convertBdaPlatform(appState.archive, targetBdaPlatform)
    return { bytes: await result.toBytesAsync(), converted: true, warnings: bdaCompatibilityWarnings(appState.archive) }
  }
  if (format === "it" || format === "itx") {
    throw new Error(`暂不支持导出为 ${format.toUpperCase()} 皮肤包（仅支持导入）`)
  }
  if (appState.archive.format !== "bda" || format === "bda" || format === "sxi") {
    updateFileOperationProgress(35, `正在打包 ${format.toUpperCase()} 皮肤包…`)
    await waitForInterfacePaint()
    const soundWarnings: string[] = []
    const adjustments: string[] = []
    const archive = appState.archive
    const bytes = await archive.toBytesAsync(format, soundWarnings, adjustments)
    reportExportWarnings(soundWarnings, adjustments)
    return { bytes, converted: archive.format !== format, warnings: [...adjustments, ...soundWarnings] }
  }
  if (!appState.bdaBase) throw new Error("无法加载 BDA 官方基础布局")
  const report = conversionProgress(22, 80, "正在转换 BDA 配置…")
  await report(0.2)
  const result = await convertBdaArchive(appState.archive, appState.bdaBase, format as "bdi" | "bds")
  await report(0.6, `正在压缩 ${format.toUpperCase()} 皮肤包…`)
  const soundWarnings: string[] = []
  const bytes = await result.archive.platformBytesAsync(format as "bdi" | "bds", soundWarnings)
  reportExportWarnings(soundWarnings)
  return { bytes, converted: true, warnings: [...result.warnings, ...soundWarnings] }
}

function reportExportWarnings(sounds: string[], adjustments: string[] = []): void {
  if (!sounds.length && !adjustments.length) return
  clientLog.info("export.warnings", { sounds: sounds.length, adjustments: adjustments.length, detail: [...adjustments, ...sounds].join("; ") })
}

