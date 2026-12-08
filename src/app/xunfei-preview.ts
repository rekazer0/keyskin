import { skinImageBitmap } from "../atlas.ts"
import { IniDocument } from "../ini.ts"
import type { SkinArchive } from "../skin.ts"
import { preview } from "./canvas-interaction"
import { candidateArea, candidateBackgroundCanvas, toolbarStrip } from "./dom"
import { applyDeviceKeyboardGeometry, devicePreviewTransparent, updatePanelTools } from "./preview-render"
import { appState } from "./state"

/** The first matching configuration directory in the skin's native resolution order. */
function xunfeiConfigDir(archive: SkinArchive, names: string[]): string | undefined {
  for (const dir of ["config/", "1080/", "720/"]) {
    if (archive.getBytes(dir + "offset.ini") || archive.getBytes(dir + "style.ini")) return dir
  }
  const path = names.find(name => /^[^/]+\/\d{3,4}\/(?:offset|style)\.ini$/.test(name))
    ?? names.find(name => /(?:^|\/)(?:offset|style)\.ini$/.test(name))
  return path?.slice(0, path.lastIndexOf("/") + 1)
}

function xunfeiPanelSize(archive: SkinArchive, dir: string): { width: number; height: number } {
  const offsetPath = `${dir}offset.ini`
  if (archive.isText(offsetPath)) {
    const doc = IniDocument.parse(archive.getText(offsetPath))
    const w = Number(doc.get("PANEL", "W") ?? doc.get("PANEL", "Width") ?? 0)
    const h = Number(doc.get("PANEL", "H") ?? doc.get("PANEL", "Height") ?? 0)
    if (w > 0 && h > 0) return { width: w, height: h }
  }
  const stylePath = `${dir}style.ini`
  if (archive.isText(stylePath)) {
    const doc = IniDocument.parse(archive.getText(stylePath))
    const size = doc.get("PANEL", "SIZE")?.split(",").map(Number)
    if (size && size[0] > 0 && size[1] > 0) return { width: size[0], height: size[1] }
  }
  return { width: 1080, height: 585 }
}

export function refreshXunfeiPreview(): boolean {
  const archive = appState.archive
  if (!archive || (archive.format !== "it" && archive.format !== "itx")) return false
  const names = archive.names()
  const dir = xunfeiConfigDir(archive, names) ?? ""
  const { width, height } = xunfeiPanelSize(archive, dir)

  // Xunfei has no candidate bar support yet
  candidateArea.hidden = true
  toolbarStrip.hidden = true
  toolbarStrip.dataset.path = ""
  candidateBackgroundCanvas.hidden = true

  preview.setResolver(undefined)
  preview.setOffsets(undefined)
  preview.setDefaults(undefined)
  preview.setTheme("light")
  preview.setTransparent(devicePreviewTransparent())
  preview.setPanel("", width, height)
  preview.setDocument(undefined, appState.layoutPath)
  preview.setLegacyAnimation(undefined)
  preview.setLegacyShowAnimation(undefined)
  preview.setLegacyHints(undefined, undefined, false)
  preview.setAnimation(undefined)
  preview.setNativeItems(undefined)

  preview.setScene(async () => {
    let path: string | undefined
    if (archive.isText(dir + "image.ini")) {
      const images = archive.readIni(dir + "image.ini")
      for (const section of images.sections()) {
        const src = (images.get(section, "SRC") ?? images.get(section, "Src") ?? images.get(section, "src"))?.trim().replaceAll("\\", "/")
        if (!src) continue
        path = [src, dir + "res/" + src, dir + src, "res/" + src].find(name => archive.getBytes(name))
        if (path) break
      }
    }
    path ??= names.find(name => /(?:^|\/)(?:bg|background)\.(?:jpe?g|png|webp)$/i.test(name))
      ?? names.find(name => /\.(?:jpe?g|png|webp)$/i.test(name))
    const bytes = path && archive.getBytes(path)
    const image = bytes && await skinImageBitmap(bytes)
    if (!image) return
    return { background: [{ kind: "image", rect: { x: 0, y: 0, width, height },
      visual: { image, source: [0, 0, image.width, image.height] } }], keys: [] }
  })

  const surfaceHeight = updatePanelTools(width, height)
  appState.activeKeyboardGeometry = { panelWidth: width, panelHeight: surfaceHeight, candidateHeight: 0, candidateInputHeight: 0 }
  applyDeviceKeyboardGeometry(width, surfaceHeight, 0, 0)
  return true
}
