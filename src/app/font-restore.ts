import type { SkinArchive } from "../skin.ts"
import { skinStylePaths } from "../font-files.ts"
import { ask } from "./ask"

/** 打开带字体切片的皮肤时询问是否还原成可编辑的文字；还原记为未保存的修改，保存时按当时的字体重新切片。 */
export async function offerBakedFontRestore(archive: SkinArchive): Promise<void> {
  if (archive.format !== "bds" && archive.format !== "bdi") return
  const candidates = skinStylePaths(archive.names()).flatMap(path => {
    const css = archive.getText(path)
    return css.includes("BAKED_") ? [{ path, css }] : []
  })
  if (!candidates.length) return
  const { bakedImageBase, usesBakedFontImage, withoutBakedStyles } = await import("../font-bake.ts")
  const restores = candidates.flatMap(({ path, css }) => {
    const text = withoutBakedStyles(css)
    return text === undefined ? [] : [{ path, text }]
  })
  if (!restores.length) return
  const choice = await ask({
    title: "还原按键文字？",
    detail: `这个皮肤的按键文字是导出时切成的图片。还原后可以直接修改文字、字号、颜色和文字阴影，导出 ${archive.format.toUpperCase()} 时会重新切片。`,
    actions: [
      { value: "cancel", label: "保留图片" },
      { value: "restore", label: "还原文字", variant: "primary" },
    ],
  })
  if (choice !== "restore") return
  for (const { path, text } of restores) {
    archive.setText(path, text)
    if (!usesBakedFontImage(text)) {
      archive.delete(`${bakedImageBase(path)}.png`)
      archive.delete(`${bakedImageBase(path)}.til`)
    }
  }
}
