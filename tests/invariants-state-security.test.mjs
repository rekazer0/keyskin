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
// PROVEN INVARIANTS (INV-S01 .. INV-S04)
// ============================================================================

test('INV-S01 [PROVEN]: pushChange/trimHistory strictly enforce stack.length <= 200 and coalescing telescopes', () => {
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

test('INV-S02 [PROVEN]: inspectSkin is strictly read-only and never mutates SkinArchive', () => {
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

test('INV-S03 [PROVEN]: Rust safe_source_path, source_target, and drag_file enforce traversal/symlink/reserved-name guards', () => {
  const libRs = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const dragRs = readFileSync(new URL('../src-tauri/src/resource_drag.rs', import.meta.url), 'utf8')
  assert.match(libRs, /fn safe_source_path[\s\S]*Component::Normal\(name\) => !is_reserved_source_name\(name\)/)
  assert.match(libRs, /fn source_target[\s\S]*fs::symlink_metadata\(&target\)[\s\S]*metadata\.file_type\(\)\.is_symlink\(\)/)
  assert.match(dragRs, /fn drag_file[\s\S]*Component::Normal\(_\)[\s\S]*components\.next\(\)\.is_some\(\)[\s\S]*name\.contains\(\['\/', '\\\\', '\\0'\]\)/)
})

test('INV-S04 [PROVEN]: compactGestureChanges is exact under homogeneous kind per path', () => {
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
// REFUTED INVARIANTS — DOCUMENTED COUNTEREXAMPLES (INV-S05 .. INV-S10)
// ============================================================================

test('INV-S05 [COUNTEREXAMPLE]: compactGestureChanges corrupts forward replay on mixed text/bytes for same path', () => {
  const record = createGestureHistory()
  const stack = []
  const token = {}
  record(stack, { kind: 'text', path: 'p', before: 'A', after: 'B' }, token)
  record(stack, { kind: 'bytes', path: 'p', before: strToU8('B'), after: strToU8('C') }, token)
  record(stack, { kind: 'text', path: 'p', before: 'C', after: 'D' }, token)
  let replayed = 'A'
  for (const ch of stack[0].changes) {
    replayed = ch.kind === 'text' ? ch.after : strFromU8(ch.after)
  }
  assert.equal(replayed, 'C') // Should be 'D'
})

test('INV-S06 [COUNTEREXAMPLE]: safePath permits NUL byte injection and Windows trailing-space dot-dot', () => {
  assert.equal(safePath('a/b\0c.png'), true)
  assert.equal(safePath('a/.. /b.png'), true)
})

test('INV-S07 [COUNTEREXAMPLE]: operationLogText leaks private paths preceded by colon or bracket', () => {
  const leaked = operationLogText('ENOENT:/Users/alice/secret.bds')
  assert.ok(leaked.includes('/Users/alice/secret.bds'))
})

test('INV-S08 [COUNTEREXAMPLE]: inspectSkin misses non-numeric TILE_NUM when IMG sections are non-contiguous', () => {
  const zip = zipSync({
    'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
    'port/gen.ini': strToU8('[PANEL]\n'),
    'res/a.til': strToU8('[GLOBAL]\nTILE_NUM=abc\n[IMG1]\nSOURCE_RECT=0,0,10,10\n[IMG3]\nSOURCE_RECT=0,0,10,10\n'),
  }, { level: 0 })
  const report = inspectSkin(SkinArchive.open(zip, 'bds'))
  assert.deepEqual(report.issues, [])
})

test('INV-S09 [COUNTEREXAMPLE]: imageRenameChanges overwrites wrong key and leaves dangling reference on duplicate BDS style keys', () => {
  const zip = zipSync({
    'Info.txt': strToU8('Name=T\nSupportPlatform=A\n'),
    'port/gen.ini': strToU8('[PANEL]\n'),
    'res/old.png': encodePng({ width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }),
    'res/other.png': encodePng({ width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) }),
    'res/default.css': strToU8('[STYLE1]\nNM_IMG=other,1\nNM_IMG=old,1\n'),
  }, { level: 0 })
  const archive = SkinArchive.open(zip, 'bds')
  const changes = imageRenameChanges(archive, 'light/skin/res/old.png', 'renamed.png')
  const css = changes.find((c) => c.path.endsWith('default.css'))
  assert.equal(css.after, '[STYLE1]\nNM_IMG=renamed,1\nNM_IMG=old,1\n')
})

test('INV-S10 [COUNTEREXAMPLE]: TS MAX_FILES (5000) exceeds Rust MAX_SOURCE_FILES (4096)', () => {
  const libRs = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const match = libRs.match(/const MAX_SOURCE_FILES:\s*usize\s*=\s*(\d+);/)
  assert.ok(match)
  const rustMax = Number(match[1])
  assert.equal(MAX_FILES, 5000)
  assert.equal(rustMax, 4096)
  assert.ok(MAX_FILES > rustMax)
})
