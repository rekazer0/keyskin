import { bdaEditor, palmInspector, sogouDocuments } from "./format-modules"
import { SkinArchive } from "../skin.ts"
import { type AiSkinEditableFile, type AiSkinDraftChange } from "../ai-skin-workspace.ts"
import { bdaConfigPath } from "../bda.ts"
import { bdaDecodedSourceEditable, decodedBdaEditorSource, applyDecodedBdaSource } from "../bda-source.ts"
import { theme, orientation, selectedKeyName, aiDesignModel, aiDesignPanel, aiDesignStatus, documentName, layout, device, aiDesignThinking, aiDraftPanel, aiDesignChat, aiDesignSend, aiDraftFiles, aiDraftSummary, aiNewSession, aiDraftCancel, aiModelSettings, aiDesignIntensity, aiDesignScope } from "./dom"
import { aiDesignOptions, aiDesignOptionsOpen, aiDesignOptionsSheet } from "./dom"
import { appState } from "./state"
import { bindScrollbarActivity } from "../motion"
import { syncAiContextBar } from "./ai-workspace"
import { refreshBdaLayout } from "./bda-documents"
import { preferredPath } from "./document-context"
import { genConfigPath, styleConfigPath, legacyAnimationConfigPath, effectiveKeyValue } from "./config-context"
import { strToU8 } from "fflate"
import { type AiSkinImageFile } from "../ai-skin-images.ts"
import { type Change } from "../history.ts"
import { type AiChatRunHooks, type AiChatRunResult, type AiChatController } from "../ai-chat.ts"
import { isTauri, source, currentDeviceValue } from "./canvas-interaction"
import { isEditing, commitBatch, updateDirty } from "./edit-history"
import { type AiDesignVariants, type AiDraftVariant } from "./types"
import { type AiDesignConversation, type AiDesignUsage } from "../ai-design.ts"
import { renderFiles } from "./file-tree"
import { selectFile } from "./navigation"
import { keyboardSnapshot, refreshPreview } from "./preview-render"
import { populateKeyInspector } from "./key-inspector"
import { type ModelConfiguration, groupModelConfigurations, modelHost, modelConfigurationKey } from "../model-settings.ts"
import { modelProviderPreset } from "../model-providers.ts"
import { symbolSpan } from "../icons"
import { bindDialog } from "../dialog.ts"
import { sameBytes } from "../bytes.ts"

import { SXI_SKIN_PATH, applySxiFragments, parseSkinJson, sxiAddressPointer, sxiFragment, sxiFragmentPath } from "../palm/sxi-json.ts"
import { sxiPartAddresses } from "../palm/sxi-panel-copy.ts"
import { palmOrientation, palmTheme, PALM_SHARED_BOARD, sxiBoardAddress, sxiPointer } from "./sxi-documents"
import { palmTileSlices } from "../palm/palm-style-edit.ts"
import { tileSlices } from "../tiles.ts"
import { invoke } from "@tauri-apps/api/core"
import type { ThinkingLevel } from "@earendil-works/pi-agent-core"
import { recordAiApplication, syncAiSessionControls, wireAiSessions } from "./ai-sessions"

/** Files a panel-scoped request may change: a Sogou look keeps every key class in its own folder. */
function aiPanelFiles(target: SkinArchive): Set<string | undefined> {
  if (target.format === "ssf") {
    const folder = sogouDocuments!.ssfThemeFolder()
    return new Set([`${folder}phoneSkin.ini`, `${folder}keys.ini`, `${folder}anim.ini`, sogouDocuments!.SSF_SOUNDS_PATH])
  }
  const panelConfig = target.format === "bda"
    ? bdaConfigPath(target, theme.value, orientation.value, "appearance")
    : appState.layoutPath || appState.selectedPath || preferredPath()
  // 面板范围同时授权它引用的全局配置、样式表与动画配置：按键文字、字体、颜色和动效都定义在这些文件里。
  return new Set([panelConfig, ...target.format === "bda" ? [] : [genConfigPath(), styleConfigPath(), legacyAnimationConfigPath()]])
}

type AiValidationScope = {
  theme?: string
  orientation?: string
  files?: ReadonlySet<string>
  images?: ReadonlySet<string>
}

const variantValidationScopes = new WeakMap<AiDesignVariants, AiValidationScope>()

export function aiEditableProjectFiles(
  target: SkinArchive,
  scope: "panel" | "project" = "project",
  context?: Pick<AiValidationScope, "theme" | "orientation">,
): AiSkinEditableFile[] {
  if (target.format === "sxi") return sxiEditableFragments(target, scope, context)
  const panelFiles = aiPanelFiles(target)
  return target.names().flatMap((path) => {
    if (scope === "panel" && !panelFiles.has(path)) return []
    if (target.format === "bda") {
      if (/(?:^|\/)Info\.txt$/i.test(path) && target.isText(path)) {
        return [{ path, syntax: "ini" as const, text: target.getText(path) }]
      }
      if (!target.isBdaConfig(path) || !bdaDecodedSourceEditable(path)) return []
      const bytes = target.getBytes(path)
      if (!bytes) return []
      try {
        return [{ path, syntax: "json" as const, text: decodedBdaEditorSource(path, bytes) }]
      } catch {
        return []
      }
    }
    if (!target.isText(path) || !/(?:\.(?:ini|css|til|cnd|pop|json)$|(?:^|\/)Info\.txt$)/i.test(path)) return []
    return [{ path, syntax: /\.json$/i.test(path) ? "json" as const : "ini" as const, text: target.getText(path) }]
  })
}

// SXI is granted as skin.json parts (boards, bars, bubbles, style and animation tables, tile maps). The
// panel scope is the open board, the boards' shared settings and the style tables they draw with; the
// project scope stays within the current theme and orientation so it fits the workspace limits.
function sxiEditableFragments(
  target: SkinArchive,
  scope: "panel" | "project",
  context?: Pick<AiValidationScope, "theme" | "orientation">,
): AiSkinEditableFile[] {
  const text = target.getText(SXI_SKIN_PATH)
  const skin = parseSkinJson(text)
  const themeKey = palmTheme(context?.theme)
  const orientationKey = palmOrientation(context?.orientation === "land" ? "land" : context?.orientation === "port" ? "port" : undefined)
  const tables = ["s_info", `s_${orientationKey}`]
  const board = sxiPointer(appState.layoutPath)
  const panel = new Set([board && sxiFragmentPath(board), sxiBoardAddress(PALM_SHARED_BOARD, themeKey, orientationKey), ...tables.map((table) => sxiFragmentPath([themeKey, table, "ss_1"]))])
  const parts = sxiPartAddresses(text).flatMap((path) => {
    const pointer = sxiAddressPointer(path)!
    const granted = scope === "panel" ? panel.has(path) : pointer[0] === themeKey && [`${orientationKey}_layout`, ...tables].includes(pointer[1])
    return granted ? [{ path, syntax: "json" as const, text: JSON.stringify(sxiFragment(skin, pointer), null, 2) }] : []
  })
  if (scope === "project" && skin.info !== undefined) {
    parts.unshift({ path: sxiFragmentPath(["info"]), syntax: "json" as const, text: JSON.stringify(skin.info, null, 2) })
  }
  return parts
}

/** A Palm package's skin.json, or nothing when it does not parse. */
function skinOf(target: SkinArchive) {
  try {
    return parseSkinJson(target.getText(SXI_SKIN_PATH))
  } catch {
    return undefined
  }
}

/** PNGs beside the panel's style sheet (or every PNG for project scope), with their slices. */
export function aiEditableProjectImages(
  target: SkinArchive,
  scope: "panel" | "project" = "project",
  context?: Pick<AiValidationScope, "theme" | "orientation">,
): AiSkinImageFile[] {
  if (target.format === "bda") return []
  const activeTheme = context?.theme ?? theme.value
  const activeOrientation = context?.orientation ?? orientation.value
  const folders = target.format === "ssf" ? [sogouDocuments!.ssfThemeFolder() ?? ""]
    : target.format === "sxi" ? [`${activeTheme}/skin/${activeOrientation}/res/`, `${activeTheme}/skin/res/`]
    : [styleConfigPath().replace(/[^/]*$/, ""), `${activeTheme}/skin/res/`]
  const skin = target.format === "sxi" ? skinOf(target) : undefined
  return target.names().flatMap((path) => {
    if (!target.isImage(path) || !/\.png$/i.test(path) || scope === "panel" && !folders.some((folder) => path.startsWith(folder) && !path.slice(folder.length).includes("/"))) return []
    const tilPath = path.replace(/\.png$/i, ".til")
    const slices = skin ? palmTileSlices(skin, path)
      : target.isText(tilPath) ? tileSlices(target.readIni(tilPath)) : undefined
    return [{ path, bytes: target.getBytes(path)!, slices }]
  })
}

function aiWantsWholeProject(prompt: string): boolean {
  return /整个皮肤|全局|所有面板|全部面板|所有主题|全部主题|全项目|整个项目|全局修改/i.test(prompt)
}

function aiWantsVariants(prompt: string): boolean {
  return /多版|几版|几个方案|多个方案|多套方案|[三3]\s*个方案|不同方向|方案选择/i.test(prompt)
}

/** The scope chip: the current panel (default) or the whole skin. */
function setAiDesignScope(project: boolean): void {
  aiDesignScope.setAttribute("aria-pressed", String(project))
  aiDesignScope.querySelector("span:last-child")!.textContent = project ? "整个皮肤" : "当前面板"
  aiDesignScope.title = project ? "AI 可以修改整个皮肤的所有面板，点击改为只改当前面板" : "AI 只修改当前面板及其引用的样式，点击改为整个皮肤"
}

const MAX_AI_PREVIEW_SIDE = 768
let fallbackCacheSessionId = crypto.randomUUID()

function formatTokenCount(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k` : String(tokens)
}

function formatAiUsage(usage?: AiDesignUsage): string {
  if (!usage || !usage.totalTokens) return ""
  const promptTokens = usage.input + usage.cacheRead
  const cacheNote = usage.cacheRead > 0 && promptTokens > 0
    ? `（缓存 ${Math.round(usage.cacheRead * 100 / promptTokens)}%）`
    : ""
  return `本轮 ${formatTokenCount(usage.totalTokens)} tokens${cacheNote}`
}

function joinSummary(...parts: Array<string | undefined>): string | undefined {
  const text = parts.filter(Boolean).join(" · ")
  return text || undefined
}

export function aiPreviewImage(): { type: "image"; data: string; mimeType: string } | undefined {
  try {
    const snapshot = keyboardSnapshot(theme.value === "dark" ? "#17191f" : "#f6f7f9")
    if (!snapshot) return
    const longest = Math.max(snapshot.width, snapshot.height)
    let target = snapshot
    if (longest > MAX_AI_PREVIEW_SIDE) {
      const scale = MAX_AI_PREVIEW_SIDE / longest
      const scaled = document.createElement("canvas")
      scaled.width = Math.max(1, Math.round(snapshot.width * scale))
      scaled.height = Math.max(1, Math.round(snapshot.height * scale))
      const context = scaled.getContext("2d")
      if (context) {
        context.drawImage(snapshot, 0, 0, scaled.width, scaled.height)
        target = scaled
      }
    }
    const url = target.toDataURL("image/jpeg", 0.78)
    // 编码完立即清空位图，WebKit 不会及时回收画布显存。
    if (target !== snapshot) target.width = target.height = 0
    snapshot.width = snapshot.height = 0
    const comma = url.indexOf(",")
    if (comma < 0) return
    return { type: "image", mimeType: "image/jpeg", data: url.slice(comma + 1) }
  } catch {
    return
  }
}

export function aiSelectedKeyContext(): { label: string; sections: string[]; values: Record<string, string> } {
  if (appState.archive?.format === "ssf") {
    // A Sogou key is styled by its classes; the canvas key sections belong to the skeleton board.
    const sections = sogouDocuments!.ssfSelectedBindings().flatMap(({ binding }) => binding.sections)
    return { label: selectedKeyName.textContent?.trim() ?? "", sections: [...new Set(sections)], values: {} }
  }
  const sections = appState.selectedKeySections.slice()
  const keys = ["BACK_STYLE", "FORE_STYLE", "FONT_NAME", "FONT_SIZE", "NM_COLOR", "HL_COLOR", "CENTER", "CLICK", "LONG_CLICK", "SWIPE"]
  const values: Record<string, string> = {}
  for (const key of keys) {
    const value = sections.length ? effectiveKeyValue(sections[0], key) : undefined
    if (value !== undefined) values[key] = value
  }
  return { label: selectedKeyName.textContent?.trim() ?? "", sections, values }
}

export function syncAiDesignContext(): void {
  syncAiContextBar()
  syncAiDesignControls()
}

export function validatedAiChanges(target: SkinArchive, drafts: readonly AiSkinDraftChange[], scope?: AiValidationScope): Change[] {
  const allowed = new Map(aiEditableProjectFiles(target, "project", scope).map((file) => [file.path, file]))
  const images = new Set(aiEditableProjectImages(target, "project", scope).map((image) => image.path))
  const seen = new Set<string>()
  const fragments: Array<{ path: string; text: string }> = []
  const changes = drafts.flatMap<Change>((draft): Change[] => {
    if (seen.has(draft.path)) throw new Error(`AI 返回了重复修改：${draft.path}`)
    seen.add(draft.path)
    if (draft.created) {
      const safePreview = /^(?:demo\.png|preview\.png|square_preview\.png|(?:light|dark)\/skin\/demo\.png)$/i.test(draft.path)
      const safeNewPath = safePreview || (target.format === "ssf"
        ? /^(?:[^/]+\/){1,2}(?:anim\.ini|[^/]+\.(?:png|wav|ogg|mp3|aiff?))$/i.test(draft.path)
        : (target.format === "bdi" || target.format === "bds")
          && (
            /^(?:light|dark)\/skin\/(?:(?:port|land)\/)?res\/(?:logo\/)?[^/]+\.(?:ini|til|png|wav|ogg|mp3|aiff?)$/i.test(draft.path)
            || /^(?:light|dark)\/skin\/(?:port|land)\/(?:logo|anim)\.ini$/i.test(draft.path)
          ))
      if (!safeNewPath || draft.path.includes("..")) throw new Error(`不允许新建该路径的文件：${draft.path}`)
      if (target.getBytes(draft.path)) throw new Error(`新建文件已存在：${draft.path}`)
      const after = draft.syntax === "png" || draft.syntax === "sound" ? draft.after.slice() : strToU8(draft.after)
      return [{ kind: "bytes" as const, path: draft.path, before: undefined, after }]
    }
    if (draft.syntax === "sound") {
      if (target.format !== "bdi" && target.format !== "bds" && target.format !== "ssf") throw new Error(`当前格式不支持修改音效：${draft.path}`)
      const before = target.getBytes(draft.path)
      return [{ kind: "bytes" as const, path: draft.path, before: before?.slice(), after: draft.after.slice() }]
    }
    if (draft.syntax === "png") {
      if (!images.has(draft.path) || (scope?.images && !scope.images.has(draft.path))) throw new Error(`AI 修改了未授权图片：${draft.path}`)
      const before = target.getBytes(draft.path)!
      if (!draft.before || !sameBytes(before, draft.before)) throw new Error(`AI 运行期间图片已变化：${draft.path}`)
      return [{ kind: "bytes" as const, path: draft.path, before: before.slice(), after: draft.after.slice() }]
    }
    const editable = allowed.get(draft.path)
    if (!editable || editable.syntax !== draft.syntax || (scope?.files && !scope.files.has(draft.path))) throw new Error(`AI 修改了未授权文件：${draft.path}`)
    if (editable.text !== draft.before) throw new Error(`AI 运行期间文件已变化：${draft.path}`)
    if (draft.before === draft.after) return []
    if (target.format === "sxi") {
      fragments.push({ path: draft.path, text: draft.after })
      return []
    }
    if (target.format !== "bda" || /(?:^|\/)Info\.txt$/i.test(draft.path)) {
      return [{ kind: "text" as const, path: draft.path, before: draft.before, after: draft.after }]
    }
    const before = target.getBytes(draft.path)
    if (!before) throw new Error(`文件已不存在：${draft.path}`)
    const after = applyDecodedBdaSource(draft.path, before, draft.after)
    return [{ kind: "bytes" as const, path: draft.path, before: before.slice(), after }]
  })
  if (!fragments.length) return changes
  const before = target.getText(SXI_SKIN_PATH)
  return [...changes, { kind: "text", path: SXI_SKIN_PATH, before, after: applySxiFragments(before, fragments) }]
}

export function aiDesignErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const normalized = raw.toLowerCase()
  if (raw.startsWith("模型回复中断")) return raw
  if (normalized.includes("connection error") || normalized.includes("failed to fetch") || normalized.includes("networkerror")) {
    return "无法连接模型服务。请在设置 > AI 模型中检查 API 地址、模型名称和密钥。"
  }
  if (normalized.includes("401") || normalized.includes("unauthorized") || normalized.includes("api key")) {
    return "模型服务拒绝了请求，请检查 API 密钥是否正确或已过期。"
  }
  if (normalized.includes("404") || normalized.includes("not found")) {
    return "找不到模型接口，请检查 API 地址和协议类型是否匹配。"
  }
  if (normalized.includes("server_error") || normalized.includes("overloaded")
    || normalized.includes("429") || normalized.includes("503") || normalized.includes("529")) {
    return "模型服务当前繁忙，请稍后重试。"
  }
  return `AI 设计失败：${raw}`
}

async function runAiDesignRequest(prompt: string, hooks: AiChatRunHooks, files: readonly File[]): Promise<AiChatRunResult> {
  if (!isTauri()) {
    throw new Error("AI 设计当前仅在桌面应用中可用。")
  }
  if (!appState.archive) {
    throw new Error("请先打开一个皮肤项目。")
  }
  if (!prompt.trim()) throw new Error("请填写设计要求。")
  if (appState.aiDesignBusy) throw new Error("上一轮设计尚未结束，请稍候。")
  if (appState.aiDesignVariants) throw new Error("请先选择一个设计方向或取消，再继续对话。")
  const imageTest = files.length === 0 ? /^(?:请\s*)?(?:测试(?:一下)?\s*生图模型|试试生图模型|生图模型测试)(?:\s*[:：]\s*([\s\S]+)|[。！!？?]?)$/.exec(prompt) : null
  if (!imageTest && isEditing()) source.commit()
  const target = appState.archive
  const previewOnly = !isEditing()
  const configuration = appState.savedModels[Number(aiDesignModel.value)]
  if (!configuration && !imageTest) {
    throw new Error("请先配置 AI 模型。")
  }
  if (!imageTest && appState.aiThinkingPending.has(configuration)) throw new Error("请等待模型能力获取完成。")
  if (appState.aiDesignConversationTarget !== target) {
    appState.aiDesignConversationTarget = target
    appState.aiDesignConversation = []
    fallbackCacheSessionId = crypto.randomUUID()
  }
  appState.aiDesignBusy = true
  // Progress lives in the conversation timeline; the status line only reports outcomes.
  aiDesignPanel.dataset.state = "running"
  aiDesignStatus.textContent = ""
  syncAiDesignControls()
  try {
    if (imageTest) {
      const model = appState.savedImageModel
      if (!model) throw new Error("未配置生图模型，请在设置 > AI 模型 > 生图模型中配置。")
      await hooks.onStatus?.("正在用生图模型生成测试图片…", "thinking")
      const { generateAiImagePreview } = await import("../ai-design.ts")
      const src = await generateAiImagePreview(model, imageTest[1]?.trim() || "生成一张用于测试键盘皮肤生图能力的插画：深蓝夜空、柔和的青色极光，留出干净的中央区域，不要文字。", hooks.signal)
      hooks.signal.throwIfAborted()
      if (appState.archive !== target) throw new Error("生图期间已切换皮肤项目")
      aiDesignPanel.dataset.state = "done"
      return { fallback: "生图模型已返回测试图片，没有修改皮肤。", files: [{ type: "image", name: "生图测试.png", src }] }
    }
    const panelScope = aiDesignScope.getAttribute("aria-pressed") === "true" || aiWantsWholeProject(prompt)
      ? "project" as const
      : "panel" as const
    const mode = aiDesignIntensity.value
    const variantCount = mode === "variants" || aiWantsVariants(prompt) ? 3 : 1
    const sxiPanel = sxiPointer(appState.layoutPath)
    const panelPath = target.format === "bda"
      ? bdaConfigPath(target, theme.value, orientation.value, "appearance") ?? appState.layoutPath
      : target.format === "ssf" ? sogouDocuments!.ssfSkinPath() ?? appState.selectedPath
        : sxiPanel ? sxiFragmentPath(sxiPanel) : appState.layoutPath || appState.selectedPath || preferredPath()
    const project = {
      format: target.format,
      skinName: documentName.textContent?.trim() ?? "",
      skinPath: appState.currentPath.split(/[\\/]/).pop() ?? "",
      theme: theme.value,
      orientation: orientation.value,
      layout: layout.value,
      keyboard: device.options[device.selectedIndex]?.textContent?.trim() || currentDeviceValue(),
      panelPath,
      panelScope,
      selectedKey: aiSelectedKeyContext(),
      preview: aiPreviewImage(),
      files: aiEditableProjectFiles(target, panelScope),
      images: aiEditableProjectImages(target, panelScope),
    }
    const validationScope: AiValidationScope = {
      theme: project.theme,
      orientation: project.orientation,
      files: new Set(project.files.map((file) => file.path)),
      images: new Set(project.images.map((image) => image.path)),
    }
    const { aiDesignAttachments, runAiSkinDesign } = await import("../ai-design.ts")
    const attachments = files.length ? await aiDesignAttachments(files) : undefined
    const result = await runAiSkinDesign(configuration, project, prompt, {
      imageModel: appState.savedImageModel,
      attachments,
      history: appState.aiDesignConversation,
      sessionId: appState.aiSessionId || fallbackCacheSessionId,
      variantCount,
      intensity: mode === "refine" || mode === "bold" ? mode : "balanced",
      thinkingLevel: aiDesignThinking.value as ThinkingLevel,
      signal: hooks.signal,
      onStatus: async (kind, text) => {
        if (hooks.signal.aborted || appState.archive !== target) return
        await hooks.onStatus?.(text, kind)
      },
      onTextDelta: hooks.onTextDelta,
      onThinking: hooks.onThinking,
    })
    if (hooks.signal.aborted) throw new DOMException("AI 设计已取消", "AbortError")
    if (appState.archive !== target) throw new Error("AI 运行期间已切换皮肤项目，本轮修改未应用")
    const usageText = formatAiUsage(result.usage)
    if (previewOnly) {
      appState.aiDesignConversation = result.conversation
      aiDesignPanel.dataset.state = "done"
      aiDesignStatus.textContent = "交互预览仅支持 AI 分析，不能修改皮肤"
      return {
        fallback: result.response || (result.notice ? "" : "AI 分析完成。交互预览不能修改皮肤。"),
        summary: joinSummary(result.notice && (result.changes.length ? "本轮未完成；交互预览未保留任何修改。" : result.notice), usageText),
      }
    }
    if (!isEditing()) throw new Error("已退出编辑模式，本轮修改未应用")
    if (result.variants?.length) {
      const variants = result.variants.flatMap<AiDraftVariant>((variant) => {
        try {
          const changes = validatedAiChanges(target, variant.changes, validationScope)
          return [{
            id: variant.id,
            title: variant.title,
            changes,
            drafts: variant.changes,
            conversation: variant.conversation,
            response: variant.response,
          }]
        } catch (error) {
          throw new Error(`${variant.title}：${aiDesignErrorMessage(error)}`)
        }
      })
      const choice: AiDesignVariants = { target, variants }
      variantValidationScopes.set(choice, validationScope)
      setAiDesignVariants(choice)
      return {
        fallback: `已生成 ${variants.length} 个设计方向，点击即可直接应用并支持撤销。`,
        summary: joinSummary("方案已就绪 · 选择后直接应用", usageText),
      }
    }
    const changes = validatedAiChanges(target, result.changes, validationScope)
    if (!changes.length) {
      appState.aiDesignConversation = result.conversation
      aiDesignPanel.dataset.state = "done"
      return { fallback: result.response || (result.notice ? "" : "本轮没有修改皮肤。"), summary: joinSummary(result.notice, usageText) }
    }
    applyAiChanges(target, changes, result.conversation)
    return {
      fallback: result.response,
      summary: joinSummary(result.notice ?? `已修改 ${changes.length} 个文件，可撤销。`, usageText),
    }
  } catch (error) {
    if (appState.archive === target) {
      aiDesignPanel.dataset.state = hooks.signal.aborted ? "stopped" : "error"
      // The conversation already shows the error; repeating it above reads as a second failure.
      aiDesignStatus.textContent = hooks.signal.aborted ? "已停止 · 未应用任何修改" : ""
    }
    if (hooks.signal.aborted) throw error
    throw new Error(aiDesignErrorMessage(error))
  } finally {
    appState.aiDesignBusy = false
    syncAiDesignControls()
  }
}

function createAiVariantReview(variant: AiDraftVariant, index: number): HTMLLIElement {
  const item = document.createElement("li")
  item.className = "ai-variant-card"
  const button = document.createElement("button")
  button.type = "button"
  button.className = "ai-variant-select"
  button.dataset.variantId = variant.id
  button.innerHTML = `<span class="ai-variant-index">${index + 1}</span><span class="ai-variant-copy"><span class="ai-variant-head"><strong></strong><small></small></span></span>`
  button.append(symbolSpan("chevron-right"))
  button.querySelector("strong")!.textContent = variant.title
  button.querySelector("small")!.textContent = `${variant.changes.length} 个文件`
  if (variant.response.trim()) {
    const note = document.createElement("p")
    note.className = "ai-variant-note"
    note.textContent = variant.response.trim().slice(0, 180)
    button.querySelector(".ai-variant-copy")!.append(note)
  }
  button.addEventListener("click", () => chooseAiVariant(variant.id))
  item.append(button)
  return item
}

function chooseAiVariant(id: string): void {
  const choice = appState.aiDesignVariants
  const variant = choice?.variants.find((item) => item.id === id)
  if (!choice || !variant) return
  if (appState.archive !== choice.target) {
    setAiDesignVariants(undefined)
    aiDesignStatus.textContent = "皮肤项目已切换，方案已取消。"
    return
  }
  if (!isEditing() || appState.aiDesignBusy) {
    aiDesignStatus.textContent = "请在编辑模式下应用方案，并等待生成结束。"
    return
  }
  source.commit()
  let changes: Change[]
  try {
    changes = validatedAiChanges(choice.target, variant.drafts, variantValidationScopes.get(choice))
  } catch (error) {
    aiDesignPanel.dataset.state = "error"
    aiDesignStatus.textContent = `${aiDesignErrorMessage(error)}。方案未应用，请取消后重新生成。`
    return
  }
  setAiDesignVariants(undefined)
  if (!changes.length) {
    appState.aiDesignConversation = variant.conversation
    aiDesignPanel.dataset.state = "done"
    aiDesignStatus.textContent = `「${variant.title}」没有产生皮肤修改。`
    return
  }
  applyAiChanges(choice.target, changes, variant.conversation, `已应用「${variant.title}」的 ${changes.length} 个文件修改，可使用撤销恢复`)
}

export function setAiDesignVariants(choice: AiDesignVariants | undefined): void {
  appState.aiDesignVariants = choice
  aiDraftPanel.hidden = !choice
  aiDesignChat.toggleAttribute("data-draft", Boolean(choice))
  syncAiDesignControls()
  if (!choice) {
    aiDraftFiles.replaceChildren()
    return
  }
  aiDesignPanel.dataset.state = "review"
  aiDesignStatus.textContent = ""
  aiDraftSummary.textContent = `${choice.variants.length} 个设计方向 · 点击直接应用`
  aiDraftFiles.replaceChildren(...choice.variants.map((variant, index) => createAiVariantReview(variant, index)))
}

export function clearAiDesignVariants(): void {
  setAiDesignVariants(undefined)
}

function applyAiChanges(
  target: SkinArchive,
  changes: Change[],
  conversation: AiDesignConversation,
  statusText = `已修改 ${changes.length} 个文件，可使用撤销恢复`,
): void {
  if (appState.archive !== target || !changes.length) return
  commitBatch(changes)
  appState.aiDesignConversation = conversation
  aiDesignPanel.dataset.state = "done"
  aiDesignStatus.textContent = statusText
  recordAiApplication(changes.length)
  refreshAfterAiChanges(target)
}

export function refreshAfterAiChanges(target: SkinArchive): void {
  if (target.format === "bda") refreshBdaLayout(appState.layoutPath)
  else if (target.isText(appState.layoutPath)) appState.layoutDocument = target.readIni(appState.layoutPath)
  renderFiles()
  if (appState.selectedPath && (
    target.getBytes(appState.selectedPath) || bdaEditor?.isBdaAppearancePartPath(appState.selectedPath) ||
    palmInspector?.sxiPointer(appState.selectedPath) || sogouDocuments?.isSsfBoardPath(appState.selectedPath)
  )) {
    selectFile(appState.selectedPath, appState.sidebarView, "document", true)
  }
  refreshPreview()
  populateKeyInspector()
  updateDirty()
}

export function ensureAiChat(): Promise<AiChatController> {
  appState.aiChatInitialization ??= Promise.all([import("../ai-chat.ts"), import("../model-thinking.ts")])
    .then(async ([{ connectAiChat }, thinking]) => {
      const controller = await connectAiChat(aiDesignChat, runAiDesignRequest, aiDesignSend)
      if (aiDesignChat.shadowRoot) bindScrollbarActivity(aiDesignChat.shadowRoot)
      appState.aiThinking = thinking
      appState.aiChatController = controller
      syncAiDesignThinking()
      syncAiDesignControls()
      return controller
    })
    .catch((error) => { appState.aiChatInitialization = undefined; throw error })
  return appState.aiChatInitialization
}

export function syncAiDesignControls(): void {
  aiDesignModel.disabled = appState.aiDesignBusy || appState.savedModels.length === 0
  aiDesignThinking.disabled = aiDesignIntensity.disabled = aiDesignModel.disabled
  const configuration = appState.savedModels[Number(aiDesignModel.value)]
  const fetchingThinking = Boolean(configuration && appState.aiThinkingPending.has(configuration))
  aiDesignThinking.disabled ||= fetchingThinking
  aiDesignScope.disabled = appState.aiDesignBusy
  aiDesignOptionsOpen.hidden = !appState.savedModels.length
  aiDesignOptionsOpen.disabled = aiDesignModel.disabled
  syncOptionsTitle()
  aiNewSession.disabled = appState.aiDesignBusy || Boolean(appState.aiDesignVariants)
  syncAiSessionControls()
  // Pending direction choices wait for a selection or cancel; deep-chat keeps its stop
  // button during a run, so only the idle submit state is affected.
  appState.aiChatController?.setEnabled(!appState.aiDesignVariants && !fetchingThinking && appState.savedModels.length > 0)
  aiDraftCancel.disabled = appState.aiDesignBusy
}

const AI_DESIGN_MODEL_KEY = "ai-design-model"

/** The chat stays on the model the user picked last, across restarts. */
function rememberAiDesignModel(): void {
  const selected = appState.savedModels[Number(aiDesignModel.value)]
  try {
    if (selected) localStorage.setItem(AI_DESIGN_MODEL_KEY, modelConfigurationKey(selected))
  } catch {}
  syncAiDesignThinking()
}

function syncAiDesignThinking(): void {
  const configuration = appState.savedModels[Number(aiDesignModel.value)]
  if (!configuration || !appState.aiThinking) return
  const { modelThinking, modelThinkingLevel } = appState.aiThinking
  let preferred = "medium"
  try { preferred = localStorage.getItem("ai-thinking-level") || "medium" } catch {}
  const { levels, identified } = modelThinking(configuration)
  aiDesignThinking.replaceChildren(...levels.map((level) => new Option(identified ? level : "未识别", level)))
  aiDesignThinking.value = modelThinkingLevel(configuration, preferred)
  aiDesignThinking.title = identified ? "模型支持的思考等级" : "未识别思考等级，可在设置中为此模型自定义"
  syncAiDesignControls()
  const key = modelConfigurationKey(configuration)
  if (!isTauri() || configuration.thinkingOverride?.length || configuration.thinkingLevels || appState.aiThinkingRequests.has(key)) return
  const subscription = configuration.provider === "chatgpt-subscription"
  const deepseek = configuration.protocol === "openai-chat" && modelHost(configuration.apiUrl) === "api.deepseek.com" && /^https:\/\//i.test(configuration.apiUrl)
  if (!subscription && !deepseek) return
  appState.aiThinkingRequests.add(key)
  if (subscription) {
    appState.aiThinkingPending.add(configuration)
    syncAiDesignControls()
  }
  void invoke<ThinkingLevel[] | null>("fetch_model_thinking_levels", { configuration }).then((supported) => {
    if (supported?.length) configuration.thinkingLevels = supported
    if (appState.savedModels[Number(aiDesignModel.value)] !== configuration) return
    if (supported?.length) syncAiDesignThinking()
  }).catch((error) => {
    if (appState.savedModels[Number(aiDesignModel.value)] === configuration) aiDesignThinking.title = `获取思考等级失败：${String(error)}`
    appState.aiThinkingRequests.delete(key)
  }).finally(() => {
    appState.aiThinkingPending.delete(configuration)
    syncAiDesignControls()
  })
}

export function syncModelProfiles(all: ModelConfiguration[]): void {
  const current = appState.savedModels[Number(aiDesignModel.value)]
  let remembered: string | null = null
  try { remembered = localStorage.getItem(AI_DESIGN_MODEL_KEY) } catch {}
  const models = all.filter((model) => model.kind !== "image")
  appState.savedImageModel = all.find((model) => model.kind === "image")
  appState.savedModels = models
  // One optgroup per provider account; option values stay indexes into the flat saved list.
  const groups = groupModelConfigurations(models)
  const labels = groups.map((group) => modelProviderPreset(group.provider).label)
  aiDesignModel.replaceChildren(...groups.map((group, index) => {
    const optgroup = document.createElement("optgroup")
    optgroup.label = labels.indexOf(labels[index]) === labels.lastIndexOf(labels[index]) ? labels[index] : `${labels[index]} · ${modelHost(group.apiUrl)}`
    optgroup.append(...group.models.map((model) => {
      const flat = models.findIndex((item) => item.provider === group.provider && item.apiUrl === group.apiUrl && item.apiKey === group.apiKey && item.model === model)
      return new Option(model, String(flat))
    }))
    return optgroup
  }))
  if (!models.length) aiDesignModel.replaceChildren(new Option("请先配置模型", ""))
  // Keep the chat on the same model when the list is reordered or shortened.
  const key = current ? modelConfigurationKey(current) : remembered
  const index = key ? models.findIndex((model) => modelConfigurationKey(model) === key) : -1
  if (models.length) aiDesignModel.value = String(Math.max(index, 0))
  aiDesignModel.hidden = models.length === 0
  aiDesignThinking.hidden = aiDesignIntensity.hidden = aiDesignModel.hidden
  aiModelSettings.hidden = models.length > 0
  appState.aiThinkingRequests.clear()
  syncAiDesignThinking()
  syncAiDesignControls()
}

function syncOptionsTitle(): void {
  aiDesignOptionsOpen.title = `设计选项 · ${aiDesignIntensity.selectedOptions[0].text} · ${aiDesignThinking.selectedOptions[0]?.text ?? "自动"}`
}

let aiPanelWired = false

export function wireAiPanel(): void {
  if (aiPanelWired) return
  aiPanelWired = true
  const toolbar = aiDesignOptions.parentElement!
  const optionsBody = aiDesignOptionsSheet.querySelector(".ui-dialog-body")!
  bindDialog(aiDesignOptionsSheet)
  aiDesignOptionsOpen.addEventListener("click", () => {
    optionsBody.append(aiDesignOptions)
    aiDesignOptionsSheet.showModal()
    aiDesignIntensity.focus()
  })
  aiDesignOptionsSheet.addEventListener("close", () => toolbar.prepend(aiDesignOptions))
  aiDesignThinking.addEventListener("change", () => {
    localStorage.setItem("ai-thinking-level", aiDesignThinking.value)
    syncOptionsTitle()
  })
  aiDesignIntensity.value = localStorage.getItem("ai-design-intensity") || "balanced"
  if (!aiDesignIntensity.value) aiDesignIntensity.value = "balanced"
  aiDesignIntensity.addEventListener("change", () => {
    localStorage.setItem("ai-design-intensity", aiDesignIntensity.value)
    syncOptionsTitle()
  })
  aiDesignScope.addEventListener("click", () => setAiDesignScope(aiDesignScope.getAttribute("aria-pressed") !== "true"))
  aiDesignModel.addEventListener("change", rememberAiDesignModel)
  wireAiSessions()
  aiDraftCancel.addEventListener("click", () => {
    setAiDesignVariants(undefined)
    aiDesignPanel.dataset.state = "idle"
    aiDesignStatus.textContent = "已取消选择 · 本轮未修改皮肤，可调整要求后重试"
  })
  syncAiDesignContext()
}
