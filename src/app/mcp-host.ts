import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import type { McpBridgeRequest, McpBridgeResponse, McpDesignHost, McpScope, McpSkinSnapshot } from "../mcp-bridge.ts"
import type { ModelConfiguration } from "../model-settings.ts"
import { settingsMcpNav, settingsMcpPanel } from "./dom"
import { loadMcpPreferences } from "./mcp-preferences"
import { supportsMcp } from "./platform"

let wired = false
let queue: Promise<void> = Promise.resolve()

async function createHost(): Promise<McpDesignHost> {
  const [
    { bdaConfigPath },
    { sxiFragmentPath },
    { aiEditableProjectFiles, aiEditableProjectImages, aiPreviewImage, aiSelectedKeyContext, refreshAfterAiChanges, validatedAiChanges },
    { source },
    { preferredPath },
    { documentName, layout, orientation, theme },
    { commitBatch, isEditing },
    { bdaEditor, sogouDocuments },
    { loadModelPreferences },
    { previewStyleAnimation },
    { keyboardSnapshot },
    { selectFile },
    { appState },
    { sxiPointer },
  ] = await Promise.all([
    import("../bda.ts"),
    import("../palm/sxi-json.ts"),
    import("./ai-panel"),
    import("./canvas-interaction"),
    import("./document-context"),
    import("./dom"),
    import("./edit-history"),
    import("./format-modules"),
    import("./ai-workspace"),
    import("./animation-resource"),
    import("./preview-render"),
    import("./navigation"),
    import("./state"),
    import("./sxi-documents"),
  ])

  const availableLayoutPaths = (): string[] => {
    const target = appState.archive
    if (!target) return []
    if (target.format === "bda") return bdaEditor?.bdaAvailableLayoutPaths() ?? []
    if (target.format === "bdi" || target.format === "bds") {
      const prefix = `${theme.value}/skin/${orientation.value}/`
      return target.names().filter((name) => name.startsWith(prefix) && /^(?!gen\.ini$)[^/]+\.ini$/i.test(name.slice(prefix.length))).sort()
    }
    return [...layout.options].map((option) => option.value).filter(Boolean)
  }

  const resolveImageModel = async (): Promise<ModelConfiguration | undefined> => {
    if (appState.savedImageModel) return appState.savedImageModel
    const prefs = await loadModelPreferences().catch(() => undefined)
    if (prefs) {
      await prefs.modelSettings.ready.catch(() => {})
      const found = appState.savedImageModel ?? prefs.profiles.find((item) => item.kind === "image")
      if (found) {
        appState.savedImageModel = found
        return found
      }
    }
    const state = await invoke<{ configurations?: ModelConfiguration[] }>("load_model_configuration").catch(() => undefined)
    const fallback = state?.configurations?.find((item) => item.kind === "image")
    if (fallback) appState.savedImageModel = fallback
    return appState.savedImageModel
  }

  return {
    async hasImageModel() {
      return Boolean(await resolveImageModel())
    },
    snapshot(scope: McpScope): McpSkinSnapshot | undefined {
      const target = appState.archive
      if (!target) return undefined
      const sxiPanel = sxiPointer(appState.layoutPath)
      const panelPath = target.format === "bda"
        ? bdaConfigPath(target, theme.value, orientation.value, "appearance") ?? appState.layoutPath
        : target.format === "ssf"
          ? sogouDocuments?.ssfSkinPath() ?? appState.selectedPath
          : sxiPanel
            ? sxiFragmentPath(sxiPanel)
            : appState.layoutPath || appState.selectedPath || preferredPath()
      const currentLayoutName = (appState.layoutPath || layout.value).split("/").pop() ?? layout.value
      return {
        format: target.format,
        skinName: documentName.textContent?.trim() ?? "",
        skinPath: appState.currentPath.split(/[\\/]/).pop() ?? "",
        theme: theme.value,
        orientation: orientation.value,
        layout: currentLayoutName,
        availableLayouts: availableLayoutPaths().map((path) => path.split("/").pop() ?? path),
        panelPath,
        editing: isEditing(),
        selectedKey: aiSelectedKeyContext(),
        files: aiEditableProjectFiles(target, scope),
        images: aiEditableProjectImages(target, scope),
        hasImageModel: Boolean(appState.savedImageModel),
      }
    },
    previewImage() {
      const shot = aiPreviewImage()
      return shot ? { data: shot.data, mimeType: shot.mimeType } : undefined
    },
    capturePreviewPng() {
      const snapshot = keyboardSnapshot(theme.value === "dark" ? "#17191f" : "#f6f7f9")
      if (!snapshot) return undefined
      try {
        const url = snapshot.toDataURL("image/png")
        const comma = url.indexOf(",")
        if (comma < 0) return undefined
        const binary = atob(url.slice(comma + 1))
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
        return bytes
      } finally {
        snapshot.width = snapshot.height = 0
      }
    },
    async switchView(view) {
      if (view.theme && theme.value !== view.theme && [...theme.options].some((opt) => opt.value === view.theme)) {
        theme.value = view.theme
        theme.dispatchEvent(new Event("change", { bubbles: true }))
      }
      if (view.orientation && orientation.value !== view.orientation && [...orientation.options].some((opt) => opt.value === view.orientation)) {
        orientation.value = view.orientation
        orientation.dispatchEvent(new Event("change", { bubbles: true }))
      }
      if (view.layout) {
        const paths = availableLayoutPaths()
        const targetPath = paths.find((path) => path === view.layout || path.endsWith(`/${view.layout}`))
        if (targetPath) {
          await selectFile(targetPath, appState.sidebarView)
          return
        }
        const match = [...layout.options].find((opt) => opt.value === view.layout || opt.textContent?.trim() === view.layout)
        if (!match) throw new Error(`找不到布局：${view.layout}`)
        if (layout.value !== match.value) {
          layout.value = match.value
          layout.dispatchEvent(new Event("change", { bubbles: true }))
        }
      }
    },
    isBusy() {
      return appState.aiDesignBusy
    },
    playAnimationStyle(styleId: string) {
      previewStyleAnimation([styleId])
    },
    applyChanges(_scope, snapshot, drafts) {
      const target = appState.archive
      if (!target) throw new Error("当前未打开皮肤项目")
      if (!isEditing()) throw new Error("当前处于交互预览模式，无法修改皮肤")
      source.commit()
      const validationScope = {
        theme: snapshot.theme,
        orientation: snapshot.orientation,
        files: new Set(snapshot.files.map((file) => file.path)),
        images: new Set(snapshot.images.map((image) => image.path)),
      }
      const changes = validatedAiChanges(target, drafts, validationScope)
      if (!changes.length) return
      commitBatch(changes)
      refreshAfterAiChanges(target)
    },
    async generateImage(_path, _slice, prompt, referencePng) {
      const model = await resolveImageModel()
      if (!model) throw new Error("未配置生图模型，请在设置 > AI 模型 > 生图模型中配置。")
      const { generateAiImageBytes } = await import("../ai-design.ts")
      return generateAiImageBytes(model, prompt, referencePng)
    },
  }
}

/** Desktop-only AI Design MCP server host and settings visibility wiring. */
export function wireMcpHost(): void {
  const supported = supportsMcp()
  settingsMcpNav.hidden = !supported
  settingsMcpPanel.toggleAttribute("data-platform-hidden", !supported)
  if (!supported || wired) return
  wired = true

  let hostPromise: Promise<McpDesignHost> | undefined
  void listen<McpBridgeRequest>("mcp-request", ({ payload }) => {
    queue = queue.then(async () => {
      let response: McpBridgeResponse
      try {
        const [{ handleMcpRequest }, host] = await Promise.all([
          import("../mcp-bridge.ts"),
          hostPromise ??= createHost(),
        ])
        response = await handleMcpRequest(payload, host)
      } catch (error) {
        response = { ok: false, code: -32603, message: error instanceof Error ? error.message : String(error) }
      }
      await invoke("mcp_respond", { requestId: payload.requestId, response }).catch(() => {})
    })
  }).catch(() => {})

  void loadMcpPreferences().catch(() => {})
}
