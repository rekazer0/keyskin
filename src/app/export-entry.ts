import type { ExportFormat } from "../export"
import type { BdaPlatform } from "../bda-platform"

export async function packageArchive(format: ExportFormat, platform?: Exclude<BdaPlatform, "unknown">) {
  return (await import("./archive-export")).exportArchive(format, platform)
}

let openShare: ((focusExport?: boolean) => void) | undefined

export async function loadShareDialog(focusExport = false) {
  if (openShare) {
    openShare(focusExport)
    return
  }
  const { openShareDialog } = await import("./mobile-export")
  openShare = openShareDialog
  openShare(focusExport)
}
