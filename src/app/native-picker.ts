import { isAndroidTauri } from "./platform"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"

export async function chooseSkinPath() {
  if (isAndroidTauri()) return pickAndroidSkinFile()
  const path = await open({
    multiple: false,
    filters: [{ name: "输入法皮肤与 PSD 设计稿", extensions: ["bdi", "bds", "bda", "ssf", "mssf", "sxi", "it", "itx", "psd", "zip"] }],
  })
  if (!path?.startsWith("file://")) return path
  // iOS 返回文件 URL，原生读取命令需要实际的文件系统路径。
  const url = new URL(path)
  if (url.hostname || url.search || url.hash || /%(?:2f|00)/i.test(url.pathname)) {
    throw new Error("文件选择器未返回本地文件路径")
  }
  return decodeURIComponent(url.pathname)
}
/** 安卓选文件并持久授予读写权限，保存才能写回；取消时返回 undefined。 */
export async function pickAndroidSkinFile(initialUri?: string): Promise<string | undefined> {
  try {
    return await invoke<string>("pick_skin_file", { initialUri })
  } catch (error) {
    if (/cancel/i.test(String(error))) return
    throw error
  }
}
