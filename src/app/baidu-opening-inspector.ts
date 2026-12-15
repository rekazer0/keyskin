import { writeAnimationBindings } from "../legacy-animation-binding.ts"
import { currentConfigPath, legacyAnimationConfigPath, styleConfigPath } from "./config-context"
import { commitBytes, commitTextChanges, groupUndoChanges, isEditing } from "./edit-history"
import { renderFiles } from "./file-tree"
import { baiduOpeningTargets, iniAnimationHasImages, OPENING_ANIMATION_LABEL, openingFileImport, openingPreviewButton, stopOpeningAnimation } from "./opening-animation-entry"
import { field, subsection } from "./property-rows"
import { appState } from "./state"
import { cachedIniDocument } from "./style-document"

type OpeningTarget = ReturnType<typeof baiduOpeningTargets>[number]

function bindingChanges(target: OpeningTarget, animation: string) {
  const { archive } = appState
  if (!archive || !archive.isText(target.path) || animation === target.animation) return []
  const stylePath = styleConfigPath()
  const before = archive.getText(target.path)
  const styleBefore = archive.isText(stylePath) ? archive.getText(stylePath) : undefined
  const document = archive.readIni(target.path, before)
  if (!document.hasSection(target.section)) document.appendSection(target.section, [])
  if (target.localStyle === undefined && target.style) document.set(target.section, "ANIM_STYLE", target.style)
  const next = writeAnimationBindings(document, archive.readIni(stylePath, styleBefore ?? ""), [
    { section: target.section, field: "ANIM_STYLE" },
  ], "SHOW_ANIM", animation === "0" ? undefined : animation, OPENING_ANIMATION_LABEL)
  return [
    { path: target.path, before, after: next.layout },
    { path: stylePath, before: styleBefore, after: next.styles },
  ]
}

export function baiduOpeningAnimationSettings(): HTMLElement {
  const path = legacyAnimationConfigPath() ?? currentConfigPath("anim.ini")
  const document = cachedIniDocument(path)
  const choices: Array<readonly [string, string]> = [["0", "关闭"]]
  for (const section of document?.sections() ?? []) {
    const id = section.match(/^ANIM([1-9]\d*)$/)?.[1]
    if (!id || !iniAnimationHasImages(document!, section)) continue
    const info = document!.get(section, "INFO")?.trim()
    choices.push([id, info ? `动画 ${id} · ${info}` : `动画 ${id}`])
  }
  const rows = baiduOpeningTargets().flatMap(target => [
    field({
      key: "SHOW_ANIM", label: target.label, rowKey: [target.path, target.section, "SHOW_ANIM"],
      spec: { kind: "choice", value: target.animation, options: choices, layout: "select" },
      commit: (animation) => {
        if (!isEditing()) return
        stopOpeningAnimation()
        commitTextChanges(bindingChanges(target, animation))
      },
    }),
    ...openingFileImport(`导入${target.label} GIF`, ".gif", async (name, bytes, current) => {
      const { appendLegacyAnimation, writeLegacyAnimationFields } = await import("../legacy-animation.ts")
      const archive = appState.archive
      if (!current() || !archive) return
      const before = archive.isText(path) ? archive.getText(path) : undefined
      const added = appendLegacyAnimation(archive.readIni(path, before ?? ""), "frame")
      const after = writeLegacyAnimationFields(archive.readIni(path, added.text), added.section, { ANIM_PATH: name, INFO: name })
      const changes = bindingChanges(target, added.section.slice(4))
      groupUndoChanges(() => {
        commitBytes(path.replace(/[^/]+$/, name), undefined, bytes)
        commitTextChanges([{ path, before, after }, ...changes])
      })
      renderFiles()
    }),
  ])
  const settings = subsection(OPENING_ANIMATION_LABEL, [...rows, openingPreviewButton()])
  settings.dataset.openingSettings = ""
  return settings
}
