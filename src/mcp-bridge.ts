import { AiSkinImages, ensurePngBytes, type AiSkinImageFile } from "./ai-skin-images.ts"
import { aiSkinSkill } from "./ai-skin-skill.ts"
import { AiSkinWorkspace, type AiSkinDraftChange, type AiSkinEditableFile } from "./ai-skin-workspace.ts"
import { iniPreviewClip } from "./animation-preview-model.ts"
import { base64ToBytes, bytesToBase64 } from "./bytes.ts"
import { exportFormatFromPath, type ExportFormat } from "./export.ts"
import { IniDocument } from "./ini.ts"
import { WRITE_TOOLS, mcpTools } from "./mcp-tools.ts"
import { formatMcpInstance, type McpInstanceInfo } from "./mcp-instance.ts"
import { validateMcpSkin } from "./mcp-validate.ts"
import { operationErrorDetail } from "./operations.ts"

export { formatMcpInstance, mcpTools, type McpInstanceInfo }

export type McpScope = "panel" | "project"

export interface McpBridgeRequest {
  requestId: string
  method: "tools/list" | "tools/call" | "resources/list" | "resources/read" | "prompts/list" | "prompts/get"
  params: Record<string, unknown>
  allowWrite: boolean
  defaultScope: McpScope
  instance?: McpInstanceInfo
}

export type McpBridgeResponse =
  | { ok: true; result: unknown }
  | { ok: false; code: number; message: string }

export interface McpSkinSnapshot {
  format: ExportFormat
  skinName: string
  skinAuthor?: string
  skinPath: string
  theme: string
  orientation: string
  layout: string
  skinState?: number
  availableLayouts?: string[]
  panelPath: string
  editing: boolean
  selectedKey: { label: string; sections: string[]; values: Record<string, string> }
  files: AiSkinEditableFile[]
  images: AiSkinImageFile[]
  hasImageModel: boolean
}

export interface McpViewSwitch {
  theme?: "light" | "dark"
  orientation?: "port" | "land"
  layout?: string
  state?: number
}

type ProjectSource =
  | { templateId: string; name?: string }
  | { path: string }
  | { fileName: string; bytes: Uint8Array }
  | { picker: true }

export interface McpDesignHost {
  projectTemplates(): { templateId: string; name: string; format: string; isDefault: boolean }[]
  openProject(source: ProjectSource): Promise<boolean>
  snapshot(scope: McpScope): McpSkinSnapshot | undefined
  appInstance?(): Partial<McpInstanceInfo> | undefined
  hasImageModel?(): Promise<boolean> | boolean
  previewImage(): Promise<{ data: string; mimeType: string } | undefined> | { data: string; mimeType: string } | undefined
  capturePreviewPng?(): Promise<Uint8Array | undefined> | Uint8Array | undefined
  isBusy(): boolean
  applyChanges(scope: McpScope, snapshot: McpSkinSnapshot, changes: readonly AiSkinDraftChange[]): void
  switchView?(view: McpViewSwitch): Promise<void> | void
  playAnimationStyle?(styleId: string): void
  readLocalImage?(path: string): Promise<Uint8Array> | Uint8Array
  generateImage?: (path: string | undefined, slice: number | undefined, prompt: string, referencePng?: string) => Promise<Uint8Array>
}

const VALID_FORMATS = new Set<ExportFormat>(["bdi", "bds", "bda", "ssf", "sxi"])

function toolOk(data: unknown): McpBridgeResponse {
  return {
    ok: true,
    result: {
      content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }],
    },
  }
}

function toolError(message: string): McpBridgeResponse {
  return {
    ok: true,
    result: {
      content: [{ type: "text", text: message }],
      isError: true,
    },
  }
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`参数 ${label} 必须是字符串`)
  return value
}

function asOptionalInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined
}

function asScope(value: unknown, fallback: McpScope): McpScope {
  return value === "project" || value === "panel" ? value : fallback
}

function asStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`参数 ${label} 必须是字符串数组`)
  }
  return value
}

function resolveAppInstance(request: McpBridgeRequest, host: McpDesignHost): McpInstanceInfo | undefined {
  const fromHost = host.appInstance?.()
  const base = request.instance ?? (fromHost?.instanceId ? fromHost as McpInstanceInfo : undefined)
  if (!base) return undefined
  return {
    ...base,
    webviewOrigin: base.webviewOrigin || fromHost?.webviewOrigin || undefined,
    windowTitle: fromHost?.windowTitle || base.windowTitle || undefined,
  }
}

function contextSummary(
  snapshot: McpSkinSnapshot,
  scope: McpScope,
  hasImageModel = snapshot.hasImageModel,
  appInstance?: McpInstanceInfo,
) {
  return {
    ...(appInstance ? { appInstance } : {}),
    format: snapshot.format,
    skinName: snapshot.skinName,
    ...(snapshot.skinAuthor ? { skinAuthor: snapshot.skinAuthor } : {}),
    skinPath: snapshot.skinPath,
    theme: snapshot.theme,
    orientation: snapshot.orientation,
    layout: snapshot.layout,
    ...(snapshot.skinState !== undefined ? { skinState: snapshot.skinState } : {}),
    availableLayouts: snapshot.availableLayouts,
    panelPath: snapshot.panelPath,
    scope,
    editing: snapshot.editing,
    hasImageModel,
    selectedKey: snapshot.selectedKey,
    files: snapshot.files.map((file) => ({ path: file.path, syntax: file.syntax, chars: file.text.length })),
    images: snapshot.images.map((img) => ({ path: img.path, slices: img.slices?.length ?? 0 })),
  }
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = raw.trim()
  const comma = trimmed.indexOf(",")
  return trimmed.startsWith("data:") && comma >= 0 ? trimmed.slice(comma + 1) : trimmed
}

const LOCAL_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)$/i

function isSafeAbsolutePath(path: string): boolean {
  return /^(?:\/(?![\\/])|[a-z]:[\\/])/i.test(path) && !/[\x00-\x1f]/.test(path) && !path.split(/[\\/]/).includes("..")
}

async function resolveImageBytes(
  args: Record<string, unknown>,
  host: McpDesignHost,
  { base64Key = "pngBase64", filePathKey = "filePath", required = false } = {},
): Promise<Uint8Array | undefined> {
  const hasBase64 = args[base64Key] !== undefined
  const hasFilePath = args[filePathKey] !== undefined
  if (hasBase64 && hasFilePath) throw new Error(`${base64Key} 和 ${filePathKey} 不能同时传入`)
  if (hasFilePath) {
    const filePath = asString(args[filePathKey], filePathKey).trim()
    if (!isSafeAbsolutePath(filePath) || !LOCAL_IMAGE_EXT_RE.test(filePath)) {
      throw new Error(`${filePathKey} 必须是受支持的本地图片文件绝对路径（PNG/JPG/WebP/GIF/BMP）`)
    }
    if (!host.readLocalImage) throw new Error("当前环境不支持读取本地图片文件")
    try {
      const bytes = await host.readLocalImage(filePath)
      if (!bytes.length) throw new Error("图片文件为空")
      return bytes
    } catch (error) {
      throw new Error(operationErrorDetail(error))
    }
  }
  if (hasBase64) {
    const data = stripDataUrlPrefix(asString(args[base64Key], base64Key))
    if (!data.trim()) throw new Error(`${base64Key} 不能为空`)
    try {
      return base64ToBytes(data)
    } catch {
      throw new Error(`${base64Key} 不是有效的 Base64 数据`)
    }
  }
  if (required) throw new Error(`必须传入 ${filePathKey} 或 ${base64Key}`)
  return undefined
}

async function resolveReferencePngBase64(args: Record<string, unknown>, host: McpDesignHost): Promise<string | undefined> {
  if (args.referencePngBase64 !== undefined && args.referenceFilePath !== undefined) {
    throw new Error("referencePngBase64 和 referenceFilePath 不能同时传入")
  }
  if (args.referenceFilePath !== undefined) {
    const bytes = await resolveImageBytes(args, host, { base64Key: "referencePngBase64", filePathKey: "referenceFilePath", required: true })
    return bytes ? bytesToBase64(await ensurePngBytes(bytes)) : undefined
  }
  if (typeof args.referencePngBase64 === "string" && args.referencePngBase64.trim()) {
    return stripDataUrlPrefix(args.referencePngBase64)
  }
  return undefined
}

function projectSource(tool: string, args: Record<string, unknown>, host: McpDesignHost): ProjectSource {
  const create = tool === "create_project"
  const allowed = create ? ["templateId", "name", "scope"] : ["path", "fileName", "skinBase64", "scope"]
  if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error("项目参数无效，请检查工具的参数列表")
  if (create) {
    const templates = host.projectTemplates()
    const id = asString(args.templateId, "templateId").trim()
    const template = templates.find(item => item.templateId === id)
    if (!template) throw new Error("找不到内置模板，请先调用 list_project_templates 选择 templateId")
    const name = args.name === undefined ? undefined : asString(args.name, "name").trim()
    if (name !== undefined && (!name || /^\.+$/.test(name) || /[\\/:*?"<>|\x00-\x1f]/.test(name))) {
      throw new Error("项目名称无效，请填写不含路径的文件名")
    }
    return { templateId: template.templateId, name }
  }
  if (args.path !== undefined) {
    if (args.fileName !== undefined || args.skinBase64 !== undefined) throw new Error("path 和上传内容不能同时传入")
    const path = asString(args.path, "path").trim()
    if (!isSafeAbsolutePath(path) || !exportFormatFromPath(path)) {
      throw new Error("path 必须是受支持的本地皮肤文件绝对路径")
    }
    return { path }
  }
  if (args.fileName === undefined && args.skinBase64 === undefined) return { picker: true }
  const fileName = asString(args.fileName, "fileName").trim()
  if (/[\\/:*?"<>|\x00-\x1f]/.test(fileName) || !exportFormatFromPath(fileName)) {
    throw new Error("fileName 必须是带皮肤扩展名的文件名，不能包含路径")
  }
  const data = stripDataUrlPrefix(asString(args.skinBase64, "skinBase64"))
  if (!data.trim()) throw new Error("skinBase64 不能为空")
  try {
    return { fileName, bytes: base64ToBytes(data) }
  } catch {
    throw new Error("skinBase64 不是有效的 Base64 数据")
  }
}

function detectImageMimeType(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp"
  return "image/png"
}

export async function handleMcpRequest(request: McpBridgeRequest, host: McpDesignHost): Promise<McpBridgeResponse> {
  const params = request.params && typeof request.params === "object" ? request.params : {}
  const appInstance = resolveAppInstance(request, host)
  const noProject = () => {
    const names = host.projectTemplates().map(item => item.name).join("、")
    return [
      appInstance && `当前连接实例：${formatMcpInstance(appInstance)}`,
      "当前未打开任何皮肤项目。请选择一个内置皮肤，或自行上传皮肤文件。",
      names && "可选内置皮肤：" + names + "。",
      request.allowWrite
        ? "请等待用户选择。用 list_project_templates 查询对应的 templateId，再调用 create_project。用户选择上传时调用 import_skin，不传参数可在键设中选文件。"
        : "当前为只读模式，请用户在键设首页选择模板或打开文件。",
    ].filter(Boolean).join("\n")
  }

  if (request.method === "tools/list") {
    return { ok: true, result: { tools: mcpTools(request.allowWrite, Boolean(host.generateImage)) } }
  }

  if (request.method === "resources/list") {
    return {
      ok: true,
      result: {
        resources: [
          { uri: "keyskin://skin/context", name: "当前皮肤上下文", description: "当前打开皮肤的格式、外观、布局、选中按键与文件列表", mimeType: "application/json" },
          { uri: "keyskin://skin/skill", name: "当前皮肤格式规范", description: "适用于当前皮肤格式的样式引用与编辑规则", mimeType: "text/markdown" },
          { uri: "keyskin://skin/preview", name: "当前画布预览图", description: "键设当前渲染的键盘画布快照", mimeType: "image/jpeg" },
        ],
      },
    }
  }

  if (request.method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : ""
    const snap = host.snapshot(request.defaultScope)
    if (uri === "keyskin://skin/context") {
      if (!snap) return { ok: false, code: -32602, message: noProject() }
      const hasImageModel = host.hasImageModel ? await host.hasImageModel() : snap.hasImageModel
      return { ok: true, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(contextSummary(snap, request.defaultScope, hasImageModel, appInstance), null, 2) }] } }
    }
    if (uri === "keyskin://skin/skill") {
      if (!snap) return { ok: false, code: -32602, message: noProject() }
      return { ok: true, result: { contents: [{ uri, mimeType: "text/markdown", text: aiSkinSkill(snap.format) }] } }
    }
    if (uri === "keyskin://skin/preview") {
      if (!snap) return { ok: false, code: -32602, message: noProject() }
      const preview = await host.previewImage()
      if (!preview) return { ok: false, code: -32602, message: "当前没有可用的画布预览图" }
      return { ok: true, result: { contents: [{ uri, mimeType: preview.mimeType, blob: preview.data }] } }
    }
    return { ok: false, code: -32602, message: `未知资源 URI：${uri}` }
  }

  if (request.method === "prompts/list") {
    return {
      ok: true,
      result: {
        prompts: [{
          name: "design-skin",
          description: "结合当前皮肤格式规范与上下文，为键设当前皮肤执行视觉设计",
          arguments: [{ name: "goal", description: "你想实现的皮肤视觉风格或修改目标", required: true }],
        }],
      },
    }
  }

  if (request.method === "prompts/get") {
    const name = typeof params.name === "string" ? params.name : ""
    if (name !== "design-skin") return { ok: false, code: -32602, message: `未知提示模板：${name}` }
    const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>
    const goal = typeof args.goal === "string" ? args.goal.trim() : ""
    const snap = host.snapshot(request.defaultScope)
    const parts = snap ? [
      "请通过 KeySkin MCP 工具为当前打开的输入法皮肤进行设计，并遵循以下格式规范：",
      aiSkinSkill(snap.format),
      `当前皮肤上下文：\n${JSON.stringify(contextSummary(snap, request.defaultScope, snap.hasImageModel, appInstance), null, 2)}`,
      goal ? `设计目标：${goal}` : "请先查看当前皮肤预览图与样式配置，并给出设计方案。",
      "交付前请依次完成：1) 调用 validate_skin(scope=\"project\") 确认 0 项错误并排查皮肤信息、STAT_STYLE/TIP 遮蔽与跨键层级告警；2) 新建或整套原创重设计时更新皮肤名称、作者与简介（Info.txt / phoneTheme.ini / skin.json/info），不要遗留模板原作者；3) 用 switch_view 切换浅/深色、核心布局与关键状态（默认、state=34、state=21）并调用 get_skin_preview 核验视觉、跨键贴纸、空格/回车与工具栏图标；4) 如做了整体视觉重设计，调用 update_skin_preview 更新预览图。",
    ] : [noProject(), "打开后调用 get_skin_context 与 get_skin_skill。", goal && `设计目标：${goal}`].filter(Boolean)
    return {
      ok: true,
      result: {
        description: "KeySkin AI 皮肤设计提示词",
        messages: [{ role: "user", content: { type: "text", text: parts.join("\n\n") } }],
      },
    }
  }

  if (request.method !== "tools/call") {
    return { ok: false, code: -32601, message: `Unsupported MCP method: ${request.method}` }
  }

  const name = typeof params.name === "string" ? params.name : ""
  if (!name) return { ok: false, code: -32602, message: "缺少工具名称 name" }
  const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>
  const scope = asScope(args.scope, request.defaultScope)

  const knownTools = new Set(mcpTools(true, true).map((t) => t.name))
  if (!knownTools.has(name)) {
    return { ok: false, code: -32602, message: `未知工具：${name}` }
  }

  if (name === "list_project_templates") {
    return toolOk({
      ...(appInstance ? { appInstance } : {}),
      templates: host.projectTemplates(),
    })
  }
  if (WRITE_TOOLS.has(name) && !request.allowWrite) {
    return toolError("当前 MCP 服务处于只读模式，请在设置 > MCP 服务中开启「允许修改皮肤」。")
  }

  if (name === "get_skin_skill") {
    const requested = typeof args.format === "string" ? args.format.toLowerCase() : ""
    if (requested) {
      if (!VALID_FORMATS.has(requested as ExportFormat)) return toolError(`不支持的皮肤格式：${requested}`)
      return toolOk(aiSkinSkill(requested as ExportFormat))
    }
    const snap = host.snapshot(scope)
    if (!snap) return toolError(noProject() + "\n仅查阅格式规范时可显式传入 format 参数。")
    return toolOk(aiSkinSkill(snap.format))
  }

  if (name === "get_skin_preview") {
    const snap = host.snapshot(scope)
    if (!snap) return toolError(noProject())
    const preview = await host.previewImage()
    if (!preview) return toolError("当前画布预览尚未就绪，请先切换到概览或编辑画布。")
    return {
      ok: true,
      result: {
        content: [
          { type: "text", text: JSON.stringify({ ...(appInstance ? { appInstance } : {}), format: snap.format, theme: snap.theme, orientation: snap.orientation, layout: snap.layout, ...(snap.skinState !== undefined ? { skinState: snap.skinState } : {}), panelPath: snap.panelPath }) },
          { type: "image", data: preview.data, mimeType: preview.mimeType },
        ],
      },
    }
  }

  if (name === "switch_view") {
    const snap = host.snapshot(scope)
    if (!snap) return toolError(noProject())
    if (!host.switchView) return toolError("当前环境不支持切换预览视图。")
    const view: McpViewSwitch = {}
    if (args.theme === "light" || args.theme === "dark") view.theme = args.theme
    if (args.orientation === "port" || args.orientation === "land") view.orientation = args.orientation
    if (typeof args.layout === "string" && args.layout.trim()) view.layout = args.layout.trim()
    if (args.state !== undefined) {
      if (typeof args.state !== "number" || !Number.isInteger(args.state) || args.state < 0 || args.state > 122) {
        return toolError("参数 state 必须是 0–122 之间的整数（0 表示默认状态）")
      }
      view.state = args.state
    }
    try {
      await host.switchView(view)
      const updated = host.snapshot(scope)
      return toolOk(updated ? contextSummary(updated, scope, updated.hasImageModel, appInstance) : { switched: true, ...(appInstance ? { appInstance } : {}) })
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error))
    }
  }

  if (name === "generate_image" && !(typeof args.path === "string" && args.path.trim())) {
    if (!host.generateImage) return toolError("未配置生图模型，请在设置 > AI 模型 > 生图模型中配置。")
    try {
      const prompt = asString(args.prompt, "prompt").trim()
      if (!prompt) throw new Error("prompt 不能为空")
      const reference = await resolveReferencePngBase64(args, host)
      const picture = await host.generateImage(undefined, undefined, prompt, reference)
      const mimeType = detectImageMimeType(picture)
      return {
        ok: true,
        result: {
          content: [
            { type: "text", text: JSON.stringify({ generated: true, applied: false, bytes: picture.length, mimeType }) },
            { type: "image", data: bytesToBase64(picture), mimeType },
          ],
        },
      }
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error))
    }
  }

  const snapshot = host.snapshot(scope)
  if (WRITE_TOOLS.has(name)) {
    if (snapshot && !snapshot.editing) return toolError("当前处于交互预览模式，无法修改皮肤，请先在键设中切换到编辑模式。")
    if (host.isBusy()) return toolError("内置 AI 设计正在运行中，请稍后再试。")
  }
  if (!snapshot && name === "create_project" && !args.templateId) return toolError(noProject())
  if (name === "create_project" || name === "import_skin") {
    try {
      if (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
        throw new Error("arguments 必须是对象")
      }
      const source = projectSource(name, args, host)
      if (!await host.openProject(source)) return toolError("已取消新建或导入，当前项目未切换。")
      const opened = host.snapshot(scope)
      if (!opened) return toolError("无法读取新项目，请检查键设中的打开结果。")
      return toolOk(contextSummary(opened, scope, await host.hasImageModel?.(), appInstance))
    } catch (error) {
      return toolError(operationErrorDetail(error))
    }
  }
  if (!snapshot) return toolError(noProject())

  if (name === "get_skin_context") {
    const hasImageModel = host.hasImageModel ? await host.hasImageModel() : snapshot.hasImageModel
    return toolOk(contextSummary(snapshot, scope, hasImageModel, appInstance))
  }

  try {
    const workspace = new AiSkinWorkspace(snapshot.files, {}, snapshot.format === "bds" ? "bds" : "first")
    const images = new AiSkinImages(snapshot.images)
    switch (name) {
      case "list_project_files": {
        const prefix = typeof args.prefix === "string" ? args.prefix : ""
        const files = workspace.listFiles(prefix)
        const imageList = snapshot.images
          .filter((img) => img.path.startsWith(prefix))
          .map((img) => ({ path: img.path, slices: img.slices?.map((s) => s.index) ?? [] }))
        return toolOk({ scope, files, images: imageList })
      }
      case "list_ini_sections": {
        const path = asString(args.path, "path")
        const prefix = typeof args.prefix === "string" ? args.prefix : ""
        return toolOk({ path, ...workspace.listIniSections(path, prefix) })
      }
      case "read_project_file": {
        const path = asString(args.path, "path")
        return toolOk(workspace.readFile(path, asOptionalInt(args.offset), asOptionalInt(args.limit)))
      }
      case "read_ini_sections": {
        const path = asString(args.path, "path")
        const sections = asStringArray(args.sections, "sections")
        return toolOk({ path, ...workspace.readIniSections(path, sections) })
      }
      case "list_json_keys": {
        const path = asString(args.path, "path")
        const pointer = typeof args.pointer === "string" ? args.pointer : ""
        return toolOk({ path, pointer, ...workspace.listJsonKeys(path, pointer) })
      }
      case "read_json_paths": {
        const path = asString(args.path, "path")
        const paths = asStringArray(args.paths, "paths")
        return toolOk({ path, ...workspace.readJsonPaths(path, paths) })
      }
      case "view_image": {
        const path = asString(args.path, "path")
        const { info, png } = await images.view(path, asOptionalInt(args.slice))
        return {
          ok: true,
          result: {
            content: [
              { type: "text", text: JSON.stringify(info) },
              { type: "image", data: png, mimeType: "image/png" },
            ],
          },
        }
      }
      case "preview_animation": {
        const path = asString(args.path, "path")
        const section = asString(args.section, "section")
        const file = snapshot.files.find((entry) => entry.path === path)
        if (!file || file.syntax !== "ini") throw new Error(`找不到动画配置文件：${path}`)
        const clip = iniPreviewClip(IniDocument.parse(file.text, snapshot.format === "bds" ? "bds" : "first"), section)
        const styleId = typeof args.styleId === "string" && args.styleId.trim() ? args.styleId.trim() : undefined
        if (styleId && host.playAnimationStyle) host.playAnimationStyle(styleId)
        return toolOk({
          path,
          section,
          duration: clip.duration,
          lanes: clip.lanes,
          trackCount: clip.tracks.length,
          particleCount: clip.particles.length,
          imageClipCount: clip.images.length,
          notes: clip.notes,
          status: clip.status ?? "ok",
          playedOnCanvas: Boolean(styleId && host.playAnimationStyle),
        })
      }
      case "validate_skin": {
        return toolOk(validateMcpSkin(snapshot))
      }
      case "set_ini_value": {
        const path = asString(args.path, "path")
        workspace.readFile(path, 0, 1)
        const status = workspace.setIniValue(path, asString(args.section, "section"), asString(args.key, "key"), asString(args.value, "value"))
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ status, path, applied: changes.length > 0 })
      }
      case "set_ini_values": {
        const path = asString(args.path, "path")
        if (!Array.isArray(args.changes)) throw new Error("参数 changes 必须是数组")
        const entries = args.changes.map((item: any) => ({
          section: asString(item?.section, "section"),
          key: asString(item?.key, "key"),
          value: asString(item?.value, "value"),
        }))
        workspace.readFile(path, 0, 1)
        const result = workspace.setIniValues(path, entries)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, ...result, applied: changes.length > 0 })
      }
      case "remove_ini_value": {
        const path = asString(args.path, "path")
        workspace.readFile(path, 0, 1)
        const removed = workspace.removeIniValue(path, asString(args.section, "section"), asString(args.key, "key"))
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, removed, applied: changes.length > 0 })
      }
      case "add_ini_section": {
        const path = asString(args.path, "path")
        if (!Array.isArray(args.entries)) throw new Error("参数 entries 必须是数组")
        const entries = args.entries.map((item: any) => ({
          key: asString(item?.key, "key"),
          value: asString(item?.value, "value"),
        }))
        workspace.readFile(path, 0, 1)
        const section = workspace.addIniSection(path, asString(args.section, "section"), entries)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, section, applied: changes.length > 0 })
      }
      case "remove_ini_sections": {
        const path = asString(args.path, "path")
        const sections = asStringArray(args.sections, "sections")
        workspace.readFile(path, 0, 1)
        const renamed = workspace.removeIniSections(path, sections)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, renamed, applied: changes.length > 0 })
      }
      case "create_project_file": {
        const path = asString(args.path, "path")
        const text = asString(args.text, "text")
        workspace.createFile(path, "ini", text)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, created: true, applied: changes.length > 0 })
      }
      case "set_json_value": {
        const path = asString(args.path, "path")
        workspace.readFile(path, 0, 1)
        const status = workspace.setJsonValue(path, asString(args.pointer, "pointer"), asString(args.valueJson, "valueJson"))
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, status, applied: changes.length > 0 })
      }
      case "set_json_values": {
        const path = asString(args.path, "path")
        if (!Array.isArray(args.changes)) throw new Error("参数 changes 必须是数组")
        const entries = args.changes.map((item: any) => ({
          pointer: asString(item?.pointer, "pointer"),
          valueJson: asString(item?.valueJson, "valueJson"),
        }))
        workspace.readFile(path, 0, 1)
        const result = workspace.setJsonValues(path, entries)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, ...result, applied: changes.length > 0 })
      }
      case "replace_project_text": {
        const path = asString(args.path, "path")
        const file = workspace.listFiles().find((entry) => entry.path === path)
        if (file?.syntax !== "json") throw new Error("精确文本替换只允许用于 JSON 配置")
        workspace.readFile(path, 0, 1)
        const expected = asOptionalInt(args.expectedOccurrences) ?? 1
        const replacements = workspace.replaceText(path, asString(args.oldText, "oldText"), asString(args.newText, "newText"), expected)
        const changes = workspace.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, replacements, applied: changes.length > 0 })
      }
      case "recolor_image": {
        const path = asString(args.path, "path")
        const slice = asOptionalInt(args.slice)
        const color = asString(args.color, "color")
        const preserveNeutral = typeof args.preserveNeutral === "boolean" ? args.preserveNeutral : true
        const pixels = await images.recolor(path, color, slice, preserveNeutral)
        const changes = images.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({
          path,
          slice,
          color,
          recoloredPixels: pixels,
          applied: changes.length > 0,
          note: pixels ? undefined : "没有可着色的彩色像素；如需改灰白黑图请设 preserveNeutral=false",
        })
      }
      case "recolor_images": {
        const path = asString(args.path, "path")
        if (!Array.isArray(args.entries)) throw new Error("参数 entries 必须是数组")
        const entries = args.entries.map((item: any) => ({
          slice: asOptionalInt(item?.slice),
          color: asString(item?.color, "color"),
          preserveNeutral: typeof item?.preserveNeutral === "boolean" ? item.preserveNeutral : true,
        }))
        const result = await images.recolorMany(path, entries)
        const changes = images.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({
          path,
          ...result,
          applied: changes.length > 0,
          note: result.unchangedSlices.length ? "部分切片没有可着色的彩色像素；如需改灰白黑图请设 preserveNeutral=false" : undefined,
        })
      }
      case "paint_image": {
        const path = asString(args.path, "path")
        const slice = asOptionalInt(args.slice)
        const bytes = (await resolveImageBytes(args, host, { required: true }))!
        const keepShape = typeof args.keepShape === "boolean" ? args.keepShape : true
        await images.paint(path, bytes, slice, keepShape)
        const changes = images.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, slice, painted: true, applied: changes.length > 0 })
      }
      case "create_image": {
        const path = asString(args.path, "path")
        const bytes = (await resolveImageBytes(args, host, { required: true }))!
        const size = await images.createImage(path, bytes)
        const changes = images.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        return toolOk({ path, ...size, created: true, applied: changes.length > 0 })
      }
      case "create_sound": {
        const path = asString(args.path, "path").trim()
        const segments = path.split(/[\\/]/)
        if (!path || path.startsWith("/") || path.includes("\\") || segments.includes("..") || segments.includes(".") || !/\.(?:wav|ogg|mp3|aiff?)$/i.test(path)) {
          throw new Error(`新建音效路径无效：${path}`)
        }
        const audioBase64 = stripDataUrlPrefix(asString(args.audioBase64, "audioBase64"))
        if (!audioBase64) throw new Error("audioBase64 不能为空")
        const bytes = base64ToBytes(audioBase64)
        if (bytes.length < 12) throw new Error("音效文件数据不完整")
        const ascii = (start: number, len: number) => String.fromCharCode(...bytes.subarray(start, start + len))
        const valid = (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE")
          || ascii(0, 4) === "OggS"
          || ascii(0, 4) === "FORM"
          || ascii(0, 3) === "ID3"
          || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
        if (!valid) throw new Error("无效的音频文件头，请提供 WAV / OGG / MP3 / AIFF 数据")
        host.applyChanges(scope, snapshot, [{ path, syntax: "sound", after: bytes, created: true }])
        return toolOk({ path, bytes: bytes.length, created: true, applied: true })
      }
      case "update_skin_preview": {
        const defaultPath = snapshot.format === "bda"
          ? `${snapshot.theme}/skin/demo.png`
          : snapshot.format === "sxi"
            ? "preview.png"
            : snapshot.format === "ssf"
              ? "square_preview.png"
              : "demo.png"
        const targetPath = typeof args.path === "string" && args.path.trim() ? args.path.trim() : defaultPath
        const inputBytes = await resolveImageBytes(args, host)
        let pngBytes: Uint8Array
        if (inputBytes) {
          pngBytes = await ensurePngBytes(inputBytes)
        } else {
          const captured = await host.capturePreviewPng?.()
          if (!captured) throw new Error("当前画布预览尚未就绪，请先切换到概览或传入 filePath / pngBase64")
          pngBytes = captured
        }
        const existing = snapshot.images.find((img) => img.path === targetPath)
        if (existing) {
          host.applyChanges(scope, snapshot, [{ path: targetPath, syntax: "png", before: existing.bytes, after: pngBytes }])
        } else {
          host.applyChanges(scope, snapshot, [{ path: targetPath, syntax: "png", after: pngBytes, created: true }])
        }
        return toolOk({ path: targetPath, bytes: pngBytes.length, updated: Boolean(existing), created: !existing, applied: true })
      }
      case "generate_image": {
        if (!host.generateImage) throw new Error("未配置生图模型，请在设置 > AI 模型 > 生图模型中配置。")
        const path = asString(args.path, "path").trim()
        const slice = asOptionalInt(args.slice)
        const prompt = asString(args.prompt, "prompt").trim()
        if (!prompt) throw new Error("prompt 不能为空")
        const keepShape = typeof args.keepShape === "boolean" ? args.keepShape : true
        const customReference = await resolveReferencePngBase64(args, host)
        const exists = snapshot.images.some((img) => img.path === path)
        if (exists) {
          const reference = customReference ?? (args.useReference === false ? undefined : (await images.view(path, slice)).png)
          const picture = await host.generateImage(path, slice, prompt, reference)
          await images.paint(path, picture, slice, keepShape)
          const changes = images.changes()
          if (changes.length) host.applyChanges(scope, snapshot, changes)
          const preview = await images.view(path, slice)
          return {
            ok: true,
            result: {
              content: [
                { type: "text", text: JSON.stringify({ path, slice, painted: true, created: false, applied: changes.length > 0 }) },
                { type: "image", data: preview.png, mimeType: "image/png" },
              ],
            },
          }
        }
        if (slice !== undefined) throw new Error(`图片不存在，无法指定切片：${path}`)
        const segments = path.split(/[\\/]/)
        if (!path || path.startsWith("/") || path.includes("\\") || segments.includes("..") || segments.includes(".") || !/\.png$/i.test(path)) {
          throw new Error(`新建图片路径无效：${path}`)
        }
        const picture = await host.generateImage(path, undefined, prompt, customReference)
        const size = await images.createImage(path, picture)
        const changes = images.changes()
        if (changes.length) host.applyChanges(scope, snapshot, changes)
        const preview = await images.view(path)
        return {
          ok: true,
          result: {
            content: [
              { type: "text", text: JSON.stringify({ path, ...size, painted: false, created: true, applied: changes.length > 0 }) },
              { type: "image", data: preview.png, mimeType: "image/png" },
            ],
          },
        }
      }
      default:
        return { ok: false, code: -32602, message: `未知工具：${name}` }
    }
  } catch (error) {
    return toolError(error instanceof Error ? error.message : String(error))
  }
}
