import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'
import { SkinArchive } from '../src/skin.ts'
import { exportFormatFromPath, skinFileName } from '../src/export.ts'
import { psdBundleMarker } from '../src/psd-file.ts'
import { parseZip } from '../src/skin-zip.ts'
import * as ssfPackage from '../src/ssf/ssf-package.ts'
import { skinContainer, ssfFixture } from './helpers/ssf-fixture.mjs'
import { declarations, run as runSource } from './helpers/app-source.mjs'

const run = (code, globals) => runSource(code, globals, {
  './native-picker': context => ({ chooseSkinPath: context.chooseSkinPath, pickAndroidSkinFile: context.pickAndroidSkinFile }),
  '@tauri-apps/plugin-dialog': context => ({ open: context.open }),
  '@tauri-apps/plugin-fs': context => ({ readFile: context.readFile }),
})

const { ssfDocumentBytes } = ssfPackage

for (const android of [true, false]) {
  test(`native skin picker uses ${android ? 'the read-write Android document picker' : 'desktop extension filters'}`, async () => {
    const loaded = []
    const context = run(declarations('openNative', 'chooseSkinPath'), {
      isAndroidTauri: () => android,
      prepareDocumentReplacement: async (intent) => { assert.equal(intent, 'open'); return true },
      pickAndroidSkinFile: async () => android ? 'content://provider/document/42' : assert.fail('desktop must not use the Android picker'),
      open: async (options) => {
        assert.ok(!android, 'Android must not use the read-only dialog picker')
        assert.equal(options.multiple, false)
        assert.deepEqual(Array.from(options.filters[0].extensions), ['bdi', 'bds', 'bda', 'ssf', 'mssf', 'sxi', 'it', 'itx', 'psd', 'zip'])
        return '/皮肤.ssf'
      },
      loadNativePath: async (path) => loaded.push(path),
    })
    assert.equal(await context.openNative(), true)
    assert.deepEqual(loaded, [android ? 'content://provider/document/42' : '/皮肤.ssf'])
    context.prepareDocumentReplacement = async () => false
    assert.equal(await context.openNative(), false)
    assert.equal(loaded.length, 1)
  })
}

test('iOS opens the local copy returned by the document picker with its original filename', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'keyskin-import-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, '测试 #100%20.bds')
  const bytes = readFileSync(new URL('../public/default-template.bds', import.meta.url))
  writeFileSync(path, bytes)
  const context = run(declarations('openNative', 'chooseSkinPath'), {
    URL,
    isAndroidTauri: () => false,
    open: async () => pathToFileURL(path).href,
    prepareDocumentReplacement: async () => true,
    loadNativePath: async picked => {
      assert.deepEqual(readFileSync(picked), bytes)
      assert.equal(picked, path)
    },
  })
  assert.equal(await context.openNative(), true)
  context.open = async () => 'file://remote/skin.bds'
  await assert.rejects(context.openNative(), /本地文件/)
  context.open = async () => 'file:///private/skin%2Ftest.bds'
  await assert.rejects(context.openNative(), /本地文件/)
})

test('cancelling the native picker keeps the current skin without asking about export', async () => {
  const context = run(declarations('openNative', 'chooseSkinPath'), {
    isAndroidTauri: () => false,
    open: async () => null,
    prepareDocumentReplacement: () => assert.fail('no replacement was chosen'),
    loadNativePath: () => assert.fail('cancel must not load a skin'),
  })
  assert.equal(await context.openNative(), false)
})

test('opening another skin offers export for saved and unsaved skins and preserves it when exporting or cancelling', async () => {
  for (const changed of [false, true]) for (const decision of ['cancel', 'discard', 'export']) {
    const calls = []
    const archive = { changed: new Set(changed ? ['Info.txt'] : []) }
    const context = run(declarations('prepareDocumentReplacement', 'hasUnsavedChanges'), {
      archive, unsavedNew: false,
      documentName: { textContent: '当前皮肤.bds' },
      flushNumberInputWheel: () => calls.push('flush-input'),
      flushSourceAutosave: async () => calls.push('flush-source'),
      ask: async (options) => { assert.match(options.title, /导出当前皮肤/); calls.push('ask'); return decision },
      canvasWrap: { classList: { remove: (value) => { assert.equal(value, 'empty'); calls.push('reveal-current') } } },
      openShareDialog: (focusExport) => { assert.equal(focusExport, true); calls.push('share') },
      saveArchive: () => assert.fail('the user exports from the share page'),
    })
    assert.equal(await context.prepareDocumentReplacement('open'), decision === 'discard')
    assert.equal(context.archive, archive)
    assert.deepEqual(calls, ['flush-input', 'flush-source', 'ask', ...(decision === 'export' ? ['reveal-current', 'share'] : [])])
  }
  const context = run(declarations('prepareDocumentReplacement', 'hasUnsavedChanges'), {
    flushNumberInputWheel: () => {}, flushSourceAutosave: async () => {},
    unsavedNew: false,
    ask: () => assert.fail('the first skin opens without a prompt'),
  })
  assert.equal(await context.prepareDocumentReplacement('open'), true)
})

test('saving a read-only Android skin asks for write access and writes back to the granted file', async () => {
  const original = 'content://provider/document/42'
  const authorized = 'content://provider/tree/42'
  const writes = []
  const picks = []
  const workspaceUpdates = []
  let marked = false
  const archive = { markSaved: () => { marked = true } }
  const context = run(declarations('saveNative'), {
    archive, currentPath: original, unsavedNew: false,
    isAndroidTauri: () => true,
    exportForSave: async () => ({ bytes: new Uint8Array([1]), converted: false, archive, revision: 1 }),
    exportFormatFromPath: () => 'bdi',
    exportTargetLabel: () => 'BDI 皮肤',
    writeToChosenFile: async () => assert.fail('must not fall back to save-as'),
    writeNativePath: async (path) => {
      writes.push(path)
      if (path === original) throw 'Permission Denial: writing ExternalStorageProvider uri'
    },
    ask: async () => 'grant',
    pickAndroidSkinFile: async (initialUri) => { picks.push(initialUri); return authorized },
    documentName: {},
    documentNameForPath: () => '皮肤.bdi',
    activateSourceWorkspace: async (path) => workspaceUpdates.push(['reset', path]),
    recordRecentFile: (path) => workspaceUpdates.push(['recent', path]),
    startSourceWorkspace: (_archive, path) => workspaceUpdates.push(['start', path]),
    updateDirty: () => {},
    logShareExport: () => {},
    operationErrorLog: () => 'Error',
  })
  assert.equal(await context.saveNative(false, 'bdi', '皮肤.bdi'), true)
  assert.deepEqual(picks, [original])
  assert.deepEqual(writes, [original, authorized])
  assert.equal(context.currentPath, authorized)
  assert.deepEqual(workspaceUpdates, [['reset', ''], ['recent', authorized], ['start', authorized]])
  assert.ok(marked)
})

test('Android content URIs open ZIP SSF, encrypted SSF and Baidu skins by their contents', async () => {
  const zip = ssfFixture()
  for (const [bytes, format] of [
    [zip, 'ssf'],
    [await skinContainer(unzipSync(zip)), 'ssf'],
    [new Uint8Array(readFileSync(new URL('../public/default-template.bds', import.meta.url))), 'bds'],
  ]) {
    const path = 'content://provider/document/42'
    let loaded = false
    let refreshed = false
    const modules = []
    const code = declarations('loadNativePath', 'openSkinBytes', 'isSupportedSkinPath', 'UNSUPPORTED_SKIN_MESSAGE')
    // The VM runs extracted declarations, so provide the dynamic module through its loader stub.
    const context = run(code.replaceAll('import("../ssf/ssf-package.ts")', 'importSsfPackage()'), {
      exportFormatFromPath, parseZip, psdBundleMarker,
      importSsfPackage: async () => { modules.push('ssf'); return ssfPackage },
      refreshRecentFiles: async () => { refreshed = true },
      sourceDirectoryEnabledBySettings: () => false,
      readFile: async (uri) => {
        assert.equal(refreshed, true)
        assert.equal(uri, path)
        return bytes
      },
      readNativeSkinFile: () => assert.fail('content URIs must use the filesystem plugin'),
      loadArchive: async (data, uri) => {
        assert.equal(uri, path)
        assert.equal(SkinArchive.open(data).format, format)
        loaded = true
      },
    })
    assert.equal(await context.loadNativePath(path), true)
    assert.equal(loaded, true)
    assert.equal(modules.includes('ssf'), format === 'ssf', 'only SSF imports its package module')
    await assert.rejects(context.loadNativePath('/invalid.txt'), /仅支持/)
  }
})

test('Android content URIs take the skin\'s declared name, not the encoded document id', async () => {
  const sogou = SkinArchive.open(await ssfDocumentBytes(ssfFixture()))
  const baidu = SkinArchive.open(new Uint8Array(readFileSync(new URL('../public/default-template.bds', import.meta.url))))
  baidu.setText('Info.txt', baidu.getText('Info.txt').replace(/^Name=.*$/m, 'Name=森 · 故梦 v1.2'))
  const nameless = SkinArchive.open(new Uint8Array(readFileSync(new URL('../public/default-template.bds', import.meta.url))))
  nameless.setText('Info.txt', 'Style=default\nName=a/b:c\n')
  const context = run(declarations('documentNameForPath'), { skinFileName })
  const uri = 'content://com.android.providers.downloads.documents/document/raw%3A%2Fstorage%2F%E6%A3%AE.sxi'
  assert.equal(context.documentNameForPath(uri, sogou), '测试皮肤.ssf')
  assert.equal(context.documentNameForPath(uri, baidu), '森 · 故梦 v1.2.bds')
  assert.equal(context.documentNameForPath(uri, nameless), 'a_b_c.bds')
  assert.equal(context.documentNameForPath('/skins/原文件名.bds', baidu), '原文件名.bds')
  assert.equal(skinFileName(undefined, 'bdi'), '未命名皮肤.bdi')
})

test('readBrowserSkinFile rejects oversized files before allocating and releases stream lock on error', async () => {
  const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
  let released = 0
  const context = run(declarations('readBrowserSkinFile'), {
    MAX_ARCHIVE_BYTES,
    showSkinLoadProgress: () => true,
    updateFileOperationProgress: () => {},
  })
  await assert.rejects(
    context.readBrowserSkinFile({ size: MAX_ARCHIVE_BYTES + 1, stream: () => assert.fail('must not read oversized file') }),
    /超过 64 MB/,
  )
  await assert.rejects(
    context.readBrowserSkinFile({
      size: 10,
      stream: () => ({
        getReader: () => ({
          read: async () => { throw new Error('disk error') },
          releaseLock: () => { released++ },
        }),
      }),
    }),
    /disk error/,
  )
  assert.equal(released, 1, 'reader.releaseLock() runs in finally on stream failure')
})

for (const stage of ['workspace', 'export', 'flush']) {
  test(`原生保存等待 ${stage} 时切换文档，不覆盖新文档或其路径`, async () => {
    const archive = {}
    const replace = () => {
      context.archive = {}
      context.currentPath = 'new.bdi'
    }
    const context = run(declarations('saveNative'), {
      archive, currentPath: 'old.bdi', sourceWorkspacePath: 'old',
      exportForSave: async () => {
        if (stage === 'export') replace()
        return { archive, converted: false, bytes: new Uint8Array([1]) }
      },
      exportFormatFromPath: () => 'bdi',
      exportTargetLabel: () => 'BDI',
      writeNativePath: async () => assert.fail('不应写入新文档'),
      writeToChosenFile: async () => 'copy.bdi',
      flushSourceAutosave: async () => replace(),
    })
    if (stage === 'workspace') context.sourceWorkspaceCreation = Promise.resolve().then(replace)
    assert.equal(await context.saveNative(stage === 'flush', 'bdi', 'old.bdi'), false)
    assert.equal(context.currentPath, 'new.bdi')
  })
}
