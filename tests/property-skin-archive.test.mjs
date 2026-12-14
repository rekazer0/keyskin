/**
 * Property-based tests for SkinArchive path canonicalization, theme promotion,
 * Info.txt casing, save baseline integrity, preflight auto-fix, image rename, and font paths.
 * Covers bug family:
 * - ARCHIVE-LAYOUT-04 (9 commits): 733189fd, 0f590148, 3172192a, 04c79eae, 43f4dce0, da173c69, 533f367e, 4b30e34f, 5a09eccb
 */
import assert from 'node:assert/strict'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { SkinArchive } from '../src/skin.ts'
import { inspectSkin } from '../src/skin-preflight.ts'
import { imageRenameChanges } from '../src/image-rename.ts'
import { encodePng } from '../src/png-codec.ts'
import {
  normalizeArchivePath,
  relativeArchivePath,
  resolveFontReference,
  sanitizeFontFileName,
  uniqueFontFileName,
  withGlobalFontPath,
} from '../src/font-files.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const ARCHIVE_LAYOUT_COMMITS = [
  '733189fdb59d5645f8c90c025873113baa5cc62c',
  '0f590148c791af9cac0ab2a88ed7511031466bd5',
  '3172192ac2851d2963df8f63be3f684c4652e673',
  '04c79eaebbd9152ad27d7fedefd40605d3386928',
  '43f4dce000a2a38b0b75a00a45802c2e63cf1137',
  'da173c6985af2dc168e25316756ce9ada70da0fe',
  '533f367e0f9666b158397ad06fba45a170fda42e',
  '4b30e34f897f96b4e1be7e1c9fc49cd44236744c',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
]

const tinyPng = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(255) })

// ---------------------------------------------------------------------------
// ARCHIVE-LAYOUT-04: Canonicalization, Theme Promotion, Info.txt & Save Baseline
// ---------------------------------------------------------------------------

propertyTest(
  'Info.txt case variants canonicalize to Info.txt and Palm light/skin never double-prefixes',
  fc.record({
    infoName: fc.constantFrom('info.txt', 'INFO.TXT', 'Info.txt', 'InFo.TxT'),
    nestedSxi: fc.boolean(),
    assetName: fc.ident({ minLength: 1, maxLength: 8 }),
  }),
  ({ infoName, nestedSxi, assetName }) => {
    // BDI/BDS info.txt casing
    const bdsZip = zipSync({
      [infoName]: strToU8('SkinName=CaseTest\n'),
      'res/default.css': strToU8('[STYLE1]\nNM_IMG=a,1\n'),
    })
    const bds = SkinArchive.open(bdsZip, 'bds')
    assert.ok(bds.hasFile('Info.txt'), 'case variant must canonicalize to Info.txt')

    // Palm SXI flat vs nested light/skin/ must never produce light/skin/skin/
    const imgPath = nestedSxi ? `light/skin/res/${assetName}.png` : `light/res/${assetName}.png`
    const sxiZip = zipSync({
      'skin.json': strToU8('{"default":{}}'),
      [imgPath]: tinyPng,
    })
    const sxi = SkinArchive.open(sxiZip, 'sxi')
    for (const name of sxi.names()) {
      assert.ok(!name.includes('skin/skin/'), `double skin/ prefix detected: ${name}`)
    }
    assert.ok(sxi.hasFile(`light/skin/res/${assetName}.png`))
  },
  { runs: 50, sync: true, family: 'ARCHIVE-LAYOUT-04', commits: ARCHIVE_LAYOUT_COMMITS },
)

propertyTest(
  'adding dark/skin/ files to single-theme archive retains both themes on save, and BDS->BDI avoids duplicate theme Info.txt/demo.png',
  fc.record({
    format: fc.constantFrom('bdi', 'bds'),
    darkAsset: fc.ident({ minLength: 1, maxLength: 8 }),
    darkPayload: fc.bytes({ minLength: 2, maxLength: 32 }),
  }),
  async ({ format, darkAsset, darkPayload }) => {
    const prefix = format === 'bdi' ? 'skin/' : ''
    const zip = zipSync({
      [`${prefix}Info.txt`]: strToU8('SkinName=Promote\n'),
      [`${prefix}demo.png`]: tinyPng,
      [`${prefix}res/default.css`]: strToU8('[STYLE1]\nNM_IMG=keys,1\n'),
      [`${prefix}res/keys.png`]: tinyPng,
    })
    const archive = SkinArchive.open(zip, format)
    archive.setBytes(`dark/skin/res/${darkAsset}.bin`, darkPayload)
    const saved = archive.toBytes()
    const reopened = SkinArchive.open(saved, format)
    assert.deepEqual(reopened.getBytes(`dark/skin/res/${darkAsset}.bin`), darkPayload)
    assert.deepEqual(reopened.getBytes('light/skin/res/keys.png'), tinyPng)

    // BDS -> BDI conversion emits root skin/Info.txt + skin/demo.png without duplicating theme-level demo.png,
    // and BDI -> BDS strips per-theme Info.txt/demo.png duplicates.
    if (format === 'bds') {
      const bdiBytes = await reopened.toBytesAsync('bdi')
      const rawEntries = Object.keys(unzipSync(bdiBytes))
      assert.ok(rawEntries.includes('skin/Info.txt'))
      assert.ok(rawEntries.includes('skin/demo.png'))
      assert.ok(!rawEntries.includes('skin/light/skin/demo.png'))
      assert.ok(!rawEntries.includes('skin/dark/skin/demo.png'))

      const backToBds = await SkinArchive.open(bdiBytes, 'bdi').toBytesAsync('bds')
      const bdsEntries = Object.keys(unzipSync(backToBds))
      assert.ok(bdsEntries.includes('Info.txt'))
      assert.ok(!bdsEntries.includes('light/Info.txt'))
      assert.ok(!bdsEntries.includes('dark/Info.txt'))
    }
  },
  { runs: 30, family: 'ARCHIVE-LAYOUT-04', commits: ARCHIVE_LAYOUT_COMMITS },
)

propertyTest(
  'repeated set/delete/restore/markSaved cycles preserve exact file contents and .it/.itx repack throws explicitly',
  fc.record({
    format: fc.constantFrom('bdi', 'bds'),
    styleKey: fc.ident({ minLength: 1, maxLength: 8 }),
    styleVal: fc.ascii({ minLength: 1, maxLength: 12, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_' }),
    extraPayload: fc.bytes({ minLength: 1, maxLength: 64 }),
  }),
  ({ format, styleKey, styleVal, extraPayload }) => {
    const prefix = format === 'bdi' ? 'skin/' : ''
    const initialZip = zipSync({
      [`${prefix}Info.txt`]: strToU8('SkinName=Test\n'),
      [`${prefix}res/default.css`]: strToU8('[STYLE1]\nNM_IMG=keys,1\n'),
      [`${prefix}res/keys.png`]: tinyPng,
    })
    const archive = SkinArchive.open(initialZip, format)
    const rev0 = archive.revision
    const cssPath = 'light/skin/res/default.css'
    const doc = archive.readIni(cssPath)
    doc.set('STYLE1', styleKey, styleVal)
    archive.setText(cssPath, doc.toString())
    assert.ok(archive.revision > rev0)

    // Save #1 with extra file
    archive.setBytes('light/skin/res/extra.bin', extraPayload)
    const saved1 = archive.toBytes()
    archive.markSaved(saved1)

    // Save #2 after deleting keys.png
    archive.delete('light/skin/res/keys.png')
    const saved2 = archive.toBytes()
    archive.markSaved(saved2)
    assert.equal(SkinArchive.open(saved2, format).getBytes('light/skin/res/keys.png'), undefined)

    // Save #3 after restoring keys.png
    archive.setBytes('light/skin/res/keys.png', tinyPng)
    const saved3 = archive.toBytes()
    const reopened = SkinArchive.open(saved3, format)
    assert.equal(reopened.readIni(cssPath).get('STYLE1', styleKey), styleVal)
    assert.deepEqual(reopened.getBytes('light/skin/res/extra.bin'), extraPayload)
    assert.deepEqual(reopened.getBytes('light/skin/res/keys.png'), tinyPng)

    // Cross-format repacking from/to .it/.itx must throw explicitly
    for (const xfmt of ['it', 'itx']) {
      const xf = SkinArchive.fromFiles(new Map([['skin.json', strToU8('{}')]]), xfmt)
      assert.throws(() => xf.toBytes('bds'), /讯飞皮肤/)
      assert.throws(() => reopened.toBytes(xfmt), /讯飞皮肤/)
    }
  },
  { runs: 35, sync: true, family: 'ARCHIVE-LAYOUT-04', commits: ARCHIVE_LAYOUT_COMMITS },
)

// ---------------------------------------------------------------------------
// Skin preflight (`inspectSkin`) auto-fix convergence invariants
// ---------------------------------------------------------------------------

propertyTest(
  'inspectSkin detects full-width INI delimiters & KEY_NUM/TILE_NUM mismatch and applying changes eliminates fixable issues',
  fc.record({
    keyCount: fc.integer(1, 6),
    wrongDeclared: fc.integer(0, 15),
    useFullWidth: fc.boolean(),
  }),
  ({ keyCount, wrongDeclared, useFullWidth }) => {
    const lb = useFullWidth ? '［' : '['
    const rb = useFullWidth ? '］' : ']'
    const eq = useFullWidth ? '＝' : '='
    const keySections = Array.from({ length: keyCount }, (_, i) => `${lb}KEY${i + 1}${rb}\nVIEW_RECT${eq}0,0,10,10\n`).join('')
    const ini = `${lb}PANEL${rb}\nKEY_NUM${eq}${wrongDeclared}\n${keySections}`
    const archive = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=Test\n')],
      ['port/keys.ini', strToU8(ini)],
      ['res/a.png', tinyPng],
    ]))
    const report = inspectSkin(archive)
    const needsFix = useFullWidth || wrongDeclared !== keyCount
    assert.equal(report.changes.length > 0, needsFix)
    for (const change of report.changes) archive.setText(change.path, change.after)
    const afterReport = inspectSkin(archive)
    assert.equal(afterReport.issues.filter((i) => i.fixable).length, 0)
    assert.equal(afterReport.changes.length, 0)
    assert.equal(archive.readIni('light/skin/port/keys.ini').get('PANEL', 'KEY_NUM'), String(keyCount))
  },
  { runs: 60, sync: true },
)

// ---------------------------------------------------------------------------
// Image rename referential integrity invariants
// ---------------------------------------------------------------------------

propertyTest(
  'imageRenameChanges updates PNG, paired TIL, and CSS NM_IMG/HL_IMG references atomically without dangling refs',
  fc.record({
    oldBase: fc.ident({ minLength: 2, maxLength: 8 }),
    newBase: fc.ident({ minLength: 2, maxLength: 8 }),
    hasTil: fc.boolean(),
  }).filter(({ oldBase, newBase }) => oldBase.toLowerCase() !== newBase.toLowerCase()),
  ({ oldBase, newBase, hasTil }) => {
    const files = new Map([
      ['Info.txt', strToU8('SkinName=RenameTest\n')],
      ['res/default.css', strToU8(`[STYLE1]\nNM_IMG=${oldBase},1\nHL_IMG=${oldBase},2\n`)],
      [`res/${oldBase}.png`, tinyPng],
    ])
    if (hasTil) files.set(`res/${oldBase}.til`, strToU8('[GLOBAL]\nTILE_NUM=1\n[IMG1]\nSOURCE_RECT=0,0,2,2\n'))
    const archive = SkinArchive.fromFiles(files)
    const oldPath = `light/skin/res/${oldBase}.png`
    const changes = imageRenameChanges(archive, oldPath, `${newBase}.png`)

    for (const change of changes) {
      if (change.kind === 'text') archive.setText(change.path, change.after)
      else if (change.after) archive.setBytes(change.path, change.after)
      else archive.delete(change.path)
    }

    assert.equal(archive.getBytes(oldPath), undefined)
    assert.deepEqual(archive.getBytes(`light/skin/res/${newBase}.png`), tinyPng)
    if (hasTil) {
      assert.equal(archive.getBytes(`light/skin/res/${oldBase}.til`), undefined)
      assert.ok(archive.getBytes(`light/skin/res/${newBase}.til`))
    }
    const css = archive.readIni('light/skin/res/default.css')
    assert.equal(css.get('STYLE1', 'NM_IMG'), `${newBase},1`)
    assert.equal(css.get('STYLE1', 'HL_IMG'), `${newBase},2`)
  },
  { runs: 60, sync: true },
)

propertyTest(
  'imageRenameChanges rejects invalid filenames, extension changes, case-only renames, and logo paths',
  fc.constantFrom('', '.png', 'bad/name.png', 'bad:name.png', 'wrong.jpg', ' keys.png', 'keys .png', 'KEYS.png'),
  (badName) => {
    const archive = SkinArchive.fromFiles(new Map([
      ['res/keys.png', tinyPng],
      ['res/logo/icon.png', tinyPng],
    ]))
    assert.throws(() => imageRenameChanges(archive, 'light/skin/res/keys.png', badName))
    assert.throws(() => imageRenameChanges(archive, 'light/skin/res/logo/icon.png', 'other.png'))
  },
  { runs: 16, sync: true },
)

// ---------------------------------------------------------------------------
// Embedded font path resolution & sanitization invariants
// ---------------------------------------------------------------------------

propertyTest(
  'relativeArchivePath -> normalizeArchivePath round-trips cleanly for any pair of in-archive files',
  fc.record({
    fromDirs: fc.array(fc.ident({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 3 }),
    toDirs: fc.array(fc.ident({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 3 }),
    toFile: fc.ident({ minLength: 1, maxLength: 8 }).map((s) => `${s}.ttf`),
  }),
  ({ fromDirs, toDirs, toFile }) => {
    const fromFile = `${fromDirs.join('/')}/default.css`
    const targetFile = `${toDirs.join('/')}/${toFile}`
    const rel = relativeArchivePath(fromFile, targetFile)
    const resolved = normalizeArchivePath(fromDirs.join('/'), rel)
    assert.equal(resolved, targetFile)
    assert.equal(resolveFontReference([targetFile], rel, [fromDirs.join('/')]), targetFile)
  },
  { runs: 80, sync: true },
)

propertyTest(
  'normalizeArchivePath rejects any reference escaping above archive root or absolute/NUL paths',
  fc.record({ depth: fc.integer(0, 3), extraUp: fc.integer(1, 3) }),
  ({ depth, extraUp }) => {
    const base = Array.from({ length: depth }, (_, i) => `d${i}`).join('/')
    assert.equal(normalizeArchivePath(base, '../'.repeat(depth + extraUp) + 'evil.ttf'), undefined)
    assert.equal(normalizeArchivePath(base, '/abs.ttf'), undefined)
    assert.equal(normalizeArchivePath(base, 'C:\\win.ttf'), undefined)
    assert.equal(normalizeArchivePath(base, 'a\0b.ttf'), undefined)
  },
  { runs: 50, sync: true },
)

propertyTest(
  'sanitizeFontFileName is idempotent, safe, and uniqueFontFileName avoids case-insensitive collisions',
  fc.record({
    raw: fc.unicode({ minLength: 1, maxLength: 24, noControl: true }),
    ext: fc.constantFrom('.ttf', '.otf', '.ttc', '.TTF', '.OTF'),
    existingCount: fc.integer(0, 4),
  }),
  ({ raw, ext, existingCount }) => {
    const clean = sanitizeFontFileName(`${raw}${ext}`)
    assert.match(clean, /^[A-Za-z0-9._-]+\.(ttf|otf|ttc)$/)
    assert.equal(sanitizeFontFileName(clean), clean)
    const existing = []
    for (let i = 0; i < existingCount; i++) {
      existing.push(`light/skin/res/${i === 0 ? clean.toUpperCase() : uniqueFontFileName(clean, existing)}`)
    }
    const next = uniqueFontFileName(clean, existing)
    const taken = new Set(existing.map((p) => p.split('/').pop().toLowerCase()))
    assert.equal(taken.has(next.toLowerCase()), false)
  },
  { runs: 60, sync: true },
)

propertyTest(
  'withGlobalFontPath set then clear restores absence of FONT_PATH',
  fc.record({
    ini: fc.iniDoc({ maxSections: 3, maxEntries: 3, allowBom: false }),
    fontPath: fc.ident({ minLength: 1, maxLength: 10 }).map((s) => `${s}.ttf`),
  }),
  ({ ini, fontPath }) => {
    const updated = withGlobalFontPath(ini, fontPath) ?? ini
    assert.ok(updated.includes(`FONT_PATH=${fontPath}`))
    const cleared = withGlobalFontPath(updated, '')
    assert.ok(cleared !== undefined && !cleared.includes(`FONT_PATH=${fontPath}`))
  },
  { runs: 50, sync: true },
)
