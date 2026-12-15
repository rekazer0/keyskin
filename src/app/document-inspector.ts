import { bdaEditor, sogouInspector, palmInspector, legacyInspector } from "./format-modules"
import { element } from "../dom-element.ts"
import { sourceKeyLabels } from "../config-labels.ts"
import { baiduInspectorEntries, baiduInspectorTuple } from "../baidu-inspector-fields.ts"
import { visualResolver, textDocument } from "./document-context"
import { documentFields, documentFieldsGroup, skinFields, toolbarFields, bdaConfigFields, bdaConfigFieldsGroup, theme, orientation } from "./dom"
import { appState } from "./state"
import { inspectorPreviewLayer, preview } from "./canvas-interaction"
import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
import type { PreviewItem } from "../preview-items.ts"
import { isListCell } from "../layout.ts"
import { isToolbarPath, effectiveToolbarSections, isSkinInfoPath, setSourceValue, effectiveKeySection, currentSkinState, genConfigPath } from "./config-context"
import { IniDocument } from "../ini.ts"
import { candidateBarBackgroundStyle } from "../candidate-style.ts"
import { resolvePanelBackgroundStyle } from "../keyboard.ts"
import { cachedIniDocument } from "./style-document"
import { commitTextChanges, commitText, updateDirty, isEditing, commitBytes } from "./edit-history"
import { inputBarInKeyboard, refreshPreview } from "./preview-render"
import { isStyleReferenceKey, openBdaStyleReferencePicker, layoutAnimationFields } from "./style-references"
import { updateBdaRefs, updateSelectedBdaPanelProperty, updateBdaAppearanceStyleRef } from "./key-inspector"
import { openImageResourceChooser, replaceBdaStyleImage } from "./resource-entry"
import { configField } from "./config-value-control"
import { field, mountToolbarIconSection, section, type FieldSpec } from "./property-rows"
import { keySoundSample } from "./style-card-preview"
import { soundResourcePaths, soundPathForFilename } from "../sound-paths.ts"
import { syncMobileInspectorGroups } from "./mobile-layout"
import { baiduOpeningAnimationSettings } from "./baidu-opening-inspector"
import { canConfigureOpeningAnimation } from "./opening-animation-entry"

const documentFieldLabels: Record<string, string> = {
  BACK_STYLE: "背景样式",
  FORE_STYLE: "前景样式",
  CELL_STYLE: "单元格样式",
  VIEW_RECT: "显示区域",
  PADDING: "内边距",
  SIZE: "尺寸",
  TYPE: "类型",
  LAYOUT_NAME: "布局",
  Name: "名称",
  Description: "描述",
  Author: "作者",
  VersionCode: "版本号",
  MinImeCode: "最低输入法版本",
  SupportPlatform: "支持平台",
  SupportDarkMode: "支持深色模式",
  Style: "皮肤风格",
  SkinType: "加载主题",
  SkinFlags: "半屏手写高度",
  Abilities: "功能标识",
  SupportPatch: "动态补丁支持",
  CoupleSkinName: "配套皮肤名",
  AtomSkinName: "主题目录",
  KEY_NUM: "按键数",
  TIP_NUM: "补丁数量",
  LIST_NUM: "列表数量",
  LIST_ORDER: "列表排列方向",
  CELL_SIZE: "单元格尺寸",
  GRID: "网格",
  POS: "位置",
  NO_BLUR: "精确输入",
  OFFSET_NUM: "偏移数量",
  INPUT_STYLE: "输入码样式",
  SCAND_STYLE: "云输入样式",
  FONT_NAME: "字体名称",
  FONT_SIZE: "字号",
  FONT_WEIGHT: "字重",
  FONT_CLEARTYPE: "字体平滑",
  NM_COLOR: "正常颜色",
  HL_COLOR: "按下颜色",
  LIST_LEVEL: "列表层级",
  SHOW: "显示内容",
  INFO: "说明",
  ANIM_STYLE: "整键动画",
  PRESS_ANIM: "按下动画",
  RELEASE_ANIM: "松开动画",
  HIDE_ANIM: "隐藏动画",
  FIRST_PRESS_PANEL_ANIM: "首次按下面板动画",
  SHOW_ANIM: "显示动画",
  EVENT1: "动画事件",
  // 以下键只出现在文档配置节（LIST / BAR / SWITCH / CAND / ICON…），此前都显示为英文原名。
  NAMES: "列表名称",
  VALUES: "列表值",
  NAME: "事件名称",
  VERSION: "二次元 Logo",
  TEXT_STYLE: "图标文字颜色样式",
  BACK_ANIM_STYLE: "背景动画样式",
  FORE_ANIM_STYLE: "前景动画样式",
  PRESS_STYLE: "按下效果",
  HW_FORE_STYLE: "手写笔刷颜色样式",
  ANIM_LEVEL: "动画显示层级",
  ICON_NUM: "图标数量",
  ICON_INDEX: "图标序号",
  BACK_ICON: "背景图标",
  ARROW_ICON: "箭头图标",
  ICON_UP: "上滑气泡图标",
  ICON_DN: "下滑气泡图标",
  ICON_LT: "左滑气泡图标",
  ICON_RT: "右滑气泡图标",
  ANCHOR_TYPE: "锚点类型",
  PERSIST: "显示时机",
  CELL_W: "候选字间距",
  FIRST_GAP: "首项间距",
  MORE_W: "更多候选宽度",
  MASK_STYLE: "遮罩样式",
  SCROLL_STYLE: "滚动条样式",
  PANEL_BACK_STYLE_INDEX: "面板背景样式",
  TAB_BACK_STYLE_INDEX: "标签背景样式",
  TEXT_STYLE_INDEX: "文字样式",
  BOTTOM_LINE: "底部线条",
  SYMBOL_FULL_SCREEN: "符号全屏",
  NML_BACK_STYLE: "正常背景样式",
  SEL_BACK_STYLE: "选中背景样式",
  NML_FONT_STYLE: "正常文字样式",
  SEL_FONT_STYLE: "选中文字样式",
  HLINE_STYLE: "横线样式",
  VLINE_STYLE: "竖线样式",
  SCROLL_SIDE: "滚动条位置",
  SYM_LAYOUT: "符号面板布局",
  EVENT_NUM: "事件数量",
  IDLE_TIME: "屏保触发时间",
  FIX_SIZE: "图标固定大小",
}

const documentSectionLabels: Record<string, string> = {
  PANEL: "面板",
  INPUT: "输入区",
  CAND: "候选栏",
  SCAND: "云输入栏",
  HINT: "气泡",
  MORE: "更多面板",
  LOGO: "Logo 菜单",
  EMOJI: "表情面板",
  GLOBAL: "全局设置",
  // SWITCH / BAR / LIST 等文档分区此前会显示为英文原名。
  LIST: "列表",
  BAR: "长按气泡",
  SWITCH: "工具栏",
  TAB: "标签",
  DRAW: "拖拉气泡",
  VIEWSTATE: "视图状态",
}

/** 成对数值的前缀，与按键布局区的 X / Y / W / H 一致。 */
const documentPairAffixes: Record<string, [string, string]> = {
  SIZE: ["W", "H"],
  POS: ["X", "Y"],
  CELL_SIZE: ["W", "H"],
  FIX_SIZE: ["W", "H"],
  GRID: ["W", "H"],
}

const SWITCH_STYLE_KEYS = ["NML_BACK_STYLE", "SEL_BACK_STYLE", "NML_FONT_STYLE", "SEL_FONT_STYLE"]

/** X,Y,W,H 拆成「位置」「尺寸」两行（DESIGN.md §10）。 */
const documentRectFields = new Set(["VIEW_RECT", "NON_SPLIT_PANEL_REGION"])
/** 四边存储序是 左,上,右,下；显示一律 ↑ → ↓ ←。 */
const EDGE_ORDER = [1, 2, 3, 0]

const documentNumericFields = new Set([
  "KEY_NUM", "TIP_NUM", "LIST_NUM", "OFFSET_NUM", "ANIM_NUM", "BUILD_NUM",
  "REPEAT_CNT", "FONT_SIZE", "FONT_WEIGHT", "BORDER_SIZE", "STYLE_NUM", "TILE_NUM", "VERSION",
  "CELL_W", "FIRST_GAP", "MORE_W", "ICON_NUM", "ICON_INDEX", "EVENT_NUM", "ANCHOR_TYPE",
  "PERSIST", "SCROLL_SIDE", "HINT_TYPE", "ANIM_LEVEL", "HOLDFLAG", "IDLE_TIME",
  "BOTTOM_LINE",
])

/** number 输入框会清空非数字值，只有纯数字才切换到数字类型。 */
function looksNumeric(value: string): boolean {
  return /^-?\d+(?:\.\d+)?$/.test(value.trim())
}

/** MORE.SYM_LAYOUT 这类键按 id 绑定布局文件，沿用侧边栏使用的布局名称。 */
const layoutIDLabels: Record<string, string> = {
  bh: "笔画键盘",
  def_9: "五笔 9 键",
  def_26: "五笔 26 键",
  py_9: "拼音 9 键",
  py_26: "拼音 26 键",
  en_9: "英文 9 键",
  en_9s: "英文 9 键 Shift",
  en_9_h: "英文 9 键（加高）",
  en_9s_h: "英文 9 键 Shift（加高）",
  en_26: "英文 26 键",
  en_26s: "英文 26 键 Shift",
  num_9: "数字键盘",
  num_9_h: "数字键盘（加高）",
  num_26: "26 键数字键盘",
  num2: "数字键盘 2",
  symbol: "符号面板",
  symbol_h: "符号面板（加高）",
  sym_26_cn: "中文 26 键符号",
  sym_26_cn_h: "中文 26 键符号（加高）",
  sym_26_en: "英文 26 键符号",
  sym_26_en_h: "英文 26 键符号（加高）",
  emoji: "表情面板",
  hw_grid: "手写面板",
  hw_full: "全屏手写",
  help: "帮助面板",
  sel_ch: "中文选择栏",
  sel_ch_h: "中文选择栏（加高）",
  sel_en: "英文选择栏",
  sel_en_h: "英文选择栏（加高）",
  voice: "语音键盘",
  dial: "拨号键盘",
  email: "邮箱键盘",
  net: "网址键盘",
  net_shifts: "网址键盘大写",
  logo: "输入法标识",
  en_26_new: "英文 26 键",
  en_26s_new: "英文 26 键 Shift",
  def_26_new: "五笔 26 键",
  en_9_pad: "英文 9 键加高",
  en_9s_pad: "英文 9 键 Shift 加高",
  net_shift: "网址键盘 Shift",
  en_26_num: "英文 26 键数字行",
  en_26s_num: "英文 26 键 Shift 数字行",
  en_26_pad: "英文 26 键加高",
  en_26s_pad: "英文 26 键 Shift 加高",
  sym_26_pad: "中文 26 键符号（加高）",
}

let legacyAnimationFields: Record<string, { label?: string }> | undefined
let legacyAnimationFieldsPromise: Promise<void> | undefined

export function translatedConfigLabel(key: string): string {
  // 文档标签优先，其次复用源码侧的通用标签表；都没有时保留原始键名，而不是猜一个词。
  const known = documentFieldLabels[key] ?? legacyAnimationFields?.[key]?.label ?? legacyInspector?.LEGACY_ANIMATION_FIELDS[key]?.label ?? sourceKeyLabels[key]
  if (known) return known
  const layout = key.match(/^([A-Z0-9_]+)_LAYOUT$/)
  if (layout) {
    const id = layout[1].toLowerCase()
    const name = layoutIDLabels[id] ?? id.replaceAll("_", " ")
    return /[A-Za-z0-9]$/.test(name) ? `${name} 布局` : `${name}布局`
  }
  return key
}

function translatedSectionLabel(section: string): string {
  const offset = section.match(/^OFFSET(\d+)$/)
  const animation = section.match(/^ANIM(\d+)$/)
  const icon = section.match(/^ICON(\d+)$/i)
  const tip = section.match(/^TIP(\d+)$/i)
  const event = section.match(/^EVENT(\d+)$/i)
  const label = offset
    ? `偏移 ${offset[1]}`
    : animation
      ? `动画 ${animation[1]}`
      : icon
        ? `工具按钮 ${icon[1]}`
        : tip
          ? `状态提示 ${tip[1]}`
          : event
            ? `事件 ${event[1]}`
            : documentSectionLabels[section] ?? section
  return `${label}（${section}）`
}

function isHiddenConfigEntry(section: string, key: string, showTips = false): boolean {
  if (/^(?:MORE|OFFSET)\d*$/i.test(section) || /^OFFSET(?:_|\d|$)/i.test(key)) return true
  return !showTips && (/^TIP\d*$/i.test(section) || /^TIP(?:_|\d|$)/i.test(key))
}

function documentSubsection(title: string, code: string, rows: HTMLElement[]): HTMLElement {
  const block = element("div", "ui-subsection")
  const heading = element("h4")
  heading.textContent = title
  heading.title = code
  heading.append(Object.assign(element("span", "document-section-code"), { textContent: code }))
  block.append(heading, ...rows)
  return block
}

export function populateDocumentInspector(layer?: PreviewLayer): void {
  if (appState.archive?.format === "ssf") {
    documentFieldsGroup.hidden = !sogouInspector!.populateSsfInspector(documentFields, layer)
    return
  }
  documentFields.replaceChildren()
  if (appState.archive?.format === "sxi") {
    documentFieldsGroup.hidden = !palmInspector!.populateSxiInspector(documentFields, layer)
    return
  }
  // 旧版百度皮肤的 anim.ini（粒子也只在这里）有自己的可视化动效检查器，不再按通用 INI 行展开。
  if (appState.archive?.format !== "bda" && /(^|\/)anim\.ini$/i.test(appState.selectedPath)) {
    if (legacyInspector?.populateLegacyAnimationInspector(documentFields)) {
      documentFieldsGroup.hidden = false
      return
    }
    if (!legacyAnimationFields && !legacyAnimationFieldsPromise) {
      const archive = appState.archive, path = appState.selectedPath
      legacyAnimationFieldsPromise = import("../legacy-animation.ts").then(({ LEGACY_ANIMATION_FIELDS }) => {
        legacyAnimationFields = LEGACY_ANIMATION_FIELDS
        if (appState.archive === archive && appState.selectedPath === path) populateDocumentInspector()
      }).catch(() => {
        legacyAnimationFieldsPromise = undefined
      })
    }
  }
  const hasSelection = layer !== "keyboard" && appState.selectedPath === appState.layoutPath && appState.selectedKeySections.length > 0
  const listSelected = hasSelection && appState.selectedKeySections.every(isListCell)
  if (appState.archive?.format === "bda" || !appState.selectedDocument || hasSelection && (!listSelected || layer) || !appState.archive?.isText(appState.selectedPath)) {
    documentFieldsGroup.hidden = true
    return
  }
  const specialized = new Set<string>()
  const toolbarSections = new Set(isToolbarPath(appState.selectedPath) ? effectiveToolbarSections() : [])
  if (isSkinInfoPath(appState.selectedPath)) {
    for (const field of skinFields) specialized.add(`\u0000${field.dataset.skinField ?? ""}`)
  }
  if (!layer && isToolbarPath(appState.selectedPath)) {
    for (const field of toolbarFields) {
      const [section, key] = (field.dataset.toolbarField ?? "").split(".")
      specialized.add(`${key ? section : "CAND"}\u0000${key || section}`)
    }
  }
  // 整体布局（选中当前布局、没选按键）不重复展开候选栏和输入区。
  const overallLayout = appState.selectedPath === appState.layoutPath && !listSelected
  const inputSelected = appState.selectedCandidate === "input"
  const candidateBackground = layer === "keyboard" && appState.selectedCandidate === true
  const panelBackground = overallLayout && !appState.selectedCandidate && (!layer || layer === "keyboard")
  const openingSettings = panelBackground && !layer && canConfigureOpeningAnimation()
  const wholeToolbarSelected = isToolbarPath(appState.selectedPath) && !toolbarSections.size && !inputSelected
  const general = inputSelected || candidateBackground ? textDocument(genConfigPath()) : undefined
  const panelGeneral = panelBackground ? cachedIniDocument(genConfigPath()) : undefined
  const panelInputBackground = inputSelected && appState.archive?.format === "bds" && !inputBarInKeyboard()
    ? appState.layoutDocument?.get("INPUT", "BACK_STYLE")?.trim() : undefined
  // 候选栏覆盖全局配置；安卓布局定义的拼音栏背景优先。
  const inputDocument = inputSelected ? (general ? general.reparse() : IniDocument.parse("")) : appState.selectedDocument
  if (inputSelected) for (const entry of appState.selectedDocument.entries()) {
    if (!entry.value.trim()) continue
    if (!inputDocument.hasSection(entry.section)) inputDocument.appendSection(entry.section, [])
    inputDocument.set(entry.section, entry.key, entry.value)
  }
  if (panelInputBackground) {
    if (!inputDocument.hasSection("INPUT")) inputDocument.appendSection("INPUT", [])
    inputDocument.set("INPUT", "BACK_STYLE", panelInputBackground)
  }
  const entries = baiduInspectorEntries(inputDocument, inputSelected ? genConfigPath() : appState.selectedPath, overallLayout).filter((entry) =>
    (!inputSelected || ["INPUT", "SCAND"].includes(entry.section) || entry.section === "CAND" && entry.key === "INPUT_STYLE") &&
    (!listSelected || /^LIST\d*$/i.test(entry.section)) &&
    !/^KEY\d+$/.test(entry.section) &&
    (/\.pop$/i.test(appState.selectedPath) || !/^ICON\d+$/i.test(entry.section) || wholeToolbarSelected || toolbarSections.has(entry.section)) &&
    !isHiddenConfigEntry(entry.section, entry.key, isToolbarPath(appState.selectedPath)) &&
    (!toolbarSections.size || toolbarSections.has(entry.section)) &&
    (!layer || (layer === "keyboard" ? (candidateBackground ? entry.section === "CAND" : /^PANEL\d*$/i.test(entry.section)) && entry.key === "BACK_STYLE"
      : layer === "background" ? /(BACK|BG)_STYLE$/.test(entry.key)
        : /FORE_|POS_TYPE|FONT_STYLE/.test(entry.key) && !layoutAnimationFields.has(entry.key))) &&
    !specialized.has(`${entry.section}\u0000${entry.key}`),
  )
  // 整条候选栏展示全部工具图标；F14 的原生图片与 SWITCH 的通用样式分别编辑。
  const document = appState.selectedDocument
  if (panelBackground && !document.hasSection("PANEL")) entries.unshift({ section: "PANEL", key: "BACK_STYLE", value: "" })
  if (!layer && (wholeToolbarSelected || [...toolbarSections].some((name) => /^ICON\d+$/i.test(name) && document.get(name, "KEY")?.trim().toUpperCase() === "F14"))) {
    const archive = appState.archive, path = appState.selectedPath
    mountToolbarIconSection(documentFields, () => appState.archive === archive && appState.selectedPath === path, syncMobileInspectorGroups)
    const existing = document.entries().filter((entry) => entry.section === "SWITCH" && !entries.some((item) => item.section === entry.section && item.key === entry.key))
    entries.push(...existing, ...SWITCH_STYLE_KEYS
      .filter((key) => !entries.some((entry) => entry.section === "SWITCH" && entry.key === key) && !existing.some((entry) => entry.key === key))
      .map((key) => ({ section: "SWITCH", key, value: "" })))
  }
  documentFieldsGroup.hidden = entries.length === 0
  if (!entries.length) return

  const update = (section: string, key: string, value: string | undefined, path: string): void => {
    if (!appState.selectedDocument || appState.selectedPath !== documentFieldsGroup.dataset.path || !isEditing()) return
    const document = path === appState.selectedPath ? appState.selectedDocument : textDocument(path)
    if (!document) return
    const before = document.toString()
    if (value === undefined) {
      if (!document.remove(section, key)) return
    } else if (document.get(section, key) === undefined && !value) return
    else if (!document.sections().includes(section)) {
      if (!value) return
      document.appendSection(section, [{ key, value }])
    } else if (!document.set(section, key, value)) return
    commitTextChanges([{ path, before, after: document.toString() }])
  }
  const renderEntry = (entry: typeof entries[number]): HTMLElement[] => {
    const label = entry.section === "PANEL" && entry.key === "SIZE" ? "面板尺寸" : translatedConfigLabel(entry.key)
    if (panelBackground && entry.section === "PANEL" && entry.key === "BACK_STYLE") {
      const path = appState.selectedPath
      const local = resolvePanelBackgroundStyle(document)
      const effective = resolvePanelBackgroundStyle(document, panelGeneral)
      const fallback = panelGeneral && resolvePanelBackgroundStyle(panelGeneral)
      return [field({
        key: entry.key, label,
        hint: !local && effective ? "继承自 gen.ini，替换后仅应用于当前布局" : undefined,
        spec: { kind: "style", value: effective === "0" ? "" : effective, reference: entry.key },
        rowKey: [path, entry.section, entry.key],
        baseline: document.get(entry.section, entry.key),
        commit: value => update(entry.section, entry.key, value || (fallback && fallback !== "0" ? "0" : ""), path),
        reset: value => update(entry.section, entry.key, typeof value === "string" ? value : undefined, path),
      })]
    }
    const path = panelInputBackground && entry.section === "INPUT" && entry.key === "BACK_STYLE" ? appState.layoutPath
      : inputSelected && entry.section !== "CAND" && general && !appState.selectedDocument?.get(entry.section, entry.key)?.trim() ? genConfigPath() : appState.selectedPath
    const slot = foregroundSlot(layer)
    const separator = entry.key === "FORE_OFFSET" ? ";" : ["FORE_STYLE", "POS_TYPE"].includes(entry.key) ? "," : undefined
    const parts = slot === undefined || !separator ? undefined : entry.value.split(separator)
    const value = candidateBackground ? candidateBarBackgroundStyle(general, document)
      : parts ? parts[slot!] ?? "" : entry.value
    const commit = (value: string) => {
      if (!parts || !separator || slot === undefined) { update(entry.section, entry.key, value, path); return }
      while (parts.length <= slot) parts.push("")
      parts[slot] = value
      update(entry.section, entry.key, parts.join(separator), path)
    }
    const rowKey = [path, entry.section, entry.key]
    const row = (spec: FieldSpec, commitValue: (value: never) => void, extra: { label?: string; key?: unknown } = {}) => field({
      key: entry.key, label: extra.label ?? label, name: extra.label && `${label}${extra.label}`, spec,
      commit: commitValue as (value: unknown) => void, rowKey: extra.key === undefined ? rowKey : [...rowKey, extra.key],
    })
    if (isStyleReferenceKey(entry.key)) return [row({ kind: "style", value, reference: entry.key }, commit)]
    if (/^SWITCH\d*$/i.test(entry.section) && entry.key === "PADDING" && (!entry.value.trim() || looksNumeric(entry.value))) {
      return [row({ kind: "number", value: entry.value }, commit)]
    }
    // 只改动的那几格写回，其余格保持原值。
    const count = documentPairAffixes[entry.key] ? 2 : documentRectFields.has(entry.key) || entry.key === "PADDING" ? 4 : 1
    const values = value.trim() ? value.split(",").map((value) => value.trim()) : Array<string>(count).fill("")
    const numeric = values.every((value) => !value || looksNumeric(value))
    const pair = documentPairAffixes[entry.key]
    if (numeric && pair && values.length === 2) {
      return [row({ kind: "parts", affixes: pair, values }, (next: string[]) => commit(baiduInspectorTuple(next)))]
    }
    if (numeric && documentRectFields.has(entry.key) && values.length === 4) {
      const rectLabels = entry.section === "PANEL" ? ([["显示位置", ["X", "Y"], 0], ["显示尺寸", ["W", "H"], 2]] as const) : ([["位置", ["X", "Y"], 0], ["尺寸", ["W", "H"], 2]] as const)
      return rectLabels.map(([name, affixes, start]) =>
        row({ kind: "parts", affixes, values: values.slice(start, start + 2) }, (next: string[]) => {
          values.splice(start, 2, ...next)
          commit(baiduInspectorTuple(values))
        }, { label: name, key: start }))
    }
    if (numeric && entry.key === "PADDING" && values.length === 4) {
      return [row({ kind: "parts", affixes: ["↑", "→", "↓", "←"], values: EDGE_ORDER.map((index) => values[index]), columns: 4 }, (next: string[]) => {
        EDGE_ORDER.forEach((index, position) => { values[index] = next[position] })
        commit(baiduInspectorTuple(values))
      })]
    }
    // 百度配置值的类型化控件（开关、分段、九宫格、颜色）。
    const typed = configField(entry.section, entry.key, label, entry.value, isEditing(), commit, rowKey)
    if (typed) return [typed]
    // 值不是数字时保持文本输入：number 输入框会清空显示，用户一编辑就丢原值。
    if (documentNumericFields.has(entry.key) && (!entry.value.trim() || looksNumeric(entry.value))) {
      const stepper = entry.key === "FONT_SIZE" || entry.key === "BORDER_SIZE"
      return [row({ kind: "number", value: entry.value, unit: stepper ? "px" : entry.key === "IDLE_TIME" ? "ms" : undefined, stepper, min: stepper ? 0 : undefined }, commit)]
    }
    return [row({ kind: "text", value }, commit)]
  }
  if (layer) {
    documentFields.append(section(candidateBackground ? "候选栏背景" : previewLayerInfo(layer).label, entries.flatMap(renderEntry)))
    documentFieldsGroup.dataset.path = appState.selectedPath
    return
  }
  const buttonBlocks: HTMLElement[] = []
  const animationBlocks: HTMLElement[] = []
  const buttonStyleRows: HTMLElement[] = []
  const sharedToolbarStyleRows: HTMLElement[] = []
  for (const sectionName of [...new Set(entries.map((entry) => entry.section))]) {
    const sectionEntries = entries.filter((item) => item.section === sectionName)
    const singleToolButton = toolbarSections.size === 1 && /^ICON\d+$/i.test(sectionName)
    const sharedToolbarStyles = toolbarSections.size === 1 && sectionName === "SWITCH"
    const title = /\.pop$/i.test(appState.selectedPath) && /^ICON\d+$/i.test(sectionName)
      ? `气泡图案 ${sectionName.slice(4)}`
      : singleToolButton ? "布局"
        : sharedToolbarStyles ? "样式"
          : sectionName ? translatedSectionLabel(sectionName).replace(/\s*[（(][^）)]*[）)]\s*$/, "") : "基本信息"
    const rows: HTMLElement[] = []
    const animations: HTMLElement[] = []
    for (const entry of sectionEntries) {
      const target = layoutAnimationFields.has(entry.key) ? animations
        : singleToolButton && isStyleReferenceKey(entry.key) ? buttonStyleRows : rows
      target.push(...renderEntry(entry))
    }
    const boardAnimations = sectionName === "PANEL" && openingSettings
    if (boardAnimations) animations.unshift(baiduOpeningAnimationSettings())
    if (wholeToolbarSelected && /^ICON\d+$/i.test(sectionName)) {
      buttonBlocks.push(documentSubsection(title, sectionName, [...rows, ...animations]))
      continue
    }
    if (sharedToolbarStyles) sharedToolbarStyleRows.push(...rows)
    else documentFields.append(section(title, rows, { code: sectionName && title !== sectionName ? sectionName : undefined }))
    if (!animations.length) continue
    if (wholeToolbarSelected && ["CAND", "INPUT", "SWITCH"].includes(sectionName)) {
      animationBlocks.push(documentSubsection(title, sectionName, animations))
    } else {
      // 其他文档仍按分区命名动画，避免出现多组同名「动画」。
      const group = section(singleToolButton ? "按钮动画" : sectionName ? `${title}动画` : "动画", animations, { code: sectionName || undefined })
      if (boardAnimations) group.dataset.inspectorGroupKey = "面板动画"
      documentFields.append(group)
    }
  }
  if (sharedToolbarStyleRows.length) buttonStyleRows.push(documentSubsection("工具栏共用样式", "SWITCH", sharedToolbarStyleRows))
  if (buttonStyleRows.length) documentFields.append(section("样式", buttonStyleRows))
  if (buttonBlocks.length) documentFields.append(section("工具按钮", buttonBlocks))
  if (animationBlocks.length) documentFields.append(section("动画", animationBlocks))
  documentFieldsGroup.dataset.path = appState.selectedPath
}

export function selectedBdaKeyNames(): string[] {
  const layout = appState.layoutDocument
  if (!layout || !appState.selectedKeySections.length) return []
  const state = currentSkinState()
  const panel = bdaEditor?.currentBdaAppearance()?.appearance.panels.get(appState.layoutPath.split("/").pop()?.replace(/\.ini$/i, "") ?? "")
  return [...new Set(appState.selectedKeySections.flatMap((section) => {
    const names = [layout.get(section, "CENTER"), layout.get(section, "DOWN")]
      .filter((value): value is string => Boolean(value))
      .map(bdaEditor!.bdaPanelKeyName)
    // In a key state (Shift on, a mode lit…) the canvas draws the `_S<n>` state key: that is what is edited.
    if (state !== undefined && effectiveKeySection(section) !== section) {
      const stateKeys = names.map((name) => `${name}_S${state}`).filter((name) => panel?.keys.has(name))
      if (stateKeys.length) return stateKeys
    }
    return names
  }))]
}

export function selectedBdaSourceKeys(): string[] {
  if (appState.resourceConfigActive && appState.resourceInspectorMode === "style") return appState.selectedStyleID ? [appState.selectedStyleID] : []
  if (appState.selectedCandidate && appState.selectedPath === appState.layoutPath) return [appState.selectedCandidate === "input" ? "input" : "cand"]
  return bdaEditor?.isBdaLayoutPath(appState.selectedPath) ? selectedBdaKeyNames() : []
}

let animationResource: typeof import("./animation-resource") | undefined
let animationResourcePromise: Promise<void> | undefined

/** A BDA key plays an effect bound to it directly, or through a group holding the effect, on press. */
function bdaKeyPlays(id: string, key: PreviewItem): boolean {
  return bdaEditor!.bdaAnimationBindingsForKey(preview.animation, key).some((binding) =>
    `${binding.kind}:${binding.key}` === id || bdaEditor!.bdaBindingEffects(preview.animation!, binding).some((effect) => `${effect.kind}:${effect.key}` === id))
}

export function populateBdaConfigInspector(): void {
  bdaConfigFields.replaceChildren()
  if (!appState.archive || appState.archive.format !== "bda") {
    bdaConfigFieldsGroup.hidden = true
    return
  }
  const info = bdaEditor?.currentBdaAppearance()
  if (isSkinInfoPath(appState.selectedPath) && appState.selectedDocument) {
    bdaConfigFieldsGroup.hidden = false
    bdaEditor?.renderBdaMetadataEditor(bdaConfigFields, {
      entries: appState.selectedDocument.entries("").map(({ key, value }) => ({ key, value })),
      editable: isEditing(),
      label: translatedConfigLabel,
      onChange: (key, value) => {
        if (!appState.selectedDocument) return
        const before = appState.selectedDocument.toString()
        if (!appState.selectedDocument.set("", key, value)) return
        const after = appState.selectedDocument.toString()
        commitText(appState.selectedPath, before, after)
        setSourceValue(after)
        populateBdaConfigInspector()
        syncMobileInspectorGroups()
        updateDirty()
      },
    })
    return
  }
  if (bdaEditor?.bdaAppearancePart(appState.selectedPath)?.kind === "panel" && info) {
    const layer = inspectorPreviewLayer()
    const panelName = appState.selectedPath.split("/").pop()?.replace(/\.ini$/i, "") ?? ""
    const panel = info.appearance.panels.get(panelName)
    const keyNames = layer === "keyboard" ? [] : selectedBdaKeyNames()
    if (layer && layer !== "keyboard" && !keyNames.length) {
      bdaConfigFieldsGroup.hidden = true
      return
    }
    const selectedKeys = keyNames.flatMap((name) => {
      const key = panel?.keys.get(name) ?? (layer && layer !== "keyboard" ? { foreStyles: [], foreStyleOffsets: [] } : undefined)
      return key ? [{ name, key }] : []
    })
    bdaConfigFieldsGroup.hidden = false
    bdaEditor?.renderBdaLayoutEditor(bdaConfigFields, {
      appearance: info.appearance,
      panelName,
      keys: selectedKeys,
      layer,
      pressed: Boolean(layer && appState.previewLayerPressed),
      scope: appState.selectedCandidate === "input" ? "input" : appState.selectedCandidate ? "candidate" : layer !== "keyboard" && appState.selectedKeySections.some(isListCell) ? "list" : "panel",
      resolver: visualResolver(),
      editable: isEditing(),
      onStyleChange: (ref, property, value) => { updateBdaRefs([ref], property, value) },
      onPanelPropertyChange: (property, value) => { updateSelectedBdaPanelProperty(property, value) },
      onStyleRefChange: updateBdaAppearanceStyleRef,
      onStyleRefAction: (paths, ref, field, action, owner, highlighted) => {
        if (action === "image") replaceBdaStyleImage(ref, Boolean(highlighted))
        else openBdaStyleReferencePicker(paths, ref, field, owner, highlighted, action === "edit")
      },
    })
    const animationScope = appState.selectedKeySections.length ? "key"
      : appState.selectedCandidate === true ? "candidate"
      : !appState.selectedCandidate ? "panel"
      : undefined
    const animation = !layer && animationScope && !appState.selectedKeySections.some(isListCell)
      ? bdaEditor!.bdaAnimationSection({
          scope: animationScope,
          keySections: appState.selectedKeySections,
          keyNames: selectedBdaKeyNames(),
          resolver: visualResolver(),
          onReady: () => { populateBdaConfigInspector(); syncMobileInspectorGroups() },
        })
      : undefined
    if (animation) bdaConfigFields.append(animation)
    const sound = !layer && !appState.selectedCandidate && !appState.selectedKeySections.some(isListCell) ? bdaEditor!.bdaKeySoundSection(selectedBdaKeyNames()) : undefined
    if (sound) bdaConfigFields.append(sound)
    return
  }
  const bytes = appState.archive.isBdaConfig(appState.selectedPath) ? appState.archive.getBytes(appState.selectedPath) : undefined
  bdaConfigFieldsGroup.hidden = !bytes
  if (!bytes) return
  if (!animationResource) {
    if (!animationResourcePromise) {
      const archive = appState.archive, path = appState.selectedPath
      animationResourcePromise = import("./animation-resource").then((module) => {
        animationResource = module
        if (appState.archive === archive && appState.selectedPath === path) {
          populateBdaConfigInspector()
          syncMobileInspectorGroups()
        }
      }).catch(() => { animationResourcePromise = undefined })
    }
    return
  }
  const update = (after: Uint8Array) => {
    commitBytes(appState.selectedPath, bytes, after)
    if (/appearanceConfig$/i.test(appState.selectedPath)) bdaEditor!.refreshBdaLayout(appState.layoutPath)
    bdaEditor?.refreshSelectedBdaSource()
    refreshPreview()
    populateBdaConfigInspector()
    syncMobileInspectorGroups()
    updateDirty()
  }
  bdaEditor?.renderBdaConfigEditor(bdaConfigFields, {
    path: appState.selectedPath,
    bytes,
    resolver: visualResolver(),
    editable: isEditing(),
    onDesignWidth: (value) => update(bdaEditor!.updateBdaDesignWidth(bytes, value)),
    soundFiles: soundResourcePaths(appState.archive.names(), theme.value, orientation.value).filter(path => /\.(?:ogg|wav|aiff?)$/i.test(path)).map(path => path.split("/").pop()!),
    soundSample: filename => keySoundSample(filename, soundPathForFilename(appState.archive!.names(), theme.value, orientation.value, filename)),
    onSoundChange: (key, ios, filename) => update(bdaEditor!.updateBdaKeySound(bytes, key, filename ? { type: bdaEditor!.bdaSoundResourceType(filename), resourceID: filename } : undefined, ios)),
    onAnimationEffect: (effectID, property, value) => update(bdaEditor!.updateBdaAnimationEffect(bytes, effectID, property, value)),
    onAnimationFields: (effectID, fields) => {
      let after = bytes
      for (const [property, value] of Object.entries(fields)) after = bdaEditor!.updateBdaAnimationEffect(after, effectID, property, value)
      update(after)
    },
    onAnimationFrame: (sequence, frame, property, value) => update(
      bdaEditor!.updateBdaAnimationFrame(bytes, sequence, frame, property, value),
    ),
    onPickAnimationResource: (sequence, frame) => openImageResourceChooser((resourceID) => update(
      bdaEditor!.updateBdaAnimationFrame(bytes, sequence, frame, "resourceID", resourceID),
    )),
    animationView: {
      source: appState.archive,
      mode: appState.animationDesignMode, select: animationResource.selectedAnimation, onSelect: animationResource.selectAnimation,
      filter: (items) => animationResource!.keyAnimationItems(items, bdaKeyPlays),
      targets: { selected: animationResource.selectedAnimationStyle(), onSelect: animationResource.selectAnimationStyle },
    },
    keyboardPlayback: (id) => animationResource!.keyboardPlayback((key) => bdaKeyPlays(id, key)),
  })
}
