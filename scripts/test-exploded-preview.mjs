import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { strToU8, zipSync } from 'fflate'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { dismissStartupDisclaimer } from '../tests/helpers/open-editor-template.mjs'

const files = {
  'skin/port/gen.ini': '[PANEL]\nSIZE=600,300\n',
  'skin/port/py_26.ini': `[PANEL]
KEY_NUM=4
[KEY1]
VIEW_RECT=20,20,260,260
CENTER=q
BACK_STYLE=1
STAT_STYLE=S27_2|S0_1
[KEY2]
VIEW_RECT=20,20,260,260
CENTER=q
BACK_STYLE=2
PADDING=10,10,10,10
FORE_STYLE=4,5
FORE_OFFSET=-40,0;40,0
SOUND_STYLE=7
[KEY3]
VIEW_RECT=300,20,260,260
CENTER=w
BACK_STYLE=1
FORE_STYLE=0,0,5
[KEY4]
VIEW_RECT=400,120,120,120
CENTER=e
BACK_ANIM_STYLE=8
[TIP1]
BACK_STYLE=6
[TIP2]
BACK_STYLE=3
`,
  'skin/res/default.css': '[STYLE1]\nNM_COLOR=00AA00\n[STYLE2]\nNM_COLOR=2222AA\nHL_COLOR=AA2233\n[STYLE3]\nNM_COLOR=555555\n[STYLE4]\nNM_IMG=icon,1\nHL_IMG=icon,2\n[STYLE5]\nNM_IMG=icon,2\n[STYLE6]\nNM_COLOR=FF0000\n[STYLE7]\nPRESS_SOUND_PATH=tap.wav\n[STYLE8]\nPRESS_ANIM=1\n',
  'skin/port/anim.ini': '[ANIM1]\nTYPE=3\nFROM=100,100\nTO=80,80\nDURATION=300\n',
  'skin/res/icon.til': '[IMG1]\nSOURCE_RECT=0,0,60,60\n[IMG2]\nSOURCE_RECT=60,0,60,60\n',
}
const data = new Uint8Array(120 * 60 * 4)
for (let i = 0; i < data.length; i += 4) data.set(i / 4 % 120 < 60 ? [250, 150, 20, 255] : [200, 70, 140, 255], i)
const skinFiles = {
  ...Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])),
  'skin/res/icon.png': encodePng({ width: 120, height: 60, data }),
  'skin/res/tap.wav': Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000', 'hex'),
}
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
await server.listen()
const browser = await chromium.launch()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

async function open(page, extraFiles = {}) {
  const skin = zipSync({ ...skinFiles, ...Object.fromEntries(Object.entries(extraFiles).map(([path, text]) => [path, strToU8(text)])) })
  await page.addInitScript(() => localStorage.setItem('onboarding-tour-v1', 'done'))
  await page.goto(base)
  await dismissStartupDisclaimer(page)
  await page.locator('#browser-open').setInputFiles({ name: 'stacked.bdi', mimeType: 'application/octet-stream', buffer: Buffer.from(skin) })
  await page.waitForSelector('.canvas-wrap:not(.empty)')
  await page.waitForFunction(() => !document.querySelector('#open').disabled &&
    (!document.querySelector('#file-operation-dialog').open || !document.querySelector('#file-operation-close').disabled))
  const close = page.locator('#file-operation-dialog[open] #file-operation-close')
  if (await close.isVisible()) await close.click()
  const edit = page.locator('.mobile-preview-return')
  if (await edit.isVisible()) await edit.click()
  await page.locator('#mode').selectOption('edit', { force: true })
  await page.locator('#device').selectOption('canvas-checkerboard', { force: true })
  await page.evaluate(async () => (await import('/src/app/navigation.ts')).selectFile('light/skin/port/py_26.ini'))
  await page.waitForFunction(async () => (await import('/src/app/canvas-interaction.ts')).preview.lastRenderCache?.visuals.has('KEY4'))
}
const layer = id => `#preview-exploded > [data-layer="${id}"]`
const label = (page, id) => page.locator(`button[aria-controls="preview-layer-${id}"]`)
const key = (id, section) => `${layer(id)} [data-preview-source="preview"] button[data-section="${section}"]`
const trigger = page => page.locator('#preview-mode-trigger')
const inspectorGroups = page => page.locator('#quick-inspector .ui-section:visible').evaluateAll(groups =>
  groups.map(group => group.dataset.inspectorGroupLabel ?? group.querySelector('h3')?.firstChild?.textContent).filter(Boolean))
async function checkLayerStyles(page) {
  const styles = await page.locator('#preview-exploded > [data-layer]').evaluateAll(planes => planes.map(plane => {
    const { backgroundColor, borderTopColor, borderTopWidth, borderTopStyle } = getComputedStyle(plane, '::before')
    return { fill: backgroundColor, edge: borderTopColor, stroke: `${borderTopWidth} ${borderTopStyle}` }
  }))
  assert.equal(new Set(styles.map(({ fill }) => fill)).size, 1, 'planes share the same fill')
  for (const { fill, edge } of styles) {
    assert.match(fill, /^rgba\((\d+), \1, \1, 0\.\d+\)$/, 'fill is translucent gray')
    assert.match(edge, /^rgba\((\d+), \1, \1, 0\.\d+\)$/, 'edge is translucent gray')
  }
  assert.deepEqual(styles.map(({ stroke }) => stroke), ['1px solid', '3px double', '2px solid', '2px solid', '2px solid'])
  assert.equal(await label(page, 'foreground').evaluate(el => {
    const neutral = document.createElement('span')
    el.append(neutral)
    neutral.style.color = 'var(--text)'
    const matches = getComputedStyle(neutral).color === getComputedStyle(el).color
    neutral.remove()
    return matches
  }), true, 'visible layer labels use neutral ink')
}
const selectedTargets = page => page.locator('#preview-exploded [aria-selected="true"]').evaluateAll(elements => elements.map(el =>
  [el.closest('[data-layer]').dataset.layer, el.dataset.section ?? 'panel']))
const camera = page => page.locator(layer('background')).evaluate(el => getComputedStyle(el).transform)
const cameraNormal = page => page.locator(layer('background')).evaluate(el => {
  const transform = el.style.getPropertyValue('--_exploded-transform')
  const { m31, m32, m33 } = new DOMMatrix(transform.slice(transform.indexOf('matrix3d(')))
  return { x: m31, y: m32, z: m33 }
})
const state = page => page.evaluate(async () => {
  const { appState } = await import('/src/app/state.ts')
  const { preview } = await import('/src/app/canvas-interaction.ts')
  return { sections: appState.selectedKeySections, expanded: preview.expandSections(appState.selectedKeySections), revision: appState.archive.revision }
})
const settled = page => page.locator('#preview-exploded').evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))))
async function choose(page, mode, touch = false) {
  if (!await page.locator('#preview-modes').evaluate(el => el.open)) {
    if (touch) await trigger(page).tap()
    else await trigger(page).hover()
  }
  const option = page.locator(`#preview-modes [data-preview-mode="${mode}"]`)
  if (touch) await option.tap()
  else await option.click()
  if (mode === 'flat' || mode === '3d') await page.waitForSelector(`[data-exploded-preview="${mode}"]`)
}
async function pixel(page, id, x, y = 150) {
  return page.locator(`${layer(id)} [data-preview-source="preview"] canvas`).evaluate((canvas, { x, y }) =>
    [...canvas.getContext('2d').getImageData(x * canvas.width / 600, y * canvas.height / 300, 1, 1).data], { x, y })
}

async function checkWheelZoom(page, mode) {
  const result = await page.locator(layer('background')).evaluate(async plane => {
    const viewport = plane.parentElement
    const wrap = viewport.parentElement
    const shell = wrap.querySelector('.device-shell')
    const panel = shell.querySelector('#preview')
    const { left, top, width, height } = viewport.getBoundingClientRect()
    const anchor = { x: Math.round(left + width * 0.43), y: Math.round(top + height * 0.36) }
    const before = plane.getBoundingClientRect()
    const beforeShell = shell.getAttribute('style')
    let planeWrites = 0, shellWrites = 0, panelMeasures = 0
    const measure = panel.getBoundingClientRect
    panel.getBoundingClientRect = () => { panelMeasures++; return measure.call(panel) }
    const observer = new MutationObserver(records => {
      planeWrites += records.filter(({ target }) => target === plane).length
      shellWrites += records.filter(({ target }) => target === shell).length
    })
    for (const target of [plane, shell]) observer.observe(target, { attributeFilter: ['style'] })
    try {
      for (let i = 0; i < 8; i++) {
        wrap.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: anchor.x, clientY: anchor.y, deltaY: -20,
        }))
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const after = plane.getBoundingClientRect()
      const ratio = after.width / before.width
      return {
        ratio, planeWrites, shellWrites, panelMeasures, before: before.toJSON(),
        sameShell: shell.getAttribute('style') === beforeShell,
        anchored: Math.abs(after.left - (anchor.x + (before.left - anchor.x) * ratio)) < 0.05 &&
          Math.abs(after.top - (anchor.y + (before.top - anchor.y) * ratio)) < 0.05,
        transitioning: plane.getAnimations().some(a => a.transitionProperty === 'transform'),
      }
    } finally {
      observer.disconnect()
      delete panel.getBoundingClientRect
    }
  })
  assert.ok(result.ratio > 1.35 && result.ratio < 1.40, `${mode}: every wheel delta applies by the next frame (${JSON.stringify(result)})`)
  assert.equal(result.anchored, true, `${mode}: zoom stays under the pointer`)
  assert.equal(result.transitioning, false, `${mode}: wheel zoom does not restart a transition`)
  assert.deepEqual([result.planeWrites, result.shellWrites, result.panelMeasures, result.sameShell], [1, 0, 0, true],
    `${mode}: eight wheel events only change each plane transform once, without laying out the keyboard`)
  console.log(`${mode}: 8 wheel events → ${result.planeWrites} transform write per plane, ${result.shellWrites} shell writes, ${result.panelMeasures} panel measures`)
  await page.locator('#preview-zoom-fit').click()
  await page.waitForFunction(({ left, top, width }) => {
    const box = document.querySelector('#preview-layer-background').getBoundingClientRect()
    return Math.abs(box.left - left) < 0.05 && Math.abs(box.top - top) < 0.05 && Math.abs(box.width - width) < 0.05
  }, result.before)
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await open(page)
  const fit = page.locator('#preview-zoom-fit')
  assert.equal(await fit.getAttribute('aria-pressed'), 'true', 'edit mode starts locked')
  const before = await state(page)
  const wrap = await page.locator('.canvas-wrap').boundingBox()
  const control = await trigger(page).boundingBox()
  assert.ok(control.x - wrap.x < 50 && wrap.y + wrap.height - control.y - control.height < 65, 'the single preview trigger is at the bottom left')
  await trigger(page).hover()
  assert.equal(await page.getByRole('menu', { name: '预览模式' }).isVisible(), true)
  await choose(page, 'flat')
  await settled(page)
  assert.equal(await fit.getAttribute('aria-pressed'), 'false', 'layer preview unlocks the canvas on entry')
  const boxes = await page.locator('#preview-exploded > [data-layer]').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()))
  assert.equal(boxes.length, 5)
  assert.ok(boxes[0].right < boxes[1].left && boxes[1].right < boxes[2].left && boxes[0].bottom < boxes[3].top, 'five desktop planes tile in two rows')
  assert.equal(await trigger(page).locator('[data-pen-icon="layers"]').count(), 1)
  assert.equal(await page.locator('#preview-modes').evaluate(el => el.open), false)
  assert.equal(await page.locator('#preview-exploded select').count(), 0)
  assert.deepEqual(await page.locator('#preview-exploded .ui-exploded-preview-label .ui-icon').evaluateAll(icons =>
    icons.map(icon => icon.getAttribute('data-pen-icon'))), ['keyboard', 'key-round', 'image', 'image', 'image'])
  await checkLayerStyles(page)
  assert.deepEqual(await page.locator('#preview-exploded .ui-exploded-preview-label').allTextContents(),
    ['键盘背景', '按键背景', '前景 1', '前景 2', '前景 3'])
  const startPan = { x: wrap.x + wrap.width / 2, y: wrap.y + 40 }
  const beforePan = await page.locator(layer('background')).boundingBox()
  await page.mouse.move(startPan.x, startPan.y)
  await page.mouse.down()
  await page.mouse.move(startPan.x + 35, startPan.y + 20)
  await page.mouse.up()
  await page.waitForFunction(({ x, y }) => {
    const box = document.querySelector('#preview-layer-background').getBoundingClientRect()
    return Math.abs(box.x - x - 35) < 0.05 && Math.abs(box.y - y - 20) < 0.05
  }, beforePan)
  await fit.click()
  await page.waitForFunction(({ x, y }) => {
    const box = document.querySelector('#preview-layer-background').getBoundingClientRect()
    return Math.abs(box.x - x) < 0.05 && Math.abs(box.y - y) < 0.05
  }, beforePan)
  await checkWheelZoom(page, 'flat')
  assert.equal(await pixel(page, 'keyboard', 150).then(pixel => pixel[3]), 0, 'keyboard background does not contain key pixels')
  assert.equal(await page.locator(`${layer('background')} button[data-panel]`).count(), 0)
  const flatLabel = await label(page, 'foreground').boundingBox()
  const flatPlane = await page.locator(layer('foreground')).boundingBox()
  await page.locator(key('foreground', 'KEY2')).click()
  await label(page, 'foreground').click()
  await settled(page)
  assert.equal(await label(page, 'foreground').getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator(layer('foreground')).evaluate(el => el.inert && getComputedStyle(el).opacity === '0'), true)
  assert.equal(await label(page, 'foreground').locator('[data-pen-icon="eye-off"]').count(), 1)
  assert.deepEqual(await label(page, 'foreground').boundingBox(), flatLabel)
  assert.deepEqual((await state(page)).sections, [], 'hiding the selected layer clears its key selection')
  await label(page, 'foreground').evaluate(button => button.blur())
  await page.keyboard.press('Delete')
  assert.equal((await state(page)).revision, before.revision, 'Delete cannot act on hidden keys')
  await label(page, 'foreground').press('Space')
  await settled(page)
  assert.equal(await label(page, 'foreground').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await page.locator(layer('foreground')).boundingBox(), flatPlane)
  assert.deepEqual(await pixel(page, 'background', 150), [34, 34, 170, 255], 'overlapping key backgrounds composite in paint order')
  assert.deepEqual(await pixel(page, 'background', 25, 40), [0, 170, 0, 255], 'S0 retains its own background rather than activating TIP1')
  assert.deepEqual(await pixel(page, 'foreground', 110), [250, 150, 20, 255], 'the first physical slot is painted in the first foreground plane')
  assert.deepEqual(await pixel(page, 'foreground', 190), [0, 0, 0, 0])
  assert.deepEqual(await pixel(page, 'foreground-2', 110), [0, 0, 0, 0])
  assert.deepEqual(await pixel(page, 'foreground-2', 190), [200, 70, 140, 255])
  assert.deepEqual(await pixel(page, 'foreground-3', 430), [200, 70, 140, 255], 'empty earlier slots do not shift a later foreground')
  await label(page, 'foreground-2').click()
  assert.equal(await label(page, 'foreground-2').getAttribute('aria-pressed'), 'false')
  assert.equal(await label(page, 'foreground').getAttribute('aria-pressed'), 'true')
  await label(page, 'foreground-2').click()
  const wireframe = page.locator(`${key('background', 'KEY4')}[data-wireframe]`)
  await wireframe.click()
  assert.deepEqual((await state(page)).sections, ['KEY4'])
  const panel = page.locator(`${layer('keyboard')} [data-preview-source="preview"] button[data-panel][data-wireframe]`)
  const panelBox = await panel.boundingBox()
  await panel.click({ position: { x: panelBox.width * 0.485, y: panelBox.height * 0.1 } })
  await page.waitForSelector(`${layer('keyboard')} button[data-panel][aria-selected="true"]`)
  assert.deepEqual(await selectedTargets(page), [['keyboard', 'panel']])
  assert.deepEqual((await state(page)).sections, [])
  assert.deepEqual(await inspectorGroups(page), ['键盘背景'])
  for (const [id, section] of [['background', 'KEY1'], ['background', 'KEY2'], ['foreground-2', 'KEY2'], ['foreground', 'KEY2']]) {
    await page.locator(key(id, section)).click()
    assert.deepEqual(await state(page), { sections: [section], expanded: [section], revision: before.revision })
    const expected = { background: ['按键背景'], 'foreground-2': ['前景 2'], foreground: ['前景 1'] }[id]
    await page.waitForFunction(groups => JSON.stringify([...document.querySelectorAll('#quick-inspector .ui-section')]
      .filter(el => el.getClientRects().length).map(el => el.dataset.inspectorGroupLabel ?? el.querySelector('h3')?.firstChild?.textContent).filter(Boolean)) === JSON.stringify(groups), expected)
    assert.deepEqual(await selectedTargets(page), [[id, section]])
    if (id.startsWith('foreground')) {
      await page.waitForFunction(value => {
        const inputs = [...document.querySelectorAll('.key-appearance-fields .ui-style-ref input')].filter(input => input.getClientRects().length)
        return inputs.length === 1 && inputs[0].value === value
      }, id === 'foreground' ? '4' : '5')
    }
  }
  await page.waitForSelector(`${key('foreground', 'KEY2')}[aria-selected="true"]`)
  await page.waitForFunction(() => document.querySelector('.key-appearance-fields h3').textContent === '前景 1')
  assert.deepEqual(await selectedTargets(page), [['foreground', 'KEY2']], 'the front pick does not also select the background')
  assert.deepEqual(await inspectorGroups(page), ['前景 1'])
  assert.equal(await page.locator('label[title="BACK_STYLE"]').isVisible(), false)
  assert.equal(await page.locator('label[title="FORE_STYLE"]').isVisible(), true)
  assert.deepEqual(await pixel(page, 'background', 22, 80), [0, 170, 0, 255], 'no background selection stroke is painted')
  const selectionStroke = await pixel(page, 'foreground', 22, 80)
  assert.equal(selectionStroke[3], 255, 'the foreground has a painted selection stroke')
  const pressed = page.locator('#preview-layer-press')
  await pressed.click()
  assert.equal(await pressed.getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: '编辑正常图片', exact: true }).first().waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '编辑按下图片', exact: true }).first().waitFor()
  assert.deepEqual(await pixel(page, 'foreground', 110), [200, 70, 140, 255])
  assert.deepEqual(await pixel(page, 'background', 150), [170, 34, 51, 255])
  assert.equal((await state(page)).revision, before.revision, 'toggling only changes the view')
  await page.getByRole('button', { name: '编辑按下图片', exact: true }).first().click({ modifiers: ['ControlOrMeta'] })
  const picker = page.frameLocator('#picker-frame')
  await picker.locator('.ui-image-card[data-path$="/icon.png"]').click()
  await picker.locator('#picker-slice').selectOption('1')
  await picker.locator('#picker-apply').click()
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' })
  await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.archive.getText('light/skin/res/default.css').includes('NM_IMG=icon,1\nHL_IMG=icon,1'))
  await page.keyboard.press('Control+z')
  await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.archive.getText('light/skin/res/default.css').includes('NM_IMG=icon,1\nHL_IMG=icon,2'))
  await page.locator(key('background', 'KEY2')).click()
  const pressedColor = page.getByRole('textbox', { name: '按下颜色色值', exact: true })
  await pressedColor.fill('00BB44')
  await pressedColor.press('Enter')
  await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.archive.getText('light/skin/res/default.css').includes('HL_COLOR=FF00BB44'))
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#preview-layer-background [data-preview-source="preview"] canvas')
    return canvas.getContext('2d').getImageData(canvas.width / 4, canvas.height / 2, 1, 1).data[1] === 187
  })
  await pressed.click()
  await page.waitForFunction(() => {
    const canvas = document.querySelector('#preview-layer-background [data-preview-source="preview"] canvas')
    return canvas.getContext('2d').getImageData(canvas.width / 4, canvas.height / 2, 1, 1).data[1] === 34
  })
  await page.keyboard.press('Control+z')
  await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.archive.getText('light/skin/res/default.css').includes('HL_COLOR=AA2233'))
  const afterStyleUndo = await state(page)
  await page.locator(key('foreground', 'KEY2')).click()
  await pressed.click()
  const waitDefaultColor = expected => page.waitForFunction(color => {
    const canvas = document.querySelector('#preview')
    return canvas.getContext('2d').getImageData(canvas.width / 4, canvas.height / 5, 1, 1).data.every((n, i) => n === color[i])
  }, expected)
  await waitDefaultColor([170, 34, 51, 255])
  await choose(page, 'default')
  assert.equal(await pressed.isVisible(), false)
  assert.equal(await fit.getAttribute('aria-pressed'), 'true', 'leaving layers restores the previous lock')
  await waitDefaultColor([34, 34, 170, 255])
  await page.waitForFunction(() => document.querySelector('.key-appearance-fields h3').textContent === '样式')
  assert.ok((await inspectorGroups(page)).includes('布局'))
  assert.equal(await page.locator('label[title="BACK_STYLE"]').evaluate(el => el.hidden), false)
  await page.waitForFunction(async () => (await import('/src/app/canvas-interaction.ts')).preview.mode === 'edit')
  assert.deepEqual(await page.locator('#preview').evaluate(canvas =>
    [...canvas.getContext('2d').getImageData(22 * canvas.width / 600, 80 * canvas.height / 300, 1, 1).data]), selectionStroke,
  'both modes paint the same outline')
  await choose(page, 'flat')
  await settled(page)
  await page.locator(key('background', 'KEY1')).click()
  await page.locator(key('background', 'KEY3')).click({ modifiers: ['Shift'], position: { x: 6, y: 6 } })
  assert.deepEqual((await state(page)).sections, ['KEY1', 'KEY2', 'KEY3'])
  await page.locator(key('background', 'KEY2')).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  assert.deepEqual((await state(page)).sections, ['KEY1', 'KEY3'])
  await page.locator(key('background', 'KEY1')).click()
  await page.locator(key('background', 'KEY1')).focus()
  await page.keyboard.press('Shift+ArrowRight')
  assert.deepEqual((await state(page)).sections, ['KEY1', 'KEY2'])
  await page.waitForSelector(`${key('background', 'KEY2')}[aria-selected="true"]`)
  assert.deepEqual(await selectedTargets(page), [['background', 'KEY1'], ['background', 'KEY2']])
  await page.locator('.inspector-filter-open').click()
  const filter = page.locator('#inspector-filter')
  await filter.fill('x')
  await filter.press('Backspace')
  assert.equal(await filter.inputValue(), '')
  assert.deepEqual((await state(page)).sections, ['KEY1', 'KEY2'], 'Backspace in a text field does not delete selected keys')
  await filter.press('Escape')
  await page.locator(key('background', 'KEY2')).press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  assert.deepEqual((await state(page)).sections, ['KEY2'])
  const background = await page.locator(`${layer('background')} [data-preview-source="preview"] canvas`).elementHandle()
  await choose(page, '3d')
  assert.ok(await page.locator('#preview-exploded').evaluate(el => el.getAnimations({ subtree: true }).some(a => a.transitionProperty === 'transform' && a.playState === 'running')), 'the flat plates animate into their projected positions')
  await settled(page)
  assert.ok(await background.evaluate(el => el.isConnected), 'flat and 3D reuse the same live canvases')
  assert.equal(await trigger(page).locator('[data-pen-icon="box"]').count(), 1)
  await checkWheelZoom(page, '3d')
  await checkLayerStyles(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  await checkLayerStyles(page)
  await page.emulateMedia({ colorScheme: 'light' })
  await label(page, 'foreground-3').click()
  await settled(page)
  assert.equal(await page.locator(layer('foreground-3')).evaluate(el => el.inert && getComputedStyle(el).opacity === '0'), true)
  await label(page, 'foreground-3').click()
  await settled(page)
  const tilt = await page.locator(layer('background')).evaluate(el => {
    const { transform, transformOrigin } = getComputedStyle(el)
    const { m11, m12, m21 } = new DOMMatrix(transform)
    return { roll: Math.round(Math.atan2(m12, m11) * 180 / Math.PI), slantsRight: m21 > 0, transformOrigin }
  })
  assert.match(tilt.transformOrigin, /^0px 0px(?: 0px)?$/)
  assert.equal(tilt.roll, -16)
  assert.ok(tilt.slantsRight, 'the lower edge is offset to the right like the reference')
  const initialNormal = await cameraNormal(page)
  assert.ok(Math.abs(initialNormal.z - Math.cos(Math.PI / 4) * Math.cos(32 * Math.PI / 180)) < 1e-6, 'the default angles match the reference')
  const lower = await page.locator(layer('background')).boundingBox()
  const upper = await page.locator(layer('foreground')).boundingBox()
  assert.ok(upper.y < lower.y && upper.y + upper.height > lower.y, '3D planes stay partially overlapped')
  assert.ok(Math.abs(upper.x - lower.x) < 0.05, 'the default stack retains its vertical alignment')
  const initialView = await camera(page)
  const oldSelection = await state(page)
  const dragKey = await page.locator(key('background', 'KEY2')).boundingBox()
  await page.mouse.move(dragKey.x + dragKey.width / 2, dragKey.y + dragKey.height / 2)
  await page.mouse.down()
  const dragX = dragKey.x + dragKey.width / 2 + 20, dragY = dragKey.y + dragKey.height / 2
  await page.mouse.move(dragX, dragY)
  const waitForRotation = view => page.waitForFunction(previous => getComputedStyle(document.querySelector('#preview-layer-background')).transform !== previous, view)
  await waitForRotation(initialView)
  const right = await cameraNormal(page)
  assert.ok(right.x > initialNormal.x && Math.abs(right.y - initialNormal.y) < 1e-6, 'right drag rotates on the horizontal screen axis')
  const rightView = await camera(page)
  await page.mouse.move(dragX, dragY - 24)
  await waitForRotation(rightView)
  const up = await cameraNormal(page)
  assert.ok(up.y < right.y && Math.abs(up.x - right.x) < 1e-6, 'up drag rotates on the vertical screen axis')
  assert.equal(await page.locator('#preview-exploded[data-orbiting]').count(), 1, 'camera tracks the drag while held')
  await page.mouse.up()
  assert.equal(await page.locator('#preview-exploded[data-orbiting]').count(), 0)
  assert.deepEqual(await state(page), oldSelection, 'dragging from a key leaves selection and document unchanged')
  await settled(page)
  const afterDrag = await camera(page)
  assert.notEqual(afterDrag, initialView)
  const projection = afterDrag.match(/^matrix3d\((.*)\)$/)[1].split(',').map(Number)
  assert.equal(projection[3], 0, 'no horizontal perspective skew')
  assert.equal(projection[7], 0, 'no vertical perspective skew')
  assert.equal(await page.locator(layer('background')).evaluate(el => el.getAnimations().some(a => a.transitionProperty === 'transform')), false, 'no rotation animation trails the pointer')
  assert.equal(await label(page, 'foreground-3').evaluate(el => getComputedStyle(el).transform), 'none')
  await page.locator('#preview-exploded').focus()
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(view => getComputedStyle(document.querySelector('#preview-exploded [data-layer="background"]')).transform !== view, afterDrag)
  await page.keyboard.press('Home')
  await page.waitForFunction(view => getComputedStyle(document.querySelector('#preview-exploded [data-layer="background"]')).transform === view, initialView)
  const stackGeometry = () => page.locator('#preview-exploded > [data-layer]').evaluateAll(planes => {
    const centers = planes.map(plane => {
      const { x, y, width, height } = plane.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    })
    const { m11, m21, m31 } = new DOMMatrix(getComputedStyle(planes[0]).transform)
    return { center: centers[2], first: centers[0], last: centers[4], scale: Math.hypot(m11, m21, m31),
      depth: planes.map(plane => Number(getComputedStyle(plane).zIndex)) }
  })
  const rest = await stackGeometry()
  const origin = { x: wrap.x + 20, y: wrap.y + 55 }
  for (const [dx, dy] of [[180, 0], [0, 180]]) {
    await page.mouse.move(origin.x, origin.y)
    await page.mouse.down()
    for (let quarter = 1; quarter <= 4; quarter++) {
      const beforeTurn = await camera(page)
      await page.mouse.move(origin.x + dx * quarter, origin.y + dy * quarter)
      await waitForRotation(beforeTurn)
      const { center, first, last, scale, depth } = await stackGeometry()
      for (const axis of ['x', 'y']) {
        assert.ok(Math.abs(center[axis] - rest.center[axis]) < 0.05, 'the middle layer stays centered on the common pivot')
        assert.ok(Math.abs((first[axis] + last[axis]) / 2 - center[axis]) < 0.05, 'outer layers rotate around the same pivot')
      }
      assert.ok(Math.abs(scale - rest.scale) < 1e-5, `turning does not automatically zoom (${dx},${dy}, turn ${quarter}: ${scale} vs ${rest.scale})`)
      if (quarter === 1) assert.ok(Math.hypot(first.x - rest.first.x, first.y - rest.first.y) > 5, 'outer layers move around the common pivot')
      if (quarter === 2) assert.deepEqual(depth, [4, 3, 2, 1, 0], 'viewing the back reverses the layer order')
      if (quarter === 4) assert.ok(Math.hypot(first.x - rest.first.x, first.y - rest.first.y) < 0.05, 'the outer layer completes a full orbit')
    }
    await page.mouse.up()
    const fullTurn = await cameraNormal(page)
    assert.ok(Object.keys(initialNormal).every(axis => Math.abs(fullTurn[axis] - initialNormal[axis]) < 1e-6), 'a full turn returns to the initial orientation')
  }
  assert.deepEqual(await state(page), oldSelection, 'full rotations do not select or edit keys')
  const overlap = await page.evaluate(() => {
    for (const key of document.querySelectorAll('[data-layer="foreground"] [data-preview-source="preview"] button')) {
      const box = key.getBoundingClientRect()
      for (let y = box.top; y < box.bottom; y += 2) for (let x = box.left; x < box.right; x += 2) {
        const hits = document.elementsFromPoint(x, y).filter(el => el.matches('.ui-exploded-preview-key[data-section]'))
        const path = hits.map(hit => [hit.closest('[data-layer]').dataset.layer, hit.dataset.section])
        if (hits[0] === key && path.some(([layer, section]) => layer === 'background' && section !== key.dataset.section)) {
          const back = path.findIndex(([layer, section]) => layer === 'background' && section !== key.dataset.section)
          return { x, y, path: path.slice(0, back + 1) }
        }
      }
    }
  })
  assert.ok(overlap, 'a foreground key actually covers a different background key')
  for (const [id, section] of overlap.path) {
    await page.mouse.click(overlap.x, overlap.y)
    await page.waitForSelector(`${key(id, section)}[aria-selected="true"]`)
    assert.deepEqual((await state(page)).sections, [section], 'repeated clicks can reach covered keys')
  }
  await page.locator('#skin-state').selectOption('27', { force: true })
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[data-layer="background"] [data-preview-source="preview"] canvas')
    return canvas?.getContext('2d').getImageData(25 * canvas.width / 600, 40 * canvas.height / 300, 1, 1).data[0] === 85
  })
  assert.deepEqual(await pixel(page, 'background', 150), [34, 34, 170, 255], 'state changes do not replace an independent coincident key')
  if (process.env.PREVIEW_SCREENSHOT) await page.screenshot({ path: process.env.PREVIEW_SCREENSHOT })
  await page.keyboard.press('Escape')
  assert.equal(await trigger(page).locator('[data-pen-icon="keyboard"]').count(), 1)
  await page.waitForFunction(() => !document.querySelector('#preview-exploded').childElementCount)
  assert.equal((await state(page)).revision, afterStyleUndo.revision)

  await page.mouse.move(wrap.x + wrap.width / 2, wrap.y + wrap.height / 2)
  await trigger(page).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  assert.equal(await page.locator(':focus').getAttribute('data-preview-mode'), '3d')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-exploded-preview="3d"]')
  assert.equal(await page.locator(':focus').getAttribute('id'), 'preview-mode-trigger')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#preview-modes').evaluate(el => el.open), false)
  assert.equal(await page.locator('[data-exploded-preview="3d"]').count(), 1, 'the first Escape only closes the menu')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('#preview-exploded').childElementCount)

  for (const preference of ['system', 'app']) {
    if (preference === 'system') await page.emulateMedia({ reducedMotion: 'reduce' })
    else {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true' })
    }
    await choose(page, '3d')
    assert.equal(await page.locator('#preview-exploded').evaluate(el => el.getAnimations({ subtree: true }).length), 0, `${preference}: no moving plates`)
    await choose(page, 'default')
    await page.waitForFunction(() => !document.querySelector('#preview-exploded').childElementCount)
  }
  await choose(page, 'flat')
  for (const shortcut of ['Backspace', 'Delete']) {
    await page.locator(key('background', 'KEY1')).click()
    await page.locator(key('background', 'KEY3')).click({ modifiers: ['Shift'], position: { x: 6, y: 6 } })
    await page.keyboard.press(shortcut)
    assert.equal(await page.locator('dialog[open][data-delete-confirmation]').count(), 0)
    await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.layoutDocument.get('PANEL', 'KEY_NUM') === '1')
    assert.deepEqual(await selectedTargets(page), [], 'deleting clears the layer selection before keys are renumbered')
    await label(page, 'foreground-3').waitFor({ state: 'detached' })
    await page.keyboard.press('Control+z')
    await page.waitForFunction(async () => (await import('/src/app/state.ts')).appState.layoutDocument.get('PANEL', 'KEY_NUM') === '4')
    await label(page, 'foreground-3').waitFor()
  }
  assert.deepEqual(errors, [])
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  await open(mobile, { 'skin/port/gen.ini': `${files['skin/port/gen.ini']}BACK_STYLE=3\n` })
  await choose(mobile, 'flat', true)
  assert.deepEqual(await pixel(mobile, 'keyboard', 150), [85, 85, 85, 255], 'an inherited panel background renders on the keyboard plane')
  assert.deepEqual(await pixel(mobile, 'background', 290), [0, 0, 0, 0], 'the inherited panel does not leak into the key background plane')
  const touch = await mobile.context().newCDPSession(mobile)
  const holdFirstKey = async () => {
    const firstKey = await mobile.locator(key('background', 'KEY1')).boundingBox()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: firstKey.x + firstKey.width / 2, y: firstKey.y + firstKey.height / 2 }] })
    await new Promise(resolve => setTimeout(resolve, 500))
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await holdFirstKey()
  await mobile.locator(key('background', 'KEY2')).tap()
  assert.deepEqual((await state(mobile)).sections, ['KEY1', 'KEY2'])
  await mobile.locator(key('background', 'KEY2')).tap()
  assert.deepEqual((await state(mobile)).sections, ['KEY1'])
  await mobile.locator(key('background', 'KEY1')).tap()
  assert.deepEqual((await state(mobile)).sections, [])
  for (const [id, section] of [['background', 'KEY1'], ['foreground-2', 'KEY2'], ['foreground', 'KEY2']]) {
    await mobile.locator(key(id, section)).tap()
    assert.deepEqual((await state(mobile)).sections, [section])
  }
  await mobile.waitForFunction(() => [...document.querySelectorAll('#mobile-inspector-groups .inspector-group-label')]
    .map(el => el.textContent).join(',') === '前景 1')
  assert.deepEqual(await selectedTargets(mobile), [['foreground', 'KEY2']])
  await choose(mobile, '3d', true)
  assert.equal(await mobile.locator('#preview-exploded > [data-layer]').count(), 5)
  await label(mobile, 'foreground-2').tap()
  assert.equal(await label(mobile, 'foreground-2').getAttribute('aria-pressed'), 'false')
  await label(mobile, 'foreground-2').tap()
  assert.equal(await label(mobile, 'foreground-2').getAttribute('aria-pressed'), 'true')
  const mobileView = await camera(mobile)
  const mobileNormal = await cameraNormal(mobile)
  const mobileSelection = await state(mobile)
  const mobileCanvas = await mobile.locator('#preview-exploded').boundingBox()
  const start = { x: mobileCanvas.x + 40, y: mobileCanvas.y + mobileCanvas.height / 2 }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + 20, y: start.y + 36 }] })
  await mobile.waitForFunction(view => getComputedStyle(document.querySelector('#preview-exploded [data-layer="background"]')).transform !== view, mobileView)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  assert.deepEqual(await state(mobile), mobileSelection, 'single-finger rotation does not select a key')
  const mobileTurn = await cameraNormal(mobile)
  assert.ok(mobileTurn.x > mobileNormal.x && mobileTurn.y > mobileNormal.y, 'single-finger drag follows the same screen axes')
  await mobile.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await mobile.locator('#preview-zoom-fit').getAttribute('aria-pressed'), 'false', 'mobile pinch is enabled without toggling the lock')
  const livePanel = mobile.locator('#preview')
  const originalPanel = await livePanel.boundingBox()
  const plane = mobile.locator(layer('background'))
  const beforePinch = await plane.boundingBox()
  const x = Math.round(mobileCanvas.x + mobileCanvas.width / 2)
  const y = Math.round(mobileCanvas.y + mobileCanvas.height / 2)
  const fingers = distance => [{ id: 1, x: x - distance, y }, { id: 2, x: x + distance, y }]
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(40) })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(60) })
  await mobile.waitForFunction(width => document.querySelector('#preview-layer-background').getBoundingClientRect().width > width * 1.45, beforePinch.width)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const afterPinch = await plane.boundingBox()
  assert.ok(Math.abs(afterPinch.width / beforePinch.width - 1.5) < 0.01, 'pinch zoom uses the change in finger distance')
  assert.equal(await plane.evaluate(el => el.getAnimations().some(a => a.transitionProperty === 'transform')), false)
  assert.deepEqual(await state(mobile), mobileSelection, 'pinch zoom does not select a key')
  await choose(mobile, 'default', true)
  await settled(mobile)
  assert.deepEqual(await livePanel.boundingBox(), originalPanel, 'leaving layers restores the default viewport')
  assert.deepEqual(await state(mobile), { ...mobileSelection, expanded: ['KEY1', 'KEY2'] },
    'leaving layers preserves the picked key and restores the default stacked selection')
  const candidatePage = await browser.newPage()
  await open(candidatePage, {
    'skin/port/gen.ini': `${files['skin/port/gen.ini']}BACK_STYLE=4\n[CAND]\nLAYOUT_NAME=cand1\nVIEW_RECT=0,0,600,65\n`,
    'skin/port/cand1.cnd': '[CAND]\nBACK_STYLE=9\n',
    'skin/res/default.css': `${files['skin/res/default.css']}[STYLE9]\nNM_COLOR=80FF0000\n`,
  })
  const centerPixel = canvas => {
    const { width, height } = canvas
    return [...canvas.getContext('2d').getImageData(width / 2, height / 2, 1, 1).data]
  }
  await candidatePage.waitForFunction(() => {
    const canvas = document.querySelector('#candidate-background')
    const [, green, , alpha] = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
    return green === 75 && alpha === 255
  })
  const composited = await candidatePage.locator('#candidate-background').evaluate(centerPixel)
  for (const mode of ['flat', '3d']) {
    await choose(candidatePage, mode)
    const candidateSurface = id => candidatePage.locator(`${layer(id)} [data-preview-source="candidate-background"] canvas`)
    assert.deepEqual(await candidateSurface('keyboard').evaluate(centerPixel), composited, `${mode}: CAND blends over the panel image on the keyboard background layer`)
    assert.deepEqual(await candidateSurface('background').evaluate(centerPixel), [0, 0, 0, 0], `${mode}: CAND is absent from the key background layer`)
    await settled(candidatePage)
    const point = await candidateSurface('keyboard').evaluate(canvas => {
      const surface = canvas.parentElement
      const { left, top, right, bottom } = surface.getBoundingClientRect()
      for (let y = top + 2; y < bottom - 2; y += 4) for (let x = left + 2; x < right - 2; x += 4) {
        if (surface.contains(document.elementFromPoint(x, y))) return { x, y }
      }
    })
    assert.ok(point, `${mode}: the visible candidate bar has an interactive hit area`)
    await candidatePage.mouse.click(point.x, point.y, { button: 'right' })
    await candidatePage.getByRole('menu', { name: '候选栏背景操作' }).waitFor()
    await candidatePage.keyboard.press('Escape')
  }
  console.log('Preview modes: wheel and pinch zoom, hover, keyboard and touch menu, numbered foreground layers, tiled and overlap layouts, visibility and monochrome layer styles, individual selection, drag-to-rotate, animation and reduced motion passed')
} finally {
  await browser.close()
  await server.close()
}
