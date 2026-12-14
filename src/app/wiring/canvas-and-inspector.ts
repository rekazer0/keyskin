import { installClientLogging } from "../../client-log.ts"
import { isIOSWeb, scrollbarIdleTimers, source, schedulePointerCoordinates, syncMobileShareLabel, syncUndoButtons, mobileLayoutQuery, mobilePortraitQuery, preview, toolbarPreview, keyboardFields } from "../canvas-interaction"
import { installNumberInputWheel } from "../../number-input-wheel.ts"
import { wheelZoomFactor } from "../../wheel-zoom.ts"
import { isMixedKeyGeometry, keyEventElement, nudgeMixedKeyGeometry, selectParentObject } from "../key-editing"
import { closeLayoutOverview, dismissLayoutOverview, fitLayoutOverview, fitLiveKeyboard, openLayoutOverview, panLayoutOverview, stepLayout, zoomLayoutOverview } from "../layout-overview-entry"
import { renderSourceValueThumbnail, updateSourceFindVisibility, syncInspectorSourceToggle, toggleInspectorSource, updateSourceHighlight } from "../source-panel"
import { settingsWorkspace, sidebarProjectName, documentName, canvasWrap, deviceShell, toolbarStrip, previewCanvas, toolbarCanvas, editorCrosshair, previewCoordinates, previewCoordinateX, previewCoordinateY, mobileUndoButton, undoButton, mobileRedoButton, redoButton, quickInspector, mobileInspectorGroups, files, previewLayout, previewLayoutControl, previewZoomOut, previewZoomFit, previewZoomIn, layoutOverview, previewModeTrigger, previewModes, toolbarMenus, candidateArea, candidateInputText, styleDetailImageButtons, workspaceImage, sourceStyleProxy, toolbarFields, keyFields, mode } from "../dom"
import { appState } from "../state"
import { hydrateIcons } from "../../icons"
import { bindListboxKeys, hydrateShortcuts } from "../../dom-element"
import { bindNavigationKeys } from "../navigation-keys"
import { layoutOverviewGrid } from "../dom"
import { syncSinglePageInspectorGroup, setMobilePane, setMobileInspectorGroup, syncMobileInspectorGroups, syncMobileKeyPreview } from "../mobile-layout"
import { fitCandidateInputBar, scrollSelectedSource } from "../config-context"
import { measureCanvasWrapInnerSize, scheduleFitCanvasPreview, applyPreviewZoom, resetPreviewViewport, setPreviewPanLocked, finishPreviewPan, schedulePreviewPan, schedulePreviewGesture } from "../preview-render"
import { isEditing } from "../edit-history"
import { showImagePreviewError, showLoadedWorkspaceImage } from "../file-operations"
import { chooseStyleImageSlice } from "../resource-entry"
import { replacedSourceStyle } from "../../source-value-ranges.ts"
import { decorateStyleReferenceInput } from "../style-references"
import { bindAnimationInspectorShell } from "../animation-shell"
import { bindFieldServices } from "../property-rows"
import { pickAnimationKeys } from "../animation-entry"
import { populateKeyInspector, renameDocumentTitle } from "../key-inspector"
import { syncKeyGeometryLayout } from "../key-geometry"
import { initDisclosureReveal, initSegmentSlide } from "../../motion"
import { exitMobileInspectorFullscreen, wireMobileInspector } from "../mobile-inspector"
import { previewLayoutRows, selectLayoutFile, syncPreviewLayoutSelection } from "../sidebar-layouts"
import { animationObjectHeading } from "../dom"

/** 启动环境、全局指针、画布预览、检查器与缩放。只在启动时由 main.ts 按顺序调用一次。 */
import { wireCanvasLayers } from "../canvas-layers-entry"
import { wirePreviewModes } from "../exploded-preview-entry"
import { selectFile } from "../navigation"
import { canConfigureOpeningAnimation, OPENING_ANIMATION, playOpeningAnimation, stopOpeningAnimation } from "../opening-animation-entry"

export function wireCanvasAndInspector(): void {
  const closeLayers = wirePreviewModes()
  canvasWrap.addEventListener("preview-document-reset", closeLayers)
  canvasWrap.addEventListener("preview-document-reset", stopOpeningAnimation)
  wireCanvasLayers()
  bindFieldServices({
    editing: isEditing,
    decorateStyle: decorateStyleReferenceInput,
    // iPad 原生弹窗关闭后可能仍保留焦点，不能依赖 blur。
    colorPickerCommitsOnBlur: () => isIOSWeb() && /iPhone|iPod/i.test(navigator.userAgent),
  })
  bindAnimationInspectorShell({
    heading: animationObjectHeading,
    format: () => appState.archive?.format,
    editingStyle: () => appState.animationStyleEditing && appState.archive?.format !== "bda",
    showingSource: () => appState.inspectorTab === "source",
    syncSourceToggle: syncInspectorSourceToggle,
    toggleSource: () => toggleInspectorSource(populateKeyInspector),
    revealSource: () => { updateSourceHighlight(); scrollSelectedSource() },
  })
  installClientLogging(document.querySelector<HTMLElement>("#about-update")?.dataset.currentVersion ?? "unknown")
  initSegmentSlide()
  initDisclosureReveal(files)
  const playOpening = () => {
    dismissLayoutOverview()
    closeLayers()
    exitMobileInspectorFullscreen()
    if (deviceShell.hidden && appState.layoutPath) selectFile(appState.layoutPath, appState.sidebarView)
    void playOpeningAnimation()
  }
  const openOpening = () => {
    if (!isEditing() || !canConfigureOpeningAnimation()) return playOpening()
    dismissLayoutOverview()
    closeLayers()
    stopOpeningAnimation()
    source.commit()
    appState.animationDesignMode = "all"
    appState.selectedKeySections = []
    appState.inspectorTab = "properties"
    selectFile(appState.layoutPath, "overview")
    setMobilePane("inspector")
    const group = quickInspector.querySelector("[data-opening-settings]")?.closest<HTMLElement>(".mobile-inspector-managed")
    if (group?.dataset.mobileInspectorGroup) setMobileInspectorGroup(group.dataset.mobileInspectorGroup)
  }
  mode.addEventListener("change", syncPreviewLayoutSelection)
  files.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-opening-animation]")) openOpening()
  })
  quickInspector.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-opening-preview]")) playOpening()
  })
  // 原生下拉在点按时也可能匹配 :focus-visible。
  previewLayoutControl.addEventListener("pointerdown", () => { previewLayout.dataset.pointerFocus = "" })
  const clearPreviewPointerFocus = () => { delete previewLayout.dataset.pointerFocus }
  previewLayout.addEventListener("keydown", clearPreviewPointerFocus)
  previewLayout.addEventListener("blur", clearPreviewPointerFocus)
  previewLayout.addEventListener("change", () => {
    const path = previewLayout.value
    if (path === OPENING_ANIMATION) {
      syncPreviewLayoutSelection()
      openOpening()
      return
    }
    stopOpeningAnimation()
    dismissLayoutOverview()
    if (previewLayoutRows().some(row => row.dataset.path === path)) {
      selectLayoutFile(path)
      previewLayout.focus()
    } else if (path) selectFile(path)
    syncPreviewLayoutSelection()
  })
  preview.onAnimationKeys = pickAnimationKeys
  installNumberInputWheel(document, { isMixed: isMixedKeyGeometry, moveMixed: nudgeMixedKeyGeometry })
  document.addEventListener("scroll", (event) => {
    if (!(event.target instanceof HTMLElement)) return
    const target = event.target
    if (target.dataset.ignoreScrollActive === "true") return
    target.classList.add("scrollbar-active")
    window.clearTimeout(scrollbarIdleTimers.get(target))
    scrollbarIdleTimers.set(target, window.setTimeout(() => {
      target.classList.remove("scrollbar-active")
    }, 1000))
  }, true)
  window.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType !== "mouse") return
    for (const target of event.composedPath()) {
      if (!(target instanceof HTMLElement)) continue
      // 绝大多数祖先不可滚动，先用廉价判断跳过，避免每次点击对整条路径取计算样式。
      if (target.scrollHeight <= target.clientHeight && target.scrollWidth <= target.clientWidth) continue
      const style = getComputedStyle(target)
      if (style.getPropertyValue("scrollbar-width") === "none") continue
      const size = Number.parseFloat(style.getPropertyValue("--scrollbar-size"))
      const rect = target.getBoundingClientRect()
      const vertical = target.scrollHeight > target.clientHeight
        && /auto|scroll|overlay/.test(style.overflowY)
        && event.clientX >= rect.right - size
        && event.clientY < rect.top + target.clientTop + target.clientHeight
      const horizontal = target.scrollWidth > target.clientWidth
        && /auto|scroll|overlay/.test(style.overflowX)
        && event.clientY >= rect.bottom - size
        && event.clientX < rect.left + target.clientLeft + target.clientWidth
      if (!vertical && !horizontal) continue

      const clientSize = vertical ? target.clientHeight : target.clientWidth
      const scrollSize = vertical ? target.scrollHeight : target.scrollWidth
      const scrollPosition = vertical ? target.scrollTop : target.scrollLeft
      const pointer = vertical ? event.clientY - rect.top - target.clientTop : event.clientX - rect.left - target.clientLeft
      const thumbSize = Math.max(24, clientSize * clientSize / scrollSize)
      const thumbStart = scrollPosition / (scrollSize - clientSize) * (clientSize - thumbSize)
      if (pointer >= thumbStart && pointer <= thumbStart + thumbSize) return

      const position = (pointer - thumbSize / 2) / (clientSize - thumbSize) * (scrollSize - clientSize)
      if (vertical) target.scrollTop = position
      else target.scrollLeft = position
      event.preventDefault()
      event.stopPropagation()
      return
    }
  }, true)
  source.setValuePreviewRenderer(renderSourceValueThumbnail)
  if (sidebarProjectName) {
    const syncSidebarProjectName = () => { sidebarProjectName.textContent = documentName?.textContent?.trim() || "未打开皮肤" }
    syncSidebarProjectName()
    new MutationObserver(syncSidebarProjectName).observe(documentName, { childList: true, characterData: true, subtree: true })
  }
  canvasWrap.addEventListener("pointermove", (event) => {
    if (appState.previewPanStart || deviceShell.hidden || preview.planes) return
    const onToolbar = toolbarStrip.contains(event.target as Node)
    schedulePointerCoordinates(event, onToolbar ? toolbarStrip : previewCanvas, onToolbar ? toolbarCanvas : previewCanvas)
  })
  document.addEventListener("pointermove", (event) => {
    if (appState.previewPanStart) return
    const target = event.target as Node
    if (
      event.pointerType === "mouse" &&
      !canvasWrap.contains(target) &&
      !toolbarStrip.contains(target)
    ) {
      appState.pendingPointerCoordinates = undefined
      if (editorCrosshair.checked) previewCoordinates.hidden = true
      else {
        previewCoordinateX.textContent = "—"
        previewCoordinateY.textContent = "—"
      }
    }
  })
  syncMobileShareLabel()
  hydrateIcons()
  hydrateShortcuts()
  new MutationObserver(syncUndoButtons).observe(undoButton.parentElement!, { subtree: true, attributes: true, attributeFilter: ["disabled"] })
  syncUndoButtons()
  for (const [button, target] of [[mobileUndoButton, undoButton], [mobileRedoButton, redoButton]] as const) {
    button.addEventListener("click", () => {
      if (!target.disabled) target.click()
    })
  }
  quickInspector.addEventListener("scroll", syncSinglePageInspectorGroup, { passive: true })
  // 分组可随焦点定位；跳到其他文件的入口只在明确激活时打开。
  bindNavigationKeys(mobileInspectorGroups, "button", {
    horizontal: true,
    selectOnMove: button => button.hasAttribute("data-mobile-inspector-group"),
  })
  wireMobileInspector()
  setMobilePane("canvas")
  syncMobileKeyPreview()
  mobilePortraitQuery.addEventListener("change", () => {
    const pane = document.documentElement.dataset.mobilePane
    setMobilePane(pane === "inspector" || pane === "layout" ? pane : "canvas")
    syncKeyGeometryLayout()
    syncMobileInspectorGroups()
    syncMobileKeyPreview()
    updateSourceFindVisibility()
  })
  new ResizeObserver(() => {
    appState.canvasWrapInnerSize = measureCanvasWrapInnerSize()
    scheduleFitCanvasPreview()
  }).observe(canvasWrap)
  // Initial layout and device changes can size the candidate area without changing the empty text.
  const inputBarObserver = new ResizeObserver(() => fitCandidateInputBar())
  inputBarObserver.observe(candidateInputText)
  inputBarObserver.observe(candidateArea)
  previewZoomOut.addEventListener("click", () => {
    if (appState.layoutOverview) zoomLayoutOverview(1 / 1.2)
    else applyPreviewZoom(appState.previewZoom - 0.1)
  })
  previewZoomFit.addEventListener("click", () => {
    if (appState.layoutOverview) return fitLayoutOverview()
    resetPreviewViewport(true)
  })
  function toggleCanvasLock() {
    if (appState.layoutOverview) return
    setPreviewPanLocked(!appState.previewPanLocked)
  }
  previewZoomFit.addEventListener("dblclick", toggleCanvasLock)
  previewZoomIn.addEventListener("click", () => {
    if (appState.layoutOverview) zoomLayoutOverview(1.2)
    else applyPreviewZoom(appState.previewZoom + 0.1)
  })
  // 画布放进当前格子后，它的尺寸（布局、面板高度、窗口）一变就重新对齐。
  new ResizeObserver(() => { if (appState.layoutOverview) fitLiveKeyboard() }).observe(deviceShell)
  // 全局预览盖在画布上：滚轮缩放、拖动平移都只作用于网格；当前格子里的画布照常接收点击。
  layoutOverview.addEventListener("wheel", (event) => {
    event.preventDefault()
    event.stopPropagation()
    zoomLayoutOverview(wheelZoomFactor(event), { x: event.clientX, y: event.clientY }, true)
  }, { passive: false })
  layoutOverview.addEventListener("pointerdown", (event) => {
    if (deviceShell.contains(event.target as Node)) return
    event.stopPropagation()
    const state = appState.layoutOverview
    if (!state || event.button !== 0) return
    state.pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: state.x, panY: state.y, moved: false }
  })
  layoutOverview.addEventListener("pointermove", (event) => {
    if (deviceShell.contains(event.target as Node)) return
    event.stopPropagation()
    const pan = appState.layoutOverview?.pan
    if (!pan || pan.pointerId !== event.pointerId) return
    const dx = event.clientX - pan.x
    const dy = event.clientY - pan.y
    if (!pan.moved && Math.hypot(dx, dy) < 3) return
    if (!pan.moved) layoutOverview.setPointerCapture(event.pointerId)
    pan.moved = true
    panLayoutOverview(pan.panX + dx, pan.panY + dy)
  })
  const endOverviewPan = () => {
    // 拖动结束后的 click 先于这里的清理检查 moved，留一帧再清掉。
    const state = appState.layoutOverview
    requestAnimationFrame(() => { if (state) state.pan = undefined })
  }
  layoutOverview.addEventListener("pointerup", endOverviewPan)
  layoutOverview.addEventListener("pointercancel", endOverviewPan)
  layoutOverview.addEventListener("click", (event) => { if (!deviceShell.contains(event.target as Node)) event.stopPropagation() })
  bindListboxKeys(layoutOverviewGrid, (option) => {
    const state = appState.layoutOverview
    if (state) stepLayout(Array.from(layoutOverviewGrid.children).indexOf(option) - state.index, 0)
  }, () => {
    const state = appState.layoutOverview
    if (state) return {
      length: layoutOverviewGrid.childElementCount, current: state.index, columns: state.columns,
      at: (index) => layoutOverviewGrid.children[index] as HTMLElement | undefined,
    }
  })
  const canSpacePan = () => isEditing() && !appState.layoutOverview && !deviceShell.hidden &&
    !canvasWrap.classList.contains("empty") && canvasWrap.offsetParent !== null
  const clearSpacePan = () => canvasWrap.classList.remove("preview-space-pan")
  const showKeySpacing = (show: boolean) => {
    if (preview.showKeySpacing === show) return
    preview.showKeySpacing = show
    preview.draw()
  }
  window.addEventListener("keyup", (event) => {
    if (event.code === "Space") clearSpacePan()
    if (!event.ctrlKey && !event.metaKey) showKeySpacing(false)
  }, { capture: true })
  mode.addEventListener("change", clearSpacePan)
  // ⌘/Ctrl + 方向键切换布局；全局预览里方向键切换当前格子，空格进入该布局，进入后 Esc 回到全局预览。
  // 捕获阶段处理，不让按键移动选中的按键。
  window.addEventListener("keydown", (event) => {
    const step = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
    if (event.defaultPrevented || !settingsWorkspace.hidden || event.isComposing || document.querySelector("dialog[open]")) return
    const target = keyEventElement(event.target)
    if (event.key === "Escape" && exitMobileInspectorFullscreen()) {
      event.preventDefault()
      return
    }
    if (target?.closest("#ai-sessions")) return
    if (target === previewModeTrigger && !event.ctrlKey && !event.metaKey &&
        ["ArrowDown", "ArrowUp", "Home", "End", " ", "Enter"].includes(event.key)) return
    const typing = Boolean(target?.closest("input, textarea, select, [contenteditable], .cm-editor"))
    if ((event.key === "Control" || event.key === "Meta") && !typing && !previewModes.open && canSpacePan()) showKeySpacing(true)
    if (previewModes.open) {
      if (event.key !== "Escape") return
      previewModes.open = false
      previewModeTrigger.focus()
    } else if (event.key === "Escape" && preview.editDrag) {
      preview.cancelPointerInteraction()
    } else if (appState.layoutOverview) {
      if (typing) return
      if (target === layoutOverviewGrid && step) return
      if (event.key === " " && target?.matches(":focus-visible") && target.closest(".preview-toolbar button")) return
      if (event.key === " " || event.key === "Escape" ||
        event.key === "Enter" && target && layoutOverview.contains(target)) void closeLayoutOverview()
      else if (step) stepLayout(...step)
      else return
    } else if (event.key === "Escape" && preview.planes && !typing && !toolbarMenus.some(menu => menu.open)) {
      closeLayers()
      previewModeTrigger.focus()
    } else if (
      event.key === "Escape" && appState.layoutOverviewReturn && !typing && !appState.selectedKeySections.length &&
      !appState.selectedToolbarSections.length && !toolbarMenus.some((menu) => menu.open) && previewModeTrigger.offsetParent !== null
    ) {
      void openLayoutOverview()
    } else if (event.key === "Escape" && target === previewCanvas && !appState.selectedKeySections.length &&
      !toolbarMenus.some(menu => menu.open)) {
      const control = previewModeTrigger.offsetParent === null
        ? document.querySelector<HTMLButtonElement>(".mobile-preview-return") : previewModeTrigger
      if (!control?.offsetParent) return
      control.focus({ preventScroll: true })
    } else if (step && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !typing &&
      appState.archive && !appState.resourceConfigActive && !canvasWrap.classList.contains("empty") &&
      canvasWrap.offsetParent !== null && getComputedStyle(canvasWrap).visibility === "visible") {
      stepLayout(...step)
    } else if (
      event.code === "Space" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
      !typing && !target?.closest(".ui-exploded-preview-label, .ui-exploded-preview-key") &&
      (!target?.matches(":focus-visible") || canvasWrap.matches(":hover")) &&
      !toolbarMenus.some((menu) => menu.open) && canSpacePan()
    ) {
      canvasWrap.classList.add("preview-space-pan")
    } else return
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true })
  const hasGestureCanvas = () => !appState.layoutOverview && !deviceShell.hidden && !canvasWrap.classList.contains("empty")
  // 手机没有滚轮。双指缩放始终可用，锁定只挡住滚轮和鼠标平移。
  const mobilePinch = () => mobileLayoutQuery.matches
  const touches = new Map<number, { x: number; y: number }>()
  let gestureScale: number | undefined
  canvasWrap.addEventListener("wheel", (event) => {
    if (event.defaultPrevented || !hasGestureCanvas()) return
    event.preventDefault()
    if (appState.previewPanLocked || appState.previewPanStart) return
    const mode = event.deltaMode
    if (event.deltaY) {
      if (gestureScale !== undefined && (event.ctrlKey || event.metaKey)) return
      schedulePreviewGesture(wheelZoomFactor(event), { x: event.clientX, y: event.clientY })
    } else if (event.deltaX) {
      const unit = mode === WheelEvent.DOM_DELTA_PAGE ? canvasWrap.clientWidth : mode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      schedulePreviewGesture(1, { x: 0, y: 0 }, { x: -event.deltaX * unit, y: 0 })
    }
  }, { passive: false })
  // WebKit supplies a cumulative scale for trackpad pinch instead of Ctrl+wheel.
  canvasWrap.addEventListener("gesturestart", (event) => {
    if (!hasGestureCanvas()) return
    event.preventDefault()
    gestureScale = 1
  }, { passive: false })
  canvasWrap.addEventListener("gesturechange", (event) => {
    if (gestureScale === undefined) return
    event.preventDefault()
    if (!hasGestureCanvas() || appState.previewPanStart || touches.size > 1 || appState.previewPanLocked && !mobilePinch()) return
    const { scale, clientX: x, clientY: y } = event as Event & { scale: number; clientX: number; clientY: number }
    if (scale > 0) {
      schedulePreviewGesture(scale / gestureScale, { x, y }, { x, y }, mobilePinch())
      gestureScale = scale
    }
  }, { passive: false })
  canvasWrap.addEventListener("gestureend", () => { gestureScale = undefined })
  // 触摸屏双指缩放：两指间距决定缩放，中点移动带动平移。捕获阶段避免触发按键拖动。
  let pinching = false
  const pinchPoint = () => {
    const [a, b] = touches.values()
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }
  canvasWrap.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !hasGestureCanvas() || appState.previewPanLocked && !isEditing() && !mobilePinch()) return
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (touches.size !== 2) return
    pinching = true
    if (mobilePinch()) event.preventDefault()
    preview.setPointerInteractionLocked(true)
    toolbarPreview.setPointerInteractionLocked(true)
  }, { capture: true, passive: false })
  canvasWrap.addEventListener("pointermove", (event) => {
    if (!touches.has(event.pointerId)) return
    const before = pinching && touches.size === 2 ? pinchPoint() : undefined
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (!before || appState.previewPanLocked && !mobilePinch()) return
    event.preventDefault()
    const point = pinchPoint()
    schedulePreviewGesture(before.distance && point.distance ? point.distance / before.distance : 1, before, point, mobilePinch())
  }, { capture: true, passive: false })
  const endTouch = (event: PointerEvent) => {
    touches.delete(event.pointerId)
    if (!pinching || touches.size >= 2) return
    pinching = false
    preview.setPointerInteractionLocked(false)
    toolbarPreview.setPointerInteractionLocked(false)
  }
  canvasWrap.addEventListener("pointerup", endTouch, { capture: true })
  canvasWrap.addEventListener("pointercancel", endTouch, { capture: true })
  window.addEventListener("blur", () => {
    clearSpacePan()
    showKeySpacing(false)
    touches.clear()
    pinching = false
    gestureScale = undefined
    finishPreviewPan()
    if (editorCrosshair.checked) previewCoordinates.hidden = true
  })
  const preparePreviewPan = (event: PointerEvent, spacePan = false) => {
    if (event.button !== 0 || event.pointerType === "touch" || deviceShell.hidden || appState.layoutOverview) return
    if (!spacePan && (
      canvasWrap.dataset.explodedPreview === "3d" ||
      preview.marquee?.pointerId === event.pointerId || appState.previewPanLocked
    )) return
    appState.previewPanCandidate = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX: appState.previewPanX,
      panY: appState.previewPanY,
    }
    canvasWrap.classList.add("preview-pan-ready")
    if (spacePan) {
      // Capture before the keyboard starts marquee selection or moves a key.
      event.preventDefault()
      event.stopPropagation()
      appState.canvasWrapClickStart = undefined
      canvasWrap.setPointerCapture(event.pointerId)
    }
  }
  canvasWrap.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && canvasWrap.classList.contains("preview-space-pan") && canSpacePan()) {
      preparePreviewPan(event, true)
    }
  }, { capture: true })
  canvasWrap.addEventListener("pointerdown", (event) => { if (!event.defaultPrevented) preparePreviewPan(event) })
  canvasWrap.addEventListener("pointermove", (event) => {
    if (!appState.previewPanStart && appState.previewPanCandidate?.pointerId === event.pointerId) {
      const dx = event.clientX - appState.previewPanCandidate.x
      const dy = event.clientY - appState.previewPanCandidate.y
      if (Math.hypot(dx, dy) < 3) return
      appState.previewPanStart = appState.previewPanCandidate
      preview.setPointerInteractionLocked(true)
      toolbarPreview.setPointerInteractionLocked(true)
      // Cache layout before the first transform write. Every subsequent frame
      // can derive the transformed canvas bounds from this snapshot and the pan
      // delta, avoiding forced reflow in the crosshair update path.
      appState.previewPanGeometry = {
        target: previewCanvas.getBoundingClientRect(),
        wrap: canvasWrap.getBoundingClientRect(),
        wrapWidth: canvasWrap.clientWidth,
        wrapHeight: canvasWrap.clientHeight,
      }
      if (appState.pointerCoordinatesFrame) cancelAnimationFrame(appState.pointerCoordinatesFrame)
      appState.pointerCoordinatesFrame = 0
      appState.pendingPointerCoordinates = undefined
      canvasWrap.classList.add("preview-panning")
      canvasWrap.setPointerCapture(event.pointerId)
    }
    if (!appState.previewPanStart || appState.previewPanStart.pointerId !== event.pointerId) return
    event.preventDefault()
    schedulePreviewPan(
      appState.previewPanStart.panX + event.clientX - appState.previewPanStart.x,
      appState.previewPanStart.panY + event.clientY - appState.previewPanStart.y,
    )
    const geometry = appState.previewPanGeometry
    if (geometry) {
      const offsetX = event.clientX - appState.previewPanStart.x
      const offsetY = event.clientY - appState.previewPanStart.y
      const target = geometry.target
      schedulePointerCoordinates(event, previewCanvas, previewCanvas, {
        target: new DOMRect(target.left + offsetX, target.top + offsetY, target.width, target.height),
        wrap: geometry.wrap,
        wrapWidth: geometry.wrapWidth,
        wrapHeight: geometry.wrapHeight,
      })
    } else {
      schedulePointerCoordinates(event, previewCanvas, previewCanvas)
    }
  })
  canvasWrap.addEventListener("pointerdown", (event) => { appState.canvasWrapClickStart = { x: event.clientX, y: event.clientY } })
  canvasWrap.addEventListener("click", (event) => {
    const target = event.target as Element
    const start = appState.canvasWrapClickStart
    appState.canvasWrapClickStart = undefined
    if (
      !isEditing() ||
      !start || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 3 ||
      candidateArea.contains(target) ||
      target.closest("canvas, button, input, select, label, [role=button]")
    ) return
    if (appState.previewLayerSelection?.artwork || appState.selectedKeySections.length || appState.selectedToolbarSections.length ||
      appState.selectedCandidate || candidateArea.getAttribute("aria-selected") === "true") selectParentObject()
  })
  canvasWrap.addEventListener("pointerup", finishPreviewPan)
  canvasWrap.addEventListener("pointercancel", finishPreviewPan)
  // Ignore capture lost by child canvases (it bubbles here when the pan takes capture over).
  canvasWrap.addEventListener("lostpointercapture", (event) => { if (event.target === canvasWrap) finishPreviewPan() })
  for (const button of styleDetailImageButtons) {
    button.addEventListener("click", event => chooseStyleImageSlice(button.dataset.styleImageProperty as "NM_IMG" | "HL_IMG", event.metaKey || event.ctrlKey))
  }
  workspaceImage.addEventListener("load", showLoadedWorkspaceImage)
  workspaceImage.addEventListener("error", showImagePreviewError)
  sourceStyleProxy.hidden = true
  document.body.append(sourceStyleProxy)
  sourceStyleProxy.addEventListener("change", () => {
    const target = appState.sourceStyleProxyTarget
    if (!target || source.disabled || source.readOnly) return
    if (source.value.slice(target.from, target.to) !== target.value) return
    const next = replacedSourceStyle(target.value, sourceStyleProxy.value.split(",")[0]?.trim() ?? "")
    if (!next) return
    source.replaceRange(target.from, target.to, next)
    appState.sourceStyleProxyTarget = { ...target, to: target.from + next.length, value: next }
    source.commit()
  })
  for (const input of [...keyboardFields, ...toolbarFields, ...keyFields]) decorateStyleReferenceInput(input)
  documentName.parentElement?.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).id === "document-name") renameDocumentTitle()
  })
  documentName.parentElement?.addEventListener("keydown", (event) => {
    if ((event.target as HTMLElement).id !== "document-name") return
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      renameDocumentTitle()
    }
  })
}
