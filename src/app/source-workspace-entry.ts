import { appState } from "./state"

type SourceWorkspaceModule = typeof import("./source-workspace")

let sourceMod: SourceWorkspaceModule | undefined
let loadingSourceMod: Promise<SourceWorkspaceModule> | undefined

function loadSourceWorkspaceMod(): Promise<SourceWorkspaceModule> {
  if (sourceMod) return Promise.resolve(sourceMod)
  loadingSourceMod ??= import("./source-workspace").then((module) => {
    sourceMod = module
    return module
  }).catch((error) => {
    loadingSourceMod = undefined
    throw error
  })
  return loadingSourceMod
}

export function scheduleSourceAutosave(paths: string[]): void {
  if (!appState.sourceWorkspacePath) return
  if (sourceMod) {
    sourceMod.scheduleSourceAutosave(paths)
    return
  }
  void loadSourceWorkspaceMod().then(({ scheduleSourceAutosave }) => scheduleSourceAutosave(paths))
}

export async function flushSourceAutosave(force = true): Promise<void> {
  if (!appState.sourceWorkspacePath && !appState.sourceAutosaveTimer) return
  const { flushSourceAutosave } = await loadSourceWorkspaceMod()
  return flushSourceAutosave(force)
}

export async function activateSourceWorkspace(
  workspacePath: string,
  prefix = "",
  keepPending = false,
): Promise<void> {
  if (!workspacePath && !appState.sourceWorkspacePath && !appState.stopSourceWatch) return
  const { activateSourceWorkspace } = await loadSourceWorkspaceMod()
  return activateSourceWorkspace(workspacePath, prefix, keepPending)
}
