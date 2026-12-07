import type { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import { appState } from "./state"

/**
 * 检查器每重建一次，就会把同一份配置问几十次（每个文字属性、每个样式层各一次）。20k 行的
 * default.css 解析一次再加建索引约 2ms，重复几十次就是选中按键时那一下卡顿。这里按 路径+字节
 * 缓存一份**只读**文档；要写回的地方仍然用 `archive.readIni`，改不到缓存里的实例。
 */
const documents = new WeakMap<SkinArchive, Map<string, { bytes: Uint8Array; text: string; format: string; document: IniDocument }>>()

export function cachedIniDocument(path: string, archive = appState.archive): IniDocument | undefined {
  if (!archive) return
  let files = documents.get(archive)
  if (!archive.isText(path)) {
    files?.delete(path)
    return
  }
  if (!files) documents.set(archive, files = new Map())
  const bytes = archive.getBytes(path)!
  const cached = files.get(path)
  if (cached?.format === archive.format && cached.bytes === bytes) return cached.document
  const text = archive.getText(path)
  const document = cached?.format === archive.format && cached.text === text ? cached.document : archive.readIni(path, text)
  files.set(path, { bytes, text, format: archive.format, document })
  return document
}
