import { isAndroidTauri } from "./platform"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"

export function chooseSkinPath() {
  return isAndroidTauri() ? pickAndroidSkinFile() : open({
    multiple: false,
    filters: [{ name: "输入法皮肤与 PSD 设计稿", extensions: ["bdi", "bds", "bda", "ssf", "mssf", "sxi", "it", "itx", "psd"] }],
  })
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
