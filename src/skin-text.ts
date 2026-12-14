const BOM = "\uFEFF"

export const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/** Some Baidu INI files prefix UTF-8 with a UTF-16LE marker and end with padding. */
export function withoutTextNoise(bytes: Uint8Array): Uint8Array | undefined {
  let end = bytes.length
  while (end > 0 && bytes[end - 1] === 0) end--
  const start = bytes[0] === 0xff && bytes[1] === 0xfe ? 2 : 0
  if (start === 0 && end === bytes.length) return
  const body = bytes.subarray(start, end)
  try { strictUtf8.decode(body) } catch { return }
  return body
}

export function decodeSkinText(bytes: Uint8Array): string | undefined {
  const clean = withoutTextNoise(bytes) ?? bytes
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(clean).replace(BOM, "")
  } catch {
    // Legacy Baidu skins store INI text as GBK.
  }
  try {
    return new TextDecoder("gbk").decode(bytes).replace(BOM, "")
  } catch {
    return undefined
  }
}
