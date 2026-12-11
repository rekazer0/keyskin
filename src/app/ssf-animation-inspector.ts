// Sogou (SSF) Animation Workspace adapter reusing the shared BDS `renderAnimationResource` UI
// (DESIGN.md §10「动画资源」): unified list of `op.ini` backlight / opening / overlay / video effects
// and `anim.ini` key press/release/decoration animations, docked player on canvas, style & key
// filters, and native SSF parameter sections in the inspector.

import {
  renderAnimationResource,
  type AnimationListItem,
  type AnimationStyleItem,
} from "../animation-inspector.ts"
import type { AnimationPlayerOptions } from "../animation-player.ts"
import { emptyClip } from "../animation-preview-model.ts"
import { IniDocument } from "../ini.ts"
import type { PreviewItem } from "../preview-items.ts"
import {
  createSsfBacklightClip,
  deleteSsfBacklightClip,
  duplicateSsfBacklightClip,
  isNoopBacklightFrames,
  parseSsfBacklight,
  parseSsfOpeningAnimation,
  parseSsfPopAnim,
  parseSsfVideoBackground,
  readSsfBacklightDelay,
  resolveSsfBacklightImagePath,
  resolveSsfVideoPath,
  splitSsfList,
  ssfBacklightBoardKind,
  ssfBacklightFrames,
  ssfBacklightKeyCode,
  ssfThemeStatusName,
} from "../ssf/ssf-backlight.ts"
import { ssfKeyBinding } from "../ssf/ssf-keymap.ts"
import { ssfSectionLabel } from "../ssf/ssf-labels.ts"
import { SsfMotion } from "../ssf/ssf-motion.ts"
import { freeSectionName, ssfAnimStyle } from "../ssf/ssf-parts.ts"
import { SsfStyles } from "../ssf/ssf-scene.ts"
import { animationModeTitle } from "./animation-shell"
import {
  keyAnimationItems,
  keyboardPlayback,
  rememberAnimation,
  selectAnimation,
  selectedAnimation,
  selectAnimationStyle,
  selectedAnimationStyle,
  shownInAnimationView,
  styleAnimationItems,
} from "./animation-resource"
import { preview, previewDevicePixelWidth } from "./canvas-interaction"
import { orientation } from "./dom"
import { isEditing } from "./edit-history"
import { showStatus } from "./file-operations"
import { renderSsfBacklightClipSection, commitSsfOpChange } from "./ssf-backlight-editor"
import { ssfDocument, ssfKeysPath, ssfPackage, ssfSkinPath, ssfTheme, ssfThemeFolder } from "./ssf-documents"
import { editSsfFile, renderGroup as renderSsfGroup } from "./ssf-fields"
import { appState } from "./state"

const OP_PATH = "op.ini"

type SsfAnimItem = {
  id: string
  source: "op" | "anim"
  kind: "backlight" | "opening" | "pop" | "video" | "motion" | "deco"
  section: string
  particle: boolean
  listItem: AnimationListItem
}

function ssfAnimPath(): string | undefined {
  const pkg = ssfPackage()
  if (!pkg) return undefined
  return pkg.path(ssfTheme(), "anim.ini")
}

function targetAnimPath(): string {
  return ssfAnimPath() ?? `${ssfThemeFolder()}anim.ini`
}

function listValues(doc: IniDocument, section: string, key: string): string[] {
  return splitSsfList(doc.get(section, key))
}

function isDecorationAnimation(anim: IniDocument, section: string, decoRefs: ReadonlySet<string>): boolean {
  if (decoRefs.has(section)) return true
  const objects = [...listValues(anim, section, "DOWN_ANIM_OBJ"), ...listValues(anim, section, "UP_ANIM_OBJ")]
  return objects.some((obj) => Boolean(anim.get(obj, "IMG")?.trim()))
}

function animDurationMs(anim: IniDocument, section: string): number {
  const objects = [...listValues(anim, section, "DOWN_ANIM_OBJ"), ...listValues(anim, section, "UP_ANIM_OBJ")]
  const measureTrack = (name: string | undefined, seen = new Set<string>()): number => {
    if (!name || seen.has(name) || seen.size > 16 || !anim.hasSection(name)) return 0
    seen.add(name)
    const delay = Number(anim.get(name, "START_DELAY")) || 0
    const children = listValues(anim, name, "ANIM_SET")
    if (children.length) {
      const seq = anim.get(name, "PLAY_METHOD")?.trim() === "1"
      const lengths = children.map((child) => measureTrack(child, new Set(seen)))
      return delay + (seq ? lengths.reduce((a, b) => a + b, 0) : Math.max(0, ...lengths))
    }
    const duration = Number(anim.get(name, "DURATION")) || 0
    const repeat = Number(anim.get(name, "REPEAT_COUNT"))
    const passes = Number.isFinite(repeat) && repeat > 0 ? repeat + 1 : 1
    return delay + duration * passes
  }
  return Math.max(0, ...objects.map((obj) => measureTrack(anim.get(obj, "ANIM")?.trim())))
}

/** Collects referenced sub-sections (Anim_Obj_*, Anim_*, Keyframe_*) of an `Animation_*` for right-panel editing. */
function collectAnimSubsections(anim: IniDocument, rootSection: string): string[] {
  const ordered: string[] = [rootSection]
  const seen = new Set<string>([rootSection])
  const push = (name: string | undefined) => {
    if (!name || seen.has(name) || !anim.hasSection(name)) return false
    seen.add(name)
    ordered.push(name)
    return true
  }
  const visitAnim = (name: string | undefined, depth = 0) => {
    if (!name || depth > 8 || !push(name)) return
    for (const child of listValues(anim, name, "ANIM_SET")) visitAnim(child, depth + 1)
    for (const kf of listValues(anim, name, "KEYFRAME")) push(kf)
  }
  for (const obj of [...listValues(anim, rootSection, "DOWN_ANIM_OBJ"), ...listValues(anim, rootSection, "UP_ANIM_OBJ")]) {
    if (push(obj)) visitAnim(anim.get(obj, "ANIM")?.trim())
  }
  return ordered
}

function buildSsfItems(): {
  items: SsfAnimItem[]
  styles: AnimationStyleItem[]
  styleToItemIds: Map<string, Set<string>>
  itemToStyles: Map<string, AnimationStyleItem[]>
  animPath: string | undefined
  animDoc: IniDocument | undefined
  opDoc: IniDocument | undefined
} {
  const archive = appState.archive
  const pkg = ssfPackage()
  const theme = ssfTheme()
  const items: SsfAnimItem[] = []
  const styles: AnimationStyleItem[] = []
  const styleToItemIds = new Map<string, Set<string>>()
  const itemToStyles = new Map<string, AnimationStyleItem[]>()

  const linkStyle = (styleItem: AnimationStyleItem, itemId: string) => {
    let set = styleToItemIds.get(styleItem.id)
    if (!set) styleToItemIds.set(styleItem.id, set = new Set())
    set.add(itemId)
    const list = itemToStyles.get(itemId) ?? []
    if (!list.includes(styleItem)) list.push(styleItem)
    itemToStyles.set(itemId, list)
  }

  const opDoc = archive?.isText(OP_PATH) ? ssfDocument(OP_PATH) : undefined
  if (pkg && opDoc) {
    const backlight = parseSsfBacklight(pkg, theme, opDoc)
    if (backlight) {
      const usageCount = new Map<string, number>()
      for (const map of Object.values(backlight.keyMaps)) {
        for (const clipName of map.values()) usageCount.set(clipName, (usageCount.get(clipName) ?? 0) + 1)
      }
      for (const clipName of backlight.clipOrder) {
        const clip = backlight.clips.get(clipName)
        if (!clip) continue
        const id = `op:${clipName}`
        const detail = clip.noop ? "透明占位" : `${clip.rawFrames.length} 帧 · ${clip.rawFrames.length * clip.timeDelay} ms`
        items.push({
          id,
          source: "op",
          kind: "backlight",
          section: clipName,
          particle: false,
          listItem: {
            id,
            title: ssfSectionLabel(clipName),
            info: clipName,
            kind: "背光动效",
            icon: "sparkles",
            detail,
            uses: usageCount.get(clipName) ?? 0,
            particle: false,
          },
        })
      }
      for (const [board, sectionName] of Object.entries(backlight.boardSections)) {
        if (!sectionName) continue
        const map = backlight.keyMaps[board as keyof typeof backlight.keyMaps]
        const uniqueClips = [...new Set(map.values())]
        if (!uniqueClips.length) continue
        const styleItem: AnimationStyleItem = {
          id: `op-map:${sectionName}`,
          title: ssfSectionLabel(sectionName),
          detail: `${map.size} 个按键背光`,
          count: uniqueClips.length,
        }
        styles.push(styleItem)
        for (const clipName of uniqueClips) linkStyle(styleItem, `op:${clipName}`)
      }
    }
    const opening = parseSsfOpeningAnimation(pkg, theme, opDoc)
    if (opening) {
      const id = `op:${opening.section}`
      items.push({
        id,
        source: "op",
        kind: "opening",
        section: opening.section,
        particle: false,
        listItem: {
          id,
          title: ssfSectionLabel(opening.section),
          info: opening.section,
          kind: "开屏动画",
          icon: "play",
          detail: opening.picPath,
          uses: 1,
          particle: false,
          problem: opening.resolvedPath ? undefined : `未找到图片 ${opening.picPath}`,
        },
      })
    }
    const pop = parseSsfPopAnim(pkg, theme, opDoc)
    if (pop) {
      const id = `op:${pop.section}`
      items.push({
        id,
        source: "op",
        kind: "pop",
        section: pop.section,
        particle: false,
        listItem: {
          id,
          title: ssfSectionLabel(pop.section),
          info: pop.section,
          kind: "浮层动画",
          icon: "layers",
          detail: `${pop.loopCount < 0 ? "循环" : `${pop.loopCount} 次`} · ${pop.picPath}`,
          uses: 1,
          particle: false,
          problem: pop.resolvedPath ? undefined : `未找到图片 ${pop.picPath}`,
        },
      })
    }
    const video = parseSsfVideoBackground(pkg, theme, opDoc)
    if (video) {
      const id = `op:${video.section}`
      items.push({
        id,
        source: "op",
        kind: "video",
        section: video.section,
        particle: false,
        listItem: {
          id,
          title: ssfSectionLabel(video.section),
          info: video.section,
          kind: "动态背景",
          icon: "film",
          detail: video.videoPath,
          uses: 1,
          particle: false,
          problem: video.resolvedPath ? undefined : `未找到视频 ${video.videoPath}`,
        },
      })
    }
  }

  const animPath = ssfAnimPath()
  const animDoc = animPath && archive?.isText(animPath) ? ssfDocument(animPath) : undefined
  if (animDoc) {
    const decoRefs = new Set<string>()
    const refCounts = new Map<string, number>()
    const styleSections = animDoc.sections().filter((s) => /^Anim_Style(?:_|$)/i.test(s))
    for (const styleSection of styleSections) {
      const bg = animDoc.get(styleSection, "BG_ANIM")?.trim()
      const fg = animDoc.get(styleSection, "FG_ANIM")?.trim()
      const deco = animDoc.get(styleSection, "DECO_ANIM")?.trim()
      if (deco) decoRefs.add(deco)
      const referenced = [...new Set([bg, fg, deco].filter((v): v is string => Boolean(v)))]
      const tags = [bg && "背景", fg && "前景", deco && "装饰"].filter(Boolean) as string[]
      if (referenced.length) {
        const styleItem: AnimationStyleItem = {
          id: `anim-style:${styleSection}`,
          title: ssfSectionLabel(styleSection),
          detail: tags.join(" · ") || styleSection,
          count: referenced.length,
        }
        styles.push(styleItem)
        for (const target of referenced) {
          refCounts.set(target, (refCounts.get(target) ?? 0) + 1)
          linkStyle(styleItem, `anim:${target}`)
        }
      }
    }
    const animSections = animDoc.sections().filter((section) =>
      /^Animation(?:_|$)/i.test(section) || animDoc.get(section, "DOWN_ANIM_OBJ") !== undefined || animDoc.get(section, "UP_ANIM_OBJ") !== undefined)
    for (const section of animSections) {
      const id = `anim:${section}`
      const isDeco = isDecorationAnimation(animDoc, section, decoRefs)
      const hasDown = Boolean(animDoc.get(section, "DOWN_ANIM_OBJ")?.trim())
      const hasUp = Boolean(animDoc.get(section, "UP_ANIM_OBJ")?.trim())
      const ms = animDurationMs(animDoc, section)
      const phases = [hasDown && "按下", hasUp && "抬起"].filter(Boolean).join(" / ")
      items.push({
        id,
        source: "anim",
        kind: isDeco ? "deco" : "motion",
        section,
        particle: isDeco,
        listItem: {
          id,
          title: ssfSectionLabel(section),
          info: section,
          kind: isDeco ? "装饰动效" : "按键动效",
          icon: isDeco ? "wand-sparkles" : "zap",
          detail: [ms > 0 ? `${Math.round(ms)} ms` : "未设时长", phases].filter(Boolean).join(" · "),
          uses: refCounts.get(section) ?? 0,
          particle: isDeco,
        },
      })
    }
  }

  return { items, styles, styleToItemIds, itemToStyles, animPath, animDoc, opDoc }
}

function keyPlaysItem(item: SsfAnimItem, key: PreviewItem, animDoc: IniDocument | undefined, opDoc: IniDocument | undefined): boolean {
  const pkg = ssfPackage()
  if (!pkg) return false
  const theme = ssfTheme()
  const layoutName = appState.layoutPath.split("/").pop() ?? "py_26.ini"
  const layoutDoc = appState.layoutDocument
  const sourceSection = layoutDoc?.get(key.section, "SSF_SECTION")?.trim()
  if (item.source === "op" && item.kind === "backlight" && opDoc) {
    const config = parseSsfBacklight(pkg, theme, opDoc)
    const board = ssfBacklightBoardKind(layoutName)
    const code = key.center ? ssfBacklightKeyCode(layoutName, key.center, sourceSection) : undefined
    return Boolean(board && code !== undefined && config?.keyMaps[board].get(code) === item.section)
  }
  if (item.source === "anim" && animDoc) {
    const skinPath = ssfSkinPath()
    const keysPath = ssfKeysPath()
    if (!skinPath || !keysPath) return false
    const binding = ssfKeyBinding(layoutName, key.center, orientation.value === "land", sourceSection, layoutDoc?.get(key.section, "SSF_BG"))
    const style = ssfAnimStyle(animDoc, ssfDocument(skinPath), ssfDocument(keysPath), binding)
    if (!style) return false
    return ["BG_ANIM", "FG_ANIM", "DECO_ANIM"].some((field) => animDoc.get(style, field)?.trim() === item.section)
  }
  return false
}

function playerOptionsFor(item: SsfAnimItem, animDoc: IniDocument | undefined, opDoc: IniDocument | undefined, thumbnail: boolean): AnimationPlayerOptions {
  const archive = appState.archive!
  const pkg = ssfPackage()!
  const theme = ssfTheme()
  if (item.source === "op" && opDoc) {
    if (item.kind === "backlight") {
      const rawFrames = ssfBacklightFrames(opDoc, item.section)
      const delay = readSsfBacklightDelay(opDoc, item.section)
      const duration = isNoopBacklightFrames(rawFrames) ? 0 : rawFrames.length * delay
      const styles = new SsfStyles(archive, pkg, theme)
      return {
        clip: {
          ...emptyClip(),
          duration,
          lanes: duration > 0 ? [{ label: ssfSectionLabel(item.section), start: 0, duration, passes: 1 }] : [],
          notes: isNoopBacklightFrames(rawFrames) ? ["透明占位（无背光效果）"] : [],
        },
        key: `ssf-ws-bg|${theme}|${item.section}|${delay}|${rawFrames.join(",")}`,
        thumbnail,
        native: isNoopBacklightFrames(rawFrames) ? undefined : async () => {
          const scene = await preview.sceneForState()
          const target = scene?.keys.find((k) => k.section === appState.animationKeys[0]) ?? scene?.keys[0]
          if (!target) return
          const builder = await SsfMotion.loadBacklightPreview(styles, { width: preview.panelWidth, height: preview.panelHeight }, item.section, opDoc)
          return builder ? { key: target, effects: builder(target) } : undefined
        },
        keyboard: thumbnail ? undefined : keyboardPlayback((key) => keyPlaysItem(item, key, animDoc, opDoc)),
      }
    }
    if (item.kind === "opening" || item.kind === "pop") {
      const pic = opDoc.get(item.section, "pic_path")?.trim() ?? ""
      const resolved = pic ? resolveSsfBacklightImagePath(pkg, theme, pic) : undefined
      const loop = item.kind === "pop" ? Number(opDoc.get(item.section, "loop_count")?.trim() ?? -1) : 1
      const passes = loop < 0 ? 1 : Math.max(1, Number.isFinite(loop) ? loop : 1)
      return {
        clip: {
          ...emptyClip(),
          images: pic ? [{ file: pic, start: 0, duration: 0, passes, offset: [0, 0] }] : [],
          lanes: [{ label: ssfSectionLabel(item.section), start: 0, duration: 0, passes, unbounded: loop < 0 }],
          notes: loop < 0 ? ["循环动画：预览一个观察周期"] : [],
        },
        key: `ssf-ws-op|${resolved ?? pic}|${loop}`,
        thumbnail,
        readFile: () => resolved ? archive.getBytes(resolved) : undefined,
      }
    }
    const videoPath = opDoc.get(item.section, "video_path")?.trim() ?? ""
    const resolved = videoPath ? resolveSsfVideoPath(pkg, theme, videoPath) : undefined
    const placeholder = opDoc.get(item.section, "keyboard_bg")?.trim()
    const resolvedPlaceholder = placeholder ? resolveSsfBacklightImagePath(pkg, theme, placeholder) : undefined
    const mime = /\.webm$/i.test(resolved ?? videoPath) ? "video/webm" : "video/mp4"
    return {
      clip: {
        ...emptyClip(),
        images: videoPath ? [{
          file: videoPath, start: 0, duration: 0, passes: 1, offset: [0, 0],
          media: { kind: "video", lane: 0, placeholder: resolvedPlaceholder },
        }] : [],
        lanes: [{ label: ssfSectionLabel(item.section), start: 0, duration: 0, passes: 1, unbounded: true }],
        notes: ["循环视频背景：预览一个播放周期"],
      },
      key: `ssf-ws-video|${resolved ?? videoPath}`,
      thumbnail,
      media: () => {
        const bytes = resolved ? archive.getBytes(resolved) : undefined
        return bytes ? { bytes, mime } : undefined
      },
    }
  }

  // anim.ini Animation_* section
  const styles = new SsfStyles(archive, pkg, theme)
  const previewField = item.kind === "deco" ? "DECO_ANIM" : /FG/i.test(item.section) ? "FG_ANIM" : "BG_ANIM"
  const ms = animDoc ? animDurationMs(animDoc, item.section) : 0
  return {
    clip: {
      ...emptyClip(),
      duration: ms,
      lanes: ms > 0 ? [{ label: ssfSectionLabel(item.section), start: 0, duration: ms, passes: 1 }] : [],
    },
    key: `ssf-ws-anim|${theme}|${item.section}|${animDoc?.toString().length ?? 0}`,
    thumbnail,
    native: async () => {
      if (!animDoc) return
      const scene = await preview.sceneForState()
      const target = scene?.keys.find((k) => k.section === appState.animationKeys[0]) ?? scene?.keys[0]
      if (!target) return
      const motion = await SsfMotion.load(styles, { width: preview.panelWidth, height: preview.panelHeight }, animDoc, previewDevicePixelWidth())
      const effects = motion?.effects([{ section: target.section, rect: target.rect, binding: { sections: [], defaults: [], keyClass: "char" } }], {
        section: item.section, field: previewField,
      })
      return effects ? { key: target, effects } : undefined
    },
    keyboard: thumbnail ? undefined : keyboardPlayback((key) => keyPlaysItem(item, key, animDoc, opDoc)),
  }
}

function createSsfAnimIniEntry(kind: "motion" | "particle"): void {
  const path = targetAnimPath()
  let created = ""
  editSsfFile(path, (doc) => {
    created = freeSectionName(doc, kind === "particle" ? "Animation_Deco" : "Animation_Key")
    const obj = freeSectionName(doc, kind === "particle" ? "Anim_Obj_Deco" : "Anim_Obj_Key")
    const anim = freeSectionName(doc, kind === "particle" ? "Anim_Deco" : "Anim_Scale")
    const kf = freeSectionName(doc, "Keyframe")
    if (!doc.hasSection("Anim_Style_Key")) {
      doc.appendSection("Anim_Style_Key", [{ key: kind === "particle" ? "DECO_ANIM" : "BG_ANIM", value: created }])
    }
    doc.appendSection(created, [{ key: "DOWN_ANIM_OBJ", value: obj }, { key: "ANCHOR", value: "0" }])
    doc.appendSection(obj, kind === "particle"
      ? [{ key: "IMG", value: "" }, { key: "POS_ANCHOR", value: "0" }, { key: "ANIM", value: anim }]
      : [{ key: "ANIM", value: anim }])
    doc.appendSection(anim, [
      { key: "TYPE", value: kind === "particle" ? "4" : "2" },
      { key: "DURATION", value: "200" },
      { key: "INTERPOLATOR", value: "2" },
      { key: "KEYFRAME", value: kf },
    ])
    doc.appendSection(kf, [
      { key: "TIME", value: "0,1" },
      { key: "VALUE", value: kind === "particle" ? "255,0" : "1,0.9" },
    ])
  })
  if (created) {
    rememberAnimation(`anim:${created}`)
    showStatus(`已新建搜狗动画 ${created}`)
  }
}

function parameterSectionsFor(entry: SsfAnimItem, animPath: string | undefined, animDoc: IniDocument | undefined): HTMLElement[] {
  if (entry.source === "op") {
    if (entry.kind === "backlight") return [renderSsfBacklightClipSection(entry.section, { showPreview: false })]
    const group = renderSsfGroup(ssfSectionLabel(entry.section), [{ path: OP_PATH, section: entry.section }], entry.section, entry.section)
    return group ? [group] : []
  }
  if (!animPath || !animDoc) return []
  const sections: HTMLElement[] = []
  for (const name of collectAnimSubsections(animDoc, entry.section)) {
    const expect = name === entry.section ? ["DOWN_ANIM_OBJ", "UP_ANIM_OBJ", "ANCHOR"] : undefined
    const group = renderSsfGroup(ssfSectionLabel(name), [{ path: animPath, section: name, expect }], name, name)
    if (group) sections.push(group)
  }
  return sections
}

export function ssfAnimationInspectorTitle(): { name: string; context: string } | undefined {
  if (appState.archive?.format !== "ssf" || appState.animationDesignMode === "all") return undefined
  const { items } = buildSsfItems()
  const count = items.filter((item) => shownInAnimationView(item.particle)).length
  return {
    name: animationModeTitle(appState.animationDesignMode),
    context: `${appState.selectedPath} · ${count} 个${appState.animationDesignMode === "particle" ? "装饰" : "动效"}`,
  }
}

export function populateSsfAnimationInspector(container: HTMLElement): boolean {
  const pkg = ssfPackage()
  if (!appState.archive || appState.archive.format !== "ssf" || !pkg) return false
  const theme = ssfTheme()
  const statusName = ssfThemeStatusName(pkg, theme)
  const { items: allEntries, styles, styleToItemIds, itemToStyles, animPath, animDoc, opDoc } = buildSsfItems()
  const byId = new Map(allEntries.map((entry) => [entry.id, entry]))
  const visible = allEntries.filter((entry) => shownInAnimationView(entry.particle))

  const { items: keyItems, keyFilter } = keyAnimationItems(
    visible.map((entry) => entry.listItem),
    (id, key) => {
      const found = byId.get(id)
      return Boolean(found && keyPlaysItem(found, key, animDoc, opDoc))
    },
  )

  const shownIds = new Set(visible.map((entry) => entry.id))
  const visibleStyles = styles.filter((style) => [...(styleToItemIds.get(style.id) ?? [])].some((id) => shownIds.has(id)))
  const { items, styleFilter } = styleAnimationItems(
    keyItems,
    visibleStyles,
    (id, styleId) => Boolean(styleToItemIds.get(styleId)?.has(id)),
  )

  const selected = selectedAnimation(items)
  const entry = selected ? byId.get(selected) : undefined
  const editingStyleId = appState.animationStyleEditing ? selectedAnimationStyle() : undefined
  const styleSections = (): HTMLElement[] => {
    if (!editingStyleId) return []
    if (editingStyleId.startsWith("op-map:")) {
      const sectionName = editingStyleId.slice("op-map:".length)
      const group = renderSsfGroup(ssfSectionLabel(sectionName), [{ path: OP_PATH, section: sectionName }], sectionName, sectionName)
      return group ? [group] : []
    }
    if (editingStyleId.startsWith("anim-style:") && animPath) {
      const sectionName = editingStyleId.slice("anim-style:".length)
      const group = renderSsfGroup(ssfSectionLabel(sectionName), [{ path: animPath, section: sectionName, expect: ["BG_ANIM", "FG_ANIM", "SET_PRESSED", "DECO_ANIM", "DECO_ANIM_NUMBER"] }], sectionName, sectionName)
      return group ? [group] : []
    }
    return []
  }

  const createOptions: Array<[string, string]> = appState.animationDesignMode === "particle"
    ? [["particle", "装饰动效"]]
    : [["backlight", "背光动效"], ["motion", "按键动效"], ["particle", "装饰动效"]]

  renderAnimationResource(container, {
    listContext: JSON.stringify([appState.layoutPath, theme, appState.animationKeys]),
    listSource: appState.archive,
    mode: appState.animationDesignMode,
    particleCount: allEntries.filter((item) => item.particle).length,
    totalCount: allEntries.length,
    context: `${appState.selectedPath} · SSF`,
    styleLinks: entry ? itemToStyles.get(entry.id) : undefined,
    sectionClass: "document-property-section",
    items,
    selected,
    keyFilter,
    styles: visibleStyles.length ? {
      noun: "样式",
      icon: "paintbrush",
      items: visibleStyles,
      selected: selectedAnimationStyle(),
      onSelect: selectAnimationStyle,
    } : undefined,
    styleFilter,
    editable: isEditing(),
    onSelect: selectAnimation,
    thumbnail: (id) => {
      const target = byId.get(id)
      return target ? playerOptionsFor(target, animDoc, opDoc, true) : { clip: emptyClip(), key: id }
    },
    create: {
      options: createOptions,
      run: (kind) => {
        if (kind === "backlight") {
          let created = ""
          commitSsfOpChange((op) => {
            created = createSsfBacklightClip(op, theme, { statusName })
          }, false)
          if (created) {
            rememberAnimation(`op:${created}`)
            showStatus(`已新建背光动效 ${created}`)
            selectAnimation(`op:${created}`)
          }
        } else {
          createSsfAnimIniEntry(kind === "particle" ? "particle" : "motion")
        }
      },
    },
    duplicate: entry && (entry.kind === "backlight" || entry.source === "anim") ? () => {
      if (entry.kind === "backlight") {
        let copy = ""
        commitSsfOpChange((op) => {
          copy = duplicateSsfBacklightClip(op, theme, entry.section, statusName)
        }, false)
        if (copy) {
          rememberAnimation(`op:${copy}`)
          showStatus(`已复制背光动效 ${copy}`)
          selectAnimation(`op:${copy}`)
        }
      } else if (animPath && animDoc) {
        let copy = ""
        editSsfFile(animPath, (doc) => {
          copy = freeSectionName(doc, entry.section.replace(/\d+$/, "") || "Animation_Copy")
          doc.appendSection(copy, doc.entries(entry.section).map(({ key, value }) => ({ key, value })))
        })
        if (copy) {
          rememberAnimation(`anim:${copy}`)
          showStatus(`已复制搜狗动画 ${copy}`)
          selectAnimation(`anim:${copy}`)
        }
      }
    } : undefined,
    remove: entry && (entry.kind === "backlight" || entry.source === "anim") ? {
      blocked: entry.source === "anim" && entry.listItem.uses > 0 ? "请先解除 Anim_Style 引用" : undefined,
      run: () => {
        if (entry.kind === "backlight") {
          commitSsfOpChange((op) => deleteSsfBacklightClip(op, entry.section))
          showStatus(`已删除背光动效 ${entry.section}`)
        } else if (animPath) {
          editSsfFile(animPath, (doc) => doc.removeSections([entry.section]))
          showStatus(`已删除搜狗动画 ${entry.section}`)
        }
      },
    } : undefined,
    player: entry ? playerOptionsFor(entry, animDoc, opDoc, false) : undefined,
    sections: editingStyleId ? styleSections() : entry ? parameterSectionsFor(entry, animPath, animDoc) : [],
  })
  container.dataset.path = appState.selectedPath
  return true
}
