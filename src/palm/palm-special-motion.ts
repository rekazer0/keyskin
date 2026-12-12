// Live canvas & inspector preview rendering for Palm's special animation families:
// - `a11` (碰撞物理): 2D rigid-body bounce with gravity, drag, restitution, and spin
// - `a12` (液体与浮动物): reactive wave surface driven by keypress ripples + swimming/bobbing floaters
// - `a13` (底部嘉年华): looping bottom characters with staggered wave jumps on keypress
// - `a14` (太空兔): typing-cadence state machine (idle / running / crazy / braking) + background flash + falling items

import {
  animatedImageMimeType,
  decodeFrames,
  frameAt,
  seededShare,
  type Frame,
  type Pair,
  type PressEventRecord,
  type PressState,
  type SceneEffects,
  type SceneSprite,
} from "../native-motion.ts"
import type { SceneKey } from "../native-scene.ts"
import { drawVisual } from "../preview-draw.ts"
import type { Rect } from "../preview-items.ts"
import { asObject, rectParts, type Json, type JsonObject } from "./sxi-ini.ts"

const num = (value: Json | undefined, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback

const str = (value: Json | undefined, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback

const pair = (value: Json | undefined, fallback: Pair): Pair =>
  Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number"
    ? [value[0], value[1]]
    : typeof value === "number" && Number.isFinite(value)
      ? [value, value]
      : fallback

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

function formatPattern(pattern: string, index: number): string {
  return pattern.includes("%d") ? pattern.replace("%d", String(index)) : pattern
}

function joinAsset(dir: string, file: string): string {
  const cleanDir = dir.replace(/^\/+|\/+$/g, "")
  const cleanFile = file.replace(/^\/+/, "")
  return cleanDir ? `${cleanDir}/${cleanFile}` : cleanFile
}

function patternCandidates(dir: string, pattern: string, count: number): string[] {
  if (!pattern) return []
  const result: string[] = []
  for (let i = 0; i < count; i++) {
    for (const numIndex of [i + 1, i]) {
      const name = formatPattern(pattern, numIndex)
      if (dir) result.push(joinAsset(dir, name))
      result.push(name)
    }
  }
  return result
}

function lookupFrames(images: ReadonlyMap<string, Frame[]>, dir: string, name: string): Frame[] | undefined {
  if (!name) return undefined
  const candidates = dir ? [joinAsset(dir, name), name] : [name]
  for (const candidate of candidates) {
    const exact = images.get(candidate)
    if (exact?.length) return exact
  }
  const lowerCandidates = candidates.map((c) => c.toLowerCase())
  for (const [key, frames] of images) {
    if (!frames.length) continue
    const lower = key.toLowerCase()
    if (lowerCandidates.some((c) => lower === c || lower.endsWith(`/${c}`))) return frames
  }
  return undefined
}

function lookupPatternFrames(images: ReadonlyMap<string, Frame[]>, dir: string, pattern: string, index: number): Frame[] | undefined {
  if (!pattern) return undefined
  return lookupFrames(images, dir, formatPattern(pattern, index + 1))
    ?? lookupFrames(images, dir, formatPattern(pattern, index))
}

/** Collects every image/webp path referenced by `a11`, `a12`, `a13`, `a14` entries in `ss_2`. */
export function collectPalmSpecialFiles(animations: JsonObject): string[] {
  const files = new Set<string>()
  const add = (file: string) => { if (file) files.add(file) }
  for (const wrapValue of Object.values(animations)) {
    const wrap = asObject(wrapValue)
    if (!wrap) continue
    const a11 = asObject(wrap.a11 ?? null)
    if (a11) add(str(a11.file))
    const a12 = asObject(wrap.a12 ?? null)
    if (a12 && Array.isArray(a12.floaters)) {
      for (const floater of a12.floaters) add(str(asObject(floater)?.file))
    }
    const a13 = asObject(wrap.a13 ?? null)
    if (a13) {
      const count = clamp(Math.round(num(a13.count, 7)), 1, 24)
      const dir = str(a13.assetDir)
      for (const key of ["loopPattern", "jumpStartPattern", "jumpApexPattern", "jumpFallPattern"]) {
        for (const candidate of patternCandidates(dir, str(a13[key]), count)) add(candidate)
      }
    }
    const a14 = asObject(wrap.a14 ?? null)
    if (a14) {
      for (const key of ["backgroundPath", "backgroundAnimationPath", "idleRabbitPath", "runningRabbitPath", "crazyRabbitPath", "brakingRabbitPath"]) {
        add(str(a14[key]))
      }
      const count = clamp(Math.round(num(a14.fallingCount, 7)), 1, 24)
      for (const candidate of patternCandidates("", str(a14.fallingPattern, "falling_element_%d.png"), count)) add(candidate)
    }
  }
  return [...files]
}

/* —— a11: 碰撞物理 —— */

type CollisionSample = [x: number, y: number, angle: number]

function collisionPasses(base: JsonObject): number {
  const count = num(base.count, 1)
  return (count >= 2 ** 31 ? Infinity : Math.max(1, count)) * (base.back === true ? 2 : 1)
}

export function palmCollisionDuration(model: JsonObject): number {
  const duration = Math.max(0, num(model.duration))
  if (duration <= 0) return 0
  const delay = Math.max(0, num(model.delay))
  const passes = collisionPasses(asObject(model.b ?? null) ?? {})
  return delay + duration * passes
}

export function integrateCollisionSamples(
  model: JsonObject,
  bounds: readonly [number, number, number, number],
  start: Pair,
  requestedDuration: number,
  options: { fps: number; maxSteps?: number; origin?: Pair; failOnOverflow?: boolean },
): { samples: CollisionSample[]; duration: number; overflowed?: boolean } {
  const [left, top, width, height] = bounds
  const right = left + width
  const bottom = top + height
  const ox = options.origin?.[0] ?? 0
  const oy = options.origin?.[1] ?? 0
  let x = clamp(start[0], left, right)
  let y = clamp(start[1], top, bottom)
  let [vx, vy] = pair(model.v, [0, 0])
  const [dx, dy] = pair(model.dir, [0, 1])
  const mag = Math.hypot(dx, dy) || 1
  const gravity = num(model.g, 980)
  const ax = (dx / mag) * gravity
  const ay = (dy / mag) * gravity
  const rest = clamp(num(model.rest, 0.6), 0, 1)
  const grip = 1 - clamp(num(model.fric, 0.1), 0, 1)
  let angle = 0
  let spin = num(model.a_vel)
  const duration = Math.min(requestedDuration, 60_000)
  const rawSteps = Math.ceil((duration * options.fps) / 1000)
  const steps = Math.max(1, options.maxSteps ? Math.min(options.maxSteps, rawSteps) : rawSteps)
  const dt = duration / steps / 1000
  const drag = Math.exp(-Math.max(0, num(model.resist)) * dt)
  const angularDrag = Math.exp(-Math.max(0, num(model.a_resist)) * dt)
  const samples: CollisionSample[] = [[x - ox, y - oy, angle]]
  for (let i = 0; i < steps; i++) {
    vx = (vx + ax * dt) * drag
    vy = (vy + ay * dt) * drag
    x += vx * dt
    y += vy * dt
    if (x < left || x > right) { x = clamp(x, left, right); vx *= -rest; vy *= grip }
    if (y < top || y > bottom) { y = clamp(y, top, bottom); vy *= -rest; vx *= grip }
    spin *= angularDrag
    angle += spin * dt
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(angle) || (options.failOnOverflow && (!Number.isFinite(vx) || !Number.isFinite(vy)))) {
      return { samples, duration, overflowed: true }
    }
    samples.push([x - ox, y - oy, angle])
  }
  return { samples, duration }
}

function simulateCollision(model: JsonObject, region: Rect, launchOrigin?: Pair): { samples: CollisionSample[]; duration: number } | undefined {
  const requested = num(model.duration)
  if (requested <= 0) return undefined
  const rawBounds = rectParts(model.collision_rect ?? null) ?? [0, 0, 1, 1]
  const normalized = rawBounds[2] <= 1.01 && rawBounds[3] <= 1.01
  const left = normalized ? region.x + rawBounds[0] * region.width : region.x + rawBounds[0]
  const top = normalized ? region.y + rawBounds[1] * region.height : region.y + rawBounds[1]
  const width = Math.max(1, normalized ? rawBounds[2] * region.width : rawBounds[2])
  const height = Math.max(1, normalized ? rawBounds[3] * region.height : rawBounds[3])
  const rawLaunch = Array.isArray(model.launch_point) ? pair(model.launch_point, [0.5, 0.5]) : undefined
  const startX = launchOrigin ? launchOrigin[0]
    : rawLaunch ? (normalized && rawLaunch[0] <= 1.01 ? region.x + rawLaunch[0] * region.width : region.x + rawLaunch[0])
      : left + width / 2
  const startY = launchOrigin ? launchOrigin[1]
    : rawLaunch ? (normalized && rawLaunch[1] <= 1.01 ? region.y + rawLaunch[1] * region.height : region.y + rawLaunch[1])
      : top + height / 2
  return integrateCollisionSamples(model, [left, top, width, height], [startX, startY], requested, { fps: 90, maxSteps: 2400 })
}

export function palmCollisionSprites(
  model: JsonObject,
  images: ReadonlyMap<string, Frame[]>,
  elapsed: number,
  region: Rect,
  launchOrigin?: Pair,
): SceneSprite[] {
  const file = str(model.file)
  const frames = lookupFrames(images, "", file)
  if (!frames?.length) return []
  const base = asObject(model.b ?? null) ?? {}
  const delay = Math.max(0, num(model.delay))
  const local = elapsed - delay
  if (local < 0) return []
  const sim = simulateCollision(model, region, model.use_touch === true ? launchOrigin : undefined)
  if (!sim) return []
  const passes = collisionPasses(base)
  const total = sim.duration * passes
  const hold = base.clear !== true
  if (local >= total && !hold) return []
  const clamped = Math.min(local, total)
  const passIndex = Math.min(passes - 1, Math.floor(clamped / sim.duration))
  let progress = (clamped - passIndex * sim.duration) / sim.duration
  if (clamped >= total) progress = base.back === true && passes % 2 === 0 ? 0 : 1
  else if (base.back === true && passIndex % 2 === 1) progress = 1 - progress

  const at = clamp(progress, 0, 1) * (sim.samples.length - 1)
  const idx = Math.floor(at)
  const cur = sim.samples[idx]
  const next = sim.samples[Math.min(sim.samples.length - 1, idx + 1)]
  const frac = at - idx
  const x = cur[0] + (next[0] - cur[0]) * frac
  const y = cur[1] + (next[1] - cur[1]) * frac
  const angle = cur[2] + (next[2] - cur[2]) * frac
  const visual = frameAt(frames, local, Infinity) ?? frames[0].visual
  if (!visual?.source) return []
  const [, , rawW, rawH] = visual.source
  const scale = Math.min(1, (region.width * 0.22) / Math.max(1, rawW))
  const w = rawW * scale
  const h = rawH * scale
  return [{
    visual,
    rect: { x: x - w / 2, y: y - h / 2, width: w, height: h },
    motion: { rotation: angle },
    underlay: model.l === 0,
  }]
}

/* —— a12: 液体与浮动物 —— */

function parseCssColor(raw: string, fallback: string): string {
  const trimmed = raw.trim()
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed
  if (/^0x([0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return `#${trimmed.slice(2)}`
  return fallback
}

function keyCenterRatio(record: PressEventRecord, region: Rect, keyRects: ReadonlyMap<string, Rect>): number {
  const rect = keyRects.get(record.section)
  if (!rect || region.width <= 0) return seededShare(record.seed, 3)
  return clamp((rect.x + rect.width / 2 - region.x) / region.width, 0.05, 0.95)
}

export function palmWaterSprites(
  model: JsonObject,
  images: ReadonlyMap<string, Frame[]>,
  elapsed: number,
  region: Rect,
  press: PressState | undefined,
  keyRects: ReadonlyMap<string, Rect>,
): SceneSprite[] {
  const fill = clamp(num(model.fill, 0.333), 0.05, 0.95)
  const bodyAlpha = clamp(num(model.body_alpha, 0.78), 0.05, 1)
  const samples = clamp(Math.round(num(model.samples, 42)), 8, 96)
  const spring = Math.max(4, num(model.spring, 40))
  const damping = Math.max(0.5, num(model.damping, 5.6))
  const coupling = Math.max(20, num(model.coupling, 140))
  const maxWave = Math.max(4, num(model.max_wave, 26)) * (region.height / 260)
  const impulse = Math.max(10, num(model.impulse, 170))
  const sloshGain = Math.max(0, num(model.tilt_slosh_gain, 0.33))
  const surfaceColor = parseCssColor(str(model.surface_color, "#2FC7FF"), "#2FC7FF")
  const waveColor = parseCssColor(str(model.wave_color, "#9FEAFF"), "#9FEAFF")
  const highlightColor = parseCssColor(str(model.highlight_color, "#FFFFFF"), "#FFFFFF")
  const floaters = Array.isArray(model.floaters) ? model.floaters.map((f) => asObject(f)).filter((f): f is JsonObject => Boolean(f)) : []
  const history = press?.history ?? []
  const clock = press?.now ?? elapsed

  const omega = Math.sqrt(spring) * 1.15
  const waveSpeed = Math.sqrt(coupling) * 0.045
  const t = elapsed / 1000
  const baseLine = region.y + region.height * (1 - fill)
  const ambientAmp = Math.min(maxWave * 0.25, (3 + sloshGain * 10) * (region.height / 260))

  const heightAt = (nx: number, phaseShift = 0): number => {
    let dy = Math.sin(nx * Math.PI * 3.2 + t * 2.4 + phaseShift) * ambientAmp
      + Math.sin(nx * Math.PI * 5.6 - t * 3.1 + phaseShift * 1.4) * ambientAmp * 0.45
    for (const record of history) {
      const age = (clock - record.startedAt) / 1000
      if (age < 0 || age > 3.5) continue
      const origin = keyCenterRatio(record, region, keyRects)
      const dist = Math.abs(nx - origin)
      const travel = dist / Math.max(0.15, waveSpeed)
      if (age < travel * 0.35) continue
      const localAge = age - travel * 0.35
      const env = Math.exp(-damping * 0.38 * localAge - dist * 2.4)
      const amp = Math.min(maxWave, (impulse / 170) * maxWave * 0.85) * env
      dy += Math.sin(localAge * omega - dist * 16 + phaseShift) * amp
    }
    return clamp(dy, -maxWave, maxWave)
  }

  return [{
    rect: region,
    underlay: model.l === 0,
    paint: (ctx, rect) => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(rect.x, rect.y, rect.width, rect.height)
      ctx.clip()

      const points: Array<[number, number]> = []
      const backPoints: Array<[number, number]> = []
      for (let i = 0; i <= samples; i++) {
        const nx = i / samples
        const px = rect.x + nx * rect.width
        points.push([px, baseLine + heightAt(nx, 0)])
        backPoints.push([px, baseLine + heightAt(nx, 1.3) - ambientAmp * 0.35])
      }

      // Back translucent wave crest
      ctx.beginPath()
      ctx.moveTo(rect.x, rect.y + rect.height)
      for (const [px, py] of backPoints) ctx.lineTo(px, py)
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height)
      ctx.closePath()
      ctx.globalAlpha = bodyAlpha * 0.42
      ctx.fillStyle = waveColor
      ctx.fill()

      // Main liquid body
      ctx.beginPath()
      ctx.moveTo(rect.x, rect.y + rect.height)
      for (const [px, py] of points) ctx.lineTo(px, py)
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height)
      ctx.closePath()
      ctx.globalAlpha = bodyAlpha
      const gradient = ctx.createLinearGradient(0, baseLine - maxWave, 0, rect.y + rect.height)
      gradient.addColorStop(0, waveColor)
      gradient.addColorStop(0.28, surfaceColor)
      gradient.addColorStop(1, surfaceColor)
      ctx.fillStyle = gradient
      ctx.fill()

      // Top highlight stroke
      ctx.beginPath()
      for (let i = 0; i < points.length; i++) {
        if (i === 0) ctx.moveTo(points[i][0], points[i][1])
        else ctx.lineTo(points[i][0], points[i][1])
      }
      ctx.globalAlpha = Math.min(1, bodyAlpha * 0.9)
      ctx.strokeStyle = highlightColor
      ctx.lineWidth = Math.max(1.5, rect.height * 0.01)
      ctx.stroke()

      // Floaters riding the live surface
      const scaleUnit = rect.height / 260
      for (let index = 0; index < floaters.length; index++) {
        const floater = floaters[index]
        const mode = Math.round(num(floater.mode, 0))
        const [minR, maxR] = pair(floater.swim_range, [0.1, 0.9])
        const lo = clamp(Math.min(minR, maxR), 0.05, 0.95)
        const hi = clamp(Math.max(minR, maxR), lo, 0.95)
        const swimSpeed = Math.max(8, num(floater.swim_speed, 40))
        const anchorX = clamp(num(floater.anchor_x, 0.5), 0.05, 0.95)
        let fx = anchorX
        let facingLeft = false
        if (mode === 1 || hi > lo + 0.02) {
          const spanPx = Math.max(1, (hi - lo) * rect.width)
          const cycle = (spanPx / Math.max(10, swimSpeed * scaleUnit)) * 2
          const phase = ((t + index * 1.37) % Math.max(1, cycle)) / Math.max(1, cycle)
          const pingPong = phase < 0.5 ? phase * 2 : (1 - phase) * 2
          facingLeft = phase >= 0.5
          fx = lo + (hi - lo) * pingPong
        } else {
          fx = clamp(anchorX + Math.sin(t * 0.9 + index * 2.1) * 0.04, 0.06, 0.94)
        }
        const surfaceY = baseLine + heightAt(fx, 0)
        const slope = (heightAt(Math.min(1, fx + 0.02), 0) - heightAt(Math.max(0, fx - 0.02), 0)) / Math.max(1, 0.04 * rect.width)
        const rotRad = Math.atan(slope) * clamp(num(floater.rotation_follow, 0.65), 0, 1.5)
        const immersion = num(floater.immersion, 8) * scaleUnit
        const anchorY = num(floater.anchor_y, -5) * scaleUnit
        const cx = rect.x + fx * rect.width
        const cy = surfaceY + immersion + anchorY

        const frames = lookupFrames(images, "", str(floater.file))
        const visual = frames ? (frameAt(frames, elapsed, Infinity) ?? frames[0].visual) : undefined
        ctx.save()
        ctx.globalAlpha = 1
        ctx.translate(cx, cy)
        ctx.rotate(rotRad)
        if (floater.flip !== false && facingLeft) ctx.scale(-1, 1)
        if (visual?.source) {
          const [, , rawW, rawH] = visual.source
          const maxDim = rect.height * 0.28
          const fit = Math.min(1, maxDim / Math.max(1, Math.max(rawW, rawH)))
          const w = rawW * fit
          const h = rawH * fit
          drawVisual(ctx, visual, { x: -w / 2, y: -h / 2, width: w, height: h }, true)
        } else {
          // Subtle placeholder buoy when image file is absent
          const r = Math.max(5, rect.height * 0.055)
          ctx.fillStyle = highlightColor
          ctx.globalAlpha = 0.85
          ctx.beginPath()
          ctx.arc(0, 0, r, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }
      ctx.restore()
    },
  }]
}

/* —— a13: 底部嘉年华 —— */

export function palmCarnivalSprites(
  model: JsonObject,
  images: ReadonlyMap<string, Frame[]>,
  elapsed: number,
  region: Rect,
  press: PressState | undefined,
  keyRects: ReadonlyMap<string, Rect>,
): SceneSprite[] {
  const count = clamp(Math.round(num(model.count, 7)), 1, 24)
  const dir = str(model.assetDir)
  const loopPattern = str(model.loopPattern, "element%d_loop.webp")
  const startPattern = str(model.jumpStartPattern, "jump%d_start.png")
  const apexPattern = str(model.jumpApexPattern, "jump%d_apex.png")
  const fallPattern = str(model.jumpFallPattern, "jump%d_fall.png")
  const waveDelay = Math.max(0, num(model.waveDelayMs, 80))
  const jumpDuration = Math.max(80, num(model.jumpDurationMs, 620))
  const jumpHeight = Math.max(0.05, num(model.jumpHeightRatio, 0.45)) * region.height
  const itemSizeDp = Math.max(16, num(model.itemSizeDp, 65))
  const rowWidth = clamp(num(model.rowWidthRatio, 0.86), 0.1, 1) * region.width
  const bottomMargin = num(model.bottomMarginDp, 0) * (region.height / 260)
  const history = press?.history ?? []
  const clock = press?.now ?? elapsed
  const lastPress = history.length ? history[history.length - 1] : undefined
  const originIndex = lastPress
    ? Math.round(keyCenterRatio(lastPress, region, keyRects) * (count - 1))
    : 0
  const underlay = model.l === 0

  const rowLeft = region.x + (region.width - rowWidth) / 2
  const slotWidth = rowWidth / count
  const itemSize = Math.min(slotWidth * 1.1, itemSizeDp * (region.width / 360))
  const baseY = region.y + region.height - bottomMargin - itemSize

  const sprites: SceneSprite[] = []
  for (let i = 0; i < count; i++) {
    const cx = rowLeft + (i + 0.5) * slotWidth
    let jumpOffset = 0
    let phasePattern = loopPattern
    let phaseElapsed = elapsed
    if (lastPress) {
      const dist = Math.abs(i - originIndex)
      const local = clock - lastPress.startedAt - dist * waveDelay
      if (local >= 0 && local < jumpDuration) {
        const u = local / jumpDuration
        jumpOffset = 4 * u * (1 - u) * jumpHeight
        phasePattern = u < 0.3 ? startPattern : u < 0.7 ? apexPattern : fallPattern
        phaseElapsed = local
      }
    }
    const frames = lookupPatternFrames(images, dir, phasePattern, i)
      ?? lookupPatternFrames(images, dir, loopPattern, i)
    const visual = frames ? (frameAt(frames, phaseElapsed, Infinity) ?? frames[0].visual) : undefined
    const rect: Rect = { x: cx - itemSize / 2, y: baseY - jumpOffset, width: itemSize, height: itemSize }
    if (visual) {
      sprites.push({ visual, rect, underlay })
    } else {
      const hue = Math.round((i / count) * 360)
      sprites.push({
        rect,
        underlay,
        paint: (ctx, target) => {
          const r = Math.min(target.width, target.height) * 0.32
          ctx.save()
          ctx.fillStyle = `hsl(${hue} 75% 65% / 0.85)`
          ctx.beginPath()
          ctx.arc(target.x + target.width / 2, target.y + target.height * 0.65, r, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        },
      })
    }
  }
  return sprites
}

/* —— a14: 太空兔 —— */

export function palmSpaceRabbitSprites(
  model: JsonObject,
  images: ReadonlyMap<string, Frame[]>,
  elapsed: number,
  region: Rect,
  press: PressState | undefined,
): SceneSprite[] {
  const unit = region.width / 1080
  const typingWindow = Math.max(100, num(model.typingWindowMs, 1000))
  const crazyThreshold = Math.max(1, Math.round(num(model.crazyThreshold, 3)))
  const stopToBrake = Math.max(0, num(model.stopToBrakeDelayMs, 800))
  const brakeDuration = Math.max(50, num(model.brakeDurationMs, 500))
  const bgFlash = Math.max(0, num(model.backgroundFlashMs, 150))
  const fallDuration = Math.max(100, num(model.fallDurationMs, 1000))
  const fallDistance = num(model.fallDistancePx, 600) * unit
  const fallStartOffset = num(model.fallStartOffsetPx, 150) * unit
  const fallSpread = num(model.fallSpreadPx, 240) * unit
  const fallSize = Math.max(12, num(model.fallSizePx, 102) * unit)
  const fallingCount = clamp(Math.round(num(model.fallingCount, 7)), 1, 24)
  const fallingPattern = str(model.fallingPattern, "falling_element_%d.png")

  const history = press?.history ?? []
  const clock = press?.now ?? elapsed
  const recent = history.filter((item) => clock >= item.startedAt && clock - item.startedAt <= typingWindow)
  const lastPress = history.length ? history[history.length - 1] : undefined
  const sinceLast = lastPress ? clock - lastPress.startedAt : Infinity

  let rabbitPath = str(model.idleRabbitPath, "rabbit_idle.webp")
  if (recent.length >= crazyThreshold) rabbitPath = str(model.crazyRabbitPath, "rabbit_crazy_running.webp")
  else if (recent.length > 0) rabbitPath = str(model.runningRabbitPath, "rabbit_running.webp")
  else if (sinceLast >= stopToBrake && sinceLast < stopToBrake + brakeDuration) rabbitPath = str(model.brakingRabbitPath, "rabbit_braking.webp")

  const sprites: SceneSprite[] = []
  const bgHeight = Math.min(region.height, Math.max(20, num(model.backgroundHeightPx, 250) * unit))
  const bgRect: Rect = { x: region.x, y: region.y + region.height - bgHeight, width: region.width, height: bgHeight }
  const flashing = sinceLast >= 0 && sinceLast < bgFlash
  const bgFrames = (flashing ? lookupFrames(images, "", str(model.backgroundAnimationPath, "rabbit_background_animation.webp")) : undefined)
    ?? lookupFrames(images, "", str(model.backgroundPath, "rabbit_background.png"))
  if (bgFrames?.length) {
    const visual = frameAt(bgFrames, flashing ? sinceLast : elapsed, Infinity) ?? bgFrames[0].visual
    sprites.push({ visual, rect: bgRect, underlay: true })
  }

  const rabbitSize = Math.min(region.height * 0.95, Math.max(24, num(model.rabbitSizePx, 500) * unit))
  const rabbitCx = region.x + clamp(num(model.rabbitCenterXRatio, 0.5), 0.05, 0.95) * region.width
  const rabbitBottom = region.y + region.height - num(model.rabbitBottomMarginPx, 0) * unit
  const rabbitRect: Rect = { x: rabbitCx - rabbitSize / 2, y: rabbitBottom - rabbitSize, width: rabbitSize, height: rabbitSize }
  const rabbitFrames = lookupFrames(images, "", rabbitPath)
    ?? lookupFrames(images, "", str(model.idleRabbitPath, "rabbit_idle.webp"))
  if (rabbitFrames?.length) {
    const visual = frameAt(rabbitFrames, elapsed, Infinity) ?? rabbitFrames[0].visual
    sprites.push({ visual, rect: rabbitRect })
  } else {
    sprites.push({
      rect: rabbitRect,
      paint: (ctx, target) => {
        ctx.save()
        ctx.fillStyle = recent.length >= crazyThreshold ? "#ff7a45" : recent.length > 0 ? "#40a9ff" : "#8c8c8c"
        ctx.globalAlpha = 0.85
        const r = Math.min(target.width, target.height) * 0.25
        ctx.beginPath()
        ctx.arc(target.x + target.width / 2, target.y + target.height * 0.65, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      },
    })
  }

  for (const item of history) {
    const age = clock - item.startedAt
    if (age < 0 || age >= fallDuration) continue
    const u = age / fallDuration
    const index = Math.floor(seededShare(item.seed, 1) * fallingCount)
    const offsetX = (seededShare(item.seed, 2) * 2 - 1) * fallSpread
    const cx = rabbitCx + offsetX
    const cy = region.y - fallStartOffset + u * fallDistance
    const opacity = u > 0.78 ? 1 - (u - 0.78) / 0.22 : 1
    const rotation = (seededShare(item.seed, 3) - 0.5) * 180 * u
    const frames = lookupPatternFrames(images, "", fallingPattern, index)
    const visual = frames ? (frameAt(frames, age, Infinity) ?? frames[0].visual) : undefined
    const rect: Rect = { x: cx - fallSize / 2, y: cy - fallSize / 2, width: fallSize, height: fallSize }
    if (visual) sprites.push({ visual, rect, motion: { rotation, opacity } })
  }

  return sprites
}

/* —— Inspector standalone live preview for a12 / a13 / a14 —— */

const SYNTHETIC_HISTORY: ReadonlyArray<PressEventRecord> = [
  { section: "K1", startedAt: 350, seed: 11 },
  { section: "K2", startedAt: 1200, seed: 23 },
  { section: "K3", startedAt: 1520, seed: 37 },
  { section: "K4", startedAt: 1840, seed: 53 },
]

export async function palmSpecialNativePreview(
  wrap: JsonObject,
  readFile?: (file: string) => Uint8Array | undefined,
): Promise<{ key: SceneKey; effects: SceneEffects; panel: Rect; duration: number } | undefined> {
  const kind = (["a12", "a13", "a14"] as const).find((k) => asObject(wrap[k] ?? null))
  if (!kind) return undefined
  const model = asObject(wrap[kind] ?? null)!
  const images = new Map<string, Frame[]>()
  if (readFile) {
    const files = collectPalmSpecialFiles({ preview: wrap })
    await Promise.all(files.map(async (file) => {
      const bytes = readFile(file)
      if (!bytes) return
      const frames = await decodeFrames(bytes, animatedImageMimeType(file))
      if (frames.length) images.set(file, frames)
    }))
  }
  const panel: Rect = { x: 0, y: 0, width: 320, height: 160 }
  const keyRects = new Map<string, Rect>([
    ["K1", { x: 56, y: 64, width: 40, height: 32 }],
    ["K2", { x: 140, y: 64, width: 40, height: 32 }],
    ["K3", { x: 224, y: 64, width: 40, height: 32 }],
    ["K4", { x: 112, y: 96, width: 40, height: 32 }],
  ])
  const dummyKey: SceneKey = {
    section: "K1",
    rect: panel,
    layers: () => ({ back: [], fore: [] }),
  }
  const duration = 3600
  const effects: SceneEffects = {
    pressDuration: () => duration,
    press: () => ({ fore: [], sprites: [] }),
    panel: (elapsed) => {
      const activeHistory = SYNTHETIC_HISTORY.filter((item) => item.startedAt <= elapsed)
      const latest = activeHistory[activeHistory.length - 1]
      const press: PressState | undefined = latest
        ? { section: latest.section, elapsed: elapsed - latest.startedAt, seed: latest.seed, now: elapsed, history: activeHistory }
        : undefined
      if (kind === "a12") return palmWaterSprites(model, images, elapsed, panel, press, keyRects)
      if (kind === "a13") return palmCarnivalSprites(model, images, elapsed, panel, press, keyRects)
      return palmSpaceRabbitSprites(model, images, elapsed, panel, press)
    },
  }
  return { key: dummyKey, effects, panel, duration }
}
