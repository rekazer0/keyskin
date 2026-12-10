const BOM = "\uFEFF"

export function decodeSkinText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(BOM, "")
  } catch {
    // Legacy Baidu skins store INI text as GBK.
  }
  try {
    return new TextDecoder("gbk").decode(bytes).replace(BOM, "")
  } catch {
    return undefined
  }
}
