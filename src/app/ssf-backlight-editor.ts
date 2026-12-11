// Visual editing and live previews for Sogou `op.ini` backlight animations (`[KeyBackgroundAnimationInfo]`),
// opening animations (`[StartItem*]`) and floating animations (`[PopAnimItem*]`).
// Reuses the shared `.ui-*` components, `animationPlayer`, `styleReferenceCard`, `chooseReferenceValue`,
// `confirmDeletion` and `openImageResourceChooser` per DESIGN.md.

import type { PreviewClip } from "../animation-preview-model.ts"
import { actionButton, bindListboxKeys, element, emptyState, iconButton, pickFiles } from "../dom-element.ts"
import { type Change } from "../history.ts"
import { createIcon } from "../icons.ts"
import { IniDocument } from "../ini.ts"
import { isPng } from "../png-size.ts"
import {
  compareFrameNames,
  createSsfBacklightClip,
  DEFAULT_SSF_BACKLIGHT_DELAY,
  deleteSsfBacklightClip,
  duplicateSsfBacklightClip,
  isNoopBacklightFrames,
  parseSsfBacklight,
  readSsfBacklightDelay,
  resolveSsfBacklightImagePath,
  resolveSsfVideoPath,
  setSsfBacklightClipDelay,
  setSsfBacklightClipFrames,
  setSsfKeyBacklight,
  splitSsfList,
  ssfBacklightBoardKind,
  ssfBacklightFrames,
  ssfBacklightKeyCode,
  ssfThemeStatusName,
} from "../ssf/ssf-backlight.ts"
import { ssfSectionLabel } from "../ssf/ssf-labels.ts"
import { SsfMotion } from "../ssf/ssf-motion.ts"
import { SsfStyles } from "../ssf/ssf-scene.ts"
import { styleCard, styleKindIcon, styleReferenceAddButton, styleReferenceCard } from "../style-card.ts"
import { chooseReferenceValue, confirmDeletion } from "./ask"
import { preview } from "./canvas-interaction"
import { setSourceValue } from "./config-context"
import { commitBatch, commitText, isEditing, updateDirty } from "./edit-history"
import { showError, showStatus } from "./file-operations"
import { sourceEditPath } from "./format-modules"
import { populateKeyInspector } from "./key-inspector"
import { selectFile } from "./navigation"
import { refreshPreview } from "./preview-render"
import { fieldCaption, fieldControl, section } from "./property-rows"
import { openImageResourceChooser } from "./resource-entry"
import { ssfDocument, ssfPackage, ssfTheme, ssfThemeFolder } from "./ssf-documents"
import { ensurePngExtension } from "./skin-path"
import { appState } from "./state"

const OP_PATH = "op.ini"

export function commitSsfOpChange(change: (op: IniDocument) => void, refreshInspector = true): void {
  const archive = appState.archive
  if (!archive || archive.format !== "ssf" || !isEditing()) return
  const before = archive.isText(OP_PATH) ? archive.getText(OP_PATH) : ""
  const document = IniDocument.parse(before)
  change(document)
  const after = document.toString()
  if (before === after) return
  commitText(OP_PATH, before, after)
  if (appState.selectedPath === OP_PATH) appState.selectedDocument = ssfDocument(OP_PATH)
  if (sourceEditPath() === OP_PATH) setSourceValue(after)
  refreshPreview()
  if (refreshInspector) populateKeyInspector()
  updateDirty()
}

const commitOpChange = commitSsfOpChange

export function editSsfBacklightClip(clipSection: string): void {
  if (!appState.archive?.isText(OP_PATH)) return
  selectFile(OP_PATH)
  const heading = [...document.querySelectorAll("#document-fields .document-section-code")]
    .find((item) => item.textContent === clipSection)
  heading?.closest(".ui-section")?.scrollIntoView({ block: "start" })
}

function mountAnimationPlayer(build: (emptyClip: () => PreviewClip) => Parameters<typeof import("../animation-player.ts")["animationPlayer"]>[0]): HTMLElement {
  const placeholder = element("div")
  void Promise.all([import("../animation-player.ts"), import("../animation-preview-model.ts")]).then(([{ animationPlayer }, { emptyClip }]) => {
    if (placeholder.isConnected) placeholder.replaceWith(animationPlayer(build(emptyClip)))
  })
  return placeholder
}

/** Live `animationPlayer` preview of one `op.ini` backlight clip over the real selected key. */
export function ssfBacklightPreview(clipSection: string, thumbnail: boolean): HTMLElement {
  const archive = appState.archive
  const pkg = ssfPackage()
  const op = ssfDocument(OP_PATH)
  if (!archive || !pkg || !op.hasSection(clipSection)) {
    const host = emptyState("image-off")
    host.title = `引用缺失：${clipSection}`
    return host
  }
  const rawFrames = ssfBacklightFrames(op, clipSection)
  if (isNoopBacklightFrames(rawFrames)) {
    return emptyState("sparkles", thumbnail ? undefined : "透明占位（无背光效果）")
  }
  const theme = ssfTheme()
  const styles = new SsfStyles(archive, pkg, theme)
  const delay = readSsfBacklightDelay(op, clipSection)
  const duration = rawFrames.length * delay
  return mountAnimationPlayer((emptyClip) => ({
    clip: {
      ...emptyClip(),
      duration,
      lanes: [{ label: ssfSectionLabel(clipSection), start: 0, duration, passes: 1 }],
    },
    key: `ssf-backlight|${theme}|${clipSection}|${delay}|${rawFrames.join(",")}`,
    thumbnail,
    native: async () => {
      const scene = await preview.sceneForState()
      const target = scene?.keys.find((item) => item.section === appState.selectedKeySections[0]) ?? scene?.keys[0]
      if (!target) return
      const builder = await SsfMotion.loadBacklightPreview(styles, { width: preview.panelWidth, height: preview.panelHeight }, clipSection, op)
      return builder ? { key: target, effects: builder(target) } : undefined
    },
  }))
}

/** Live `animationPlayer` preview of an animated WebP / GIF referenced by `op.ini` (`StartItem*` / `PopAnimItem*`). */
export function ssfOpWebpPreview(picPath: string, label: string, loopCount = 1): HTMLElement | undefined {
  const archive = appState.archive
  const pkg = ssfPackage()
  if (!archive || !pkg || !picPath.trim()) return undefined
  const resolved = resolveSsfBacklightImagePath(pkg, ssfTheme(), picPath)
  const passes = loopCount < 0 ? 1 : Math.max(1, loopCount)
  return mountAnimationPlayer((emptyClip) => ({
    clip: {
      ...emptyClip(),
      images: [{ file: picPath, start: 0, duration: 0, passes, offset: [0, 0] }],
      lanes: [{ label, start: 0, duration: 0, passes, unbounded: loopCount < 0 }],
      notes: loopCount < 0 ? ["循环动画：预览一个观察周期"] : [],
    },
    key: `ssf-op-webp|${resolved ?? picPath}|${loopCount}`,
    readFile: () => resolved ? archive.getBytes(resolved) : undefined,
  }))
}

/** Live `animationPlayer` preview of an `op.ini` `[VideoItem*]` background video. */
export function ssfOpVideoPreview(videoPath: string, placeholderPath: string | undefined, label: string): HTMLElement | undefined {
  const archive = appState.archive
  const pkg = ssfPackage()
  if (!archive || !pkg || !videoPath.trim()) return undefined
  const theme = ssfTheme()
  const resolved = resolveSsfVideoPath(pkg, theme, videoPath)
  const resolvedPlaceholder = placeholderPath ? resolveSsfBacklightImagePath(pkg, theme, placeholderPath) : undefined
  const mime = /\.webm$/i.test(resolved ?? videoPath) ? "video/webm" : "video/mp4"
  return mountAnimationPlayer((emptyClip) => ({
    clip: {
      ...emptyClip(),
      images: [{
        file: videoPath,
        start: 0,
        duration: 0,
        passes: 1,
        offset: [0, 0],
        media: { kind: "video", lane: 0, placeholder: resolvedPlaceholder },
      }],
      lanes: [{ label, start: 0, duration: 0, passes: 1, unbounded: true }],
      notes: ["循环视频背景：预览一个播放周期"],
    },
    key: `ssf-op-video|${resolved ?? videoPath}`,
    media: () => {
      const bytes = resolved ? archive.getBytes(resolved) : undefined
      return bytes ? { bytes, mime } : undefined
    },
  }))
}

/** Opens the shared reference picker listing all backlight clips for the current theme. */
export function openSsfBacklightPicker(
  current: string,
  commit: (value: string) => void,
  options: { allowCreate?: boolean } = {},
): void {
  if (!isEditing()) return
  const archive = appState.archive
  const pkg = ssfPackage()
  if (!archive || !pkg) return
  const theme = ssfTheme()
  const op = ssfDocument(OP_PATH)
  const config = parseSsfBacklight(pkg, theme, op)
  const clipNames = config?.clipOrder ?? []
  const items: Array<readonly [string, string, () => HTMLElement]> = clipNames.map((name) => {
    const clip = config?.clips.get(name)
    const count = clip?.rawFrames.length ?? 0
    const delay = clip?.timeDelay ?? DEFAULT_SSF_BACKLIGHT_DELAY
    const summary = clip?.noop ? "透明占位" : `${count} 帧 · ${count * delay} ms`
    return [
      name,
      `${ssfSectionLabel(name)} ${name}`,
      () => styleCard({
        id: name,
        label: ssfSectionLabel(name),
        info: name,
        summary,
        kind: "anim",
        variant: "animation",
        animation: () => [ssfBacklightPreview(name, true)],
      }),
    ] as const
  })
  if (!items.length && options.allowCreate) {
    let created = ""
    commitOpChange((document) => {
      created = createSsfBacklightClip(document, theme, { statusName: ssfThemeStatusName(pkg, theme) })
    }, false)
    if (created) {
      commit(created)
      showStatus(`已新建背光动效 ${created}`)
    }
    return
  }
  chooseReferenceValue("背光动效", current, items, (selected) => {
    if (appState.archive === archive && isEditing()) commit(selected)
  })
}

/** Key-level backlight binding row placed inside the SSF Key Inspector's "动画" group. */
export function ssfKeyBacklightRow(
  selected: ReadonlyArray<{ section: string; action: string; sourceSection?: string }>,
): HTMLElement | undefined {
  const pkg = ssfPackage()
  const board = ssfBacklightBoardKind(appState.layoutPath)
  if (!pkg || !board || !selected.length) return undefined
  const keyCodes = [...new Set(selected.flatMap(({ action, sourceSection }) => {
    const code = ssfBacklightKeyCode(appState.layoutPath, action, sourceSection)
    return code === undefined ? [] : [code]
  }))]
  if (!keyCodes.length) return undefined

  const theme = ssfTheme()
  const statusName = ssfThemeStatusName(pkg, theme)
  const op = ssfDocument(OP_PATH)
  const config = parseSsfBacklight(pkg, theme, op)
  const keyMap = config?.keyMaps[board]
  const values = keyCodes.map((code) => keyMap?.get(code) ?? "")
  const mixed = values.some((value) => value !== values[0])
  const current = mixed ? "" : values[0]
  const configured = values.some(Boolean)

  const applyClip = (clipName: string) => {
    commitOpChange((document) => {
      for (const code of keyCodes) {
        setSsfKeyBacklight(document, theme, board, code, clipName, statusName)
      }
    })
  }

  const row = element("div", "ui-field style-reference-field")
  fieldCaption(row, "BACKLIGHT_ANIM", "背光动效", "按下时在按键下方播放的帧序列背光（op.ini）")
  const choose = () => openSsfBacklightPicker(current, applyClip, { allowCreate: true })
  if (!configured) {
    row.firstElementChild?.append(styleReferenceAddButton("添加背光动效", choose, !isEditing()))
    return row
  }

  const name = element("input", "ui-style-ref-name")
  name.value = mixed ? "" : current
  name.placeholder = mixed ? "混合" : "未设置"
  name.title = mixed ? "所选按键使用了不同的背光动效" : current
  name.disabled = !isEditing()
  name.spellcheck = false
  name.setAttribute("aria-label", "背光动效")
  name.addEventListener("change", () => applyClip(name.value.trim()))

  const action = (edit: boolean) => {
    if (edit && current) editSsfBacklightClip(current)
    else choose()
  }

  const content = mixed ? (() => {
    const span = element("span", "ui-field-value")
    span.textContent = "混合"
    return span
  })() : ssfBacklightPreview(current, true)

  row.append(styleReferenceCard({
    name,
    kind: styleKindIcon("anim"),
    reference: { label: "更换背光动效", run: action },
    disabled: !isEditing(),
    states: [{ label: "更换背光动效", content, onClick: action }],
    previewActions: [
      { label: "更换背光动效", run: choose },
      ...current ? [{ label: "编辑背光动效", run: () => editSsfBacklightClip(current) }] : [],
    ],
    remove: { label: "移除背光动效", run: () => applyClip("") },
  }))
  return row
}

/** Board-level backlight summary group shown when inspecting the keyboard layout without a selected key. */
export function ssfBoardBacklightSection(): HTMLElement | undefined {
  const pkg = ssfPackage()
  if (!pkg) return undefined
  const theme = ssfTheme()
  const statusName = ssfThemeStatusName(pkg, theme)
  const op = ssfDocument(OP_PATH)
  const config = parseSsfBacklight(pkg, theme, op)
  const createClip = () => {
    let created = ""
    commitOpChange((document) => {
      created = createSsfBacklightClip(document, theme, { statusName })
    }, false)
    if (created) {
      showStatus(`已新建背光动效 ${created}`)
      editSsfBacklightClip(created)
    }
  }

  if (!config) {
    const row = element("div", "ui-field style-reference-field")
    fieldCaption(row, "BACKLIGHT_CONFIG", "按键背光动效", "在 op.ini 中配置按下按键时的背光帧序列")
    row.firstElementChild?.append(styleReferenceAddButton("新建背光动效", createClip, !isEditing()))
    return section("背光动效", [row])
  }

  const nodes: HTMLElement[] = []
  const actions = element("div", "inspector-block-actions")
  actions.append(
    actionButton("新建背光动效", { icon: "plus", size: "sm", disabled: !isEditing(), onClick: createClip }),
    actionButton("编辑运营配置", { icon: "sliders-horizontal", size: "sm", disabled: !isEditing(), onClick: () => selectFile(OP_PATH) }),
  )
  nodes.push(actions)

  const list = element("div", "ui-listbox")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", "背光动效列表")
  for (const name of config.clipOrder) {
    const clip = config.clips.get(name)
    if (!clip) continue
    const item = element("button", "ui-list-item")
    item.type = "button"
    item.setAttribute("role", "option")
    item.setAttribute("aria-selected", "false")
    const title = element("span")
    title.textContent = ssfSectionLabel(name)
    const meta = element("small")
    meta.textContent = clip.noop ? "透明占位" : `${clip.rawFrames.length} 帧 · ${clip.rawFrames.length * clip.timeDelay} ms`
    item.append(createIcon("sparkles", 14), title, meta)
    item.title = `${OP_PATH} · [${name}]`
    item.addEventListener("click", () => editSsfBacklightClip(name))
    list.append(item)
  }
  if (list.children.length) {
    bindListboxKeys(list, (option) => option.click())
    nodes.push(list)
  }
  return section("背光动效", nodes, { code: config.itemSection })
}

/** Imports one or more PNG files into the current theme folder and appends them to a backlight clip's `image_list`. */
async function importBacklightFrames(clipSection: string, files: FileList | readonly File[]): Promise<void> {
  const archive = appState.archive
  const folder = ssfThemeFolder()
  if (!archive || archive.format !== "ssf" || !folder || !isEditing()) return
  try {
    const picked = Array.from(files).sort((a, b) => compareFrameNames(a.name, b.name))
    const decoded = await Promise.all(picked.map(async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!isPng(bytes)) throw new Error(`${file.name} 不是有效的 PNG 图片`)
      return { name: file.name, bytes }
    }))
    if (appState.archive !== archive || !isEditing()) return
    const changes: Change[] = []
    const addedNames: string[] = []
    for (const { name, bytes } of decoded) {
      const path = `${folder}${name}`
      const before = archive.getBytes(path)
      changes.push({ kind: "bytes", path, before: before ? new Uint8Array(before) : undefined, after: bytes })
      addedNames.push(name)
    }
    const beforeOp = archive.isText(OP_PATH) ? archive.getText(OP_PATH) : ""
    const op = IniDocument.parse(beforeOp)
    const existing = ssfBacklightFrames(op, clipSection)
    const base = isNoopBacklightFrames(existing) ? [] : existing
    setSsfBacklightClipFrames(op, clipSection, [...base, ...addedNames])
    const afterOp = op.toString()
    changes.push({ kind: "text", path: OP_PATH, before: beforeOp, after: afterOp })
    commitBatch(changes)
    if (appState.selectedPath === OP_PATH) appState.selectedDocument = ssfDocument(OP_PATH)
    if (sourceEditPath() === OP_PATH) setSourceValue(afterOp)
    refreshPreview()
    populateKeyInspector()
    updateDirty()
    showStatus(`已导入 ${addedNames.length} 帧到 ${clipSection}`)
  } catch (error) {
    showError(error, "导入背光帧序列")
  }
}

/** Rich visual editor for a single backlight clip section inside `op.ini`. */
export function renderSsfBacklightClipSection(clipSection: string, options: { showPreview?: boolean } = {}): HTMLElement {
  const pkg = ssfPackage()
  const theme = ssfTheme()
  const statusName = pkg ? ssfThemeStatusName(pkg, theme) : undefined
  const op = ssfDocument(OP_PATH)
  const timeDelay = readSsfBacklightDelay(op, clipSection)
  const frames = ssfBacklightFrames(op, clipSection)

  const nodes: HTMLElement[] = []
  if (options.showPreview !== false) nodes.push(ssfBacklightPreview(clipSection, false))

  const actions = element("div", "inspector-block-actions")
  actions.append(
    actionButton("复制", { icon: "copy", size: "sm", disabled: !isEditing(), onClick: () => {
      let copy = ""
      commitOpChange((document) => {
        copy = duplicateSsfBacklightClip(document, theme, clipSection, statusName)
      })
      if (copy) showStatus(`已复制背光动效 ${copy}`)
    } }),
    actionButton("删除", { icon: "trash-2", size: "sm", disabled: !isEditing(), onClick: () => {
      void confirmDeletion("删除背光动效", `将删除 ${clipSection} 及其按键引用，操作可撤销。`).then((confirmed) => {
        if (!confirmed) return
        commitOpChange((document) => deleteSsfBacklightClip(document, clipSection))
        showStatus(`已删除背光动效 ${clipSection}`)
      })
    } }),
  )
  nodes.push(actions)

  const delayRow = element("div", "ui-field")
  fieldCaption(delayRow, "time_delay", "帧间隔", "每帧停留时长（毫秒），对应 op.ini 的 time_delay")
  delayRow.append(fieldControl(
    { kind: "number", value: String(timeDelay), min: 1, step: 1, unit: "ms", range: "duration" },
    "帧间隔",
    (next) => {
      const value = Number(next)
      if (!Number.isFinite(value) || value < 1) return
      commitOpChange((document) => setSsfBacklightClipDelay(document, clipSection, value))
    },
    { editable: isEditing() },
  ))
  const summary = element("p", "ui-field-note")
  summary.textContent = isNoopBacklightFrames(frames)
    ? "透明占位（用于关闭特定按键的背光效果）"
    : `共 ${frames.length} 帧 · 总时长 ${frames.length * timeDelay} ms`
  delayRow.append(summary)
  nodes.push(delayRow)

  // Visual frame sequence list with toolbar.
  let selectedIndex = frames.length ? 0 : -1
  const listRow = element("div", "ui-field")
  listRow.dataset.stack = ""
  fieldCaption(listRow, "image_list", "帧序列", "按顺序播放的图片帧（image_list）")

  const updateFrames = (next: string[]) => {
    commitOpChange((document) => setSsfBacklightClipFrames(document, clipSection, next))
  }

  const toolbar = element("div", "ui-list-toolbar")
  const addFrameBtn = iconButton("plus", "添加图片帧", () => {
    openImageResourceChooser((resourceID) => {
      const file = ensurePngExtension(resourceID)
      const base = isNoopBacklightFrames(frames) ? [] : frames
      updateFrames([...base, file])
    })
  })
  const uploadFramesBtn = iconButton("upload", "批量导入 PNG 帧序列", () => {
    void pickFiles({ accept: ".png,image/png", multiple: true }).then((files) => {
      if (files.length) void importBacklightFrames(clipSection, files)
    })
  })
  const moveUpBtn = iconButton("arrow-up", "上移选中帧", () => {
    if (selectedIndex <= 0) return
    const next = [...frames]
    ;[next[selectedIndex - 1], next[selectedIndex]] = [next[selectedIndex], next[selectedIndex - 1]]
    updateFrames(next)
  })
  const moveDownBtn = iconButton("arrow-down", "下移选中帧", () => {
    if (selectedIndex < 0 || selectedIndex >= frames.length - 1) return
    const next = [...frames]
    ;[next[selectedIndex], next[selectedIndex + 1]] = [next[selectedIndex + 1], next[selectedIndex]]
    updateFrames(next)
  })
  const removeFrameBtn = iconButton("trash-2", "移除选中帧", () => {
    if (selectedIndex < 0 || selectedIndex >= frames.length) return
    updateFrames(frames.filter((_, index) => index !== selectedIndex))
  })
  const syncToolbar = () => {
    const editable = isEditing()
    addFrameBtn.disabled = uploadFramesBtn.disabled = !editable
    moveUpBtn.disabled = !editable || selectedIndex <= 0
    moveDownBtn.disabled = !editable || selectedIndex < 0 || selectedIndex >= frames.length - 1
    removeFrameBtn.disabled = !editable || selectedIndex < 0
  }
  toolbar.append(addFrameBtn, uploadFramesBtn, moveUpBtn, moveDownBtn, removeFrameBtn)
  listRow.append(toolbar)

  const list = element("div", "ui-listbox")
  list.setAttribute("role", "listbox")
  list.setAttribute("aria-label", `${clipSection} 帧序列`)
  if (!frames.length) {
    list.append(emptyState("images", "暂无图片帧"))
  } else {
    for (const [index, name] of frames.entries()) {
      const resolved = pkg ? resolveSsfBacklightImagePath(pkg, theme, name) : undefined
      const row = element("button", "ui-list-item")
      row.type = "button"
      row.setAttribute("role", "option")
      row.setAttribute("aria-selected", String(index === selectedIndex))
      const badge = element("span", "ui-badge")
      badge.dataset.variant = "pill"
      badge.textContent = String(index + 1)
      const label = element("span")
      label.textContent = name
      row.append(badge, createIcon(resolved ? "image" : "image-off", 14), label)
      if (!resolved) {
        const missing = element("small")
        missing.textContent = "缺失"
        row.append(missing)
      }
      row.addEventListener("click", () => {
        selectedIndex = index
        for (const [itemIndex, node] of Array.from(list.children).entries()) {
          node.setAttribute("aria-selected", String(itemIndex === selectedIndex))
        }
        syncToolbar()
      })
      list.append(row)
    }
    bindListboxKeys(list, (option) => option.click())
  }
  syncToolbar()
  listRow.append(list)
  nodes.push(listRow)

  return section(ssfSectionLabel(clipSection), nodes, { code: clipSection })
}

/** Dropdown options for `animation_key_<code>` rows inside `op.ini`'s `*KeyBgAnimationInfo` sections. */
export function ssfBacklightClipChoices(op: IniDocument, boardSection: string): Array<readonly [string, string]> {
  const items = splitSsfList(op.get("KeyBackgroundAnimationInfo", "key_bg_animation_item"))
  const owner = items.find((item) =>
    ["key_info_9key", "key_info_14key", "key_info_26key"].some((field) => op.get(item, field)?.trim() === boardSection))
  const list = owner
    ? splitSsfList(op.get(owner, "key_bg_animation_data"))
    : op.sections().filter((name) => op.get(name, "image_list") !== undefined)
  return [...new Set(list)].map((name) => [name, `${ssfSectionLabel(name)} (${name})`] as const)
}
