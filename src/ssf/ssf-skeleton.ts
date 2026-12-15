// Sogou's official keyboard skeleton (layouts and built-in artwork extracted from the Sogou APK, in
// the canvas's INI schema) laid out for one look of a skin at the skin's resolution. The SSF canvas
// takes its key sections and geometry from here; the Baidu export paints the skin's look onto it.

import { strToU8 } from "fflate"
import { IniDocument } from "../ini.ts"
import { scaleIniDocument } from "../panel-tools.ts"
import { SkinArchive } from "../skin.ts"
import type { SsfTheme, SsfPackage } from "./ssf-package.ts"
import { ssfKeyActions } from "./ssf-keymap.ts"

const utf8Decoder = new TextDecoder()

function size(value: string | undefined): number[] {
  return value?.split(",").map((part) => Number(part.trim())) ?? []
}

/** Layout units per skeleton unit, per orientation, and the factor text sizes follow. */
export function ssfSkeletonScale(base: SkinArchive, panelWidth?: number): { port: [number, number]; land: [number, number]; text: number } {
  const panel = base.isText("light/skin/port/gen.ini") ? IniDocument.parse(base.getText("light/skin/port/gen.ini")).get("PANEL", "SIZE") : undefined
  const templateWidth = size(panel)[0] || 480
  const scale = (panelWidth || templateWidth) / templateWidth
  const scales = { port: [scale, scale] as [number, number], land: [scale, scale] as [number, number], text: panelWidth ? scale : 1 }
  // Sogou PhoneSkinMgr's SkinUILayoutHelper.getSkinSize uses separate landscape dimensions.
  const landscape = new Map([[1080, [1920, 570]], [720, [1280, 380]], [480, [854, 260]]]).get(panelWidth ?? 0)
  if (landscape && base.isText("light/skin/land/gen.ini")) {
    const [width, height] = size(IniDocument.parse(base.getText("light/skin/land/gen.ini")).get("PANEL", "SIZE"))
    if (width > 0 && height > 0) scales.land = [landscape[0] / width, landscape[1] / height]
  }
  return scales
}

/** Copies the skeleton's `light/skin` tree to `theme`'s, layouts scaled to `panelWidth`. */
export function copySsfSkeleton(base: SkinArchive, theme: SsfTheme, output: Map<string, Uint8Array>, panelWidth?: number, skin?: IniDocument): void {
  const scales = ssfSkeletonScale(base, panelWidth)
  const prefix = "light/skin/"
  for (const path of base.names()) {
    if (!path.startsWith(prefix) || path.endsWith("/")) continue
    const name = path.slice(prefix.length)
    if (name === "Info.txt" || name === "demo.png") continue
    let bytes = base.getBytes(path)!
    const orientation = name.match(/^(port|land)\/.*\.(?:ini|cnd)$/i)?.[1] as "port" | "land" | undefined
    const [xScale, yScale] = orientation ? scales[orientation] : [1, 1]
    if (orientation) {
      const document = scaleIniDocument(IniDocument.parse(utf8Decoder.decode(bytes)), xScale, yScale)
      for (const section of document.sections().filter((section) => /^KEY\d+$/.test(section))) {
        const action = document.get(section, "CENTER")
        if (!action) continue
        for (const [field, value] of Object.entries(ssfKeyActions(name.split("/").pop()!, action, document.get(section, "SSF_SECTION"), skin, orientation === "land"))) {
          document.set(section, field, value)
        }
      }
      bytes = strToU8(document.toString())
    }
    output.set(`${theme}/skin/${name}`, bytes)
  }
}

/**
 * Sogou's official skeleton for each look of the skin, a read-only package of its own (a Sogou skin has
 * no layouts): the canvas takes its boards (key sections, geometry, built-in labels) from here and paints
 * the skin's own files onto them. It is never part of the document.
 */
export function ssfSkeleton(pkg: SsfPackage, template: SkinArchive): SkinArchive {
  const files = new Map<string, Uint8Array>()
  for (const theme of pkg.themes.keys()) copySsfSkeleton(template, theme, files, Number(pkg.resolution), pkg.skin(theme))
  // Stored the way a two-look BDS package keeps them (`light/port/…`), which reads back as `light/skin/port/…`.
  return SkinArchive.fromSourceFiles([...files].map(([path, data]) => ({ path: path.replace(/^(light|dark)\/skin\//, "$1/"), data })))
}
