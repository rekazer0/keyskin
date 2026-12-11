import { AtlasResolver, type TextVisual } from "../atlas.ts"
import { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import type { SsfPackage, SsfTheme } from "../ssf/ssf-package.ts"
import { animateSsfScene } from "../ssf/ssf-motion.ts"
import { SsfLook } from "../ssf/ssf-look.ts"
import { ssfNineKeyGroup } from "../ssf/ssf-keymap.ts"
import { SsfStyles, ssfBoardScene, ssfCandidateScene } from "../ssf/ssf-scene.ts"
import { candidatePreview } from "../simulation.ts"
import { preview, previewDevicePixelWidth, toolbarPreview } from "./canvas-interaction"
import { toolbarConfigPath } from "./config-context"
import { hintPreviewEnabled } from "./dom"
import { ssfDocumentPackage } from "./ssf-preview"
import { ssfPackage, ssfTheme } from "./ssf-documents"
import { appState } from "./state"
import { setCandidateScenes, type CandidateText } from "./candidate-scenes"

export { loadSogouTemplate, rebuildSsfPreview, switchSsfPreviewLayout } from "./ssf-preview"

export function ssfCandidateLook(archive: SkinArchive, width: number): SsfLook {
  return new SsfLook(ssfDocumentPackage(archive), ssfTheme(), [], width)
}

export async function ssfToolbarImages() {
  const pkg = ssfPackage(), archive = appState.archive
  return pkg && archive ? new SsfStyles(archive, pkg, ssfTheme()).toolbarImages() : []
}

// A few input sequences recorded on Sogou Android for the offline preview.
const pinyinExamples = new Map([
  ["h", { input: "h", candidates: ["好", "还", "个", "给", "和", "会", "号"] }],
  ["k", { input: "l", candidates: ["了", "就", "来", "看", "家", "啦", "开"] }],
  ["hk", { input: "h'l", candidates: ["哈喽", "黄金", "感觉", "好看", "H5"] }],
  ["hkh", { input: "g'ji", candidates: ["高级", "护理", "还", "国际", "管理", "估计"] }],
])

function hasSsfNineKeyPinyin(): boolean {
  return appState.archive?.format === "ssf" && /\/(?:py_9.*|big_9)\.ini$/i.test(appState.layoutPath)
}

export function ssfPinyinPreview(input: string): ReturnType<typeof candidatePreview> | undefined {
  if (!hasSsfNineKeyPinyin()) return
  const example = pinyinExamples.get(input)
  if (example) return { composing: true, ...example }
}

function ssfPinyinColumn(): string[] | undefined {
  if (!hasSsfNineKeyPinyin()) return
  const first = appState.simulatedComposition[0] ?? ""
  if (!first) return
  const group = ssfNineKeyGroup(first)
  return group ? [...group.toLowerCase(), ...group] : [first]
}

export function ssfScenes(archive: SkinArchive, draft?: SsfPackage): boolean {
  const template = appState.sogouTemplate
  const match = appState.layoutPath.match(/^(light|dark)\/skin\/(port|land)\/([^/]+)\.ini$/)
  const layout = appState.layoutDocument
  if (!template || !match || !layout) return false
  const [, theme, orientation, name] = match
  const templatePath = (file: string) => `light/skin/${orientation}/${file}`
  const templateText = (file: string) => template.isText(templatePath(file)) ? IniDocument.parse(template.getText(templatePath(file))) : undefined
  const templateLayout = templateText(`${name}.ini`)
  if (!templateLayout) return false
  const pkg = draft ?? ssfDocumentPackage(archive)
  const screenWidth = previewDevicePixelWidth()
  const styles = new SsfStyles(archive, pkg, theme as SsfTheme, screenWidth ? screenWidth / preview.panelWidth : 1)
  const resolver = new AtlasResolver(template, "light", orientation)
  const templateGen = templateText("gen.ini")
  const width = (document?: IniDocument) => Number(document?.get("PANEL", "SIZE")?.split(",")[0])
  const scale = width(layout) && width(templateGen) ? width(layout) / width(templateGen) : 1
  const skeleton = { layout, template: templateLayout, resolver, offsets: templateGen, scale }
  const candidatePath = toolbarConfigPath()
  const candidates = toolbarPreview.document
  const barHeight = candidates && !toolbarPreview.canvas.closest("[hidden]") ? toolbarPreview.panelHeight : 0
  const size = { width: preview.panelWidth, height: preview.surfaceHeight }
  const popups = hintPreviewEnabled.checked
  // S4 改变候选栏的状态，键盘继续使用同一个原生场景和正在播放的动画。
  let boardScene: ReturnType<typeof ssfBoardScene> | undefined
  preview.setScene(() => boardScene ??= ssfBoardScene(styles, skeleton, name, orientation === "land", { ...size, barHeight }, ssfPinyinColumn)
    .then((scene) => animateSsfScene(scene, styles, layout, name, orientation === "land", popups, screenWidth)))
  const templateCandidates = candidatePath && templateText(candidatePath.split("/").pop()!)
  if (candidates && templateCandidates) {
    setCandidateScenes(() => ssfCandidateScene(styles, candidates, templateCandidates, resolver, orientation === "land", {
      width: toolbarPreview.panelWidth,
      height: toolbarPreview.panelHeight,
      panelHeight: size.height,
    }))
  }
  return true
}

function ssfCandidateText(archive: SkinArchive, width: number): CandidateText | undefined {
  const theme = appState.layoutPath.match(/^(light|dark)\//)?.[1] as SsfTheme | undefined
  if (!theme) return
  const styles = new SsfStyles(archive, ssfDocumentPackage(archive), theme)
  const scale = width / styles.sogouWidth
  const visual = (section: string, fallbackSize?: number): TextVisual | undefined => {
    const look = styles.text([section], scale)
    const color = styles.color(section)
    const visual: TextVisual = {
      ...color ? { color } : {},
      ...(look.size ?? fallbackSize) ? { fontSize: look.size ?? fallbackSize } : {},
      ...look.font ? { fontName: look.font } : {},
      ...look.weight ? { weight: look.weight } : {},
    }
    return Object.keys(visual).length ? visual : undefined
  }
  const words = visual("TextStyle_Candidate", width * 60 / 1080)
  // A first candidate without an explicit size shares the other candidates' size.
  return { words, first: visual("TextStyle_Candidate_Highlight", words?.fontSize), input: visual("TextStyle_Composing") }
}

/** A Sogou skin's candidate words, first candidate and input code; a field it leaves out keeps the built-in look. */
export function nativeCandidateText(width: number): CandidateText | undefined {
  const archive = appState.archive
  return archive?.format === "ssf" ? ssfCandidateText(archive, width) : undefined
}
