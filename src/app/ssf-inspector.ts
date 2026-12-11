import { foregroundSlot, previewLayerInfo, type PreviewLayer } from "../preview-planes.ts"
// The property inspector for a Sogou skin. It shows what the canvas draws in Sogou terms: a key's
// classes (background, foreground, label colour, animation, sound), a board's shared look, or every
// section of a Sogou file. The canvas layout is the preview overlay and is never shown or edited here.

import type { IniDocument } from "../ini.ts"
import { isListCell } from "../layout.ts"
import type { SsfKeyBinding } from "../ssf/ssf-keymap.ts"
import { ssfBacklightClipSections } from "../ssf/ssf-backlight.ts"
import { ssfSectionLabel } from "../ssf/ssf-labels.ts"
import { firstValue, freeSectionName, ownSection, ssfBackground, ssfForeground, ssfForegroundLayout, ssfIconPair, ssfLabelStyle, ssfSoundSection, ssfTextSections } from "../ssf/ssf-parts.ts"
import { orientation } from "./dom"
import { ensurePngExtension } from "./skin-path"
import { isEditing } from "./edit-history"
import { renderSsfBacklightClipSection, ssfBoardBacklightSection, ssfKeyBacklightRow, ssfOpVideoPreview, ssfOpWebpPreview } from "./ssf-backlight-editor"
import { ssfOpeningAnimationSection } from "./ssf-opening-editor"
import { editSsfFile, renderGroup as renderSsfGroup, setSsfValue, ssfEntries, type SsfBlock } from "./ssf-fields"
import { mountToolbarIconSection } from "./property-rows"
import { actionButton } from "../dom-element.ts"
import { openImageResourceChooser } from "./resource-entry"
import { ssfAnimationInspector } from "./format-modules"
import { isSsfBoardPath, ssfDocument, ssfKeysPath, ssfPackage, ssfQwertyBoard, ssfSelectedBindings, ssfSkinPath, SSF_SOUNDS_PATH } from "./ssf-documents"
import { appState } from "./state"
import { layoutLabel } from "./file-tree"

import { skinMetadataSections } from "./skin-metadata"
import { syncMobileInspectorGroups } from "./mobile-layout"

type Group = { label: string; blocks: SsfBlock[]; code?: string; key?: string }

const IMAGE_KEYS = ["NORMAL", "PRESSED", "DISABLED", "NORMAL_ON", "PRESSED_ON"]
const FG_TEXT_LAYOUT_KEYS = ["LABEL_STYLE", "LABEL_POSITION", "LABEL_VISIBLE", "LABEL_ORIENTATION", "LABEL_HORIZONTAL_OFFSET", "MINOR_LABEL_STYLE", "MINOR_LABEL_POSITION", "MINOR_LABEL_VISIBLE", "MINOR_LABEL_HORIZONTAL_OFFSET"]
const FG_STYLE_KEYS = [...FG_TEXT_LAYOUT_KEYS, "ICON_RECT"]
const KEY_TEXT_KEYS = ["LABEL", "MINOR_LABEL"]
const KEY_GESTURE_KEYS = ["L_KEY"]
const KEY_KEYS = [...KEY_TEXT_KEYS, ...KEY_GESTURE_KEYS]
const VIEW_KEYS = ["BG_STYLE", "BG_COLOR", "MARGINS", "PADDINGS"]

/** Known model fields stay available when their INI values are absent. */
function supportedFields(path: string, section: string): string[] {
  if (path === "phoneTheme.ini") return section === "General" ? ["skin_name", "skin_author", "skin_contact", "skin_tip", "skin_version", "skin_version_self", "skin_id", "skin_type", "supports-screens", "preview_square", "preview_comp"] : []
  if (path === SSF_SOUNDS_PATH) return ["sound"]
  if (/^Anim_Style(?:_|$)/.test(section)) return ["BG_ANIM", "FG_ANIM", "SET_PRESSED", "DECO_ANIM", "DECO_ANIM_NUMBER"]
  if (/(?:^|\/)anim\.ini$/i.test(path) && /^Animation(?:_|$)/.test(section)) return ["DOWN_ANIM_OBJ", "UP_ANIM_OBJ", "ANCHOR"]
  if (/^TextStyle(?:_|$)/.test(section)) return TEXT_KEYS
  if (/^PopupBG(?:_|$)/.test(section)) return ["BG_IMAGE"]
  const document = ssfDocument(path)
  const namedBy = (keys: string[]) => document.entries().some((entry) => keys.includes(entry.key) && firstValue(entry.value) === section)
  if (/^FGStyle(?:_|$)/.test(section) || namedBy(["FG_STYLE"])) return FG_STYLE_KEYS
  if (/^(?:KeyBg_|SMA_|Foground_)/.test(section) || namedBy(["BG_IMAGE", "BG_IMAGES", "FG_IMAGES"])) return IMAGE_KEYS
  if (/^Key_/.test(section)) return /(?:^|\/)keys\.ini$/i.test(path) ? ["FG_IMAGES", "FG_RECT", "ANIM_STYLE"] : [...KEY_KEYS, "BG_IMAGES", "FG_STYLE", "ICON", "ICON_PRESSED"]
  if (section === "RootView") return [...VIEW_KEYS, "BG_IMAGE", "BG_FUNCTION_COLOR"]
  if (/^(?:CandidateView|CandidateCodeView|CandidateGridViewContainer|CloudView|ComposingView)/.test(section)) return [...VIEW_KEYS, "TEXT_STYLE", "TEXT_HIGHLIGHT_STYLE"]
  if (section === "General") return ["ICON_COLOR", "HIGH_LIGHT_ICON_COLOR", "POPUP_BG_COLOR", "POPUP_OFFSET_VERTICAL"]
  return []
}

function renderGroup(label: string, blocks: SsfBlock[], code?: string): Group | undefined {
  const shown = blocks.map((block) => {
    if (block.emptyAdd) return block
    const expected = [...new Set([...block.expect ?? [], ...supportedFields(block.path, block.section).filter((key) => !block.only || block.only.includes(key))])]
      .filter((key) => !block.omit?.includes(key))
    return expected.length ? { ...block, expect: expected } : block
  }).filter((block) => block.emptyAdd || block.template || block.expect || ssfDocument(block.path).sections().includes(block.section))
  return shown.length ? { label, blocks: shown, code } : undefined
}

function backgroundBlocks(skinPath: string, skin: IniDocument, binding: SsfKeyBinding): { blocks: SsfBlock[]; code?: string } {
  const background = ssfBackground(skin, binding)
  if (!background) {
    const owner = ownSection(skin, binding)
    return {
      blocks: [{
        path: skinPath,
        section: owner,
        title: "背景样式",
        emptyAdd: {
          key: "BG_IMAGES",
          label: "背景样式",
          run: () => openImageResourceChooser((resourceID) => {
            const file = ensurePngExtension(resourceID)
            editSsfFile(skinPath, (document) => {
              const images = firstValue(document.get(owner, "BG_IMAGES")) ?? freeSectionName(document, `SMA_${owner}`)
              setSsfValue(document, images, "NORMAL", file)
              setSsfValue(document, owner, "BG_IMAGES", images)
            })
          }),
        },
      }],
    }
  }
  if (background.owner) {
    return {
      blocks: [{
        path: skinPath,
        section: background.images,
        title: "背景样式",
        reference: { path: skinPath, section: background.owner, key: "BG_IMAGES" },
      }],
      code: background.images,
    }
  }
  // A shared default draws this key: editing it restyles every key of the class, so offer a copy.
  const copy = actionButton("单独设置", { icon: "copy-plus", size: "sm", disabled: !isEditing(), onClick: () => {
    const entries = ssfEntries(skinPath, background.images)
    editSsfFile(skinPath, (document) => {
      const owner = ownSection(document, binding)
      const images = freeSectionName(document, `SMA_${owner}`)
      document.appendSection(images, entries)
      setSsfValue(document, owner, "BG_IMAGES", images)
    })
  } })
  return {
    blocks: [{
      path: skinPath,
      section: background.images,
      title: "背景样式",
      note: "共享背景，修改影响其他按键",
      actions: [copy],
    }],
    code: background.images,
  }
}

function foregroundBlocks(skinPath: string, keysPath: string, skin: IniDocument, binding: SsfKeyBinding): SsfBlock[] {
  const keys = ssfDocument(keysPath)
  const foreground = ssfForeground(skin, keys, binding)
  const blocks: SsfBlock[] = []
  if (foreground?.kind === "keys") {
    blocks.push(
      { path: keysPath, section: foreground.images, title: "前景样式", reference: { path: keysPath, section: foreground.owner, key: "FG_IMAGES" } },
      { path: keysPath, section: foreground.owner, title: "前景区域", omit: ["FG_IMAGES", "ANIM_STYLE"], expect: ["FG_RECT"] },
    )
  } else if (foreground) {
    const images = ssfIconPair(skin, foreground.owner)?.images
    if (images) blocks.push({ path: skinPath, section: images, title: "图标", only: IMAGE_KEYS, expect: IMAGE_KEYS })
    blocks.push({ path: skinPath, section: foreground.owner, title: images ? "图标覆盖" : "图标", only: ["ICON", "ICON_PRESSED", "ICONS"], expect: ["ICON", "ICON_PRESSED"] })
  } else {
    const owner = ownSection(skin, binding)
    blocks.push({
      path: skinPath,
      section: owner,
      title: "前景样式",
      emptyAdd: {
        key: "FG_IMAGES",
        label: "前景样式",
        run: () => openImageResourceChooser((resourceID) => {
          const file = ensurePngExtension(resourceID)
          editSsfFile(keysPath, (document) => {
            const keyOwner = ownSection(document, binding)
            const images = freeSectionName(document, `Foground_${keyOwner}`)
            document.appendSection(images, [{ key: "NORMAL", value: file }, { key: "PRESSED", value: file }])
            setSsfValue(document, keyOwner, "FG_IMAGES", images)
            setSsfValue(document, keyOwner, "FG_RECT", "0,0,1,1")
          })
        }),
      },
    })
  }
  const fgOwner = binding.sections.find((section) => firstValue(skin.get(section, "FG_STYLE"))) ?? ownSection(skin, binding)
  const fgStyle = ssfForegroundLayout(skin, binding, appState.layoutPath, orientation.value === "land")?.fgStyle
  blocks.push({
    path: skinPath, section: fgStyle ?? freeSectionName(skin, `FGStyle_${fgOwner}`), title: "图标区域",
    only: ["ICON_RECT"], expect: ["ICON_RECT"],
    create: [{ key: "LABEL_STYLE", value: ssfTextSections(binding, ssfQwertyBoard())[0] }],
    bind: { section: fgOwner, key: "FG_STYLE" },
  })
  return blocks
}

function styleGroup(skinPath: string, keysPath: string, skin: IniDocument, binding: SsfKeyBinding, layer?: PreviewLayer): Group | undefined {
  if (layer === "background") {
    const bg = backgroundBlocks(skinPath, skin, binding)
    return renderGroup(previewLayerInfo(layer).label, bg.blocks, bg.code)
  }
  if (foregroundSlot(layer) !== undefined) {
    return renderGroup(previewLayerInfo(layer!).label, foregroundBlocks(skinPath, keysPath, skin, binding))
  }
  const bg = backgroundBlocks(skinPath, skin, binding)
  const fg = foregroundBlocks(skinPath, keysPath, skin, binding)
  return renderGroup("样式", [...bg.blocks, ...fg])
}

// What Sogou's TextStyle parser reads (theme/parse/parseimpl/w0.java); missing keys can be added.
const TEXT_KEYS = ["TEXT_COLOR", "TEXT_COLOR_PRESSED", "TEXT_SIZE", "TYPEFACE", "BOLD"]
const CANDIDATE_TEXT_KEYS = ["TEXT_COLOR", "TEXT_SIZE", "TYPEFACE", "BOLD"]

function textBlock(path: string, section: string, keys = TEXT_KEYS, extra: Partial<SsfBlock> = {}): SsfBlock {
  return {
    path,
    section,
    expect: keys,
    ...extra,
  }
}

/** Sogou draws a key's text with `Key_*` LABEL/MINOR_LABEL, `FG_STYLE`'s `LABEL_STYLE` and text layout. */
function textGroup(skinPath: string, skin: IniDocument, binding: SsfKeyBinding): Group | undefined {
  const keyOwner = binding.sections.find((section) => KEY_TEXT_KEYS.some((key) => skin.get(section, key) !== undefined)) ?? ownSection(skin, binding)
  const blocks: SsfBlock[] = [{
    path: skinPath, section: keyOwner, title: "显示文字", only: KEY_TEXT_KEYS, expect: KEY_TEXT_KEYS,
  }]
  const label = ssfLabelStyle(skin, binding)
  const fallbacks = ssfTextSections(binding, ssfQwertyBoard())
  const source = label?.style ?? fallbacks.find((section) => skin.sections().includes(section)) ?? fallbacks[0]
  if (!label?.style) {
    blocks.push(textBlock(skinPath, source, TEXT_KEYS, { title: "文字样式", note: "使用默认文字样式" }))
  } else {
    const { owner, fgStyle, style } = label
    if (style.startsWith(`TextStyle_${owner}`)) {
      blocks.push(textBlock(skinPath, style, TEXT_KEYS, { title: "文字样式" }))
    } else {
      // A shared style restyles every key using it: copy it and the FG_STYLE that names it for this key alone.
      const copy = actionButton("单独设置", { icon: "copy-plus", size: "sm", disabled: !isEditing(), onClick: () => editSsfFile(skinPath, (document) => {
        const ownStyle = freeSectionName(document, `TextStyle_${owner}`)
        document.appendSection(ownStyle, ssfEntries(skinPath, style))
        const ownFgStyle = freeSectionName(document, `FGStyle_${owner}`)
        document.appendSection(ownFgStyle, [...ssfEntries(skinPath, fgStyle).filter((entry) => entry.key !== "LABEL_STYLE"), { key: "LABEL_STYLE", value: ownStyle }])
        const rest = (document.get(owner, "FG_STYLE") ?? "").split(",").slice(1)
        setSsfValue(document, owner, "FG_STYLE", [ownFgStyle, ...rest].join(","))
      }) })
      blocks.push(textBlock(skinPath, style, TEXT_KEYS, {
        title: "文字样式",
        note: "共享文字样式，修改影响其他按键",
        actions: [copy],
      }))
    }
  }
  const fgOwner = binding.sections.find((section) => firstValue(skin.get(section, "FG_STYLE"))) ?? ownSection(skin, binding)
  const fgStyle = ssfForegroundLayout(skin, binding, appState.layoutPath, orientation.value === "land")?.fgStyle
  blocks.push({
    path: skinPath, section: fgStyle ?? freeSectionName(skin, `FGStyle_${fgOwner}`), title: "文字布局",
    only: FG_TEXT_LAYOUT_KEYS, expect: FG_TEXT_LAYOUT_KEYS,
    create: [{ key: "LABEL_STYLE", value: fallbacks[0] }],
    bind: { section: fgOwner, key: "FG_STYLE" },
  })
  return renderGroup("文字", blocks)
}

function animationGroup(keysPath: string, binding: SsfKeyBinding): Group | undefined {
  const keys = ssfDocument(keysPath)
  const owner = binding.sections.find((section) => keys.get(section, "ANIM_STYLE")) ?? ownSection(keys, binding)
  const blocks: SsfBlock[] = [{
    path: keysPath,
    section: owner,
    only: ["ANIM_STYLE"],
    expect: ["ANIM_STYLE"],
  }]
  return renderGroup("动画", blocks)
}

function soundGroup(binding: SsfKeyBinding | undefined): Group | undefined {
  const sounds = ssfDocument(SSF_SOUNDS_PATH)
  const section = ssfSoundSection(sounds, binding)
  if (section) {
    return renderGroup("音效", [{
      path: SSF_SOUNDS_PATH,
      section,
      note: binding && section === "Key" ? "使用默认音效" : undefined,
    }])
  }
  const owner = binding ? binding.sections.find((name) => !/_Land/.test(name)) ?? binding.sections[0] : "Key"
  return renderGroup("音效", [{
    path: SSF_SOUNDS_PATH,
    section: owner,
    title: "按键音效",
    expect: ["sound"],
    note: binding && sounds.get("Key", "sound") ? `默认音效：${sounds.get("Key", "sound")}` : undefined,
  }])
}

/** Sogou keys only support long-press (`L_KEY`), never swipe gestures. */
function gestureGroup(skinPath: string, binding: SsfKeyBinding): Group | undefined {
  const handled = ["BG_IMAGES", "ICON", "ICON_PRESSED", "ICONS", "FG_STYLE", "TEXT_COLOR", "TEXT_COLOR_PRESSED", ...KEY_TEXT_KEYS]
  const blocks: SsfBlock[] = binding.sections
    .filter((section) => ssfEntries(skinPath, section).some((entry) => !handled.includes(entry.key)))
    .map((section) => ({ path: skinPath, section, omit: handled }))
  if (!blocks.length) blocks.push({ path: skinPath, section: ownSection(ssfDocument(skinPath), binding), omit: handled })
  blocks[0].expect = KEY_GESTURE_KEYS
  return renderGroup("手势", blocks)
}

function keyGroups(binding: SsfKeyBinding, layer?: PreviewLayer): Group[] {
  const skinPath = ssfSkinPath()
  const keysPath = ssfKeysPath()
  if (!skinPath || !keysPath) return []
  const skin = ssfDocument(skinPath)
  return [
    styleGroup(skinPath, keysPath, skin, binding, layer),
    textGroup(skinPath, skin, binding),
    animationGroup(keysPath, binding),
    soundGroup(binding),
    gestureGroup(skinPath, binding),
  ].filter((group): group is Group => Boolean(group))
}

function imageBlocks(skinPath: string, skin: IniDocument, section: string, key: string, title: string): SsfBlock[] {
  const block = (name: string, extra: Partial<SsfBlock> = {}): SsfBlock => ({ path: skinPath, section: name, ...extra })
  const target = firstValue(skin.get(section, key))
  if (target && !/\.\w+$/.test(target)) return [block(target, { title, reference: { path: skinPath, section, key }, expect: IMAGE_KEYS })]
  if (target) return []
  return [block(section, {
    title,
    emptyAdd: {
      key,
      label: title,
      run: () => openImageResourceChooser((resourceID) => {
        const file = ensurePngExtension(resourceID)
        editSsfFile(skinPath, (document) => {
          const images = freeSectionName(document, `Bg_${section}`)
          document.appendSection(images, [{ key: "NORMAL", value: file }])
          setSsfValue(document, section, key, images, [{ key: "BG_STYLE", value: "1" }])
        })
      }),
    },
  })]
}

/** Only the selected board or candidate area contributes property groups. */
function boardGroups(keyboardOnly = false): Group[] {
  const skinPath = ssfSkinPath()
  if (!skinPath) return []
  const skin = ssfDocument(skinPath)
  const nineKey = appState.layoutDocument?.sections().includes("LIST")
  const block = (section: string, extra: Partial<SsfBlock> = {}): SsfBlock => ({ path: skinPath, section, ...extra })
  const referenced = (section: string, key: string, title: string) => imageBlocks(skinPath, skin, section, key, title)
  const candidate = orientation.value === "land" && skin.sections().includes("CandidateViewLand") ? "CandidateViewLand" : "CandidateView"
  const backgroundFields = ["BG_STYLE", "BG_COLOR"]
  const candidateBackground = keyboardOnly && appState.selectedCandidate === true
  const groups: Array<[string, SsfBlock[]]> = [
    // Sogou skips RootView / CandidateView without BG_STYLE (frame/b0.java), so a new one starts with it.
    [keyboardOnly ? "键盘背景" : "面板", [block("RootView", { expect: ["BG_STYLE", "BG_IMAGE", "BG_COLOR", "BG_FUNCTION_COLOR"], create: [{ key: "BG_STYLE", value: "1" }] }), ...skin.sections().includes("WALLPAPER") ? [block("WALLPAPER")] : []]],
    [candidateBackground ? "候选栏背景" : "样式", [block(candidate, {
      title: candidateBackground ? "候选栏背景" : "样式",
      omit: /\.\w+$/.test(firstValue(skin.get(candidate, "BG_IMAGE")) ?? "") ? [] : ["BG_IMAGE"],
      only: candidateBackground ? [...backgroundFields, "BG_IMAGE"] : undefined,
      expect: candidateBackground ? backgroundFields : [...backgroundFields, "MARGINS"],
      create: [{ key: "BG_STYLE", value: "1" }],
    }), ...referenced(candidate, "BG_IMAGE", "候选栏背景")]],
    ["文字", [textBlock(skinPath, "TextStyle_Candidate", CANDIDATE_TEXT_KEYS), textBlock(skinPath, "TextStyle_Candidate_Highlight", ["TEXT_COLOR"])]],
    ["输入区", [block("ComposingView", { expect: ["BG_STYLE", "BG_COLOR"], create: [{ key: "BG_STYLE", value: "2" }] }), textBlock(skinPath, "TextStyle_Composing", CANDIDATE_TEXT_KEYS)]],
    ...nineKey ? [["列表", [
      block("CandidateCodeView", { omit: ["BG_IMAGE", "BG_IMAGES"].filter((key) => !/\.\w+$/.test(firstValue(skin.get("CandidateCodeView", key)) ?? "")), create: [{ key: "BG_STYLE", value: "1" }] }),
      ...referenced("CandidateCodeView", "BG_IMAGE", "符号列背景"),
      ...referenced("CandidateCodeView", "BG_IMAGES", "符号列单元格"),
      textBlock(skinPath, firstValue(skin.get("CandidateCodeView", "TEXT_STYLE")) ?? "TextStyle_Text", CANDIDATE_TEXT_KEYS),
      block("TextStyle_Popup_Code"),
    ]] as [string, SsfBlock[]]] : [],
  ]
  return groups
    .filter(([label]) => keyboardOnly ? label === (candidateBackground ? "候选栏背景" : "键盘背景") : appState.selectedCandidate === "input" ? label === "输入区" : appState.selectedCandidate
      ? ["样式", "文字", "输入区"].includes(label)
      : label === (appState.selectedKeySections.some(isListCell) ? "列表" : "面板"))
    .map(([label, blocks]) => renderGroup(label, blocks))
    .filter((group): group is Group => Boolean(group))
}

/** Every section of a Sogou INI file, one group each. */
function fileGroups(path: string): Group[] {
  const document = ssfDocument(path)
  const sections = [...new Set([...document.sections(), .../phoneSkin\.ini$/i.test(path) ? ["RootView", "CandidateView", "ComposingView", "General"] : []])]
  const references = new Map<string, Array<{ key: string; target: string }>>()
  for (const section of sections) {
    for (const key of ["BG_IMAGE", "BG_IMAGES", "FG_IMAGES"]) {
      const target = firstValue(document.get(section, key))
      if (target && !/\.\w+$/.test(target)) {
        const list = references.get(section) ?? []
        list.push({ key, target })
        references.set(section, list)
      }
    }
  }
  const referencedSections = new Set([...references.values()].flatMap((items) => items.map(({ target }) => target)))
  return sections.flatMap((section) => {
    if (referencedSections.has(section)) return []
    const label = path === "phoneTheme.ini" && section === "General" ? "皮肤信息" : ssfSectionLabel(section)
    const refs = references.get(section) ?? []
    const backgroundMode = section === "ComposingView" ? "2" : /^(?:RootView|CandidateView|CandidateViewLand|CandidateCodeView)$/.test(section) ? "1" : undefined
    const blocks: SsfBlock[] = [{ path, section, omit: refs.map(({ key }) => key), ...(backgroundMode ? { create: [{ key: "BG_STYLE", value: backgroundMode }] } : {}) }]
    for (const { key, target } of refs) blocks.push({ path, section: target, title: ssfSectionLabel(target), expect: IMAGE_KEYS, reference: { path, section, key } })
    if (/^CandidateView/.test(section) && !firstValue(document.get(section, "BG_IMAGE"))) blocks.push(...imageBlocks(path, document, section, "BG_IMAGE", "候选栏背景"))
    if (section === "CandidateCodeView") {
      for (const [key, title] of [["BG_IMAGE", "符号列背景"], ["BG_IMAGES", "符号列单元格"]]) {
        if (!firstValue(document.get(section, key))) blocks.push(...imageBlocks(path, document, section, key, title))
      }
    }
    const group = renderGroup(label, blocks, section)
    return group ? [{ ...group, key: section }] : []
  })
}

/** Inspector header for a board or its selected keys: the board / key class name and the file it lives in. */
export { ssfImageLibraryPayload, ssfSoundLibraryPayload, replaceSsfImageStyleReferences } from "./ssf-media-fields"

export function ssfInspectorTitle(): { name: string; context: string } | undefined {
  if (appState.animationDesignMode !== "all") return ssfAnimationInspector?.ssfAnimationInspectorTitle()
  const path = appState.selectedPath
  const skinPath = ssfSkinPath()
  if (!skinPath || !isSsfBoardPath(path) || path !== appState.layoutPath) return
  const bindings = ssfSelectedBindings()
  if (appState.selectedCandidate) return { name: "候选栏与工具栏", context: skinPath }
  if (!appState.selectedKeySections.length) return { name: layoutLabel(path.split("/").pop()!), context: skinPath }
  const primary = bindings[0]?.binding.sections.find((section) => !/_Land/.test(section)) ?? bindings[0]?.binding.sections[0]
  const name = appState.selectedKeySections.length > 1 ? `已选 ${appState.selectedKeySections.length} 个按键` : primary ? ssfSectionLabel(primary) : "按键"
  return { name, context: bindings.length > 1 ? `${skinPath} · 共同属性` : primary ? `${skinPath.split("/").slice(-2).join("/")} · ${primary}` : skinPath }
}

/** Match blocks by their role in a group, then keep only fields present on every selected key. */
function commonKeyGroups(selections: Group[][]): Group[] {
  return selections[0].flatMap((group) => {
    const peers = selections.map((groups) => groups.find((item) => item.label === group.label))
    if (peers.some((peer) => !peer)) return []
    const blocks = group.blocks.flatMap((block, index) => {
      const matches = peers.map((peer) => peer!.blocks[index])
      if (matches.some((match) => !match || match.emptyAdd || (match.title ?? "") !== (block.title ?? ""))) return []
      const entries = matches.map((match) => ssfEntries(match.path, match.section).filter((entry) => !match.omit?.includes(entry.key) && (!match.only || match.only.includes(entry.key))))
      const only = entries[0].filter((entry) => entries.every((list) => list.some((item) => item.key === entry.key))).map((entry) => entry.key)
      return only.length || block.expect ? [{ path: block.path, section: block.section, title: block.title, only, expect: block.expect, create: block.create, bind: block.bind,
        peers: matches.slice(1).map(({ path, section, create, bind }) => ({ path, section, create, bind })),
      }] : []
    })
    return blocks.length ? [{ label: group.label, blocks }] : []
  })
}

/**
 * Fills `container` for the current Sogou selection and returns whether there was anything to show.
 * Multiple selected keys expose only their common fields and write to every matching class.
 */
export function populateSsfInspector(container: HTMLElement, layer?: PreviewLayer): boolean {
  const context = JSON.stringify([appState.selectedPath, appState.selectedKeySections, appState.selectedCandidate])
  const expanded = new Set(container.dataset.ssfContext === context
    ? Array.from(container.querySelectorAll<HTMLDetailsElement>("details[data-ssf-states][open]"), (details) => details.dataset.ssfStates)
    : [])
  container.replaceChildren()
  if (!ssfPackage()) return false
  if (!layer && appState.animationDesignMode !== "all" && ssfAnimationInspector) {
    return ssfAnimationInspector.populateSsfAnimationInspector(container)
  }
  const path = appState.selectedPath
  let groups: Group[] = []
  if (isSsfBoardPath(path) && path === appState.layoutPath) {
    const bindings = ssfSelectedBindings()
    groups = layer === "keyboard" || appState.selectedCandidate || !bindings.length
      ? boardGroups(layer === "keyboard")
      : bindings.length > 1 ? commonKeyGroups(bindings.map(({ binding }) => keyGroups(binding, layer))) : keyGroups(bindings[0].binding, layer)
  } else if (appState.archive?.isText(path) && /\.ini$/i.test(path)) {
    groups = fileGroups(path)
  }
  if (layer) {
    const labels = foregroundSlot(layer) !== undefined ? [previewLayerInfo(layer).label, "文字"]
      : layer === "background" ? [previewLayerInfo(layer).label, "样式"]
      : [appState.selectedCandidate === true ? "候选栏背景" : previewLayerInfo(layer).label]
    groups = groups.filter(group => labels.includes(group.label))
  }
  if (path === "op.ini") {
    const clipSections = ssfBacklightClipSections(ssfDocument(path))
    container.append(...groups.flatMap(({ label, blocks, code, key }) => {
      if (key && clipSections.has(key)) return [renderSsfBacklightClipSection(key)]
      const group = renderSsfGroup(label, blocks, code, key)
      if (group && key && /^(?:StartItem|PopAnimItem)/i.test(key)) {
        const doc = ssfDocument(path)
        const pic = doc.get(key, "pic_path")?.trim() ?? ""
        const loop = /^PopAnimItem/i.test(key) ? Number(doc.get(key, "loop_count")?.trim() ?? -1) : 1
        const player = ssfOpWebpPreview(pic, ssfSectionLabel(key), Number.isFinite(loop) ? loop : -1)
        const body = group.querySelector(".ui-subsection")
        if (player && body) body.prepend(player)
      } else if (group && key && /^VideoItem/i.test(key)) {
        const doc = ssfDocument(path)
        const video = doc.get(key, "video_path")?.trim() ?? ""
        const placeholder = doc.get(key, "keyboard_bg")?.trim()
        const player = ssfOpVideoPreview(video, placeholder, ssfSectionLabel(key))
        const body = group.querySelector(".ui-subsection")
        if (player && body) body.prepend(player)
      }
      return group ? [group] : []
    }))
  } else {
    const selectedBindings = isSsfBoardPath(path) && path === appState.layoutPath ? ssfSelectedBindings() : []
    const isAnimFile = /(?:^|\/)anim\.ini$/i.test(path)
    container.append(...groups.flatMap(({ label, blocks, code, key }) => {
      const group = renderSsfGroup(label, blocks, code, key)
      if (group && path === "phoneTheme.ini" && blocks.some(block => block.section === "General")) return skinMetadataSections([...group.querySelectorAll<HTMLElement>(".ui-field")])
      if (group && isAnimFile && key) {
        const doc = ssfDocument(path)
        const isStyle = /^Anim_Style(?:_|$)/i.test(key)
        const isAnimation = !isStyle && (/^Animation(?:_|$)/i.test(key) || doc.get(key, "DOWN_ANIM_OBJ") !== undefined || doc.get(key, "UP_ANIM_OBJ") !== undefined)
        const body = group.querySelector(".ui-subsection")
        if ((isStyle || isAnimation) && body) {
          const host = document.createElement("div")
          body.prepend(host)
          const previewKey = isStyle ? "ANIM_STYLE" : /DECO/i.test(key) ? "DECO_ANIM" : /FG/i.test(key) ? "FG_ANIM" : "BG_ANIM"
          void import("./ssf-animation-picker").then(({ ssfAnimationPreview }) => {
            if (host.isConnected) host.replaceWith(ssfAnimationPreview(path, previewKey, key, false))
          })
        }
      }
      if (group && label === "动画" && selectedBindings.length) {
        const backlightRow = ssfKeyBacklightRow(selectedBindings)
        const body = group.querySelector(".ui-subsection")
        if (backlightRow && body) body.append(backlightRow)
      }
      return group ? [group] : []
    }))
    if (!layer && isSsfBoardPath(path) && path === appState.layoutPath && !appState.selectedCandidate && !selectedBindings.length && !appState.selectedKeySections.some(isListCell)) {
      const opening = ssfOpeningAnimationSection()
      if (opening) container.append(opening)
      const backlightGroup = ssfBoardBacklightSection()
      if (backlightGroup) container.append(backlightGroup)
    }
  }
  if (!layer && appState.selectedCandidate !== "input" && (appState.selectedCandidate || /phoneSkin\.ini$/i.test(path))) {
    const archive = appState.archive, selectedPath = appState.selectedPath
    mountToolbarIconSection(container, () => appState.archive === archive && appState.selectedPath === selectedPath, syncMobileInspectorGroups)
  }
  for (const details of container.querySelectorAll<HTMLDetailsElement>("details[data-ssf-states]")) {
    details.open = expanded.has(details.dataset.ssfStates)
  }
  container.dataset.ssfContext = context
  container.dataset.path = path
  return container.childElementCount > 0
}
