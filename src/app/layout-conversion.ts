import { actionButton, element, iconButton, selectControl } from "../dom-element.ts"
import { closeDialog } from "../motion.ts"
import { createDialog } from "../dialog.ts"
import type { SkinArchive } from "../skin.ts"
import { MAX_ARCHIVE_BYTES } from "../skin-zip.ts"
import { conversionLayoutPaths, convertLayout, readConversionLayout } from "../layout-conversion.ts"
import { sxiAddressPointer } from "../palm/sxi-json.ts"
import { palmBoardLabel } from "../palm/palm-labels.ts"
import { boardFileName } from "../palm/sxi-layout.ts"
import { confirmDeletion } from "./ask.ts"
import { deleteLayoutTemplate, layoutTemplates, loadLayoutTemplate, saveLayoutTemplate, type LayoutTemplate } from "../layout-templates.ts"
import { source } from "./canvas-interaction"
import { commitText, commitTextChanges, isEditing } from "./edit-history"
import { showStatus } from "./file-operations"
import { layoutLabel } from "./file-tree"
import { appState } from "./state"
import { refreshSxiDocument } from "./sxi-documents"

function layoutName(path: string): string {
  const pointer = sxiAddressPointer(path)
  return pointer ? palmBoardLabel(pointer[3]) : path.endsWith("/py_18.ini") ? "拼音 18 键" : layoutLabel(path.split("/").pop()!)
}

export function openLayoutConversionDialog(): void {
  const archive = appState.archive
  const path = appState.layoutPath
  if (!archive || !["bds", "bdi", "sxi"].includes(archive.format) || !isEditing() || appState.fileOperationRunning) return
  source.commit()
  try { readConversionLayout(archive, path) } catch (reason) {
    showStatus(reason instanceof Error ? reason.message : String(reason))
    return
  }
  let request = 0
  const { dialog, form, body, footer, focusDefault } = createDialog({
    id: "layout-conversion-dialog",
    title: "布局转换",
    subtitle: `当前布局：${layoutName(path)}`,
    size: "sm",
    formClass: "ui-form",
  })
  dialog.querySelector(".ui-dialog-header p")!.className = "ui-field-note"
  const { root: templateField, select: templates } = selectControl([], { id: "layout-conversion-template", disabled: true })
  const templateLabel = element("label", "ui-field")
  templateLabel.append(Object.assign(element("span"), { textContent: "模板" }), templateField)
  const file = element("input")
  file.type = "file"
  file.id = "layout-conversion-file"
  file.accept = ".bds,.bdi,.sxi"
  file.hidden = true
  const upload = actionButton("上传模板…", { onClick: () => file.click() })
  const remove = iconButton("trash-2", "删除模板")
  remove.id = "layout-conversion-delete"
  remove.disabled = true
  const actions = element("div", "ui-list-toolbar")
  actions.append(upload, remove)
  const label = element("label", "ui-field")
  const { root: layoutField, select } = selectControl([], { id: "layout-conversion-layout", disabled: true })
  label.append(Object.assign(element("span"), { textContent: "布局" }), layoutField)
  const summary = element("p", "ui-field-note")
  summary.setAttribute("aria-live", "polite")
  summary.textContent = ""
  const scope = element("p", "ui-field-note")
  scope.textContent = "仅替换当前布局，保留皮肤外观。"
  scope.title = "模板保存在本机，重启后仍可使用。横竖屏自动匹配，尺寸随当前布局适配。"
  const error = element("p", "ui-field-error")
  error.setAttribute("role", "alert")
  const cancel = actionButton("取消", { onClick: () => void closeDialog(dialog, "cancel") })
  const apply = actionButton("更换布局", { type: "submit", variant: "primary", disabled: true })
  apply.id = "layout-conversion-apply"
  footer.append(cancel, apply)
  body.append(templateLabel, actions, file, label, summary, scope, error)
  let template: SkinArchive | undefined
  let library: LayoutTemplate[] = []
  const validTarget = () => archive === appState.archive && path === appState.layoutPath && isEditing() && !appState.fileOperationRunning
  const update = () => {
    apply.disabled = true
    error.textContent = ""
    if (!template || !select.value) return
    try {
      if (!validTarget()) throw new Error("当前布局已变化，请关闭后重新打开布局转换")
      const chosen = readConversionLayout(template, select.value)
      convertLayout(archive, path, template, select.value)
      const letters = chosen.keys.filter(key => /^[a-z]$/i.test(key.actions.CENTER)).length
      const count = chosen.keys.some(key => key.letters) ? `${letters} 个字母键 + ${chosen.keys.length - letters} 个功能键` : `${chosen.keys.length} 个按键`
      summary.textContent = `${label.hidden ? `${layoutName(select.value)} · ` : ""}${count}`
      apply.disabled = false
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason)
    }
  }
  select.addEventListener("change", update)
  const refreshLibrary = async (id = templates.value) => {
    library = await layoutTemplates()
    templates.replaceChildren(...library.map(item => new Option(`${item.name}${item.builtin ? "（内置）" : ""}`, item.id)))
    templates.value = library.some(item => item.id === id) ? id : library[0].id
    templates.disabled = false
  }
  const load = async () => {
    const ticket = ++request
    const item = library.find(item => item.id === templates.value)
    template = undefined
    apply.disabled = true
    select.disabled = true
    remove.disabled = true
    select.replaceChildren()
    summary.textContent = ""
    error.textContent = ""
    if (!item) return
    try {
      const opened = await loadLayoutTemplate(item.id)
      if (ticket !== request || !dialog.open) return
      template = opened
      for (const option of conversionLayoutPaths(opened, path)) select.add(new Option(layoutName(option), option))
      label.hidden = select.options.length <= 1
      const filename = (path: string) => {
        const pointer = sxiAddressPointer(path)
        return pointer ? boardFileName(pointer[3]) : path.split("/").pop()
      }
      const paths = [...select.options].map(option => option.value)
      const score = (candidate: string) => Number(filename(candidate) === filename(path)) * 4 + Number(layoutName(candidate) === layoutName(path)) * 2
      select.value = paths.includes(path) ? path : [...paths].sort((a, b) => score(b) - score(a))[0]
      select.disabled = false
      update()
    } catch (reason) {
      if (ticket === request && dialog.open) error.textContent = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (ticket === request) {
        remove.disabled = item.builtin
        remove.title = item.builtin ? "内置模板不可删除" : "删除模板"
      }
    }
  }
  templates.addEventListener("change", () => void load())
  remove.addEventListener("click", () => {
    const item = library.find(item => item.id === templates.value)
    if (!item || item.builtin) return
    void (async () => {
      if (!await confirmDeletion("删除布局模板？", `“${item.name}”将从本机删除，已转换的布局不受影响。`)) return
      remove.disabled = true
      try {
        await deleteLayoutTemplate(item.id)
        if (!dialog.open) return
        await refreshLibrary()
        await load()
      } catch (reason) {
        error.textContent = reason instanceof Error ? reason.message : String(reason)
        remove.disabled = false
      }
    })()
  })
  file.addEventListener("change", () => {
    const chosen = file.files?.[0]
    file.value = ""
    if (!chosen) return
    const ticket = ++request
    template = undefined
    apply.disabled = true
    select.disabled = true
    select.replaceChildren()
    error.textContent = ""
    upload.disabled = true
    templates.disabled = true
    remove.disabled = true
    summary.textContent = chosen.name
    void (async () => {
      try {
        if (chosen.size > MAX_ARCHIVE_BYTES) throw new Error("模板文件超过 64 MB")
        const item = await saveLayoutTemplate(chosen.name, new Uint8Array(await chosen.arrayBuffer()))
        if (ticket !== request || !dialog.open) return
        await refreshLibrary(item.id)
        await load()
        showStatus("布局模板已保存到本机")
      } catch (reason) {
        if (ticket === request && dialog.open) error.textContent = reason instanceof Error ? reason.message : String(reason)
      } finally {
        upload.disabled = false
        templates.disabled = false
      }
    })()
  })
  form.addEventListener("submit", event => {
    event.preventDefault()
    if (apply.disabled || !template) return
    apply.disabled = true
    try {
      if (!validTarget()) throw new Error("当前布局已变化，请关闭后重新打开布局转换")
      source.commit()
      const change = convertLayout(archive, path, template, select.value)
      appState.selectedKeySections = []
      if (archive.format === "sxi") {
        commitText(change.path, change.before, change.after)
        refreshSxiDocument()
      } else commitTextChanges([change, ...change.styles ? [change.styles] : []])
      showStatus(`已更换${layoutName(path)}的布局，可撤销`)
      void closeDialog(dialog, "apply")
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason)
      apply.disabled = !validTarget()
    }
  })
  dialog.addEventListener("close", () => { request++ }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  focusDefault()
  const initialRequest = ++request
  void refreshLibrary().then(() => { if (initialRequest === request && dialog.open) return load() }).catch(reason => {
    error.textContent = reason instanceof Error ? reason.message : String(reason)
  })
}
