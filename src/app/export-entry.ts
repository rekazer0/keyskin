import type { ExportFormat } from "../export"
import type { BdaPlatform } from "../bda-platform"

export async function packageArchive(format: ExportFormat, platform?: Exclude<BdaPlatform, "unknown">) {
  return (await import("./archive-export")).exportArchive(format, platform)
}

export async function loadShareDialog(focusExport = false) {
  const { openShareDialog } = await import("./mobile-export")
  openShareDialog(focusExport)
}
