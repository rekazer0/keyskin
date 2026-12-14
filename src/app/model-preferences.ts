import { initializeModelSettings, type ModelConfiguration } from "../model-settings"
import { symbolSpan } from "../icons"
import { $ } from "./dom"
import { isTauri } from "./platform"
import { aiWorkspace, syncAiDesignVisibility } from "./ai-workspace"
import { appState } from "./state"

export let profiles: ModelConfiguration[] = []
export const modelSettings = initializeModelSettings($("#settings-model-section"), {
  desktop: isTauri(),
  icon: symbolSpan,
  onSaved(models) {
    profiles = models
    syncAiDesignVisibility(models)
    appState.savedImageModel = models.find((model) => model.kind === "image")
    aiWorkspace?.syncModelProfiles(models)
  },
})
