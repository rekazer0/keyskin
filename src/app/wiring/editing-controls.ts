import { source, keyboardFields, layoutActionButtons, preview, inspectorTabButtons, mobilePortraitQuery, activateSkinState, selectCandidateBar } from "../canvas-interaction"
import { type SourceEditorValueClick } from "../../lazy-source-editor.ts"
import { openSourceColorPicker, openSourceStyleDefinition, openSourceStylePicker, scheduleSourceSearch, closeSourceFind, findSourceMatch, openSourceFind, syncSourceFindBarOffset, replaceSourceMatches, updateInspectorView, toggleInspectorSource } from "../source-panel"
import { settingsWorkspace, sourceSearch, sourceSearchPrevious, sourceSearchNext, sourceFindToggle, sourceEditor, sourceReplaceToggle, sourceReplaceRow, sourceReplacement, sourceReplace, sourceReplaceAll, keyFields, toolbarFields, skinFields, gapFields, quickInspector, mobileKeyCopy, mobileKeyDelete, aiDesignPanel, aiDesignStatus, theme, orientation, mode, eventLog, modeChoiceButtons, mobileChoiceButtons, toggleGuides, skinState, panelScaleButton, replaceLayoutImageButton, adaptIos26Button, candidateArea, fontImportInput } from "../dom"
import { appState } from "../state"
import { resourceSourceToggle } from "../dom"
import { updateSelectedKey, updateKeyboard, updateToolbar, updateSkinInfo, populateKeyInspector } from "../key-inspector"
import { scrollSelectedSource } from "../config-context"
import { applyExactGap, applyLayoutAction, duplicateSelectedKeys, deleteSelectedKeys } from "../key-editing"
import { shouldClearMixedInput } from "../../mixed-input.ts"
import { updateDevicePreview, refreshPreview, setGuidesVisible } from "../preview-render"
import { setMobilePane, syncSegmentedControls, applyModeState, selectChoice, requestEditMode, showMissingThemeLayout } from "../mobile-layout"
import { loadAiWorkspace } from "../ai-workspace"
import { palmInspector, bdaEditor, sogouPreview } from "../format-modules"
import { preferredPath, createMissingVariant } from "../document-context"
import { renderFiles } from "../file-tree"
import { selectPreviewBoard } from "../navigation"
import { IniDocument } from "../../ini.ts"
import { populateTileInspector } from "../tile-editing-entry"
import { isEditing } from "../edit-history"
import { renderResourceInspector, renderStyleResourceDetail } from "../resource-entry"
import { runFileOperation, showError } from "../file-operations"
import { inspectorSourceToggle } from "../dom"
import { layoutConversionButton } from "../dom"
import { refreshLayoutOverview } from "../layout-overview-entry"

/** 源码编辑器、属性字段、主题与方向、资源与键盘图替换。只在启动时由 main.ts 按顺序调用一次。 */
export function wireEditingControls(): void {
  inspectorSourceToggle.addEventListener("click", () => toggleInspectorSource(populateKeyInspector))
  resourceSourceToggle.addEventListener("click", () => toggleInspectorSource(() => {
    if (appState.inspectorTab === "properties") void renderStyleResourceDetail()
  }))
  fontImportInput.addEventListener("change", () => {
    const file = fontImportInput.files?.[0]
    if (file) void import("../skin-fonts").then(({ importFontFile }) => importFontFile(file, fontImportInput.dataset.theme))
  })
  source.addEventListener("valueclick", (event) => {
    const detail = (event as CustomEvent<SourceEditorValueClick>).detail
    if (!detail || detail.kind === "action") return
    if (detail.kind === "color") openSourceColorPicker(detail)
    else if (detail.kind === "style" && detail.modifier) openSourceStyleDefinition(detail.value.replace(/^STYLE/i, ""))
    else if (detail.kind === "style") openSourceStylePicker(detail)
  })
  sourceSearch.addEventListener("input", () => {
    appState.sourceSearchIndex = sourceSearch.value.trim() ? 0 : -1
    scheduleSourceSearch()
  })
  sourceSearch.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      closeSourceFind()
      return
    }
    if (event.key !== "Enter") return
    event.preventDefault()
    findSourceMatch(event.shiftKey ? -1 : 1)
  })
  sourceSearchPrevious.addEventListener("click", () => findSourceMatch(-1))
  sourceSearchNext.addEventListener("click", () => findSourceMatch(1))
  sourceFindToggle.addEventListener("click", () => {
    if (appState.sourceFindVisible) closeSourceFind()
    else openSourceFind()
  })
  window.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") return
    if (!settingsWorkspace.hidden || !sourceEditor.getClientRects().length) return
    event.preventDefault()
    openSourceFind()
  })
  sourceReplaceToggle.addEventListener("click", () => {
    const expanded = sourceReplaceRow.hidden
    sourceReplaceRow.hidden = !expanded
    sourceReplaceToggle.setAttribute("aria-expanded", String(expanded))
    sourceReplaceToggle.title = sourceReplaceToggle.ariaLabel = expanded ? "收起替换" : "展开替换"
    syncSourceFindBarOffset()
    if (expanded) sourceReplacement.focus()
  })
  sourceReplace.addEventListener("click", () => replaceSourceMatches(false))
  sourceReplaceAll.addEventListener("click", () => replaceSourceMatches(true))
  sourceReplacement.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return
    event.preventDefault()
    replaceSourceMatches(event.metaKey || event.ctrlKey)
  })
  for (const field of keyFields) {
    field.addEventListener("input", () => {
      updateSelectedKey(field)
    })
  }
  for (const field of keyboardFields) {
    field.addEventListener("change", () => updateKeyboard(field))
  }
  for (const field of toolbarFields) {
    field.addEventListener("change", () => updateToolbar(field))
  }
  for (const field of skinFields) {
    field.addEventListener("change", () => updateSkinInfo(field))
  }
  for (const field of gapFields) {
    field.addEventListener("change", () => applyExactGap(field))
  }
  quickInspector.addEventListener("keydown", (event) => {
    const field = event.target
    if (!(field instanceof HTMLInputElement)) return
    if (!shouldClearMixedInput(event.key, field.placeholder, field.disabled)) return
    event.preventDefault()
    field.value = ""
    field.placeholder = ""
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
  for (const button of layoutActionButtons) {
    button.addEventListener("click", () => applyLayoutAction(button.dataset.layoutAction ?? ""))
  }
  mobileKeyCopy.addEventListener("click", () => duplicateSelectedKeys())
  mobileKeyDelete.addEventListener("click", () => deleteSelectedKeys())
  for (const button of inspectorTabButtons) {
    button.addEventListener("click", () => {
      const tab = button.dataset.inspectorTab
      appState.inspectorTab = tab === "source" ? "source" : tab === "ai" ? "ai" : "properties"
      if (mobilePortraitQuery.matches) setMobilePane("inspector")
      updateInspectorView()
      if (!quickInspector.hidden) populateKeyInspector()
      if (appState.inspectorTab === "source") scrollSelectedSource()
      if (!aiDesignPanel.hidden) {
        void loadAiWorkspace().then(ai => ai.ensureAiChat().catch(error => { aiDesignStatus.textContent = ai.aiDesignErrorMessage(error) }))
          .catch(error => { aiDesignStatus.textContent = String(error) })
      }
    })
  }
  for (const control of [theme, orientation]) {
    control.addEventListener("change", () => {
      const browsing = control === theme && appState.resourceConfigActive
      const archive = appState.archive
      const overviewPath = appState.layoutOverview?.path
      const shownPath = overviewPath ?? appState.layoutPath
      const otherOrientation = orientation.value === "port" ? "land" : "port"
      let path = preferredPath()
      // 切换外观或横竖屏时，搜狗皮肤停留在当前键盘（概览里选的可能不是 9 / 26 键）。
      if (appState.archive?.format === "ssf") {
        sogouPreview!.switchSsfPreviewLayout(path.replace(/[^/]+$/, shownPath.split("/").pop()!))
        refreshLayoutOverview()
        return
      }
      if (archive?.format === "sxi") {
        if (browsing && !palmInspector!.preferredPalmBoard()) orientation.value = otherOrientation
        palmInspector!.switchPalmLayout(control === theme && !browsing && !overviewPath, shownPath)
        refreshLayoutOverview()
        return
      }
      const shown = /^(light|dark)\/skin\/(port|land)\/([^/]+\.ini)$/i.exec(shownPath)
      const counterpart = shown && `${theme.value}/skin/${orientation.value}/${shown[3]}`
      if (control === theme && archive) {
        // 外观目录已就绪；在目标外观中选择可用布局，不补复制单个布局。
        const layouts = () => {
          if (archive.format === "bda") return bdaEditor!.bdaAvailableLayoutPaths()
          const prefix = `${theme.value}/skin/${orientation.value}/`
          return archive.names().filter(name => name.startsWith(prefix) && /^(?!gen\.ini$)[^/]+\.ini$/i.test(name.slice(prefix.length)))
        }
        let paths = layouts()
        if (counterpart && shown[1] !== theme.value && !paths.includes(counterpart) && !browsing && !overviewPath) {
          const target = theme.value
          theme.value = shown[1]
          updateDevicePreview()
          syncSegmentedControls()
          showMissingThemeLayout(target)
          return
        }
        if (!paths.length) {
          const previous = orientation.value
          orientation.value = otherOrientation
          paths = layouts()
          if (!paths.length) orientation.value = previous
        }
        path = counterpart && paths.includes(counterpart) ? counterpart : paths.includes(preferredPath()) ? preferredPath() : paths[0] ?? path
        if (!paths.length) renderFiles()
      } else {
        if (overviewPath && counterpart && (archive?.format === "bda"
          ? bdaEditor?.bdaAvailableLayoutPaths().includes(counterpart) : archive?.names().includes(counterpart))) path = counterpart
        if (!createMissingVariant(path)) return
      }
      let selected = false
      if (appState.archive?.format === "bda") {
        renderFiles()
        if (bdaEditor?.bdaAvailableLayoutPaths().includes(path)) {
          selectPreviewBoard(path, true)
          selected = true
        }
      } else if (appState.archive?.names().includes(path)) {
        appState.layoutPath = path
        appState.layoutDocument = IniDocument.parse(appState.archive.getText(path))
        appState.selectedKeySections = []
        preview.setSelected([])
        renderFiles()
        selectPreviewBoard(path, true)
        selected = true
      }
      updateDevicePreview()
      syncSegmentedControls()
      if (!selected) refreshPreview()
      refreshLayoutOverview()
    })
  }
  mode.addEventListener("change", () => {
    applyModeState()
    if (appState.resourceConfigActive) {
      renderResourceInspector()
      if (appState.resourceInspectorMode === "style" && appState.selectedStyleID) void renderStyleResourceDetail()
      populateTileInspector()
    }
    else populateKeyInspector()
    eventLog.textContent = ""
  })
  // 只读表单里的禁用控件仍接收指针（components.css），点击统一提示切换模式。
  document.addEventListener("pointerdown", (event) => {
    const target = event.target instanceof Element ? event.target.closest(":disabled") : null
    if (!target?.closest('.ui-form[data-readonly="true"]')) return
    event.preventDefault()
    requestEditMode()
  })
  for (const button of modeChoiceButtons) {
    button.addEventListener("click", () => selectChoice(mode, button.dataset.modeChoice ?? "preview"))
  }
  for (const button of mobileChoiceButtons) {
    button.addEventListener("click", () => {
      const choice = button.dataset.mobileChoice
      const select = choice === "mode" ? mode : choice === "theme" ? theme : orientation
      const values = Array.from(select.options).map((option) => option.value)
      const next = values[(values.indexOf(select.value) + 1) % values.length]
      selectChoice(select, next)
    })
  }
  toggleGuides.addEventListener("click", () => setGuidesVisible(!appState.guidesVisible))
  skinState.addEventListener("change", () => {
    const state = skinState.value ? Number(skinState.value) : undefined
    activateSkinState(state)
  })
  panelScaleButton.addEventListener("click", () => {
    const archive = appState.archive
    void import("../panel-copy").then(module => {
      if (archive === appState.archive) module.openPanelCopyDialog()
    }).catch(error => showError(error, "加载面板复制"))
  })
  replaceLayoutImageButton.addEventListener("click", () => {
    const archive = appState.archive
    void import("../layout-image-dialog").then(({ openLayoutImageDialog }) => {
      if (archive === appState.archive) openLayoutImageDialog()
    }).catch(error => showError(error, "加载替换键盘样式"))
  })
  layoutConversionButton.addEventListener("click", () => {
    const archive = appState.archive
    void import("../layout-conversion").then(({ openLayoutConversionDialog }) => {
      if (archive === appState.archive) openLayoutConversionDialog()
    }).catch(error => showError(error, "加载布局转换"))
  })
  // 适配走撤销栈，不再确认（DESIGN.md §7）。
  adaptIos26Button.addEventListener("click", () => void runFileOperation("适配 iOS 26", async () => (await import("../ios26-action")).adaptArchiveForIos26()))
  candidateArea.addEventListener("keydown", (event) => {
    if (event.target instanceof HTMLElement && event.target.id === "candidate-input" && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault()
      event.target.click()
    }
  })
  candidateArea.addEventListener("click", (event) => {
    if (!isEditing()) return
    if (event.target instanceof Element && event.target.closest("#toolbar-preview")) return
    const inputRegion = event.target instanceof Element && Boolean(event.target.closest("#candidate-input"))
    if (inputRegion) appState.textStyleTarget = "input"
    selectCandidateBar(inputRegion)
  })
}
