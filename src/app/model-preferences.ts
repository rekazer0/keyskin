import { initializeModelSettings, type ModelConfiguration } from "../model-settings"
import { symbolSpan } from "../icons"
import { $ } from "./dom"
import { isTauri } from "./platform"
import { aiWorkspace } from "./ai-workspace"

export let profiles: ModelConfiguration[] = []
export const modelSettings = initializeModelSettings($("#settings-model-section"), {
  desktop: isTauri(),
  icon: symbolSpan,
  onSaved(models) {
    profiles = models
    aiWorkspace?.syncModelProfiles(models)
  },
})
