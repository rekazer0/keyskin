import type { Preview } from "./preview.ts"
import type { PreviewItem } from "./preview-items.ts"
import { keyAnimationStyles } from "./preview-items.ts"
import type { LegacyParticleEmitter } from "./preview-animation.ts"
import { loadedPreviewAnimation, loadPreviewAnimation } from "./preview-animation-loader.ts"
import { animatedImageMimeType, decodeFrames } from "./native-motion.ts"
import { playNativePress } from "./preview-native.ts"

/** The first particle is born at the trigger, not one birth interval later. */
const particleDuration = (particle: LegacyParticleEmitter) => (particle.totalNumber - 1) / particle.birthRate * 1000 + Math.max(...particle.life)

const keyClipPlaybacks = new WeakMap<Preview, Map<string, number>>()

function clipPlaybackMap(self: Preview): Map<string, number> {
  let map = keyClipPlaybacks.get(self)
  if (!map) keyClipPlaybacks.set(self, map = new Map())
  return map
}

export function stopKeyClips(self: Preview): void {
  keyClipPlaybacks.delete(self)
  if (self.legacyClipTimer) window.cancelAnimationFrame(self.legacyClipTimer)
  self.legacyClipTimer = undefined
  self.legacyClipStates = []
}

function clearKeyClipSection(self: Preview, section: string): void {
  if (!self.legacyClipStates?.some(state => state.key.section === section)) return
  self.legacyClipStates = self.legacyClipStates.filter(state => state.key.section !== section)
  if (!self.legacyClipStates.length && self.legacyClipTimer) {
    window.cancelAnimationFrame(self.legacyClipTimer)
    self.legacyClipTimer = undefined
  }
  self.draw()
}

export async function playAnimation(self: Preview, key: PreviewItem, phase: "press" | "release" | "hold" = "press"): Promise<void> {
  if (self.scene) return playNativePress(self, key, phase)
  if (phase !== "press") return
  const hasAnimation = Boolean(self.animation || self.legacyAnimation?.size || self.legacyShowAnimation?.size)
  const animationModule = hasAnimation ? (loadedPreviewAnimation() ?? await loadPreviewAnimation()) : undefined
  // A press supersedes a manual PRESS_ANIM preview. The panel's SHOW_ANIM keeps playing.
  if (!self.legacyShowAnimation?.get(self.panelAnimationStyle)?.particles.length) stopLegacyPanelAnimation(self)
  if (animationModule) playLegacyAnimation(self, key, animationModule.animationDuration)
  const bindings = animationModule?.bdaAnimationBindingsForKey(self.animation, key) ?? []
  const duration = animationModule
    ? Math.max(0, ...bindings.map((binding) => {
        const effect = self.animation?.effects.get(`${binding.kind}:${binding.key}`)
        return effect ? animationModule.bdaEffectDuration(effect, self.animation) : 0
      }))
    : 0
  if (self.bdaAnimationTimer) window.cancelAnimationFrame(self.bdaAnimationTimer)
  self.bdaAnimationState = duration ? { key, startedAt: Date.now() } : undefined
  if (duration) {
    const state = self.bdaAnimationState
    const tick = () => {
      if (self.bdaAnimationState !== state) return
      const elapsed = Date.now() - state!.startedAt
      if (elapsed >= duration) self.bdaAnimationState = undefined
      self.draw()
      self.bdaAnimationTimer = elapsed < duration ? window.requestAnimationFrame(tick) : undefined
    }
    tick()
  }
  // Invalidate pending image decoding as well as the old frame timeouts.
  const playback = ++self.animationPlayback
  for (const id of (self.animationTimers ??= []).splice(0)) window.clearTimeout(id)
  self.animationVisuals = []
  clipPlaybackMap(self).set(key.section, playback)
  clearKeyClipSection(self, key.section)
  const clips = bindings.flatMap(binding => {
    if (binding.kind !== "frame") return []
    const effect = self.animation?.effects.get(`frame:${binding.key}`)
    if (effect?.kind !== "frame" || !effect.resource) return []
    return [{ clip: { file: effect.resource.resourceID, delay: 0, repeat: Math.max(1, effect.repeatCount) }, underlay: !binding.isolated && binding.scope === 1 }]
  })
  if (clips.length || self.legacyAnimation) void playKeyClips(self, key, clips, playback)
  const sequences: Array<{ sequence: import("./bda.ts").BdaAnimationSequence; underlay: boolean; layer: "back" | "fore" | "underlay" | "overlay" }> = []
  const seenSequences = new Set<string>()
  for (const binding of bindings) {
    if (binding.kind !== "image") continue
    const sequence = self.animation?.sequences.get(binding.key)
    const layer = binding.isolated
      ? (binding.location === 1 ? "underlay" : "overlay")
      : (binding.scope === 1 ? "back" : "fore")
    const underlay = layer === "back" || layer === "underlay"
    const tag = `${binding.key}:${layer}`
    if (!sequence?.frames.length || seenSequences.has(tag)) continue
    seenSequences.add(tag)
    sequences.push({ sequence, underlay, layer })
  }
  if (!sequences.length) {
    const fallback = animationModule?.animationSequenceForKey(self.animation, key)
    if (fallback?.frames.length) sequences.push({ sequence: fallback, underlay: false, layer: "overlay" })
  }
  if (!sequences.length || !self.resolver?.resolveResource) return
  const playSequence = ({ sequence, underlay, layer }: { sequence: import("./bda.ts").BdaAnimationSequence; underlay: boolean; layer: "back" | "fore" | "underlay" | "overlay" }): Promise<void> => {
    let current: { key: PreviewItem; visual: import("./atlas.ts").Visual; underlay: boolean; layer: "back" | "fore" | "underlay" | "overlay" } | undefined
    let timer = 0
    const clearSlot = () => {
      if (!current) return
      self.animationVisuals = self.animationVisuals.filter((item) => item !== current)
      current = undefined
    }
    const play = async (index: number): Promise<void> => {
      if (playback !== self.animationPlayback) return
      const frame = sequence.frames[index]
      if (!frame) {
        clearSlot()
        self.draw()
        return
      }
      if (frame.resourceID === undefined) return play(index + 1)
      const visual = await self.resolveResource(frame.resourceID).catch(() => undefined)
      if (playback !== self.animationPlayback) return
      if (!visual) return play(index + 1)
      clearSlot()
      current = { key, visual, underlay, layer }
      self.animationVisuals = [...self.animationVisuals, current]
      self.draw()
      if (timer) self.animationTimers = (self.animationTimers ?? []).filter((id) => id !== timer)
      timer = window.setTimeout(() => void play(index + 1), Math.max(16, frame.duration ?? 0))
      ;(self.animationTimers ??= []).push(timer)
    }
    return play(0)
  }
  await Promise.all(sequences.map(playSequence))
}

export function stopLegacyPanelAnimation(self: Preview): void {
  if (self.legacyPanelAnimationTimer) window.cancelAnimationFrame(self.legacyPanelAnimationTimer)
  self.legacyPanelAnimationTimer = undefined
  self.legacyPanelAnimationStartedAt = 0
}

/** The panel's own particles: its SHOW_ANIM, then a panel PRESS_ANIM style. */
function panelParticles(self: Preview): LegacyParticleEmitter[] {
  return (self.legacyShowAnimation?.get(self.panelAnimationStyle)
    ?? self.legacyAnimation?.get(self.panelAnimationStyle))?.particles ?? []
}

function startPanelParticles(self: Preview, particles: readonly LegacyParticleEmitter[], startedAt: number): void {
  self.legacyPanelAnimationStartedAt = startedAt
  const duration = Math.max(...particles.map(particleDuration))
  const tick = () => {
    const elapsed = Date.now() - self.legacyPanelAnimationStartedAt
    if (elapsed >= duration) self.legacyPanelAnimationStartedAt = 0
    self.draw()
    self.legacyPanelAnimationTimer = elapsed < duration ? window.requestAnimationFrame(tick) : undefined
  }
  tick()
}

/** Replays the panel's particles from the start, e.g. the inspector's 「在画布预览」. */
export function restartLegacyPanelAnimation(self: Preview): void {
  stopLegacyPanelAnimation(self)
  const particles = panelParticles(self)
  if (particles.length) startPanelParticles(self, particles, Date.now())
}

/**
 * A panel SHOW_ANIM particle effect plays by itself when the panel appears; a preview refresh keeps
 * its running time instead of replaying it. `restart` is for a panel that switched its animation style.
 */
export function syncLegacyPanelAnimation(self: Preview, restart = false): void {
  const particles = self.legacyShowAnimation?.get(self.panelAnimationStyle)?.particles ?? []
  if (!particles.length) {
    stopLegacyPanelAnimation(self)
    return
  }
  if (self.legacyPanelAnimationTimer) window.cancelAnimationFrame(self.legacyPanelAnimationTimer)
  self.legacyPanelAnimationTimer = undefined
  startPanelParticles(self, particles, restart || !self.legacyPanelAnimationStartedAt ? Date.now() : self.legacyPanelAnimationStartedAt)
}

function playLegacyAnimation(
  self: Preview,
  key: PreviewItem,
  animationDuration: typeof import("./preview-animation.ts").animationDuration,
): void {
  const motionStyles = new Set([key.animStyle, key.backAnimStyle, key.foreAnimStyle, ...key.foreAnimStyles])
  const motionDuration = Math.max(0, ...[...motionStyles].flatMap(style => style
    ? self.legacyAnimation?.get(style)?.frames.map(frame => frame.start + frame.delay + animationDuration(frame)) ?? []
    : []))
  const duration = Math.max(motionDuration, ...keyAnimationStyles(key, self.panelAnimationStyle).flatMap(style =>
    self.legacyAnimation?.get(style)?.particles.map(particleDuration) ?? []))
  // A new press restarts this key, without cancelling animations on other keys.
  self.legacyAnimationStates.delete(key.section)
  if (duration) self.legacyAnimationStates.set(key.section, { key, startedAt: Date.now(), duration, motionDuration })
  if (self.legacyAnimationTimer) window.cancelAnimationFrame(self.legacyAnimationTimer)
  const tick = () => {
    for (const [section, state] of self.legacyAnimationStates) {
      if (Date.now() - state.startedAt >= state.duration) self.legacyAnimationStates.delete(section)
    }
    self.draw()
    self.legacyAnimationTimer = self.legacyAnimationStates.size ? window.requestAnimationFrame(tick) : undefined
  }
  tick()
}

type KeyClip = { clip: { file: string; delay: number; repeat: number }; underlay: boolean }

async function playKeyClips(self: Preview, key: PreviewItem, entries: KeyClip[], playback: number): Promise<void> {
  const animation = self.animation
  const legacyAnimation = self.legacyAnimation
  const seen = new Set<string>()
  const collect = (style: string | undefined, underlay: boolean) => {
    if (!style || seen.has(`${style}:${underlay}`)) return
    seen.add(`${style}:${underlay}`)
    for (const clip of self.legacyAnimation?.get(style)?.clips ?? []) entries.push({ clip, underlay })
  }
  collect(key.backAnimStyle, true)
  collect(key.animStyle, true)
  collect(key.foreAnimStyle, false)
  for (const style of key.foreAnimStyles) collect(style, false)
  if (!entries.length) return
  const doc = self.document
  const decoded = await Promise.all(entries.map(async ({ clip, underlay }) => {
    const bytes = animation ? self.resolver?.media?.(clip.file, "gif")?.bytes : self.legacyClipResolver?.(clip.file)
    if (!bytes) return
    const mime = animation ? "image/gif" : animatedImageMimeType(clip.file)
    const frames = await decodeFrames(bytes, mime)
    const total = frames.reduce((sum, frame) => sum + frame.duration, 0)
    // Converted SSF clips already contain the key background used by Baidu during playback.
    const replacesBack = underlay && /^ssf_bg_(?:mix_)?\d+\.gif$/i.test(clip.file)
    return total > 0 ? { key, frames, delay: clip.delay, repeat: clip.repeat, duration: clip.delay + total * clip.repeat, underlay, replacesBack } : undefined
  }))
  if (
    self.destroyed
    || self.document !== doc
    || self.animation !== animation
    || self.legacyAnimation !== legacyAnimation
    || clipPlaybackMap(self).get(key.section) !== playback
  ) return
  const now = Date.now()
  const added = decoded.flatMap((item) => item ? [{ ...item, startedAt: now }] : [])
  if (!added.length) return
  self.legacyClipStates = [
    ...(self.legacyClipStates ?? []).filter((state) => now - state.startedAt < state.duration && state.key.section !== key.section),
    ...added,
  ].slice(-16)
  if (self.legacyClipTimer) window.cancelAnimationFrame(self.legacyClipTimer)
  const tick = () => {
    const current = Date.now()
    self.legacyClipStates = self.legacyClipStates.filter((state) => current - state.startedAt < state.duration)
    self.draw()
    self.legacyClipTimer = self.legacyClipStates.length ? window.requestAnimationFrame(tick) : undefined
  }
  tick()
}
