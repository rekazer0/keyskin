import { isEditing } from "./edit-history"
import { showError } from "./file-operations"
import { appState } from "./state"

type TileEditingModule = typeof import("./tile-editing")
type TileWiringModule = typeof import("./tile-editing-wiring")

let tileMod: TileEditingModule | undefined
let loadingTile: Promise<TileEditingModule> | undefined
let loadingAtlasWorkspace: Promise<void> | undefined

export function bdaImageResourceID(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.png$/i, "")
}

export async function ensureTileEditing(): Promise<TileEditingModule> {
  if (tileMod) return tileMod
  loadingTile ??= Promise.all([
    import("./tile-editing"),
    import("./tile-editing-wiring"),
  ]).then(([mod, wiring]: [TileEditingModule, TileWiringModule]) => {
    wiring.wireTileEditing()
    tileMod = mod
    return mod
  }).catch((error) => {
    loadingTile = undefined
    throw error
  })
  return loadingTile
}

export function drawAtlas(): void {
  tileMod?.drawAtlas()
}

export function populateTileInspector(): void {
  tileMod?.populateTileInspector()
}

export function setDrawingTile(active: boolean): void {
  tileMod?.setDrawingTile(active)
}

export function syncAtlasWorkspace(): void {
  if (tileMod) {
    tileMod.syncAtlasWorkspace()
    return
  }
  if (!appState.atlasStyleEdit && !appState.resourceConfigActive) return
  void ensureTileEditing().then((mod) => mod.syncAtlasWorkspace())
}

export function loadTiles(path: string, selected?: number): void {
  if (tileMod) {
    tileMod.loadTiles(path, selected)
    return
  }
  const archive = appState.archive
  void ensureTileEditing().then((mod) => {
    if (appState.archive === archive) mod.loadTiles(path, selected)
  }).catch((error) => showError(error, "加载切片编辑器"))
}

export function initAtlasWorkspaceProxy(): void {
  appState.atlasWorkspace = {
    imageActions: [],
    viewportCanvas: () => undefined,
    update(state) {
      if (!state.active && !state.styleActive && !state.soundActive && !state.reference) return
      loadingAtlasWorkspace ??= ensureTileEditing()
        .then(() => import("./tile-editing-wiring"))
        .then(async ({ mountAtlasWorkspace }) => {
          appState.atlasWorkspace = await mountAtlasWorkspace()
          syncAtlasWorkspace()
          drawAtlas()
        })
        .catch((error) => {
          loadingAtlasWorkspace = undefined
          showError(error, "加载资源工作区")
        })
    },
  }
}

export function handleTileShortcut(event: KeyboardEvent, deleting: boolean): boolean {
  if (!tileMod || !tileMod.slicesEditable()) return false
  const direction = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
  if (direction) {
    if (appState.selectedTileGroup.length || appState.selectedTileIndex === undefined || !isEditing()) return false
    event.preventDefault()
    const distance = event.shiftKey ? 10 : 1
    tileMod.moveSelectedTile(direction[0] * distance, direction[1] * distance, event.repeat)
    return true
  }
  if (deleting && event.key === "Delete" && isEditing()) {
    event.preventDefault()
    void tileMod.deleteSelectedTile()
    return true
  }
  if (event.metaKey || event.ctrlKey) {
    if (event.key.toLowerCase() === "c") {
      if (appState.selectedTileGroup.length) return false
      const existing = appState.slices.find((slice) => slice.index === appState.selectedTileIndex)
      if (existing) {
        appState.copiedTile = {
          ...existing,
          source: [existing.source[0], existing.source[1], existing.source[2], existing.source[3]],
          ...(existing.inner ? { inner: [existing.inner[0], existing.inner[1], existing.inner[2], existing.inner[3]] } : {}),
        }
        event.preventDefault()
      }
      return true
    }
    if (event.key.toLowerCase() === "v" && appState.copiedTile && isEditing()) {
      event.preventDefault()
      const index = tileMod.nextSliceIndex()
      tileMod.commitTile({ ...appState.copiedTile, index })
      appState.selectedTileIndex = index
      tileMod.populateTileInspector()
      tileMod.drawAtlas()
      return true
    }
  }
  return false
}
