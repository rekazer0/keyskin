import { AtlasResolver, type TextVisual } from "../atlas.ts"
import { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import type { SsfPackage, SsfTheme } from "../ssf/ssf-package.ts"
import { animateSsfScene } from "../ssf/ssf-motion.ts"
import { SsfLook } from "../ssf/ssf-look.ts"
import { SsfStyles, ssfBoardScene, ssfCandidateScene } from "../ssf/ssf-scene.ts"
import { preview, previewDevicePixelWidth, toolbarPreview } from "./canvas-interaction"
import { toolbarConfigPath } from "./config-context"
import { hintPreviewEnabled } from "./dom"
import { ssfDocumentPackage } from "./ssf-preview"
import { ssfPackage, ssfSkeleton, ssfTheme } from "./ssf-documents"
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
  const boards = ssfSkeleton()
  const candidates = candidatePath && boards?.isText(candidatePath) ? IniDocument.parse(boards.getText(candidatePath)) : undefined
  const barHeight = candidates && !toolbarPreview.canvas.closest("[hidden]") ? toolbarPreview.panelHeight : 0
  const size = { width: preview.panelWidth, height: preview.surfaceHeight }
  const popups = hintPreviewEnabled.checked
  preview.setScene(() => ssfBoardScene(styles, skeleton, name, orientation === "land", { ...size, barHeight })
    .then((scene) => animateSsfScene(scene, styles, layout, name, orientation === "land", popups, screenWidth)))
  const templateCandidates = candidatePath && templateText(candidatePath.split("/").pop()!)
  if (candidates && templateCandidates) {
    setCandidateScenes(() => ssfCandidateScene(styles, candidates, templateCandidates, resolver, {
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
  const visual = (section: string): TextVisual | undefined => {
    const look = styles.text([section], scale)
    const color = styles.color(section)
    const visual: TextVisual = {
      ...color ? { color } : {},
      ...look.size ? { fontSize: look.size } : {},
      ...look.font ? { fontName: look.font } : {},
      ...look.weight ? { weight: look.weight } : {},
    }
    return Object.keys(visual).length ? visual : undefined
  }
  // Sogou highlights the first candidate with its own style.
  return { words: visual("TextStyle_Candidate"), first: visual("TextStyle_Candidate_Highlight"), input: visual("TextStyle_Composing") }
}

/** A Sogou skin's candidate words, first candidate and input code; a field it leaves out keeps the built-in look. */
export function nativeCandidateText(width: number): CandidateText | undefined {
  const archive = appState.archive
  return archive?.format === "ssf" ? ssfCandidateText(archive, width) : undefined
}
