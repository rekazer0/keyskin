import { canvasBackground, canvasWrap, defaultDevice, device, editorCoordinateSnap, editorCrosshair, files, hintPreviewEnabled, overviewMetaVisible, sourceCompletionEnabled, sourceEditor, settingsCodePreview, sourceFontSize, sourceLineExplanationEnabled, sourceValueHintsEnabled } from "./dom"
import { type CanvasBackground, canvasBackgroundValues } from "../canvas-background.ts"
import { effectiveDeviceValue, canvasDeviceValue } from "../canvas-background"

const savedDefaultDevice = localStorage.getItem("default-device")

export function applyCanvasBackground(background: CanvasBackground): void {
  canvasBackground.value = background
  localStorage.setItem("canvas-background", background)
  canvasWrap.dataset.background = background
}

const savedCanvasBackground = localStorage.getItem("canvas-background")

const initialCanvasBackground = savedCanvasBackground === "default"
  ? "glass"
  : canvasBackgroundValues.includes(savedCanvasBackground as CanvasBackground)
    ? savedCanvasBackground as CanvasBackground
    : "checkerboard"

function applySourceFontSize(): void {
  const size = Number(sourceFontSize.value)
  if (!Number.isFinite(size) || size < 8 || size > 32) return
  for (const host of [sourceEditor, settingsCodePreview]) host.style.setProperty("--source-font-size", `${size}px`)
}

const savedSourceFontSize = localStorage.getItem("source-font-size")

function saveSourceFontSize(): void {
  const size = Number(sourceFontSize.value)
  if (!Number.isInteger(size) || size < 8 || size > 32) {
    sourceFontSize.value = localStorage.getItem("source-font-size") || "11"
    applySourceFontSize()
    return
  }
  sourceFontSize.value = String(size)
  localStorage.setItem("source-font-size", sourceFontSize.value)
  applySourceFontSize()
}

let wired = false
export function wireCanvasPreferences() {
  if (wired) return
  wired = true
  defaultDevice.value = Array.from(defaultDevice.options).some((option) => option.value === savedDefaultDevice)
    ? savedDefaultDevice!
    : effectiveDeviceValue(device.value)
  defaultDevice.addEventListener("change", () => {
    localStorage.setItem("default-device", defaultDevice.value)
  })
  applyCanvasBackground(initialCanvasBackground)
  if (effectiveDeviceValue(device.value) === "canvas") device.value = canvasDeviceValue(initialCanvasBackground)
  canvasBackground.addEventListener("change", () => {
    const background = canvasBackground.value as CanvasBackground
    applyCanvasBackground(background)
    if (effectiveDeviceValue(device.value) === "canvas") {
      device.value = canvasDeviceValue(background)
      document.dispatchEvent(new Event("canvas-preference-change"))
    }
  })
  hintPreviewEnabled.checked = localStorage.getItem("hint-preview-enabled") !== "off"
  hintPreviewEnabled.addEventListener("change", () => {
    localStorage.setItem("hint-preview-enabled", hintPreviewEnabled.checked ? "on" : "off")
    document.dispatchEvent(new Event("canvas-preference-change"))
  })
  editorCrosshair.checked = localStorage.getItem("editor-crosshair") !== "off"
  editorCoordinateSnap.checked = localStorage.getItem("editor-coordinate-snap") !== "off"
  document.dispatchEvent(new Event("editor-crosshair-change"))
  editorCrosshair.addEventListener("change", () => {
    localStorage.setItem("editor-crosshair", editorCrosshair.checked ? "on" : "off")
    document.dispatchEvent(new Event("editor-crosshair-change"))
  })
  editorCoordinateSnap.addEventListener("change", () => {
    localStorage.setItem("editor-coordinate-snap", editorCoordinateSnap.checked ? "on" : "off")
  })
  if (savedSourceFontSize && Number.isFinite(Number(savedSourceFontSize)) && Number(savedSourceFontSize) >= 8 && Number(savedSourceFontSize) <= 32) {
    sourceFontSize.value = savedSourceFontSize
  }
  applySourceFontSize()
  sourceFontSize.addEventListener("input", applySourceFontSize)
  sourceFontSize.addEventListener("change", saveSourceFontSize)
  sourceFontSize.addEventListener("blur", saveSourceFontSize)
  overviewMetaVisible.checked = localStorage.getItem("overview-meta-visible") === "on"
  files.toggleAttribute("data-overview-meta", overviewMetaVisible.checked)
  overviewMetaVisible.addEventListener("change", () => {
    localStorage.setItem("overview-meta-visible", overviewMetaVisible.checked ? "on" : "off")
    files.toggleAttribute("data-overview-meta", overviewMetaVisible.checked)
  })
  sourceCompletionEnabled.checked = localStorage.getItem("source-completion-enabled") === "on"
  sourceValueHintsEnabled.checked = localStorage.getItem("source-value-hints-enabled") === "on"
  sourceLineExplanationEnabled.checked = localStorage.getItem("source-line-explanation-enabled") === "on"
  document.dispatchEvent(new Event("source-features-change"))
  for (const [input, key] of [
    [sourceCompletionEnabled, "source-completion-enabled"],
    [sourceValueHintsEnabled, "source-value-hints-enabled"],
    [sourceLineExplanationEnabled, "source-line-explanation-enabled"],
  ] as const) input.addEventListener("change", () => {
    localStorage.setItem(key, input.checked ? "on" : "off")
    document.dispatchEvent(new Event("source-features-change"))
  })
}
