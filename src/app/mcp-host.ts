import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import type { McpBridgeRequest, McpBridgeResponse, McpDesignHost, McpScope, McpSkinSnapshot } from "../mcp-bridge.ts"
import type { ModelConfiguration } from "../model-settings.ts"
import { builtInProjectTemplateExtension } from "../operations.ts"
import { newProjectForm, settingsMcpNav, settingsMcpPanel } from "./dom"
import { loadEditor } from "./editor-loader"
import { isSupportedSkinPath } from "./skin-path"
import { loadMcpPreferences } from "./mcp-preferences"
import { supportsMcp } from "./platform"

let wired = false
let queue: Promise<void> = Promise.resolve()

async function createHost(): Promise<McpDesignHost> {
  const [
    { bdaConfigPath },
    { sxiFragmentPath },
    { aiEditableProjectFiles, aiEditableProjectImages, aiPreviewImage, aiSelectedKeyContext, refreshAfterAiChanges, validatedAiChanges },
    { activateSkinState, source, previewRegions },
    { preferredPath },
    { documentName, layout, orientation, skinState, theme },
    { commitBatch, isEditing, prepareDocumentReplacement },
    formats,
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
    if (target.format === "bda") return formats.bdaEditor?.bdaAvailableLayoutPaths() ?? []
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

  const waitPreviewRendered = async (): Promise<void> => {
    await Promise.all(previewRegions.map(([region]) => region.rendered()))
  }

  return {
    projectTemplates() {
      return [...newProjectForm.querySelectorAll<HTMLInputElement>('input[name="project-template"]')].map(input => ({
        templateId: input.value,
        name: input.closest("label")?.querySelector("strong")?.textContent?.trim() || input.value,
        format: builtInProjectTemplateExtension(input.value).slice(1),
        isDefault: input.defaultChecked,
      }))
    },
    async openProject(project) {
      // The MCP listener is available on the welcome screen, before editor wiring.
      await loadEditor()
      const { runFileOperation, readNativeSkinFile } = await import("./file-operations")
      if (appState.fileOperationRunning || appState.aiDesignBusy) throw new Error("键设正在处理其他操作，请稍后重试")
      const action = "templateId" in project ? "新建皮肤" : "导入皮肤"
      const open = async () => {
        if ("templateId" in project) {
          const { newDocument } = await import("./new-document")
          return newDocument(project.templateId, undefined, undefined, project.name)
        }
        const path = "picker" in project ? await (await import("./native-picker")).chooseSkinPath()
          : "path" in project ? project.path : project.fileName
        if (!path) return false
        if (!isSupportedSkinPath(path)) throw new Error("不支持的皮肤文件格式")
        if (!await prepareDocumentReplacement("open")) return false
        const { openSkinBytes } = await import("./archive-io")
        const bytes = "bytes" in project ? project.bytes : await readNativeSkinFile(path)
        return openSkinBytes(bytes, path, true)
      }
      // runFileOperation handles UI errors internally. Preserve the actual outcome for MCP.
      let completed = false
      let failure: unknown
      await runFileOperation(action, async () => {
        try {
          completed = await open()
          return completed
        } catch (error) {
          failure = error
          throw error
        }
      })
      if (failure !== undefined) throw failure
      if (completed) await waitPreviewRendered()
      return completed
    },
    appInstance() {
      return {
        webviewOrigin: window.location.origin,
        windowTitle: document.title,
      }
    },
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
          ? formats.sogouDocuments?.ssfSkinPath() ?? appState.selectedPath
          : sxiPanel
            ? sxiFragmentPath(sxiPanel)
            : appState.layoutPath || appState.selectedPath || preferredPath()
      const currentLayoutName = (appState.layoutPath || layout.value).split("/").pop() ?? layout.value
      return {
        format: target.format,
        skinName: documentName.textContent?.trim() ?? "",
        skinAuthor: target.infoField("Author"),
        skinPath: appState.currentPath.split(/[\\/]/).pop() ?? "",
        theme: theme.value,
        orientation: orientation.value,
        layout: currentLayoutName,
        skinState: skinState.value ? Number(skinState.value) : undefined,
        availableLayouts: availableLayoutPaths().map((path) => path.split("/").pop() ?? path),
        panelPath,
        editing: isEditing(),
        selectedKey: aiSelectedKeyContext(),
        files: aiEditableProjectFiles(target, scope),
        images: aiEditableProjectImages(target, scope),
        hasImageModel: Boolean(appState.savedImageModel),
      }
    },
    async previewImage() {
      await waitPreviewRendered()
      const shot = aiPreviewImage()
      return shot ? { data: shot.data, mimeType: shot.mimeType } : undefined
    },
    async capturePreviewPng() {
      await waitPreviewRendered()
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
        } else {
          const match = [...layout.options].find((opt) => opt.value === view.layout || opt.textContent?.trim() === view.layout)
          if (!match) throw new Error(`找不到布局：${view.layout}`)
          if (layout.value !== match.value) {
            layout.value = match.value
            layout.dispatchEvent(new Event("change", { bubbles: true }))
          }
        }
      }
      if (view.state !== undefined) {
        const nextState = view.state === 0 ? undefined : view.state
        const value = nextState === undefined ? "" : String(nextState)
        if (value && ![...skinState.options].some((opt) => opt.value === value)) {
          skinState.append(new Option(`S${nextState}`, value))
        }
        skinState.value = value
        activateSkinState(nextState)
      }
      await waitPreviewRendered()
    },
    isBusy() {
      return appState.aiDesignBusy
    },
    playAnimationStyle(styleId: string) {
      previewStyleAnimation([styleId])
    },
    async readLocalImage(path: string) {
      return new Uint8Array(await invoke<ArrayBuffer>("read_image_file", { path }))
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
