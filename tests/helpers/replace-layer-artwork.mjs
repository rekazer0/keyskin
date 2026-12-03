/** Drive the layer writer in native format tests; the canvas gesture is covered separately. */
export async function replaceLayerArtwork(page, target, bytes) {
  await page.evaluate(async ({ target, bytes }) => {
    const { appState } = await import('/src/app/state.ts')
    const { replaceLayoutImage } = await import('/src/app/layout-image-replace.ts')
    const { pngImage } = await import('/src/app/file-operations.ts')
    const image = new Uint8Array(bytes)
    const bitmap = await pngImage(image)
    const { width, height } = bitmap
    bitmap.close()
    const sections = target === 'panel' || target === 'candidate' ? [] : appState.selectedKeySections
    await replaceLayoutImage({ target, bytes: image, width, height, sections, layer: { check() {} } })
  }, { target, bytes: [...bytes] })
}
