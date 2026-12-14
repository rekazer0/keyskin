import { type StyleTextVisual, type TextVisual, type Visual, type VisualResolver } from "./atlas.ts"
import { IniDocument } from "./ini.ts"
import { DEFAULT_PANEL_HEIGHT, DEFAULT_PANEL_WIDTH } from "./keyboard.ts"
import { snapPointToRects, type createDragSnap, type DragGuide } from "./layout.ts"
import type { BdaAnimation } from "./bda.ts"
import { type PreviewItem, type Rect, previewItems, visiblePreviewItems, previewSurfaceHeight, effectivePreviewHitItem, previewHitItem } from "./preview-items.ts"
import { type LegacyAnimation } from "./preview-animation.ts"
import { type LegacyHint } from "./preview-hints.ts"
import { constrainedCanvasSize, setCanvasSize, resolvePreviewToolbar } from "./preview-draw.ts"
import type { PreviewLayer, PreviewPlanes } from "./preview-planes.ts"
import { paintPreview } from "./preview-paint.ts"
import type { NativeScene } from "./native-scene.ts"
import type { PreviewClip } from "./animation-preview-model.ts"
import { playAnimation, restartLegacyPanelAnimation, stopKeyClips, syncLegacyPanelAnimation } from "./preview-playback.ts"
import { pointerDown, pointerMove, pointerUp } from "./preview-pointer.ts"
export type LayerMultiSelect = "all" | { box: Rect; additive: boolean } | { section: string; range?: boolean; keep?: boolean; single?: boolean }
export type PreviewEvent = {
  section: string
  direction: "center" | "hold" | "up" | "down" | "left" | "right"
  code: string
  holdSymbols?: string
}

export class Preview {
  readonly canvas: HTMLCanvasElement
  backingScale = () => devicePixelRatio || 1
  readonly onEvent: (event: PreviewEvent) => void
  readonly onSelect: (sections: string[], background?: boolean) => void
  readonly onMove: (sections: string[], deltaX: number, deltaY: number) => void
  readonly canMoveKeys: () => boolean
  readonly toolbarSlots: boolean
  readonly hintCanvas?: HTMLCanvasElement
  planes?: PreviewPlanes
  document?: IniDocument
  private defaults?: IniDocument
  offsets?: IniDocument
  resolver?: VisualResolver
  private documentIdentity?: unknown
  /** Palm and Sogou skins paint a scene read from their own files instead of resolving styles. */
  scene?: (state: number | undefined) => Promise<NativeScene | undefined>
  private readonly scenes = new Map<number | undefined, Promise<NativeScene | undefined>>()
  /** Palm documents list their keys themselves, per keyboard state and composition. */
  private nativeItems?: (state: number | undefined, persistentOnly: boolean) => PreviewItem[]
  // Resolver lookups are asynchronous and can involve stylesheet/tile parsing
  // and image decoding. Keep the resolved values for the lifetime of a
  // resolver; drag frames then only redraw geometry instead of repeating the
  // expensive lookups for every key.
  private readonly visualCache = new Map<string, Promise<Visual | undefined>>()
  private readonly resourceCache = new Map<string, Promise<Visual | undefined>>()
  private toolbarImagesCache?: Promise<Visual[]>
  panelStyle = ""
  panelWidth = DEFAULT_PANEL_WIDTH
  panelHeight = DEFAULT_PANEL_HEIGHT
  panelTopInset = 0
  private surfaceKeys?: PreviewItem[]
  private surfaceHeightValue = DEFAULT_PANEL_HEIGHT
  theme: "light" | "dark" = "light"
  transparent = false
  keys: PreviewItem[] = []
  mode: "edit" | "preview" = "edit"
  crosshair = false
  pointerInteractionLocked = false
  pressPreview = false
  /** 动效设计 / 粒子设计：点按键只在画布上播放它的动画，不选中、不切换文件。 */
  animationView = false
  /** 动效设计 / 粒子设计的编辑模式里点画布改了选中的按键（和普通画布一样多选，点空白处清空）。 */
  onAnimationKeys: (sections: string[]) => void = () => {}
  private renderDeferred = false
  marquee?: { pointerId: number; start: { x: number; y: number }; clientX: number; clientY: number; rect?: Rect; key?: PreviewItem; move?: boolean }
  editDrag?: {
    pointerId: number
    startX: number
    startY: number
    original: Map<string, Rect>
    snap: ReturnType<typeof createDragSnap>
    guides: DragGuide[]
  }
  editTouch?: {
    pointerId: number
    pointerType: string
    key?: PreviewItem
    clientX: number
    clientY: number
    startedAt: number
    longPress: boolean
    longPressTimer?: number
  }
  active?: {
    pointerId: number
    key: PreviewItem
    startX: number
    startY: number
    startedAt: number
    clearOnHold: boolean
    holdTriggered: boolean
    direction: "center" | "up" | "down" | "left" | "right" | "hold"
    holdTimer?: number
    hintIndex?: number
    hintCellWidth?: number
  }
  joinedSelection = false
  selected = new Set<string>()
  private pressed?: { section: string; timeout: number }
  mobileMultiSelect = false
  selectionAnchor?: string
  selectionLayer?: PreviewLayer
  onLayerMultiSelect?: (action: LayerMultiSelect) => boolean
  guides = false
  showKeySpacing = false
  guidesOverlay?: SVGSVGElement
  layerFocus?: { layer: PreviewLayer; canvas: HTMLCanvasElement; sections: Set<string> }
  layerDraft?: Map<string, { layer: PreviewLayer; rect: Rect; image: HTMLCanvasElement }>
  layerMoveDraft?: Map<string, { slot: number; dx: number; dy: number; clip?: Rect; transform?: StyleTextVisual["transform"] }>
  layerStretchDraft?: Map<string, { layer: PreviewLayer; inner: NonNullable<Visual["inner"]> }>
  selectionFrames?: Map<string, { overlay: HTMLElement; follow?: (rect: Rect) => void }>
  keyGeometryDraft?: Map<string, Pick<PreviewItem, "rect" | "touchRect">>
  skinState?: number
  private persistentOnly = false
  animation?: BdaAnimation
  animationVisuals: Array<{ key: PreviewItem; visual: Visual; underlay: boolean; layer?: "back" | "fore" | "underlay" | "overlay" }> = []
  get animationVisual(): { key: PreviewItem; visual: Visual; underlay: boolean; layer?: "back" | "fore" | "underlay" | "overlay" } | undefined { return this.animationVisuals[0] }
  openingSprites?: import("./native-motion.ts").SceneSprite[]
  animationTimers: number[] = []
  animationPlayback = 0
  bdaAnimationState?: { key: PreviewItem; startedAt: number }
  bdaAnimationTimer?: number
  legacyAnimation?: LegacyAnimation
  /** 面板的显示动画（SHOW_ANIM）：里面的粒子在面板出现时自动播放。 */
  legacyShowAnimation?: LegacyAnimation
  shortHint?: LegacyHint
  longHint?: LegacyHint
  bdaHints = false
  devicePointWidth?: number // iOS @3x 工具栏图标按此逻辑宽度缩放。
  /** Android nine-slice key borders keep their source size in device pixels. */
  devicePixelWidth?: number
  readonly legacyAnimationStates = new Map<string, { key: PreviewItem; startedAt: number; duration: number; motionDuration: number }>()
  legacyClipResolver?: (file: string) => Uint8Array | undefined
  legacyClipStates: Array<{ key: PreviewItem; frames: import("./native-motion.ts").Frame[]; startedAt: number; delay: number; repeat: number; duration: number; underlay: boolean; replacesBack: boolean }> = []
  legacyClipTimer?: number
  get legacyAnimationState(): { key: PreviewItem; startedAt: number } | undefined {
    return [...this.legacyAnimationStates.values()].at(-1)
  }
  legacyAnimationTimer?: number
  /** 动效 / 粒子设计的播放器把粒子画在 key 上（没有 key 时铺满面板），时间由播放器控制。 */
  playerParticles?: { particles: PreviewClip["particles"]; elapsed: number; key?: PreviewItem; motion?: boolean }
  draftVisual?: { section: string; foreground: boolean; layer: number; visual?: Visual; styleID?: string; pressed: boolean }
  panelAnimationStyle = ""
  legacyPanelAnimationStartedAt = 0
  legacyPanelAnimationTimer?: number
  /** A native scene's running press/release/hold animations (kept across the refresh a press causes) and when panel animations started. */
  nativePress?: { section: string; startedAt: number; seed: number; phase?: "press" | "release" | "hold" }
  nativePresses: Array<{ section: string; startedAt: number; seed: number; duration: number; phase: "press" | "release" | "hold" }> = []
  nativePressHistory: Array<{ section: string; startedAt: number; seed: number }> = []
  nativeShownAt = Date.now()
  /** The scene last painted, which a press animates while the refresh it causes builds the next. */
  drawnScene?: NativeScene
  nativeFrame = 0
  drawID = 0
  lastDrawnID = 0
  foregroundCount = 1
  onForegroundCountChange?: () => void
  private drawQueued = 0
  private fitFrame = 0
  destroyed = false
  private readonly abort = new AbortController()
  private renderPending = false
  private renderInFlight: Promise<void> = Promise.resolve()
  private renderAgain = false
  hintVisible = false
  nativeOverlayVisible = false
  dragDrawFrame = 0
  lastRenderCache?: {
    panel: Visual | undefined
    visuals: Map<string, { back: Visual | undefined; fore: Array<Visual | undefined>; text: TextVisual | undefined; styleTexts: Array<StyleTextVisual | undefined> }>
    toolbarImages: Visual[]
  }
  private readonly resizeObserver: ResizeObserver

  constructor(
    canvas: HTMLCanvasElement,
    onEvent: (event: PreviewEvent) => void,
    onSelect: Preview["onSelect"],
    toolbarSlots = false,
    onMove: (sections: string[], deltaX: number, deltaY: number) => void = () => {},
    hintCanvas?: HTMLCanvasElement,
    canMoveKeys = () => false,
  ) {
    this.canvas = canvas
    this.onEvent = onEvent
    this.onSelect = onSelect
    this.onMove = onMove
    this.canMoveKeys = canMoveKeys
    this.toolbarSlots = toolbarSlots
    this.hintCanvas = hintCanvas
    const signal = this.abort.signal
    canvas.addEventListener("pointerdown", (event) => pointerDown(this, event), { signal })
    canvas.addEventListener("pointermove", (event) => pointerMove(this, event), { signal })
    canvas.addEventListener("pointerup", (event) => pointerUp(this, event), { signal })
    canvas.addEventListener("lostpointercapture", (event) => {
      if (this.marquee?.pointerId === event.pointerId || this.editTouch?.pointerId === event.pointerId || this.editDrag?.pointerId === event.pointerId) this.cancelPointerInteraction()
    }, { signal })
    canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal })
    canvas.addEventListener("pointercancel", () => {
      this.cancelDragDraw()
      if (this.active?.holdTimer !== undefined) window.clearTimeout(this.active.holdTimer)
      this.active = undefined
      this.cancelEditTouch()
      this.cancelEditDrag()
      this.updateCursor()
      void this.draw()
    }, { signal })
    this.resizeObserver = new ResizeObserver(() => {
      this.resize()
      if (this.selected.size || this.planes) this.draw() // Keep selection strokes in CSS pixels without resizing the bitmap.
    })
    this.resizeObserver.observe(canvas)
  }

  whenDrawn(timeoutMs = 8_000): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error("预览已销毁"))
    this.draw()
    // 只等调用之后开始的那次渲染；不等绘制队列清空，持续的动画会一直排绘制，那样每次都要等到超时。
    const target = this.drawID + 1
    const started = Date.now()
    return new Promise((resolve, reject) => {
      const tick = () => {
        if (this.destroyed) { reject(new Error("预览已销毁")); return }
        if (this.lastDrawnID >= target) { resolve(); return }
        if (Date.now() - started > timeoutMs) { reject(new Error("预览绘制超时")); return }
        requestAnimationFrame(tick)
      }
      tick()
    })
  }

  destroy(): void {
    this.destroyed = true
    this.abort.abort()
    this.animationPlayback++
    this.resizeObserver.disconnect()
    this.cancelDragDraw()
    if (this.drawQueued) cancelAnimationFrame(this.drawQueued)
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame)
    this.drawQueued = this.fitFrame = 0
    this.renderPending = false
    this.renderAgain = false
    for (const id of this.animationTimers?.splice(0) ?? []) window.clearTimeout(id)
    if (this.bdaAnimationTimer) window.cancelAnimationFrame(this.bdaAnimationTimer)
    if (this.legacyAnimationTimer) window.cancelAnimationFrame(this.legacyAnimationTimer)
    stopKeyClips(this)
    if (this.legacyPanelAnimationTimer) window.cancelAnimationFrame(this.legacyPanelAnimationTimer)
    window.clearTimeout(this.nativeFrame)
    this.nativeFrame = 0
    this.drawnScene = undefined
    this.nativePress = undefined
    this.nativePresses = []
    this.nativePressHistory = []
    if (this.active?.holdTimer !== undefined) window.clearTimeout(this.active.holdTimer)
    this.clearPress()
    this.cancelEditTouch()
    this.guidesOverlay?.remove()
  }

  setMode(mode: "edit" | "preview"): void {
    if (this.mode === mode) return
    this.cancelDragDraw()
    this.mode = mode
    this.mobileMultiSelect = false
    if (this.active?.holdTimer !== undefined) window.clearTimeout(this.active.holdTimer)
    this.active = undefined
    this.clearPress()
    this.cancelEditTouch()
    this.cancelEditDrag()
    this.updateCursor()
    void this.draw()
  }

  cancelPointerInteraction(): void {
    const hadInteraction = Boolean(this.active || this.editTouch || this.editDrag || this.marquee)
    this.cancelDragDraw()
    if (this.active?.holdTimer !== undefined) window.clearTimeout(this.active.holdTimer)
    this.active = undefined
    this.clearPress()
    this.cancelEditTouch()
    this.cancelEditDrag()
    this.updateCursor()
    if (hadInteraction) void this.draw()
  }
  setPointerInteractionLocked(locked: boolean): void {
    this.pointerInteractionLocked = locked
    if (locked) this.cancelPointerInteraction()
    else if (this.renderDeferred) {
      this.renderDeferred = false
      this.draw()
    }
  }

  /**
   * Edit mode keeps selection and pressing independent: a plain click still
   * selects, but it also flashes the key's highlight style so the editor can
   * see the pressed appearance without leaving edit mode.
   */
  flashPress(key: PreviewItem): void {
    if (this.pressed?.timeout !== undefined) window.clearTimeout(this.pressed.timeout)
    const timeout = window.setTimeout(() => {
      if (this.pressed?.section !== key.section) return
      this.pressed = undefined
      void this.draw()
    }, 180)
    this.pressed = { section: key.section, timeout }
    this.draw()
  }

  private clearPress(): void {
    if (this.pressed?.timeout !== undefined) window.clearTimeout(this.pressed.timeout)
    this.pressed = undefined
  }

  keyPressed(key: PreviewItem): boolean {
    if (!this.pressed) return false
    return this.pressed.section === key.section ||
      key.sections.includes(this.pressed.section)
  }

  setDraftVisual(draft?: Preview["draftVisual"]): void {
    if (!draft && !this.draftVisual) return
    this.draftVisual = draft
    this.lastRenderCache = undefined
    void this.draw()
  }

  setSelected(sections: readonly string[], joined = false): void {
    if (!sections.length) {
      this.mobileMultiSelect = false
      if (!this.selected.size && this.joinedSelection === joined) return
    }
    this.joinedSelection = joined
    this.selected = new Set(sections)
    void this.draw()
  }

  /** Settles once the current canvas update has been painted. */
  async rendered(): Promise<void> {
    for (let step = 0; step < 8 && !this.destroyed && (this.renderPending || this.drawQueued); step++) {
      if (this.renderPending) await this.renderInFlight.catch(() => undefined)
      if (!this.destroyed && this.drawQueued) this.drawSync()
    }
    if (this.renderPending) await this.renderInFlight.catch(() => undefined)
  }

  setResolver(resolver?: VisualResolver): void {
    this.resolver = resolver
    this.visualCache.clear()
    this.resourceCache.clear()
    this.toolbarImagesCache = undefined
    this.lastRenderCache = undefined
    void this.draw()
  }

  setScene(scene?: (state: number | undefined) => Promise<NativeScene | undefined>): void {
    this.scene = scene
    this.scenes.clear()
    if (!scene) {
      this.drawnScene = undefined
      window.clearTimeout(this.nativeFrame)
      this.nativeFrame = 0
    }
    void this.draw()
  }

  /** The scene for the current keyboard state, built once per state. */
  sceneForState(): Promise<NativeScene | undefined> | undefined {
    if (!this.scene || this.destroyed) return
    let scene = this.scenes.get(this.skinState)
    if (!scene) {
      const built = scene = this.scene(this.skinState)
      this.scenes.set(this.skinState, built)
      void built.then(() => {
        this.builtScenes.add(built)
        if (!this.destroyed) void this.draw()
      }, () => {})
    }
    return scene
  }

  /** Scenes whose build has finished, which painting need not wait for. */
  readonly builtScenes = new WeakSet<Promise<NativeScene | undefined>>()

  resolveVisual(styleID: string, highlighted: boolean): Promise<Visual | undefined> {
    const key = `${highlighted ? "1" : "0"}:${styleID}`
    let result = this.visualCache.get(key)
    if (!result) {
      result = this.resolver?.resolve(styleID, highlighted) ?? Promise.resolve(undefined)
      this.visualCache.set(key, result)
    }
    return result
  }

  resolveResource(resourceID: string): Promise<Visual | undefined> {
    let result = this.resourceCache.get(resourceID)
    if (!result) {
      const resource = this.resolver?.resolveResource?.(resourceID)
      result = resource
        ? resource.then((value) => value ?? this.resolveVisual(resourceID, false))
        : this.resolveVisual(resourceID, false)
      this.resourceCache.set(resourceID, result)
    }
    return result
  }

  resolveToolbar(): Promise<Visual[]> {
    return this.toolbarImagesCache ??= this.toolbarSlots && !this.persistentOnly
      ? resolvePreviewToolbar(this) : Promise.resolve([])
  }

  setOffsets(offsets?: IniDocument): void {
    this.offsets = offsets
    this.toolbarImagesCache = undefined
    void this.draw()
  }

  setDefaults(defaults?: IniDocument): void {
    this.defaults = defaults
    this.visualCache.clear()
    this.lastRenderCache = undefined
    this.keys = this.layoutItems()
    this.fitCanvas()
    void this.draw()
  }

  setTheme(theme: "light" | "dark"): void {
    if (theme !== this.theme) this.toolbarImagesCache = undefined
    this.theme = theme
    void this.draw()
  }

  setDevicePointWidth(points: number | undefined): void {
    this.devicePointWidth = points
    void this.draw()
  }

  setTransparent(transparent: boolean): void {
    this.transparent = transparent
    void this.draw()
  }

  setGuides(enabled: boolean): void {
    this.guides = enabled
    this.guidesOverlay?.toggleAttribute("hidden", !enabled)
    void this.draw()
  }

  setSkinState(state?: number): void {
    this.skinState = state
    if (this.nativeItems) this.keys = this.layoutItems()
    void this.draw()
  }

  setPersistentOnly(persistentOnly: boolean): void {
    if (this.persistentOnly === persistentOnly) return
    this.persistentOnly = persistentOnly
    this.visualCache.clear()
    this.toolbarImagesCache = undefined
    this.keys = this.layoutItems()
    void this.draw()
  }

  /** The keys the canvas shows: the native list, else the layout document's. */
  private layoutItems(persistentOnly = this.persistentOnly): PreviewItem[] {
    if (this.nativeItems) return this.nativeItems(this.skinState, persistentOnly)
    return this.document ? previewItems(this.document, this.panelWidth, this.panelHeight, this.defaults, persistentOnly, this.resolver?.androidKeyLayers) : []
  }

  expandSections(sections: readonly string[]): string[] {
    const requested = new Set(sections)
    return visiblePreviewItems(this.keys, this.skinState, Boolean(this.planes)).flatMap((item) =>
      item.sections.some((section) => requested.has(section)) ? item.sections : []
    )
  }

  setAnimation(animation?: BdaAnimation): void {
    stopKeyClips(this)
    this.animation = animation
    this.animationPlayback++
    this.animationVisuals = []
    this.bdaAnimationState = undefined
    for (const id of this.animationTimers?.splice(0) ?? []) window.clearTimeout(id)
    if (this.bdaAnimationTimer) window.cancelAnimationFrame(this.bdaAnimationTimer)
    void this.draw()
  }

  setLegacyAnimation(animation?: LegacyAnimation): void {
    if (this.legacyAnimation !== animation) stopKeyClips(this)
    this.legacyAnimation = animation
    this.legacyAnimationStates.clear()
    if (this.legacyAnimationTimer) window.cancelAnimationFrame(this.legacyAnimationTimer)
    syncLegacyPanelAnimation(this)
    void this.draw()
  }

  setLegacyShowAnimation(animation?: LegacyAnimation): void {
    this.legacyShowAnimation = animation
    syncLegacyPanelAnimation(this)
    void this.draw()
  }

  setLegacyHints(shortHint?: LegacyHint, longHint?: LegacyHint, bda = false): void {
    this.shortHint = shortHint
    this.longHint = longHint
    this.bdaHints = bda
    void this.draw()
  }

  setPlayerParticles(value?: Preview["playerParticles"]): void {
    if (!value && !this.playerParticles) return
    this.playerParticles = value
    void this.draw()
  }

  setPanel(styleID: string, width: number, height: number, animationStyle = ""): void {
    const animationChanged = this.panelAnimationStyle !== animationStyle
    this.panelStyle = styleID
    this.visualCache.clear()
    this.lastRenderCache = undefined
    this.panelAnimationStyle = animationStyle
    if (width !== this.panelWidth || height !== this.panelHeight) this.toolbarImagesCache = undefined
    this.panelWidth = width
    this.panelHeight = height
    this.panelTopInset = 0
    this.keys = this.layoutItems()
    this.fitCanvas()
    syncLegacyPanelAnimation(this, animationChanged)
    void this.draw()
  }

  setPanelTopInset(height: number): void {
    this.panelTopInset = height
    void this.draw()
  }

  /** Lists the canvas keys from the skin's own data instead of the layout document. */
  setNativeItems(items?: (state: number | undefined, persistentOnly: boolean) => PreviewItem[]): void {
    if (!items && !this.nativeItems) return
    this.nativeItems = items
    this.setDocument(this.document, this.documentIdentity)
  }

  setDocument(document?: IniDocument, identity: unknown = document): void {
    if (this.documentIdentity !== identity) {
      this.cancelPointerInteraction()
      this.setAnimation(this.animation)
      this.setLegacyAnimation(this.legacyAnimation)
      this.setLegacyShowAnimation(this.legacyShowAnimation)
      this.nativePress = undefined
      this.nativePresses = []
      this.nativePressHistory = []
      stopKeyClips(this)
      this.drawnScene = undefined
      window.clearTimeout(this.nativeFrame)
      this.nativeFrame = 0
      this.playerParticles = undefined
    }
    this.document = document
    this.toolbarImagesCache = undefined
    this.documentIdentity = identity
    // An edit to the layout is an edit to the skin a scene is built from.
    this.scenes.clear()
    this.visualCache.clear()
    this.lastRenderCache = undefined
    this.keys = this.layoutItems()
    const available = new Set(this.keys.map((key) => key.section))
    this.selected = new Set([...this.selected].filter((section) => available.has(section)))
    this.fitCanvas()
    void this.draw()
  }
  point(event: Pick<MouseEvent, "clientX" | "clientY">): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * this.panelWidth,
      y: ((event.clientY - bounds.top) / bounds.height) * this.surfaceHeight,
    }
  }

  snapThreshold(bounds: Pick<DOMRect, "width" | "height"> = this.canvas.getBoundingClientRect()): { x: number; y: number } {
    return {
      x: bounds.width ? 8 * this.panelWidth / bounds.width : 0,
      y: bounds.height ? 8 * this.surfaceHeight / bounds.height : 0,
    }
  }

  get surfaceHeight(): number {
    if (this.surfaceKeys !== this.keys) {
      this.surfaceKeys = this.keys
      // Measure every layout key, not only the persistent subset, so the canvas
      // keeps the same aspect as the viewport the editor sizes around it.
      this.surfaceHeightValue = previewSurfaceHeight(
        this.persistentOnly ? this.layoutItems(false) : this.keys,
        this.panelHeight,
      )
    }
    return this.surfaceHeightValue
  }

  logicalSize(): { width: number; height: number } {
    return { width: this.panelWidth, height: this.surfaceHeight }
  }

  snapPoint(point: { x: number; y: number }, bounds?: Pick<DOMRect, "width" | "height">): { x: number; y: number } {
    return snapPointToRects(
      point,
      visiblePreviewItems(this.keys, this.skinState)
        .filter((key) => key.editable || this.toolbarSlots)
        .map((key) => key.rect),
      this.snapThreshold(bounds),
    )
  }

  /** The layout document whose TIP sections swap keys per state; native key lists are already swapped. */
  get stateDocument(): IniDocument | undefined {
    return this.nativeItems ? undefined : this.document
  }

  editRect(key: PreviewItem, scene: NativeScene | null = this.drawnScene ?? null): Rect {
    if (!this.toolbarSlots) return key.rect
    const { x, y, width, height } = scene?.keys.find(({ section }) => section === key.section)?.selectionRect ?? key.rect
    const left = Math.max(0, x), top = Math.max(0, y)
    return { x: left, y: top, width: Math.max(0, Math.min(x + width, this.panelWidth) - left),
      height: Math.max(0, Math.min(y + height, this.panelHeight) - top) }
  }

  hit(point: { x: number; y: number }): PreviewItem | undefined {
    if (this.toolbarSlots && this.mode === "edit") {
      const items = this.keys.flatMap((key) => {
        const rect = this.editRect(key)
        return rect.width && rect.height ? [{ ...key, rect }] : []
      })
      const hit = previewHitItem(items, point, this.mode, this.panelWidth, this.panelHeight, this.skinState)
      return hit && this.keys.find((key) => key.section === hit.section)
    }
    return this.stateDocument
      ? effectivePreviewHitItem(
        this.stateDocument,
        this.keys,
        point,
        this.mode,
        this.panelWidth,
        this.panelHeight,
        this.skinState, this.resolver?.androidKeyLayers,
      )
      : previewHitItem(
        this.keys,
        point,
        this.mode,
        this.panelWidth,
        this.panelHeight,
        this.skinState,
      )
  }

  itemSelected(item: PreviewItem): boolean {
    return item.sections.some((section) => this.selected.has(section))
  }

  playAnimation(key: PreviewItem, phase: "press" | "release" | "hold" = "press"): Promise<void> {
    return playAnimation(this, key, phase)
  }

  restartLegacyPanelAnimation(): void {
    restartLegacyPanelAnimation(this)
  }
  private cancelEditDrag(): void {
    this.marquee = undefined
    this.cancelDragDraw()
    if (!this.editDrag) return
    for (const key of this.keys) {
      const original = this.editDrag.original.get(key.section)
      if (original) key.rect = original
    }
    this.editDrag = undefined
  }

  cancelEditTouch(): void {
    if (this.editTouch?.longPressTimer !== undefined) window.clearTimeout(this.editTouch.longPressTimer)
    this.editTouch = undefined
  }

  updateCursor(): void {
    // 编辑模式开着十字光标时，十字线本身就是指针，系统光标隐藏
    this.canvas.style.cursor = this.mode === "preview" ? "pointer" : this.crosshair ? "none" : this.editDrag ? "grabbing" : this.marquee?.move ? "grab" : "default"
  }

  setCrosshair(on: boolean): void {
    this.crosshair = on
    this.updateCursor()
  }

  cancelDragDraw(): void {
    if (!this.dragDrawFrame) return
    window.cancelAnimationFrame(this.dragDrawFrame)
    this.dragDrawFrame = 0
  }

  private fitCanvas(): void {
    const width = Math.ceil(this.panelWidth)
    const height = Math.ceil(this.surfaceHeight)
    const changed = this.canvas.dataset.logicalWidth !== String(width) ||
      this.canvas.dataset.logicalHeight !== String(height)
    this.canvas.dataset.logicalWidth = String(width)
    this.canvas.dataset.logicalHeight = String(height)
    this.canvas.style.aspectRatio = `${width} / ${height}`
    if (changed) {
      const ratio = Math.min(1, this.backingScale())
      const size = constrainedCanvasSize(
        width * ratio,
        height * ratio,
        Number(this.canvas.dataset.maxBackingWidth) || Number.POSITIVE_INFINITY,
        Number(this.canvas.dataset.maxBackingHeight) || Number.POSITIVE_INFINITY,
      )
      this.canvas.width = size.width
      this.canvas.height = size.height
    }
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame)
    this.fitFrame = requestAnimationFrame(() => { this.fitFrame = 0; this.resize() })
  }

  resize(): void {
    if (this.destroyed) return
    const bounds = this.canvas.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const ratio = this.backingScale()
    // Use a stable scale: resizing the bitmap on each zoom tick clears the
    // canvas before it can be repainted.
    const logicalWidth = Number(this.canvas.dataset.logicalWidth)
    const logicalHeight = Number(this.canvas.dataset.logicalHeight)
    const size = constrainedCanvasSize(
      Number.isFinite(logicalWidth) && logicalWidth > 0 ? logicalWidth * ratio : bounds.width * ratio,
      Number.isFinite(logicalHeight) && logicalHeight > 0 ? logicalHeight * ratio : bounds.height * ratio,
      Number(this.canvas.dataset.maxBackingWidth) || Number.POSITIVE_INFINITY,
      Number(this.canvas.dataset.maxBackingHeight) || Number.POSITIVE_INFINITY,
    )
    if (!setCanvasSize(this.canvas, size.width, size.height)) return
    void this.draw()
  }

  draw(): void {
    if (this.destroyed) return
    if (this.renderPending) { this.renderAgain = true; return }
    if (this.drawQueued) return
    // Coalesce updates across event handlers and promise callbacks into one frame.
    this.drawQueued = requestAnimationFrame(() => {
      this.drawQueued = 0
      if (this.destroyed) return
      if (this.renderPending) { this.renderAgain = true; return }
      this.startRender()
    })
  }

  // 同步绘制方法，用于拖拽等需要立即响应的操作
  drawSync(): void {
    if (this.destroyed) return
    if (this.drawQueued) { cancelAnimationFrame(this.drawQueued); this.drawQueued = 0 }
    if (this.renderPending) { this.renderAgain = true; return }
    this.startRender()
  }

  /** 绘制交给 preview-paint.ts；这里只是调度用的接缝（测试会替换它）。 */
  render(): Promise<void> {
    return paintPreview(this)
  }

  private startRender(): void {
    if (this.destroyed) return
    // A full canvas repaint during a canvas pan drops frames; paint once when the pan ends.
    if (this.pointerInteractionLocked) { this.renderDeferred = true; return }
    this.renderPending = true
    this.renderInFlight = this.render().finally(() => {
      this.renderPending = false
      if (this.renderAgain && !this.destroyed) { this.renderAgain = false; this.draw() }
    })
  }
}
