import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AiSkinWorkspace } from '../src/ai-skin-workspace.ts'

test('createFile creates anim.ini and addIniSection keeps ANIM_NUM in sync', () => {
  const workspace = new AiSkinWorkspace([])
  workspace.createFile('light/skin/res/anim.ini', 'ini', '[GLOBAL]\nANIM_NUM=0\n')
  workspace.addIniSection('light/skin/res/anim.ini', 'ANIM3', [
    { key: 'CATEGORY', value: '0' },
    { key: 'TYPE', value: '3' },
    { key: 'DURATION', value: '120' },
  ])
  const [draft] = workspace.changes()
  assert.equal(draft.created, true)
  assert.match(draft.after, /ANIM_NUM=3/)
  assert.match(draft.after, /\[ANIM3\]/)
  assert.throws(() => workspace.createFile('../evil.ini', 'ini', ''), /无效/)
})

test('list_ini_sections lists and filters section names without unlocking writes', () => {
  const css = '[GLOBAL]\nSTYLE_NUM=2\n[STYLE1]\nSHOW=A\n[STYLE2]\nSHOW=B\n[KEY1]\nVIEW_RECT=0,0,10,10\n'
  const workspace = new AiSkinWorkspace([{ path: 'default.css', syntax: 'ini', text: css }])
  assert.deepEqual(workspace.listIniSections('default.css', 'style'), {
    sections: ['STYLE1', 'STYLE2'],
    total: 2,
    truncated: false,
  })
  assert.throws(() => workspace.setIniValue('default.css', 'STYLE1', 'SHOW', 'Z'), /先读取/)
})

test('read_ini_sections returns named style sections and unlocks writes', () => {
  const css = '[GLOBAL]\nSTYLE_NUM=72\n[STYLE72]\nSHOW=ABC\nNM_COLOR=333333\n'
  const workspace = new AiSkinWorkspace([{ path: 'light/skin/port/res/default.css', syntax: 'ini', text: css }])
  const path = 'light/skin/port/res/default.css'
  assert.throws(() => workspace.setIniValue(path, 'STYLE72', 'SHOW', '你好'))
  assert.deepEqual(workspace.readIniSections(path, ['STYLE72', 'STYLE1']), {
    sections: { STYLE72: { SHOW: 'ABC', NM_COLOR: '333333' } },
    missing: ['STYLE1'],
  })
  assert.equal(workspace.setIniValue(path, 'STYLE72', 'SHOW', '你好'), 'updated')
  assert.match(workspace.changes()[0].after, /SHOW=你好/)
})

test('add_ini_section and remove_ini_sections keep KEY numbering and counters in sync', () => {
  const ini = '[PANEL]\nKEY_NUM=2\n[KEY1]\nVIEW_RECT=0,0,10,10\n[KEY2]\nVIEW_RECT=10,0,10,10\n'
  const css = '[GLOBAL]\nSTYLE_NUM=72\n[STYLE72]\nSHOW=ABC\n'
  const workspace = new AiSkinWorkspace([
    { path: 'p/py_9.ini', syntax: 'ini', text: ini },
    { path: 'p/default.css', syntax: 'ini', text: css },
  ])
  assert.throws(() => workspace.addIniSection('p/py_9.ini', 'KEY9', []))
  workspace.readFile('p/py_9.ini')
  workspace.readFile('p/default.css')
  assert.equal(workspace.addIniSection('p/py_9.ini', 'KEY9', [{ key: 'VIEW_RECT', value: '20,0,10,10' }]), 'KEY3')
  assert.throws(() => workspace.addIniSection('p/py_9.ini', 'KEY3', []))
  assert.deepEqual(workspace.removeIniSections('p/py_9.ini', ['KEY1']), { KEY2: 'KEY1', KEY3: 'KEY2' })
  assert.equal(workspace.addIniSection('p/default.css', 'STYLE80', [{ key: 'SHOW', value: 'QW' }]), 'STYLE80')
  const [layout, styles] = workspace.changes().sort((a, b) => b.path.localeCompare(a.path))
  assert.equal(layout.after, '[PANEL]\nKEY_NUM=2\n[KEY1]\nVIEW_RECT=10,0,10,10\n[KEY2]\nVIEW_RECT=20,0,10,10\n')
  assert.match(styles.after, /STYLE_NUM=80/)
})

test('JSON path tools read and edit single values inside large JSON files', () => {
  const text = JSON.stringify({ keys: [{ id: '1', b: { base_b: 118 } }], ss_1: { 118: { s_1: { c_normal: '232323' } } } }, null, 2)
  const workspace = new AiSkinWorkspace([{ path: 'skin.json/default/s_port', syntax: 'json', text }])
  assert.deepEqual(workspace.listJsonKeys('skin.json/default/s_port'), { type: 'object', keys: ['keys', 'ss_1'], total: 2, truncated: false })
  assert.deepEqual(workspace.listJsonKeys('skin.json/default/s_port', 'keys'), { type: 'array', length: 1, total: 1, truncated: false })
  assert.throws(() => workspace.setJsonValue('skin.json/default/s_port', 'ss_1/118/s_1/c_normal', '"FF0000"'), /先读取/)
  assert.deepEqual(workspace.readJsonPaths('skin.json/default/s_port', ['keys/0/b', 'ss_1/118/s_1', 'ss_1/9']), {
    values: { 'keys/0/b': { base_b: 118 }, 'ss_1/118/s_1': { c_normal: '232323' } },
    missing: ['ss_1/9'],
  })
  assert.equal(workspace.setJsonValue('skin.json/default/s_port', 'ss_1/118/s_1/c_normal', '"FF0000"'), 'updated')
  assert.equal(workspace.setJsonValue('skin.json/default/s_port', 'ss_1/118/s_1/c_hl', '"00FF00"'), 'created')
  assert.throws(() => workspace.setJsonValue('skin.json/default/s_port', 'keys/1', '{}'), /数组下标不存在/)
  assert.throws(() => workspace.setJsonValue('skin.json/default/s_port', 'nope/x', '1'), /路径无效/)
  assert.throws(() => workspace.setJsonValue('skin.json/default/s_port', 'keys/0/id', '{'), /有效 JSON/)
  assert.deepEqual(JSON.parse(workspace.changes()[0].after).ss_1['118'].s_1, { c_normal: 'FF0000', c_hl: '00FF00' })
})

test('batch INI and JSON writes apply multiple updates in one pass', () => {
  const css = '[STYLE1]\nSHOW=A\nNM_COLOR=111111\n[STYLE2]\nNM_COLOR=222222\n'
  const json = JSON.stringify({ ss_1: { 1: { s_1: { c_normal: '111111' } }, 2: { s_1: { c_normal: '222222' } } } }, null, 2)
  const workspace = new AiSkinWorkspace([
    { path: 'default.css', syntax: 'ini', text: css },
    { path: 'skin.json/default/s_port', syntax: 'json', text: json },
  ])
  workspace.readIniSections('default.css', ['STYLE1', 'STYLE2'])
  assert.deepEqual(workspace.setIniValues('default.css', [
    { section: 'STYLE1', key: 'NM_COLOR', value: 'AA0000' },
    { section: 'STYLE1', key: 'HL_COLOR', value: 'BB0000' },
    { section: 'STYLE2', key: 'NM_COLOR', value: '222222' },
  ]), { created: 1, updated: 1, unchanged: 1 })
  workspace.readJsonPaths('skin.json/default/s_port', ['ss_1/1/s_1', 'ss_1/2/s_1'])
  assert.deepEqual(workspace.setJsonValues('skin.json/default/s_port', [
    { pointer: 'ss_1/1/s_1/c_normal', valueJson: '"AA0000"' },
    { pointer: 'ss_1/2/s_1/c_hl', valueJson: '"BB0000"' },
    { pointer: 'ss_1/2/s_1/c_normal', valueJson: '"222222"' },
  ]), { created: 1, updated: 1, unchanged: 1 })
  const [iniDraft, jsonDraft] = workspace.changes()
  assert.match(iniDraft.after, /NM_COLOR=AA0000/)
  assert.match(iniDraft.after, /HL_COLOR=BB0000/)
  assert.equal(JSON.parse(jsonDraft.after).ss_1['2'].s_1.c_hl, 'BB0000')
})

test('写入相同 JSON 值保留原始排版且不产生草稿', () => {
  const path = 'skin.json'
  const text = '{"x":1,"nested":{"enabled":true}}\n'
  const workspace = new AiSkinWorkspace([{ path, syntax: 'json', text }])
  workspace.readFile(path)
  assert.equal(workspace.setJsonValue(path, 'x', '1'), 'unchanged')
  assert.deepEqual(workspace.setJsonValues(path, [{ pointer: 'nested', valueJson: '{"enabled": true}' }]),
    { created: 0, updated: 0, unchanged: 1 })
  assert.equal(workspace.readFile(path).text, text)
  assert.deepEqual(workspace.changes(), [])
})

test('write guardrails reject Info.txt lines > 127 UTF-8 bytes and bad .til INNER_RECT / pop_menu_icons TILE_NUM', () => {
  const workspace = new AiSkinWorkspace([
    { path: 'Info.txt', syntax: 'ini', text: 'Name=测试\r\nStyle=default\r\n' },
  ])
  workspace.readFile('Info.txt')
  assert.throws(
    () => workspace.setIniValue('Info.txt', '', 'Description', '超级可爱少女心双主题动效皮肤测试说明'.repeat(4)),
    /127 字节/,
  )
  assert.equal(workspace.setIniValue('Info.txt', '', 'Description', '粉樱奶芙双主题皮肤'), 'created')

  // .til INNER_RECT outside SOURCE_RECT (relative y instead of absolute y)
  assert.throws(
    () => workspace.createFile(
      'light/skin/res/space.til',
      'ini',
      '[GLOBAL]\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,128,86\nINNER_RECT=40,36,48,14\n[IMG2]\nSOURCE_RECT=0,86,128,86\nINNER_RECT=40,36,48,14\n',
    ),
    /绝对坐标/,
  )
  // Valid absolute INNER_RECT passes
  workspace.createFile(
    'light/skin/res/space.til',
    'ini',
    '[GLOBAL]\nTILE_NUM=2\n[IMG1]\nSOURCE_RECT=0,0,128,86\nINNER_RECT=40,36,48,14\n[IMG2]\nSOURCE_RECT=0,86,128,86\nINNER_RECT=40,122,48,14\n',
  )

  // pop_menu_icons.til requires TILE_NUM > max IMG index
  assert.throws(
    () => workspace.createFile(
      'light/skin/res/logo/pop_menu_icons.til',
      'ini',
      '[GLOBAL]\nTILE_NUM=67\n[IMG67]\nSOURCE_RECT=0,0,72,72\n',
    ),
    /严格大于最大切片编号 IMG67/,
  )
  workspace.createFile(
    'light/skin/res/logo/pop_menu_icons.til',
    'ini',
    '[GLOBAL]\nUSE_ALPHA=1\nTILE_NUM=68\n[IMG67]\nSOURCE_RECT=0,0,72,72\n',
  )
})
