import { element, emptyState } from "../dom-element.ts"
import { releaseOnRemove } from "../dom-lifecycle.ts"
import type { Change } from "../history.ts"
import { createIcon } from "../icons.ts"
import { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import { candidateBackgroundPreview, preview, toolbarPreview } from "./canvas-interaction"
import { setSourceValue, skinPreviewPath } from "./config-context"
import { previewCanvas, quickInspector, skinPreviewOpen } from "./dom"
import { commitBatch, commitBytes, isEditing, updateDirty } from "./edit-history"
import { canvasToPngBytes, runFileOperation } from "./file-operations"
import { renderFiles } from "./file-tree"
import { keyboardSnapshot, refreshPreview } from "./preview-render"
import { section } from "./property-rows"
import { prepareResourceImage } from "./resource-entry"
import { appState } from "./state"

async function commitSkinPreview(
  archive: SkinArchive,
  path: string,
  after: Uint8Array,
  refocusAction?: string,
): Promise<void> {
  const before = archive.getBytes(path)
  const sameBytes = Boolean(before && before.length === after.length && before.every((byte, index) => byte === after[index]))
  if (archive.format === "ssf" && archive.isText("phoneTheme.ini")) {
    const infoText = archive.getText("phoneTheme.ini")
    const doc = IniDocument.parse(infoText)
    if (!doc.get("General", "preview_square")?.trim()) {
      if (!doc.hasSection("General")) doc.appendSection("General", [])
      doc.set("General", "preview_square", path)
      const nextText = doc.toString()
      const changes: Change[] = []
      if (!sameBytes) changes.push({ kind: "bytes", path, before, after })
      if (nextText !== infoText) changes.push({ kind: "text", path: "phoneTheme.ini", before: infoText, after: nextText })
      if (changes.length) commitBatch(changes)
      if (appState.selectedPath === "phoneTheme.ini") {
        appState.selectedDocument = doc
        setSourceValue(nextText)
      }
    } else if (!sameBytes) {
      commitBytes(path, before, after)
    }
  } else if (!sameBytes) {
    commitBytes(path, before, after)
  }
  renderFiles()
  const { populateKeyInspector } = await import("./key-inspector")
  if (appState.archive !== archive) return
  populateKeyInspector()
  if (refocusAction) {
    quickInspector.querySelector<HTMLButtonElement>(`.ui-skin-preview [data-action="${refocusAction}"]`)?.focus({ preventScroll: true })
  }
  updateDirty()
}

function skinPreviewControl(): HTMLElement | undefined {
  const archive = appState.archive
  if (!archive) return undefined
  const path = skinPreviewPath(archive)
  const bytes = archive.getBytes(path)
  const root = element("div", "ui-skin-preview")
  const stage = element("div", "ui-skin-preview-stage ui-checker")
  if (bytes) {
    stage.title = path
    const image = document.createElement("img")
    image.alt = "效果预览"
    image.decoding = "async"
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]))
    releaseOnRemove(root, () => URL.revokeObjectURL(url))
    image.onload = () => {
      if (image.naturalWidth && image.naturalHeight) {
        stage.title = `${path} · ${image.naturalWidth} × ${image.naturalHeight}`
      }
    }
    image.onerror = () => {
      stage.replaceChildren(emptyState("image-off"))
      stage.title = `无法预览（${path}）`
    }
    image.src = url
    stage.append(image)
  } else {
    stage.title = `暂无效果预览图（${path}）`
    stage.append(emptyState("image-off"))
  }

  const actions = element("div", "ui-skin-preview-actions")
  const editable = isEditing()

  const generate = Object.assign(element("button", "ui-button"), { type: "button", disabled: !editable })
  generate.dataset.action = "generate-skin-preview"
  generate.append(createIcon("wand-sparkles", 14), "一键生成预览图")
  generate.addEventListener("click", () => {
    if (!isEditing() || appState.archive !== archive) return
    const focused = document.activeElement === generate
    void runFileOperation("生成预览图", async () => {
      if (!previewCanvas.width || !previewCanvas.height) {
        refreshPreview()
        await Promise.all([preview.whenDrawn(), toolbarPreview.whenDrawn(), candidateBackgroundPreview.whenDrawn()]).catch(() => undefined)
      } else {
        await Promise.all([preview.rendered(), toolbarPreview.rendered(), candidateBackgroundPreview.rendered()]).catch(() => undefined)
      }
      if (appState.archive !== archive || !isEditing()) return false
      const snapshot = keyboardSnapshot()
      if (!snapshot) throw new Error("当前画布预览尚未就绪")
      let after: Uint8Array
      try {
        after = await canvasToPngBytes(snapshot, "无法生成预览图")
      } finally {
        snapshot.width = snapshot.height = 0
      }
      if (appState.archive !== archive || !isEditing()) return false
      await commitSkinPreview(archive, skinPreviewPath(archive), after, focused ? "generate-skin-preview" : undefined)
      return true
    })
  })

  const upload = Object.assign(element("button", "ui-button"), { type: "button", disabled: !editable })
  upload.dataset.variant = "quiet"
  upload.dataset.action = "upload-skin-preview"
  upload.append(createIcon("upload", 14), bytes ? "替换" : "上传")
  upload.addEventListener("click", () => {
    if (!isEditing() || appState.archive !== archive) return
    const focused = document.activeElement === upload
    skinPreviewOpen.oncancel = () => { skinPreviewOpen.onchange = null }
    skinPreviewOpen.onchange = () => {
      skinPreviewOpen.onchange = null
      const file = skinPreviewOpen.files?.[0]
      skinPreviewOpen.value = ""
      if (!file || appState.archive !== archive || !isEditing()) return
      const targetPath = skinPreviewPath(archive)
      void runFileOperation("上传效果预览图", async () => {
        const { after } = await prepareResourceImage(file, targetPath)
        if (appState.archive !== archive || !isEditing()) return false
        await commitSkinPreview(archive, targetPath, after, focused ? "upload-skin-preview" : undefined)
        return true
      })
    }
    skinPreviewOpen.click()
  })

  actions.append(generate, upload)
  root.append(stage, actions)
  return root
}

/** 各格式只提供自己的字段；皮肤信息共用设计中的分组顺序。 */
export function skinMetadataSections(rows: HTMLElement[]): HTMLElement[] {
  const keys = [
    ["基本", "name description author versioncode version skin_name skin_author skin_tip skin_version skin_version_self skin_contact skin_id tool_version"],
    ["兼容", "minimecode supportplatform style supportdarkmode skintype skinflags dark_mode platform core_ability skin_type supports-screens"],
    ["能力", "abilities supportpatch layoutsupport splitimage"],
  ] as const
  const groups = new Map<string, HTMLElement[]>([...keys.map(([label]) => [label, []] as [string, HTMLElement[]]), ["其他", []]])
  for (const row of rows) {
    const key = (row.dataset.documentKey ?? row.querySelector<HTMLElement>("[data-skin-field]")?.dataset.skinField ?? "").split(".").at(-1)!.toLowerCase()
    const label = keys.find(([, names]) => names.split(" ").includes(key))?.[0] ?? "其他"
    groups.get(label)!.push(row)
  }
  const previewCard = skinPreviewControl()
  if (previewCard) groups.get("基本")!.unshift(previewCard)
  return [...groups].flatMap(([label, fields]) => fields.length ? [section(label, fields)] : [])
}
