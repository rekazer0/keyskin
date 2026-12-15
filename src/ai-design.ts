import { Agent, type AgentMessage, type AgentTool, type ThinkingLevel } from "@earendil-works/pi-agent-core"
import {
  Type,
  createModels,
  createProvider,
  envApiKeyAuth,
  type Api,
  type ImageContent,
  type Model,
  type ProviderStreams,
} from "@earendil-works/pi-ai"
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy"
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy"
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy"
import { Channel, invoke } from "@tauri-apps/api/core"
import { base64ToBytes } from "./bytes.ts"
import {
  AI_DESIGN_DIRECTIONS,
  SUBAGENT_GUIDE,
  SUBAGENT_RULES,
  aiDesignSubagentContext,
  aiDesignSystemPrompt,
  aiDesignTurnContext,
  contextText,
  type AiDesignIntensity,
  type AiDesignProject,
} from "./ai-design-prompt.ts"
import {
  compactAgentContext,
  eventStatus,
  jsonResult,
  mergeDesignUsage,
  recentConversation,
  sumAgentUsage,
  toolsFor,
  type AiDesignUsage,
  type StatusKind,
} from "./ai-design-tools.ts"
import { AiSkinImages, base64, previewImageDataUrl } from "./ai-skin-images.ts"
import { AiSkinWorkspace, type AiSkinDraftChange } from "./ai-skin-workspace.ts"
import { MODEL_APIS, modelProviderPreset, type ModelProtocol } from "./model-providers.ts"
import { modelThinking, modelThinkingLevel } from "./model-thinking.ts"
import type { ModelConfiguration } from "./model-settings.ts"

export type { AiDesignUsage }

type AiDesignConfiguration = ModelConfiguration

type AiDesignResult = {
  changes: AiSkinDraftChange[]
  response: string
  toolCalls: number
  conversation: AiDesignConversation
  usage: AiDesignUsage
  notice?: string
  variants?: AiDesignVariant[]
}

type AiDesignVariant = {
  id: string
  title: string
  changes: AiSkinDraftChange[]
  response: string
  toolCalls: number
  conversation: AiDesignConversation
  usage: AiDesignUsage
}

export type AiDesignConversation = AgentMessage[]

type AiDesignAttachments = { images: ImageContent[]; text: string }

const ATTACHMENT_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])
const ATTACHMENT_IMAGE_BYTES = 8 * 1024 * 1024
const ATTACHMENT_TEXT_CHARS = 60_000

/** Turns pasted/dropped files into model input: images as image parts, UTF-8 text files inlined into the prompt. */
export async function aiDesignAttachments(files: readonly File[]): Promise<AiDesignAttachments> {
  const images: ImageContent[] = []
  const texts: string[] = []
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (ATTACHMENT_IMAGE_TYPES.has(file.type)) {
      if (bytes.length > ATTACHMENT_IMAGE_BYTES) throw new Error(`图片过大（超过 8MB）：${file.name}`)
      images.push({ type: "image", data: base64(bytes), mimeType: file.type })
      continue
    }
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      throw new Error(`暂不支持该附件，请附加图片或文本文件：${file.name}`)
    }
    if (text.includes("\0")) throw new Error(`暂不支持该附件，请附加图片或文本文件：${file.name}`)
    const clipped = text.length > ATTACHMENT_TEXT_CHARS ? `${text.slice(0, ATTACHMENT_TEXT_CHARS)}\n…（已截断）` : text
    texts.push(`附件「${contextText(file.name, 120)}」：\n\`\`\`\n${clipped}\n\`\`\``)
  }
  return { images, text: texts.join("\n\n") }
}

type ModelHttpEvent =
  | { type: "headers"; status: number; headers: Array<[string, string]> }
  | { type: "chunk"; body: number[] }
  | { type: "end" }

function normalizedUrl(value: string): string {
  return value.trim().replace(/\/+$/, "")
}

function apiStreams(protocol: ModelProtocol): ProviderStreams {
  if (protocol === "anthropic") return anthropicMessagesApi()
  if (protocol === "google") return googleGenerativeAIApi()
  if (protocol === "openai-responses") return openAIResponsesApi()
  if (protocol === "openai-codex") return openAICodexResponsesApi()
  return openAICompletionsApi()
}

function configuredModel(config: AiDesignConfiguration, thinkingLevel: ThinkingLevel): Model<Api> {
  const api = MODEL_APIS[config.protocol]
  const id = config.model.trim()
  // Keep pi-ai's wire settings only for the protocol they describe.
  const { known, compat, reasoning, thinkingLevelMap } = modelThinking(config)
  return {
    ...known,
    id,
    name: id,
    api,
    compat,
    provider: "keyskin",
    // Settings keep the /v1 that model listing needs; the Anthropic SDK adds /v1/messages itself.
    baseUrl: api === "anthropic-messages" ? normalizedUrl(config.apiUrl).replace(/\/v1$/, "") : normalizedUrl(config.apiUrl),
    reasoning,
    thinkingLevelMap,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    // DeepSeek-style APIs count reasoning inside max_tokens; 8K truncates a long think before any tool call.
    maxTokens: thinkingLevel === "off" ? 8_192 : 32_768,
  }
}

function decodeBase64(data: string): Uint8Array {
  return base64ToBytes(data)
}

async function responseJson(response: Response): Promise<any> {
  const text = await response.text()
  if (!response.ok) throw new Error(`图片模型返回 ${response.status}：${text.slice(0, 300)}`)
  return JSON.parse(text)
}

/** Calls the saved image service through the desktop model proxy. */
async function requestImage(config: AiDesignConfiguration, prompt: string, reference: string | undefined, signal?: AbortSignal): Promise<Uint8Array> {
  const base = normalizedUrl(config.apiUrl)
  if (config.provider === "minimax-image") {
    const body = await responseJson(await nativeModelFetch(`${base}/image_generation`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey.trim()}` },
      body: JSON.stringify({ model: config.model.trim(), prompt, aspect_ratio: "1:1", response_format: "base64", n: 1 }),
      signal,
    }))
    if (body?.base_resp?.status_code) throw new Error(`图片模型返回错误：${body.base_resp.status_msg ?? body.base_resp.status_code}`)
    const data = body?.data?.image_base64?.[0]
    if (typeof data !== "string") throw new Error("图片模型没有返回图片")
    return decodeBase64(data)
  }
  if (config.protocol === "google") {
    const parts: unknown[] = [{ text: prompt }]
    if (reference) parts.push({ inlineData: { mimeType: "image/png", data: reference } })
    const body = await responseJson(await nativeModelFetch(`${base}/models/${encodeURIComponent(config.model.trim())}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey.trim() },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
      signal,
    }))
    const data = body?.candidates?.[0]?.content?.parts?.find((part: any) => part?.inlineData?.data)?.inlineData?.data
    if (typeof data !== "string") throw new Error("图片模型没有返回图片")
    return decodeBase64(data)
  }
  const model = config.model.trim()
  const body = config.protocol === "openai-codex"
    ? await codexImage(config, model, prompt, reference, signal)
    : await responseJson(await nativeModelFetch(`${base}/images/generations`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey.trim()}` },
      // gpt-image models always return base64 and reject response_format.
      body: JSON.stringify({ model, prompt, n: 1, size: "1024x1024", ...(/gpt-image/i.test(model) ? {} : { response_format: "b64_json" }) }),
      signal,
    }))
  const item = body?.data?.[0]
  if (typeof item?.b64_json === "string") return decodeBase64(item.b64_json)
  // The native proxy only reaches saved API hosts, so CDN links (e.g. CogView) cannot be downloaded.
  if (typeof item?.url === "string") throw new Error("该图片模型只返回图片链接，暂不支持；请换用能返回 b64_json 的模型")
  throw new Error("图片模型没有返回图片")
}

function decodeJwtPayload(token: string): Record<string, any> | undefined {
  const segment = token.split(".")[1]
  if (!segment) return undefined
  try {
    const normalized = segment.replace(/-/g, "+").replace(/_/g, "/")
    const padded = normalized.padEnd(normalized.length + (4 - normalized.length % 4) % 4, "=")
    const parsed = JSON.parse(new TextDecoder("utf-8").decode(base64ToBytes(padded)))
    return parsed && typeof parsed === "object" ? parsed as Record<string, any> : undefined
  } catch {
    return undefined
  }
}

/** A ChatGPT subscription draws on the Codex image routes with the signed-in account's token. */
async function codexImage(config: AiDesignConfiguration, model: string, prompt: string, reference: string | undefined, signal?: AbortSignal): Promise<any> {
  const token = await invoke<string>("model_oauth_token", { provider: config.provider })
  const claims = decodeJwtPayload(token)
  return responseJson(await nativeModelFetch(`${normalizedUrl(config.apiUrl)}/codex/images/${reference ? "edits" : "generations"}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "chatgpt-account-id": claims?.["https://api.openai.com/auth"]?.chatgpt_account_id ?? "",
      originator: "pi",
    },
    // The shape the Codex client sends: one JSON body for both routes, input images as data URLs.
    body: JSON.stringify({ model, prompt, size: "auto", ...(reference ? { images: [{ image_url: `data:image/png;base64,${reference}` }] } : {}) }),
    signal,
  }))
}

function subagentTool(
  run: (tasks: Array<{ title: string; instructions: string }>, signal?: AbortSignal) => Promise<unknown>,
): AgentTool {
  const schema = Type.Object({
    tasks: Type.Array(Type.Object({
      title: Type.String({ description: "子任务的简短标题" }),
      instructions: Type.String({ description: "完整、自包含的子任务说明：负责的文件与配置节、具体修改和目标效果" }),
    }), { minItems: 1, maxItems: 3 }),
  })
  const tool: AgentTool<typeof schema> = {
    name: "dispatch_subagents",
    label: "派发子代理",
    description: "把互不重叠的大型子任务并行派发给子代理，子代理拥有与你相同的读写工具并共享草稿；返回每个子任务的汇报。",
    parameters: schema,
    executionMode: "sequential",
    execute: async (_id, { tasks }, signal) => jsonResult({ results: await run(tasks, signal) }),
  }
  return tool as unknown as AgentTool
}

function finalResponse(agent: Agent): string {
  const message = [...agent.state.messages].reverse().find((entry) => entry.role === "assistant")
  if (!message || message.role !== "assistant") return ""
  return assistantText(message)
}

function assistantText(message: Extract<AgentMessage, { role: "assistant" }>): string {
  return message.content.flatMap((content) => content.type === "text" ? [content.text] : []).join("\n").trim()
}

async function nativeModelFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input)
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  new Headers(init.headers).forEach((value, name) => headers.set(name, value))
  if (init.body != null && typeof init.body !== "string") throw new Error("模型请求体格式不受支持")
  const signal = init.signal ?? (input instanceof Request ? input.signal : undefined)
  signal?.throwIfAborted()
  return new Promise<Response>((resolve, reject) => {
    let stream: ReadableStreamDefaultController<Uint8Array>
    let finished = false
    const finish = (error?: unknown) => {
      if (finished) return
      finished = true
      signal?.removeEventListener("abort", abort)
      if (error) { stream.error(error); reject(error) }
      else stream.close()
    }
    const abort = () => finish(new DOMException("AI 设计已取消", "AbortError"))
    const body = new ReadableStream<Uint8Array>({
      start(controller) { stream = controller },
      cancel() { finished = true; signal?.removeEventListener("abort", abort) },
    })
    const events = new Channel<ModelHttpEvent>()
    events.onmessage = (event) => {
      if (finished) return
      if (event.type === "headers") {
        resolve(new Response([204, 205, 304].includes(event.status) ? null : body, { status: event.status, headers: event.headers }))
      } else if (event.type === "chunk") stream.enqueue(new Uint8Array(event.body))
      else finish()
    }
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) { abort(); return }
    void invoke("model_http_request", {
      request: { url, method: init.method ?? (input instanceof Request ? input.method : "POST"), headers: [...headers], body: init.body ?? null },
      events,
    }).catch((error) => finish(new Error(String(error))))
  })
}

export async function generateAiImageBytes(
  config: AiDesignConfiguration,
  prompt: string,
  reference?: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  return requestImage(config, prompt, config.protocol === "google" || config.protocol === "openai-codex" ? reference : undefined, signal)
}

export async function generateAiImagePreview(config: AiDesignConfiguration, prompt: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const bytes = await requestImage(config, prompt, undefined, signal)
  signal.throwIfAborted()
  try {
    return await previewImageDataUrl(bytes)
  } catch {
    throw new Error("生图模型返回的图片无法打开，请检查模型配置后重试")
  }
}

type AiDesignOptions = {
  history?: readonly AgentMessage[]
  sessionId?: string
  variantCount?: number
  intensity?: AiDesignIntensity
  thinkingLevel?: ThinkingLevel
  /** Saved image-generation model; without it the AI can only view and recolour images. */
  imageModel?: AiDesignConfiguration
  /** Files the user pasted or dropped into the composer. */
  attachments?: AiDesignAttachments
  signal?: AbortSignal
  onStatus?: (kind: StatusKind, text: string) => void
  onTextDelta?: (delta: string) => void | Promise<void>
  onThinking?: (text: string) => void | Promise<void>
}

function canonicalHttpPrefix(raw: string): string | undefined {
  const trimmed = normalizedUrl(raw)
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
    const pathname = parsed.pathname.replace(/\/+$/, "")
    return `${parsed.origin}${pathname}`
  } catch {
    return trimmed
  }
}

function modelBasePrefixes(config: AiDesignConfiguration, imageModel?: AiDesignConfiguration): string[] {
  const prefixes = new Set<string>()
  for (const item of [config, imageModel]) {
    if (!item) continue
    const base = canonicalHttpPrefix(item.apiUrl)
    if (!base) continue
    prefixes.add(base)
    if (MODEL_APIS[item.protocol] === "anthropic-messages") {
      const stripped = base.replace(/\/v1$/, "")
      if (stripped) prefixes.add(stripped)
    }
  }
  return [...prefixes]
}

function matchesModelBase(url: string, prefixes: readonly string[]): boolean {
  let candidate: string
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    candidate = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
  } catch {
    return false
  }
  return prefixes.some((prefix) => candidate === prefix || candidate.startsWith(`${prefix}/`))
}

export async function runAiSkinDesign(
  config: AiDesignConfiguration,
  project: AiDesignProject,
  prompt: string,
  options: AiDesignOptions = {},
): Promise<AiDesignResult> {
  if (options.signal?.aborted) throw new DOMException("AI 设计已取消", "AbortError")
  if (!normalizedUrl(config.apiUrl)) throw new Error("请先配置模型 API 地址")
  if (!config.model.trim()) throw new Error("请先配置模型名称")
  if (!modelProviderPreset(config.provider).subscription && !config.apiKey.trim()) throw new Error("请先配置模型 API 密钥")
  if (!project.files.length) throw new Error("当前皮肤没有可供 AI 编辑的配置文件")

  const webviewFetch = globalThis.fetch
  const prefixes = modelBasePrefixes(config, options.imageModel)
  // Route only active model/image-model requests through the native proxy so other fetches stay untouched.
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    return matchesModelBase(url, prefixes) ? nativeModelFetch(input, init) : webviewFetch.call(globalThis, input, init)
  }
  try {
    const variantCount = Math.max(1, Math.min(AI_DESIGN_DIRECTIONS.length, Math.trunc(options.variantCount ?? 1)))
    if (variantCount === 1) return await runDesignAgent(config, project, prompt, options, true)
    // Directions are independent drafts, so they run side by side without nested subagents.
    const settled = await Promise.allSettled(AI_DESIGN_DIRECTIONS.slice(0, variantCount).map(async ({ id, title, brief }, index): Promise<AiDesignVariant> => {
      const result = await runDesignAgent(config, project, `${prompt.trim()}\n\n请制作第 ${index + 1} 个独立方案「${title}」：${brief}。和其他方案拉开明显差异；只修改当前授权范围，保留用户明确要求保留的布局和动作。`, {
        ...options,
        intensity: "bold",
        history: [],
        onTextDelta: undefined,
        onThinking: undefined,
        onStatus: (kind, text) => options.onStatus?.(kind, `方案 ${index + 1} · ${text}`),
      }, false)
      return { id, title, changes: result.changes, response: [result.response, result.notice].filter(Boolean).join("\n\n"), toolCalls: result.toolCalls, conversation: result.conversation, usage: result.usage }
    }))
    if (options.signal?.aborted) throw new DOMException("AI 设计已取消", "AbortError")
    // One failed direction should not throw away the others.
    const variants = settled.flatMap((outcome, index) => {
      if (outcome.status === "fulfilled") return [outcome.value]
      options.onStatus?.("error", `方案 ${index + 1} 未完成：${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}`)
      return []
    })
    if (!variants.length) throw (settled[0] as PromiseRejectedResult).reason
    return {
      changes: [],
      response: "",
      toolCalls: variants.reduce((sum, variant) => sum + variant.toolCalls, 0),
      conversation: [],
      usage: mergeDesignUsage(...variants.map((variant) => variant.usage)),
      variants,
    }
  } finally {
    globalThis.fetch = webviewFetch
  }
}

async function runDesignAgent(
  config: AiDesignConfiguration,
  project: AiDesignProject,
  prompt: string,
  options: AiDesignOptions,
  allowSubagents: boolean,
): Promise<AiDesignResult> {
  const workspace = new AiSkinWorkspace(project.files, {}, project.format === "bds" ? "bds" : "first")
  const thinkingLevel = modelThinkingLevel(config, options.thinkingLevel ?? "medium")
  const model = configuredModel(config, thinkingLevel)
  const api = apiStreams(config.protocol)
  const models = createModels()
  models.setProvider(createProvider({
    id: model.provider,
    name: "KeySkin configured provider",
    baseUrl: model.baseUrl,
    auth: { apiKey: envApiKeyAuth("API key", []) },
    models: [model],
    api,
  }))

  const imageAssets = new AiSkinImages(project.images ?? [])
  const imageModel = options.imageModel
  const generateImageFn = imageModel
    ? async (path: string, slice: number | undefined, imagePrompt: string, signal?: AbortSignal) => {
      // Gemini and ChatGPT edit the current picture; the plain images endpoint only draws from text.
      const reference = imageModel.protocol === "google" || imageModel.protocol === "openai-codex" ? (await imageAssets.view(path, slice)).png : undefined
      return requestImage(imageModel, imagePrompt, reference, signal)
    }
    : undefined
  const tools = toolsFor(workspace, imageAssets, generateImageFn)
  let toolCalls = 0
  const subagentUsages: AiDesignUsage[] = []
  const createAgent = (systemPrompt: string, agentTools: AgentTool[], messages: AgentMessage[]) => {
    const allowedTools = new Set(agentTools.map((tool) => tool.name))
    return new Agent({
      initialState: { systemPrompt, model, thinkingLevel, tools: agentTools, messages },
      streamFn: models.streamSimple.bind(models),
      sessionId: options.sessionId,
      transformContext: async (currentMessages) => compactAgentContext(currentMessages),
      // Subscription tokens expire within hours; the native side refreshes them when needed.
      getApiKey: () => modelProviderPreset(config.provider).subscription
        ? invoke<string>("model_oauth_token", { provider: config.provider })
        : config.apiKey.trim(),
      // WebSockets would bypass the native fetch proxy (and CORS), so ChatGPT streams over SSE.
      transport: "sse",
      toolExecution: "sequential",
      beforeToolCall: async ({ toolCall }) => {
        toolCalls += 1
        if (!allowedTools.has(toolCall.name)) return { block: true, reason: "该工具未获皮肤编辑器授权", terminate: true }
        return undefined
      },
      maxRetryDelayMs: 10_000,
    })
  }
  const baseSystemPrompt = aiDesignSystemPrompt(project.format, Boolean(project.images?.length), Boolean(imageModel))
  const attachmentImages = options.attachments?.images ?? []
  const images = [...(project.preview ? [project.preview] : []), ...attachmentImages]
  const subagentContext = aiDesignSubagentContext(project)
  const subagents = subagentTool(async (tasks, signal) => Promise.all(tasks.map(async (task, index) => {
    // Subagents share this run's workspace, so their edits land in the same draft.
    const child = createAgent(`${baseSystemPrompt}\n\n${SUBAGENT_RULES}`, tools, [])
    const label = `子任务 ${index + 1}「${contextText(task.title, 24)}」`
    const unsubscribeChild = child.subscribe((event) => {
      const status = eventStatus(event)
      if (status) options.onStatus?.(status.kind, `${label} · ${status.text.replace(/^AI\s*/, "")}`)
    })
    const abortChild = () => child.abort()
    signal?.addEventListener("abort", abortChild, { once: true })
    try {
      await child.prompt(`${subagentContext}\n\n子任务：${task.title}\n\n${task.instructions}`, attachmentImages.length ? attachmentImages : undefined)
      subagentUsages.push(sumAgentUsage(child.state.messages, 0, 1))
      return { title: task.title, error: child.state.errorMessage || undefined, report: finalResponse(child) }
    } finally {
      signal?.removeEventListener("abort", abortChild)
      unsubscribeChild()
    }
  })))
  const history = [...(options.history ?? [])]
  const agent = createAgent(
    allowSubagents ? `${baseSystemPrompt}\n\n${SUBAGENT_GUIDE}` : baseSystemPrompt,
    allowSubagents ? [...tools, subagents] : tools,
    history,
  )
  let thinking = ""
  const unsubscribe = agent.subscribe(async (event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_delta") {
      thinking += event.assistantMessageEvent.delta
      await options.onThinking?.(thinking)
    }
    const status = eventStatus(event)
    if (status) options.onStatus?.(status.kind, status.text)
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      await options.onTextDelta?.(event.assistantMessageEvent.delta)
    }
  })
  const abort = () => agent.abort()
  if (options.signal?.aborted) abort()
  else options.signal?.addEventListener("abort", abort, { once: true })
  try {
    const referenceCount = attachmentImages.length
    const referenceNote = referenceCount ? `用户附带了 ${referenceCount} 张参考图片${project.preview ? "（排在当前画布预览图之后）" : ""}。` : ""
    const turnContext = aiDesignTurnContext(project, options.intensity ?? "balanced")
    const text = [turnContext, prompt.trim(), referenceNote, options.attachments?.text].filter(Boolean).join("\n\n")
    options.signal?.throwIfAborted()
    options.onStatus?.("thinking", "AI 正在理解你的需求…")
    await agent.prompt(text, images.length ? images : undefined)
    options.signal?.throwIfAborted()
    const failed = agent.state.messages.at(-1)
    if (failed?.role === "assistant" && failed.errorMessage === "Stream ended without finish_reason" && !assistantText(failed)) {
      // Retry only the interrupted model turn, with earlier tool results still in context.
      agent.state.messages = agent.state.messages.slice(0, -1)
      thinking = ""
      options.onStatus?.("thinking", "模型回复中断，正在继续本轮…")
      options.signal?.throwIfAborted()
      await agent.continue()
      options.signal?.throwIfAborted()
    }
    const changes = [...workspace.changes(), ...imageAssets.changes()]
    const last = agent.state.messages.at(-1)
    const interrupted = agent.state.errorMessage === "Stream ended without finish_reason"
    const truncated = last?.role === "assistant" && last.stopReason === "length"
    if (interrupted && !changes.length) throw new Error("模型回复中断，没有生成修改。请重试，或调低思考强度后再试。")
    if (agent.state.errorMessage && !interrupted) throw new Error(agent.state.errorMessage)
    const reason = interrupted ? "模型回复中断。" : truncated ? "模型输出达到长度上限，可以调低思考强度或拆小需求后重试。" : ""
    if (reason && changes.length) options.onStatus?.("editing", "本轮未完成，正在校验已生成的修改…")
    else if (changes.length) options.onStatus?.("done", "正在校验修改…")
    const usage = mergeDesignUsage(sumAgentUsage(agent.state.messages, history.length), ...subagentUsages)
    return {
      changes,
      response: finalResponse(agent),
      notice: reason ? `${reason}${changes.length ? "已应用部分修改，可撤销恢复。" : "本轮没有修改皮肤。"}` : undefined,
      toolCalls,
      conversation: recentConversation(agent.state.messages),
      usage,
    }
  } finally {
    options.signal?.removeEventListener("abort", abort)
    unsubscribe()
  }
}
