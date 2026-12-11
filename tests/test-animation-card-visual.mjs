import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'

const server = await createServer({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', server: { host: '127.0.0.1', port: 41879, strictPort: false, hmr: false } })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/picker.html`

async function checkCardResize(page, engine) {
  await page.setViewportSize({ width: 1160, height: 680 })
  await page.goto(url)
  await page.evaluate(async () => {
    const { styleCard } = await import('/src/style-card.ts')
    const { animationPlayer } = await import('/src/animation-player.ts')
    const { iniPreviewClip } = await import('/src/animation-preview-model.ts')
    const { IniDocument } = await import('/src/ini.ts')
    const clip = iniPreviewClip(IniDocument.parse('[ANIM1]\nCATEGORY=0\nTYPE=0\nDURATION=400\nFROM=100\nTO=100\n'), 'ANIM1')
    const list = document.createElement('div')
    list.className = 'ui-listbox'
    for (let i = 0; i < 24; i++) list.append(styleCard({ id: String(i), label: `动画 ${i}`, kind: 'anim',
      info: i % 2 ? '动画说明' : undefined, note: '接续 · 2 个子动画 · 400 ms',
      animation: () => [animationPlayer({ key: String(i), clip, thumbnail: true })] }))
    document.body.replaceChildren(list)
  })
  const list = page.locator('.ui-listbox')
  await list.locator('canvas').first().waitFor()
  for (const width of [512, 430, 660, 550, 240, 660, 512]) {
    await page.setViewportSize({ width, height: 680 })
    const cards = await list.locator('.ui-style-card').evaluateAll(cards => cards.map(card => {
      const box = selector => card.querySelector(selector).getBoundingClientRect()
      const preview = box('.ui-style-preview'), caption = box('.ui-style-card-caption'), summary = box('.ui-list-item-meta')
      return { ratioError: preview.height - preview.width * 3 / 4, titleGap: caption.top - preview.bottom,
        summaryGap: summary.top - caption.bottom, bottomGap: card.getBoundingClientRect().bottom - summary.bottom }
    }))
    for (const card of cards) {
      assert.ok(Math.abs(card.ratioError) < 1, `${engine}/${width}: preview keeps its 4:3 ratio`)
      assert.ok(card.titleGap > 0, `${engine}/${width}: preview overlaps the title by ${-card.titleGap}px`)
      assert.ok(card.summaryGap > 0 && card.bottomGap > 0, `${engine}/${width}: summary fits beneath the title`)
    }
  }
  console.log(`PASS ${engine}: animation card previews, titles and summaries fit after resizing`)
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1000, height: 1200 } })
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(url)
  await page.evaluate(async () => {
    const { styleCard } = await import('/src/style-card.ts')
    const { animationPlayer } = await import('/src/animation-player.ts')
    const { iniPreviewClip } = await import('/src/animation-preview-model.ts')
    const { IniDocument } = await import('/src/ini.ts')
    const clip = () => iniPreviewClip(IniDocument.parse('[ANIM1]\nCATEGORY=0\nTYPE=0\nDURATION=1000\nFROM=255\nTO=255\n'), 'ANIM1')
    const library = document.createElement('div')
    library.id = 'visual-library'
    library.className = 'style-library-grid'
    const list = document.createElement('div')
    list.id = 'visual-list'
    list.className = 'ui-listbox'
    list.dataset.size = 'fill'
    for (const grid of [library, list]) {
      for (let i = 0; i < 6; i++) {
        if (grid === list && i < 2) {
          grid.append(styleCard({ id: `${grid.id}-${i}`, label: `动画 ${i + 1}`, kind: 'anim', variant: 'animation',
            info: i ? undefined : '真实 INFO：按键轻轻出现，超长说明应该单行省略而非扩张卡片', note: '1000 ms · 往返',
            animation: () => [animationPlayer({ key: grid.id, clip: clip(), thumbnail: true })] }))
          continue
        }
        const card = styleCard({ id: `${grid.id}-${i}`, label: i ? `STYLE${i}` : '动画 1', kind: i ? 'color' : 'anim', kindLabel: i ? '颜色' : '透明度', kindIcon: i ? 'palette' : 'blend',
          info: i ? '样式 INFO' : '真实 INFO：按键轻轻出现，超长说明应该单行省略而非扩张卡片', summary: '1000 ms', animation: () => [animationPlayer({ key: grid.id, clip: clip(), thumbnail: true })] })
        grid.append(card)
      }
    }
    const editor = animationPlayer({ key: 'full-editor', clip: clip() })
    editor.id = 'full-editor'
    document.body.replaceChildren(library, list, editor)
  })
  await page.waitForSelector('.ui-animation-player[data-variant="thumbnail"][data-playing="true"]')
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.appTheme = theme }, theme)
    for (const width of [180, 320, 440, 694, 1000]) {
      await page.setViewportSize({ width, height: 1200 })
      const grids = await page.locator('#visual-library, #visual-list').evaluateAll(grids => grids.map(grid => {
        const styles = getComputedStyle(grid)
        const available = grid.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight)
        const cards = [...grid.children]
        return { available, minimum: parseFloat(styles.getPropertyValue('--style-card-width')), columns: styles.gridTemplateColumns.split(' ').length, widths: cards.map(card => card.getBoundingClientRect().width), overflow: grid.scrollWidth > grid.clientWidth + 1 }
      }))
      for (const grid of grids) {
        // 网格按共享卡宽 token 自动换列；手机选择器的固定两列另由样式库专项覆盖。
        const fill = (grid.available - 8 * (grid.columns - 1)) / grid.columns
        assert.ok(grid.widths.every(value => Math.abs(value - fill) < 1 && value >= Math.min(grid.minimum, grid.available) - 1), `${theme}/${width}: cards fill their column, narrow-container fallback`)
        assert.equal(grid.columns, Math.max(1, Math.floor((grid.available + 8) / (grid.minimum + 8))), `${theme}/${width}: responsive columns`)
        assert.equal(grid.overflow, false, `${theme}/${width}: no horizontal overflow`)
      }
      const visual = await page.locator('#visual-library .ui-style-card').first().evaluate(card => {
        const subtitle = card.querySelector('.ui-style-card-info')
        const heading = card.querySelector('.ui-style-card-heading')
        const icon = card.querySelector('.ui-style-card-kind > .ui-icon')
        const stage = card.querySelector('.ui-animation-stage')
        return { subtitle: subtitle.textContent, subtitleY: subtitle.getBoundingClientRect().y, subtitleBottom: subtitle.getBoundingClientRect().bottom, headingBottom: heading.getBoundingClientRect().bottom, captionBottom: card.querySelector('.ui-style-card-caption').getBoundingClientRect().bottom, ellipsis: getComputedStyle(subtitle).textOverflow, icon: icon.getBoundingClientRect().width, iconToken: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--icon-size-sm")), checker: getComputedStyle(stage).backgroundImage }
      })
      assert.match(visual.subtitle, /^真实 INFO/)
      assert.doesNotMatch(visual.subtitle, /1000 ms/)
      assert.ok(visual.subtitleY >= visual.headingBottom, 'INFO appears below the heading as a subtitle')
      assert.ok(visual.subtitleBottom <= visual.captionBottom + 1, 'subtitle fits inside the caption')
      assert.equal(visual.ellipsis, 'ellipsis')
      assert.equal(visual.icon, visual.iconToken)
      assert.match(visual.checker, /conic-gradient/)

      const cards = page.locator('#visual-list .ui-style-card[data-variant="animation"]')
      const animation = await cards.first().evaluate(card => {
        const title = card.querySelector('.ui-style-card-heading > strong')
        const subtitle = card.querySelector('.ui-style-card-heading > .ui-style-card-info')
        const summary = card.querySelector('.ui-list-item-meta > small')
        const icon = card.querySelector('.ui-list-item-meta > .ui-style-card-kind')
        const [titleBox, subtitleBox, summaryBox, iconBox, cardBox] = [title, subtitle, summary, icon, card].map(node => node.getBoundingClientRect())
        return {
          title: title.textContent, subtitle: subtitle.textContent, summary: summary.textContent,
          ellipsis: getComputedStyle(title).textOverflow, titleWeight: getComputedStyle(title).fontWeight,
          inline: titleBox.right <= subtitleBox.left && titleBox.top < subtitleBox.bottom && subtitleBox.top < titleBox.bottom,
          bottomRight: summaryBox.right <= iconBox.left && iconBox.top > subtitleBox.bottom && iconBox.right > cardBox.x + cardBox.width / 2 && iconBox.bottom <= cardBox.bottom,
        }
      })
      assert.match(animation.title, /^真实 INFO/)
      assert.equal(animation.subtitle, '动画 1')
      assert.equal(animation.summary, '1000 ms · 往返')
      assert.equal(animation.ellipsis, 'ellipsis')
      assert.equal(animation.titleWeight, '600')
      assert.ok(animation.inline, `${theme}/${width}: animation number is inline with INFO`)
      assert.ok(animation.bottomRight, `${theme}/${width}: animation icon is at the right of the footer`)
      assert.equal(await cards.last().locator('.ui-style-card-heading').textContent(), '动画 2', 'animation name is the title without INFO')
    }
  }
  await page.setViewportSize({ width: 1000, height: 1200 })
  const sampledWidth = selector => page.locator(selector).evaluate(canvas => {
    const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let left = width, right = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 200) { left = Math.min(left, x); right = Math.max(right, x) }
    }
    return (right - left + 1) / (width / 320)
  })
  const full = await sampledWidth('#full-editor .ui-animation-stage canvas')
  const thumbnail = await sampledWidth('#visual-library .ui-animation-stage canvas')
  assert.ok(full >= 63 && full <= 68, `full editor keeps its 64-unit key: ${full}`)
  assert.ok(thumbnail > full * 1.6, `thumbnail key is larger without changing editor: ${thumbnail}/${full}`)
  const first = page.locator('#visual-library .ui-style-card').first()
  // 列表选中只用 aria-selected（DESIGN §7）。
  await first.evaluate(card => card.setAttribute('aria-selected', 'true'))
  const before = await first.evaluate(card => getComputedStyle(card).backgroundColor)
  await first.hover()
  assert.equal(await first.evaluate(card => getComputedStyle(card).backgroundColor), before, 'selected state survives hover')
  assert.deepEqual(errors, [])
  console.log('animation-card visuals passed: responsive columns, both themes, title hierarchy, footer icon, checkerboard, thumbnail-only zoom, selection state')
  await checkCardResize(page, 'chromium')
  const safari = await webkit.launch()
  try {
    await checkCardResize(await safari.newPage(), 'webkit')
  } finally {
    await safari.close()
  }
} finally {
  await browser.close()
  await server.close()
}
