import "./ai-design-panel.css"
import "deep-chat"
import type { DeepChat } from "deep-chat"
import type { MessageFiles } from "deep-chat/dist/types/messageFile"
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
  const text = "var(--text)", muted = "var(--tertiary)", secondary = "var(--secondary)", panel = "var(--material-panel)"
  const control = "var(--control)", sunken = "var(--material-content)", line = "var(--line)", lineStrong = "var(--line-strong)"
  const accent = "var(--accent)", accentSoft = "var(--accent-soft)", hover = "var(--hover)", ok = "var(--state-ok)", danger = "var(--state-danger)"
  const mono = "var(--font-mono)", radiusLg = "var(--radius-lg)", radiusMd = "var(--radius-md)", radiusSm = "var(--radius-sm)", radiusFull = "var(--radius-full)"
  const fast = "var(--duration-fast) var(--ease-standard)", xs = "var(--font-size-xs)", sm = "var(--font-size-sm)"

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
        border: `1px solid ${lineStrong}`, borderRadius: "var(--_chat-input-radius, var(--radius-lg))", backgroundColor: "var(--_composer-surface, var(--control))",
        boxShadow: "var(--_chat-input-shadow, var(--shadow-sm))",
      },
      focus: { borderColor: secondary },
    },
  }

  // Everything below lives in deep-chat's shadow root, so it is written here
  // rather than in the stylesheets: the panel keeps its structure, the
  // conversation keeps its voice. The reference is a task timeline — steps and
  // reasoning as quiet left-aligned rows, no chat bubbles around prose.
  chat.auxiliaryStyle = `
    :where(:focus, :focus-visible) { outline: none; }
    #chat-view { grid-template-rows: minmax(0, 1fr) auto; }
    #messages { min-height: 0; }
    .outer-message-container { padding: 0 16px; }
    .outer-message-container + .outer-message-container { margin-top: 8px; }
    /* The run timeline is injected, so it does not inherit messageStyles — it has
       to shed deep-chat's default grey bubble on its own. */
    .ai-run-holder .message-bubble { max-width: 100%; padding: 0; border: 0;
      border-radius: 0; background: transparent; box-shadow: none; color: ${text}; }

    .intro-panel { position: static; display: flex; flex-direction: column; justify-content: center;
      box-sizing: border-box; width: 100%; height: auto; min-height: 100%; margin: 0; }
    .ai-welcome { display: grid; gap: var(--space-xl); box-sizing: border-box; width: 100%; max-width: 400px;
      margin: auto; padding: var(--space-xl) var(--space-lg); text-align: left; color: ${text}; }
    .ai-welcome-head { display: grid; gap: var(--space-md); }
    .ai-welcome-mark { display: grid; place-items: center; width: 40px; height: 40px;
      border-radius: ${radiusLg}; background: ${accentSoft}; color: ${accent}; }
    .ai-welcome-mark svg { display: block; width: var(--icon-size-lg); height: var(--icon-size-lg); }
    .ai-welcome-copy { display: grid; gap: var(--space-xs); }
    .ai-welcome h2 { margin: 0; font-size: var(--font-size-xl); font-weight: var(--font-weight-semibold); line-height: 1.3; }
    .ai-welcome p { margin: 0; color: ${secondary}; font-size: ${sm}; line-height: 1.6; }
    .ai-welcome-group { display: grid; gap: var(--space-sm); }
    .ai-welcome h3 { margin: 0; color: ${muted}; font-size: ${xs}; font-weight: var(--font-weight-medium); }
    .ai-suggestions { display: grid; gap: var(--space-sm); }
    .ai-suggestions button { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center;
      gap: var(--space-md); min-width: 0; padding: var(--space-sm) var(--space-md);
      font: inherit; text-align: left; color: ${text}; background: ${control};
      border: 1px solid ${line}; border-radius: ${radiusLg}; cursor: default;
      transition: background-color ${fast}, border-color ${fast}, transform ${fast}; }
    .ai-suggestion-icon { display: grid; place-items: center; width: var(--control-height-lg); height: var(--control-height-lg);
      border-radius: ${radiusMd}; background: ${sunken}; color: ${secondary};
      transition: background-color ${fast}, color ${fast}; }
    .ai-suggestion-icon svg { display: block; width: var(--icon-size-md); height: var(--icon-size-md); }
    .ai-suggestion-copy { display: grid; gap: var(--space-2xs); min-width: 0; }
    .ai-suggestion-copy strong { font-size: ${sm}; font-weight: var(--font-weight-medium); color: ${text};
      transition: color ${fast}; }
    .ai-suggestion-copy span { color: ${muted}; font-size: ${xs}; line-height: 1.4; }
    .ai-suggestion-arrow { display: grid; place-items: center; color: ${muted}; opacity: 0.5;
      transition: color ${fast}, opacity ${fast}, transform ${fast}; }
    .ai-suggestion-arrow svg { display: block; width: var(--icon-size-sm); height: var(--icon-size-sm); }
    @media (hover: hover) {
      .ai-suggestions button:hover {
        border-color: color-mix(in srgb, ${accent} 24%, ${line});
        background: color-mix(in srgb, ${accentSoft} 55%, ${control});
      }
      .ai-suggestions button:hover .ai-suggestion-icon { background: ${accentSoft}; color: ${accent}; }
      .ai-suggestions button:hover .ai-suggestion-copy strong { color: ${accent}; }
      .ai-suggestions button:hover .ai-suggestion-arrow { color: ${accent}; opacity: 1; transform: translate(1px, -1px); }
    }
    .ai-suggestions button:active { background: color-mix(in srgb, ${text} 8%, ${control}); transform: scale(0.99); }

    /* A pending draft replaces the composer until it is applied or discarded. */
    :host([data-draft]) #input { display: none; }

    /* --- run timeline: “处理中 · 12s · 6 个步骤” ----------------------------- */
    .ai-run { margin: 2px 0 8px; }
    .ai-run-head { display: inline-flex; align-items: center; gap: 8px; max-width: 100%;
      margin: 0; padding: 4px 0; border: 0; background: none; font: inherit;
      color: ${muted}; cursor: default; text-align: left; }
    @media (hover: hover) { .ai-run-head:hover { color: ${secondary}; } }
    .ai-run-spark { display: grid; place-items: center; width: 16px; height: 16px; color: ${accent}; }
    .ai-run-spark svg { width: 14px; height: 14px; }
    .ai-run-label { font-size: ${sm}; font-variant-numeric: tabular-nums; }
    .ai-run-caret { display: grid; place-items: center; width: 14px; height: 14px;
      transition: transform var(--duration-base) var(--ease-standard); }
    .ai-run-caret svg { width: 14px; height: 14px; }
    .ai-run-head[aria-expanded="false"] .ai-run-caret { transform: rotate(-90deg); }
    .ai-run-head[aria-expanded="false"] + .ai-run-body { display: none; }
    .ai-run-steps { display: grid; gap: 0; margin: 2px 0 0; padding: 0; list-style: none; }
    .ai-run-step { display: grid; grid-template-columns: 16px minmax(0, 1fr); align-items: start;
      gap: 8px; padding: 2px 0; color: ${secondary}; font-size: ${xs}; line-height: 1.6; }
    .ai-run-step-icon { display: grid; place-items: center; width: 16px; height: 16px;
      margin-top: 1px; color: ${muted}; }
    .ai-run-step-icon svg { display: block; width: 14px; height: 14px; }
    .ai-run-step[data-kind="editing"], .ai-run-step[data-kind="editing"] .ai-run-step-icon { color: ${accent}; }
    .ai-run-step[data-kind="done"] .ai-run-step-icon { color: ${ok}; }
    .ai-run-step[data-kind="error"], .ai-run-step[data-kind="error"] .ai-run-step-icon { color: ${danger}; }
    .ai-run[data-state="running"] .ai-run-spark { animation: ai-run-pulse 1.4s ease-in-out infinite; }
    @keyframes ai-run-pulse { 50% { opacity: .35; } }
    .ai-run-step-text { min-width: 0; overflow-wrap: anywhere; }
    .ai-run-think { margin: 4px 0 0; }
    .ai-run-think > summary { padding: 2px 0; color: ${muted}; font-size: ${xs};
      list-style: none; cursor: default; }
    .ai-run-think > summary::-webkit-details-marker { display: none; }
    .ai-run-think > summary::before { content: "▸ "; }
    .ai-run-think[open] > summary::before { content: "▾ "; }
    .ai-run-think-text { max-height: 240px; margin: 4px 0 0; overflow: auto;
      padding: 0 0 0 12px; border-left: 1px solid ${line};
      color: ${muted}; font-family: ${mono}; font-size: ${xs}; line-height: 1.7;
      white-space: pre-wrap; overflow-wrap: anywhere; }

    /* --- prose: no bubbles, the panel already frames the conversation ------ */
    .message-bubble { max-width: 100%; overflow-wrap: anywhere; text-align: left; }
    .message-bubble > :first-child { margin-top: 0; }
    .message-bubble > :last-child { margin-bottom: 0; }
    .message-bubble p { margin: 0 0 .6em; }
    .message-bubble :is(ul, ol) { margin: .2em 0 .7em; padding-left: 1.35em; }
    .message-bubble li { margin: .15em 0; }
    .message-bubble pre { max-width: 100%; margin: .5em 0; padding: 8px 12px; overflow-x: auto;
      border: 1px solid ${line}; border-radius: ${radiusSm}; background: ${sunken};
      font-family: ${mono}; font-size: ${xs}; line-height: 1.6; }
    .message-bubble code { font-family: ${mono}; font-size: .94em; }
    .message-bubble :not(pre) > code { padding: 1px 4px; border-radius: ${radiusSm};
      background: color-mix(in srgb, ${text} 6%, transparent); }
    .message-bubble a { color: ${accent}; }

    /* The visible composer action is a native KeySkin button outside the shadow root. */
    .input-button[role="button"] { visibility: hidden; }
    /* Pasted / dropped attachments sit above the text, inside the composer. */
    #text-input-container { flex-wrap: wrap; transition: border-color ${fast}, box-shadow ${fast}; }
    .ai-attachments { display: flex; flex: 0 0 100%; flex-wrap: wrap; gap: 6px; box-sizing: border-box; padding: 12px 12px 0; }
    .ai-attachments:empty { display: none; }
    .ai-attachment { display: inline-flex; align-items: center; gap: 6px; max-width: 180px; height: 28px;
      padding: 0 4px; border: 1px solid ${line}; border-radius: ${radiusSm}; background: ${sunken};
      color: ${secondary}; font-size: ${xs}; }
    .ai-attachment img { width: 20px; height: 20px; border-radius: ${radiusSm}; object-fit: cover; }
    .ai-attachment-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ai-attachment button { display: grid; place-items: center; width: 20px; height: 20px; padding: 0;
      border: 0; border-radius: ${radiusSm}; background: none; color: ${muted}; font: inherit; cursor: default; }
    @media (hover: hover) { .ai-attachment button:hover { color: ${text}; background: ${hover}; } }
    #text-input-container[data-dropping] { border-color: ${accent} !important; }

    /* Top-edge grip: the composer is anchored to the bottom, so it grows upward. */
    .ai-resize { position: absolute; top: 0; left: 0; right: 0; z-index: 2; height: 12px;
      cursor: ns-resize; touch-action: none; }
    .ai-resize::after { content: ""; position: absolute; top: 4px; left: 50%; width: 32px; height: 3px;
      margin-left: -16px; border-radius: ${radiusFull}; background: ${lineStrong}; opacity: 0;
      transition: opacity ${fast}; }
    #text-input-container:hover .ai-resize::after, .ai-resize:focus-visible::after,
    .ai-resize[data-dragging]::after { opacity: 1; }
    #text-input:empty::before { font-weight: 400; }
    #scroll-button { padding: 8px; border: 1px solid ${line}; border-radius: ${radiusFull};
      background: ${control}; box-shadow: var(--shadow-md); }
    #scroll-button svg { width: 12px; height: 12px; color: ${secondary}; }

    @media (max-width: 760px) {
      :host {
        --_composer-surface: ${panel};
        --_chat-input-font: var(--font-size-chat-input);
        --_chat-input-radius: var(--radius-xl);
        --_chat-input-shadow: none;
      }
      .ai-resize { display: none; }
      .ai-welcome { max-width: none; margin: auto 0 0; padding: 0; }
      .ai-welcome :is(.ai-welcome-head, h3, .ai-suggestion-arrow, .ai-suggestion-copy > span) { display: none; }
      .ai-suggestions { display: flex; overflow-x: auto; scrollbar-width: none;
        padding: var(--space-xs) var(--_chat-right) var(--space-xs) var(--_chat-left); }
      .ai-suggestions button { display: flex; flex: none; gap: var(--space-xs); min-height: var(--control-height-lg);
        padding: 0 var(--space-sm); background: transparent; border-radius: ${radiusFull}; }
      .ai-suggestion-icon { width: auto; height: auto; background: transparent; }
      .ai-suggestions button:hover .ai-suggestion-icon { background: transparent; }
      .outer-message-container { padding-inline: var(--_chat-left) var(--_chat-right); }
      .ai-run-head, .ai-run-think > summary { min-height: var(--control-height-lg); }
      .ai-run-think > summary { align-content: center; }
      #scroll-button { min-width: var(--control-height-lg); min-height: var(--control-height-lg); }
      .ai-attachments { flex-wrap: nowrap; overflow-x: auto; padding: var(--space-xs) var(--space-sm) 0; }
      .ai-attachment { flex: none; height: var(--control-height-lg); }
      .ai-attachment button { flex: none; min-width: var(--control-height-lg); min-height: var(--control-height-lg); }
    }

    @media (prefers-reduced-motion: reduce) {
      * { scroll-behavior: auto !important; animation: none !important; transition: none !important; }
    }
  `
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
