import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { strFromU8, strToU8, zipSync } from 'fflate'
import * as historyMod from '../src/history.ts'
import { SkinArchive } from '../src/skin.ts'
import { MAX_FILES, safePath } from '../src/skin-zip.ts'
import { encodePng } from '../src/png-codec.ts'
import { operationLogText } from '../src/operations.ts'
import { inspectSkin } from '../src/skin-preflight.ts'
import { imageRenameChanges } from '../src/image-rename.ts'

function loadGestureHistory() {
  const ctx = vm.createContext({ exports: {}, require: () => historyMod })
  const src = readFileSync(new URL('../src/gesture-history.ts', import.meta.url), 'utf8')
  vm.runInContext(ts.transpile(src, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }), ctx)
  return ctx.exports.createGestureHistory
}

const createGestureHistory = loadGestureHistory()

// ============================================================================
// INVARIANT CHECKS (INV-S01 .. INV-S04)
// ============================================================================

test('INV-S01: pushChange/trimHistory strictly enforce stack.length <= 200 and coalescing telescopes', () => {
  const stack = []
  for (let i = 0; i < 350; i++) {
    historyMod.pushChange(stack, { kind: 'text', path: `p${i}.ini`, before: String(i), after: String(i + 1) }, false)
    assert.ok(stack.length <= 200)
  }
  assert.equal(stack.length, 200)
  assert.equal(stack[0].path, 'p150.ini')
  assert.equal(stack.at(-1).path, 'p349.ini')

  const coalesced = []
  for (let i = 0; i < 20; i++) {
    historyMod.pushChange(coalesced, { kind: 'text', path: 'a.ini', before: String(i), after: String(i + 1) }, true)
  }
  assert.equal(coalesced.length, 1)
  assert.equal(coalesced[0].before, '0')
  assert.equal(coalesced[0].after, '20')
})

test('INV-S02: inspectSkin is strictly read-only and never mutates SkinArchive', () => {
  const zip = zipSync({
    'Info.txt': strToU8('Name=Test\nSupportPlatform=A\n'),
    'port/gen.ini': strToU8('[PANEL]\nKEY_NUM=99\n[KEY1]\nVIEW_RECT=0,0,10,10\n'),
    'res/a.til': strToU8('[GLOBAL]\nTILE_NUM=5\n[IMG1]\nSOURCE_RECT=0,0,10,10\n'),
  }, { level: 0 })
  const archive = SkinArchive.open(zip, 'bds')
  const revBefore = archive.revision
  const namesBefore = archive.names()
  const bytesBefore = new Map(namesBefore.map((n) => [n, archive.getBytes(n).slice()]))

  const report = inspectSkin(archive)
  assert.ok(report.changes.length > 0, 'preflight should propose fixable changes')
  assert.equal(archive.revision, revBefore)
  assert.equal(archive.changed.size, 0)
  assert.deepEqual(archive.names(), namesBefore)
  for (const [name, expected] of bytesBefore) {
    assert.deepEqual(archive.getBytes(name), expected)
  }
})

test('INV-S03: Rust safe_source_path, source_target, and drag_file enforce traversal/symlink/reserved-name guards', () => {
  const libRs = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const dragRs = readFileSync(new URL('../src-tauri/src/resource_drag.rs', import.meta.url), 'utf8')
  assert.match(libRs, /fn safe_source_path[\s\S]*Component::Normal\(name\) => !is_reserved_source_name\(name\)/)
  assert.match(libRs, /fn source_target[\s\S]*fs::symlink_metadata\(&target\)[\s\S]*metadata\.file_type\(\)\.is_symlink\(\)/)
  assert.match(dragRs, /fn drag_file[\s\S]*Component::Normal\(_\)[\s\S]*components\.next\(\)\.is_some\(\)[\s\S]*name\.contains\(\['\/', '\\\\', '\\0'\]\)/)
})

test('INV-S04: compactGestureChanges is exact under homogeneous kind per path', () => {
  const record = createGestureHistory()
  const stack = []
  const token = {}
  const frames = ['s0', 's1', 's2', 's3', 's4']
  for (let i = 0; i < frames.length - 1; i++) {
    record(stack, {
      kind: 'batch',
      changes: [
        { kind: 'text', path: 'a.ini', before: frames[i], after: frames[i + 1] },
        { kind: 'bytes', path: 'b.bin', before: new Uint8Array([i]), after: new Uint8Array([i + 1]) },
      ],
    }, token)
  }
  assert.equal(stack.length, 1)
  assert.equal(stack[0].changes.length, 2)
  assert.equal(stack[0].changes[0].before, 's0')
  assert.equal(stack[0].changes[0].after, 's4')
  assert.deepEqual(stack[0].changes[1].before, new Uint8Array([0]))
  assert.deepEqual(stack[0].changes[1].after, new Uint8Array([4]))
})

// ============================================================================
// REGRESSION TESTS FOR FIXED INVARIANTS (INV-S05 .. INV-S10)
// ============================================================================

test('INV-S05 [FIXED]: compactGestureChanges preserves forward and backward replay across mixed text/bytes edits on the same path', () => {
  const record = createGestureHistory()
  const stack = []
  const token = {}
  record(stack, { kind: 'text', path: 'p', before: 'A', after: 'B' }, token)
  record(stack, { kind: 'text', path: 'q', before: '0', after: '1' }, token)
  record(stack, { kind: 'bytes', path: 'p', before: strToU8('B'), after: strToU8('C') }, token)
  record(stack, { kind: 'text', path: 'p', before: 'C', after: 'D' }, token)
  record(stack, { kind: 'text', path: 'p', before: 'D', after: 'E' }, token)
  record(stack, { kind: 'text', path: 'q', before: '1', after: '2' }, token)

  const replay = (changes, side, init) => {
    const state = new Map(init)
    const seq = side === 'before' ? [...changes].reverse() : changes
    for (const ch of seq) {
      const value = ch[side]
      state.set(ch.path, value === undefined ? undefined : ch.kind === 'text' ? value : strFromU8(value))
    }
    return state
  }

  assert.equal(stack.length, 1)
  assert.equal(stack[0].changes.filter((c) => c.path === 'p').length, 3)
  assert.equal(stack[0].changes.filter((c) => c.path === 'q').length, 1)

  const forward = replay(stack[0].changes, 'after', [['p', 'A'], ['q', '0']])
  assert.equal(forward.get('p'), 'E')
  assert.equal(forward.get('q'), '2')

  const backward = replay(stack[0].changes, 'before', [['p', 'E'], ['q', '2']])
  assert.equal(backward.get('p'), 'A')
  assert.equal(backward.get('q'), '0')

  // Creation (bytes undefined -> B) followed by text edit (B -> C), and text edit followed by deletion (bytes -> undefined).
  const stack2 = []
  const token2 = {}
  record(stack2, { kind: 'bytes', path: 'created', before: undefined, after: strToU8('B') }, token2)
  record(stack2, { kind: 'text', path: 'created', before: 'B', after: 'C' }, token2)
  record(stack2, { kind: 'text', path: 'deleted', before: 'X', after: 'Y' }, token2)
  record(stack2, { kind: 'bytes', path: 'deleted', before: strToU8('Y'), after: undefined }, token2)
  const fwd2 = replay(stack2[0].changes, 'after', [['created', undefined], ['deleted', 'X']])
  assert.equal(fwd2.get('created'), 'C')
  assert.equal(fwd2.get('deleted'), undefined)
  const bwd2 = replay(stack2[0].changes, 'before', [['created', 'C'], ['deleted', undefined]])
  assert.equal(bwd2.get('created'), undefined)
  assert.equal(bwd2.get('deleted'), 'X')
})

test('INV-S06 [FIXED]: safePath rejects NUL, control chars, dot/dot-dot, and Windows trailing space/dot segments while accepting valid paths', () => {
  for (const unsafe of [
    'a/b\0c.png',
    'a/\x01b.png',
    'a/\nb.png',
    'a/\rb.png',
    'a/\tb.png',
    'a/\x1fb.png',
    'a/\x7fb.png',
    '.',
    '..',
    'a/./b.png',
    'a/../b.png',
    'a/ . /b.png',
    'a/.. /b.png',
    'a/ ../b.png',
    'a/\t..\t/b.png',
    'a/dir /b.png',
    'a/dir./b.png',
    'a/file.png ',
    'a/file.png.',
    'a/.../b.png',
    '',
    '/abs/path.png',
    '\\abs\\path.png',
    'C:foo.png',
    'C:/foo.png',
  ]) {
    assert.equal(safePath(unsafe), false, `expected safePath(${JSON.stringify(unsafe)}) to be false`)
  }

  for (const valid of [
    'Info.txt',
    'res/a.png',
    'light/skin/port/gen.ini',
    'res/dir/',
    'light/skin/res/my file (1).png',
    'res/.hidden',
    'res/v1.2.3/icon.png',
    'a/b..c/d.png',
  ]) {
    assert.equal(safePath(valid), true, `expected safePath(${JSON.stringify(valid)}) to be true`)
  }
})

test('INV-S07 [FIXED]: operationLogText redacts private paths preceded by colons, brackets, and other delimiters', () => {
  assert.equal(operationLogText('ENOENT:/Users/alice/secret.bds'), 'ENOENT:[private path]')
  assert.equal(operationLogText('{"path":"/home/bob/skin.bds"}'), '{"path":"[private path]"}')
  assert.equal(operationLogText('error:C:\\Users\\alice\\secret.bds'), 'error:[private path]')
  assert.equal(operationLogText('读取失败：/Users/alice/secret.bds'), '读取失败：[private path]')
  assert.equal(operationLogText('fn@/tmp/work/secret.bds'), 'fn@[private path]')
  for (const sample of [
    '[/Users/alice/secret.bds]',
    '{path:/var/secret.bds}',
    'a,/Users/alice/secret.bds',
    'ENOENT:\\\\?\\C:\\Users\\alice\\secret.bds',
  ]) {
    const out = operationLogText(sample)
    assert.ok(!out.includes('alice') && !out.includes('secret.bds'), `path leaked in: ${out}`)
  }
  assert.equal(operationLogText('ENOENT: failed'), 'ENOENT: failed')
  assert.equal(operationLogText('commit@https://example.test/src/archive-io.ts:15:3'), 'commit@[origin]/src/archive-io.ts:15:3')
})

test('INV-S08 [FIXED]: inspectSkin flags non-numeric TILE_NUM and KEY_NUM with gaps', () => {
  const zip = zipSync({
    'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
    'port/gen.ini': strToU8('[PANEL]\nKEY_NUM=3e0\n[KEY1]\n[KEY3]\n'),
    'res/a.til': strToU8('[GLOBAL]\nTILE_NUM=abc\n[IMG1]\nSOURCE_RECT=0,0,10,10\n[IMG3]\nSOURCE_RECT=0,0,10,10\n'),
  }, { level: 0 })
  const report = inspectSkin(SkinArchive.open(zip, 'bds'))
  assert.equal(report.issues.length, 2)
  for (const [file, key] of [['res/a.til', 'TILE_NUM'], ['port/gen.ini', 'KEY_NUM']]) {
    const issue = report.issues.find(issue => issue.location.endsWith(file))
    assert.ok(issue?.message.includes(key))
    assert.equal(issue.fixable, false)
  }
  assert.deepEqual(report.changes, [])
})

test('INV-S09 [FIXED]: imageRenameChanges updates all matching duplicate BDS style keys without corrupting unrelated entries', () => {
  const pngA = encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) })
  const pngB = encodePng({ width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) })
  const makeArchive = (cssText) => SkinArchive.open(zipSync({
    'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
    'port/gen.ini': strToU8('[PANEL]\n'),
    'res/old.png': pngA,
    'res/other.png': pngB,
    'res/default.css': strToU8(cssText),
  }, { level: 0 }), 'bds')

  const css1 = imageRenameChanges(makeArchive('[STYLE1]\nNM_IMG=other,1\nNM_IMG=old,1\n'), 'light/skin/res/old.png', 'renamed.png')
    .find((c) => c.path.endsWith('default.css'))
  assert.equal(css1.after, '[STYLE1]\nNM_IMG=other,1\nNM_IMG=renamed,1\n')

  const css2 = imageRenameChanges(makeArchive('[STYLE1]\nNM_IMG=old,1\nNM_IMG=other,1\n'), 'light/skin/res/old.png', 'renamed.png')
    .find((c) => c.path.endsWith('default.css'))
  assert.equal(css2.after, '[STYLE1]\nNM_IMG=renamed,1\nNM_IMG=other,1\n')

  const css3 = imageRenameChanges(makeArchive('[STYLE1]\nNM_IMG=old,1\nNM_IMG=old,2\nHL_IMG=other,1\nHL_IMG=old,3\n'), 'light/skin/res/old.png', 'renamed.png')
    .find((c) => c.path.endsWith('default.css'))
  assert.equal(css3.after, '[STYLE1]\nNM_IMG=renamed,1\nNM_IMG=renamed,2\nHL_IMG=other,1\nHL_IMG=renamed,3\n')
})

test('INV-S10 [FIXED]: TS MAX_FILES matches Rust MAX_SOURCE_FILES', () => {
  const libRs = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const match = libRs.match(/const MAX_SOURCE_FILES:\s*usize\s*=\s*(\d+);/)
  assert.ok(match)
  const rustMax = Number(match[1])
  assert.equal(MAX_FILES, 5000)
  assert.equal(MAX_FILES, rustMax)
})

test('INV-S07 中文描述紧接本地路径时仍脱敏，保留网址中的同名路径', () => {
  for (const path of ['/Users/alice/secret.bds', 'C:\\Users\\alice\\secret.bds']) {
    assert.equal(operationLogText(`读取失败，路径为${path}`), '读取失败，路径为[private path]')
  }
  assert.equal(operationLogText('https://example.test/data/images'), '[origin]/data/images')
})

test('INV-S08 从零开始编号也应报告非数字声明且不自动改写', () => {
  const archive = SkinArchive.open(zipSync({
    'Info.txt': strToU8('Name=Example'),
    'port/gen.ini': strToU8('[PANEL]\nKEY_NUM=3e0\n[KEY0]\n[KEY2]\n'),
    'res/a.til': strToU8('[GLOBAL]\nTILE_NUM=abc\n[IMG0]\nSOURCE_RECT=0,0,10,10\n[IMG2]\nSOURCE_RECT=0,0,10,10\n'),
  }), 'bds')
  const { issues, changes } = inspectSkin(archive)
  for (const key of ['TILE_NUM', 'KEY_NUM']) assert.ok(issues.some(issue => issue.message.includes(key) && !issue.fixable))
  assert.deepEqual(changes, [])
})
