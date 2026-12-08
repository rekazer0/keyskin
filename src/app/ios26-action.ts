import { IniDocument } from "../ini.ts"
import { appState } from "./state"
import { renderFiles } from "./file-tree"
import { selectFile } from "./navigation"
import { updateDirty, commitBatch, commitTextChanges } from "./edit-history"
import { refreshPreview } from "./preview-render"
import { adaptIos26Variant, adaptIos26KeyboardLayout } from "../ios26.ts"
import { adaptBdaForIos26 } from "../bda-ios26.ts"
import { refreshBdaLayout, refreshSelectedBdaSource } from "./bda-documents"
import { populateKeyInspector } from "./key-inspector"
import { adaptSxiForIos26 } from "../palm/sxi-ios26.ts"
import { SXI_SKIN_PATH } from "../palm/sxi-json.ts"
import { adaptSsfSkinForIos26, isSsfSkinFile } from "../ssf/ssf-ios26.ts"
import { refreshSxiDocument } from "./sxi-documents"
import { type Change } from "../history.ts"

function ios26StylePath(genPath: string): string | undefined {
  if (!appState.archive) return
  const directory = genPath.slice(0, genPath.lastIndexOf("/"))
  const themeRoot = genPath.split("/").slice(0, 2).join("/")
  return [`${directory}/res/default.css`, `${themeRoot}/res/default.css`]
    .find((path) => appState.archive?.isText(path))
}

export function adaptArchiveForIos26(): boolean {
  const archive = appState.archive
  if (!archive) return false
  if (archive.format === "bda") {
    const paths = archive.names().filter((path) => /\/(?:\d*)appearanceConfig$/i.test(path))
    if (!paths.length) throw new Error("没有找到可适配的 BDA 外观配置。")
    const changes = paths.flatMap((path) => {
      const before = archive.getBytes(path)!
      const after = adaptBdaForIos26(before)
      return before === after ? [] : [{ kind: "bytes" as const, path, before, after }]
    })
    if (changes.length) {
      commitBatch(changes)
      refreshBdaLayout(appState.layoutPath)
      refreshSelectedBdaSource()
      renderFiles()
      refreshPreview()
      populateKeyInspector()
      updateDirty()
    }
    return true
  }
  if (archive.format === "sxi") {
    commitTextChanges([{ path: SXI_SKIN_PATH, before: archive.getText(SXI_SKIN_PATH), after: adaptSxiForIos26(archive.getText(SXI_SKIN_PATH)) }])
    refreshSxiDocument()
    return true
  }
  if (archive.format === "ssf") {
    const looks = archive.names().filter(isSsfSkinFile)
    if (!looks.length) throw new Error("没有找到可适配的 phoneSkin.ini。")
    commitTextChanges(looks.map((path) => ({ path, before: archive.getText(path), after: adaptSsfSkinForIos26(archive.getText(path)) })))
    return true
  }
  const staged = new Map<string, string>()
  let variants = 0
  const text = (path: string) => staged.get(path) ?? archive.getText(path)
  for (const genPath of archive.names().filter((path) => /\/(?:port|land)\/gen\.ini$/i.test(path))) {
    const directory = genPath.slice(0, genPath.lastIndexOf("/"))
    const gen = IniDocument.parse(text(genPath))
    const candidateName = gen.get("CAND", "LAYOUT_NAME") ?? "cand1"
    const candidatePath = `${directory}/${candidateName.replace(/\.cnd$/i, "")}.cnd`
    const stylePath = ios26StylePath(genPath)
    if (!archive.isText(candidatePath) || !stylePath) continue
    variants++
    const adapted = adaptIos26Variant(text(candidatePath), text(genPath), text(stylePath))
    staged.set(candidatePath, adapted.candidate)
    staged.set(genPath, adapted.general)
    staged.set(stylePath, adapted.styles)
    for (const path of archive.names().filter((path) => path.startsWith(`${directory}/`) && /\.ini$/i.test(path))) {
      if (!archive.isText(path)) continue
      const name = path.slice(directory.length + 1)
      staged.set(path, adaptIos26KeyboardLayout(
        name,
        text(path),
        adapted.panelStyle,
        gen.get("MORE", "SYM_LAYOUT") ?? "symbol",
      ))
    }
  }
  const changes: Change[] = [...staged].flatMap(([path, after]) => {
    const before = archive.getText(path)
    return before === after ? [] : [{ kind: "text" as const, path, before, after }]
  })
  if (!variants) throw new Error("没有找到可适配的候选栏和通用配置。")
  if (!changes.length) return true
  commitBatch(changes)
  renderFiles()
  if (appState.selectedPath && archive.isText(appState.selectedPath)) selectFile(appState.selectedPath)
  refreshPreview()
  updateDirty()
  return true
}

