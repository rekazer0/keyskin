import { type BdaStyleRef } from "../bda.ts"
import { type Change } from "../history.ts"
import { styleConfigPath } from "./config-context"
import { orientation, resourceInspector, resourceListView, theme, workspacePane } from "./dom"
import { showError } from "./file-operations"
import { bdaEditor } from "./format-modules"
import { pickableImagePaths } from "./picker-entry"
import { appState } from "./state"
import { type StyleImagePickerTarget } from "./types"

type ResourceBundles = {
  inspector: typeof import("./resource-inspector")
  page: typeof import("./resource-page")
  navigation: typeof import("./resource-navigation")
  transfer: typeof import("./resource-transfer")
  grid: typeof import("./resource-grid-window")
}

let bundles: ResourceBundles | undefined
let loading: Promise<ResourceBundles> | undefined

async function ensureResourceWorkspace(): Promise<ResourceBundles> {
  if (bundles) return bundles
  loading ??= Promise.all([
    import("./resource-inspector"),
    import("./resource-page"),
    import("./resource-navigation"),
    import("./resource-transfer"),
    import("./resource-grid-window"),
    import("./resource-wiring"),
  ]).then(([inspector, page, navigation, transfer, grid, wiring]) => {
    wiring.wireResourceWorkspace()
    inspector.wireResourceInspector()
    bundles = { inspector, page, navigation, transfer, grid }
    return bundles
  }).catch((error) => {
    loading = undefined
    throw error
  })
  return loading
}

export function resourceNavigationPath(kind: "style" | "image" | "sound"): string | undefined {
  const archive = appState.archive
  if (!archive) return
  if (archive.format === "bda") {
    const path = bdaEditor!.bdaAppearancePath(archive, theme.value, orientation.value)
    return path && (kind === "style" ? bdaEditor!.bdaAppearanceStylePath(appState.selectedBdaStyleGroup) : path)
  }
  const styles = styleConfigPath()
  if (kind === "style") return archive.format === "sxi" || archive.isText(styles) ? styles : undefined
  return archive.isText(styles) ? styles : pickableImagePaths()[0] ?? appState.layoutPath
}

export function resourceDropTarget(target: Element | null): boolean {
  return Boolean(appState.archive && appState.resourceConfigActive && target
    && [resourceListView, resourceInspector, workspacePane].some(host => host.contains(target)))
}

export function clearResourceWindow(): void {
  bundles?.grid.clearResourceWindow()
}

export function renderResourceInspector(): void | Promise<void> {
  if (bundles) return bundles.inspector.renderResourceInspector()
  if (!appState.resourceConfigActive) return
  const { archive, selectedPath, resourceInspectorMode } = appState
  return ensureResourceWorkspace().then(({ inspector }) => {
    if (appState.archive === archive && appState.selectedPath === selectedPath && appState.resourceConfigActive && appState.resourceInspectorMode === resourceInspectorMode) {
      return inspector.renderResourceInspector()
    }
  }).catch((error) => showError(error, "加载资源检查器"))
}

export async function renderStyleResourceDetail(embedded?: Parameters<typeof import("./resource-inspector").renderStyleResourceDetail>[0]): Promise<void> {
  if (!bundles && !embedded && !appState.resourceConfigActive) return
  const { inspector } = await ensureResourceWorkspace()
  return inspector.renderStyleResourceDetail(embedded)
}

export function updateResourceActionButtons(): void {
  bundles?.inspector.updateResourceActionButtons()
}

export function renderResourceCatalogSearch(): boolean {
  if (bundles) return bundles.page.renderResourceCatalogSearch()
  if (appState.resourceCatalog === "font") {
    void ensureResourceWorkspace().then(({ page }) => page.renderResourceCatalogSearch())
  }
  return false
}

export function openResources(kind: "style" | "image" | "sound" = "style", imageFolder = ""): void {
  if (bundles) {
    bundles.navigation.openResources(kind, imageFolder)
    return
  }
  const archive = appState.archive
  void ensureResourceWorkspace().then(({ navigation }) => {
    if (appState.archive === archive) navigation.openResources(kind, imageFolder)
  }).catch((error) => showError(error, "加载资源工作区"))
}

export function selectStyleResource(styleID: string): void {
  if (bundles) {
    bundles.inspector.selectStyleResource(styleID)
    return
  }
  const archive = appState.archive
  void ensureResourceWorkspace().then(({ inspector }) => {
    if (appState.archive === archive) inspector.selectStyleResource(styleID)
  }).catch((error) => showError(error, "加载样式详情"))
}

export function selectResourceImage(path: string): void {
  if (bundles) {
    bundles.inspector.selectResourceImage(path)
    return
  }
  const archive = appState.archive
  void ensureResourceWorkspace().then(({ inspector }) => {
    if (appState.archive === archive) inspector.selectResourceImage(path)
  }).catch((error) => showError(error, "加载图片详情"))
}

export function showResourceList(): void {
  if (bundles) {
    bundles.inspector.showResourceList()
    return
  }
  void ensureResourceWorkspace().then(({ inspector }) => inspector.showResourceList())
    .catch((error) => showError(error, "加载资源列表"))
}

export function openStyleImageResourceChooser(target: StyleImagePickerTarget): void {
  void ensureResourceWorkspace().then(({ inspector }) => inspector.openStyleImageResourceChooser(target))
    .catch((error) => showError(error, "加载图片选择器"))
}

export function openImageResourceChooser(onSelect: (resourceID: string) => void): void {
  void ensureResourceWorkspace().then(({ inspector }) => inspector.openImageResourceChooser(onSelect))
    .catch((error) => showError(error, "加载图片选择器"))
}

export function replaceBdaStyleImage(ref: BdaStyleRef, highlighted: boolean): void {
  void ensureResourceWorkspace().then(({ inspector }) => inspector.replaceBdaStyleImage(ref, highlighted))
    .catch((error) => showError(error, "加载图片替换"))
}

export function chooseStyleImageSlice(property: "NM_IMG" | "HL_IMG"): void {
  void ensureResourceWorkspace().then(({ inspector }) => inspector.chooseStyleImageSlice(property))
    .catch((error) => showError(error, "加载切片选择"))
}

export async function prepareResourceImage(file: File, path?: string): Promise<Extract<Change, { kind: "bytes" }> & { after: Uint8Array }> {
  const { inspector } = await ensureResourceWorkspace()
  return inspector.prepareResourceImage(file, path)
}

export async function uploadResourceImage(file: File): Promise<string | undefined> {
  const { inspector } = await ensureResourceWorkspace()
  return inspector.uploadResourceImage(file)
}

export async function uploadResourceFiles(files: File[], source: "picker" | "drop" = "picker"): Promise<boolean> {
  const { transfer } = await ensureResourceWorkspace()
  return transfer.uploadResourceFiles(files, source)
}
