export const maxProjectPixels = 48_000_000

export function designPixelBudget(): (pixels: number) => void {
  let total = 0
  return (pixels) => {
    total += pixels
    if (total > maxProjectPixels) throw new Error("皮肤图片与布局超出 PSD 原尺寸导出容量上限，未缩小布局")
  }
}
