import assert from 'node:assert/strict'
import test from 'node:test'
import { declarations, run as runSource } from './helpers/app-source.mjs'
import { summarizeWarnings } from '../src/export.ts'

const run = (code, globals) => runSource(code, globals, {
  '@tauri-apps/api/core': context => ({ invoke: context.invoke }),
  '@tauri-apps/plugin-fs': context => ({ writeFile: context.writeFile }),
  '../native-binary.ts': context => ({ invokeBinary: context.invokeBinary }),
})

function downgradeSurface() {
  const fileOperationDialog = { dataset: {} }
  const fileOperationDetail = { textContent: '' }
  const fileOperationResult = {}
  const listed = []
  const log = []
  const showFileOperationCompatibility = (title, warnings) => {
    listed.push(warnings)
    fileOperationDetail.textContent = `有 ${warnings.length} 项内容需要确认 · ${title}。原始皮肤保持不变`
  }
  return {
    fileOperationDialog, listed, log,
    globals: { fileOperationDialog, fileOperationDetail, fileOperationResult, showFileOperationCompatibility,
      logShareExport: (detail, level) => log.push({ detail, level }),
    },
  }
}

test('multi-stage BDA → SXI opens progress first, then confirms unique warnings in that window', async () => {
  const warnings = Array.from({ length: 20 }, (_, i) => `降级提示 ${i + 1}`)
  const events = []
  const surface = downgradeSurface()
  const context = run(declarations('exportArchive', 'exportArchiveBytes', 'acceptDowngrade', 'conversionProgress', 'percentProgress', 'exportTargetLabel'), { summarizeWarnings,
    archive: { format: 'bda' }, bdaBase: {},
    updateFileOperationProgress: () => {}, waitForInterfacePaint: async () => {},
    convertBdaArchive: () => {
      assert.deepEqual(events, ['progress'], 'progress opens before conversion starts')
      return { archive: {}, warnings: warnings.slice(0, 10) }
    },
    buildSxiZipAsync: async () => ({ bytes: new Uint8Array([1]), warnings: [...warnings.slice(10), ...warnings.slice(0, 5)] }),
    clientLog: { info: () => {} },
    showFileOperationResult: () => assert.fail('降级内容由兼容性确认列出'),
    ...surface.globals,
    waitForTap: async (detail, label) => {
      events.push('confirm')
      assert.equal(surface.fileOperationDialog.dataset.stage, 'compatibility')
      assert.equal(label, '确认并继续')
      assert.match(detail, /20 项内容需要确认/)
      assert.deepEqual(surface.listed, [warnings])
      return true
    },
    showFileOperationProgress: () => events.push('progress'),
  })
  const result = await context.exportArchive('sxi')
  assert.deepEqual(Array.from(result.warnings), warnings)
  assert.deepEqual(events, ['progress', 'confirm'])
  assert.deepEqual(surface.log.filter(entry => entry.level === 'WARN').map(entry => entry.detail), warnings)
  assert.equal(context.fileOperationResult.hidden, true)
  assert.equal(context.fileOperationResult.textContent, '')
  assert.equal(surface.fileOperationDialog.dataset.stage, undefined)
})

for (const native of [false, true]) for (const platform of [undefined, 'ios']) {
  test(`${native ? 'native' : 'browser'} ${platform ?? 'standard'} export confirms before choosing or writing a file`, async () => {
    const events = []
    const surface = downgradeSurface()
    const archive = { format: 'bds', markSaved: () => assert.fail('conversion must not mark source as saved') }
    const context = run(declarations('saveArchive', 'saveNative', 'downloadArchive', 'exportForSave', 'exportArchive', 'acceptDowngrade', 'exportTargetLabel'), { summarizeWarnings,
      archive, currentPath: '', documentName: { textContent: '测试' },
      flushNumberInputWheel: () => {}, exportName: (_, format) => `测试.${format}`,
      isTauri: () => native, isAndroidWeb: () => false, isIOSWeb: () => false, clientLog: { info: () => {} },
      exportArchiveBytes: async () => ({ bytes: new Uint8Array([1]), converted: true, warnings: ['内容将降级'] }),
      showFileOperationProgress: () => events.push('progress'),
      waitForInterfacePaint: async () => {},
      showFileOperationResult: () => {},
      ...surface.globals,
      waitForTap: async () => { events.push('confirm'); return true },
      writeToChosenFile: async (_, bytes) => { events.push('save'); assert.ok(bytes instanceof Uint8Array); return '测试.sxi' },
    })
    assert.equal(await context.saveArchive(true, 'sxi', platform), true)
    assert.deepEqual(events, ['progress', 'confirm', 'save'])
    events.length = 0
    context.waitForTap = async () => { events.push('cancel'); return false }
    assert.equal(await context.saveArchive(true, 'sxi', platform), false)
    assert.deepEqual(events, ['progress', 'cancel'])
  })
}

test('an expired browser activation opens the save picker inside the next tap', async () => {
  const events = []
  const context = run(declarations('writeToChosenFile'), {
    logShareExport: () => {},
    Uint8Array, DOMException,
    isTauri: () => false, isAndroidWeb: () => false, isIOSWeb: () => false,
    navigator: { userActivation: { isActive: false } },
    window: { showSaveFilePicker: async () => {
      events.push('picker')
      return { name: '测试.sxi', createWritable: async () => ({
        write: async () => events.push('write'), close: async () => events.push('close'),
      }) }
    } },
    waitForTap: async (_, label, tap) => { events.push(label); return tap() },
    updateFileOperationProgress: () => {},
    showFileOperationResult: detail => events.push(detail),
  })
  assert.equal(await context.writeToChosenFile('测试.sxi', new Uint8Array([1])), '测试.sxi')
  assert.deepEqual(events, ['保存', 'picker', 'write', 'close', '文件：测试.sxi\n保存位置：浏览器中选择的文件夹'])
  events.length = 0
  context.waitForTap = async () => false
  assert.equal(await context.writeToChosenFile('测试.sxi', new Uint8Array([1])), undefined)
  assert.deepEqual(events, [])
})

for (const path of ['/Users/test/皮肤/保存.bds', 'content://provider/document/42']) {
  test(`native writes report the actual destination only after success: ${path}`, async () => {
    const events = []
    const context = run(declarations('writeNativePath'), {
      logShareExport: () => {},
      updateFileOperationProgress: () => {},
      isAndroidTauri: () => false,
      invokeBinary: async (command, bytes, data) => { assert.equal(command, 'write_binary_file'); assert.equal(data.path, path); assert.ok(bytes instanceof Uint8Array); events.push('write') },
      writeFile: async destination => { assert.equal(destination, path); events.push('write') },
      showFileOperationResult: detail => events.push(detail),
    })
    await context.writeNativePath(path, new Uint8Array([1]))
    assert.deepEqual(events, ['write', `保存位置：${path}`])
    events.length = 0
    context.invokeBinary = context.writeFile = async () => { throw new Error('磁盘已满') }
    await assert.rejects(context.writeNativePath(path, new Uint8Array([1])), /磁盘已满/)
    assert.deepEqual(events, [])
  })
}

test('Android local writes retain the JSON command because its bridge does not support raw bodies', async () => {
  const bytes = new Uint8Array([1, 2, 255])
  const path = '/storage/emulated/0/Download/皮肤.bds'
  const context = run(declarations('writeNativePath'), {
      logShareExport: () => {},
    updateFileOperationProgress() {}, showFileOperationResult() {},
    isAndroidTauri: () => true,
    invoke: async (command, args) => {
      assert.equal(command, 'write_file')
      assert.equal(args.path, path)
      assert.equal(args.data, bytes)
    },
  })
  await context.writeNativePath(path, bytes)
})

test('a warning repeated for many keys or animations is listed once with its count', async () => {
  const keys = Array.from({ length: 30 }, (_, i) => `light/skin/port/py_9.ini [KEY${i + 1}] 在 BDA 模板中没有可映射的目标，未绑定`)
  const anchors = [11, 21, 101, 102].map(id => `ANIM${id} 的自定义锚点在搜狗转为中心锚点`)
  const out = summarizeWarnings([
    'light/port 缺少图片：10039_1', ...keys, ...keys, ...anchors,
    'ANIM8 的目标区域缩放转换为搜狗整体缩放', 'dark/skin/land/en_26.ini [TIP2] 多前景动画槽位 BDA 只能绑定全部前景，已合并到 scope=0',
  ])
  assert.deepEqual(out, [
    'light/port 缺少图片：10039_1',
    'light/skin/port/py_9.ini [KEY1] 等 30 处 在 BDA 模板中没有可映射的目标，未绑定',
    'ANIM11 等 4 处的自定义锚点在搜狗转为中心锚点',
    'ANIM8 的目标区域缩放转换为搜狗整体缩放',
    'dark/skin/land/en_26.ini [TIP2] 多前景动画槽位 BDA 只能绑定全部前景，已合并到 scope=0',
  ])
})

for (const from of ['bdi', 'bds']) {
  test(`${from} 与另一百度平台互转时保留源文档，同格式仍可保存`, async () => {
    const to = from === 'bdi' ? 'bds' : 'bdi'
    const archive = { format: from, toBytesAsync: async () => new Uint8Array([1]) }
    const context = run(declarations('exportArchiveBytes', 'downloadArchive', 'saveNative', 'exportForSave', 'exportTargetLabel'), {
      archive, currentPath: 'content://provider/document/42', unsavedNew: true,
      documentName: { textContent: '源皮肤' },
      updateFileOperationProgress: () => {}, waitForInterfacePaint: async () => {}, reportExportWarnings: () => {},
      isAndroidWeb: () => false, isIOSWeb: () => false,
      writeToChosenFile: async () => '导出.' + to,
      writeNativePath: async () => assert.fail('不能覆盖源文件'),
    })
    context.exportArchive = context.exportArchiveBytes
    assert.equal((await context.exportArchiveBytes(from)).converted, false)
    assert.equal((await context.exportArchiveBytes(to)).converted, true)
    assert.equal(await context.saveNative(false, to, '导出.' + to), true)
    assert.equal(await context.downloadArchive(to, '导出.' + to), true)
    assert.equal(context.currentPath, 'content://provider/document/42')
    assert.equal(context.documentName.textContent, '源皮肤')
    assert.equal(context.unsavedNew, true)
  })
}
