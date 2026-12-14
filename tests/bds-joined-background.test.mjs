import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IniDocument } from '../src/ini.ts'
import { SkinArchive } from '../src/skin.ts'
import { buildSxiZip } from '../src/palm/palm-export.ts'
import { convertSxiToBaidu } from '../src/palm/sxi-to-baidu.ts'
import { cropImage, decodePng, encodePng } from '../src/ssf/ssf-png.ts'
import { completeBdsBytes } from './helpers/bds-export.mjs'
import { nativeToolbarFixture } from './helpers/native-toolbar-fixture.mjs'

const css = '[STYLE1]\nNM_IMG=joined,2\n[STYLE5]\nNM_IMG=joined,3\n[STYLE6]\nNM_IMG=joined,4\nINFO=Full background\n[STYLE7]\nNM_IMG=edge,1\n'
const tiles = '[GLOBAL]\nTILE_NUM=4\n[IMG1]\nSOURCE_RECT=0,0,1125,1\n[IMG2]\nSOURCE_RECT=0,1,1125,2\n[IMG3]\nSOURCE_RECT=0,3,1125,5\n[IMG4]\nSOURCE_RECT=0,0,1125,8\n'

for (const sourceFormat of ['bdi', 'sxi']) test(`${sourceFormat.toUpperCase()} export joins authored Android background bands in both themes and orientations`, async () => {
  const source = nativeToolbarFixture(sourceFormat === 'bdi' ? 'bdi' : 'bds')
  const width = 1125
  const rgba = Uint8Array.from({ length: width * 8 * 4 }, (_, at) => at % 4 === 3 ? 255 : Math.floor(at / (width * 4)))
  for (const theme of ['light', 'dark']) {
    const root = `${theme}/skin/`
    source.setText(`${root}res/default.css`, source.getText(`${root}res/default.css`).replace(/\[STYLE1\][^[]*/, '') + css)
    source.setBytes(`${root}res/joined.png`, encodePng({ width, height: 8, data: rgba }))
    source.setText(`${root}res/joined.til`, tiles)
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      source.setText(`${dir}gen.ini`, source.getText(`${dir}gen.ini`).replace('[PANEL]', '[PANEL]\nBACK_STYLE=5'))
      source.setText(`${dir}py_26.ini`, '[PANEL]\nBACK_STYLE=6\nSIZE=1125,592\n')
      source.setText(`${dir}en_26.ini`, '[PANEL]\nBACK_STYLE=7\nSIZE=1125,592\n')
    }
  }
  const input = sourceFormat === 'sxi' ? SkinArchive.open(buildSxiZip(source).bytes, 'sxi') : source
  const before = input.toBytes()
  const bytes = sourceFormat === 'sxi' ? (await convertSxiToBaidu(input, 'bds')).bytes : await input.toBytesAsync('bds')
  const exported = await completeBdsBytes(bytes, () => assert.fail('no atlas consolidation needed'))
  const target = SkinArchive.open(exported, 'bds')
  for (const theme of ['light', 'dark']) {
    const root = `${theme}/skin/`
    const styles = IniDocument.parse(target.getText(`${root}res/default.css`))
    const png = decodePng(target.getBytes(`${root}res/joined.png`))
    assert.deepEqual(png.data, rgba)
    if (sourceFormat === 'bdi') assert.equal(target.getText(`${root}res/joined.til`), tiles)
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      const panel = IniDocument.parse(target.getText(`${dir}py_26.ini`))
      const style = `STYLE${panel.get('PANEL', 'BACK_STYLE')}`
      assert.equal(styles.get(style, 'NM_IMG'), 'keyskin_joined_band3,1')
      const band = decodePng(target.getBytes(`${root}res/keyskin_joined_band3.png`))
      assert.deepEqual([band.width, band.height], [width, 6])
      assert.deepEqual(cropImage(band, 0, 0, width, 5).data, rgba.subarray(width * 3 * 4))
      assert.ok(band.data.subarray(width * 5 * 4).every(value => value === 0))
      assert.equal(styles.get('STYLE6', 'NM_IMG'), 'keyskin_joined_band4,1')
      if (sourceFormat === 'bdi') assert.equal(styles.get(style, 'INFO'), 'Full background')
      assert.equal(panel.get('PANEL', 'SIZE'), '1125,592')
      assert.equal(IniDocument.parse(target.getText(`${dir}en_26.ini`)).get('PANEL', 'BACK_STYLE'), '7')
      const cand = IniDocument.parse(target.getText(`${dir}cand1.cnd`))
      const image = styles.get(`STYLE${cand.get('CAND', 'BACK_STYLE')}`, 'NM_IMG').split(',')[0]
      const toolbar = decodePng(target.getBytes(`${root}res/${image}.png`))
      assert.equal(toolbar.data[toolbar.data.length - 4], 2, 'toolbar ends immediately before the panel band starts')
    }
  }
  assert.deepEqual(input.toBytes(), before, 'export does not change the source document')
})

for (const native of [false, true]) test(`BDI → BDS restores the shared panel behind a missing ${native ? 'native' : 'legacy'} candidate image`, async () => {
  const source = nativeToolbarFixture()
  for (const [theme, gray] of [['light', 227], ['dark', 21]]) {
    const root = `${theme}/skin/`
    const data = Uint8Array.from({ length: 2 * 4 * 4 }, (_, i) => i % 4 === 3 ? 255 : i < 2 * 2 * 4 ? gray : 90)
    source.setBytes(`${root}res/panel.png`, encodePng({ width: 2, height: 4, data }))
    source.setText(`${root}res/panel.til`, '[IMG1]\nSOURCE_RECT=0,0,2,4\nINNER_RECT=0,0,2,4\n')
    source.setText(`${root}res/default.css`, source.getText(`${root}res/default.css`) + '[STYLE5]\nNM_IMG=panel,1\n[STYLE6]\nNM_IMG=missing,1\nHL_IMG=missing,1\nINFO=Candidate\n')
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      source.setText(`${dir}gen.ini`, `[PANEL]\nSIZE=1125,592\nBACK_STYLE=5\n[CAND]\nLAYOUT_NAME=cand1\nVIEW_RECT=0,0,1125,124\n${native ? '[LOGO]\nLAYOUT_NAME=logo\n' : ''}`)
      source.setText(`${dir}cand1.cnd`, '[CAND]\nBACK_STYLE=6\nCELL_W=62\n')
    }
  }
  const before = source.toBytes()
  const bytes = await completeBdsBytes(await source.toBytesAsync('bds'), () => assert.fail('no atlas consolidation needed'))
  const target = SkinArchive.open(bytes, 'bds')
  for (const [theme, gray] of [['light', 227], ['dark', 21]]) {
    const root = `${theme}/skin/`
    const styles = IniDocument.parse(target.getText(`${root}res/default.css`))
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      const cand = IniDocument.parse(target.getText(`${dir}cand1.cnd`))
      const style = `STYLE${cand.get('CAND', 'BACK_STYLE')}`
      const [name] = styles.get(style, 'NM_IMG').split(',')
      const png = target.getBytes(`${root}res/${name}.png`)
      assert.ok(png, `${theme}/${orientation} candidate image exists`)
      const bar = decodePng(png)
      const general = IniDocument.parse(target.getText(`${dir}gen.ini`))
      assert.equal(bar.height, Number(general.get('CAND', 'VIEW_RECT').split(',')[3]))
      assert.ok(bar.data.every((value, i) => value === (i % 4 === 3 ? 255 : gray)), 'only the top band is drawn, not a squashed panel')
      assert.equal(styles.get(style, 'HL_IMG'), undefined, 'Android reuses the normal image without a second layer')
      assert.equal(styles.get(style, 'INFO'), 'Candidate')
      assert.equal(cand.get('CAND', 'CELL_W'), '62')
    }
    assert.deepEqual(target.getBytes(`${root}res/panel.png`), source.getBytes(`${root}res/panel.png`))
  }
  assert.deepEqual(source.toBytes(), before)
})

test('BDI → BDS composites a transparent candidate overlay onto the shared panel top strip', async () => {
  const source = nativeToolbarFixture()
  for (const [theme, gray, line] of [['light', 209, 184], ['dark', 50, 26]]) {
    const root = `${theme}/skin/`
    const panelData = Uint8Array.from({ length: 4 * 8 * 4 }, (_, i) => i % 4 === 3 ? 255 : gray)
    // A 1px divider line at row 0 over an otherwise transparent candidate bar, as iOS skins often author.
    const candData = new Uint8Array(4 * 4 * 4)
    for (let x = 0; x < 4; x++) candData.set([line, line, line, 255], x * 4)
    source.setBytes(`${root}res/panel.png`, encodePng({ width: 4, height: 8, data: panelData }))
    source.setText(`${root}res/panel.til`, '[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,4,8\n')
    source.setBytes(`${root}res/divider.png`, encodePng({ width: 4, height: 4, data: candData }))
    source.setText(`${root}res/divider.til`, '[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,4,4\n')
    source.setText(`${root}res/default.css`, source.getText(`${root}res/default.css`) + '[STYLE5]\nNM_IMG=panel,1\n[STYLE6]\nNM_IMG=divider,1\nHL_IMG=divider,1\n')
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      source.setText(`${dir}gen.ini`, `[PANEL]\nSIZE=1080,570\nBACK_STYLE=5\n[CAND]\nLAYOUT_NAME=cand1\nVIEW_RECT=0,0,1080,120\n[LOGO]\nLAYOUT_NAME=logo\n`)
      source.setText(`${dir}cand1.cnd`, '[CAND]\nBACK_STYLE=6\n')
    }
  }
  const before = source.toBytes()
  const bytes = await completeBdsBytes(await source.toBytesAsync('bds'), () => assert.fail('no atlas consolidation needed'))
  const target = SkinArchive.open(bytes, 'bds')
  for (const [theme, gray, line] of [['light', 209, 184], ['dark', 50, 26]]) {
    const root = `${theme}/skin/`
    const styles = IniDocument.parse(target.getText(`${root}res/default.css`))
    for (const orientation of ['port', 'land']) {
      const dir = `${root}${orientation}/`
      const cand = IniDocument.parse(target.getText(`${dir}cand1.cnd`))
      const style = `STYLE${cand.get('CAND', 'BACK_STYLE')}`
      const nm = styles.get(style, 'NM_IMG')
      assert.equal(styles.get(style, 'HL_IMG'), nm, 'identical NM_IMG/HL_IMG reuse one baked PNG')
      const [name] = nm.split(',')
      const bar = decodePng(target.getBytes(`${root}res/${name}.png`))
      assert.equal(bar.width, 1080)
      for (let i = 3; i < bar.data.length; i += 4) assert.equal(bar.data[i], 255, 'no transparent pixels remain')
      const topPixel = [...bar.data.slice(0, 4)]
      const bodyPixel = [...bar.data.slice(((bar.height - 1) * bar.width) * 4, ((bar.height - 1) * bar.width + 1) * 4)]
      assert.deepEqual(topPixel, [line, line, line, 255], 'top divider line is preserved')
      assert.deepEqual(bodyPixel, [gray, gray, gray, 255], 'transparent body is filled from the panel underlay')
    }
  }
  assert.deepEqual(source.toBytes(), before)
})
