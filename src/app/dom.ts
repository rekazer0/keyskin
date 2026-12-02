// 页面里静态存在的 DOM 元素引用（原 main.ts 顶层常量）。动态生成的元素不要放在这里。


export const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!

export const browserThemeColor = $<HTMLMetaElement>("#browser-theme-color")

export const newButton = $("#new") as HTMLButtonElement

export const newProjectDialog = $("#new-project-dialog") as HTMLDialogElement

export const newProjectForm = $("#new-project-form") as HTMLFormElement


export const openButton = $("#open") as HTMLButtonElement

export const saveButton = $("#save") as HTMLButtonElement

export const mobileShareButton = $("#mobile-share") as HTMLButtonElement

export const adbShareButton = $("#adb-share") as HTMLButtonElement

export const settingsAdbNav = $("#settings-adb-nav") as HTMLButtonElement

export const settingsAdbPanel = $("#settings-panel-adb")

export const adbExecutable = $("#adb-executable") as HTMLInputElement

export const adbSerial = $("#adb-serial") as HTMLInputElement

export const adbHost = $("#adb-host") as HTMLInputElement

export const adbPort = $("#adb-port") as HTMLInputElement

export const adbPairPort = $("#adb-pair-port") as HTMLInputElement

export const adbPairCode = $("[data-adb-pair-code]") as HTMLInputElement

export const adbPairButton = $("#adb-pair") as HTMLButtonElement

export const adbPairStatus = $("#adb-pair-status")

export const adbDirectory = $("#adb-directory") as HTMLInputElement

export const adbPackage = $("#adb-package") as HTMLInputElement


export const adbActivity = $("#adb-activity") as HTMLInputElement

export const adbTestButton = $("#adb-test") as HTMLButtonElement

export const adbTestStatus = $("#adb-test-status")

export const undoButton = $("#desktop-undo") as HTMLButtonElement

export const redoButton = $("#desktop-redo") as HTMLButtonElement

export const toolbarMenus = Array.from(document.querySelectorAll<HTMLDetailsElement>(".toolbar-more"))

export const pinnedToolbar = $("#pinned-toolbar")


export const mobileUndoButton = $("#mobile-undo") as HTMLButtonElement

export const mobileRedoButton = $("#mobile-redo") as HTMLButtonElement

export const settingsEntryButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-settings-entry]"))

export const settingsWorkspace = $("#settings-workspace")

export const settingsModelNav = $("#settings-model-nav") as HTMLButtonElement

export const settingsModelSection = $("#settings-model-section")

export const copyQqGroupButton = $("#copy-qq-group") as HTMLButtonElement

export const aboutUpdate = $("#about-update")

export const checkUpdateButton = $("#check-update") as HTMLButtonElement

export const updateStatus = $("#update-status")

export const downloadUpdate = $("#download-update") as HTMLAnchorElement

export const aboutDiagnostics = $("#about-diagnostics")

export const exportLogsButton = $("#export-logs") as HTMLButtonElement

export const exportLogsStatus = $("#export-logs-status")

export const defaultDevice = $("#default-device") as HTMLSelectElement

export const canvasBackground = $("#canvas-background") as HTMLSelectElement

export const appTheme = $("#app-theme") as HTMLSelectElement
export const interfaceTheme = $("#interface-theme") as HTMLSelectElement

export const sourceFontSize = $("#source-font-size") as HTMLInputElement

export const windowMaterial = $("#window-material") as HTMLInputElement

export const windowMaterialOpacitySetting = $("#window-material-opacity-setting")

export const windowMaterialOpacity = $("#window-material-opacity") as HTMLInputElement

export const windowMaterialOpacityValue = $("#window-material-opacity-value") as HTMLOutputElement
export const workspaceNavigationOpacity = $("#workspace-navigation-opacity") as HTMLInputElement
export const workspaceNavigationOpacityValue = $("#workspace-navigation-opacity-value") as HTMLOutputElement
export const workspaceNavigationOpacitySetting = $("#workspace-navigation-opacity-setting")

export const overviewMetaVisible = $("#overview-meta-visible") as HTMLInputElement

export const sourceCompletionEnabled = $("#source-completion-enabled") as HTMLInputElement

export const sourceValueHintsEnabled = $("#source-value-hints-enabled") as HTMLInputElement

export const sourceLineExplanationEnabled = $("#source-line-explanation-enabled") as HTMLInputElement


export const hintPreviewEnabled = $("#hint-preview-enabled") as HTMLInputElement

export const editorCrosshair = $("#editor-crosshair") as HTMLInputElement

export const editorCoordinateSnapSetting = $("#editor-coordinate-snap-setting")

export const editorCoordinateSnap = $("#editor-coordinate-snap") as HTMLInputElement

export const settingsStorageSection = $("#settings-storage-section")

export const sourceDirectoryEnabled = $("#source-directory-enabled") as HTMLInputElement

export const sourceDirectory = $("#source-directory") as HTMLInputElement

export const chooseSourceDirectory = $("#choose-source-directory") as HTMLButtonElement

export const resetSourceDirectory = $("#reset-source-directory") as HTMLButtonElement

export const sourceDirectoryStatus = $("#source-directory-status")

export const mobileDocumentStatus = $("#mobile-document-status")
export const mobileProjectToggle = $("#mobile-project-toggle") as HTMLButtonElement
export const mobileProjectDialog = $("#mobile-project-dialog") as HTMLDialogElement
export const mobileFilesClose = $("#mobile-files-close") as HTMLButtonElement
export const workspacePane = $("main > .workspace")
export const mobileAppMore = $("#mobile-app-more") as HTMLDetailsElement
export const mobileMoreActions = Array.from(mobileAppMore.querySelectorAll<HTMLButtonElement>("[data-mobile-action]"))
export const mobileModeLabel = $("#mobile-mode-label")
export const mobileExportOpen = $("#mobile-export-open") as HTMLButtonElement
export const shareDialog = $("#share-dialog") as HTMLDialogElement
export const shareTitle = $("#share-title")
export const shareDocumentName = $("#share-document-name")
export const shareDocumentStatus = $("#share-document-status")
export const shareDocumentFormat = $("#share-document-format")
export const shareAdbAction = $("#share-adb-action")
export const shareTargetLabel = $("#share-target-label")
export const shareExport = $("#share-export") as HTMLButtonElement
export const shareExportPsd = $<HTMLButtonElement>("#share-export-psd")
export const shareDesignHint = $("#share-design-hint")
export const shareExportName = $("#share-export-name")
export const shareResourceCheck = $("#share-resource-check")
export const shareOperation = $("#share-operation")
export const mobileExportFormats = Array.from(shareDialog.querySelectorAll<HTMLInputElement>('input[name="mobile-export-format"]'))


export const sourceColorPicker = $("#source-color-picker") as HTMLInputElement

export const sourceEditor = $("#source-editor")

export const sourceToolbar = $(".source-toolbar")

export const sourceFindToggle = $("#source-find-toggle") as HTMLButtonElement

export const sourceSearch = $("#source-search") as HTMLInputElement

export const sourceSearchCount = $("#source-search-count")

export const sourceSearchPrevious = $("#source-search-previous") as HTMLButtonElement

export const sourceSearchNext = $("#source-search-next") as HTMLButtonElement

export const sourceReplaceToggle = $("#source-replace-toggle") as HTMLButtonElement

export const sourceReplaceRow = $(".source-replace-row")

export const sourceReplacement = $("#source-replacement") as HTMLInputElement

export const sourceReplace = $("#source-replace") as HTMLButtonElement

export const sourceReplaceAll = $("#source-replace-all") as HTMLButtonElement

export const canvasWrap = $(".canvas-wrap")

export const previewCanvas = $("#preview") as HTMLCanvasElement

export const previewPanelViewport = $("#panel-viewport")


export const sidebarPane = $("#project-sidebar")

export const inspectorPane = $("section.source")

export const sourceHeading = $(".source-heading")

export const mobileInspectorSelection = $("#mobile-inspector-selection")

export const mobileKeyPreview = $("#mobile-key-preview") as HTMLButtonElement
export const mobileKeyCanvas = $("#mobile-key-canvas") as HTMLCanvasElement
export const mobileKeySize = $("#mobile-key-size")

export const asset = $("#asset")

export const assetImage = $("#asset-image") as HTMLImageElement

export const replaceAssetButton = $("#replace-asset") as HTMLButtonElement

export const assetBackButton = $("#asset-back") as HTMLButtonElement

export const files = $("#files")

export const sourceFileToolbar = $("#source-file-toolbar")

export const sourceFileSearchToggle = $("#source-file-search-toggle") as HTMLButtonElement

export const sourceFileSearch = $("#source-file-search") as HTMLInputElement

export const sourceMultiselect = $("#source-multiselect") as HTMLButtonElement
export const sourceFileMore = $("#source-file-more") as HTMLButtonElement
export const sourceUploadReplace = $("#source-upload-replace") as HTMLButtonElement
export const sourceReplaceInput = $("#source-replace-input") as HTMLInputElement

export const sourceUploadButton = $("#source-upload") as HTMLButtonElement

export const sourceDownloadButton = $("#source-download") as HTMLButtonElement

export const sourceCopyButton = $("#source-copy") as HTMLButtonElement

export const sourcePasteButton = $("#source-paste") as HTMLButtonElement

export const sourceMoveButton = $("#source-move") as HTMLButtonElement

export const sourceRenameButton = $("#source-rename") as HTMLButtonElement

export const sourceDeleteButton = $("#source-delete") as HTMLButtonElement

export const sourceUploadInput = $("#source-upload-input") as HTMLInputElement

export const sidebarViewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-sidebar-view]"))

export const workspaceNavigation = $("#workspace-navigation")
export const workspaceExport = $("#workspace-export") as HTMLButtonElement
export const workspaceToolsDialog = $("#workspace-tools-dialog") as HTMLDialogElement
export const workspaceToolsContext = $("#workspace-tools-context")

export const documentName = $("#document-name")

export const sidebarProjectName = $("#sidebar-project-name")

export const sourceName = $("#source-name")

export const dirty = $("#dirty")

export const eventLog = $("#event-log")

export const fileOperationDialog = $("#file-operation-dialog") as HTMLDialogElement

export const fileOperationTitle = $("#file-operation-title")

export const fileOperationIcon = $("#file-operation-icon")

export const fileOperationDetail = $("#file-operation-detail")

export const fileOperationProgress = $("#file-operation-progress") as HTMLProgressElement

export const fileOperationPercent = $("#file-operation-percent")

export const fileOperationLog = $<HTMLDetailsElement>("#file-operation-log")
export const fileOperationLogLines = $("#file-operation-log-lines")
export const fileOperationLogExport = $<HTMLButtonElement>("#file-operation-log-export")
export const fileOperationLogStatus = $("#file-operation-log-status")
export const fileOperationResult = $("#file-operation-result")

export const fileOperationClose = $("#file-operation-close") as HTMLButtonElement
export const fileOperationCancel = $("#file-operation-cancel") as HTMLButtonElement

export const panelStatus = $("#panel-status")

export const previewCoordinates = $("#preview-coordinates")

export const previewCoordinateX = $("#preview-coordinate-x")

export const previewCoordinateY = $("#preview-coordinate-y")

export const previewZoomOut = $("#preview-zoom-out") as HTMLButtonElement

export const previewZoomFit = $("#preview-zoom-fit") as HTMLButtonElement

export const previewZoomIn = $("#preview-zoom-in") as HTMLButtonElement
export const layoutOverview = $("#layout-overview")
export const layoutOverviewGrid = $("#layout-overview-grid")
export const previewModes = $<HTMLDetailsElement>("#preview-modes")
export const previewModeTrigger = $<HTMLElement>("#preview-mode-trigger")
export const layoutOverviewToggle = $("#layout-overview-toggle") as HTMLButtonElement

export const panelScaleButton = $("#panel-scale") as HTMLButtonElement
export const layoutConversionButton = $("#layout-conversion") as HTMLButtonElement

export const adaptIos26Button = $("#adapt-ios26") as HTMLButtonElement




export const panelScaleDialog = $("#panel-scale-dialog") as HTMLDialogElement

export const panelScaleForm = $("#panel-scale-form") as HTMLFormElement

export const panelCopySource = $("#panel-copy-source") as HTMLInputElement

export const panelCopySourceOptions = $("#panel-copy-source-options") as HTMLDataListElement

export const panelCopyTarget = $("#panel-copy-target") as HTMLInputElement

export const panelCopyTargetOptions = $("#panel-copy-target-options") as HTMLDataListElement

export const panelScaleEnabled = $("#panel-scale-enabled") as HTMLInputElement

export const panelScaleOptions = $("#panel-scale-options")

export const panelSourceWidth = $("#panel-source-width") as HTMLInputElement

export const panelSourceHeight = $("#panel-source-height") as HTMLInputElement

export const panelTargetWidth = $("#panel-target-width") as HTMLInputElement

export const panelTargetHeight = $("#panel-target-height") as HTMLInputElement

export const panelScaleSummary = $("#panel-scale-summary")

export const quickInspector = $("#quick-inspector")
export const inspectorSourceToggle = $<HTMLButtonElement>("#inspector-source-toggle")
export const animationObjectHeading = $("#animation-object-heading")

export const mobileInspectorGroups = $("#mobile-inspector-groups")

export const selectedKeyName = $("#selected-key")

export const selectedKeyPreview = $("#selected-key-preview")

export const selectedKeyContext = $("#selected-key-context")

export const keyFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-key-field]"))

export const primaryCssFields = $("#primary-css-fields")

export const fontImportInput = $("#font-import-input") as HTMLInputElement

export const skinFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-skin-field]"))

export const keyboardFieldsGroup = $(".keyboard-fields")

export const toolbarFieldsGroup = $(".toolbar-fields")

export const textStyleGroup = $(".text-style-fields")

export const textStyleTargetSwitch = $("#text-style-targets")

export const textStyleRows = $("#text-style-rows")

export const textStyleNote = $("#text-style-note")

export const toolbarFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-toolbar-field]"))

export const skinFieldsGroup = $(".skin-fields")

export const documentFieldsGroup = $(".document-fields")

export const documentFields = $("#document-fields")

export const bdaConfigFieldsGroup = $(".bda-config-fields")

export const bdaConfigFields = $("#bda-config-fields")

export const bdaSelectedStyleHeading = $("#bda-selected-style-heading")

export const bdaInspectorStateButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-bda-inspector-state]"))

export const keyOnlyGroups = Array.from(document.querySelectorAll<HTMLElement>(".key-only"))

export const keyGestureFieldsGroup = $(".key-gesture-fields")

export const ssfGestureNote = $("#ssf-gesture-note")

export const keyLayoutFieldsGroup = $(".key-layout-fields")

export const keyTypographyFieldsGroup = $(".key-typography-fields")

export const gapFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-gap-field]"))

export const canvasMultiToolbar = $("#canvas-multi-toolbar") as HTMLElement

export const canvasMultiCount = $("#canvas-multi-count") as HTMLElement

export const keyModeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-key-mode]"))

export const keyActionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-key-action]"))
/** 手机「更多」菜单里的对象操作：只把点击转给同一个按钮，可用状态仍由 keyActionButtons 决定。 */
export const keyActionMenuItems = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-key-action-ref]"))


export const inspectorTabs = $(".inspector-tabs")


export const aiDesignPanel = $("#ai-design-panel")

export const aiDesignStatus = $("#ai-design-status")

export const aiDesignChat = $("#ai-design-chat")

export const aiDesignSend = $("#ai-design-send") as HTMLButtonElement

export const aiDesignModel = $("#ai-design-model") as HTMLSelectElement

export const aiDesignThinking = $("#ai-design-thinking") as HTMLSelectElement

export const aiDesignIntensity = $("#ai-design-intensity") as HTMLSelectElement

export const aiDesignScope = $("#ai-design-scope") as HTMLButtonElement

export const aiContextKey = $("#ai-context-key")

export const aiContextPreview = $("#ai-context-preview")

export const aiDraftPanel = $("#ai-draft-panel") as HTMLElement

export const aiDraftSummary = $("#ai-draft-summary") as HTMLElement

export const aiDraftFiles = $("#ai-draft-files") as HTMLElement

export const aiDraftApply = $("#ai-draft-apply") as HTMLButtonElement

export const aiDraftCancel = $("#ai-draft-cancel") as HTMLButtonElement

export const aiSessions = $("#ai-sessions") as HTMLElement
export const aiSessionsClose = $("#ai-sessions-close") as HTMLButtonElement
export const aiSessionCreate = $("#ai-session-create") as HTMLButtonElement
export const aiSessionList = $("#ai-session-list") as HTMLElement

export const aiNewSession = $("#ai-new-session") as HTMLButtonElement

export const aiModelSettings = $(".ai-design-settings") as HTMLButtonElement

export const browserOpen = $("#browser-open") as HTMLInputElement

export const skinPreviewOpen = $("#skin-preview-open") as HTMLInputElement
export const imageOpen = $("#image-open") as HTMLInputElement

export const theme = $("#theme") as HTMLSelectElement

export const orientation = $("#orientation") as HTMLSelectElement & { value: "port" | "land" }

export const layout = $("#layout") as HTMLSelectElement
export const previewLayoutControl = $("#preview-layout-control")
export const previewLayout = $<HTMLSelectElement>("#preview-layout")

export const mode = $("#mode") as HTMLSelectElement

export const device = $("#device") as HTMLSelectElement

export const deviceControlIcon = $("#device-control .device-control-icon")
export const deviceControl = $("#device-control")

export const toggleGuides = $("#toggle-guides") as HTMLButtonElement

export const previewExploded = $("#preview-exploded")
export const previewLayerPress = $("#preview-layer-press") as HTMLButtonElement
export const mobilePreviewGuides = $("#mobile-preview-guides") as HTMLButtonElement
export const mobilePreviewOrientation = $("#mobile-preview-orientation") as HTMLButtonElement
export const mobilePreviewTheme = $("#mobile-preview-theme") as HTMLButtonElement
export const mobilePreviewDevice = $("#mobile-preview-device") as HTMLButtonElement
export const mobilePreviewState = $("#mobile-preview-state") as HTMLButtonElement

export const skinStateControl = $("#skin-state-control")

export const skinState = $("#skin-state") as HTMLSelectElement

export const skinStateValue = $(".skin-state-value")

export const deviceShell = $("#device-shell")

export const workspaceImageFigure = $("#workspace-image-figure")

export const workspaceImage = $("#workspace-image") as HTMLImageElement

export const atlasCanvas = $("#atlas-canvas") as HTMLCanvasElement

export const workspaceImageError = $("#workspace-image-error")

export const resourceInspector = $("#resource-inspector")

export const resourceListView = $("#resource-list-view")

export const resourceListTitle = $("#resource-list-title")

export const resourceDetail = $("#resource-detail")

export const imageResourceDetail = $("#image-resource-detail")

export const styleResourceDetail = $("#style-resource-detail")

export const styleDetailPreviews = $("#style-detail-previews")

export const styleDetailFields = $("#style-detail-fields")

export const styleDetailNormal = $("#style-detail-normal") as HTMLCanvasElement

export const styleDetailHighlighted = $("#style-detail-highlighted") as HTMLCanvasElement

export const styleDetailImageButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-style-image-property]"))

export const resourceBackButton = $("#resource-back") as HTMLButtonElement

export const resourceName = $("#resource-name")

export const resourceMeta = $("#resource-meta")

export const resourceSourceToggle = $("#resource-source-toggle") as HTMLButtonElement

export const resourceCount = $("#resource-count")

export const resourceSearch = $("#resource-search") as HTMLInputElement
export const resourceUsage = $<HTMLSelectElement>("#resource-usage-filter")

export const resourceCategory = $("#resource-category") as HTMLSelectElement

export const resourceTheme = $("#resource-theme")
export const resourcePageTabs = $("#resource-page-tabs")
export const resourceGallery = $("#resource-gallery")

export const resourceUploadButton = $("#resource-upload") as HTMLButtonElement
export const resourceSelectionActions = $("#resource-selection-actions")
export const imageResourcePreview = $("#image-resource-preview")
export const imageResourcePreviewFrame = $("#image-resource-preview-frame")
export const imageResourcePreviewNote = $("#image-resource-preview-note")
export const soundResourceDetail = $("#sound-resource-detail")

export const resourceDownloadButton = $("#resource-download") as HTMLButtonElement

export const resourceMoreButton = $("#resource-more") as HTMLButtonElement

export const resourceRenameButton = $("#resource-rename") as HTMLButtonElement

export const resourceDeleteButton = $("#resource-delete") as HTMLButtonElement

export const resourceUploadInput = $("#resource-upload-input") as HTMLInputElement

export const replaceLayoutImageButton = $("#replace-layout-image") as HTMLButtonElement

export const layoutImageDialog = $("#layout-image-dialog") as HTMLDialogElement

export const layoutImageForm = $("#layout-image-form") as HTMLFormElement

export const layoutImageFile = $("#layout-image-file") as HTMLButtonElement
export const mobileLayoutImageTarget = $("#mobile-layout-image-target") as HTMLSelectElement
export const mobileLayoutImageConfig = $("#mobile-layout-image-config") as HTMLSelectElement
export const mobilePanelScaleMode = $("#mobile-panel-scale-mode") as HTMLSelectElement
export const mobilePanelResolution = $("#mobile-panel-resolution") as HTMLOutputElement
export const mobilePanelResolutionField = $("#mobile-panel-resolution-field") as HTMLLabelElement

export const layoutImagePreview = $("#layout-image-preview") as HTMLImageElement

export const layoutImageFileLabel = $("#layout-image-file-label") as HTMLElement

export const layoutImageSize = $("#layout-image-size") as HTMLElement

export const layoutImageLayout = $("#layout-image-layout") as HTMLElement

export const layoutImageScope = $("#layout-image-scope") as HTMLElement

export const layoutImageError = $("#layout-image-error") as HTMLElement

export const layoutImageApply = $("#layout-image-apply") as HTMLButtonElement

export const layoutImageTargetInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="layout-image-target"]'))

export const layoutImageOpen = $("#layout-image-open") as HTMLInputElement

export const layoutImageConfigFieldset = $("#layout-image-config") as HTMLFieldSetElement


export const layoutImageConfigButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-layout-image-config]"))

export const inspectorResizeHandle = $("#inspector-resize-handle") as HTMLDivElement

export const tileInspector = $("#tile-inspector")

export const tileTitle = $("#tile-title")

export const bdaTileUsage = $("#bda-tile-usage") as HTMLSelectElement

export const tileInnerTitle = $("#tile-inner-title")

export const tileSourceFieldsGroup = $("#tile-source-fields")

export const tilePreviewWrap = $("#tile-preview-wrap")

export const tilePreview = $("#tile-preview") as HTMLCanvasElement

export const newTileButton = $("#new-tile") as HTMLButtonElement

export const duplicateTileButton = $("#duplicate-tile") as HTMLButtonElement

export const deleteTileButton = $("#delete-tile") as HTMLButtonElement

export const moveTileButton = $("#move-tile") as HTMLButtonElement

export const tileModeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tile-mode]"))

export const tileSourceFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-tile-source]"))

export const tileInnerFields = Array.from(document.querySelectorAll<HTMLInputElement>("[data-tile-inner]"))

export const keyTextLayerSwitch = $("#key-text-layers")

export const simulatedOutput = $("#simulated-output") as HTMLTextAreaElement

export const clearSimulationButton = $("#clear-simulation") as HTMLButtonElement

export const toolbarStrip = $("#toolbar-strip") as HTMLDivElement

export const candidateArea = $("#candidate-area")

export const candidateBackgroundCanvas = $("#candidate-background") as HTMLCanvasElement

export const toolbarCanvas = $("#toolbar-preview") as HTMLCanvasElement

export const candidateComposition = $("#candidate-composition")

export const candidateInput = $("#candidate-input")

export const candidateInputBox = $("#candidate-input-box")

export const candidateInputBackgroundCanvas = $("#candidate-input-background") as HTMLCanvasElement

export const candidateInputText = $("#candidate-input-text")

export const candidateWords = $("#candidate-words")

export const modeChoiceButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-mode-choice]"))

export const mobileChoiceButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-mobile-choice]"))

export const pickerDialog = $("#picker-dialog") as HTMLDialogElement

export const pickerFrame = $("#picker-frame") as HTMLIFrameElement

// 源码里的样式引用借用一个隐藏输入框接入属性检查器的样式库，选择结果写回源码。
export const sourceStyleProxy = document.createElement("input")

// 只渲染真正滚进视野的卡片：9 张十几 MB 的皮肤不该在启动时全部读一遍。
export const welcomeScroller = document.querySelector<HTMLElement>(".welcome-main")

export const mobileInspectorResize = $("#mobile-inspector-resize") as HTMLButtonElement
export const mobileSkinThemeLabel = $("#mobile-skin-theme-label")
