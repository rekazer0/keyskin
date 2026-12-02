import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import vm from 'node:vm'
import { stopLegacyPanelAnimation } from '../src/preview-playback.ts'
const ast = ts.createSourceFile('preview.ts', fs.readFileSync(new URL('../src/preview.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const preview = ast.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'Preview')
test('setMode preserves interaction and skips rendering for unchanged state', () => {
  const body = preview.members.find(n => n.name?.getText(ast) === 'setMode').body.getText(ast)
  const calls = []
  const target = { mode: 'edit', cancelDragDraw: () => calls.push('cancel'), clearPress() {}, cancelEditTouch() {}, cancelEditDrag() {}, updateCursor() {}, restartLegacyPanelAnimation: () => calls.push('restart'), draw: () => calls.push('draw') }
  const fn = vm.runInNewContext(ts.transpile(`(function(mode) ${body})`), { stopLegacyPanelAnimation })
  fn.call(target, 'edit')
  assert.deepEqual(calls, [])
  fn.call(target, 'preview')
  assert.equal(target.mode, 'preview')
  assert(calls.includes('draw'))
})
