// 导出 BDS 时补齐百度安卓的结构（src/bds-package.ts）：规则来自 MuMu 真机逐项对照官方皮肤。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { encodePng } from '../src/ssf/ssf-png.ts'
import { globalFirst, MAX_IMAGE_FILES, symbolLayoutFrom, withInheritedSections, withMoreDefaults } from '../src/bds-package.ts'
import { completeBdsBytes } from './helpers/bds-export.mjs'

const py9 = [
  '[PANEL]', 'SIZE=1080,642', 'KEY_NUM=4', 'BACK_STYLE=1',
  '[KEY1]', 'CENTER=b', 'VIEW_RECT=189,5,234,160', 'FORE_STYLE=2',
  '[KEY2]', 'CENTER=F36', 'VIEW_RECT=891,5,183,160', 'BACK_STYLE=3',
  '[KEY3]', 'CENTER=F1', 'VIEW_RECT=6,485,183,152', 'BACK_STYLE=4',
  '[KEY4]', 'CENTER=F38', 'VIEW_RECT=189,485,350,152', 'BACK_STYLE=5',
  '[LIST]', 'POS=6,5', 'CELL_SIZE=183,120', 'LIST_NUM=4', 'TYPE=0', 'NAMES=， 。', 'FORE_STYLE=9',
].join('\n')

test('转换 BDI 和重新导出 BDS 都补齐安卓组合动画计数', async () => {
  const shared = '[GLOBAL]\r\nANIM_NUM=2\r\n[ANIM2]\r\nTYPE=0\r\n[ANIM9]\r\nBUILD_NUM=1\r\nBUILD_LIST=2,5,2\r\nBUILD_METHOD=1\r\n[ANIM5]\r\nTYPE=3\r\n'
  const oriented = '[ANIM4]\nTYPE=3\n[ANIM7]\nBUILD_LIST=4\n'
  const files = {
    'light/res/anim.ini': strToU8(shared),
    'dark/land/anim.ini': strToU8(oriented),
    'dark/port/res/anim.ini': strToU8(oriented),
  }
  const bdi = SkinArchive.open(zipSync({
    'skin/Info.txt': strToU8('SupportDarkMode=1\n'),
    ...Object.fromEntries(Object.entries(files).map(([path, bytes]) => [
      'skin/' + path.replace('/', '/skin/'), bytes,
    ])),
  }), 'bdi')
  const converted = unzipSync(await bdi.toBytesAsync('bds'))
  const exported = unzipSync(await completeBdsBytes(zipSync(files), () => assert.fail('动画计数无需合图')))
  const expected = {
    'light/res/anim.ini': shared.replace('ANIM_NUM=2', 'ANIM_NUM=9').replace('BUILD_NUM=1', 'BUILD_NUM=3'),
    'dark/land/anim.ini': '[GLOBAL]\nANIM_NUM=7\n' + oriented + 'BUILD_NUM=1\n',
    'dark/port/res/anim.ini': '[GLOBAL]\nANIM_NUM=7\n' + oriented + 'BUILD_NUM=1\n',
  }
  for (const [path, expectedText] of Object.entries(expected)) {
    assert.equal(strFromU8(converted[path]), expectedText, path)
    assert.equal(strFromU8(exported[path]), expectedText, path)
    assert.equal(bdi.getText(path.replace('/', '/skin/')), strFromU8(files[path]), path)
  }
})

test('GLOBAL 段挪到 css 开头，其余内容不变', () => {
  assert.equal(globalFirst('[STYLE1]\nA=1\n[GLOBAL]\nSTYLE_NUM=1\n[STYLE2]\nB=2\n'), '[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nA=1\n[STYLE2]\nB=2\n')
  assert.equal(globalFirst('[STYLE1]\r\nA=1\r\n[GLOBAL]\r\nSTYLE_NUM=1'), '[GLOBAL]\r\nSTYLE_NUM=1\r\n[STYLE1]\r\nA=1\r\n')
  const already = '[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\n'
  assert.equal(globalFirst(already), already)
})

test('重新导出 BDS 时先整理配置编码，并让损坏的工具栏图集回退到内置图标', async () => {
  const css = '\uFFFD[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nNM_COLOR=ff000000\n'
  const gen = '[PANEL]\nSIZE=2,1\n'
  const tile = '[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,1,1\n'
  const brokenPath = 'light/res/logo/pop_input_icons'
  const validPath = 'light/res/logo/pop_menu_icons'
  const padded = (text) => new Uint8Array([0xff, 0xfe, ...strToU8(text), 0])
  const files = {
    'light/res/default.css': strToU8(css),
    'light/port/gen.ini': padded(gen),
    'light/res/ordinary.til': padded(tile),
    [`${brokenPath}.til`]: padded('[GLOBAL]\nTILE_NUM=1[IMG1]SOURCE_RECT=0,0,1,1'),
    [`${brokenPath}.png`]: new Uint8Array([1]),
    [`${validPath}.til`]: padded(tile),
    [`${validPath}.png`]: new Uint8Array([2]),
  }
  const output = unzipSync(await completeBdsBytes(zipSync(files), () => assert.fail('无需合图')))
  assert.equal(strFromU8(output['light/res/default.css']), css.slice(1))
  assert.equal(strFromU8(output['light/port/gen.ini']), '[INPUT]\n[CAND]\n[MORE]\n' + gen)
  assert.equal(strFromU8(output['light/res/ordinary.til']), tile)
  assert.equal(strFromU8(output[`${validPath}.til`]), tile)
  assert.deepEqual(output[`${validPath}.png`], files[`${validPath}.png`])
  assert.equal(output[`${brokenPath}.til`], undefined)
  assert.equal(output[`${brokenPath}.png`], undefined)
})

test('布局缺的 INPUT/CAND/MORE 空段补在开头', () => {
  assert.equal(withInheritedSections('[CAND]\n[PANEL]\nKEY_NUM=0\n'), '[INPUT]\n[MORE]\n[CAND]\n[PANEL]\nKEY_NUM=0\n')
})

test('gen.ini 的 MORE 补上符号面板需要的字段，已有的不动', () => {
  const gen = IniDocument.parse(withMoreDefaults('[PANEL]\nSIZE=1,1\n', '9'))
  assert.deepEqual([gen.get('MORE', 'SYM_LAYOUT'), gen.get('MORE', 'GRID'), gen.get('MORE', 'FORE_STYLE')], ['symbol', '4,4', '9'])
  assert.equal(IniDocument.parse(withMoreDefaults('[MORE]\nFORE_STYLE=5\n', '9')).get('MORE', 'FORE_STYLE'), '5')
})

test('用拼音九键生成符号面板：列表、底行、删除键照搬，符号键改成返回', () => {
  const symbol = IniDocument.parse(symbolLayoutFrom(IniDocument.parse(py9)))
  assert.equal(symbol.get('PANEL', 'SIZE'), '1080,642')
  assert.equal(symbol.get('PANEL', 'KEY_NUM'), '4')
  assert.equal(symbol.get('LIST', 'NAMES'), undefined)
  assert.equal(symbol.get('LIST', 'FORE_STYLE'), '9')
  assert.deepEqual([symbol.get('KEY1', 'CENTER'), symbol.get('KEY1', 'VIEW_RECT')], ['F55', '189,5,702,480'])
  assert.deepEqual([2, 3, 4].map((n) => symbol.get(`KEY${n}`, 'CENTER')), ['F4', 'F38', 'F36'])
  assert.ok(['INPUT', 'CAND', 'MORE'].every((section) => symbol.sections().includes(section)))
})

test('BDS 导出省略零边距的默认九宫格，保留固定边和自定义缩放', async () => {
  const tiles = [
    '[GLOBAL]', 'TILE_NUM=4',
    '[IMG1]', 'SOURCE_RECT=10,20,30,40', 'INNER_RECT=10, 20, 30, 40', 'SCALE=1,1,1,1,1',
    '[IMG2]', 'SOURCE_RECT=10,20,30,40', 'INNER_RECT=10,20,30,40',
    '[IMG3]', 'SOURCE_RECT=10,20,30,40', 'INNER_RECT=11,20,29,40', 'SCALE=1,1,1,1,1',
    '[IMG4]', 'SOURCE_RECT=10,20,30,40', 'INNER_RECT=10,20,30,40', 'SCALE=1,0,1,0,1',
  ].join('\r\n')
  const paths = ['light/res/keys.til', 'dark/port/res/keys.til']
  const files = Object.fromEntries(paths.map(path => [path, strToU8(tiles)]))
  const exported = unzipSync(await completeBdsBytes(zipSync(files), () => assert.fail('只调整切片配置')))
  for (const path of paths) {
    const document = IniDocument.parse(strFromU8(exported[path]))
    assert.equal(document.get('GLOBAL', 'TILE_NUM'), '4')
    for (const section of ['IMG1', 'IMG2']) {
      assert.equal(document.get(section, 'SOURCE_RECT'), '10,20,30,40')
      assert.equal(document.get(section, 'INNER_RECT'), undefined)
      assert.equal(document.get(section, 'SCALE'), undefined)
    }
    assert.equal(document.get('IMG3', 'INNER_RECT'), '11,20,29,40')
    assert.equal(document.get('IMG3', 'SCALE'), '1,1,1,1,1')
    assert.equal(document.get('IMG4', 'INNER_RECT'), '10,20,30,40')
    assert.equal(document.get('IMG4', 'SCALE'), '1,0,1,0,1')
  }
})

test('整包修复：CRLF Info、补 symbol.ini，图片超过上限时合成图集并改写引用', async () => {
  const png = encodePng({ width: 4, height: 2, data: new Uint8Array(32).fill(0x80) })
  const files = {
    'Info.txt': strToU8('Name=t\nSupportPlatform=A\n'),
    'light/port/gen.ini': strToU8('[PANEL]\nSIZE=1080,642\n'),
    'light/port/py_9.ini': strToU8(py9),
    'light/port/logo.ini': strToU8('[GLOBAL]\nICON_NUM=0\n'),
    'light/res/default.css': strToU8('[STYLE1]\nNM_IMG=img0,1\n[STYLE2]\nNM_IMG=img129,1\n[GLOBAL]\nSTYLE_NUM=2\n'),
  }
  for (let i = 0; i < MAX_IMAGE_FILES + 2; i++) {
    files[`light/res/img${i}.png`] = png
    files[`light/res/img${i}.til`] = strToU8('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,4,2\nINNER_RECT=1,0,2,2\n')
  }
  const composed = []
  const out = unzipSync(await completeBdsBytes(zipSync(files), async (width, height, parts) => {
    composed.push({ width, height, parts: parts.length })
    return encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(0x80) })
  }))
  const text = (path) => strFromU8(out[path])
  assert.equal(text('Info.txt'), 'Name=t\r\nSupportPlatform=A\r\nSupportDarkMode=1\r\n')
  assert.ok(out['light/port/symbol.ini'])
  assert.ok(text('light/port/py_9.ini').startsWith('[INPUT]\n[CAND]\n[MORE]\n'))
  assert.ok(!text('light/port/logo.ini').includes('[CAND]'))
  const images = Object.keys(out).filter((path) => /^light\/res\/[^/]+\.png$/.test(path))
  assert.ok(images.length <= MAX_IMAGE_FILES)
  const kept = images.filter((path) => !path.includes('keyskin_atlas'))
  assert.ok(kept.length > 0, 'only the surplus images are packed; original PNGs retain their encoding')
  assert.equal(composed.reduce((sum, { parts }) => sum + parts, 0) + kept.length, MAX_IMAGE_FILES + 2)
  for (const path of kept) assert.deepEqual(out[path], files[path])
  const css = IniDocument.parse(text('light/res/default.css'))
  assert.equal(css.sections()[0], 'GLOBAL')
  const [image, tile] = css.get('STYLE2', 'NM_IMG').split(',')
  const til = IniDocument.parse(text(`light/res/${image}.til`))
  const [x] = til.get(`IMG${tile}`, 'SOURCE_RECT').split(',').map(Number)
  assert.equal(til.get(`IMG${tile}`, 'INNER_RECT'), `${x + 1},${til.get(`IMG${tile}`, 'SOURCE_RECT').split(',')[1]},2,2`)
})

test('部分合图为字体图片预留数量，并保留已有图集，避免再次导出覆盖资源', async () => {
  const png = encodePng({ width: 4, height: 2, data: new Uint8Array(32).fill(0x80) })
  const oldAtlas = encodePng({ width: 64, height: 64, data: Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => (Math.imul(i, 65537) >>> 8) & 255) })
  const tile = strToU8('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,4,2\n')
  const files = {
    'light/res/default.css': strToU8('[STYLE1]\nNM_IMG=keyskin_atlas1,1\n[STYLE2]\nNM_IMG=keyskin_font,1\n'),
    'light/res/keyskin_atlas1.png': oldAtlas,
    'light/res/keyskin_atlas1.til': tile,
    'light/res/keyskin_font.png': png,
    'light/res/keyskin_font.til': tile,
  }
  for (let i = 0; i < MAX_IMAGE_FILES; i++) {
    files[`light/res/img${i}.png`] = png
    files[`light/res/img${i}.til`] = tile
  }
  const out = unzipSync(await completeBdsBytes(zipSync(files), async (width, height) =>
    encodePng({ width, height, data: new Uint8Array(width * height * 4) })))
  assert.ok(Object.keys(out).filter(path => /^light\/res\/[^/]+\.png$/.test(path)).length <= MAX_IMAGE_FILES)
  for (const path of ['light/res/keyskin_atlas1.png', 'light/res/keyskin_atlas1.til', 'light/res/keyskin_font.png', 'light/res/keyskin_font.til']) assert.deepEqual(out[path], files[path])
  assert.ok(out['light/res/keyskin_atlas2.png'])
  assert.equal(IniDocument.parse(strFromU8(out['light/res/default.css'])).get('STYLE1', 'NM_IMG'), 'keyskin_atlas1,1')
})

test('图集改写按整个引用匹配：数字开头的图片名（BDA 资源 ID）也跟着改', async () => {
  const png = encodePng({ width: 4, height: 2, data: new Uint8Array(32).fill(0x80) })
  const til = strToU8('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,4,2\n')
  const files = {
    'Info.txt': strToU8('Name=t\r\n'),
    'light/res/default.css': strToU8('[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nNM_IMG=3btn,1\n'),
    'light/port/res/default.css': strToU8('[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nNM_IMG=10023,1\nHL_IMG=btn,1\n'),
  }
  for (const name of ['10023', '3btn', 'btn', ...Array.from({ length: MAX_IMAGE_FILES }, (_, i) => `img${i}`)]) {
    files[`light/res/${name}.png`] = name === 'btn' ? encodePng({ width: 4, height: 2, data: new Uint8Array(32).fill(0x40) }) : png
    files[`light/res/${name}.til`] = til
  }
  const out = unzipSync(await completeBdsBytes(zipSync(files), async (width, height) =>
    encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(0x80) })))
  const resolves = (path, key) => {
    const [name, slice] = IniDocument.parse(strFromU8(out[path])).get('STYLE1', key).split(',')
    return Boolean(out[`light/res/${name}.png`]) && IniDocument.parse(strFromU8(out[`light/res/${name}.til`])).sections().includes(`IMG${slice}`)
  }
  assert.ok(resolves('light/port/res/default.css', 'NM_IMG'), 'a numeric image name follows its image into the atlas')
  assert.ok(resolves('light/res/default.css', 'NM_IMG'))
  assert.ok(resolves('light/port/res/default.css', 'HL_IMG'))
  const style = (path, key) => IniDocument.parse(strFromU8(out[path])).get('STYLE1', key)
  assert.notEqual(style('light/res/default.css', 'NM_IMG'), style('light/port/res/default.css', 'HL_IMG'), '3btn is not mistaken for btn')
})

test('BDS 导出将前景偏移写入各外观、方向的原生位置表，保留其他槽位和文字样式', async () => {
  const files = {
    'Info.txt': strToU8('Name=t\n'),
    'light/port/gen.ini': strToU8('[PANEL]\nOFFSET_NUM=3\n[OFFSET1]\nPOS=-50,0\n[OFFSET2]\nR_POS=20,0\n'),
    'light/port/py_26.ini': strToU8('[KEY13]\nFORE_STYLE=148,149,148\nPOS_TYPE=0,2,0\nFORE_OFFSET=-50,0;;13,5\n'),
    'light/port/hint1.pop': strToU8('[TIP1]\nFORE_OFFSET=13,5\n'),
    'dark/land/py_26.ini': strToU8('[KEY13]\nFORE_STYLE=148,149\nFORE_OFFSET=-50,0\n'),
    'light/res/default.css': strToU8('[GLOBAL]\nSTYLE_NUM=2\n[STYLE148]\nSHOW=11\n[STYLE149]\nSHOW=/12\n'),
  }
  const out = unzipSync(await completeBdsBytes(zipSync(files), () => assert.fail('文字偏移不需要生成图片')))
  const ini = (path) => IniDocument.parse(strFromU8(out[path]))
  const layout = ini('light/port/py_26.ini'), gen = ini('light/port/gen.ini')
  assert.equal(layout.get('KEY13', 'FORE_STYLE'), '148,149,148')
  assert.equal(layout.get('KEY13', 'POS_TYPE'), '1,2,3')
  assert.equal(layout.get('KEY13', 'FORE_OFFSET'), undefined)
  assert.equal(gen.get('PANEL', 'OFFSET_NUM'), '3')
  assert.deepEqual([gen.get('OFFSET1', 'POS'), gen.get('OFFSET2', 'R_POS'), gen.get('OFFSET3', 'POS')], ['-50,0', '20,0', '13,5'])
  assert.equal(ini('light/port/hint1.pop').get('TIP1', 'POS_TYPE'), '3')
  assert.equal(ini('dark/land/py_26.ini').get('KEY13', 'POS_TYPE'), '1,0')
  const dark = ini('dark/land/gen.ini')
  assert.equal(dark.get('PANEL', 'OFFSET_NUM'), '1')
  assert.equal(dark.get('OFFSET1', 'POS'), '-50,0')
  assert.equal(ini('light/res/default.css').get('STYLE148', 'SHOW'), '11')
})

test('BDS 合图忽略非法 PNG，且大小写不敏感地重写 .pop 中的图片引用', async () => {
  const smallPng = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(0xff) })
  const bigData = new Uint8Array(16 * 16 * 4)
  for (let i = 0; i < bigData.length; i++) bigData[i] = (i * 37) & 255
  const bigPng = encodePng({ width: 16, height: 16, data: bigData })
  const til = strToU8('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,2,2\n')
  const files = {
    'Info.txt': strToU8('Name=t\n'),
    'light/res/default.css': strToU8('[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nNM_IMG=MyBtn,1\n'),
    'light/port/hint.pop': strToU8('[ICON1]\nNM_IMG=MYBTN,1\n'),
    'light/res/corrupt.png': strToU8('NOT_A_PNG_WITH_AT_LEAST_24_BYTES_LONG'),
    'light/res/corrupt.til': til,
    'light/res/mybtn.png': smallPng,
    'light/res/mybtn.til': til,
  }
  for (let i = 0; i < MAX_IMAGE_FILES; i++) {
    files[`light/res/p${i}.png`] = bigPng
    files[`light/res/p${i}.til`] = til
  }
  const out = unzipSync(await completeBdsBytes(zipSync(files), async (width, height) =>
    encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(0x80) })))
  assert.ok(out['light/res/corrupt.png'], 'non-PNG file is skipped instead of crashing compose')
  const popRef = IniDocument.parse(strFromU8(out['light/port/hint.pop'])).get('ICON1', 'NM_IMG')
  const cssRef = IniDocument.parse(strFromU8(out['light/res/default.css'])).get('STYLE1', 'NM_IMG')
  assert.equal(popRef, cssRef)
  assert.match(popRef, /^keyskin_atlas\d+,\d+$/)
})

test('BDS 导出截断 Info.txt 超长行（避免 SkinSysIO.readInfo 溢出）并激活安卓工具栏图集', async () => {
  const png = encodePng({ width: 72, height: 72, data: new Uint8Array(72 * 72 * 4).fill(0xff) })
  const longDesc = 'Description=' + '可爱草莓少女心双主题动效皮肤测试说明'.repeat(6)
  assert.ok(strToU8(longDesc).byteLength > 128)
  const files = {
    'Info.txt': strToU8(`Name=草莓测试\n${longDesc}\nSupportPlatform=A\n`),
    'light/port/gen.ini': strToU8('[PANEL]\nSIZE=1080,585\n'),
    'light/port/cand1.cnd': strToU8('[CAND]\nBACK_STYLE=117\nFORE_STYLE=160\n'),
    'light/port/res/default.css': strToU8('[GLOBAL]\nSTYLE_NUM=160\n[STYLE117]\nNM_COLOR=FFF0F6\nHL_COLOR=FFF0F6\n[STYLE160]\nNM_COLOR=70324D\n'),
    'light/res/logo/pop_menu_icons.png': png,
    'light/res/logo/pop_menu_icons.til': strToU8('[GLOBAL]\nTILE_NUM=67\n[IMG25]\nSOURCE_RECT=0,0,72,72\n[IMG67]\nSOURCE_RECT=0,0,72,72\n'),
  }
  const out = unzipSync(await completeBdsBytes(zipSync(files), () => assert.fail('无需合图')))
  const infoLines = strFromU8(out['Info.txt']).split('\r\n')
  for (const line of infoLines) {
    assert.ok(strToU8(line).byteLength <= 127, `Info.txt line exceeds 127 bytes: ${line}`)
  }
  const menuTil = IniDocument.parse(strFromU8(out['light/res/logo/pop_menu_icons.til']))
  assert.equal(menuTil.get('GLOBAL', 'TILE_NUM'), '68')
  assert.equal(menuTil.get('GLOBAL', 'USE_ALPHA'), '1')
  const gen = IniDocument.parse(strFromU8(out['light/port/gen.ini']))
  assert.equal(gen.get('LOGO', 'LAYOUT_NAME'), 'logo')
  const logo = IniDocument.parse(strFromU8(out['light/port/logo.ini']))
  assert.equal(logo.get('GLOBAL', 'VERSION'), '1')
  assert.equal(logo.get('PANEL', 'BACK_STYLE'), '117')
  assert.equal(logo.get('ICON1', 'FORE_STYLE'), '160')
})
