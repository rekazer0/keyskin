/**
 * Shadow-DOM stylesheet for `<deep-chat>` inside `#ai-design-panel`.
 * Tokens inherit through the shadow root so both light/dark themes and
 * responsive mobile studio layouts stay aligned with `src/tokens.css`.
 */
export function aiChatAuxiliaryStyle(): string {
  const text = "var(--text)"
  const muted = "var(--tertiary)"
  const secondary = "var(--secondary)"
  const control = "var(--control)"
  const sunken = "var(--material-content)"
  const line = "var(--line)"
  const lineSoft = "var(--line-soft)"
  const lineStrong = "var(--line-strong)"
  const accent = "var(--accent)"
  const hover = "var(--hover)"
  const ok = "var(--state-ok)"
  const danger = "var(--state-danger)"
  const mono = "var(--font-mono)"
  const radiusMd = "var(--radius-md)"
  const radiusSm = "var(--radius-sm)"
  const radiusFull = "var(--radius-full)"
  const fast = "var(--duration-fast) var(--ease-standard)"
  const xs = "var(--font-size-xs)"
  const sm = "var(--font-size-sm)"

  return `
    :where(:focus, :focus-visible) { outline: none; }
    #chat-view { grid-template-rows: minmax(0, 1fr) auto; }
    #messages { min-height: 0; }
    /* 对话区的独立样式树不继承主窗口滚动条伪元素。 */
    ::-webkit-scrollbar { width: var(--space-xs); height: var(--space-xs); }
    ::-webkit-scrollbar-track { margin: var(--space-xs); background: transparent; }
    ::-webkit-scrollbar-corner { background: transparent; }
    ::-webkit-scrollbar-thumb { border-radius: ${radiusFull}; background: transparent; }
    .scrollbar-active::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); }
    @media (hover: hover) and (pointer: fine) {
      .scrollbar-active::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }
    }
    @supports not selector(::-webkit-scrollbar) {
      * { scrollbar-width: thin; scrollbar-color: transparent transparent; }
      .scrollbar-active { scrollbar-color: var(--scrollbar-thumb) transparent; }
    }
    .outer-message-container { padding: 0 var(--_chat-right) 0 var(--_chat-left); }
    .outer-message-container:first-child { padding-top: var(--space-md); }
    .outer-message-container:last-child { padding-bottom: var(--space-md); }
    .outer-message-container + .outer-message-container { margin-top: var(--space-sm); }
    .outer-message-container + .outer-message-container:has(.user-message-text) { margin-top: var(--space-lg); }
    /* The run timeline is injected, so it does not inherit messageStyles — it has
       to shed deep-chat's default grey bubble on its own. */
    .ai-run-holder .message-bubble { max-width: 100%; padding: 0; border: 0;
      border-radius: 0; background: transparent; box-shadow: none; color: ${text}; }

    .intro-panel { position: static; display: flex; box-sizing: border-box; width: 100%; height: auto; min-height: 100%; margin: 0; }
    .ai-welcome { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: var(--space-md);
      padding: var(--space-md) 0 var(--space-sm); color: ${text}; }
    .ai-welcome-head { display: grid; justify-items: center; gap: var(--space-sm);
      margin: auto var(--_chat-right) auto var(--_chat-left); text-align: center; }
    .ai-welcome-mark { display: flex; color: ${accent}; }
    .ai-welcome-mark svg { width: var(--icon-size-lg); height: var(--icon-size-lg); }
    .ai-welcome h2 { margin: 0; font-size: var(--font-size-xl); font-weight: var(--font-weight-semibold); line-height: 1.3; }
    .ai-welcome p { margin: 0; color: ${secondary}; font-size: ${sm}; line-height: 1.5; text-wrap: balance; }
    .ai-suggestions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-xs);
      padding: var(--space-xs) var(--_chat-right) var(--space-xs) var(--_chat-left); }
    .ai-suggestions button { flex: none; min-height: var(--control-height-md); padding: 0 var(--space-sm);
      border: 0; border-radius: ${radiusFull}; background: ${sunken}; color: ${secondary};
      font: inherit; font-size: ${sm}; white-space: nowrap; cursor: default;
      transition: background-color ${fast}, color ${fast}, transform ${fast}; }
    .ai-suggestions button:focus-visible { outline: 2px solid ${accent}; }
    @media (hover: hover) {
      .ai-suggestions button:hover { background: ${hover}; color: ${text}; }
    }
    .ai-suggestions button:active { transform: scale(0.97); background: ${hover}; }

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
    .ai-run-steps { display: grid; gap: var(--space-2xs); margin: var(--space-xs) 0 0 7px; padding: 0 0 0 var(--space-sm); border-left: 1px solid ${lineSoft}; list-style: none; }
    .ai-run-step { display: grid; grid-template-columns: 16px minmax(0, 1fr); align-items: start;
      gap: 8px; padding: 2px 0; color: ${secondary}; font-size: ${xs}; line-height: 1.55; }
    .ai-run-step-icon { display: grid; place-items: center; width: 16px; height: 16px;
      margin-top: 1px; color: ${muted}; }
    .ai-run-step-icon svg { display: block; width: 14px; height: 14px; }
    .ai-run-step[data-kind="editing"], .ai-run-step[data-kind="editing"] .ai-run-step-icon { color: ${accent}; }
    .ai-run-step[data-kind="done"] .ai-run-step-icon { color: ${ok}; }
    .ai-run-step[data-kind="error"], .ai-run-step[data-kind="error"] .ai-run-step-icon { color: ${danger}; }
    .ai-run[data-state="running"] .ai-run-spark { animation: ai-run-pulse 1.4s ease-in-out infinite; }
    @keyframes ai-run-pulse { 50% { opacity: .35; } }
    .ai-run-step-text { min-width: 0; overflow-wrap: anywhere; }
    .ai-run-think { margin: var(--space-xs) 0 0 7px; padding-left: var(--space-sm); border-left: 1px solid ${lineSoft}; }
    .ai-run-think > summary { padding: 2px 0; color: ${muted}; font-size: ${xs};
      list-style: none; cursor: default; }
    .ai-run-think > summary::-webkit-details-marker { display: none; }
    .ai-run-think > summary::before { content: "▸ "; }
    .ai-run-think[open] > summary::before { content: "▾ "; }
    .ai-run-think-text { max-height: 220px; margin: var(--space-xs) 0 0; overflow: auto;
      padding: var(--space-sm) var(--space-md); border: 1px solid ${lineSoft}; border-radius: ${radiusMd};
      background: ${sunken}; color: ${muted}; font-family: ${mono}; font-size: ${xs}; line-height: 1.65;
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
    #text-input-container { flex-wrap: wrap; transition: border-color ${fast}, box-shadow ${fast}, background-color ${fast}; }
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
        --_composer-surface: var(--content);
        --_chat-input-border: transparent;
        --_chat-input-focus: color-mix(in srgb, ${accent} 45%, transparent);
        --_chat-input-font: var(--font-size-chat-input);
        --_chat-input-radius: calc(var(--radius-xl) + var(--space-sm));
        --_chat-input-shadow: none;
      }
      .ai-resize { display: none; }
      .ai-welcome-mark, .ai-welcome p { display: none; }
      .ai-welcome h2 { font-size: var(--font-size-title); }
      .ai-suggestions { justify-content: flex-start; flex-wrap: nowrap; overflow-x: auto;
        gap: var(--space-sm); scrollbar-width: none; }
      .ai-suggestions button { min-height: var(--mobile-control-height); padding: 0 var(--space-md); background: var(--content); }
      .outer-message-container { padding-inline: var(--_chat-left) var(--_chat-right); }
      .outer-message-container:first-child { padding-top: var(--space-sm); }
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
}
