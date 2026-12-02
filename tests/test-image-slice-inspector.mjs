import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { chromium, webkit } from "playwright"
import { createServer } from "vite"
import { bdsFixture } from "../tests/helpers/baidu-fixture.mjs"
import { SkinArchive } from "../src/skin.ts"
import { decodePng, encodePng } from "../src/ssf/ssf-png.ts"
import { bdaAnimatedSkinBytes } from "../tests/helpers/bda-animation-fixture.mjs"
import { sxiAnimationFixture } from "../tests/helpers/sxi-animation-fixture.mjs"
import { ssfFixture } from "../tests/helpers/ssf-fixture.mjs"
import { confirmDeletion } from "../tests/helpers/ask-dialogs.mjs"
import { dismissStartupDisclaimer } from "../tests/helpers/open-editor-template.mjs"

const archive = SkinArchive.open(bdsFixture())
for (const path of archive.names().filter(path => archive.isImage(path))) {
  archive.setBytes(path, encodePng({ width: 32, height: 16, data: new Uint8Array(32 * 16 * 4).fill(0x80) }))
}

const button = { width: 32, height: 16, data: new Uint8Array(32 * 16 * 4) }
for (let i = 0; i < button.width * button.height; i++) {
  const x = i % button.width
  button.data.set(x < 12 ? [255, 0, 0, 255] : x < 18 ? [0, 255, 0, 255] : [0, 0, 255, 255], i * 4)
}
archive.setBytes('light/res/btn.png', encodePng(button))

const grid = { width: 35, height: 25, data: new Uint8Array(35 * 25 * 4) }
for (let y = 0; y < grid.height; y++) {
  for (let x = 0; x < grid.width; x++) {
    if (x % 5 < 4 && y % 5 < 4) grid.data[(y * grid.width + x) * 4 + 3] = 255
  }
}

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 41924, strictPort: false, hmr: false } })
await server.listen()
mkdirSync(".ui-current", { recursive: true })
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" })
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
      await dismissStartupDisclaimer(page)
      await page.locator("#browser-open").setInputFiles({ name: "切片.bds", mimeType: "application/octet-stream", buffer: Buffer.from(archive.toBytes("bds")) })
      await page.waitForFunction(() => !document.querySelector("#open").disabled && (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled))
      const close = page.locator("#file-operation-dialog[open] #file-operation-close")
      if (await close.isVisible()) await close.click()
      await page.getByRole("button", { name: "编辑模式", exact: true }).click()
      await page.locator('[data-workspace-page="resources"]').click()
      await page.locator('[data-resource-style-type="image"]').click()
      await page.locator('#resource-gallery .ui-style-card').first().click()
      await page.waitForFunction(() => !document.querySelector("#style-detail-previews").hidden && document.querySelector("#style-detail-normal").getContext("2d").getImageData(0, 0, 128, 88).data.some(value => value))
      await page.locator('[data-resource-page="image"]').click()
      const card = page.locator('#resource-gallery .ui-image-card[data-path$="/btn.png"]')
      await card.click()
      await page.locator('#image-resource-slices [role="option"]').first().waitFor()
      assert.equal(await page.locator('#image-resource-slices [role="option"]').count(), 2)
      assert.equal(await page.locator('#image-resource-preview-frame img').isVisible(), true)
      assert.equal(await page.locator('#resource-list-view :is(#resource-rename, #resource-delete)').count(), 0)
      for (const id of ['resource-rename', 'resource-delete', 'atlas-copy-image', 'atlas-create-image', 'atlas-import-folder']) {
        assert.equal(await page.locator(`.resource-detail-heading #${id}`).isVisible(), true, id)
      }
      const savedState = () => page.evaluate(async () => {
        const { appState } = await import("/src/app/state.ts")
        return { undo: appState.undoStack.length, til: appState.archive.getText("light/res/btn.til") }
      })
      const before = await savedState()
      await card.dblclick()
      const dialog = page.locator('#atlas-editor-dialog[open]')
      const cancel = dialog.getByRole('button', { name: '取消', exact: true })
      const save = dialog.getByRole('button', { name: '保存', exact: true })
      const width = dialog.locator('[data-tile-source="2"]')
      await dialog.waitFor()
      assert.equal(await dialog.locator('#atlas-canvas').isVisible(), true)
      assert.equal(await dialog.locator('#tile-inspector').isVisible(), true)
      assert.equal(await dialog.getByText('引用', { exact: true }).count(), 0)
      assert.equal(await dialog.locator('#atlas-copy-image').count(), 0)
      assert.equal(await cancel.evaluate(button => button === document.activeElement), true)
      assert.equal(await page.locator('.workspace #resource-gallery').isVisible(), true)
      await page.screenshot({ path: `.ui-current/image-slice-editor-${engine.name()}.png` })
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      const slice = page.locator('#image-resource-slices [data-slice-index="1"]')
      for (const discard of [() => cancel.click(), () => page.keyboard.press('Escape'),
        () => dialog.getByRole('button', { name: '关闭', exact: true }).click(), () => page.mouse.click(5, 5)]) {
        await slice.dblclick()
        assert.equal(await width.inputValue(), '10')
        await width.fill('9')
        await width.press('Tab')
        assert.equal(await width.inputValue(), '9')
        assert.equal(await dialog.getByRole('status').textContent(), '有未保存的切片修改')
        assert.deepEqual(await savedState(), before)
        await discard()
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(await card.getAttribute('aria-selected'), 'true')
        assert.equal(await slice.getAttribute('title'), '10, 0, 10, 10')
        assert.deepEqual(await savedState(), before)
      }
      await slice.dblclick()
      const stretch = dialog.getByRole('switch', { name: '按九宫格拉伸' })
      const leftMargin = dialog.getByLabel('拉伸 左', { exact: true })
      const pixel = (x, y) => dialog.locator('#tile-preview').evaluate((canvas, [x, y]) =>
        Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data), [x, y])
      assert.deepEqual(await pixel(55, 120), [255, 0, 0, 255], 'the normal preview shows the cropped source')
      await stretch.click()
      const [red, green] = await pixel(55, 120)
      assert.ok(green > red, 'stretch widens the center without scaling the fixed left edge with it')
      assert.equal((await pixel(120, 40))[3], 0, 'the wider result is centered at its new aspect ratio')
      await page.screenshot({ path: `.ui-current/image-slice-stretch-${engine.name()}.png` })
      await leftMargin.fill('0')
      await leftMargin.press('Tab')
      const [draftRed, draftGreen] = await pixel(55, 120)
      assert.ok(draftRed > draftGreen, 'the draft margin updates the rendered result immediately')
      await stretch.click()
      assert.equal((await pixel(120, 40))[3], 255, 'turning off stretch restores the raw crop')
      await stretch.click()
      await page.evaluate(async () => {
        const { preview } = await import('/src/app/canvas-interaction.ts')
        await preview.whenDrawn()
        const setDocument = preview.setDocument
        window.overviewRebuilds = 0
        preview.setDocument = function (...args) {
          window.overviewRebuilds++
          return setDocument.apply(this, args)
        }
      })
      await width.fill('9')
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const saved = await savedState()
      await page.waitForFunction(() => document.querySelector('#image-resource-slices [data-slice-index="1"]')?.title === '10, 0, 9, 10')
      assert.equal(saved.undo, before.undo + 1)
      assert.match(saved.til, /\[IMG1\]\nSOURCE_RECT=10,0,9,10\nSCALE=1,1,1,1,1\nINNER_RECT=12,2,5,6/)
      const hiddenRebuilds = await page.evaluate(() => window.overviewRebuilds)
      await page.locator('[data-workspace-page="overview"]').click()
      const overview = await page.evaluate(async () => {
        const { preview } = await import('/src/app/canvas-interaction.ts')
        await preview.whenDrawn()
        return { rebuilds: window.overviewRebuilds, inner: (await preview.resolveVisual('2', true))?.inner }
      })
      console.log(`${engine.name()}: overview rebuilds while saving / total after return = ${hiddenRebuilds} / ${overview.rebuilds}`)
      assert.equal(hiddenRebuilds, 0, 'skip rebuilding the hidden overview on save')
      assert.deepEqual(overview, { rebuilds: 1, inner: [2, 2, 5, 6] }, 'overview rebuilds once with the saved stretch margins')
      await page.locator('[data-workspace-page="resources"]').click()
      await page.locator('[data-resource-page="image"]').click()
      await card.click()
      await page.keyboard.press('ControlOrMeta+z')
      await page.waitForFunction(() => document.querySelector('#image-resource-slices [data-slice-index="1"]')?.title === '10, 0, 10, 10')
      assert.deepEqual(await savedState(), before)
      await slice.dblclick()
      const deleteTile = dialog.getByRole('button', { name: '删除选中切片', exact: true })
      await deleteTile.click()
      const deleteDialog = page.locator('dialog[open][data-delete-confirmation]')
      await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
      await deleteDialog.waitFor({ state: 'detached' })
      assert.equal(await width.inputValue(), '10')
      assert.deepEqual(await savedState(), before)
      await dialog.locator('h2').click()
      await page.keyboard.press('Delete')
      await confirmDeletion(page)
      await dialog.getByText('有未保存的切片修改').waitFor()
      assert.deepEqual(await savedState(), before, 'confirmed deletion stays in the draft until saved')
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      await slice.waitFor({ state: 'detached' })
      assert.doesNotMatch((await savedState()).til, /\[IMG1\]/)
      await page.keyboard.press('ControlOrMeta+z')
      await slice.waitFor()
      assert.deepEqual(await savedState(), before)
      await page.setViewportSize({ width: 812, height: 700 })
      await card.focus()
      await page.keyboard.press('Enter')
      await dialog.waitFor()
      assert.equal(await dialog.evaluate(node => node.scrollWidth > node.clientWidth), false)
      assert.equal(await save.isVisible(), true)
      await page.screenshot({ path: `.ui-current/image-slice-editor-compact-${engine.name()}.png` })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false)
      await page.screenshot({ path: `.ui-current/image-slice-inspector-${engine.name()}.png` })
      await page.locator('#resource-upload-input').setInputFiles({ name: 'grid.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(grid)) })
      const gridCard = page.locator('#resource-gallery .ui-image-card[data-path$="/grid.png"]')
      await gridCard.dblclick()
      await dialog.locator('#atlas-auto-slice').click()
      await dialog.getByText('有未保存的切片修改').waitFor()
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const gridPath = await gridCard.getAttribute('data-path')
      const readGridTil = () => page.evaluate(async (path) => {
        const { appState } = await import('/src/app/state.ts')
        return appState.archive.getText(path.replace(/\.png$/, '.til'))
      }, gridPath)
      const til = await readGridTil()
      assert.match(til, /^\[GLOBAL\]\nUSE_ALPHA=1\nTILE_NUM=35\n/)
      assert.match(til, /\[IMG35\]\nSOURCE_RECT=30,20,4,4/)

      await gridCard.dblclick()
      await dialog.locator('#new-tile').click()
      const { x, y, width: w, height: h } = await dialog.locator('#atlas-canvas').boundingBox()
      await page.mouse.move(x + w / 5, y + h / 5)
      await page.mouse.down()
      await page.mouse.move(x + w * 2 / 5, y + h * 2 / 5)
      await page.mouse.up()
      await dialog.getByText('有未保存的切片修改').waitFor()
      assert.equal(await readGridTil(), til, 'new slice and count stay in the draft until saved')
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const added = await readGridTil()
      assert.match(added, /^\[GLOBAL\]\nUSE_ALPHA=1\nTILE_NUM=36\n/)
      assert.match(added, /\[IMG36\]\nSOURCE_RECT=7,5,7,5/)

      await page.locator('#image-resource-slices [data-slice-index="36"]').dblclick()
      await dialog.locator('#duplicate-tile').click()
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const duplicated = await readGridTil()
      assert.match(duplicated, /^\[GLOBAL\]\nUSE_ALPHA=1\nTILE_NUM=37\n/)
      assert.match(duplicated, /\[IMG37\]\nSOURCE_RECT=7,5,7,5/)
      await page.keyboard.press('ControlOrMeta+z')
      assert.equal(await readGridTil(), added, 'undo restores the slice and count together')
      await gridCard.dblclick()
      const atlas = dialog.locator('#atlas-canvas')
      const fit = dialog.locator('#atlas-zoom-fit')
      const canvasPoint = async (x, y) => {
        const bounds = await atlas.boundingBox()
        return [bounds.x + x * bounds.width / grid.width, bounds.y + y * bounds.height / grid.height]
      }
      const drag = async ([x, y], dx, dy) => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 3 })
        await page.mouse.up()
      }
      const atlasPosition = () => atlas.evaluate(canvas => {
        const { x, y, width } = canvas.getBoundingClientRect()
        return [x, y, width]
      })
      assert.equal(await fit.getAttribute('aria-pressed'), 'true')
      const fitted = await atlasPosition()
      await drag(await canvasPoint(22, 12), 28, 21)
      await page.mouse.wheel(0, 180)
      assert.deepEqual(await atlasPosition(), fitted, 'lock blocks normal drag and wheel zoom')
      await fit.dblclick()
      assert.equal(await fit.getAttribute('aria-pressed'), 'false')
      await drag(await canvasPoint(22, 12), 28, 21)
      assert.notDeepEqual(await atlasPosition(), fitted, 'unlock allows panning')
      await fit.dblclick()
      assert.equal(await fit.getAttribute('aria-pressed'), 'true')
      await page.mouse.move(...await canvasPoint(22, 12))
      await page.keyboard.down('Space')
      await drag(await canvasPoint(22, 12), 28, 21)
      await page.keyboard.up('Space')
      assert.notDeepEqual(await atlasPosition(), fitted, 'space temporarily pans even when locked')
      await fit.click()
      assert.deepEqual(await atlasPosition(), fitted)
      for (let i = 0; i < 8; i++) await dialog.locator('#atlas-zoom-in').click()
      const clickTile = async (x, y, modifier) => {
        if (modifier) await page.keyboard.down(modifier)
        await page.mouse.click(...await canvasPoint(x, y))
        if (modifier) await page.keyboard.up(modifier)
      }
      const tileTitle = dialog.locator('#tile-title')
      await clickTile(2, 2)
      assert.equal(await tileTitle.textContent(), '切片 #1')
      await clickTile(12, 2, 'Shift')
      assert.equal(await tileTitle.textContent(), '已选择 3 个切片')
      await clickTile(7, 2, 'Control')
      assert.equal(await tileTitle.textContent(), '已选择 2 个切片')
      await clickTile(7, 2, 'Meta')
      assert.equal(await tileTitle.textContent(), '已选择 3 个切片')
      await page.keyboard.press('Control+a')
      assert.equal(await tileTitle.textContent(), '已选择 36 个切片')
      await clickTile(2, 2)
      await page.keyboard.press('Meta+a')
      assert.equal(await tileTitle.textContent(), '已选择 36 个切片')
      await clickTile(2, 2)
      await width.focus()
      await page.keyboard.press('ControlOrMeta+a')
      assert.equal(await tileTitle.textContent(), '切片 #1', 'the shortcut does not intercept input selection')
      const corner = await canvasPoint(4, 4)
      await page.mouse.click(...corner)
      assert.equal(await dialog.getByText('有未保存的切片修改').count(), 0, 'clicking a drag handle does not resize or write')
      await drag(corner, -4, -4)
      assert.equal(await width.inputValue(), '3')
      await clickTile(12, 2, 'Shift')
      await drag(await canvasPoint(14, 4), -4, -4)
      assert.equal(await tileTitle.textContent(), '已选择 3 个切片')
      assert.equal(await readGridTil(), added, 'a mouse resize stays in the draft')
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const resized = await readGridTil()
      assert.match(resized, /\[IMG1\]\nSOURCE_RECT=0,0,2,2/)
      assert.match(resized, /\[IMG2\]\nSOURCE_RECT=5,0,3,3/)
      assert.match(resized, /\[IMG3\]\nSOURCE_RECT=10,0,3,3/)
      assert.match(resized, /\[IMG4\]\nSOURCE_RECT=15,0,4,4/)
      await page.keyboard.press('ControlOrMeta+z')
      assert.equal(await readGridTil(), added, 'all resized slices are restored in a single undo')
      const readGridPng = () => page.evaluate(async path => {
        const { appState } = await import('/src/app/state.ts')
        return Array.from(appState.archive.getBytes(path))
      }, gridPath)
      const originalPng = await readGridPng()
      await gridCard.dblclick()
      await dialog.locator('.atlas-image-title small').getByText('35 × 25', { exact: false }).waitFor()
      await width.fill('99999')
      await width.press('Tab')
      await dialog.getByRole('status').getByText('扩展后的图片不能超过', { exact: false }).waitFor()
      await width.fill('40')
      await width.press('Tab')
      assert.match(await dialog.locator('.atlas-image-title small').textContent(), /^40 × 25/)
      assert.deepEqual(await readGridPng(), originalPng, 'expansion is only a draft')
      await dialog.locator('#new-tile').click()
      const expandedBounds = await atlas.boundingBox()
      await drag([expandedBounds.x + 8, expandedBounds.y + 6], 33, 22)
      assert.match(await dialog.locator('.atlas-image-title small').textContent(), /^41 × 28 · 37 个切片/)
      await cancel.click()
      await dialog.waitFor({ state: 'hidden' })
      assert.deepEqual(await readGridPng(), originalPng, 'cancel discards the expanded PNG')
      assert.equal(await readGridTil(), added, 'cancel discards the expanded slice')

      await gridCard.dblclick()
      await dialog.locator('.atlas-image-title small').getByText('35 × 25', { exact: false }).waitFor()
      await drag(await canvasPoint(0, 0), -3, -2)
      assert.match(await dialog.locator('.atlas-image-title small').textContent(), /^38 × 27/)
      await width.fill('42')
      await save.click()
      await dialog.waitFor({ state: 'hidden' })
      const expanded = decodePng(Uint8Array.from(await readGridPng()))
      assert.deepEqual([expanded.width, expanded.height], [42, 27])
      const expected = new Uint8Array(42 * 27 * 4)
      for (let y = 0; y < grid.height; y++) {
        expected.set(grid.data.subarray(y * 35 * 4, (y + 1) * 35 * 4), ((y + 2) * 42 + 3) * 4)
      }
      assert.deepEqual(expanded.data, expected, 'original pixels are translated without resampling; padding is transparent')
      assert.match(await readGridTil(), /\[IMG1\]\nSOURCE_RECT=0,0,42,6/)
      assert.match(await readGridTil(), /\[IMG2\]\nSOURCE_RECT=8,2,4,4/, 'other slices follow their pixels')
      await page.keyboard.press('ControlOrMeta+z')
      assert.deepEqual(await readGridPng(), originalPng, 'one undo restores the original PNG')
      assert.equal(await readGridTil(), added, 'one undo also restores every slice')

      for (const [format, bytes] of Object.entries({ bdi: archive.toBytes("bdi"), bda: bdaAnimatedSkinBytes(), sxi: sxiAnimationFixture(), ssf: ssfFixture() })) {
        const other = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" })
        other.on("pageerror", error => errors.push(`${format}: ${error.message}`))
        await other.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
        await dismissStartupDisclaimer(other)
        await other.locator("#browser-open").setInputFiles({ name: `切片.${format}`, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) })
        await other.waitForFunction(() => !document.querySelector("#open").disabled && (!document.querySelector("#file-operation-dialog").open || !document.querySelector("#file-operation-close").disabled))
        const operationClose = other.locator("#file-operation-dialog[open] #file-operation-close")
        if (await operationClose.isVisible()) await operationClose.click()
        await other.locator('[data-workspace-page="resources"]').click()
        await other.locator('[data-resource-page="image"]').click()
        const imageCard = other.locator('#resource-gallery .ui-image-card').first()
        await imageCard.click()
        await other.waitForFunction(() => document.querySelector('#image-resource-preview-frame img')?.naturalWidth > 0)
        await imageCard.dblclick()
        await other.locator('#atlas-editor-dialog[open] #atlas-canvas').waitFor()
        await other.keyboard.press('Escape')
        await other.locator('#atlas-editor-dialog[open]').waitFor({ state: 'hidden' })
        assert.equal(await imageCard.getAttribute('aria-selected'), 'true', `${format} retains its image selection`)
        if (format === "bda" || format === "sxi") {
          await other.getByRole("button", { name: "编辑模式", exact: true }).click()
          const { path, index, value, file } = await other.evaluate(async format => {
            const { resourceImageSlices } = await import("/src/app/tile-editing.ts")
            const { currentBdaAppearance } = await import("/src/app/bda-documents.ts")
            for (const card of document.querySelectorAll("#resource-gallery .ui-image-card")) {
              const path = card.dataset.path
              for (const slice of resourceImageSlices(path)) {
                if (slice.source[2] < 2) continue
                if (format === "sxi" && !slice.inner) return { path, index: slice.index, file: "skin.json" }
                if (format === "bda" && slice.inner && slice.inner[2] > 1) {
                  return { path, index: slice.index, value: slice.inner[2] - 1, file: currentBdaAppearance().path }
                }
              }
            }
            throw new Error(`No editable ${format} fixture slice`)
          }, format)
          await other.locator(`#resource-gallery .ui-image-card[data-path="${path}"]`).click()
          const read = (target = file) => other.evaluate(async target => Array.from((await import("/src/app/state.ts")).appState.archive.getBytes(target)), target)
          const original = await read()
          const originalImage = await read(path)
          const newWidth = format === "sxi" ? decodePng(Uint8Array.from(originalImage)).width + 1 : value
          const editor = other.locator("#atlas-editor-dialog[open]")
          const field = editor.locator(format === "bda" ? '[data-tile-inner="2"]' : '[data-tile-source="2"]')
          const open = () => other.locator(`#image-resource-slices [data-slice-index="${index}"]`).dblclick()
          await open()
          await field.fill(String(newWidth))
          await field.press("Tab")
          assert.deepEqual(await read(), original, `${format} does not write the draft`)
          await editor.getByRole("button", { name: "取消", exact: true }).click()
          await editor.waitFor({ state: "hidden" })
          assert.deepEqual(await read(), original, `${format} cancel discards the draft`)
          assert.deepEqual(await read(path), originalImage, `${format} cancel leaves the PNG unchanged`)
          await open()
          await field.fill(String(newWidth))
          await editor.getByRole("button", { name: "保存", exact: true }).click()
          await editor.waitFor({ state: "hidden" })
          assert.notDeepEqual(await read(), original, `${format} save writes the draft`)
          if (format === "sxi") assert.ok(decodePng(Uint8Array.from(await read(path))).width >= newWidth)
          await other.keyboard.press("ControlOrMeta+z")
          assert.deepEqual(await read(), original, `${format} save is reversible`)
          assert.deepEqual(await read(path), originalImage, `${format} undo restores the PNG too`)
        }
        await other.close()
      }
      assert.deepEqual(errors, [])
      console.log(`${engine.name()}: selected thumbnails, slices, resource actions, modal editing, close, undo and keyboard passed`)
    } finally { await browser.close() }
  }
} finally { await server.close() }
