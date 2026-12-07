import { normalizeArchivePath } from "../font-files.ts"
import { styleConfigPath } from "./config-context"
import { appState } from "./state"

/** 帧文件优先相对 anim.ini 查找，其次查当前样式表所在的 res 和归档根目录。 */
export function readLegacyAnimationFile(file: string, config: string): Uint8Array | undefined {
  const archive = appState.archive
  if (!archive || !file) return
  for (const path of [config, styleConfigPath(), ""]) {
    const candidate = normalizeArchivePath(path.replace(/[^/]*$/, ""), file)
    const bytes = candidate ? archive.getBytes(candidate) : undefined
    if (bytes) return bytes
  }
}
