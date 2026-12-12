import "./ai-design-panel.css"
import "deep-chat"
import type { DeepChat } from "deep-chat"
import type { MessageFiles } from "deep-chat/dist/types/messageFile"
import { aiChatAuxiliaryStyle } from "./ai-chat-styles"
import { iconMarkup } from "./icons"

export type AiChatRunHooks = {
  signal: AbortSignal
  onTextDelta: (delta: string) => Promise<void>
  onStatus?: (text: string, kind?: StepKind) => Promise<void>
  onThinking?: (text: string) => Promise<void>
}

export type AiChatRunResult = {
  fallback: string
  summary?: string
  files?: MessageFiles
}

type AiChatRun = (prompt: string, hooks: AiChatRunHooks, files: readonly File[]) => Promise<AiChatRunResult>

export type AiChatSnapshot = {
  messages: ReturnType<DeepChat["getMessages"]>
  input: string
  attachments: File[]
  timelines: { group: number; position: number; node: HTMLElement }[]
}

export type AiChatController = {
  clear: () => void
  focus: () => void
  setEnabled: (enabled: boolean) => void
  setInput: (text: string) => void
  snapshot: () => AiChatSnapshot
  restore: (snapshot: AiChatSnapshot) => void
}

type StepKind = "thinking" | "reading" | "editing" | "done" | "error"

type RunStep = { kind: StepKind; text: string }

type RunState = {
  id: string
  bodyId: string
  startedAt: number
  count: number
  steps: RunStep[]
  reasoning: string
  status: "running" | "done" | "stopped" | "error"
  finishedAt?: number
  timer?: ReturnType<typeof setInterval>
  frame?: number
}

function stepRow(step: RunStep): HTMLLIElement {
  const item = document.createElement("li")
  item.className = "ai-run-step"
  item.dataset.kind = step.kind
  item.innerHTML = `<span class="ai-run-step-icon">${stepIcon(step.kind)}</span>`
  const label = document.createElement("span")
  label.className = "ai-run-step-text"
  label.textContent = step.text
  item.append(label)
  return item
}

/** 1.4px stroke glyphs, matching the inspector's system symbols. */
function stepIcon(kind: StepKind): string {
  const names: Record<StepKind, string> = { thinking: "sparkles", reading: "file-text", editing: "pen-line", done: "check", error: "circle-alert" }
  return iconMarkup(names[kind], 16, 1.4)
}

/** Steps arrive as “AI 读取 project.bds…” (or “方案 1 · AI …”) — the panel already says who is acting. */
function stepText(text: string): string {
  return text.replace(/^((?:方案 \d+ · )?)AI\s*/, "$1").trim()
}

function duration(seconds: number): string {
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`
}

function runMarkup(id: string, bodyId: string): string {
  return `<section class="ai-run" id="${id}" aria-label="AI 处理步骤" data-state="running">`
    + `<button class="ai-run-head" type="button" aria-expanded="true" aria-controls="${bodyId}">`
    + `<span class="ai-run-spark" aria-hidden="true">${iconMarkup("sparkles", 14)}</span>`
    + '<span class="ai-run-label">思考中…</span>'
    + '<span class="ai-run-caret" aria-hidden="true">' + iconMarkup("chevron-down", 16) + "</span>"
    + "</button>"
    + `<div class="ai-run-body" id="${bodyId}">`
    + '<ol class="ai-run-steps"></ol>'
    + '<details class="ai-run-think" hidden><summary>思考过程</summary><div class="ai-run-think-text"></div></details>'
    + "</div></section>"
}

function configureAppearance(chat: DeepChat): void {
  // deep-chat's styles are inline or live in its shadow root; custom properties
  // inherit through it, so referencing the design tokens keeps the conversation
  // on the panel's palette and follows theme switches without reconnecting.
  const text = "var(--text)", muted = "var(--tertiary)", secondary = "var(--secondary)"
  const sunken = "var(--material-content)", radiusLg = "var(--radius-lg)", sm = "var(--font-size-sm)"

  chat.chatStyle = {
    width: "100%",
    height: "100%",
    border: "0",
    borderRadius: "0",
    backgroundColor: "transparent",
    color: text,
    // An explicit family also stops deep-chat from injecting its Google Fonts
    // stylesheet, which the CSP blocks and the offline desktop app cannot load.
    fontFamily: "var(--font-ui)",
  }
  chat.inputAreaStyle = {
    width: "auto",
    alignSelf: "end",
    margin: "0 var(--_chat-right) var(--_chat-bottom) var(--_chat-left)",
    border: "0",
    backgroundColor: "transparent",
    boxShadow: "none",
  }
  // The box grows with its text and its top edge drags it taller; the bottom band holds the model picker
  // (overlaid from the panel) and the send button.
  chat.textInput = {
    placeholder: { text: "想改哪里？", style: { color: muted } },
    characterLimit: 8_000,
    styles: {
      text: { color: text, fontSize: "var(--_chat-input-font, var(--font-size-sm))", lineHeight: "1.5", padding: "var(--_chat-input-padding)",
        boxSizing: "border-box", minHeight: "var(--ai-chat-input-min-height)", maxHeight: "var(--ai-chat-input-max-height)", overflowY: "auto" },
      container: {
        width: "100%", boxSizing: "border-box", margin: "0", paddingBottom: "var(--ai-chat-input-footer)",
        height: "auto", maxHeight: "none", overflow: "hidden",
        border: "1px solid var(--_chat-input-border, var(--line-strong))", borderRadius: "var(--_chat-input-radius, var(--radius-lg))",
        backgroundColor: "var(--_composer-surface, var(--control))", boxShadow: "var(--_chat-input-shadow, var(--shadow-sm))",
      },
      focus: { borderColor: `var(--_chat-input-focus, ${secondary})` },
    },
  }

  chat.auxiliaryStyle = aiChatAuxiliaryStyle()
  chat.messageStyles = {
    default: {
      shared: { bubble: { fontSize: sm, lineHeight: "1.7" } },
      user: {
        bubble: {
          color: text,
          backgroundColor: sunken,
          border: "0",
          borderRadius: radiusLg,
          boxShadow: "none",
          padding: "8px 12px",
          maxWidth: "86%",
        },
      },
      ai: {
        bubble: {
          color: text,
          backgroundColor: "transparent",
          border: "0",
          borderRadius: "0",
          boxShadow: "none",
          padding: "0",
          maxWidth: "100%",
        },
      },
    },
  }
  chat.submitButtonStyles = { position: "inside-end" }
  chat.focusMode = { smoothScroll: true, streamAutoScroll: true, fade: false }
  chat.scrollButton = { smoothScroll: true }
  chat.errorMessages = { displayServiceErrorMessages: false }
  chat.remarkable = { linkTarget: "_blank", breaks: true, html: false }
}

// min/max-height on the input clamp whatever height the drag asks for.
function resizeGrip(input: HTMLElement): HTMLElement {
  const grip = document.createElement("div")
  grip.className = "ai-resize"
  grip.tabIndex = 0
  grip.setAttribute("role", "separator")
  grip.setAttribute("aria-orientation", "horizontal")
  grip.setAttribute("aria-label", "拖动调整输入框高度")
  grip.onpointerdown = (event) => {
    event.preventDefault()
    const startY = event.clientY
    const startHeight = input.offsetHeight
    grip.setPointerCapture(event.pointerId)
    grip.dataset.dragging = ""
    grip.onpointermove = (move) => { input.style.height = `${startHeight + startY - move.clientY}px` }
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; delete grip.dataset.dragging }
  }
  grip.onkeydown = (event) => {
    const step = event.key === "ArrowUp" ? 24 : event.key === "ArrowDown" ? -24 : 0
    if (!step) return
    event.preventDefault()
    input.style.height = `${input.offsetHeight + step}px`
  }
  return grip
}

function safeShadowHref(anchor: Element, raw: string): boolean {
  const trimmed = raw.trim()
  if (anchor.getAttribute("download") !== null && anchor.closest?.(".image-message") && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return true
  if (typeof URL !== "function") return /^https?:\/\//i.test(trimmed)
  try { return /^https?:$/.test(new URL(trimmed).protocol) } catch { return false }
}

function sanitizeShadowLink(anchor: Element): void {
  const href = anchor.getAttribute("href")
  if (href === null) return
  if (!safeShadowHref(anchor, href)) { anchor.removeAttribute("href"); anchor.removeAttribute("target"); return }
  if (anchor.getAttribute("target") === "_blank") anchor.setAttribute("rel", "noopener noreferrer")
}

function sanitizeShadowLinks(root: Node | null | undefined): void {
  if (!root) return
  if ("tagName" in root && (root as Element).tagName === "A") sanitizeShadowLink(root as Element)
  if (typeof (root as ParentNode).querySelectorAll === "function") (root as ParentNode).querySelectorAll("a[href]").forEach(sanitizeShadowLink)
}

export async function connectAiChat(element: HTMLElement, run: AiChatRun, sendButton: HTMLButtonElement): Promise<AiChatController> {
  await customElements.whenDefined("deep-chat")
  const chat = element as DeepChat
  configureAppearance(chat)

  let activeController: AbortController | undefined
  let submitEnabled = true
  const inputElement = () => chat.shadowRoot?.querySelector<HTMLElement>("#text-input")
  const validateInput = (text?: string) => Boolean(text?.trim()) && (text?.length ?? 0) <= 8_000
  const syncSendButton = () => {
    const running = Boolean(activeController)
    const label = running ? "停止生成" : "发送消息"
    if (sendButton.getAttribute("aria-label") !== label) {
      sendButton.setAttribute("aria-label", label)
      sendButton.title = label
      sendButton.innerHTML = iconMarkup(running ? "square" : "arrow-up", 16)
    }
    sendButton.disabled = activeController ? activeController.signal.aborted : !submitEnabled || !validateInput(inputElement()?.innerText)
    sendButton.dataset.variant = running || sendButton.disabled ? "filled" : "primary"
  }
  // Keep clicks and Enter on the same deep-chat submission and cancellation paths.
  sendButton.onclick = () => {
    chat.shadowRoot?.querySelector<HTMLElement>('.input-button[role="button"]')?.click()
    syncSendButton()
  }

  let attachments: File[] = []
  let attachmentStrip: HTMLElement | undefined
  const paintAttachments = () => {
    if (!attachmentStrip) return
    attachmentStrip.querySelectorAll("img").forEach((image) => URL.revokeObjectURL(image.src))
    attachmentStrip.replaceChildren(...attachments.map((file, index) => {
      const chip = document.createElement("span")
      chip.className = "ai-attachment"
      if (file.type.startsWith("image/")) {
        const image = document.createElement("img")
        image.src = URL.createObjectURL(file)
        image.alt = ""
        chip.append(image)
      }
      const name = document.createElement("span")
      name.className = "ai-attachment-name"
      name.textContent = file.name || "粘贴的图片"
      name.title = name.textContent
      const remove = document.createElement("button")
      remove.type = "button"
      remove.textContent = "×"
      remove.setAttribute("aria-label", `移除附件 ${name.textContent}`)
      remove.onclick = () => {
        attachments = attachments.filter((_, other) => other !== index)
        paintAttachments()
      }
      chip.append(name, remove)
      return chip
    }))
  }
  const addAttachments = (files: readonly File[]) => {
    // shortcut: 8 files per message keeps prompts bounded; raise if users need more.
    attachments = [...attachments, ...files].slice(0, 8)
    paintAttachments()
  }

  let shadowHardened: ShadowRoot | undefined, observedMessages: HTMLElement | undefined, messageObserver: MutationObserver | undefined
  const hardenShadowLinks = () => {
    const shadow = chat.shadowRoot
    if (!shadow) return
    if (shadowHardened !== shadow && typeof shadow.addEventListener === "function") {
      shadowHardened = shadow
      shadow.addEventListener("click", (event) => {
        const anchor = typeof (event.target as Element | null)?.closest === "function" ? (event.target as Element).closest("a[href]") : null
        if (!anchor) return
        if (!safeShadowHref(anchor, anchor.getAttribute("href") ?? "")) {
          event.preventDefault(); event.stopImmediatePropagation()
          anchor.removeAttribute("href"); anchor.removeAttribute("target")
        } else if (anchor.getAttribute("target") === "_blank") anchor.setAttribute("rel", "noopener noreferrer")
      }, true)
    }
    const messages = shadow.querySelector<HTMLElement>("#messages")
    if (!messages || observedMessages === messages) return
    messageObserver?.disconnect(); observedMessages = messages; sanitizeShadowLinks(messages)
    if (typeof MutationObserver !== "function") return
    messageObserver = new MutationObserver((records) => {
      for (const r of records) r.type === "attributes" ? sanitizeShadowLink(r.target as Element) : r.addedNodes.forEach(sanitizeShadowLinks)
    })
    messageObserver.observe(messages, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "target"] })
  }

  chat.onComponentRender = () => {
    hardenShadowLinks()
    const input = inputElement()
    input?.setAttribute("aria-label", "描述你想要的皮肤效果")
    const box = chat.shadowRoot?.querySelector<HTMLElement>("#text-input-container")
    if (input && box && !box.querySelector(".ai-resize")) box.prepend(resizeGrip(input))
    if (input && box && !attachmentStrip?.isConnected) {
      attachmentStrip = document.createElement("div")
      attachmentStrip.className = "ai-attachments"
      attachmentStrip.setAttribute("aria-label", "附件")
      input.before(attachmentStrip)
      paintAttachments()
      // Deleting everything can leave a stray <br>; deep-chat then treats the box as empty
      // but :empty fails, so the placeholder never comes back.
      input.addEventListener("input", () => {
        if (input.textContent === "" && input.childNodes.length) input.replaceChildren()
        syncSendButton()
      })
      // Capture phase: deep-chat's own paste handler only keeps plain text.
      input.addEventListener("paste", (event) => {
        const files = [...event.clipboardData?.files ?? []]
        if (!files.length) return
        event.preventDefault()
        event.stopImmediatePropagation()
        addAttachments(files)
      }, true)
      box.addEventListener("dragover", (event) => {
        if (!event.dataTransfer?.types.includes("Files")) return
        event.preventDefault()
        box.dataset.dropping = ""
      })
      box.addEventListener("dragleave", () => delete box.dataset.dropping)
      box.addEventListener("drop", (event) => {
        delete box.dataset.dropping
        const files = [...event.dataTransfer?.files ?? []]
        if (!files.length) return
        event.preventDefault()
        addAttachments(files)
      })
    }
    syncSendButton()
    const suggestions = [...chat.shadowRoot?.querySelectorAll<HTMLButtonElement>("[data-ai-prompt]") ?? []]
    const presets = new Set(suggestions.map((button) => button.dataset.aiPrompt))
    suggestions.forEach((button) => {
      button.onclick = () => {
        if (!input) return
        // Picking another preset swaps it in; the user's own words are kept and the preset appended.
        const draft = input.innerText.trim()
        input.innerText = presets.has(draft) ? button.dataset.aiPrompt ?? "" : [draft, button.dataset.aiPrompt].filter(Boolean).join("\n")
        input.dispatchEvent(new Event("input", { bubbles: true }))
        chat.focusInput()
        const range = document.createRange()
        range.selectNodeContents(input)
        range.collapse(false)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
    })
  }
  chat.requestBodyLimits = { maxMessages: 1, totalMessagesMaxCharLength: 8_000 }
  chat.validateInput = validateInput

  let closeActive: (() => void) | undefined
  let generation = 0

  // The timeline is kept as data and re-painted into whatever section deep-chat
  // currently renders; injected nodes do not survive a message-list re-render.
  let timeline: RunState | undefined

  const runNodes = (state: RunState) => {
    const section = chat.shadowRoot?.querySelector<HTMLElement>(`#${state.id}`)
    return {
      section,
      head: section?.querySelector<HTMLButtonElement>(".ai-run-head") ?? null,
      label: section?.querySelector<HTMLElement>(".ai-run-label") ?? null,
      steps: section?.querySelector<HTMLOListElement>(".ai-run-steps") ?? null,
      think: section?.querySelector<HTMLDetailsElement>(".ai-run-think") ?? null,
      thinkText: section?.querySelector<HTMLElement>(".ai-run-think-text") ?? null,
    }
  }

  const runLabel = (state: RunState): string => {
    const prefix = state.status === "running" ? "处理中" : state.status === "stopped" ? "已停止" : state.status === "error" ? "未完成" : "已处理"
    const seconds = Math.max(0, Math.round(((state.finishedAt ?? Date.now()) - state.startedAt) / 1000))
    return `${prefix} · ${duration(seconds)} · ${state.count} 个步骤`
  }

  /**
   * The timeline is our own node, not a deep-chat message: adding it through
   * `addMessage` consumes the loading placeholder deep-chat expects to find
   * last, and it then reports a bogus error whenever a run streams no text.
   * It is appended to the group holding the current turn, so the answer that
   * streams next still lands underneath it.
   */
  const mountRun = (state: RunState): boolean => {
    const messages = chat.shadowRoot?.querySelector<HTMLElement>("#messages")
    if (!messages) return false
    if (messages.querySelector(`#${state.id}`)) return true
    const holder = document.createElement("div")
    holder.className = "ai-run-holder outer-message-container deep-chat-outer-container-role-ai"
      + " deep-chat-top-message deep-chat-bottom-message"
    holder.innerHTML = `<div class="inner-message-container">`
      + `<div class="message-bubble ai-message ai-message-text html-message">`
      + `${runMarkup(state.id, state.bodyId)}</div></div>`
    const groups = [...messages.children].filter((node) =>
      node.id !== "scroll-button" && !node.classList.contains("intro-panel"))
    ;(groups.at(-1) ?? messages).append(holder)
    return Boolean(messages.querySelector(`#${state.id}`))
  }

  const paintRun = (state: RunState): void => {
    if (!mountRun(state)) return
    const nodes = runNodes(state)
    if (!nodes.section || !nodes.head || !nodes.label || !nodes.steps) return
    if (!nodes.head.dataset.bound) {
      nodes.head.dataset.bound = "1"
      const head = nodes.head
      head.addEventListener("click", () => {
        head.setAttribute("aria-expanded", head.getAttribute("aria-expanded") === "true" ? "false" : "true")
      })
    }
    // Steps only ever grow; append the new rows instead of rebuilding the list.
    const painted = nodes.steps.childElementCount
    if (painted > state.steps.length) nodes.steps.replaceChildren(...state.steps.map(stepRow))
    else if (painted < state.steps.length) nodes.steps.append(...state.steps.slice(painted).map(stepRow))
    nodes.label.textContent = runLabel(state)
    if (nodes.think && nodes.thinkText) {
      nodes.think.hidden = state.reasoning === ""
      if (state.reasoning) {
        const atBottom = nodes.thinkText.scrollHeight - nodes.thinkText.scrollTop - nodes.thinkText.clientHeight < 32
        nodes.thinkText.textContent = state.reasoning
        if (nodes.think.open && atBottom) nodes.thinkText.scrollTop = nodes.thinkText.scrollHeight
      }
    }
    nodes.section.dataset.state = state.status
    if (state.status !== "running") nodes.head.setAttribute("aria-expanded", "false")
  }

  const startRun = (id: number): RunState | undefined => {
    const state: RunState = {
      id: `ai-run-${id}`, bodyId: `ai-run-body-${id}`, startedAt: Date.now(),
      count: 0, steps: [], reasoning: "", status: "running",
    }
    if (!mountRun(state)) return undefined
    state.timer = setInterval(() => paintRun(state), 1_000)
    return state
  }

  const finishRun = (status: "done" | "stopped" | "error"): void => {
    if (!timeline) return
    if (timeline.timer !== undefined) clearInterval(timeline.timer)
    timeline.timer = undefined
    if (timeline.frame !== undefined) cancelAnimationFrame(timeline.frame)
    timeline.frame = undefined
    timeline.status = status
    timeline.finishedAt = Date.now()
    paintRun(timeline)
  }

  chat.connect = {
    stream: { partialRender: true },
    handler: (body, signals) => {
      const prompt = String(body?.messages?.at(-1)?.text ?? "").trim()
      const files = attachments
      attachments = []
      paintAttachments()
      const controller = new AbortController()
      activeController?.abort()
      closeActive?.()
      // Each turn owns its own timeline; the previous one is already folded away.
      timeline = undefined
      const currentGeneration = ++generation
      activeController = controller
      const isCurrent = () => currentGeneration === generation
      let streamed = false
      let closed = false
      let failed = false

      const openRun = (): RunState | undefined => {
        if (!timeline) timeline = startRun(currentGeneration)
        return timeline
      }

      const close = () => {
        if (closed) return
        closed = true
        if (isCurrent()) finishRun(controller.signal.aborted ? "stopped" : failed ? "error" : "done")
        signals.onClose()
        if (closeActive === close) closeActive = undefined
      }
      closeActive = close

      const appendStep = (kind: StepKind, rawText: string): void => {
        if (!isCurrent() || closed || !rawText.trim()) return
        const state = openRun()
        if (!state) return
        const text = stepText(rawText)
        const last = state.steps.at(-1)
        if (last?.kind === kind && last.text === text) return
        state.steps.push({ kind, text })
        state.count = state.steps.length
        paintRun(state)
      }

      signals.stopClicked.listener = () => controller.abort()
      signals.onOpen()
      syncSendButton()
      if (files.length) appendStep("reading", `附带 ${files.length} 个附件：${files.map((file) => file.name || "粘贴的图片").join("、")}`)

      void run(prompt, {
        signal: controller.signal,
        onStatus: async (text, kind = "thinking") => appendStep(kind, text),
        onThinking: async (text) => {
          if (controller.signal.aborted || !isCurrent() || !text.trim()) return
          const state = openRun()
          if (!state) return
          state.reasoning = text
          // Reasoning streams per token; repainting the whole text each time freezes the window.
          state.frame ??= requestAnimationFrame(() => {
            state.frame = undefined
            if (timeline !== state || state.status !== "running") return
            paintRun(state)
          })
        },
        onTextDelta: async (delta) => {
          if (controller.signal.aborted || !isCurrent()) return
          streamed = true
          await signals.onResponse({ text: delta })
        },
      }, files).then(async ({ fallback, summary, files }) => {
        if (currentGeneration !== generation) return
        if (controller.signal.aborted) throw new DOMException("已停止生成", "AbortError")
        if (!streamed && fallback) {
          await signals.onResponse({ text: fallback })
          streamed = true
        }
        if (summary) await signals.onResponse({ text: `${streamed ? "\n\n" : ""}${summary}` })
        if (files?.length && isCurrent() && !controller.signal.aborted) await signals.onResponse({ files })
      }).catch(async (error) => {
        if (currentGeneration !== generation) return
        failed = !controller.signal.aborted
        const message = controller.signal.aborted
          ? "AI 设计已取消，没有应用任何修改。"
          : error instanceof Error ? error.message : String(error)
        await signals.onResponse({ text: `${streamed ? "\n\n" : ""}${message}` })
      }).finally(() => {
        if (activeController === controller) activeController = undefined
        if (isCurrent()) {
          close()
          syncSendButton()
        }
      })
    },
  }
  return {
    snapshot: () => {
      const groups = [...(chat.shadowRoot?.querySelector("#messages")?.children ?? [])].filter((node) => node.id !== "scroll-button" && !node.classList.contains("intro-panel"))
      return {
        messages: chat.getMessages().map((message) => ({ ...message })),
        input: chat.shadowRoot?.querySelector<HTMLElement>("#text-input")?.innerText ?? "",
        attachments: [...attachments],
        timelines: [...(chat.shadowRoot?.querySelectorAll<HTMLElement>(".ai-run-holder") ?? [])].map((node) => ({
          group: groups.indexOf(node.parentElement!), position: [...node.parentElement!.children].indexOf(node), node,
        })),
      }
    },
    restore: (snapshot) => {
      for (const message of snapshot.messages) chat.addMessage(message)
      sanitizeShadowLinks(chat.shadowRoot?.querySelector("#messages"))
      const groups = [...(chat.shadowRoot?.querySelector("#messages")?.children ?? [])].filter((node) => node.id !== "scroll-button" && !node.classList.contains("intro-panel"))
      for (const { group, position, node } of snapshot.timelines) groups[group]?.insertBefore(node, groups[group]!.children[position] ?? null)
      attachments = [...snapshot.attachments]
      paintAttachments()
      const input = inputElement()
      if (input) {
        input.innerText = snapshot.input
        input.dispatchEvent(new Event("input", { bubbles: true }))
      }
    },
    clear: () => {
      generation += 1
      activeController?.abort()
      activeController = undefined
      closeActive?.()
      if (timeline?.timer !== undefined) clearInterval(timeline.timer)
      if (timeline?.frame !== undefined) cancelAnimationFrame(timeline.frame)
      timeline = undefined
      attachments = []
      paintAttachments()
      // 时间线是自建节点，deep-chat 不认识它，清空时要自己带走。
      chat.shadowRoot?.querySelectorAll(".ai-run-holder").forEach((holder) => holder.remove())
      // `true` is deep-chat's "reset": it restores the intro panel through its own
      // display() guard, so the welcome comes back after a skin switch. Touching
      // the inline style instead would leave deep-chat's flag stuck at "hidden"
      // and the welcome plate would then stay on top of the next conversation.
      chat.clearMessages(true)
      const input = inputElement()
      if (input) {
        input.innerText = ""
        input.dispatchEvent(new Event("input", { bubbles: true }))
      }
      syncSendButton()
    },
    setInput: (text) => {
      const input = inputElement()
      if (!input || activeController) return
      input.innerText = text.slice(0, 8_000)
      input.dispatchEvent(new Event("input", { bubbles: true }))
      chat.focusInput()
    },
    focus: () => chat.focusInput(),
    setEnabled: (enabled) => {
      // Called on every inspector refresh; only touch deep-chat when the state flips.
      if (enabled === submitEnabled) return
      submitEnabled = enabled
      chat.disableSubmitButton(!enabled)
      syncSendButton()
    },
  }
}
