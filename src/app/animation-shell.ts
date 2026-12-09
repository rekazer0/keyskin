import type { AnimationMode } from "../animation-inspector.ts"

type AnimationInspectorShell = {
  heading: HTMLElement
  format(): string | undefined
  editingStyle(): boolean
  showingSource(): boolean
  syncSourceToggle(button: HTMLButtonElement): void
  toggleSource(): void
  revealSource(): void
}

export let shell: AnimationInspectorShell | undefined

export function bindAnimationInspectorShell(next: AnimationInspectorShell): void {
  shell = next
}

export function animationModeTitle(mode: AnimationMode): string {
  return mode === "particle" ? "粒子设计" : mode === "motion" ? "动效设计" : "动画"
}
