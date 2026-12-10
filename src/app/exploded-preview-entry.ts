import { createIcon } from "../icons.ts"
import { candidateBackgroundPreview, mobilePortraitQuery, preview, previewRegions, scheduleSelectionInspectorSync, toolbarPreview } from "./canvas-interaction"
import { candidateArea, canvasWrap, deviceShell, layoutOverviewToggle, previewLayerPress, previewModes, previewModeTrigger } from "./dom"
import { closeLayoutOverview, openLayoutOverview, refreshLayoutOverview } from "./layout-overview-entry"
import { appState } from "./state"

export type ExplodedLayerMode = "flat" | "3d"

type ExplodedController = {
  setMode: (next?: ExplodedLayerMode) => void
  syncAvailability: () => void
}

export function wirePreviewModes(): () => void {
  let mode: ExplodedLayerMode | undefined
  let overviewClosing: Promise<void> | undefined
  let request = 0
  let controller: ExplodedController | undefined
  let controllerPromise: Promise<ExplodedController> | undefined

  const modeItems = [...previewModes.querySelectorAll<HTMLButtonElement>("[data-preview-mode]")]
  const hasKeyboard = () => !canvasWrap.classList.contains("empty") && !deviceShell.hidden
  const available = () => hasKeyboard() && !appState.layoutOverview

  function syncMenu(): void {
    const active = layoutOverviewToggle.ariaChecked === "true" ? "overview" : mode ?? "default"
    for (const item of modeItems) {
      const checked = String(item.dataset.previewMode === active)
      if (item.ariaChecked !== checked) item.ariaChecked = checked
    }
    const item = modeItems.find(item => item.dataset.previewMode === active)!
    const icon = item.querySelector<HTMLElement>("[data-icon]")!.dataset.icon!
    if (previewModeTrigger.querySelector("[data-pen-icon]")?.getAttribute("data-pen-icon") !== icon) {
      previewModeTrigger.replaceChildren(createIcon(icon, 16))
    }
    previewModeTrigger.title = previewModeTrigger.ariaLabel = `预览模式：${item.textContent!.trim()}`
  }

  function setPressed(pressed: boolean): void {
    appState.previewLayerPressed = pressed
    previewLayerPress.ariaPressed = String(pressed)
    for (const [source] of previewRegions) {
      source.pressPreview = pressed
      source.lastRenderCache = undefined
      void source.draw()
    }
    refreshLayoutOverview()
    scheduleSelectionInspectorSync(appState.previewLayerSelection?.source ?? preview)
  }

  function setMode(next?: ExplodedLayerMode): void {
    if (mode === next) return
    if (!next && !controller) return
    if (!next && controller) {
      mode = undefined
      controller.setMode()
      syncMenu()
      return
    }
    mode = next
    syncMenu()
    void ensureController().then((loaded) => {
      if (mode === next) loaded.setMode(next)
    })
  }

  function ensureController(): Promise<ExplodedController> {
    if (controller) return Promise.resolve(controller)
    controllerPromise ??= import("./exploded-preview").then(({ createExplodedPreview }) => {
      controller = createExplodedPreview({
        available,
        getMode: () => mode,
        onModeCleared: () => {
          mode = undefined
          syncMenu()
        },
      })
      return controller
    }).catch((error) => {
      controllerPromise = undefined
      throw error
    })
    return controllerPromise
  }

  previewLayerPress.addEventListener("click", () => setPressed(!appState.previewLayerPressed))

  for (const item of modeItems) item.addEventListener("click", async () => {
    previewModes.open = false
    previewModeTrigger.focus({ preventScroll: true })
    const next = item.dataset.previewMode
    const currentRequest = ++request
    if (overviewClosing) await overviewClosing
    if (currentRequest !== request) return
    if (next === "overview") {
      setMode()
      void openLayoutOverview()
      return
    }
    if (appState.layoutOverview) {
      overviewClosing = closeLayoutOverview().finally(() => { overviewClosing = undefined })
      await overviewClosing
    } else void closeLayoutOverview()
    if (currentRequest !== request || !available()) return
    appState.layoutOverviewReturn = false
    setMode(next === "flat" || next === "3d" ? next : undefined)
  })

  previewModes.addEventListener("toggle", () => { previewModeTrigger.ariaExpanded = String(previewModes.open) })
  previewModes.addEventListener("pointerenter", event => { if (event.pointerType === "mouse" && !mobilePortraitQuery.matches) previewModes.open = true })
  previewModes.addEventListener("pointerleave", event => { if (event.pointerType === "mouse" && !mobilePortraitQuery.matches) previewModes.open = false })
  new MutationObserver(syncMenu).observe(layoutOverviewToggle, { attributes: true, attributeFilter: ["aria-checked"] })

  function syncAvailability(): void {
    previewLayerPress.hidden = !hasKeyboard()
    if (!available()) setMode()
    if (previewLayerPress.hidden && appState.previewLayerPressed) setPressed(false)
    controller?.syncAvailability()
  }

  const mutations = new MutationObserver(syncAvailability)
  mutations.observe(canvasWrap, { attributes: true, attributeFilter: ["class", "data-layout-overview"] })
  mutations.observe(deviceShell, { attributes: true, attributeFilter: ["hidden", "style", "class"] })
  mutations.observe(candidateArea, { attributes: true, attributeFilter: ["hidden", "style"] })
  mutations.observe(candidateBackgroundPreview.canvas, { attributes: true, attributeFilter: ["hidden"] })
  mutations.observe(toolbarPreview.canvas.parentElement!, { attributes: true, attributeFilter: ["hidden"] })
  syncAvailability()
  syncMenu()
  return () => setMode()
}
