import { parseSsfOpeningAnimation, setSsfOpeningEnabled, setSsfOpeningImage, ssfOpeningEnabled } from "../ssf/ssf-backlight.ts"
import { commitBytes, commitTextChanges, groupUndoChanges, isEditing } from "./edit-history"
import { renderFiles } from "./file-tree"
import { OPENING_ANIMATION_LABEL, openingFileImport, openingPreviewButton, stopOpeningAnimation } from "./opening-animation-entry"
import { field, section, subsection } from "./property-rows"
import { ssfOpWebpPreview } from "./ssf-backlight-editor"
import { ssfDocument, ssfPackage, ssfTheme } from "./ssf-documents"
import { appState } from "./state"

const OP_PATH = "op.ini"

export function ssfOpeningAnimationSection(): HTMLElement | undefined {
  const archive = appState.archive
  const pkg = ssfPackage()
  if (!archive || !pkg) return
  const theme = ssfTheme()
  const op = ssfDocument(OP_PATH)
  const opening = parseSsfOpeningAnimation(pkg, theme, op, true)
  const enabled = ssfOpeningEnabled(op)
  const canEnable = enabled || Boolean(opening) || [...pkg.themes.keys()].some(look => parseSsfOpeningAnimation(pkg, look, op, true))
  const toggle = field({
    key: "pop_start_item", label: "启用开场动画", hint: "同时开启或关闭所有外观的开场动画",
    spec: { kind: "switch", checked: enabled }, rowKey: [OP_PATH, "pop_start_item"],
    editable: isEditing() && canEnable,
    commit: (next) => {
      const document = ssfDocument(OP_PATH)
      setSsfOpeningEnabled(document, next)
      stopOpeningAnimation()
      commitTextChanges([{ path: OP_PATH, before: archive.getText(OP_PATH), after: document.toString() }])
    },
  })
  const rows = [toggle]
  if (opening) {
    rows.push(field({ key: "pic_path", label: "动画文件", spec: { kind: "readonly", value: opening.picPath } }))
    const player = ssfOpWebpPreview(opening.picPath, OPENING_ANIMATION_LABEL)
    if (player) rows.push(player)
  }
  rows.push(...openingFileImport(opening ? "更换动画文件" : "导入动画文件", ".webp,.gif", (name, bytes) => {
    const document = ssfDocument(OP_PATH)
    setSsfOpeningImage(ssfPackage()!, theme, document, name)
    groupUndoChanges(() => {
      commitBytes(`default/res/${name}`, undefined, bytes)
      commitTextChanges([{ path: OP_PATH, before: archive.isText(OP_PATH) ? archive.getText(OP_PATH) : undefined, after: document.toString() }])
    })
    renderFiles()
  }), openingPreviewButton())
  const settings = subsection(OPENING_ANIMATION_LABEL, rows)
  settings.dataset.openingSettings = ""
  return section("面板动画", [settings])
}
