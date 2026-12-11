import type { EmbeddedFont } from "../atlas.ts"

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

export async function resolveFontChoice(choice: FontChoice, preview?: AbortSignal): Promise<{ family?: string; loaded: boolean }> {
  if (choice.missing) return { loaded: false }
  if (!choice.load) return { family: choice.family, loaded: true }
  const font = choice.load(preview)
  return font && await font.ready ? { family: font.family, loaded: true } : { loaded: false }
}
