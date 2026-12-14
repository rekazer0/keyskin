import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core"
import { Type } from "@earendil-works/pi-ai"
import type { AiSkinImages } from "./ai-skin-images.ts"
import type { AiSkinWorkspace } from "./ai-skin-workspace.ts"

export type AiDesignUsage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  turns: number
  subagentRuns: number
}

export type StatusKind = "thinking" | "reading" | "editing" | "done" | "error"

const CONTEXT_BLOCK_PATTERN = /<skin-context>[\s\S]*?<\/skin-context>\s*/g
const OLD_IMAGE_KEEP_RECENT = 4
const OLD_READ_KEEP_RECENT = 6
const OLD_READ_FOLD_CHARS = 4_000
const OLD_READ_PREVIEW_CHARS = 600

export function jsonResult(details: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(details) }],
    details,
  }
}

function emptyUsage(): AiDesignUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, turns: 0, subagentRuns: 0 }
}

export function mergeDesignUsage(...items: readonly AiDesignUsage[]): AiDesignUsage {
  const total = emptyUsage()
  for (const item of items) {
    total.input += item.input
    total.output += item.output
    total.cacheRead += item.cacheRead
    total.cacheWrite += item.cacheWrite
    total.totalTokens += item.totalTokens
    total.turns += item.turns
    total.subagentRuns += item.subagentRuns
  }
  return total
}

export function sumAgentUsage(messages: readonly AgentMessage[], startIndex = 0, subagentRuns = 0): AiDesignUsage {
  const total = emptyUsage()
  total.subagentRuns = subagentRuns
  for (const message of messages.slice(startIndex)) {
    if (message.role !== "assistant") continue
    total.turns += 1
    const usage = message.usage
    if (!usage) continue
    total.input += usage.input ?? 0
    total.output += usage.output ?? 0
    total.cacheRead += usage.cacheRead ?? 0
    total.cacheWrite += usage.cacheWrite ?? 0
    total.totalTokens += usage.totalTokens ?? ((usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0))
  }
  return total
}

/** Strips stale per-turn context blocks and images from kept user history so old screenshots never accumulate. */
export function recentConversation(messages: readonly AgentMessage[]): AgentMessage[] {
  const conversational = messages.flatMap<AgentMessage>((message) => {
    if (message.role === "user") {
      if (typeof message.content === "string") {
        const cleaned = message.content.replace(CONTEXT_BLOCK_PATTERN, "").trim()
        return cleaned ? [{ ...message, content: cleaned }] : []
      }
      const hadImages = message.content.some((part) => part.type === "image")
      const text = message.content
        .flatMap((part) => part.type === "text" ? [part.text.replace(CONTEXT_BLOCK_PATTERN, "").trim()] : [])
        .filter(Boolean)
        .join("\n")
      const content = text || (hadImages ? "[用户此前附带了图片]" : "")
      return content ? [{ ...message, content }] : []
    }
    if (message.role !== "assistant" || message.stopReason !== "stop") return []
    const content = message.content.filter((part) => part.type === "text")
    return content.length ? [{ ...message, content }] : []
  })
  return conversational.slice(-6)
}

/** Folds stale view_image payloads and large read_project_file dumps before each LLM turn. */
export function compactAgentContext(messages: readonly AgentMessage[]): AgentMessage[] {
  const last = messages.length - 1
  return messages.map((message, index) => {
    if (message.role !== "toolResult") return message
    const age = last - index
    if (age >= OLD_IMAGE_KEEP_RECENT && message.content.some((part) => part.type === "image")) {
      const kept = message.content.filter((part) => part.type !== "image")
      return { ...message, content: [...kept, { type: "text" as const, text: "[较早查看的图片缩略图已省略，保留上方尺寸与颜色信息]" }] }
    }
    if (age >= OLD_READ_KEEP_RECENT && message.toolName === "read_project_file") {
      let changed = false
      const content = message.content.map((part) => {
        if (part.type !== "text" || part.text.length <= OLD_READ_FOLD_CHARS) return part
        changed = true
        return {
          ...part,
          text: `${part.text.slice(0, OLD_READ_PREVIEW_CHARS)}\n…（较早读取的 ${part.text.length} 字符配置已折叠，如需请用 read_ini_sections / read_json_paths 精确读取）`,
        }
      })
      return changed ? { ...message, content } : message
    }
    return message
  })
}

export function toolsFor(
  workspace: AiSkinWorkspace,
  images: AiSkinImages,
  generateImageFn?: (path: string, slice: number | undefined, prompt: string, signal?: AbortSignal) => Promise<Uint8Array>,
): AgentTool[] {
  const readFileSchema = Type.Object({
    path: Type.String({ description: "当前上下文中已授权的项目相对路径" }),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 16_000 })),
  })
  const readFile: AgentTool<typeof readFileSchema> = {
    name: "read_project_file",
    label: "读取皮肤配置",
    description: "分页读取一个已授权配置文件，单次最多返回 16000 字符；大文件优先用 read_ini_sections / read_json_paths。",
    parameters: readFileSchema,
    executionMode: "sequential",
    execute: async (_id, { path, offset, limit }) => jsonResult(workspace.readFile(path, offset, limit)),
  }

  const listIniSectionsSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    prefix: Type.Optional(Type.String({ description: "可选前缀筛选，例如 STYLE 或 KEY" })),
  })
  const listIniSections: AgentTool<typeof listIniSectionsSchema> = {
    name: "list_ini_sections",
    label: "列出配置节",
    description: "列出 INI/CSS 文件中的所有配置节名称（可按前缀筛选），适合快速定位样式表与按键节。",
    parameters: listIniSectionsSchema,
    executionMode: "sequential",
    execute: async (_id, { path, prefix }) => jsonResult({ path, ...workspace.listIniSections(path, prefix) }),
  }

  const readIniSectionsSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    sections: Type.Array(Type.String(), { minItems: 1, maxItems: 40, description: "配置节名称，例如 STYLE72" }),
  })
  const readIniSections: AgentTool<typeof readIniSectionsSchema> = {
    name: "read_ini_sections",
    label: "读取配置节",
    description: "按名称读取 INI/CSS 配置节的全部键值，返回不存在的节名列表。",
    parameters: readIniSectionsSchema,
    executionMode: "sequential",
    execute: async (_id, { path, sections }) => jsonResult({ path, ...workspace.readIniSections(path, sections) }),
  }

  const setIniValueSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    section: Type.String({ description: "已有配置节名称；全局配置用空字符串" }),
    key: Type.String({ description: "配置键名称" }),
    value: Type.String({ description: "新的单行配置值" }),
  })
  const setIniValue: AgentTool<typeof setIniValueSchema> = {
    name: "set_ini_value",
    label: "设置皮肤配置值",
    description: "在已有 INI 配置节中新增键或修改单个键值；修改多处请改用 set_ini_values。",
    parameters: setIniValueSchema,
    executionMode: "sequential",
    execute: async (_id, { path, section, key, value }) => jsonResult({ status: workspace.setIniValue(path, section, key, value), path, section, key }),
  }

  const setIniValuesSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    changes: Type.Array(Type.Object({
      section: Type.String({ description: "已有配置节名称；全局配置用空字符串" }),
      key: Type.String({ description: "配置键名称" }),
      value: Type.String({ description: "新的单行配置值" }),
    }), { minItems: 1, maxItems: 500, description: "同一文件内要批量写入的键值列表" }),
  })
  const setIniValues: AgentTool<typeof setIniValuesSchema> = {
    name: "set_ini_values",
    label: "批量设置 INI 配置",
    description: "在同一个 INI/CSS 文件内一次批量新增或修改多个已有配置节的键值（最多 500 项），大幅减少调用轮次。",
    parameters: setIniValuesSchema,
    executionMode: "sequential",
    execute: async (_id, { path, changes }) => jsonResult({ path, ...workspace.setIniValues(path, changes) }),
  }

  const removeIniValueSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    section: Type.String({ description: "已有配置节名称；全局配置用空字符串" }),
    key: Type.String({ description: "要删除的配置键名称" }),
  })
  const removeIniValue: AgentTool<typeof removeIniValueSchema> = {
    name: "remove_ini_value",
    label: "删除皮肤配置值",
    description: "删除已有 INI 配置键；仅在用户明确要求删除该属性时使用，不能删除节或文件。",
    parameters: removeIniValueSchema,
    executionMode: "sequential",
    execute: async (_id, { path, section, key }) => jsonResult({ removed: workspace.removeIniValue(path, section, key), path, section, key }),
  }

  const addIniSectionSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    section: Type.String({ description: "新配置节名称，例如 KEY15 或 STYLE300" }),
    entries: Type.Array(Type.Object({ key: Type.String(), value: Type.String() }), { maxItems: 80, description: "按顺序写入的键值" }),
  })
  const addIniSection: AgentTool<typeof addIniSectionSchema> = {
    name: "add_ini_section",
    label: "新增配置节",
    description: "在 INI/CSS 末尾新增一个配置节（新按键 KEYn、新样式 STYLEn、新动画 ANIMn 等）。会自动同步 KEY_NUM / STYLE_NUM / ANIM_NUM；返回实际节名。",
    parameters: addIniSectionSchema,
    executionMode: "sequential",
    execute: async (_id, { path, section, entries }) => jsonResult({ section: workspace.addIniSection(path, section, entries), path }),
  }

  const createProjectFileSchema = Type.Object({
    path: Type.String({ description: "新建文件相对路径，例如 light/skin/res/anim.ini 或 light/skin/res/sparkle.til" }),
    text: Type.String({ maxLength: 60_000, description: "新建 INI/TIL 文件的完整初始文本" }),
  })
  const createProjectFile: AgentTool<typeof createProjectFileSchema> = {
    name: "create_project_file",
    label: "新建配置文件",
    description: "在皮肤资源目录中新建 .ini 或 .til 配置文件（例如为没有动画的 BDI/BDS 皮肤创建 light/skin/res/anim.ini）。",
    parameters: createProjectFileSchema,
    executionMode: "sequential",
    execute: async (_id, { path, text }) => {
      workspace.createFile(path, "ini", text)
      return jsonResult({ created: true, path })
    },
  }

  const removeIniSectionsSchema = Type.Object({
    path: Type.String({ description: "已授权的 INI/CSS 配置路径" }),
    sections: Type.Array(Type.String(), { minItems: 1, maxItems: 80 }),
  })
  const removeIniSections: AgentTool<typeof removeIniSectionsSchema> = {
    name: "remove_ini_sections",
    label: "删除配置节",
    description: "删除已有配置节（例如重排布局时去掉多余按键）。KEY 节删除后会重新连续编号并同步 KEY_NUM，返回 旧节名→新节名 映射。",
    parameters: removeIniSectionsSchema,
    executionMode: "sequential",
    execute: async (_id, { path, sections }) => jsonResult({ renamed: workspace.removeIniSections(path, sections), path }),
  }

  const listJsonKeysSchema = Type.Object({
    path: Type.String({ description: "已授权的 JSON 配置路径" }),
    pointer: Type.Optional(Type.String({ description: "可选 / 分隔路径；空字符串或省略表示根节点" })),
  })
  const listJsonKeys: AgentTool<typeof listJsonKeysSchema> = {
    name: "list_json_keys",
    label: "列出 JSON 键名",
    description: "列出 JSON 文件根对象或指定路径下的键名或数组长度，避免分页通读大 JSON 文件。",
    parameters: listJsonKeysSchema,
    executionMode: "sequential",
    execute: async (_id, { path, pointer }) => jsonResult({ path, pointer: pointer ?? "", ...workspace.listJsonKeys(path, pointer ?? "") }),
  }

  const readJsonPathsSchema = Type.Object({
    path: Type.String({ description: "已授权的 JSON 配置路径" }),
    paths: Type.Array(Type.String(), { minItems: 1, maxItems: 40, description: "用 / 分隔的键路径，例如 keys/3 或 ss_1/118；空字符串表示整个文件" }),
  })
  const readJsonPaths: AgentTool<typeof readJsonPathsSchema> = {
    name: "read_json_paths",
    label: "读取 JSON 路径",
    description: "按路径读取 JSON 配置中的若干值，返回不存在的路径列表。",
    parameters: readJsonPathsSchema,
    executionMode: "sequential",
    execute: async (_id, { path, paths }) => jsonResult({ path, ...workspace.readJsonPaths(path, paths) }),
  }

  const setJsonValueSchema = Type.Object({
    path: Type.String({ description: "已授权的 JSON 配置路径" }),
    pointer: Type.String({ minLength: 1, description: "用 / 分隔的键路径，例如 ss_1/118/s_1/c_normal" }),
    valueJson: Type.String({ maxLength: 50_000, description: "新值的 JSON 文本，例如 \"FF2080FF\"、42 或 [[0,0],[10,10]]" }),
  })
  const setJsonValue: AgentTool<typeof setJsonValueSchema> = {
    name: "set_json_value",
    label: "设置 JSON 值",
    description: "替换 JSON 配置中一个已有路径的值，或给已有对象新增成员；修改多处请改用 set_json_values。",
    parameters: setJsonValueSchema,
    executionMode: "sequential",
    execute: async (_id, { path, pointer, valueJson }) => jsonResult({ status: workspace.setJsonValue(path, pointer, valueJson), path, pointer }),
  }

  const setJsonValuesSchema = Type.Object({
    path: Type.String({ description: "已授权的 JSON 配置路径" }),
    changes: Type.Array(Type.Object({
      pointer: Type.String({ minLength: 1, description: "用 / 分隔的键路径" }),
      valueJson: Type.String({ maxLength: 50_000, description: "新值的 JSON 文本" }),
    }), { minItems: 1, maxItems: 500, description: "同一 JSON 文件内要批量写入的路径与值" }),
  })
  const setJsonValues: AgentTool<typeof setJsonValuesSchema> = {
    name: "set_json_values",
    label: "批量设置 JSON 值",
    description: "在同一个 JSON 文件内一次批量修改多个路径的值（最多 500 项），大幅减少调用轮次。",
    parameters: setJsonValuesSchema,
    executionMode: "sequential",
    execute: async (_id, { path, changes }) => jsonResult({ path, ...workspace.setJsonValues(path, changes) }),
  }

  const replaceProjectTextSchema = Type.Object({
    path: Type.String({ description: "已授权的 JSON 配置路径" }),
    oldText: Type.String({ minLength: 1, maxLength: 50_000 }),
    newText: Type.String({ maxLength: 50_000 }),
    expectedOccurrences: Type.Integer({ minimum: 1, maximum: 20 }),
  })
  const replaceProjectText: AgentTool<typeof replaceProjectTextSchema> = {
    name: "replace_project_text",
    label: "精确修改 JSON",
    description: "只对已授权 JSON 配置做精确小片段替换。替换后必须仍是有效 JSON，不能重写整个文件。",
    parameters: replaceProjectTextSchema,
    executionMode: "sequential",
    execute: async (_id, { path, oldText, newText, expectedOccurrences }) => {
      const file = workspace.listFiles().find((entry) => entry.path === path)
      if (file?.syntax !== "json") throw new Error("精确文本替换只允许用于 JSON 配置")
      return jsonResult({ replacements: workspace.replaceText(path, oldText, newText, expectedOccurrences), path })
    },
  }

  const tools: AgentTool[] = [
    readFile, listIniSections, readIniSections, setIniValue, setIniValues, removeIniValue, addIniSection, removeIniSections, createProjectFile,
    listJsonKeys, readJsonPaths, setJsonValue, setJsonValues, replaceProjectText,
  ]
  if (!images.paths().length) return tools

  const imagePath = Type.String({ description: "已授权的 PNG 路径" })
  const slice = Type.Optional(Type.Integer({ minimum: 0, description: "切片序号（.til 中 IMGn 的 n）；省略表示整张图" }))
  const viewImageSchema = Type.Object({ path: imagePath, slice })
  const viewImage: AgentTool<typeof viewImageSchema> = {
    name: "view_image",
    label: "查看图片",
    description: "查看 PNG 或其中一个切片：返回尺寸、切片列表、平均色和缩略图。",
    parameters: viewImageSchema,
    executionMode: "sequential",
    execute: async (_id, { path, slice }) => {
      const { info, png } = await images.view(path, slice)
      return { content: [{ type: "text" as const, text: JSON.stringify(info) }, { type: "image" as const, data: png, mimeType: "image/png" }], details: info }
    },
  }

  const recolorImageSchema = Type.Object({
    path: imagePath,
    slice,
    color: Type.String({ description: "目标颜色 RRGGBB" }),
    preserveNeutral: Type.Optional(Type.Boolean({ description: "默认 true：保留灰、白、黑像素（图标、文字、阴影）" })),
  })
  const recolorImage: AgentTool<typeof recolorImageSchema> = {
    name: "recolor_image",
    label: "图片改色",
    description: "把整张 PNG 或一个切片改成目标颜色，保留明暗、光泽和透明度；同张 PNG 改多个切片请改用 recolor_images。",
    parameters: recolorImageSchema,
    executionMode: "sequential",
    execute: async (_id, { path, slice, color, preserveNeutral }) => {
      const pixels = await images.recolor(path, color, slice, preserveNeutral ?? true)
      return jsonResult({ path, slice, color, recoloredPixels: pixels, note: pixels ? undefined : "没有可着色的彩色像素；如需改灰白图请设 preserveNeutral=false" })
    },
  }

  const recolorImagesSchema = Type.Object({
    path: imagePath,
    entries: Type.Array(Type.Object({
      slice,
      color: Type.String({ description: "目标颜色 RRGGBB" }),
      preserveNeutral: Type.Optional(Type.Boolean({ description: "默认 true：保留灰、白、黑像素" })),
    }), { minItems: 1, maxItems: 64, description: "同一张 PNG 中要批量改色的切片列表" }),
  })
  const recolorImages: AgentTool<typeof recolorImagesSchema> = {
    name: "recolor_images",
    label: "批量图片改色",
    description: "对同一张 PNG 中的多个切片一次批量改色（最多 64 项），减少重复编解码和调用轮次。",
    parameters: recolorImagesSchema,
    executionMode: "sequential",
    execute: async (_id, { path, entries }) => {
      const result = await images.recolorMany(path, entries)
      return jsonResult({
        path,
        ...result,
        note: result.unchangedSlices.length ? "部分切片没有可着色的彩色像素；如需改灰白图请设 preserveNeutral=false" : undefined,
      })
    },
  }
  if (!generateImageFn) return [...tools, viewImage, recolorImage, recolorImages]

  const generateImageSchema = Type.Object({
    path: imagePath,
    slice,
    prompt: Type.String({ minLength: 1, maxLength: 2_000, description: "画面描述（英文效果更好），说明主体、配色、质感，以及纯色或透明背景" }),
    keepShape: Type.Optional(Type.Boolean({ description: "默认 true：按原图透明轮廓裁剪（保持圆角按键形状）" })),
  })
  const generateImage: AgentTool<typeof generateImageSchema> = {
    name: "generate_image",
    label: "生成图片",
    description: "调用图片生成模型绘制新图，缩放填入整张 PNG 或一个切片。",
    parameters: generateImageSchema,
    executionMode: "sequential",
    execute: async (_id, { path, slice, prompt, keepShape }, signal) => {
      const picture = await generateImageFn(path, slice, prompt, signal)
      await images.paint(path, picture, slice, keepShape ?? true)
      return jsonResult({ path, slice, painted: true })
    },
  }
  return [...tools, viewImage, recolorImage, recolorImages, generateImage]
}

const TOOL_LABELS: Record<string, string> = {
  read_project_file: "读取当前面板配置",
  list_ini_sections: "列出配置节",
  read_ini_sections: "读取样式配置节",
  set_ini_value: "修改 INI 样式",
  set_ini_values: "批量修改 INI 样式",
  remove_ini_value: "删除 INI 属性",
  add_ini_section: "新增配置节",
  remove_ini_sections: "删除配置节",
  create_project_file: "新建配置文件",
  list_json_keys: "列出 JSON 键名",
  read_json_paths: "读取 JSON 配置",
  set_json_value: "修改 JSON 配置",
  set_json_values: "批量修改 JSON 配置",
  replace_project_text: "精确修改 JSON",
  dispatch_subagents: "派发子代理并行处理",
  view_image: "查看图片",
  recolor_image: "图片改色",
  recolor_images: "批量图片改色",
  generate_image: "生成图片",
}

const EDIT_TOOLS = new Set([
  "set_ini_value", "set_ini_values", "remove_ini_value", "add_ini_section", "remove_ini_sections", "create_project_file",
  "set_json_value", "set_json_values", "replace_project_text", "recolor_image", "recolor_images", "generate_image",
])

export function eventStatus(event: AgentEvent): { kind: StatusKind; text: string } | undefined {
  if (event.type === "tool_execution_start") {
    const path = typeof event.args?.path === "string" ? ` · ${event.args.path}` : ""
    return { kind: EDIT_TOOLS.has(event.toolName) ? "editing" : "reading", text: `AI ${TOOL_LABELS[event.toolName] ?? "处理项目"}${path}…` }
  }
  if (event.type === "tool_execution_end" && event.isError) {
    return { kind: EDIT_TOOLS.has(event.toolName) ? "editing" : "reading", text: `AI 操作失败：${TOOL_LABELS[event.toolName] ?? event.toolName}` }
  }
  return undefined
}
