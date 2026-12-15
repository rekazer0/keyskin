import { nativeSettings } from "./platform"
import { appState } from "./state"
import { aiContextKey, aiContextPreview, previewCanvas, selectedKeyName } from "./dom"

export let aiWorkspace: typeof import("./ai-panel") | undefined
let loading: Promise<typeof import("./ai-panel")> | undefined
let editingModels = false
let modelLoading: Promise<typeof import("./model-preferences")> | undefined
let models: typeof import("./model-preferences") | undefined

export function syncAiDesignVisibility(profiles = models?.profiles ?? []): void {
  const visible = nativeSettings && localStorage.getItem("ai-design-enabled") !== "false"
    && profiles.some(model => model.kind !== "image" && model.model.trim())
  for (const entry of document.querySelectorAll<HTMLElement>('[data-inspector-tab="ai"], [data-workspace-page="ai"], [data-workbench-page="ai"], [data-mobile-editor-page="ai"]')) {
    entry.hidden = !visible
  }
  if (!visible && appState.inspectorTab === "ai") {
    appState.mobileStandaloneTab = undefined
    document.querySelector<HTMLButtonElement>('[data-inspector-tab="properties"]')?.click()
  }
}

export function loadModelPreferences() {
  return modelLoading ??= import("./model-preferences").then(module => {
    models = module
    if (editingModels) module.modelSettings.begin()
    return module
  }).catch(error => { modelLoading = undefined; throw error })
}

let wired = false

export function syncAiContextBar(): void {
  aiContextKey.hidden = appState.selectedKeySections.length === 0
  aiContextKey.textContent = appState.selectedKeySections.length > 1
    ? `${appState.selectedKeySections.length} 个按键`
    : selectedKeyName.textContent?.trim() || "按键"
  aiContextKey.title = appState.selectedKeySections.join("、")
  aiContextPreview.hidden = Boolean(appState.archive && previewCanvas.width && previewCanvas.height)
}

export function loadAiWorkspace() {
  // Show the current selection immediately, including while the chat module loads.
  syncAiContextBar()
  return loading ??= Promise.all([import("./ai-panel"), appState.savedModels.length ? models : loadModelPreferences()]).then(([module, preferences]) => {
    if (!wired) {
      module.wireAiPanel()
      wired = true
    }
    aiWorkspace = module
    if (preferences) module.syncModelProfiles(preferences.profiles)
    return module
  }).catch(error => { loading = undefined; throw error })
}

export const modelSettingsDraft = {
  begin() { editingModels = true; models?.modelSettings.begin() },
  cancel() {
    if (editingModels) models?.modelSettings.cancel()
    editingModels = false
  },
  dirty() { return models?.modelSettings.dirty() ?? false },
  async save() { await models?.modelSettings.save(); editingModels = false },
}
