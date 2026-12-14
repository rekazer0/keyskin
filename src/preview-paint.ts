import { paintDragGuides } from "./preview-drag-guides.ts"
import type { Preview } from "./preview.ts"
import { loadedPreviewAnimation, loadPreviewAnimation } from "./preview-animation-loader.ts"
import { drawSprite, frameAt, withMotion, type SceneSprite } from "./native-motion.ts"
import { scheduleNativeFrame } from "./preview-native.ts"
import { legacyPreviewHint, resolvePreviewHint } from "./preview-hint-paint.ts"
import { previewDrawOrder } from "./preview-items.ts"
import { isLayeredKey, visiblePreviewItems } from "./preview-items.ts"
import { effectivePreviewItem } from "./preview-items.ts"
import { isTransparentColor, type Visual } from "./atlas.ts"
import { foregroundLayer, foregroundSlot, type KeyPlane, type PreviewLayer } from "./preview-planes.ts"
import { type TextVisual } from "./atlas.ts"
import { previewSurfaceColor } from "./preview-items.ts"
import { drawKeySelection, drawVisual, isNativeAtlasSample } from "./preview-draw.ts"
import { previewSelectionVisible } from "./preview-items.ts"
import { phoneForegroundLayers } from "./preview-draw.ts"
import { shouldDrawItemBackground } from "./preview-items.ts"
import { foregroundOffset } from "./preview-items.ts"
import { paddedRect } from "./preview-items.ts"
import { foregroundLayerRect } from "./preview-draw.ts"
import { foregroundTextPoint } from "./preview-draw.ts"
import { drawStyleText } from "./preview-draw.ts"
import { canvasFont, withTextShadow } from "./atlas.ts"
import { previewFallbackText } from "./preview-items.ts"
import { drawListText } from "./preview-draw.ts"
import { setCanvasSize } from "./preview-draw.ts"
import { dynamicToolbarRect, keyAnimationStyles } from "./preview-items.ts"
import { type PreviewItem, type Rect } from "./preview-items.ts"
import { DEFAULT_PANEL_WIDTH } from "./keyboard.ts"
import { drawSceneLayer, type SceneLayer, type NativeScene } from "./native-scene.ts"
import { toolbarImageRect } from "./preview-draw.ts"

type PreviewLayerCapture = (name: string, bounds?: Rect) => CanvasRenderingContext2D
/** 逐项测量回调：`rects` 给出这一项各部件画过的矩形，null 表示什么都没画，undefined 表示矩形不可靠。 */
type CaptureItem = (section: string, draw: (context: CanvasRenderingContext2D) => void, rects?: () => readonly Rect[] | null | undefined) => void
type PreviewLayerSurfaces = { pressed: boolean; layer: (layer: PreviewLayer) => CanvasRenderingContext2D }

/** 矩形并集，测量落墨范围时只需扫描这一块。 */
export function inkExtent(rects: readonly Rect[]): Rect | undefined {
  if (!rects.length) return
  const left = Math.min(...rects.map(rect => rect.x)), top = Math.min(...rects.map(rect => rect.y))
  const right = Math.max(...rects.map(rect => rect.x + rect.width)), bottom = Math.max(...rects.map(rect => rect.y + rect.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export async function paintPreview(self: Preview, capture?: PreviewLayerCapture | PreviewLayerSurfaces | { toolbar: CanvasRenderingContext2D; pressed: boolean },
  material?: { layer: PreviewLayer; pressed: boolean; section?: string; includeText?: boolean; text?: (anchor?: { x: number; y: number }) => void; item?: CaptureItem; image?: (visual: Visual, rect: Rect) => void }): Promise<void> {
  if (self.destroyed) return
  const drawID = capture ? self.drawID : ++self.drawID
  const drafts = !capture ? self.layerDraft : undefined
  const moves = !capture ? self.layerMoveDraft : undefined
  const keyGeometry = !capture && self.mode === "edit" ? self.keyGeometryDraft : undefined
  const stretchDraft = !capture && self.mode === "edit" ? self.layerStretchDraft : undefined
  const isDragging = !capture && Boolean(self.editDrag || drafts || moves || keyGeometry)

  // A native scene (Palm, Sogou) replaces the resolver's panel, key and toolbar visuals.
  // A running animation keeps the painted scene while the next one (a press refreshes it) builds.
  const next = self.sceneForState()
  const animating = !capture && self.drawnScene && (self.nativePress || self.nativePresses.length > 0 || self.drawnScene.effects?.panel)
  const scene = next && animating && !self.builtScenes.has(next) ? self.drawnScene : await next?.catch((error) => {
    if (capture) throw error
    console.warn("预览场景生成失败:", error)
    return undefined
  })
  if (self.destroyed) return
  const sceneKeys = new Map(scene?.keys.map((key) => [key.section, key]))
  const needsAnimation = Boolean(
    self.legacyAnimationStates.size || self.legacyPanelAnimationStartedAt ||
    self.playerParticles?.particles.length || (self.animation && self.bdaAnimationState)
  )
  const anim = needsAnimation ? (loadedPreviewAnimation() ?? await loadPreviewAnimation()) : undefined
  if (self.destroyed) return
  const now = Date.now()
  const keyMotionTimes = new Map<string, number>()
  if (!capture) for (const [section, animation] of self.legacyAnimationStates) {
    const elapsed = now - animation.startedAt
    if (elapsed < animation.motionDuration) keyMotionTimes.set(section, elapsed)
  }
  const panelAnimationElapsed = !capture && self.legacyPanelAnimationStartedAt
    ? now - self.legacyPanelAnimationStartedAt
    : -1
  // 面板自己的粒子：先看面板的显示动画（SHOW_ANIM），再看面板的按下动画。
  const particles = (self.legacyShowAnimation?.get(self.panelAnimationStyle)
    ?? self.legacyAnimation?.get(self.panelAnimationStyle))?.particles ?? []
  const particleFrames = anim && panelAnimationElapsed >= 0
    ? particles.flatMap((particle) =>
        anim.legacyParticleFrames(particle, panelAnimationElapsed, self.panelWidth, self.panelHeight)
      )
    : []
  const player = capture ? undefined : self.playerParticles
  const playerRect = player?.key?.rect ?? { x: 0, y: 0, width: self.panelWidth, height: self.panelHeight }
  const playerParticleFrames = anim ? (player?.particles ?? []).flatMap((item) =>
    player!.elapsed < item.start || player!.elapsed > item.start + item.duration
      ? []
      : anim.legacyParticleFrames(item.emitter, player!.elapsed - item.start, playerRect.width, playerRect.height)
        .map((frame) => ({ ...frame, x: frame.x + playerRect.x, y: frame.y + playerRect.y })),
  ) : []
  const bdaAnimationElapsed = !capture && self.bdaAnimationState ? Date.now() - self.bdaAnimationState.startedAt : -1
  // The player already draws this key's particles at its own time.
  const bdaParticleFrames = anim && self.animation && self.bdaAnimationState && bdaAnimationElapsed >= 0 && player?.key !== self.bdaAnimationState.key
    ? anim.bdaAnimationBindingsForKey(self.animation, self.bdaAnimationState.key).flatMap((binding) =>
        anim.bdaBindingEffects(self.animation!, binding).flatMap((effect) => {
          if (effect.kind !== "emitter" || !effect.resources.length) return []
          return anim.legacyParticleFrames(
            anim.bdaParticleEmitter(effect), bdaAnimationElapsed,
            self.bdaAnimationState!.key.rect.width, self.bdaAnimationState!.key.rect.height,
          ).map((frame) => ({
            ...frame,
            x: frame.x + self.bdaAnimationState!.key.rect.x,
            y: frame.y + self.bdaAnimationState!.key.rect.y,
          }))
        })
      )
    : []
  // 旧版按键按下时，它的动画样式引用的粒子从按键上发射；播放器已在画这个键时不重复。
  const pressedParticleFrames = capture || !anim ? [] : [...self.legacyAnimationStates.values()].flatMap((pressed) =>
    player?.key?.section === pressed.key.section ? [] : keyAnimationStyles(pressed.key, self.panelAnimationStyle)
      .flatMap((style) => self.legacyAnimation?.get(style)?.particles ?? [])
      .flatMap((emitter) => anim.legacyParticleFrames(emitter, now - pressed.startedAt, pressed.key.rect.width, pressed.key.rect.height))
      .map((frame) => ({ ...frame, x: frame.x + pressed.key.rect.x, y: frame.y + pressed.key.rect.y })),
  )
  const allParticleFrames = [...particleFrames, ...bdaParticleFrames, ...playerParticleFrames, ...pressedParticleFrames]
  const particleStyleIDs = [...new Set(allParticleFrames.map((frame) => frame.styleID))]
  const active = capture ? undefined : self.active
  const hint = active && legacyPreviewHint(self, active.key, active.direction)
  const surfaces = typeof capture === "object" && "layer" in capture ? capture : undefined
  const toolbarCapture = typeof capture === "object" && "toolbar" in capture ? capture : undefined
  const stateDocument = self.stateDocument
  const android = self.resolver?.androidKeyLayers
  const separateLayers = Boolean(surfaces || material?.item && self.planes || android)
  const visible = visiblePreviewItems(self.keys, self.skinState, separateLayers).map(key => {
    const geometry = keyGeometry && key.sections.map(section => keyGeometry.get(section)).find(Boolean)
    const placed = geometry ? { ...key, ...geometry } : key
    return stateDocument ? effectivePreviewItem(stateDocument, placed, self.skinState) : placed
  })
  const nineSlicePixelScale = android && self.devicePixelWidth ? self.devicePixelWidth / self.panelWidth : 1
  const lifted = moves && [...moves].find(([, draft]) => draft.clip)?.[0]
  // Keep the native stack order during press animations on BDS S0 layouts.
  const animated = android && visible.some(isLayeredKey) ? undefined : [...keyMotionTimes.keys()].at(-1)
  const top = lifted ?? animated
  const keys = previewDrawOrder(visible, self.panelWidth, self.panelHeight, top, android)
  const layered = !capture && self.planes && (top === undefined ? keys :
    previewDrawOrder(visible, self.panelWidth, self.panelHeight, undefined, android))
  const capturedKeys = material?.section ? keys.filter(key => key.section === material.section) : keys
  const layerPressed = material?.pressed ?? toolbarCapture?.pressed ?? surfaces?.pressed ?? (!capture && self.pressPreview)

  // 拖拽时优先使用缓存的视觉数据，避免重复异步解析
  let panel: Visual | undefined
  let visuals: NonNullable<Preview["lastRenderCache"]>["visuals"]
  let toolbarImages: Visual[]

  if (scene && !scene.partial) {
    panel = undefined
    visuals = new Map()
    toolbarImages = []
  } else if (isDragging && self.lastRenderCache) {
    // 使用缓存数据进行快速拖拽渲染
    panel = self.lastRenderCache.panel
    visuals = self.lastRenderCache.visuals
    toolbarImages = self.lastRenderCache.toolbarImages
  } else {
    // 正常渲染：完整解析所有视觉元素
    try {
      [panel, visuals, toolbarImages] = await Promise.all([
        self.resolver?.resolve(self.panelStyle, layerPressed).catch(() => undefined),
        Promise.all(capturedKeys.map(async (key) => {
          const draft = !capture && self.draftVisual && key.sections.includes(self.draftVisual.section) ? self.draftVisual : undefined
          const foreStyles = [...key.foreStyles]
          if (draft?.foreground) foreStyles[draft.layer] = draft.styleID ?? ""
          const highlighted = layerPressed || !capture && (self.active?.key.section === key.section ||
            draft?.pressed ||
            player?.motion && player.key?.section === key.section ||
            keyMotionTimes.has(key.section) ||
            self.keyPressed(key))
          try {
            return {
              back: draft && !draft.foreground ? draft.visual : await self.resolveVisual(
                highlighted ? key.highlightBackStyle ?? key.backStyle : key.backStyle,
                highlighted,
              ).catch(() => undefined),
              fore: await Promise.all(
                foreStyles.map((style, index) => draft?.foreground && draft.layer === index ? draft.visual : self.resolveVisual(style, highlighted).catch(() => undefined)),
              ),
              text: key.section.startsWith("LIST:") && self.resolver?.resolveListText
                ? self.resolver.resolveListText(foreStyles.join(","), highlighted)
                : self.resolver?.resolveText(foreStyles.join(","), highlighted),
              // A list cell shows its own entry (NAMES); a label carried by its shared style is not the cell's text.
              styleTexts: key.section.startsWith("LIST:") ? [] : foreStyles.map((style) =>
                self.resolver?.resolveStyleText?.(style, highlighted)
              ),
            }
          } catch (error) {
            console.warn(`解析按键 ${key.section} 失败:`, error)
            return {
              back: undefined,
              fore: [],
              text: undefined,
              styleTexts: [],
            }
          }
        })).then((resolved) => new Map(capturedKeys.map((key, index) => [key.section, resolved[index]]))),
        self.resolveToolbar().catch(() => []),
      ])
      // 按键按下动画会改变绘制顺序，缓存必须按 section 匹配。
      if (!capture) self.lastRenderCache = { panel, visuals, toolbarImages }
    } catch (error) {
      console.warn("预览渲染解析失败:", error)
      // 使用空数据继续渲染，避免完全失败
      panel = undefined
      visuals = new Map()
      toolbarImages = []
    }
  }

  const [particleVisuals, paintedHint] = await Promise.all([
    Promise.all(particleStyleIDs.map(styleID => self.resolveResource(styleID).catch(() => undefined))),
    hint && resolvePreviewHint(self, hint, active?.hintIndex),
  ])
  // 拖拽时跳过 resolver 的 ready 等待，使用已缓存的数据
  if (!isDragging) {
    try {
      await self.resolver?.ready?.()
    } catch (error) {
      if (capture) throw error
      console.warn("预览解析准备失败:", error)
      return
    }
  }
  if (self.destroyed) return

  const sceneBackground = (layerPressed ? scene?.pressedBackground : layered || material ? scene?.layerBackground : undefined) ?? scene?.background ?? []
  const captureImage = (visual: Visual | undefined, rect: Rect) => {
    if (visual?.image && visual.source) material?.image?.(visual, rect)
  }
  const captureSceneImage = (layer: SceneLayer) => {
    if (layer.kind === "image") captureImage(layer.visual, layer.rect)
  }
  const drawDraft = (context: CanvasRenderingContext2D, draft: { rect: Rect; image: HTMLCanvasElement }, clip?: Rect) => {
    const { x, y, width, height } = draft.rect
    if (clip) {
      context.save()
      context.beginPath()
      context.rect(clip.x, clip.y, clip.width, clip.height)
      context.clip()
    }
    context.drawImage(draft.image, x, y, width, height)
    if (clip) context.restore()
  }
  const paintPanel = (context: CanvasRenderingContext2D) => {
    const draft = drafts?.get("")
    if (draft) { drawDraft(context, draft); return }
    if (scene) {
      if (scene.panelUnderlay) drawSceneLayer(context, scene.panelUnderlay)
      if (scene.panelUnderlay) captureSceneImage(scene.panelUnderlay)
      for (const layer of sceneBackground) {
        captureSceneImage(layer)
        drawSceneLayer(context, layer)
      }
    } else {
      const rect = { x: 0, y: -self.panelTopInset, width: self.panelWidth, height: self.surfaceHeight + self.panelTopInset }
      captureImage(panel, rect)
      drawVisual(context, panel, rect, true)
    }
  }

  const materialSlot = material ? (foregroundSlot(material.layer) ?? -1) + 1 : undefined
  const slotForDraft = (layer: PreviewLayer) => (foregroundSlot(layer) ?? -1) + 1
  let foregroundCount = 1
  const activeNativePresses = !capture && scene?.effects
    ? (self.nativePresses.length
      ? self.nativePresses.filter((item) => now - item.startedAt < item.duration)
      : self.nativePress ? [{ ...self.nativePress, phase: self.nativePress.phase ?? "press" as const }] : [])
    : []
  const activePressBySection = new Map<string, { section: string; startedAt: number; seed: number; phase: "press" | "release" | "hold" }>()
  for (const item of activeNativePresses) activePressBySection.set(item.section, item)
  const underlaySprites: SceneSprite[] = []
  const sprites: SceneSprite[] = []
  const activeMotions = new Map<string, ReturnType<NonNullable<NativeScene["effects"]>["press"]>>()
  if (!capture && !layered && !material && scene?.effects) {
    for (const item of activeNativePresses) {
      const elapsed = now - item.startedAt
      const motion = item.phase === "release"
        ? (scene.effects.release?.(item.section, elapsed, item.seed) ?? { fore: [], sprites: [] })
        : item.phase === "hold"
          ? (scene.effects.hold?.(item.section, elapsed, item.seed) ?? { fore: [], sprites: [] })
          : scene.effects.press(item.section, elapsed, item.seed)
      activeMotions.set(item.section, motion)
      for (const sprite of motion.sprites) {
        if (sprite.underlay) underlaySprites.push(sprite)
        else sprites.push(sprite)
      }
    }
  }
  const panelPress = self.nativePress
    ? { section: self.nativePress.section, elapsed: now - self.nativePress.startedAt, seed: self.nativePress.seed, now, history: self.nativePressHistory }
    : self.nativePressHistory.length
      ? { section: self.nativePressHistory.at(-1)!.section, elapsed: now - self.nativePressHistory.at(-1)!.startedAt, seed: self.nativePressHistory.at(-1)!.seed, now, history: self.nativePressHistory }
      : undefined
  const panelSprites = !capture && !layered && !material ? (scene?.effects?.panel?.(now - self.nativeShownAt, panelPress) ?? []) : []
  const panelOverlaySprites: SceneSprite[] = []
  for (const sprite of panelSprites) {
    if (sprite.underlay) underlaySprites.push(sprite)
    else panelOverlaySprites.push(sprite)
  }
  const sequences = !capture && !layered && !material ? self.animationVisuals ?? [] : []
  const backSequences = new Map<string, Visual[]>()
  const foreSequences = new Map<string, Visual[]>()
  const underlaySequences: typeof sequences = []
  const overlaySequences: typeof sequences = []
  for (const seq of sequences) {
    const kind = seq.layer ?? (seq.underlay ? "back" : "overlay")
    if (kind === "back") backSequences.set(seq.key.section, [...(backSequences.get(seq.key.section) ?? []), seq.visual])
    else if (kind === "fore") foreSequences.set(seq.key.section, [...(foreSequences.get(seq.key.section) ?? []), seq.visual])
    else if (kind === "underlay") underlaySequences.push(seq)
    else overlaySequences.push(seq)
  }
  const animatedBackgrounds = new Map<string, SceneSprite>()
  if (!capture && !layered && !material && self.legacyClipStates.length) {
    for (const state of self.legacyClipStates) {
      const visual = frameAt(state.frames, now - state.startedAt - state.delay, state.repeat)
      if (!visual?.source) continue
      const sprite: SceneSprite = {
        visual,
        rect: state.key.rect,
        underlay: state.underlay,
      }
      if (state.replacesBack) animatedBackgrounds.set(state.key.section, sprite)
      else if (state.underlay) underlaySprites.push(sprite)
      else sprites.push(sprite)
    }
  }
  const paintKeyArtwork = (key: PreviewItem, flat: CanvasRenderingContext2D | undefined, layer: KeyPlane | undefined, part: KeyPlane, only = materialSlot) => {
    const animationElapsed = layer ? -1
      : player?.motion && player.key?.section === key.section ? player.elapsed : keyMotionTimes.get(key.section) ?? -1
    const activeBdaElapsed = !layer && !capture && self.bdaAnimationState?.key.section === key.section ? bdaAnimationElapsed : -1
    const move = moves?.get(key.section)
    const sceneKey = sceneKeys.get(key.section)
    if (scene && (!scene.partial || sceneKey)) {
      const press = !layer && !capture ? activePressBySection.get(key.section) : undefined
      const motion = press ? activeMotions.get(key.section) : undefined
      const pressed = layerPressed || !capture && (Boolean(press && motion?.pressedArtwork !== false) || self.active?.key.section === key.section || self.keyPressed(key))
      const layers = sceneKey?.layers(pressed)
      if (sceneKey && layers) {
        // Scene layers sit where the skin puts the key; a key being dragged takes them along.
        const draw = (context: CanvasRenderingContext2D, group: SceneLayer[]) => {
          context.save()
          context.translate(key.rect.x, key.rect.y)
          context.scale(key.rect.width / sceneKey.rect.width, key.rect.height / sceneKey.rect.height)
          context.translate(-sceneKey.rect.x, -sceneKey.rect.y)
          for (const layer of group) {
            captureSceneImage(layer)
            drawSceneLayer(context, layer)
          }
          context.restore()
        }
        if ((only === undefined || only === 0) && (!layer || layers.back.length || !layers.fore.length)) {
          const context = part(0, undefined, !layers.back.length)
          withMotion(context, key.rect, motion?.back, () => draw(context, layers.back))
        }
        layers.fore.forEach((fore, index) => {
          const group = layers.groups?.[index] ?? 0
          if (only !== undefined && only !== group + 1 || material && fore.kind === "text" && !material.includeText) return
          if (fore.kind === "text") material?.text?.()
          const context = part(group + 1, material && fore.kind !== "text" ? fore.rect : undefined)
          withMotion(context, key.rect, motion?.fore[group], () => {
            if (move?.slot !== group) return draw(context, [fore])
            context.save()
            context.translate(move.dx, move.dy)
            draw(context, [fore])
            context.restore()
          })
        })
      } else if (layer && key.editable) part(0, undefined, true)
      if (flat && !layer) strokeSelection(self, flat, key, scene)
      return
    }
    const area = paddedRect(key)
    const backMotion = animationElapsed >= 0
      ? anim?.legacyAnimationMotion(self.legacyAnimation, key.backAnimStyle || key.animStyle, animationElapsed, area, { relativeSize: key.rect })
      : anim?.bdaTransforms(self.animation, key, activeBdaElapsed, "back")
    const bdaFore = animationElapsed < 0 ? anim?.bdaTransforms(self.animation, key, activeBdaElapsed, "fore") : undefined
    // Keep a finished foreground at its final opacity until the other layers finish moving.
    const foreMotion = (style?: string) => animationElapsed >= 0
      ? anim?.legacyAnimationMotion(self.legacyAnimation, style || key.foreAnimStyle || key.animStyle, animationElapsed, area, { holdEnd: true })
      : bdaFore
    const visual = visuals.get(key.section)
    const styleTexts = visual?.styleTexts ?? []
    const foregrounds = phoneForegroundLayers(visual?.fore ?? [])
    const hasForeground = foregrounds.some(Boolean) || styleTexts.some(Boolean)
    const stretch = stretchDraft?.get(key.section)
    const drawKeyImage = (context: CanvasRenderingContext2D, image: Visual | undefined, rect: Rect, slot: number) => {
      const inner = stretch && slotForDraft(stretch.layer) === slot ? stretch.inner : undefined
      const painted = inner && image ? { ...image, inner } : image
      const showSample = !capture && (self.mode === "edit" || !android || slot !== 0)
      const sample = showSample && painted?.inner && isNativeAtlasSample(painted, rect, slot ? key.foreRect ?? area : area)
      drawVisual(context, painted, rect, slot === 0 || Boolean(painted?.inner), Boolean(sample), Boolean(inner))
    }
    const back = visual?.back?.image && nineSlicePixelScale !== 1
      ? { ...visual.back, nineSlicePixelScale } : visual?.back
    const hasBack = Boolean(back?.image || back?.borderColor || back?.color && !isTransparentColor(back.color))
    const fallbackText = previewFallbackText(key, hasForeground)
    const animation = animatedBackgrounds.get(key.section)
    const keyBackSequences = !layer ? backSequences.get(key.section) : undefined
    const keyForeSequences = !layer ? foreSequences.get(key.section) : undefined
    if ((only === undefined || only === 0) && (animation || keyBackSequences?.length || shouldDrawItemBackground(key, self.panelStyle, self.panelWidth, self.panelHeight)) && (!layer || hasBack)) {
      captureImage(back, area)
      const context = part(0, area, !hasBack)
      if (animation) drawSprite(context, animation)
      else withMotion(context, area, backMotion, () => {
        drawKeyImage(context, back, area, 0)
        if (keyBackSequences) {
          for (const seqVisual of keyBackSequences) drawVisual(context, seqVisual, area, true)
        }
      })
    } else if (!material && layer && key.editable && !hasForeground && !fallbackText && only === undefined) part(0, undefined, true)
    if (only === 0) return
    if (keyForeSequences?.length) {
      const context = part(1)
      withMotion(context, area, foreMotion(), () => {
        for (const seqVisual of keyForeSequences) drawVisual(context, seqVisual, area, true)
      })
      if (flat && !layer) strokeSelection(self, flat, key, scene)
      return
    }
    const paintForegroundText = (slot: number) => {
      if (material && !material.includeText || only !== undefined && only !== slot + 1) return
      const styleText = styleTexts[slot]
      if (!styleText) return
      const offset = foregroundOffset(self.offsets, key, slot, area)
      const point = foregroundTextPoint(key.foreRect ?? area, offset)
      material?.text?.(key.foreRect ? undefined : point)
      const transform = move?.slot === slot ? move.transform : undefined
      if (move?.slot === slot && !key.foreRect) { point.x += move.dx; point.y += move.dy }
      const context = part(slot + 1)
      withMotion(context, area, foreMotion(key.foreAnimStyles[slot]), () => {
        drawStyleText(context, transform ? { ...styleText, transform } : styleText, point, self.theme)
      })
    }
    for (const [slot, fore] of foregrounds.entries()) {
      if (only !== undefined && only !== slot + 1) continue
      if (!fore) {
        // Android composites images and text together in FORE_STYLE order.
        if (android) paintForegroundText(slot)
        continue
      }
      const offset = foregroundOffset(self.offsets, key, slot, area)
      const destination = key.foreRect ?? foregroundLayerRect(area, fore.source, offset)
      if (move?.slot === slot && !key.foreRect) { destination.x += move.dx; destination.y += move.dy }
      captureImage(fore, destination)
      const clip = (move?.slot === slot && move.clip) || key.rect
      const clipKey = android && /^KEY\d+$/.test(key.section) && fore.source && animationElapsed < 0 && (
        destination.x < clip.x || destination.y < clip.y || destination.x + destination.width > clip.x + clip.width ||
        destination.y + destination.height > clip.y + clip.height)
      const [,, sourceWidth = 0, sourceHeight = 0] = fore.source ?? []
      const dx = Math.max(0, (sourceWidth - destination.width) / 2)
      const dy = Math.max(0, (sourceHeight - destination.height) / 2)
      const bounds = capture && (dx || dy) ? { x: destination.x - dx, y: destination.y - dy,
        width: destination.width + 2 * dx, height: destination.height + 2 * dy } : destination
      const context = part(slot + 1, clipKey ? clip : bounds)
      if (clipKey) {
        context.save()
        context.beginPath()
        context.rect(clip.x, clip.y, clip.width, clip.height)
        context.clip()
      }
      withMotion(context, area, foreMotion(key.foreAnimStyles[slot]), () => {
        drawKeyImage(context, fore, destination, slot + 1)
      })
      if (clipKey) context.restore()
    }

    if (material && !material.includeText) return
    if (!android) styleTexts.forEach((_, slot) => {
      if (!foregrounds[slot]) paintForegroundText(slot)
    })

    if (flat && !layer) strokeSelection(self, flat, key, scene)
    if (!fallbackText || only !== undefined && only !== 1) return
    material?.text?.()
    const context = part(1)

    const textVisual: TextVisual | undefined = visual?.text
    context.fillStyle = textVisual?.color ?? (self.theme === "dark" ? "#f5f5f7" : "#17191c")
    const fontSize = textVisual?.fontSize ?? Math.max(18, Math.min(42, area.height * 0.25))
    context.font = canvasFont(fontSize, textVisual)
    context.textAlign = "center"
    context.textBaseline = "middle"
    withMotion(context, area, foreMotion(), () => {
      const centerX = area.x + area.width / 2
      const centerY = area.y + area.height / 2
      withTextShadow(context, textVisual, () => {
        if (key.section.startsWith("LIST:")) drawListText(context, fallbackText, centerX, centerY)
        else context.fillText(fallbackText, centerX, centerY)
      })
    })
  }
  const scratch = drafts && document.createElement("canvas").getContext("2d")!
  const paintKey = (key: PreviewItem, flat: CanvasRenderingContext2D | undefined, layer?: KeyPlane,
    focus?: { slot: number; part: KeyPlane }) => {
    const part: KeyPlane = focus?.part ?? layer ?? ((slot) => {
      foregroundCount = Math.max(foregroundCount, slot)
      return flat!
    })
    const draft = drafts?.get(key.section)
    if (!scratch || !draft) return paintKeyArtwork(key, flat, layer, part, focus?.slot)
    const draftSlot = slotForDraft(draft.layer)
    const clip = android && !scene && draftSlot > 0 && /^KEY\d+$/.test(key.section) ? key.rect : undefined
    let drawn = false
    const route: KeyPlane = (slot, rect, wireframe) => {
      const context = part(slot, rect, wireframe)
      if (slot !== draftSlot) return context
      if (!drawn) { drawDraft(context, draft, clip); drawn = true }
      return scratch
    }
    paintKeyArtwork(key, flat, layer, route, focus?.slot)
    if (!drawn && (!focus || focus.slot === draftSlot)) drawDraft(part(draftSlot), draft, clip)
  }
  const toolbarRect = toolbarImages.length && self.document
    ? dynamicToolbarRect(self.document, self.panelWidth, self.panelHeight)
    : undefined
  const paintToolbar = toolbarRect && (!scene || scene.partial && !keys.some((key) => key.center.trim() === "F14" && sceneKeys.has(key.section)))
    ? (context: CanvasRenderingContext2D) => {
      const slotWidth = toolbarRect.width / toolbarImages.length
      toolbarImages.forEach((visual, index) => {
        const destination = toolbarImageRect(visual, {
          x: toolbarRect.x + index * slotWidth,
          y: toolbarRect.y,
          width: slotWidth,
          height: toolbarRect.height,
        }, self.panelWidth, self.devicePointWidth)
        drawVisual(context, visual, destination, true)
      })
    } : undefined
  const paintToolbarForeground = (context: CanvasRenderingContext2D, items: PreviewItem[]) => {
    paintPanel(context)
    for (const key of items) paintKey(key, undefined, undefined, { slot: 1, part: () => context })
    paintToolbar?.(context)
  }
  if (toolbarCapture) {
    paintToolbarForeground(toolbarCapture.toolbar, capturedKeys)
    return
  }
  if (surfaces) {
    const captureLayer = surfaces.layer
    paintPanel(captureLayer("keyboard"))
    captureLayer("background")
    const firstForeground = captureLayer("foreground")
    const part: KeyPlane = slot => captureLayer(slot ? foregroundLayer(slot - 1) : "background")
    for (const key of capturedKeys) {
      key.foreStyles.forEach((id, index) => { if (id && id !== "0") captureLayer(foregroundLayer(index)) })
      paintKey(key, undefined, part)
    }
    paintToolbar?.(firstForeground)
    return
  }
  if (typeof capture === "function") {
    if (!material || material.layer === "keyboard") {
      if (material?.item) material.item("", paintPanel)
      else paintPanel(capture("背景"))
    }
    if (material?.layer !== "keyboard") for (const key of capturedKeys) {
      if (material && !key.editable) continue
      if (material?.item) {
        const rects: Rect[] = []
        let parts = 0
        material.item(key.section, context => paintKey(key, undefined, (_slot, rect) => { parts++; if (rect) rects.push(rect); return context }),
          // 场景层的矩形是场景坐标，不能当作落墨范围；一个部件都没画就不必扫描。
          () => scene ? undefined : parts ? rects : null)
      } else paintKey(key, undefined, (slot, rect) => capture(`${key.section} · ${slot ? `前景 ${slot}` : "背景"}`, rect))
    }
    if (!material && paintToolbar) paintToolbar(capture("工具栏图标"))
    return
  }

  if (drawID !== self.drawID) return
  const context = beginCanvas(self)
  if (!context) return
  const surfaceColor = previewSurfaceColor(self.theme, self.transparent)
  if (surfaceColor) {
    context.fillStyle = surfaceColor
    context.fillRect(0, 0, self.panelWidth, self.surfaceHeight)
  }
  const focus = self.layerFocus
  const focusContext = focus && beginCanvas(self, focus.canvas)
  const focusSlot = focus?.layer === "keyboard" ? undefined : (foregroundSlot(focus?.layer) ?? -1) + 1
  focus?.sections.clear()
  paintPanel(context)
  if (focusContext && focusSlot === undefined) paintPanel(focusContext)
  const drawFittedSequence = (visual: Visual, rect: Rect) => {
    const [, , sw = rect.width, sh = rect.height] = visual.source ?? []
    const scale = Math.min(1, rect.width / Math.max(1, sw), rect.height / Math.max(1, sh))
    const width = sw * scale
    const height = sh * scale
    drawVisual(context, visual, {
      x: rect.x + (rect.width - width) / 2,
      y: rect.y + (rect.height - height) / 2,
      width,
      height,
    }, true)
  }
  if (underlaySprites.length || underlaySequences.length) {
    context.save()
    context.beginPath()
    context.rect(0, 0, self.panelWidth, self.surfaceHeight)
    context.clip()
    for (const seq of underlaySequences) drawFittedSequence(seq.visual, seq.key.rect)
    for (const sprite of underlaySprites) drawSprite(context, sprite)
    context.restore()
  }
  for (const key of keys) {
    key.foreStyles.forEach((id, index) => {
      if (id && id !== "0") foregroundCount = Math.max(foregroundCount, index + 1)
    })
    paintKey(key, context)
    if (focus && focusContext && focusSlot !== undefined) {
      const part: KeyPlane = (slot, _rect, wireframe) => {
        if (key.editable && !wireframe && slot === focusSlot) key.sections.forEach(section => focus.sections.add(section))
        return focusContext
      }
      paintKey(key, undefined, undefined, { slot: focusSlot, part })
      if (key.sections.some(section => focus.sections.has(section))) strokeSelection(self, focusContext, key, scene)
    }
  }

  const nativeSprites = [...panelOverlaySprites, ...sprites]
  const overlaySprites = nativeSprites.filter(sprite => sprite.overlay && self.hintCanvas)
  for (const sprite of nativeSprites) if (!sprite.overlay || !self.hintCanvas) drawSprite(context, sprite)
  self.drawnScene = scene
  scheduleNativeFrame(self, scene)

  const popupKey = self.active && sceneKeys.get(self.active.key.section)
  const holdPopup = self.active?.direction === "hold" && popupKey?.holdPopup
  if (holdPopup && self.active) self.active.hintCellWidth = holdPopup.cellWidth
  const popup = holdPopup && self.active
    ? holdPopup.layers(self.active.hintIndex ?? holdPopup.selected)
    : undefined
  const shouldDrawHint = Boolean(popup?.length || paintedHint)
  let hintContext = context
  if (self.hintCanvas && (shouldDrawHint || self.hintVisible || overlaySprites.length || self.nativeOverlayVisible)) {
    const overlayBounds = self.hintCanvas.getBoundingClientRect()
    const previewBounds = self.canvas.getBoundingClientRect()
    const scale = globalThis.devicePixelRatio || 1
    setCanvasSize(
      self.hintCanvas,
      Math.max(1, Math.round(overlayBounds.width * scale)),
      Math.max(1, Math.round(overlayBounds.height * scale)),
    )
    const overlayContext = self.hintCanvas.getContext("2d")
    if (overlayContext) {
      overlayContext.setTransform(scale, 0, 0, scale, 0, 0)
      overlayContext.clearRect(0, 0, overlayBounds.width, overlayBounds.height)
      overlayContext.translate(previewBounds.left - overlayBounds.left, previewBounds.top - overlayBounds.top)
      overlayContext.scale(previewBounds.width / self.panelWidth, previewBounds.height / self.surfaceHeight)
      overlayContext.imageSmoothingEnabled = true
      overlayContext.imageSmoothingQuality = "high"
      hintContext = overlayContext
    }
  }

  self.nativeOverlayVisible = overlaySprites.length > 0
  for (const sprite of overlaySprites) drawSprite(hintContext, sprite)

  if (popup?.length) {
    self.hintVisible = true
    for (const layer of popup) drawSceneLayer(hintContext, layer)
  } else if (paintedHint && self.active) {
    self.hintVisible = true
    if (hint?.bar) self.active.hintCellWidth = paintedHint.cellWidth
    paintedHint.paint(hintContext)
  } else {
    self.hintVisible = false
  }

  const particleVisualByStyle = new Map(
    particleStyleIDs.map((styleID, index) => [styleID, particleVisuals[index]]),
  )
  const particleImageScale = anim ? anim.legacyParticleImageScale(android) : 1
  for (const frame of allParticleFrames) {
    const visual = particleVisualByStyle.get(frame.styleID)
    if (!visual?.image || !visual.source || frame.scale <= 0 || frame.opacity <= 0) continue
    const [sx, sy, width, height] = visual.source
    const drawWidth = width * frame.scale * particleImageScale
    const drawHeight = height * frame.scale * particleImageScale
    context.save()
    context.globalAlpha *= frame.opacity
    context.translate(frame.x, frame.y)
    context.rotate(frame.rotation * Math.PI / 180)
    context.drawImage(visual.image, sx, sy, width, height, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight)
    context.restore()
  }

  for (const seq of overlaySequences) {
    drawFittedSequence(seq.visual, seq.key.rect)
  }

  paintToolbar?.(context)
  for (const sprite of self.openingSprites ?? []) drawSprite(context, sprite)
  if (focusContext && focusSlot === 1) paintToolbar?.(focusContext)
  const hasPanel = scene ? scene.panelUnderlay || sceneBackground.length : panel?.image || panel?.borderColor || panel?.color && !isTransparentColor(panel.color)
  if (layered && self.planes) {
    if (self.planes.sourceType === "toolbar") {
      self.planes.paintToolbar(context => paintToolbarForeground(context, keys))
    } else {
      self.planes.paint(layered, hasPanel || drafts?.has("") ? paintPanel : undefined,
        (key, part) => paintKey(key, context, part), paintToolbar, scene)
    }
  }

  if (self.marquee?.rect) {
    const { x, y, width, height } = self.marquee.rect
    context.save()
    context.strokeStyle = context.fillStyle = getComputedStyle(self.canvas).getPropertyValue("--selection").trim()
    context.globalAlpha = 0.15
    context.fillRect(x, y, width, height)
    context.globalAlpha = 1
    context.strokeRect(x, y, width, height)
    context.restore()
  }
  paintDragGuides(self, context, visible)
  drawGuides(self, visible)
  self.lastDrawnID = drawID
  if (self.foregroundCount !== foregroundCount) {
    self.foregroundCount = foregroundCount
    self.onForegroundCountChange?.()
  }
}

function beginCanvas(self: Preview, canvas = self.canvas): CanvasRenderingContext2D | undefined {
  if (canvas !== self.canvas) setCanvasSize(canvas, self.canvas.width, self.canvas.height)
  const context = canvas.getContext("2d")
  if (!context) return
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.setTransform(canvas.width / self.panelWidth, 0, 0, canvas.height / self.surfaceHeight, 0, 0)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = "high"
  return context
}

function strokeSelection(self: Preview, context: CanvasRenderingContext2D, key: PreviewItem, scene?: NativeScene): void {
  if (previewSelectionVisible(self.mode, !self.joinedSelection && self.itemSelected(key))) {
    drawKeySelection(self, context, key, scene)
  }
}

function drawGuides(self: Preview, keys: readonly PreviewItem[]): void {
  if (!self.guides) {
    self.guidesOverlay?.toggleAttribute("hidden", true)
    return
  }
  const overlay = self.guidesOverlay ?? document.createElementNS("http://www.w3.org/2000/svg", "svg")
  if (!self.guidesOverlay) {
    overlay.classList.add("preview-guides")
    overlay.setAttribute("aria-hidden", "true")
    self.canvas.insertAdjacentElement("afterend", overlay)
    self.guidesOverlay = overlay
  }
  overlay.toggleAttribute("hidden", false)
  const viewBox = `0 0 ${self.panelWidth} ${self.surfaceHeight}`
  if (overlay.getAttribute("viewBox") !== viewBox) {
    overlay.setAttribute("viewBox", viewBox)
    overlay.style.setProperty("--preview-guide-font-size", `${15 * self.panelWidth / DEFAULT_PANEL_WIDTH}px`)
  }
  // Reuse the SVG slots across canvas frames, including drag and selection changes.
  while (overlay.childElementCount > keys.length) overlay.lastElementChild!.remove()
  keys.forEach((key, index) => {
    let group = overlay.children[index]
    if (!group) {
      group = document.createElementNS("http://www.w3.org/2000/svg", "g")
      group.append(document.createElementNS("http://www.w3.org/2000/svg", "rect"), document.createElementNS("http://www.w3.org/2000/svg", "text"))
      overlay.append(group)
    }
    const rect = group.firstElementChild!, text = group.lastElementChild!
    group.classList.toggle("selected", !self.joinedSelection && self.itemSelected(key))
    const bounds = self.mode === "edit" ? self.editRect(key) : key.rect
    guideCoordinate(rect, "x", bounds.x)
    guideCoordinate(rect, "y", bounds.y)
    guideCoordinate(rect, "width", bounds.width)
    guideCoordinate(rect, "height", bounds.height)
    guideCoordinate(text, "x", bounds.x + 4)
    guideCoordinate(text, "y", bounds.y + 4)
    if (text.textContent !== key.section) text.textContent = key.section
  })
}

function guideCoordinate(node: Element, name: string, value: number): void {
  const coordinate = String(value)
  if (node.getAttribute(name) !== coordinate) node.setAttribute(name, coordinate)
}
