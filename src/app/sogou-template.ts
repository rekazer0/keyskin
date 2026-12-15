import { loadBuiltInProjectTemplate } from "../operations.ts"
import { SkinArchive } from "../skin.ts"
import { appState } from "./state"

export function loadSogouTemplate(): Promise<SkinArchive> {
  if (appState.sogouTemplate) return Promise.resolve(appState.sogouTemplate)
  return appState.sogouTemplateLoading ??= loadBuiltInProjectTemplate("official-sogou")
    .then((bytes) => SkinArchive.openAsync(bytes))
    .then((archive) => {
      appState.sogouTemplate = archive
      return archive
    })
    .finally(() => { appState.sogouTemplateLoading = undefined })
}
