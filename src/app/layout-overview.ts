import { zoomedPan } from "../wheel-zoom.ts"
import { appState } from "./state"
import { canvasWrap, candidateArea, candidateInput, deviceShell, editorCrosshair, layoutOverview, layoutOverviewGrid, layoutOverviewToggle, mode, orientation, previewCanvas, previewZoomIn, previewZoomOut, theme } from "./dom"
import { currentDeviceValue, preview, previewRegions, toolbarPreview } from "./canvas-interaction"
import { applyPreviewZoom, keyboardInputRowShown, keyboardSnapshot, setPreviewPan } from "./preview-render"
import { selectChoice } from "./mobile-layout"
import { previewLayoutRows, selectLayoutFile } from "./sidebar-layouts"
import { selectPreviewBoard } from "./navigation"

// 全局预览：概览里的每个布局按原分辨率截图，排成正方形网格，数量不足的格子留空。
// 当前格子放的是真正的画布（按交互预览响应点击），其余格子是截图；双击或空格进入布局。

type Overview = NonNullable<typeof appState.layoutOverview>

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
// getAnimations() 会先刷新样式，刚改的过渡也会被等到；时长为 0（减弱动效）时立即完成。
const settle = (element: Element) => Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined)))
const cells = () => Array.from(layoutOverviewGrid.children) as HTMLElement[]
const frameOf = (index: number) => cells()[index]?.querySelector<HTMLElement>(".layout-overview-frame")
const current = (state: Overview) => appState.layoutOverview === state && !state.closing
const drawn = () => Promise.all(previewRegions.filter(([region]) => !region.canvas.closest("[hidden]"))
  .map(([region]) => region.whenDrawn())).catch(() => undefined)
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
// 截图都在交互预览下画，与模式无关；皮肤状态（skinState）随布局变化，不算在内。皮肤改动（revision）单独比较。
const cacheKey = () => [theme.value, orientation.value, currentDeviceValue(), appState.previewLayerPressed].join("|")
const snapshotCanvases = () => layoutOverviewGrid.querySelectorAll<HTMLCanvasElement>(".layout-overview-frame > canvas")

/**
 * 缓存里已经没有的截图立即清空位图。WebKit 不把画布显存算进 GC 压力，
 * 不清的话皮肤每改一次再打开全局预览就多压一整组（十几张原分辨率截图，数百 MB），越用越卡。
 */
function release(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas || [...appState.layoutOverviewCache?.snapshots.values() ?? []].includes(canvas)) return
  canvas.width = canvas.height = 0
}

const transform = (state: Overview) => `translate(${state.x}px, ${state.y}px) scale(${state.zoom})`

function place(state: Overview, instant = false): void {
  clearTimeout(state.settleTimer)
  // 放大前先按目标倍率重新排版（手势时多放大一些，少排几次），transform 始终 ≤ 1，过渡和手势全程清晰。
  const visual = state.zoom * state.scale
  if (visual > state.scale * 1.01) relayout(state, Math.min(state.maxZoom, visual * (instant ? 1.5 : 1)))
  // 手势期间网格单独合成、跟手移动；停手（或过渡结束）后撤掉合成层，排版太大时缩回来。
  layoutOverviewGrid.toggleAttribute("data-instant", instant)
  layoutOverviewGrid.style.transform = transform(state)
  const wait = instant ? 250 : parseFloat(getComputedStyle(layoutOverviewGrid).transitionDuration) * 1000 + 50
  state.settleTimer = setTimeout(() => settleScale(state), wait)
}

/**
 * 按 scale 重新排版（--_scale），transform 同时缩小同样倍数，画面不动。
 * WebKit 把合成层按 1 倍栅格化，靠 transform 放大会糊，所以排版跟着显示倍率走，transform 只缩小。
 */
function relayout(state: Overview, scale: number): void {
  // 过渡途中按此刻实际显示的位置接着走，不跳回上一个目标。
  const shown = new DOMMatrix(getComputedStyle(layoutOverviewGrid).transform)
  const ratio = state.scale / scale
  state.zoom *= ratio
  state.scale = scale
  layoutOverviewGrid.toggleAttribute("data-instant", true)
  layoutOverviewGrid.style.setProperty("--_scale", String(scale))
  layoutOverviewGrid.style.transform = `translate(${shown.e}px, ${shown.f}px) scale(${shown.a * ratio})`
  void layoutOverviewGrid.offsetWidth
  layoutOverviewGrid.removeAttribute("data-instant")
  fitLiveKeyboard()
}

/** 停手后：缩小了很多就把排版缩回来，拖动的合成层不会太大。 */
function settleScale(state: Overview): void {
  layoutOverviewGrid.removeAttribute("data-instant")
  if (!current(state)) return
  const scale = Math.max(1, state.zoom * state.scale)
  if (state.scale > scale * 1.6) relayout(state, scale)
}

/** 画布上键盘（拼音栏或候选栏顶到面板底）在屏幕上的位置。 */
function keyboardRect(): { left: number; top: number; width: number } {
  const panel = previewCanvas.getBoundingClientRect()
  const bar = keyboardInputRowShown() ? candidateInput : candidateArea
  const top = candidateArea.hidden ? panel.top : Math.min(panel.top, candidateArea.getBoundingClientRect().top, bar.getBoundingClientRect().top)
  return { left: panel.left, top, width: panel.width }
}

/** 移动缩放网格，让第 index 格正好盖在 target 上。 */
function alignCell(state: Overview, index: number, target: { left: number; top: number; width: number }): void {
  const from = frameOf(index)?.getBoundingClientRect()
  if (!from?.width) return
  const box = layoutOverview.getBoundingClientRect()
  const localX = (from.left - box.left - state.x) / state.zoom
  const localY = (from.top - box.top - state.y) / state.zoom
  state.zoom *= target.width / from.width
  state.x = target.left - box.left - localX * state.zoom
  state.y = target.top - box.top - localY * state.zoom
}

function showSnapshot(index: number, snapshot: HTMLCanvasElement | undefined): void {
  const frame = frameOf(index)
  if (!frame) return
  const label = cells()[index].querySelector(".layout-overview-label")!
  const name = label.textContent!.replace(/ · 无法预览$/, "")
  label.textContent = snapshot ? name : `${name} · 无法预览`
  if (snapshot) {
    const previous = frame.querySelector<HTMLCanvasElement>(":scope > canvas")
    previous?.remove()
    frame.prepend(snapshot)
    if (previous !== snapshot) release(previous)
    // 旧截图换成新的，不再弹一次。
    if (previous) snapshot.getAnimations().forEach((animation) => animation.finish())
  }
}

function focusCell(state: Overview, index: number): void {
  state.index = index
  const options = cells()
  const selected = options[index]
  state.path = selected.dataset.path!
  layoutOverviewGrid.setAttribute("aria-activedescendant", selected.id)
  for (const cell of options) cell.ariaSelected = String(cell === selected)
}

/** 把画布上的键盘（拼音栏或候选栏顶到面板底）缩放对齐到当前格子。 */
export function fitLiveKeyboard(): void {
  const state = appState.layoutOverview
  const frame = state?.live.parentElement
  if (!state || !frame) return
  state.live.style.transform = "none"
  const box = state.live.getBoundingClientRect()
  const scale = box.width / state.live.offsetWidth || 1
  const keyboard = keyboardRect()
  const fit = frame.offsetWidth / (keyboard.width / scale)
  state.live.style.transform = `scale(${fit}) translate(${(box.left - keyboard.left) / scale}px, ${(box.top - keyboard.top) / scale}px)`
}

/** 让第 index 格变成真正的画布：切到它的布局，画好后再从截图换成实时画布。 */
async function goLive(state: Overview, index: number): Promise<void> {
  focusCell(state, index)
  const frame = frameOf(index)
  const path = state.path
  if (!frame || !path) return
  state.live.parentElement?.removeAttribute("data-live")
  frame.dataset.live = "pending"
  frame.append(state.live)
  selectLayoutFile(path)
  await drawn()
  if (frame !== state.live.parentElement || state.index !== index || !current(state) || state.capturing) return
  fitLiveKeyboard()
  frame.dataset.live = "ready"
}

function selectLayoutCell(index: number): void {
  const state = appState.layoutOverview
  if (!state || !current(state) || index === state.index || !cells()[index]) return
  if (state.capturing) focusCell(state, index)
  else void goLive(state, index)
}

export function fitLayoutOverview(instant = false): void {
  const state = appState.layoutOverview
  if (!state) return
  const width = layoutOverviewGrid.offsetWidth
  const height = layoutOverviewGrid.offsetHeight
  state.zoom = Math.min((layoutOverview.clientWidth - 64) / width, (layoutOverview.clientHeight - 64) / height)
  state.x = (layoutOverview.clientWidth - width * state.zoom) / 2
  state.y = (layoutOverview.clientHeight - height * state.zoom) / 2
  state.touched = false
  state.idleAt = 0
  place(state, instant)
}

export function zoomLayoutOverview(factor: number, anchor?: { x: number; y: number }, instant = false): void {
  const state = appState.layoutOverview
  if (!state) return
  const bounds = layoutOverview.getBoundingClientRect()
  const x = (anchor?.x ?? bounds.left + bounds.width / 2) - bounds.left
  const y = (anchor?.y ?? bounds.top + bounds.height / 2) - bounds.top
  // 最大放大到截图的原生分辨率（与画布的位图一致），再放大只会变糊；倍率按排版前的尺寸算。
  const zoom = Math.min(state.maxZoom / state.scale, Math.max(0.05 / state.scale, state.zoom * factor))
  state.x = zoomedPan(state.x, x, zoom / state.zoom)
  state.y = zoomedPan(state.y, y, zoom / state.zoom)
  state.zoom = zoom
  state.touched = true
  state.idleAt = performance.now() + 250
  place(state, instant)
}

export function panLayoutOverview(x: number, y: number): void {
  const state = appState.layoutOverview
  if (!state) return
  Object.assign(state, { x, y, touched: true, idleAt: performance.now() + 250 })
  place(state, true)
}

export function stepLayout(dx: number, dy: number): void {
  const state = appState.layoutOverview
  if (state) selectLayoutCell(state.index + dx + dy * state.columns)
}

export async function openLayoutOverview(): Promise<void> {
  if (appState.layoutOverview || !appState.archive || !previewLayoutRows().length) return
  appState.layoutOverviewReturn = false
  const live = document.createElement("span")
  live.className = "layout-overview-live"
  const state: Overview = {
    index: 0, path: appState.layoutPath, columns: 1, zoom: 1, scale: 1, x: 0, y: 0, maxZoom: 4, touched: false, capturing: false, idleAt: 0, closing: false,
    mode: mode.value, previewPan: { x: appState.previewPanX, y: appState.previewPanY }, home: deviceShell.nextSibling, live,
  }
  appState.layoutOverview = state
  // 全局预览里没有十字线浮层，画布要显示系统光标。
  preview.setCrosshair(false)
  toolbarPreview.setCrosshair(false)
  layoutOverviewGrid.style.removeProperty("--_scale")
  layoutOverviewGrid.style.removeProperty("--_aspect")
  layoutOverviewToggle.ariaChecked = "true"
  previewZoomOut.disabled = previewZoomIn.disabled = false
  void selectChoice(mode, "preview")
  await captureLayouts(state)
}

function updateCells(state: Overview, buttons: HTMLButtonElement[]): void {
  const existing = cells()
  if (existing.length === buttons.length && existing.every((cell, index) => cell.dataset.path === buttons[index].dataset.path)) return
  const previousCanvases = snapshotCanvases()
  state.columns = Math.ceil(Math.sqrt(buttons.length))
  layoutOverviewGrid.style.setProperty("--_columns", String(state.columns))
  layoutOverviewGrid.replaceChildren(...buttons.map((button, index) => {
    const cell = document.createElement("div")
    cell.className = "layout-overview-cell"
    cell.id = `layout-overview-cell-${index}`
    cell.role = "option"
    cell.dataset.path = button.dataset.path
    const frame = document.createElement("span")
    frame.className = "layout-overview-frame"
    const label = document.createElement("span")
    label.className = "layout-overview-label"
    label.textContent = button.querySelector(".nav-label")?.textContent ?? ""
    cell.append(frame, label)
    cell.addEventListener("click", (event) => {
      if (state.pan?.moved) return
      if (!state.live.contains(event.target as Node)) layoutOverviewGrid.focus({ preventScroll: true })
      selectLayoutCell(index)
    })
    cell.addEventListener("dblclick", (event) => {
      if (!current(state) || state.pan?.moved) return
      event.preventDefault()
      focusCell(state, index)
      void closeLayoutOverview()
    })
    return cell
  }))
  previousCanvases.forEach(release)
  const index = buttons.findIndex((button) => button.dataset.path === state.path)
  const currentIndex = buttons.findIndex((button) => button.dataset.path === appState.layoutPath)
  focusCell(state, index >= 0 ? index : Math.max(0, currentIndex))
}

export function refreshLayoutOverview(): void {
  const state = appState.layoutOverview
  if (state && current(state) && appState.layoutOverviewCache?.key !== cacheKey()) void captureLayouts(state)
}

async function captureLayouts(state: Overview): Promise<void> {
  const archive = appState.archive
  const buttons = previewLayoutRows()
  if (!archive || !buttons.length) return
  const key = cacheKey()
  const previous = appState.layoutOverviewCache
  const cached = previous?.archive === archive && previous.key === key ? previous : undefined
  const cache = cached?.revision === archive.revision ? cached
    : appState.layoutOverviewCache = { archive, key, revision: archive.revision, snapshots: new Map() }
  const active = () => current(state) && appState.layoutOverviewCache === cache
  const opening = layoutOverview.hidden
  state.capturing = true
  updateCells(state, buttons)
  for (const [index, button] of buttons.entries()) {
    const path = button.dataset.path!
    const snapshot = cache.snapshots.get(path) ?? cached?.snapshots.get(path)
    if (snapshot) showSnapshot(index, snapshot)
  }
  if (previous !== cache) previous?.snapshots.forEach((snapshot) => { if (!snapshot.isConnected) release(snapshot) })
  state.live.parentElement?.removeAttribute("data-live")
  const frame = frameOf(state.index)
  if (!opening) {
    frame?.append(state.live)
    frame?.setAttribute("data-live", "pending")
  }
  const capture = async (index: number) => {
    const path = buttons[index].dataset.path!
    if (path !== appState.layoutPath) selectPreviewBoard(path)
    await drawn()
    if (!active()) return
    const snapshot = appState.layoutPath === path ? keyboardSnapshot() : undefined
    if (snapshot) cache.snapshots.set(path, snapshot)
    showSnapshot(index, snapshot)
  }
  const first = state.index
  if (!cache.snapshots.has(state.path)) await capture(first)
  if (!active()) return
  const snapshot = cache.snapshots.get(buttons[first].dataset.path!)
  if (snapshot) layoutOverviewGrid.style.setProperty("--_aspect", String(snapshot.width / snapshot.height))
  if (opening) {
    // 先贴合画布上的键盘，再缩到全貌。
    const keyboard = appState.layoutPath === state.path ? keyboardRect() : undefined
    setPreviewPan(0, 0)
    state.live.append(deviceShell)
    frame?.append(state.live)
    frame?.setAttribute("data-live", "pending")
    layoutOverview.dataset.entering = ""
    layoutOverview.hidden = false
    if (!document.querySelector("dialog[open]")) layoutOverviewGrid.focus({ preventScroll: true })
    if (keyboard) alignCell(state, first, keyboard)
    place(state, true)
    canvasWrap.dataset.layoutOverview = ""
    void layoutOverview.offsetWidth
    delete layoutOverview.dataset.entering
    fitLayoutOverview()
  }
  const missing = buttons.map((_, index) => index).filter((index) => index !== first && !cache.snapshots.has(buttons[index].dataset.path!))
    .sort((a, b) => Math.abs(a - first) - Math.abs(b - first))
  for (const index of missing) {
    while (active() && performance.now() < state.idleAt) await pause(60)
    if (!active()) return
    await capture(index)
  }
  if (!active()) return
  if (snapshot && frame?.offsetWidth) state.maxZoom = snapshot.width * state.scale / (devicePixelRatio * frame.offsetWidth)
  if (missing.length && !state.touched) fitLayoutOverview()
  state.capturing = false
  await goLive(state, state.index)
}

/** 开始退出：停掉截图，切到当前格子的布局。 */
function beginClose(state: Overview): void {
  state.closing = true
  // 截图途中进入时检查器还没重建，即使布局没变也要重新选中一次。
  const rebuild = state.capturing
  state.capturing = false
  const path = state.path
  if ((appState.layoutPath !== path || rebuild) && previewLayoutRows().some((button) => button.dataset.path === path)) selectLayoutFile(path)
}

/** 把画布交还编辑器，恢复打开前的模式与位置。 */
function restoreCanvas(state: Overview): void {
  state.live.parentElement?.removeAttribute("data-live")
  canvasWrap.insertBefore(deviceShell, state.home)
  state.live.remove()
  setPreviewPan(state.previewPan.x, state.previewPan.y)
  selectChoice(mode, state.mode)
}

function finishClose(): void {
  clearTimeout(appState.layoutOverview?.settleTimer)
  delete canvasWrap.dataset.layoutOverview
  if (layoutOverview.contains(document.activeElement)) previewCanvas.focus({ preventScroll: true })
  layoutOverview.hidden = true
  delete layoutOverview.dataset.closing
  snapshotCanvases().forEach(release)
  layoutOverviewGrid.replaceChildren()
  layoutOverviewGrid.removeAttribute("aria-activedescendant")
  appState.layoutOverview = undefined
  preview.setCrosshair(editorCrosshair.checked)
  toolbarPreview.setCrosshair(editorCrosshair.checked)
  layoutOverviewToggle.ariaChecked = "false"
  applyPreviewZoom(appState.previewZoom)
}

/** 立即退出全局预览，不做动画（回到启动页、打开别的皮肤时）。 */
export function dismissLayoutOverview(): void {
  const state = appState.layoutOverview
  if (!state) return
  if (!state.closing) beginClose(state)
  restoreCanvas(state)
  finishClose()
}

/** 进入当前格子的布局：画布放回原处，网格放大到画布上键盘的位置后交叉淡出。 */
export async function closeLayoutOverview(): Promise<void> {
  const state = appState.layoutOverview
  if (!state || state.closing) return
  const index = state.index
  beginClose(state)
  await drawn()
  if (appState.layoutOverview !== state) return
  // 换成实时画布此刻的样子，再把画布交还编辑器。
  const snapshot = keyboardSnapshot()
  showSnapshot(index, snapshot)
  restoreCanvas(state)
  layoutOverview.dataset.closing = ""
  const target = frameOf(index)?.querySelector("canvas")
  if (target) {
    await nextFrame()
    await drawn()
    await nextFrame()
    if (appState.layoutOverview !== state) return
    alignCell(state, index, keyboardRect())
    place(state)
    await settle(layoutOverviewGrid)
  }
  if (appState.layoutOverview !== state) return
  delete canvasWrap.dataset.layoutOverview
  await settle(layoutOverview)
  if (appState.layoutOverview !== state) return
  finishClose()
  appState.layoutOverviewReturn = true
}
