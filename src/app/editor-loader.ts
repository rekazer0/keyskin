import { loadBdaBase, loadBuiltInProjectTemplate } from "../operations"

let loading: Promise<typeof import("./editor")> | undefined
export let editorReady = false

// 文件选择器可能被取消。只预取模块，不启动编辑器或移除首页的事件监听。
export function preloadEditor(): void {
  if (!loading) void import("./editor").catch(() => {})
}

export function loadEditor() {
  return loading ??= import("./editor").then(module => {
    module.startEditor()
    editorReady = true
    document.dispatchEvent(new Event("editor-ready"))
    return module
  }).catch(error => { loading = undefined; throw error })
}

/** 根据已选文件名或模板扩展名并行预热对应格式代码与基础骨架，避免编辑区加载后再串行等待。 */
export function preloadFormatForPath(path: string): void {
  const lower = path.toLowerCase()
  const ignore = () => {}
  if (lower.endsWith(".bda")) {
    void import("../bda-editor").catch(ignore)
    void loadBdaBase().catch(ignore)
  } else if (lower.endsWith(".ssf") || lower.endsWith(".mssf")) {
    void import("../ssf/ssf-package.ts").catch(ignore)
    void import("./ssf-documents").catch(ignore)
    void import("./ssf-inspector").catch(ignore)
    void import("./sogou-preview").catch(ignore)
    void loadBuiltInProjectTemplate("official-sogou").catch(ignore)
  } else if (lower.endsWith(".sxi")) {
    void import("./sxi-inspector").catch(ignore)
    void import("./palm-preview").catch(ignore)
  } else if (lower.endsWith(".bdi")) {
    void import("../ios-preview").catch(ignore)
    void import("../ios-toolbar-geometry").catch(ignore)
  } else if (lower.endsWith(".it") || lower.endsWith(".itx")) {
    void import("./xunfei-preview").catch(ignore)
  }
}
