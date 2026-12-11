// Plays a native scene's animations on the canvas: a key's press, and the panel's clips, which keep
// the canvas redrawing while they show.

import type { NativeScene } from "./native-scene.ts"
import type { Preview } from "./preview.ts"
import type { PreviewItem } from "./preview-items.ts"

// A press clip that loops forever still ends with the press preview.
const LONGEST_PRESS = 3000
// Panel clips step at 25 fps (Palm's frame clips are 40 ms a frame).
const PANEL_FRAME = 40
// Cap concurrent overlapping presses (e.g. rapid backlight ripples) to bound per-frame work.
const MAX_CONCURRENT_PRESSES = 16

export async function playNativePress(self: Preview, key: PreviewItem, phase: "press" | "release" | "hold" = "press"): Promise<void> {
  const playback = phase === "press" ? ++self.animationPlayback : self.animationPlayback
  let scene = self.drawnScene
  if (!scene) {
    const pending = self.sceneForState()
    scene = await pending?.catch(() => undefined)
    // While building, another press, board change, or scene refresh can supersede this request.
    if (!scene || playback !== self.animationPlayback || pending !== self.sceneForState()) return
  }
  const effects = scene.effects
  if (!effects) return
  const seed = Math.floor(Math.random() * 1_000_000)
  const rawDuration = phase === "release"
    ? effects.releaseDuration?.(key.section, seed) ?? 0
    : phase === "hold"
      ? effects.holdDuration?.(key.section, seed) ?? 0
      : effects.pressDuration(key.section, seed)
  const now = Date.now()
  if (phase === "press" && effects.panel) {
    self.nativePressHistory = [...self.nativePressHistory.filter((item) => now - item.startedAt < 10_000), { section: key.section, startedAt: now, seed }].slice(-20)
  }
  const duration = Math.min(LONGEST_PRESS, rawDuration)
  if (!(duration > 0)) {
    if (phase === "press" && effects.panel) void self.draw()
    return
  }
  const press = { section: key.section, startedAt: now, seed, duration, phase }
  self.nativePress = press
  const active = self.nativePresses.filter((item) => now - item.startedAt < item.duration && !(item.section === key.section && item.phase === phase))
  active.push(press)
  if (active.length > MAX_CONCURRENT_PRESSES) active.splice(0, active.length - MAX_CONCURRENT_PRESSES)
  self.nativePresses = active
  const tick = () => {
    if (self.destroyed || self.nativePress !== press) return
    const current = Date.now()
    self.nativePresses = self.nativePresses.filter((item) => current - item.startedAt < item.duration)
    if (!self.nativePresses.length) self.nativePress = undefined
    void self.draw()
    if (!self.destroyed && self.nativePress === press) requestAnimationFrame(tick)
  }
  tick()
}

/** Asks for the next panel frame while the scene has panel clips; a hidden page only waits. */
export function scheduleNativeFrame(self: Preview, scene: NativeScene | undefined): void {
  if (self.destroyed || !scene?.effects?.panel || self.nativeFrame) return
  self.nativeFrame = window.setTimeout(() => {
    self.nativeFrame = 0
    if (self.destroyed) return
    if (document.hidden) scheduleNativeFrame(self, scene)
    else void self.draw()
  }, PANEL_FRAME)
}
