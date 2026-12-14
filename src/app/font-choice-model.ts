import type { EmbeddedFont } from "../atlas.ts"
import { element } from "../dom-element.ts"

export const SYSTEM_FONTS = [
  { value: "", label: "系统默认" }, { value: "sans-serif", label: "无衬线" }, { value: "serif", label: "衬线" }, { value: "monospace", label: "等宽" },
]

export type FontChoice = {
  value: string
  label: string
  detail?: string
  family?: string
  load?: (preview?: AbortSignal) => EmbeddedFont | undefined
  missing?: boolean
}

export function fontControlShell(
  spec: { value: string; placeholder?: string },
  label: string,
  commit: (value: string) => void,
  state: { editable: boolean; mixed?: boolean },
): { wrap: HTMLSpanElement; button: HTMLButtonElement } {
  const wrap = element("span", "ui-input ui-font-control")
  const input = element("input")
  input.value = spec.value
  input.placeholder = state.mixed ? "混合" : spec.placeholder ?? "系统默认"
  input.setAttribute("aria-label", label)
  input.disabled = !state.editable
  input.addEventListener("change", () => commit(input.value.trim()))
  const button = element("button", "ui-button ui-font-picker")
  button.type = "button"
  button.setAttribute("aria-label", `选择${label}`)
  button.setAttribute("aria-haspopup", "dialog")
  button.disabled = !state.editable
  wrap.append(input, button)
  return { wrap, button }
}

export async function resolveFontChoice(choice: FontChoice, preview?: AbortSignal): Promise<{ family?: string; loaded: boolean }> {
  if (choice.missing) return { loaded: false }
  if (!choice.load) return { family: choice.family, loaded: true }
  const font = choice.load(preview)
  return font && await font.ready ? { family: font.family, loaded: true } : { loaded: false }
}
