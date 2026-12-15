import { isTauri, sourceDirectoryEnabledBySettings } from "./canvas-interaction"
import { appState } from "./state"
import { normalizedSkinName, skinNameChanges } from "./document-name"
import { syncFileTreeName } from "./file-tree"
import { newProjectForm } from "./dom"
import { prepareDocumentReplacement } from "./edit-history"
import { loadArchive, startSourceWorkspace } from "./archive-io"
import { builtInProjectTemplateExtension, loadBuiltInProjectTemplate } from "../operations"
import { recordRecentTemplate } from "./recent-files"

export async function newDocument(templateID: string, replacedPath?: string, bytes?: Uint8Array, projectName?: string): Promise<boolean> {
  if (!(await prepareDocumentReplacement("open"))) return false
  projectName = normalizedSkinName(projectName ?? "")
  const displayName = projectName ? projectName + builtInProjectTemplateExtension(templateID) : ""
  await loadArchive(bytes ?? await loadBuiltInProjectTemplate(templateID), "", true, "", displayName)
  if (projectName && appState.archive) {
    for (const { path, after } of skinNameChanges(appState.archive, projectName)) appState.archive.setText(path, after)
    syncFileTreeName()
  }
  if (isTauri() && appState.archive) {
    const name = projectName || newProjectForm.querySelector(`[data-template="${CSS.escape(templateID)}"] strong`)?.textContent || "内置模板"
    const withSource = sourceDirectoryEnabledBySettings()
    const path = recordRecentTemplate(templateID, name, withSource, replacedPath, projectName)
    appState.currentTemplatePath = path
    if (withSource) startSourceWorkspace(appState.archive, path, name)
  }
  return true
}

export { startNewDocument } from "./project-entry"
