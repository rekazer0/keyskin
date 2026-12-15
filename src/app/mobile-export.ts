import { normalizedSkinName, renameDocument } from "./document-name"
import { stripSkinExtension } from "./skin-path"
import { exportTargets, isAndroidTauri, mobileLayoutQuery } from "./canvas-interaction"
import { $, mobileShareButton, systemShareButton, shareDialog, mobileExportFormats, documentName, adbShareButton, saveButton, fileOperationDialog, fileOperationClose, shareTitle, shareDocumentName, mobileShareName, shareDocumentFormat, shareAdbAction, shareExport, shareExportPsd, shareDesignHint, shareExportName, shareResourceCheck } from "./dom"
import { currentExportFormat, saveArchive } from "./archive-io"
import { showError, runFileOperation } from "./file-operations"
import { shareArchiveToMobile } from "./system-share"
import { type ExportFormat, exportName, skinFileName } from "../export.ts"
import type { BdaPlatform } from "../bda-platform.ts"
import { skinPlatform } from "./document-context"
import { appState } from "./state"
import { disclosure, element } from "../dom-element.ts"
import { createIcon } from "../icons.ts"
import { closeDialog, isDialogClosing } from "../motion"
import { bindDialog } from "../dialog.ts"
import { openResourceInventory, resourcePreflight } from "./resource-inventory"
import { inspectSkin } from "../skin-preflight.ts"
import { flushNumberInputWheel } from "../number-input-wheel.ts"
import { commitTextChanges } from "./edit-history"

export function openShareDialog(focusExport = false): void {
  if (shareDialog.open || !appState.archive) return
  wireMobileExport()
  shareDialog.showModal()
  shareDialog.dataset.focusExport = String(focusExport)
  shareTitle.focus({ preventScroll: true })
}

function setupFormatCheck() {
  const title = Object.assign(element("h3"), { textContent: "格式检查", id: "share-format-check-title" })
  const status = Object.assign(element("p", "ui-field-note"), { tabIndex: -1 })
  status.setAttribute("role", "status")
  const resources = element("p", "ui-field-note")
  const list = element("ul")
  list.setAttribute("role", "list")
  const details = disclosure("", list)
  const disclosureLabel = element("span")
  const total = element("span", "ui-badge")
  total.dataset.variant = "pill"
  details.querySelector("summary")!.append(disclosureLabel, total)
  const repair = Object.assign(element("button", "ui-button"), { type: "button", textContent: "一键修复", hidden: true })
  const inventory = Object.assign(element("button", "ui-button"), { type: "button", textContent: "查看资源清单" })
  inventory.dataset.variant = "quiet"
  inventory.addEventListener("click", openResourceInventory)
  const header = element("div")
  header.append(title, status, resources)
  shareResourceCheck.append(header, repair, inventory, details)

  const inspect = (archive: NonNullable<typeof appState.archive>) => {
    const { issues, changes } = inspectSkin(archive)
    try {
      const check = resourcePreflight()
      resources.textContent = check.supported
        ? `当前样式表的资源检查 · ${check.missing.length} 项缺失引用 · ${check.unused} 个未使用样式`
        : "资源检查范围：不含此格式的资源引用"
      for (const text of check.missing) issues.push({ location: "资源引用", message: text, fixable: false })
    } catch {
      resources.textContent = ""
      issues.push({ location: "资源引用", message: "资源检查未完成，需手动核对", fixable: false })
    }
    return { issues, changes }
  }
  const feedback = (message: string, state: "ok" | "warn" | "error") => {
    status.replaceChildren(createIcon(state === "ok" ? "circle-check" : "circle-alert"), document.createTextNode(message))
    status.dataset.state = state
  }
  type Issue = ReturnType<typeof inspect>["issues"][number]
  let rows: { issue: Issue; state: string }[] = []
  const renderDetails = () => {
    const panel = document.createDocumentFragment()
    if (details.open) for (const { issue, state } of rows) {
      const item = element("li")
      const label = Object.assign(element("span", "ui-badge"), { textContent: state })
      label.dataset.variant = "pill"
      item.append(Object.assign(element("span"), { textContent: issue.message }), label,
        Object.assign(element("small", "ui-field-note"), { textContent: issue.location }))
      panel.append(item)
    }
    list.replaceChildren(panel)
  }
  details.addEventListener("toggle", renderDetails)
  const render = ({ issues, changes }: ReturnType<typeof inspect>, fixed: Issue[] = []) => {
    const count = issues.filter(issue => issue.fixable).length
    feedback(issues.length ? `当前项目发现 ${issues.length} 项问题 · ${count} 项可自动修复` : "当前项目检查通过 · 未发现问题", issues.length ? "warn" : "ok")
    repair.hidden = !changes.length
    rows = [...issues.map(issue => ({ issue, state: issue.fixable ? "可自动修复" : "需手动处理" })),
      ...fixed.map(issue => ({ issue, state: "已修复" }))]
    details.hidden = !rows.length
    disclosureLabel.textContent = fixed.length ? "查看修复详情" : "查看问题详情"
    total.textContent = String(rows.length)
    renderDetails()
  }
  const check = () => {
    details.open = false
    repair.hidden = details.hidden = true
    resources.textContent = ""
    try {
      flushNumberInputWheel()
      if (appState.archive) render(inspect(appState.archive))
    } catch {
      feedback("格式检查失败，无法确认当前文件状态", "error")
    }
  }
  repair.addEventListener("click", () => {
    const archive = appState.archive
    if (!archive || appState.fileOperationRunning) return
    try {
      const before = inspect(archive)
      if (!before.changes.length) {
        render(before)
        feedback(before.issues.length ? `没有可自动修复的问题 · 剩余 ${before.issues.length} 项需手动处理` : "重新检查通过 · 无需修复", before.issues.length ? "warn" : "ok")
        return
      }
      commitTextChanges(before.changes)
      const after = inspect(archive)
      const remaining = new Set(after.issues.map(issue => `${issue.location}\0${issue.message}`))
      const fixed = before.issues.filter(issue => issue.fixable && !remaining.has(`${issue.location}\0${issue.message}`))
      render(after, fixed)
      if (!fixed.length || before.changes.some(change => archive.getText(change.path) !== change.after)) {
        feedback(`修复失败 · 复查剩余 ${after.issues.length} 项问题`, "error")
      } else if (after.issues.length) {
        feedback(`部分修复 · 已修复 ${fixed.length} 项 · 复查剩余 ${after.issues.length} 项`, "warn")
      } else {
        feedback(`修复成功 · 已修复 ${fixed.length} 项 · 复查通过`, "ok")
      }
    } catch {
      feedback("修复失败 · 无法确认复查结果，请重新打开弹窗检查", "error")
    } finally {
      status.focus({ preventScroll: true })
    }
  })
  return { check, sync: () => { repair.disabled = inventory.disabled = appState.fileOperationRunning } }
}

let wired = false
function wireMobileExport(): void {
  if (wired) return
  wired = true
  const shareHint = mobileShareButton.closest(".ui-share-action")!.querySelector("small")!
  const systemShareRow = systemShareButton.closest<HTMLElement>(".ui-share-action")!
  const supportedHint = shareHint.textContent
  const designHint = shareDesignHint.textContent
  const formatCheck = setupFormatCheck()
  const submit = shareExport
  const exportDetails = $("#share-export-details")
  let bdaChoice = ""
  const currentChoice = () => currentExportFormat() === "bda" ? bdaChoice : currentExportFormat()
  const selected = () => mobileExportFormats.find(input => input.checked)
  const syncName = () => {
    shareDocumentName.hidden = mobileLayoutQuery.matches
    mobileShareName.hidden = !mobileLayoutQuery.matches
    mobileShareName.value = stripSkinExtension(documentName.textContent ?? "")
  }
  mobileLayoutQuery.addEventListener("change", syncName)
  mobileShareName.addEventListener("keydown", event => {
    if (event.isComposing || event.key !== "Enter" && event.key !== "Escape") return
    event.preventDefault()
    if (event.key === "Escape") syncName()
    mobileShareName.blur()
  })
  mobileShareName.addEventListener("blur", () => {
    if (mobileShareName.value !== stripSkinExtension(documentName.textContent ?? "")) renameDocument(mobileShareName.value)
    syncName()
    syncExportName()
  })
  // iOS 上轻点操作按钮不一定会先让输入框失焦。
  shareDialog.addEventListener("click", event => {
    if ((event.target as Element).closest("button")) mobileShareName.blur()
  }, true)
  const syncExportName = () => {
    const format = selected()?.dataset.exportFormat as ExportFormat | undefined
    const name = mobileShareName.hidden ? "" : normalizedSkinName(mobileShareName.value)
    shareExportName.textContent = !format || exportDetails.hidden ? ""
      : name ? skinFileName(name, format) : exportName(documentName.textContent ?? "皮肤", format)
  }
  mobileShareName.addEventListener("input", syncExportName)
  const syncSelection = () => {
    const input = selected()
    for (const choice of mobileExportFormats) choice.closest("label")!.toggleAttribute("data-checked", choice === input)
    const exporting = shareDialog.open && !!input && input.value !== currentChoice()
    saveButton.hidden = exporting
    exportDetails.hidden = !exporting
    submit.hidden = !shareDialog.open
    submit.disabled = saveButton.disabled || !!input?.disabled
    systemShareButton.disabled = saveButton.disabled || !!input?.disabled
    if (exporting) submit.dataset.variant = "primary"
    else delete submit.dataset.variant
    syncExportName()
  }
  const sync = () => {
    for (const button of shareDialog.querySelectorAll<HTMLButtonElement>(".ui-share-content > .ui-dialog-header button")) button.disabled = appState.fileOperationRunning
    formatCheck.sync()
    const format = appState.archive?.format
    const designUnsupported = format === "it" || format === "itx"
    shareExportPsd.disabled = !format || designUnsupported || appState.fileOperationRunning
    shareDesignHint.textContent = designUnsupported ? "暂不支持讯飞布局导出" : designHint
    for (const input of exportTargets) input.closest("label")!.setAttribute("aria-disabled", String(input.disabled))
    shareAdbAction.hidden = adbShareButton.hidden
    shareDocumentName.textContent = documentName.textContent
    if (document.activeElement !== mobileShareName) syncName()
    shareDocumentFormat.textContent = appState.archive?.format.toUpperCase() ?? ""
    syncSelection()
  }
  const observer = new MutationObserver(sync)
  for (const input of [...exportTargets, adbShareButton]) observer.observe(input, { attributes: true, attributeFilter: ["disabled", "hidden"] })
  observer.observe(documentName, { childList: true, characterData: true, subtree: true })
  const operationOpen = () => shareDialog.contains(fileOperationDialog) && fileOperationDialog.open
  new MutationObserver(() => shareDialog.toggleAttribute("data-share-operation", operationOpen()))
    .observe(fileOperationDialog, { attributes: true, attributeFilter: ["open"] })
  fileOperationDialog.addEventListener("close", () => {
    if (shareDialog.open && shareDialog.contains(fileOperationDialog) && !appState.fileOperationRunning) {
      shareTitle.focus({ preventScroll: true })
    }
  })
  const close = () => {
    if (operationOpen() && !isDialogClosing(fileOperationDialog)) {
      if (!fileOperationClose.disabled) void closeDialog(fileOperationDialog).then(() => shareTitle.focus({ preventScroll: true }))
    } else if (!appState.fileOperationRunning) void closeDialog(shareDialog)
  }
  bindDialog(shareDialog, close)
  shareDialog.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !operationOpen()) return
    event.preventDefault()
    close()
  })
  // 「系统分享」把「格式」里选中的格式交给系统分享面板，不做平台限制。
  systemShareButton.addEventListener("click", () => {
    if (systemShareButton.disabled) return
    const input = selected()
    const format = (input?.dataset.exportFormat as ExportFormat | undefined) ?? currentExportFormat()
    const platform = input?.dataset.bdaPlatform as Exclude<BdaPlatform, "unknown"> | undefined
    void runFileOperation("系统分享", () => shareArchiveToMobile(format, platform))
  })
  new MutationObserver(() => {
    if (!shareDialog.open) { syncSelection(); return }
    mobileShareButton.hidden = !isAndroidTauri() && typeof navigator.share !== "function"
    shareHint.textContent = mobileShareButton.hidden ? "当前环境不支持系统分享，可使用保存或另存为。" : supportedHint
    // 「系统分享」没有可替代的说明，环境不支持时整行隐藏。
    systemShareRow.hidden = mobileShareButton.hidden
    bdaChoice = appState.archive?.format === "bda" ? `bda:${skinPlatform(appState.archive)}` : ""
    const current = currentChoice()
    for (const input of mobileExportFormats) input.checked = input.value === current
    formatCheck.check()
    shareDialog.querySelector(".ui-dialog-body")!.scrollTop = 0
    sync()
    if (!appState.fileOperationRunning) {
      const focus = shareDialog.dataset.focusExport === "true" ? selected() : saveButton
      focus?.focus({ preventScroll: true })
    }
  }).observe(shareDialog, { attributes: true, attributeFilter: ["open"] })
  shareExportPsd.addEventListener("click", () => {
    void import("./design-export-dialog").then(({ openDesignExportDialog }) => {
      if (shareDialog.open && !appState.fileOperationRunning && !document.querySelector('dialog[aria-label="导出 PSD 设计稿"][open]')) openDesignExportDialog()
    }).catch(error => showError(error, "读取 PSD 布局"))
  })
  submit.addEventListener("click", () => {
    if (submit.disabled) return
    const input = selected()
    const format = (input?.dataset.exportFormat as ExportFormat | undefined) ?? currentExportFormat()
    const platform = input?.dataset.bdaPlatform as Exclude<BdaPlatform, "unknown"> | undefined
    const targetPlatform = input?.value === currentChoice() ? undefined : platform
    void runFileOperation("另存为", () => saveArchive(true, format, targetPlatform))
  })
  const activateFormat = () => (selected()?.value === currentChoice() ? saveButton : submit).click()
  for (const input of mobileExportFormats) {
    input.addEventListener("change", syncSelection)
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter") return
      event.preventDefault()
      activateFormat()
    })
    input.closest("label")!.addEventListener("dblclick", activateFormat)
  }
  new ResizeObserver(() => {
    if (fileOperationDialog.open && fileOperationDialog.dataset.inline === "true" && appState.fileOperationRunning) {
      fileOperationDialog.scrollIntoView({ block: "nearest" })
    }
  }).observe(fileOperationDialog)
  sync()
}
