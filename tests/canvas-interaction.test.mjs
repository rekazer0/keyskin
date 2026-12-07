import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { strToU8, zipSync } from 'fflate'
import { SkinArchive } from '../src/skin.ts'
import { appSource, declarations, run } from './helpers/app-source.mjs'

test('input and candidate bar selections are mutually exclusive and clear on key selection', () => {
  const area = {}, input = {}, toolbar = {}
  const context = run(declarations('syncCandidateSelection'), {
    selectedCandidate: 'input', selectedPath: 'cand.cnd', layoutPath: 'py_9.ini',
    archive: { format: 'bdi' }, selectedToolbarSections: [],
    toolbarStrip: { dataset: { path: 'cand.cnd' } },
    isToolbarPath: path => path === 'cand.cnd',
    toolbarPreview: { setSelected: (sections, joined) => Object.assign(toolbar, { sections, joined }) },
    candidateArea: { classList: { toggle: (_, value) => { area.outlined = value } }, setAttribute: (_, value) => { area.selected = value } },
    candidateInput: { setAttribute: (_, value) => { input.selected = value } },
  })
  context.syncCandidateSelection()
  assert.equal(input.selected, 'true')
  assert.equal(area.selected, 'false')
  assert.equal(area.outlined, false)
  context.selectedCandidate = 'parts'
  context.selectedToolbarSections = ['ICON2']
  context.syncCandidateSelection()
  assert.equal(input.selected, 'false')
  assert.equal(area.outlined, false)
  assert.deepEqual(toolbar, { sections: ['ICON2'], joined: false })
  context.selectedToolbarSections = ['ICON1', 'ICON2', 'ICON3']
  context.selectedCandidate = true
  context.syncCandidateSelection()
  assert.equal(input.selected, 'false')
  assert.equal(area.outlined, true)
  assert.equal(toolbar.joined, true)
  context.selectedCandidate = false
  context.selectedPath = context.layoutPath
  context.syncCandidateSelection()
  assert.equal(input.selected, 'false')
  assert.equal(area.outlined, false)
})

test('candidate selection clears partial toolbar and keyboard selection in every format', () => {
  for (const format of ['bdi', 'bds', 'bda', 'ssf', 'sxi']) {
    const calls = []
    const context = run(declarations('selectCandidateBar', 'syncCandidateSelection'), {
      archive: { format }, layoutPath: 'py_26.ini', selectedPath: 'other', sidebarView: 'source',
      selectedToolbarSections: ['ICON2'], selectedKeySections: ['KEY1'],
      toolbarStrip: { dataset: { path: 'cand.cnd' } },
      selectFile: (path, view, mode, preserve) => calls.push([path, view, mode, preserve]),
      preview: { setSelected: value => calls.push(['keys', [...value]]) },
      toolbarPreview: { setSelected: value => calls.push(['toolbar', [...value]]) },
      isToolbarPath: () => false, candidateArea: { classList: { toggle() {} }, setAttribute() {} }, candidateInput: { setAttribute() {} },
      scheduleSelectionInspectorSync() {}, mobilePortraitQuery: { matches: false },
    })
    context.selectCandidateBar()
    assert.equal(context.selectedCandidate, true, format)
    assert.deepEqual(Array.from(context.selectedKeySections), [], format)
    assert.deepEqual(Array.from(context.selectedToolbarSections), [], format)
    assert.deepEqual(calls, [
      [['bda', 'ssf'].includes(format) ? 'py_26.ini' : 'cand.cnd', 'source', 'document', true],
      ['keys', []], ['toolbar', []],
    ], format)
  }
})

test('the input row exposes only its own text target', () => {
  const targets = [{ id: 'candidate' }, { id: 'first' }, { id: 'input' }]
  const context = run(declarations('textTargets'), {
    archive: { format: 'bdi' }, selectedKeySections: [], selectedCandidate: 'input',
    cssTargets: () => ({ scope: 'candidate', targets: [...targets] }),
  })
  assert.deepEqual(Array.from(context.textTargets().targets, target => target.id), ['input'])
  context.selectedCandidate = true
  assert.equal(context.textTargets().targets.length, 3)
})

test('key selection paints the canvas before the inspector is rebuilt', async () => {
  const frames = [], timers = [], calls = []
  let renderDone
  const preview = { rendered: () => new Promise(resolve => { renderDone = resolve }) }
  const context = run(declarations('afterNextPaint', 'scheduleSelectionInspectorSync'), {
    requestAnimationFrame: cb => frames.push(cb), window: { setTimeout: cb => timers.push(cb) },
    Event, canvasWrap: { dispatchEvent: event => calls.push(event.type) },
    populateKeyInspector: () => calls.push('inspector'), updateSourceHighlight: () => calls.push('highlight'), scrollSelectedSource: () => calls.push('scroll'),
  })
  context.scheduleSelectionInspectorSync(preview)
  context.scheduleSelectionInspectorSync(preview)
  assert.equal(frames.length, 1, 'rapid selections coalesce into one rebuild')
  assert.deepEqual(calls, [], 'nothing heavy runs inside pointerdown')
  frames.shift()()
  assert.deepEqual(calls, [], 'not inside the frame either')
  timers.shift()()
  await Promise.resolve()
  assert.deepEqual(calls, [], 'waits for the canvas render in flight')
  renderDone()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['inspector', 'canvas-layer-refresh', 'highlight', 'scroll'])
  context.scheduleSelectionInspectorSync(preview)
  assert.equal(frames.length, 1, 'a later selection schedules again')
})

function crosshairSetup(snapPoint) {
  const vars = {}
  const previewCoordinates = { hidden: true, dataset: {}, style: { setProperty: (k, v) => { vars[k] = v } } }
  const previewCanvas = { width: 1080, height: 600 }
  const bounds = { left: 100, top: 50, right: 640, bottom: 350, width: 540, height: 300 }
  const context = run(`let pointerOverlayGeometry, previewPanStart; ${declarations('updatePointerCoordinates')}`, {
    editorCrosshair: { checked: true }, editorCoordinateSnap: { checked: true }, isEditing: () => true,
    previewCoordinates, previewCoordinateX: { textContent: '' }, previewCoordinateY: { textContent: '' },
    canvasWrap: { getBoundingClientRect: () => ({ left: 0, top: 0 }), clientWidth: 800, clientHeight: 500, scrollLeft: 0, scrollTop: 0 },
    previewCanvas, toolbarCanvas: {}, toolbarPreview: {},
    preview: { logicalSize: () => ({ width: 1080, height: 600 }), snapPoint },
  })
  const move = (clientX, clientY) => context.updatePointerCoordinates({ clientX, clientY, pointerType: 'mouse' }, { getBoundingClientRect: () => bounds }, previewCanvas)
  return { move, vars, previewCoordinates, context }
}

test('crosshair lines follow the pointer while the readout snaps to the edge', () => {
  const edge = 400
  const s = crosshairSetup(p => ({ x: Math.abs(p.x - edge) <= 16 ? edge : p.x, y: p.y }))
  s.move(305, 120) // logical x = 410, within the snap threshold of 400
  assert.equal(s.vars['--crosshair-x'], '305px', 'line stays under the pointer')
  assert.equal(s.vars['--crosshair-y'], '120px')
  assert.equal(s.context.previewCoordinateX.textContent, '400', 'readout snaps')
  assert.equal(s.previewCoordinates.dataset.snapX, 'true')
  assert.equal(s.previewCoordinates.dataset.snapY, 'false')
  assert.equal(s.vars['--snap-x'], '300px', 'guide marks the snapped edge')
  s.move(340, 120) // logical x = 480, free
  assert.equal(s.vars['--crosshair-x'], '340px')
  assert.equal(s.context.previewCoordinateX.textContent, '480')
  assert.equal(s.previewCoordinates.dataset.snapX, 'false')
  s.move(20, 20) // outside the canvas: no guide
  assert.equal(s.vars['--crosshair-x'], '20px')
  assert.equal(s.previewCoordinates.dataset.snapX, 'false')
})

test('unchanged style thumbnails are not rebuilt on every selection', () => {
  class HTMLInputElement { constructor(value) { this.value = value } }
  // 每个引用字段是一个 .ui-style-ref-list，第一个子元素是隐藏的引用输入框（音效字段也一样）。
  const input = new HTMLInputElement('118'), list = { firstElementChild: input }
  const soundList = { firstElementChild: new HTMLInputElement('1001') }
  // 不是引用输入框的列表跳过
  const other = { firstElementChild: {} }
  const refreshed = []
  let layer = 'foreground'
  const globals = {
    HTMLInputElement, document: { querySelectorAll: () => [list, soundList, other] }, theme: { value: 'light' }, orientation: { value: 'port' },
    archive: { revision: 1 }, inspectorPreviewLayer: () => layer, styleReferenceKey: () => 'FORE_STYLE', visualResolver: () => ({}),
    refreshStyleReferenceThumbnail: (target) => refreshed.push(target),
  }
  const context = run(declarations('styleReferenceThumbnailInputs', 'refreshStyleReferenceThumbnails'), globals)
  context.refreshStyleReferenceThumbnails()
  assert.deepEqual(refreshed, [list, soundList], 'sound rows refresh too')
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 2)
  input.value = '119'
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 3, 'a different style reference redraws')
  context.archive.revision = 2
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 5, 'an edited archive redraws')
  context.archive = { revision: 2 }
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 7, 'another archive redraws')
  layer = 'foreground-2'
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 9, 'changing the foreground layer updates the displayed style slot')
  context.refreshStyleReferenceThumbnails()
  assert.equal(refreshed.length, 9, 'the new layer is cached')
})

test('archive revision changes only when contents change', () => {
  const archive = SkinArchive.open(zipSync({ 'light/port/py_9.ini': strToU8('[PANEL]\nSIZE=480,320') }, { level: 0 }))
  const start = archive.revision
  archive.setText('light/port/py_9.ini', '[PANEL]\nSIZE=480,320')
  assert.equal(archive.revision, start, 'identical bytes are a no-op')
  archive.setText('light/port/py_9.ini', '[PANEL]\nSIZE=480,330')
  assert.equal(archive.revision, start + 1)
  archive.delete('light/port/py_9.ini')
  assert.equal(archive.revision, start + 2)
})
