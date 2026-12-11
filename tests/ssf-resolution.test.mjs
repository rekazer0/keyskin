// BDI/BDS exports preserve the actual SSF canvas instead of substituting a Baidu layout.
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strFromU8, strToU8 } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { resolveCandidateRect } from '../src/candidate-style.ts'
import { previewItems } from '../src/preview-items.ts'
import { adaptPackageSounds } from '../src/sounds.ts'
import { SkinArchive } from '../src/skin.ts'
import { convertSsfDocument, documentPackage, ssfDocumentBytes } from '../src/ssf/ssf-convert.ts'
import { ssfToBaiduFiles } from '../src/ssf/ssf-to-baidu.ts'
import { convertBdaArchive } from '../src/bda-convert.ts'
import { convertSsfToBaidu } from '../src/ssf/ssf-to-baidu.ts'
import { syncKeyStateTips } from '../src/ssf/ssf-state-tips.ts'
import { SsfPackage } from '../src/ssf/ssf-package.ts'
import { ssfFixture } from './helpers/ssf-fixture.mjs'

const read = (path) => new Uint8Array(readFileSync(new URL(path, import.meta.url)))
const bda = SkinArchive.open(read('../public/default-template.bda'), 'bda')
const skeleton = convertBdaArchive(bda, SkinArchive.open(read('../public/bda-base.bds'))).archive
const templates = { bda, sogou: SkinArchive.open(read('../public/sogou-template.bds')) }
const open = async (bytes) => SkinArchive.open(await ssfDocumentBytes(bytes), 'ssf')
const fixture = open(ssfFixture())
const exportsByFormat = new Map()
function exportFixture(format) {
  if (!exportsByFormat.has(format)) {
    exportsByFormat.set(format, fixture.then(async archive => {
      const { bytes } = await convertSsfDocument(archive, format, templates)
      return SkinArchive.open(bytes, format)
    }))
  }
  return exportsByFormat.get(format)
}
const size = (archive, path) => IniDocument.parse(archive.getText(path)).get('PANEL', 'SIZE')
const layouts = (output) => output.names()
  .filter((name) => /\/(?:port|land)\/[^/]+\.ini$/.test(name) && !/\/(?:gen|logo)\.ini$/.test(name))
  .map((name) => [name, IniDocument.parse(output.getText(name))])

test('SSF export uses the Sogou canvas skeleton at 1080', () => {
  assert.equal(size(templates.sogou, 'light/skin/port/gen.ini'), '1080,642')
  assert.equal(size(templates.sogou, 'light/skin/land/gen.ini'), '1920,559')
  const legacy = SkinArchive.open(read('../public/default-template.bds'))
  assert.equal(size(legacy, 'light/skin/port/gen.ini'), '480,312')
})

test('SSF → BDI and BDS reopen with every preview layout, toolbar, image and font unchanged', async () => {
  const pkg = documentPackage(await fixture)
  for (const format of ['bdi', 'bds']) {
    // The export packs key artwork into an atlas, so the preview must use the same mode to stay comparable.
    const preview = ssfToBaiduFiles(pkg, templates.sogou, Number(pkg.resolution), format, true).files
    const output = await exportFixture(format)
    for (const theme of ['light', 'dark']) {
      assert.equal(size(output, `${theme}/skin/port/gen.ini`), '1080,642', `${format} ${theme} port`)
      assert.equal(size(output, `${theme}/skin/land/gen.ini`), '1920,570', `${format} ${theme} land`)
      for (const orientation of ['port', 'land']) {
        const directory = `${theme}/skin/${orientation}`
        const gen = IniDocument.parse(output.getText(`${directory}/gen.ini`))
        assert.equal(gen.get('CAND', 'TYPE'), '4', `${format} ${directory}: Baidu candidate type`)
        const candidate = IniDocument.parse(output.getText(`${directory}/${gen.get('CAND', 'LAYOUT_NAME')}.cnd`))
        assert.ok(candidate.sections().includes('CAND'), `${format} ${directory}: candidate layout`)
        assert.ok(gen.get('CAND', 'VIEW_RECT'), `${format} ${directory}: candidate bounds`)
        assert.ok(candidate.sections().includes('SWITCH'), `${format} ${directory}: required toolbar configuration`)
        const css = IniDocument.parse(output.getText(`${theme}/skin/res/default.css`))
        for (const field of ['NML_FONT_STYLE', 'SEL_FONT_STYLE']) for (const color of ['NM_COLOR', 'HL_COLOR']) {
          assert.equal(css.get(`STYLE${candidate.get('SWITCH', field)}`, color), css.get(`STYLE${candidate.get('CAND', 'FORE_STYLE')}`, color))
        }
        const offsets = gen.sections().filter((name) => /^OFFSET\d+$/.test(name))
        assert.ok(offsets.length > 0, `${directory}: language switch label offsets`)
        assert.equal(Number(gen.get('PANEL', 'OFFSET_NUM')), offsets.length)
        for (const [path, document] of layouts(output).filter(([path]) => path.startsWith(`${directory}/`))) {
          assert.ok(!document.entries().some(({ key }) => key === 'FORE_OFFSET'), `${path}: use portable POS_TYPE offsets`)
          for (const { section, value } of document.entries().filter(({ key }) => key === 'POS_TYPE')) {
            assert.equal(value.split(',').length, document.get(section, 'FORE_STYLE').split(',').length, `${path} ${section}`)
            for (const id of value.split(',')) assert.ok(gen.get(`OFFSET${id}`, 'POS'), `${path} ${section}: OFFSET${id}`)
          }
        }
      }
    }
    const expectedFiles = new Map(preview)
    await adaptPackageSounds(expectedFiles, format)
    for (const [path, bytes] of preview) {
      // Both platforms use Baidu's native F14 container; the CND is checked in ssf-native-toolbar.test.mjs.
      if (path.endsWith('.cnd')) continue
      if (/\.(?:ini|cnd)$/.test(path)) {
        const expected = IniDocument.parse(strFromU8(bytes))
        for (const { section, key } of expected.entries()) if (key.startsWith('SSF_')) expected.remove(section, key)
        if (path.endsWith('/gen.ini')) expected.appendSection('LOGO', [{ key: 'LAYOUT_NAME', value: 'logo' }])
        assert.deepEqual(output.getBytes(path), strToU8(expected.toString()), `${format}: ${path}`)
        assert.ok(!output.getText(path).includes('SSF_'), `${path}: editor metadata must not become exported properties`)
      } else if (path.endsWith('/default.css')) {
        // The export only adds the LOGO menu background colour after the canvas styles.
        const added = IniDocument.parse(output.getText(path))
        const id = added.get('GLOBAL', 'STYLE_NUM')
        added.removeSections([`STYLE${id}`])
        added.set('GLOBAL', 'STYLE_NUM', String(Number(id) - 1))
        assert.equal(added.toString(), IniDocument.parse(strFromU8(expectedFiles.get(path))).toString(), `${format}: ${path}`)
      } else if (/\.(?:png|til|ttf)$/.test(path)) assert.deepEqual(output.getBytes(path), bytes, `${format}: ${path}`)
    }
    const toolbar = IniDocument.parse(output.getText('light/skin/port/cand1.cnd'))
    const iconCount = 4
    assert.equal(toolbar.get('CAND', 'ICON_NUM'), String(iconCount))
    for (let i = 1; i <= iconCount; i++) {
      assert.ok(toolbar.get(`ICON${i}`, 'KEY'))
      assert.ok(toolbar.get(`ICON${i}`, 'SIZE'))
    }
    const board = IniDocument.parse(output.getText('light/skin/port/py_9.ini'))
    const portraitWidth = Math.max(...board.sections().filter((name) => /^KEY\d+$/.test(name))
      .map((name) => board.get(name, 'VIEW_RECT').split(',').map(Number)).map(([x, , width]) => x + width))
    assert.ok(portraitWidth > 720 && portraitWidth <= 1080, `${format}: ${portraitWidth}`)
  }
})

test('SSF → BDI and BDS share keys and resources and preserve toolbar placement across platform-specific anchors and artwork', async () => {
  const trees = {}
  for (const format of ['bdi', 'bds']) {
    const output = await exportFixture(format)
    trees[format] = new Map(output.names()
      .filter((name) => /\.(?:ini|cnd|css|til|png|ttf)$/i.test(name))
      .map((name) => [name, output.getBytes(name)]))
  }
  // The iOS composing row adds its own raster. Compare shared styles by the
  // content they reference, since the extra raster shifts generated atlas IDs.
  const generatedAtlas = /\/res\/ssf\d+\.(?:png|til)$/
  const document = (format, path) => IniDocument.parse(strFromU8(trees[format].get(path)))
  const entryValues = (doc, section) => doc.entries(section).map(({ key, value }) => [key, value])
  const composingStyles = {}
  const soundStyles = {}
  for (const format of ['bdi', 'bds']) {
    composingStyles[format] = new Map()
    soundStyles[format] = new Map()
    for (const name of trees[format].keys()) {
      const match = name.match(/^(.*\/skin\/)(?:port|land)\/gen\.ini$/)
      if (!match) continue
      const gen = document(format, name)
      const css = document(format, match[1] + 'res/default.css')
      const input = gen.get('INPUT', 'BACK_STYLE')
      const sound = gen.get('PANEL', 'SOUND_STYLE')
      composingStyles[format].set(match[1], input)
      soundStyles[format].set(match[1], sound)
      if (format === 'bdi') {
        assert.equal(gen.get('SCAND', 'BACK_STYLE'), input)
        assert.equal(gen.get('SCAND', 'INPUT_STYLE'), gen.get('INPUT', 'FORE_STYLE'))
        const raster = css.get('STYLE' + input, 'NM_IMG').split(',')[0]
        assert.ok(trees.bdi.has(match[1] + 'res/' + raster + '.png'))
        assert.ok(trees.bdi.has(match[1] + 'res/' + raster + '.til'))
      } else {
        assert.match(css.get('STYLE' + input, 'NM_COLOR'), /^[0-9a-f]{8}$/i)
      }
      assert.match(css.get('STYLE' + sound, 'PRESS_SOUND_PATH'), /^s_code\.(?:aiff|ogg)$/)
    }
  }
  for (const name of trees.bdi.keys()) if (!trees.bds.has(name) && !generatedAtlas.test(name)) {
    assert.match(name, /\/res\/logo\/ssf-(?:toolbar|menu)-.*\.png$/)
  }
  for (const [name, bytes] of trees.bds) {
    if (trees.bdi.has(name)) continue
    // Android loads direction-local styles: BDS repeats the shared res/default.css in port/ and land/.
    const shared = name.match(/^(.*\/skin\/)(?:port|land)\/res\/default\.css$/)?.[1]
    if (shared) assert.equal(strFromU8(bytes), strFromU8(trees.bds.get(`${shared}res/default.css`)), name)
    else assert.match(name, /\/res\/logo\/pop_menu_icons\.(?:png|til)$/)
  }
  for (const [name, bytes] of trees.bds) {
    const converted = trees.bdi.get(name)
    if (!converted) continue
    if (name.endsWith('.cnd')) {
      const ios = IniDocument.parse(strFromU8(converted))
      const android = IniDocument.parse(strFromU8(bytes))
      const generalPath = name.replace(/[^/]+$/, 'gen.ini')
      const icons = (candidate, format, composing) => {
        const general = IniDocument.parse(strFromU8(trees[format].get(generalPath)))
        const { width, height } = resolveCandidateRect(candidate, general)
        return previewItems(candidate, width, height, undefined, composing)
          .filter(({ section }) => /^ICON\d+$/.test(section))
          .map(({ section, center, rect }) => ({ section, center, rect }))
      }
      // BDS uses a center-row anchor so icons follow panel overrides; at the
      // default height it must still hit the same area as the BDI export.
      for (const composing of [false, true]) {
        assert.deepEqual(icons(android, 'bds', composing), icons(ios, 'bdi', composing), `${name}: composing=${composing}`)
      }
      for (const candidate of [ios, android]) for (const section of candidate.sections().filter(name => /^ICON\d+$/.test(name))) {
        candidate.remove(section, 'POS')
        candidate.remove(section, 'ANCHOR_TYPE')
        if (candidate === ios) candidate.remove(section, 'FIX_SIZE')
      }
      assert.equal(ios.toString(), android.toString(), name)
    } else if (name.endsWith('/gen.ini')) {
      const sharedFields = format => document(format, name).entries().filter(({ section, key }) =>
        section !== 'SCAND' && !(section === 'INPUT' && key === 'BACK_STYLE') &&
        !(section === 'PANEL' && key === 'SOUND_STYLE'))
      assert.deepEqual(sharedFields('bdi'), sharedFields('bds'), name)
    } else if (name.endsWith('.css')) {
      const root = name.replace(/res\/default\.css$/, '')
      const sharedStyles = format => {
        const css = document(format, name)
        const local = new Set([composingStyles, soundStyles].map(styles => 'STYLE' + styles[format].get(root)))
        const atlasContent = (_match, stem) => {
          const hash = createHash('sha256')
          for (const extension of ['png', 'til']) hash.update(trees[format].get(root + 'res/' + stem + '.' + extension))
          return hash.digest('hex') + ','
        }
        return css.sections().filter(section => !local.has(section)).map(section => [
          section, entryValues(css, section).map(([key, value]) => [
            key, value.replace(/^(ssf\d+),/, atlasContent).replace(/\.(?:aiff|ogg)$/, '.native'),
          ]),
        ])
      }
      assert.deepEqual(sharedStyles('bdi'), sharedStyles('bds'), name)
    } else if (!generatedAtlas.test(name)) {
      assert.ok(converted.length === bytes.length && converted.every((byte, offset) => byte === bytes[offset]), name)
    }
  }
})

test('SSF → BDS paints the Sogou keyboard background on every board', async () => {
  const output = await exportFixture('bds')
  for (const theme of ['light', 'dark']) for (const orientation of ['port', 'land']) {
    const panel = IniDocument.parse(output.getText(`${theme}/skin/${orientation}/gen.ini`)).get('PANEL', 'BACK_STYLE')
    assert.ok(panel, `${theme}/${orientation}: no background`)
    assert.match(output.getText(`${theme}/skin/res/default.css`), new RegExp(`\\[STYLE${panel}\\]`))
    for (const [path, document] of layouts(output)) {
      if (!path.startsWith(`${theme}/skin/${orientation}/`) || !document.sections().includes('PANEL')) continue
      assert.equal(document.get('PANEL', 'BACK_STYLE'), panel, path)
    }
  }
})

test('legacy Baidu state TIPs show the painted key, not the skeleton artwork', async () => {
  const { archive: output } = convertSsfToBaidu(await SsfPackage.open(ssfFixture()), skeleton)
  syncKeyStateTips(output)
  let checked = 0
  for (const [path, document] of layouts(output)) {
    const sections = document.sections()
    for (const section of sections.filter((name) => /^KEY\d+$/.test(name))) {
      const states = document.get(section, 'STAT_STYLE')
      if (!states) continue
      for (const match of states.matchAll(/S\d+_(\d+)/g)) {
        const tip = `TIP${match[1]}`
        if (!sections.includes(tip)) continue
        assert.equal(document.get(tip, 'BACK_STYLE'), document.get(section, 'BACK_STYLE'), `${path} ${tip} background`)
        assert.equal(document.get(tip, 'FORE_STYLE'), document.get(section, 'FORE_STYLE'), `${path} ${tip} foreground`)
        assert.equal(document.get(tip, 'FORE_OFFSET'), undefined, `${path} ${tip} offset`)
        checked++
      }
    }
  }
  assert.ok(checked > 0)
})
