import { appState } from "./state"

function selectionKey(): string {
  return `${appState.selectedPath}|${appState.animationDesignMode}`
}

export function selectedAnimationSourceID(): string | undefined {
  if (appState.animationDesignMode !== "all" && !appState.animationStyleEditing) {
    return appState.selectedAnimations[selectionKey()]
  }
}

export function selectedAnimationStyle(): string | undefined {
  return appState.animationStyle[selectionKey()]
}

export function animationSelectionContext(): string {
  return `${appState.animationDesignMode}|${appState.animationStyleEditing ? `style:${selectedAnimationStyle() ?? ""}` : appState.selectedAnimations[selectionKey()] ?? ""}`
}

export function canCreateAnimationConfig(): boolean {
  const format = appState.archive?.format
  return format === "sxi" || format === "bdi" || format === "bds" || format === "ssf"
}

export function pickAnimationKeys(sections: readonly string[]): void {
  void import("./animation-resource").then(({ pickAnimationKeys }) => pickAnimationKeys(sections))
}

export function previewStyleAnimation(styleIDs: readonly string[]): void {
  if (!styleIDs.some(Boolean)) return
  void import("./animation-resource").then(({ previewStyleAnimation }) => previewStyleAnimation(styleIDs))
}

export function openAnimation(path: string, particle: boolean, id: string): void {
  void import("./animation-resource").then(({ openAnimation }) => openAnimation(path, particle, id))
}

export async function openAnimationWorkspace(entry?: HTMLButtonElement): Promise<void> {
  if (!entry) return
  const { openAnimationWorkspace } = await import("./animation-resource")
  return openAnimationWorkspace(entry)
}

export async function askToCreateAnimationConfig(particle: boolean): Promise<void> {
  const { askToCreateAnimationConfig } = await import("./animation-resource")
  return askToCreateAnimationConfig(particle)
}
