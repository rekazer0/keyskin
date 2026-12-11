import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"
import { SkinArchive } from "../src/skin.ts"
import { buildSxiZip } from "../src/palm/palm-export.ts"
import { convertSxiToBaidu, convertSxiToBda, sxiToBaiduArchive } from "../src/palm/sxi-to-baidu.ts"
import { resolveCandidateRect } from "../src/candidate-style.ts"
import { previewItems } from "../src/preview-items.ts"
import { IniDocument } from "../src/ini.ts"
import { PalmBoard } from '../src/palm/palm-board.ts'
import { parseXmlPlist } from "../src/palm/palm-plist.ts"
import { bdsFixture } from "./helpers/baidu-fixture.mjs"
import { nativeToolbarFixture } from "./helpers/native-toolbar-fixture.mjs"
import { decodeBdaAnimation } from "../src/bda-decode.ts"
import { decodePng } from "../src/ssf/ssf-png.ts"

function sxi() {
  return SkinArchive.open(buildSxiZip(SkinArchive.open(bdsFixture())).bytes, "sxi")
}

test('SXI → BDI fills missing edge sizes without replacing authored sizes or editing the SXI', async () => {
  const archive = SkinArchive.open(buildSxiZip(nativeToolbarFixture()).bytes, 'sxi')
  const skin = JSON.parse(archive.getText('skin.json'))
  for (const look of [skin.default, skin.night]) {
    for (const orientation of ['port', 'land']) {
      const icons = look[`${orientation}_layout`].c.cand1.icon_list
      icons.find(icon => icon.k === 'logoMenu').f_size = [24, 25]
      icons.push({ ...icons.find(icon => icon.k === 'hideBoard'), k: 'moreCandidates', keep: 2 })
    }
  }
  archive.setText('skin.json', JSON.stringify(skin))
  const before = archive.getText('skin.json')
  const bdi = SkinArchive.open((await convertSxiToBaidu(archive, 'bdi')).bytes, 'bdi')
  for (const theme of ['light', 'dark']) for (const orientation of ['port', 'land']) {
    const cand = IniDocument.parse(bdi.getText(`${theme}/skin/${orientation}/cand1.cnd`))
    for (const [action, model] of [['F31', 'logoMenu'], ['F8', 'hideBoard'], ['F9', 'moreCandidates']]) {
      const original = skin[theme === 'light' ? 'default' : 'night'][`${orientation}_layout`].c.cand1.icon_list.find(icon => icon.k === model)
      const section = cand.sections().find(section => cand.get(section, 'KEY') === action)
      assert.equal(cand.get(section, 'FIX_SIZE'), original.f_size?.join(',') ?? (orientation === 'port' ? '43,35' : '20,16'))
      assert.equal(cand.get(section, 'SIZE'), original.s.join(','))
      assert.equal(cand.get(section, 'POS'), original.p.join(','))
    }
  }
  assert.equal(archive.getText('skin.json'), before)
})

test("an .sxi conversion nests the theme under skin/ and fills the global board models", () => {
  const archive = sxi()
  assert.ok(archive.names().includes("light/skin/res/btn.png"), "Baidu theme artwork lands under light/skin")
  assert.ok(!archive.names().some((path) => path.startsWith("light/res/")), "no flat light/res entries")
  const skin = JSON.parse(archive.getText("skin.json")).default
  assert.ok(skin.r_info.every((path) => path.startsWith("light/skin/")), "skin.json points at the nested files")
  // Palm falls back to the default skin when the global board misses what Baidu keeps in gen.ini.
  assert.ok(skin.port_layout.b.defaultGlobal.list, "global board carries the list-cell model")
  assert.equal(skin.port_layout.b.full26Pinyin.cand.file, "cand1", "per-board bars inherit the global models")
})

test("an .sxi becomes a BDS package with the same layouts, styles and resources", async () => {
  const archive = sxi()
  const converted = sxiToBaiduArchive(archive)
  assert.equal(converted.format, "bds")
  for (const path of ["light/skin/port/py_26.ini", "light/skin/port/gen.ini", "light/skin/port/cand1.cnd", "light/skin/res/default.css", "light/skin/res/list_cell.png", "light/skin/res/list_cell.til"]) {
    assert.ok(converted.names().includes(path), path)
  }
  const keyboard = IniDocument.parse(converted.getText("light/skin/port/py_26.ini"))
  assert.equal(keyboard.get("PANEL", "KEY_NUM"), "2")
  assert.equal(keyboard.get("PANEL", "TIP_NUM"), "1")
  const gen = IniDocument.parse(converted.getText("light/skin/port/gen.ini"))
  assert.equal(gen.get("MORE", "SYM_LAYOUT"), "symbol")
  // The list cell background the source BDS designed keeps its style, tile map and image.
  assert.equal(gen.get("LIST", "CELL_STYLE"), "120")
  const styles = IniDocument.parse(converted.getText("light/skin/res/default.css"))
  assert.equal(styles.get("STYLE120", "NM_IMG"), "list_cell,1")
  assert.equal(styles.get("STYLE120", "HL_IMG"), "list_cell,0")

  const bytes = await converted.platformBytesAsync("bds")
  const reopened = SkinArchive.open(bytes, "bds")
  assert.equal(reopened.getText("Info.txt").includes("SupportPlatform=A"), true)
  assert.equal(reopened.getText("Info.txt").includes("Name=测试皮肤"), true)
})

test("an .sxi exports to BDI as an iOS package", async () => {
  const { bytes, warnings } = await convertSxiToBaidu(sxi(), "bdi")
  assert.deepEqual(warnings, [])
  const reopened = SkinArchive.open(bytes, "bdi")
  assert.equal(reopened.format, "bdi")
  assert.equal(reopened.getText("Info.txt").includes("SupportPlatform=I"), true)
  assert.ok(reopened.names().includes("light/skin/port/py_26.ini"))
})

test("an .sxi exports to BDA on the official template", async () => {
  const template = SkinArchive.open(new Uint8Array(readFileSync(new URL("../public/default-template.bda", import.meta.url))), "bda")
  const { bytes, warnings } = await convertSxiToBda(sxi(), template)
  assert.deepEqual(warnings, [])
  const reopened = SkinArchive.open(bytes, "bda")
  assert.equal(reopened.format, "bda")
  assert.ok(reopened.names().some((path) => /appearanceConfig$/.test(path)))
  const motion = decodeBdaAnimation(reopened.getBytes("light/skin/port/animationConfig"))
  const rotate = motion.effects.get("rotate:legacy_1")
  assert.equal(rotate.duration, 200)
  assert.deepEqual(rotate.from[0], [0, 0])
  assert.deepEqual(rotate.to[0], [1, 1])
  assert.deepEqual(motion.targets, [], "unbound source animations stay unbound")
})

test("an .sxi keeps the toolbar plist and menu atlas the export folds into skin.json", () => {
  const files = unzipSync(bdsFixture())
  const toolbar = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><dict><key>Position</key><string>toolbar</string><key>Name</key><string>23</string><key>Titles</key><dict><key>Normal</key><dict><key>Normal</key><string>语音&amp;输入</string><key>Selected</key><string>语音</string></dict></dict><key>Images</key><dict><key>Normal</key><dict><key>Normal</key><string>lg/yuyin</string></dict><key>Theme</key><dict><key>Normal</key><string>lg/yuyin</string></dict></dict></dict></array></plist>`
  files["light/res/logo/com.baidu.inputmethod.toolbarMenuItems.plist"] = strToU8(toolbar)
  files["light/res/logo/lg/yuyin_iphone@3x.png"] = files["light/res/btn.png"]
  files["light/res/logo/pop_menu_icons.til"] = strToU8("[IMG26]\nSOURCE_RECT=0,0,2,2\n")
  files["light/res/logo/pop_menu_icons.png"] = files["light/res/btn.png"]
  const archive = SkinArchive.open(buildSxiZip(SkinArchive.open(zipSync(files))).bytes, "sxi")
  const plistPath = "light/skin/res/logo/com.baidu.inputmethod.toolbarMenuItems.plist"
  // The .sxi keeps them in skin.json only; the Baidu export writes them out as files again.
  const skin = JSON.parse(archive.getText("skin.json")).default
  assert.equal(skin.menu.length, 1, 'an authored menu is not supplemented with a different atlas-derived menu')
  assert.equal(skin.menu.flat().find((item) => item.Position === "toolbar").Titles.Normal.Normal, "语音&输入")
  assert.deepEqual(skin.a_m.find((tile) => tile.id === "IMG26").rect1, [[0, 0], [2, 2]])
  assert.equal(archive.getBytes(plistPath), undefined)
  const baidu = sxiToBaiduArchive(archive)
  const [item] = parseXmlPlist(baidu.getBytes(plistPath))
  assert.equal(item.Position, "toolbar")
  assert.equal(item.Titles.Normal.Normal, "语音&输入")
  assert.equal(item.Images.Normal.Normal, "lg/yuyin")
  const tiles = IniDocument.parse(baidu.getText("light/skin/res/logo/pop_menu_icons.til"))
  assert.equal(tiles.get("IMG26", "SOURCE_RECT"), "0,0,2,2")
  assert.equal(tiles.get("GLOBAL", "TILE_NUM"), "27", "Android counts up to the highest sparse tile index")
})

test("an .sxi → BDS conversion adds the Android toolbar atlas an iOS package lacks", async () => {
  const sxi = SkinArchive.open(buildSxiZip(nativeToolbarFixture()).bytes, "sxi")
  const { bytes, warnings } = await convertSxiToBaidu(sxi, "bds")
  const files = unzipSync(bytes)
  for (const theme of ["light", "dark"]) {
    const png = `res/logo/pop_menu_icons.png`
    const til = `res/logo/pop_menu_icons.til`
    assert.ok(files[`${theme}/${png}`], `${theme}: Android function atlas`)
    assert.ok(files[`${theme}/${til}`], `${theme}: Android function tile map`)
    const menu = IniDocument.parse(strFromU8(files[`${theme}/${til}`]))
    // The fixture's toolbar plist names function 17 (键盘类型); the export fits its artwork to the 68px bar.
    assert.equal(menu.get("GLOBAL", "TILE_NUM"), "28")
    assert.equal(menu.get("IMG27", "SOURCE_RECT"), "0,0,68,68")
    const atlas = decodePng(files[`${theme}/${png}`])
    assert.deepEqual([atlas.width, atlas.height], [68, 68])
  }
  assert.ok(warnings.some((warning) => warning.includes("pop_menu_icons")))
  // The iOS target keeps the plists and 1.0 artwork only; no Android atlas is invented for it.
  const ios = await convertSxiToBaidu(sxi, "bdi")
  assert.ok(!Object.keys(unzipSync(ios.bytes)).some((path) => path.endsWith("res/logo/pop_menu_icons.png") || path.endsWith("res/logo/pop_menu_icons.til")))
})


test('BDS → SXI → BDS keeps board overrides and inherits the candidate pinyin background', async () => {
  const source = SkinArchive.open(bdsFixture())
  const root = 'light/skin/port/'
  source.setText(`${root}gen.ini`, `${source.getText(`${root}gen.ini`)}\n[INPUT]\nBACK_STYLE=3\nFORE_STYLE=4\n`)
  source.setText(`${root}cand1.cnd`, `${source.getText(`${root}cand1.cnd`)}\n[INPUT]\nBACK_STYLE=2\n`)
  source.setText(`${root}py_26.ini`, `${source.getText(`${root}py_26.ini`)}\n[INPUT]\nSIZE=70,40\n`)
  source.setText(`${root}py_9.ini`, '[PANEL]\nSIZE=480,440\n[INPUT]\nBACK_STYLE=1\n')
  const palm = SkinArchive.open(buildSxiZip(source).bytes, 'sxi')
  const skin = JSON.parse(palm.getText('skin.json'))
  const boards = skin.default.port_layout.b
  assert.equal(boards.full26Pinyin.input.b.base_b, 2)
  assert.deepEqual(boards.full26Pinyin.input.size, [70, 40])
  assert.equal(new PalmBoard(skin, 'default', 'port', 'full26Pinyin').candidateTextStyles.input, 4)
  delete boards.full26Pinyin.input.b.base_f
  assert.equal(new PalmBoard(skin, 'default', 'port', 'full26Pinyin').candidateTextStyles.input, 4, 'native Palm previews also inherit the font')
  const restored = SkinArchive.open((await convertSxiToBaidu(palm, 'bds')).bytes)
  for (const [name, id] of [['py_26', '2'], ['py_9', '1'], ['gen', '3']]) {
    assert.equal(IniDocument.parse(restored.getText(`${root}${name}.ini`)).get('INPUT', 'BACK_STYLE'), id)
  }
})


test('SXI → BDS preserves visible toolbar centres and materialises fixed icon artwork at Palm size', async () => {
  const source = nativeToolbarFixture('bds')
  for (const theme of ['light', 'dark']) for (const orientation of ['port', 'land']) {
    const root = `${theme}/skin/${orientation}/`
    source.setText(`${root}gen.ini`, source.getText(`${root}gen.ini`).replace('1125,124', '1125,153')
      .replace('LAYOUT_NAME=cand1', 'LAYOUT_NAME=cand1\nPADDING=0,29,0,0'))
    source.setText(`${root}cand1.cnd`, [
      '[CAND]', 'CELL_W=62', 'BACK_STYLE=1',
      '[ICON1]', 'KEY=F31', 'ANCHOR_TYPE=4', 'POS=30,-65', 'SIZE=130,130', 'FIX_SIZE=30,30', 'FORE_STYLE=2',
      '[ICON2]', 'KEY=F14', 'ANCHOR_TYPE=5', 'POS=-390,-29', 'SIZE=780,58',
      '[ICON3]', 'KEY=F8', 'ANCHOR_TYPE=6', 'POS=-160,-65', 'SIZE=130,130', 'FIX_SIZE=30,30', 'FORE_STYLE=2',
      '[ICON4]', 'KEY=F9', 'ANCHOR_TYPE=6', 'POS=-160,-65', 'SIZE=130,130', 'FIX_SIZE=30,30', 'FORE_STYLE=2', 'PERSIST=2',
      '[ICON5]', 'KEY=F14', 'ANCHOR_TYPE=5', 'POS=-1500,-30', 'SIZE=700,60',
    ].join('\n'))
  }
  const palm = SkinArchive.open(buildSxiZip(source).bytes, 'sxi')
  const skin = JSON.parse(palm.getText('skin.json'))
  const { bytes } = await convertSxiToBaidu(palm, 'bds')
  const bds = SkinArchive.open(bytes, 'bds')
  for (const [theme, model] of [['light', 'default'], ['dark', 'night']]) for (const orientation of ['port', 'land']) {
    const prefix = `${theme}/skin/`
    const parse = (file) => IniDocument.parse(bds.getText(`${prefix}${file}`))
    const gen = parse(`${orientation}/gen.ini`)
    const cand = parse(`${orientation}/cand1.cnd`)
    const board = new PalmBoard(skin, model, orientation, 'defaultGlobal')
    const { width, height } = resolveCandidateRect(cand, gen)
    assert.deepEqual({ width, height }, board.candidateSize, 'exclude the input-code row, without re-scaling Palm geometry')
    assert.equal(cand.get('CAND', 'ICON_NUM'), '5')
    assert.equal(parse(`${orientation}/logo.ini`).get('GLOBAL', 'VERSION'), '1')
    const css = parse('res/default.css')
    const icons = previewItems(cand, width, height).filter(({ section }) => section.startsWith('ICON'))
    for (const [index, { section, center, rect }] of icons.entries()) {
      const palmIcon = board.icons()[index]
      if (center === 'F14') {
        assert.deepEqual(rect, palmIcon.rect, 'do not re-scale F14 or move the deliberately hidden F14')
        continue
      }
      assert.equal(cand.get(section, 'FIX_SIZE'), undefined)
      assert.equal(rect.x + rect.width / 2, palmIcon.rect.x + palmIcon.rect.width / 2)
      assert.equal(rect.y + rect.height / 2, palmIcon.rect.y + palmIcon.rect.height / 2)
      assert.deepEqual([rect.width, rect.height], palmIcon.fixed)
      for (const field of ['NM_IMG', 'HL_IMG']) {
        const [name] = css.get(`STYLE${cand.get(section, 'FORE_STYLE')}`, field).split(',')
        const image = decodePng(bds.getBytes(`${prefix}res/${name}.png`))
        assert.ok(image.width <= rect.width && image.height <= rect.height)
      }
      if (center === 'F9') assert.equal(cand.get(section, 'PERSIST'), '2')
    }
  }
})

test('SXI → Baidu keeps a direction image that uses the shared slice coordinates', async () => {
  const palm = sxi()
  const local = 'light/skin/port/res/btn'
  const shared = 'light/skin/res/btn'
  const image = palm.getBytes(`${shared}.png`).slice()
  palm.setBytes(`${local}.png`, image)
  for (const format of ['bds', 'bdi']) {
    const { bytes } = await convertSxiToBaidu(palm, format)
    const target = SkinArchive.open(bytes, format)
    assert.deepEqual(target.getBytes(`${local}.png`), image)
    assert.equal(target.getText(`${local}.til`), target.getText(`${shared}.til`))
  }
  assert.equal(palm.getBytes(`${local}.til`), undefined, 'conversion does not modify the SXI')
})

test('SXI → Baidu XML-escapes plist keys and encodes numbers/booleans properly', async () => {
  const palm = sxi()
  const skin = JSON.parse(palm.getText('skin.json'))
  skin.default.menu = [[{
    Position: 'toolbar',
    'A&B<Key>': 'val&<1>',
    Enabled: true,
    Disabled: false,
    Order: 7,
    Ratio: 1.5,
  }]]
  palm.setText('skin.json', JSON.stringify(skin))
  const { bytes } = await convertSxiToBaidu(palm, 'bdi')
  const plist = SkinArchive.open(bytes, 'bdi').getText('light/skin/res/logo/com.baidu.inputmethod.toolbarMenuItems.plist')
  assert.ok(plist.includes('<key>A&amp;B&lt;Key&gt;</key><string>val&amp;&lt;1&gt;</string>'))
  assert.ok(plist.includes('<key>Enabled</key><true/>'))
  assert.ok(plist.includes('<key>Disabled</key><false/>'))
  assert.ok(plist.includes('<key>Order</key><integer>7</integer>'))
  assert.ok(plist.includes('<key>Ratio</key><real>1.5</real>'))
})
