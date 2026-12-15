import type { PreviewLayerSelection } from "../preview-planes.ts"
import type { Preview } from "../preview.ts"
import type { AiSession } from "./ai-sessions"
import type { StyleLibraryPreview } from "../picker-window"
// 编辑器的全部可变状态（原 main.ts 顶层 let）。各模块通过 appState.x 读写。
import type { SkinArchive } from "../skin.ts"
import type { UnwatchFn } from "@tauri-apps/plugin-fs"
import type { IniDocument } from "../ini.ts"
import type { Change } from "../history.ts"
import type { AtlasDraftSnapshot } from "./atlas-draft"
import type { AiDesignVariants } from "./types"
import type { ModelConfiguration } from "../model-settings.ts"
import type { AiDesignConversation } from "../ai-design.ts"
import type { AiChatController } from "../ai-chat.ts"
import type { TextVisual, Visual } from "../atlas.ts"
import type { InputBarMetrics } from "../candidate-style.ts"
import { DEFAULT_PANEL_WIDTH } from "../keyboard.ts"
import type { TileSlice } from "../tiles.ts"
import type { TilePoint } from "../tiles.ts"
import type { StyleImagePickerTarget } from "./types"
import type { NativeImagePickerPayload } from "./types"
import type { SourceTransfer } from "./types"
import type { BdaAppearanceStyleGroup } from "../bda.ts"
import type { BdaTileUsage } from "./types"
import type { TileRect } from "../tiles.ts"
import type { createAtlasWorkspace } from "../atlas-workspace"
import type { createAnimationWorkspace } from "../animation-workspace"
import type { VisualResolver } from "../atlas.ts"
import type { SourceEditorValueRange } from "../lazy-source-editor.ts"
import type { WindowMaterialKind } from "./types"
import type { JsonObject } from "../json-value.ts"
import type { SsfPackage } from "../ssf/ssf-package.ts"
type CandidateSelection = boolean | "input" | "parts"

export const appState = {
  pinnedToolbar: {
    actions: [] as string[],
    editing: false,
    suppressClick: false,
    gesture: undefined as {
      pointerId: number; x: number; y: number; action: string; source: HTMLElement;
      timer?: number; preview?: HTMLElement;
    } | undefined,
  },
  fileOperationProgressVisible: false,
  simulatedComposition: "",
  lastSimulationLanguage: undefined as "zh" | "en" | undefined,
  archive: undefined as SkinArchive | undefined,
  /** 手机首页「上一个处理的皮肤」卡片当前显示的预览：皮肤换了才重新取图。 */
  mobileHomeSkin: undefined as { archive: SkinArchive; preview?: HTMLCanvasElement | HTMLImageElement } | undefined,
  recentStyles: new WeakMap<SkinArchive, Map<string, string[]>>(),
  bdaBase: undefined as SkinArchive | undefined,
  sogouTemplate: undefined as SkinArchive | undefined,
  sogouTemplateLoading: undefined as Promise<SkinArchive> | undefined,
  bdaTemplate: undefined as SkinArchive | undefined,
  /** Sogou's official skeleton for the open SSF document's resolution and looks; never part of the document. */
  ssfSkeleton: undefined as { archive: SkinArchive; key: string; boards: SkinArchive } | undefined,
  /** The open `.sxi` document's parsed skin.json, for the archive revision it was read at. */
  palmSkin: undefined as { archive: SkinArchive; revision: number; skin: JsonObject } | undefined,
  /** The open SSF document's own files as a package, for the archive revision it was read at. */
  ssfPackage: undefined as { archive: SkinArchive; revision: number; pkg: SsfPackage } | undefined,
  currentPath: "",
  currentTemplatePath: "",
  sourceWorkspacePath: "",
  sourceWorkspacePrefix: "",
  sourceWorkspaceCreation: undefined as Promise<void> | undefined,
  sourceWorkspacePendingArchive: undefined as SkinArchive | undefined,
  stopSourceWatch: undefined as UnwatchFn | undefined,
  sourceAutosaveTimer: undefined as number | undefined,
  sourceWriteInProgress: false,
  sourceSyncQueue: Promise.resolve(),
  sourceWriteSnapshotTimer: undefined as number | undefined,
  sourceWatchTimer: undefined as number | undefined,
  selectedPath: "",
  selectedDocument: undefined as IniDocument | undefined,
  layoutPath: "",
  layoutDocument: undefined as IniDocument | undefined,
  openingAnimation: undefined as { frame: number } | undefined,
  selectedKeySections: [] as string[],
  previewLayerSelection: undefined as { source: Preview } & PreviewLayerSelection | undefined,
  previewLayerPressed: false,
  canvasLayerFiles: undefined as {
    over: (point: { clientX: number; clientY: number; target: EventTarget | null; altKey?: boolean }, path: string, read: () => Promise<Uint8Array>) => void
    drop: (point: { clientX: number; clientY: number; target: EventTarget | null; altKey?: boolean }, name: string, read: () => Promise<Uint8Array>) => boolean
    clear: () => void
  } | undefined,
  layoutImageDrop: undefined as ((name: string, read: () => Promise<Uint8Array>) => void) | undefined,
  selectedToolbarSections: [] as string[],
  selectedCandidate: false as CandidateSelection,
  /** Which text the 文字 group edits for the candidate bar or whole layout (候选字、首选、输入码……). */
  textStyleTarget: "",
  /** Which text layers of the selected BDA keys the 文字 fields edit: the main text or the hints after it. */
  bdaTextLayer: "label" as "label" | "hint",
  unsavedNew: false,
  assetURL: "",
  assetReturnPath: "",
  inspectorTab: "properties" as "properties" | "source" | "ai",
  mobileStandaloneTab: undefined as "source" | "ai" | undefined,
  sourceFindVisible: false,
  sourceSearchIndex: -1,
  sourceInputHighlightTimer: undefined as number | undefined,
  sourceInputRefreshPending: false,
  sourceSearchTimer: undefined as number | undefined,
  sourceImageTarget: undefined as { path: string; fragment: string | string[] } | undefined,
  sourceHistoryHighlight: undefined as readonly [number, number] | undefined,
  undoStack: [] as Change[],
  redoStack: [] as Change[],
  aiDesignConversationTarget: undefined as SkinArchive | undefined,
  aiDesignVariants: undefined as AiDesignVariants | undefined,
  aiDesignBusy: false,
  savedModels: [] as ModelConfiguration[],
  savedImageModel: undefined as ModelConfiguration | undefined,
  // shortcut: sessions stay in memory for this skin, persist them if cross-restart history is needed.
  aiSessions: [] as AiSession[],
  aiSessionId: "",
  aiThinking: undefined as typeof import("../model-thinking.ts") | undefined,
  aiThinkingRequests: new Set<string>(),
  aiThinkingPending: new Set<ModelConfiguration>(),
  aiDesignConversation: [] as AiDesignConversation,
  aiChatController: undefined as AiChatController | undefined,
  aiChatInitialization: undefined as Promise<AiChatController> | undefined,
  fileOperationRunning: false,
  firstCandidateTextVisual: undefined as TextVisual | undefined,
  candidateTextWidth: DEFAULT_PANEL_WIDTH,
  /** The input code bar's metrics and `[INPUT] BACK_STYLE`; its width follows the typed code. */
  candidateInputBar: undefined as { metrics: InputBarMetrics; candidateWidth: number; visual?: Visual } | undefined,
  canvasLogicalSize: undefined as {
  width: number
  height: number
  panelHeight: number
  /** PANEL.SIZE height; panelHeight also covers keys placed below it. */
  layoutPanelHeight: number
  panelVisibleHeight: number
} | undefined,
  pickerPath: "",
  pickerSlices: [] as TileSlice[],
  pickerTarget: undefined as StyleImagePickerTarget | undefined,
  resourcePickerSelect: undefined as ((resourceID: string) => void) | undefined,
  nativeImagePickerPayload: undefined as NativeImagePickerPayload | undefined,
  // 切片窗口下次创建时的起始视图（列表优先用于「样式还没有图片」等入口）。
  pickerRequestedView: "image" as "image" | "list" | "styles",
  // 网页端选择窗口的 iframe 已加载完、可以直接收数据（弹窗关闭时清空）。
  pickerFrameReady: false,
  selectedFileButton: undefined as HTMLElement | undefined,
  sourceTransfer: undefined as SourceTransfer | undefined,
  sourceSearchResults: undefined as string[] | undefined,
  sourceMultiselect: false,
  sourceSearchFolders: undefined as Set<string> | undefined,
  sourceSelectionAnchor: undefined as HTMLElement | undefined,
  sidebarView: "overview" as "overview" | "source",
  guidesVisible: false,
  previewReturnName: "py_9.ini",
  resourceConfigActive: false,
  resourceInspectorMode: "image" as "image" | "style" | "sound",
  animationDesignMode: "all" as "all" | "motion" | "particle",
  animationWorkspaceMode: "motion" as "motion" | "particle",
  /** The animation shown per `path|mode` in the animation inspector (animation-resource.ts). */
  selectedAnimations: {} as Record<string, string>,
  /** 动效 / 粒子设计里按哪个样式（BDA 是按目标）筛动画列表，按 `path|mode` 记住。 */
  animationStyle: {} as Record<string, string>,
  animationStyleEditing: false,
  /** 动效 / 粒子设计里编辑模式下在画布上选中的按键（section）；列表只留它们播放的动画。 */
  animationKeys: [] as string[],
  /** 列表只看 animationKeys 播放的动画；切到「全部」可以挑一个应用到它们。 */
  animationKeyOnly: true,
  selectedStyleID: "",
  selectedSoundID: "",
  selectedBdaStyleGroup: "imageStyles" as BdaAppearanceStyleGroup,
  styleReturnPath: "",
  styleReturnSelection: [] as string[],
  styleReturnCandidate: false as CandidateSelection,
  styleReturnScrollTop: 0,
  styleReturnInspectorGroup: "",
  bdaSliceReturn: undefined as { path: string; styleID: string; styleReturnPath: string; styleReturnCandidate: CandidateSelection } | undefined,
  selectedResourcePath: "",
  tilePath: "",
  tileDocument: undefined as IniDocument | undefined,
  atlasGuidesVisible: true,
  atlasEdits: undefined as Map<string, Exclude<Change, { kind: "batch" }>> | undefined,
  atlasHistory: { undo: [] as AtlasDraftSnapshot[], redo: [] as AtlasDraftSnapshot[] },
  expandedAtlasImage: undefined as { bytes: Uint8Array; canvas: HTMLCanvasElement } | undefined,
  atlasFeedback: "",
  slices: [] as TileSlice[],
  bdaTileUsages: [] as BdaTileUsage[],
  selectedTileIndex: undefined as number | undefined,
  selectedTileGroup: [] as number[],
  tileSelectionAnchor: undefined as number | undefined,
  drawingTile: false,
  tileDragStart: undefined as TilePoint | undefined,
  tileDraft: undefined as TileRect | undefined,
  tileMode: "select" as "select" | "move",
  movingTiles: [] as TileSlice[],
  tileTransform: undefined as { pointerId: number; start: TilePoint; slices: TileSlice[]; corner?: number } | undefined,
  atlasStyleEdit: undefined as { restore(): void; allStyles?(): void; save(selected?: number): boolean; saveAs?(): string | undefined } | undefined,
  ssfAtlasEdit: undefined as {
    label: string
    imagePath: string
    initialStretch?: [number, number, number, number]
    canStretch: boolean
    commitStretch(slice: TileSlice | undefined): boolean
  } | undefined,
  ssfAtlasSlice: undefined as TileSlice | undefined,
  atlasWorkspace: undefined as ReturnType<typeof createAtlasWorkspace> | undefined,
  animationWorkspace: undefined as ReturnType<typeof createAnimationWorkspace> | undefined,
  copiedTile: undefined as TileSlice | undefined,
  pendingPointerCoordinates: undefined as {
  event: Pick<PointerEvent, "clientX" | "clientY" | "pointerType">
  target: HTMLElement
  canvas: HTMLCanvasElement
  geometry?: { target: DOMRect; wrap: DOMRect; wrapWidth: number; wrapHeight: number }
} | undefined,
  pointerCoordinatesFrame: 0,
  pointerOverlayGeometry: undefined as { left: number; top: number; width: number; height: number } | undefined,
  // Rebuilding the inspector costs 10–30ms in WebKit; run it after the canvas has
  // painted the new selection so a key click shows up on the very next frame.
  selectionInspectorSyncPending: false,
  activeKeyboardGeometry: undefined as {
  panelWidth: number
  panelHeight: number
  candidateHeight: number
  candidateInputHeight: number
} | undefined,
  keySoundAudio: undefined as HTMLAudioElement | undefined,
  keySoundURL: "",
  keySoundPath: "",
  keySoundContext: undefined as AudioContext | undefined,
  keySoundSource: undefined as AudioBufferSourceNode | undefined,
  keySoundFinished: undefined as (() => void) | undefined,
  /**
  * 分类轨当前分组。属性面板每次重绘都会重建分区元素，DOM 上的高亮无法跨重绘留住，
  * 所以记住一个稳定的分组标识：文档分区用分区代码，其余分组用分组标签。
  */
  inspectorGroupKey: "",
  singlePageInspectorContext: "",
  mobileInspectorContext: "",
  mobilePickerPreviewRequest: 0,
  mobilePickerBitmap: undefined as ImageBitmap | undefined,
  cachedVisualResolver: undefined as { key: readonly unknown[]; resolver: VisualResolver } | undefined,
  cachedSkinStates: undefined as { key: readonly unknown[]; byLayout: Map<string, number[]> } | undefined,
  // 切换布局时在点击处理中途读取尺寸会强制整页重排；改由 ResizeObserver 回调（布局已就绪）缓存。
  // canvas-wrap 的 padding 只随媒体查询变化，而媒体查询变化必然伴随尺寸变化，缓存不会过期。
  canvasWrapInnerSize: undefined as { width: number; height: number } | undefined,
  fitCanvasDebounce: undefined as ReturnType<typeof setTimeout> | undefined,
  canvasFitFrozen: false,
  previewFit: true,
  previewZoom: 1,
  /** 全局预览：网格的缩放与平移、当前格子（放着真正的画布）、打开前的模式与画布位置。 */
  layoutOverview: undefined as {
    index: number
    path: string
    columns: number
    /** 网格 transform 的倍率；显示倍率是 zoom × scale。 */
    zoom: number
    /** 网格排版的倍率（--_scale），停手后跟随显示倍率，transform 因此只缩小不放大。 */
    scale: number
    x: number
    y: number
    /** 截图原生分辨率对应的显示倍率，再放大会变糊。 */
    maxZoom: number
    /** 用户缩放或拖动过网格，截图全部到位后不再自动适配。 */
    touched: boolean
    /** 正在逐个切换布局截图：检查器暂不重建。 */
    capturing: boolean
    /** 手势结束前（时间戳）暂停截图，拖动和缩放优先。 */
    idleAt: number
    settleTimer?: ReturnType<typeof setTimeout>
    closing: boolean
    pan?: { pointerId: number; x: number; y: number; panX: number; panY: number; moved: boolean }
    mode: string
    previewPan: { x: number; y: number }
    /** #device-shell 在画布里原来的下一个兄弟节点，进入布局时放回原处。 */
    home: Node | null
    /** 当前格子里包着 #device-shell 的缩放层。 */
    live: HTMLElement
  } | undefined,
  /** 从全局预览进入了某个布局：Esc 回到全局预览。 */
  layoutOverviewReturn: false,
  /** 全局预览截图，皮肤修订号与外观等没变时下次打开直接复用。 */
  layoutOverviewCache: undefined as { archive: SkinArchive; key: string; revision: number; snapshots: Map<string, HTMLCanvasElement> } | undefined,
  previewPanLocked: true,
  previewPanX: 0,
  previewPanY: 0,
  previewPanStart: undefined as { pointerId: number; x: number; y: number; panX: number; panY: number } | undefined,
  previewPanCandidate: undefined as { pointerId: number; x: number; y: number; panX: number; panY: number } | undefined,
  pendingPreviewPan: undefined as { x: number; y: number } | undefined,
  pendingPreviewGesture: undefined as { zoom: number; x: number; y: number; ignoreLock?: boolean } | undefined,
  previewPanGeometry: undefined as { target: DOMRect; wrap: DOMRect; wrapWidth: number; wrapHeight: number } | undefined,
  // 点击画布外的空白区域（棋盘格背景）同样取消选中，回到面板配置；拖动平移不算点击。
  canvasWrapClickStart: undefined as { x: number; y: number } | undefined,
  currentFileOperation: "",
  atlasDrawFrame: 0,
  sourceColorPickerTarget: undefined as SourceEditorValueRange | undefined,
  sourceStyleProxyTarget: undefined as SourceEditorValueRange | undefined,
  stylePickerTarget: undefined as HTMLInputElement | undefined,
  styleLibraryHighlighted: false,
  styleLibraryInitialImages: false,
  styleLibrarySession: undefined as { session: string; preview(id: string): Promise<StyleLibraryPreview | undefined>; image(key: string): string | undefined } | undefined,
  styleLibrarySelected: undefined as { styleID?: string; imagePath?: string } | undefined,
  styleUsageFilter: "all",
  resourceStyleType: "all",
  resourceImageFolder: "",
  resourceUsageFilter: "all",
  resourceCatalog: "",
  selectedResourceCatalogItem: "",
  resourcePageStatistics: undefined as { archive: SkinArchive; key: string; unused: number; types: Record<string, number> } | undefined,
  // Thumbnails redraw a frame later so they don't share a task with the inspector rebuild.
  stylePreviewsPending: false,
  pickerSelectedIndex: undefined as number | undefined,
  recentPage: 0,
  recentSelection: undefined as Set<string> | undefined,
  recentDeleting: false,
  recentPageSize: 9,
  recentPreviewRunning: false,
  // 使用教程进行中时的停止函数
  stopOnboarding: undefined as (() => void) | undefined,
  // 持久缩略图缓存：重启后不必再读整包解 demo 图。按路径存，条目随最近记录裁剪。
  recentThumbDb: undefined as Promise<IDBDatabase> | undefined,
  windowMaterialKind: "glass" as WindowMaterialKind,
  windowDragPointerDown: false,
  windowDragMaterialDisabled: false,
  windowDragMaterialTransition: undefined as Promise<unknown> | undefined,
  // 投放区：拖入 PNG 与点击选择等价；同时拦掉浏览器直接打开文件的默认行为。
  // Resource image actions
  selectedResourceGalleryPath: "",
  selectedResourceGalleryPaths: [] as string[],
  resourceSelectionAnchor: "",
}
