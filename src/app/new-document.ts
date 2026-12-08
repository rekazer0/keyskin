import { isTauri, sourceDirectoryEnabledBySettings } from "./canvas-interaction"
import { appState } from "./state"
import { newProjectForm } from "./dom"
import { prepareDocumentReplacement } from "./edit-history"
import { loadArchive, startSourceWorkspace } from "./archive-io"
import { loadBuiltInProjectTemplate } from "../operations"
import { recordRecentTemplate } from "./recent-files"

export async function newDocument(templateID: string, replacedPath?: string, bytes?: Uint8Array): Promise<boolean> {
  if (!(await prepareDocumentReplacement("open"))) return false
  await loadArchive(bytes ?? await loadBuiltInProjectTemplate(templateID), "", true)
  if (isTauri() && appState.archive) {
    const name = newProjectForm.querySelector(`[data-template="${CSS.escape(templateID)}"] strong`)?.textContent || "内置模板"
    const withSource = sourceDirectoryEnabledBySettings()
    const path = recordRecentTemplate(templateID, name, withSource, replacedPath)
    appState.currentTemplatePath = path
    if (withSource) startSourceWorkspace(appState.archive, path, name)
  }
  return true
}

export { startNewDocument } from "./project-entry"
