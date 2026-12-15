import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { SkinArchive } from '../src/skin.ts'
import { IniDocument } from '../src/ini.ts'

const SOURCE = '[PANEL]\nKEY_NUM=2\n[KEY1]\nVIEW_RECT=0,0,1,1\n[KEY1]\nVIEW_RECT=9,9,9,9\n[KEY3]\nX=1'

test('indexed lookup keeps first-match semantics across mutations', () => {
  const document = IniDocument.parse(SOURCE)
  assert.equal(document.get('KEY1', 'VIEW_RECT'), '0,0,1,1')
  assert.equal(document.set('KEY3', 'Y', '2'), true)
  assert.equal(document.get('KEY3', 'Y'), '2')
  assert.equal(document.remove('KEY1', 'VIEW_RECT'), true)
  assert.equal(document.get('KEY1', 'VIEW_RECT'), undefined)
  assert.doesNotMatch(document.toString(), /VIEW_RECT=/)
  document.appendSection('KEY4', [{ key: 'X', value: '4' }])
  assert.equal(document.get('KEY4', 'X'), '4')
  assert.deepEqual(document.renumberSections('KEY').get('KEY3'), 'KEY2')
  assert.equal(document.get('KEY2', 'Y'), '2')
  assert.equal(document.get('KEY3', 'X'), '4')
  assert.deepEqual(document.sections(), ['PANEL', 'KEY1', 'KEY2', 'KEY3'])
  assert.equal(document.removeSections(['KEY3']), true)
  assert.equal(document.get('KEY3', 'X'), undefined)
})

test('cached parses are isolated from each other', () => {
  const first = IniDocument.parse(SOURCE)
  first.set('PANEL', 'KEY_NUM', '7')
  first.sections().push('MUTATED')
  const second = IniDocument.parse(SOURCE)
  assert.equal(second.get('PANEL', 'KEY_NUM'), '2')
  assert.equal(second.toString(), SOURCE)
  assert.ok(!first.sections().includes('MUTATED'))
})

test('section set stays valid across appends and structural edits', () => {
  const document = IniDocument.parse(SOURCE)
  assert.equal(document.hasSection('KEY3'), true)
  assert.equal(document.hasSection('KEY9'), false)
  document.appendSection('KEY9', [{ key: 'X', value: '9' }])
  assert.equal(document.hasSection('KEY9'), true, 'appended sections join the cached set')
  assert.equal(document.sectionSet().has('KEY1'), true)
  document.removeSections(['KEY9'])
  assert.equal(document.hasSection('KEY9'), false, 'removed sections leave the cached set')
  assert.equal(document.hasSection('KEY3'), true)
})

test('section headers may carry trailing notes like real Baidu default.css', () => {
  const source = '[STYLE123]上档\r\nNM_IMG=anjian,1\r\n[STYLE124] 符号\r\nNM_IMG=bj,2\r\n'
  const document = IniDocument.parse(source)
  assert.deepEqual(document.sections(), ['STYLE123', 'STYLE124'])
  assert.equal(document.get('STYLE123', 'NM_IMG'), 'anjian,1')
  assert.equal(document.toString(), source)
})

test('a new entry joins its section above the blank lines that separate sections', () => {
  const document = IniDocument.parse('[A]\nX=1\n\n[B]\nY=2\n\n')
  document.set('A', 'Z', '3')
  document.set('B', 'W', '4')
  assert.equal(document.toString(), '[A]\nX=1\nZ=3\n\n[B]\nY=2\nW=4\n\n')
  const empty = IniDocument.parse('[A]\n\n[B]')
  empty.set('A', 'X', '1')
  empty.set('B', 'Y', '2')
  assert.equal(empty.toString(), '[A]\nX=1\n\n[B]\nY=2\n')
})


test('BDS styles use the later value for a duplicate ID without rewriting the source', () => {
  const path = 'light/skin/res/default.css'
  const text = '[STYLE388]\r\nNM_IMG=old,19\r\n[STYLE388]\r\nNM_IMG=space,1\r\n'
  const archive = SkinArchive.fromFiles(new Map([['res/default.css', strToU8(text)]]))
  const document = archive.readIni(path)
  assert.equal(document.toString(), text)
  assert.equal(document.get('STYLE388', 'NM_IMG'), 'space,1')
  assert.equal(SkinArchive.fromFiles(new Map([['skin/res/default.css', strToU8(text)]])).readIni(path).get('STYLE388', 'NM_IMG'), 'old,19')
  document.set('STYLE388', 'NM_IMG', 'space,2')
  assert.equal(document.toString(), text.replace('space,1', 'space,2'))
  document.remove('STYLE388', 'NM_IMG')
  assert.equal(document.get('STYLE388', 'NM_IMG'), undefined, 'clearing does not reactivate the old value')
})

test('追加重复段前是否读取过索引，不影响样式优先级', () => {
  for (const policy of ['first', 'last', 'bds']) {
    const doc = IniDocument.parse('[STYLE1]\nSHOW=a\n', policy)
    assert.equal(doc.get('STYLE1', 'SHOW'), 'a')
    doc.appendSection('STYLE1', [{ key: 'SHOW', value: 'b' }])
    assert.equal(doc.get('STYLE1', 'SHOW'), policy === 'first' ? 'a' : 'b')
    doc.set('STYLE1', 'SHOW', 'c')
    assert.equal(IniDocument.parse(doc.toString(), policy).get('STYLE1', 'SHOW'), 'c')
  }
})

test('BDS 所有 INI 按后定义生效，动画重名段整体覆盖，布局与样式重名段保留分段字段', () => {
  const anim = '[ANIM15]\nBUILD_NUM=2\nBUILD_LIST=16,17\nBUILD_METHOD=1\n[ANIM15]\nTYPE=1\nFROM=15\nTO=-15\nDURATION=100\n'
  const layout = '[KEY1]\nVIEW_RECT=0,0,10,10\nUP=1\n[KEY1]\nVIEW_RECT=10,20,30,40\n'
  const css = '[STYLE406]\nPRESS_ANIM=9\n[STYLE406]\nHL_IMG=pic,1\n'
  const til = '[IMG1]\nSOURCE_RECT=0,0,10,10\n[IMG1]\nSOURCE_RECT=0,0,20,20\n'
  const bds = SkinArchive.fromFiles(new Map([
    ['res/anim.ini', strToU8(anim)],
    ['port/py_26.ini', strToU8(layout)],
    ['res/default.css', strToU8(css)],
    ['res/pic.til', strToU8(til)],
  ]))
  const bdi = SkinArchive.fromFiles(new Map([
    ['skin/res/anim.ini', strToU8(anim)],
    ['skin/port/py_26.ini', strToU8(layout)],
    ['skin/res/default.css', strToU8(css)],
    ['skin/res/pic.til', strToU8(til)],
  ]))

  const bdsAnim = bds.readIni('light/skin/res/anim.ini')
  assert.equal(bdsAnim.get('ANIM15', 'BUILD_LIST'), undefined, 'BDS 动画后段不继承前段的 BUILD_LIST')
  assert.equal(bdsAnim.get('ANIM15', 'TYPE'), '1')
  assert.deepEqual(bdsAnim.entries('ANIM15').map(e => e.key), ['TYPE', 'FROM', 'TO', 'DURATION'])
  assert.equal(bdsAnim.remove('ANIM15', 'DURATION'), true)
  assert.equal(bdsAnim.reparse().get('ANIM15', 'DURATION'), undefined, '删除后段字段不会回退到前段')
  assert.equal(bdsAnim.set('ANIM15', 'DELAY', '50'), true)
  assert.equal(bdsAnim.reparse().get('ANIM15', 'DELAY'), '50')

  const bdsLayout = bds.readIni('light/skin/port/py_26.ini')
  assert.equal(bdsLayout.get('KEY1', 'VIEW_RECT'), '10,20,30,40')
  assert.equal(bdsLayout.get('KEY1', 'UP'), '1', 'BDS 布局分段写法保留未覆写字段')
  assert.equal(bds.readIni('light/skin/res/default.css').get('STYLE406', 'PRESS_ANIM'), '9')
  assert.equal(bds.readIni('light/skin/res/default.css').get('STYLE406', 'HL_IMG'), 'pic,1')
  assert.equal(bds.readIni('light/skin/res/pic.til').get('IMG1', 'SOURCE_RECT'), '0,0,20,20')

  // BDI 保持先定义优先
  assert.equal(bdi.readIni('light/skin/res/anim.ini').get('ANIM15', 'BUILD_LIST'), '16,17')
  assert.equal(bdi.readIni('light/skin/port/py_26.ini').get('KEY1', 'VIEW_RECT'), '0,0,10,10')
  assert.equal(bdi.readIni('light/skin/res/pic.til').get('IMG1', 'SOURCE_RECT'), '0,0,10,10')

  // BDS 跨格式转换时消除重复定义，让 BDI 目标按同样结果解析
  const convertedAnim = IniDocument.parse(new TextDecoder().decode(bds.conversionBytes('light/skin/res/anim.ini')))
  assert.equal(convertedAnim.get('ANIM15', 'BUILD_LIST'), undefined)
  assert.equal(convertedAnim.get('ANIM15', 'TYPE'), '1')
  const convertedLayout = IniDocument.parse(new TextDecoder().decode(bds.conversionBytes('light/skin/port/py_26.ini')))
  assert.equal(convertedLayout.get('KEY1', 'VIEW_RECT'), '10,20,30,40')
  assert.equal(convertedLayout.get('KEY1', 'UP'), '1')
  const convertedTil = IniDocument.parse(new TextDecoder().decode(bds.conversionBytes('light/skin/res/pic.til')))
  assert.equal(convertedTil.get('IMG1', 'SOURCE_RECT'), '0,0,20,20')
})
