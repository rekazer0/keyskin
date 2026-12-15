/**
 * Property-based tests for INI parsing/serialization, trailing notes, duplicate-key priority,
 * BOM/CRLF preservation, text noise stripping, and XML plist parsing.
 * Covers bug family:
 * - INI-PARSE-03 (7 commits): 733189fd, 8cdf2e3b, 300aaa94, bef501ca, 281e6641, 01eb068d, ae6c46fb
 */
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { IniDocument, layerSlots } from '../src/ini.ts'
import { decodeSkinText, withoutTextNoise } from '../src/skin-text.ts'
import { parseXmlPlist } from '../src/xml-plist.ts'
import { cloneJson } from '../src/clone-json.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const INI_PARSE_COMMITS = [
  '733189fdb59d5645f8c90c025873113baa5cc62c',
  '8cdf2e3b47533ac11e379a99cb21f6fff78c66e0',
  '300aaa9478d5a7a7e7aab17c9e6500c0b509d6ba',
  'bef501ca7103f3ce1c261b1e15b1cc56a2e5bf60',
  '281e6641f6abdac063b78af128ec0c16ea513afb',
  '01eb068db8a5e22f7d68ea4ac571f8dda3717b92',
  'ae6c46fb670483b0840f85d1c673b278467669ac',
]

// ---------------------------------------------------------------------------
// INI-PARSE-03 invariants
// ---------------------------------------------------------------------------

propertyTest(
  'IniDocument.parse -> toString is byte-for-byte lossless including BOM, CRLF/LF, and trailing notes',
  fc.oneOf(fc.iniDoc({ allowBom: true, allowNotes: true }), fc.string({ maxLength: 60 })),
  (source) => {
    for (const policy of ['first', 'last']) {
      const doc = IniDocument.parse(source, policy)
      assert.equal(doc.toString(), source)
    }
  },
  { runs: 100, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'section headers with trailing Chinese notes register the section and own subsequent keys',
  fc.record({
    sec: fc.ident({ minLength: 1, maxLength: 10 }),
    note: fc.constantFrom('上档', ' 符号', ' ; comment', '  空格备注', ' # note'),
    key: fc.ident({ minLength: 1, maxLength: 10 }),
    val: fc.ascii({ minLength: 1, maxLength: 12, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_' }),
    eol: fc.constantFrom('\n', '\r\n'),
  }),
  ({ sec, note, key, val, eol }) => {
    const src = `[${sec}]${note}${eol}${key}=${val}${eol}`
    const doc = IniDocument.parse(src)
    assert.deepEqual(doc.sections(), [sec])
    assert.equal(doc.get(sec, key), val)
    assert.equal(doc.toString(), src)
  },
  { runs: 60, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'set() inserts new keys above trailing blank separator lines and preserves leading BOM',
  fc.record({
    bom: fc.boolean(),
    blanks: fc.integer(0, 3),
    eol: fc.constantFrom('\n', '\r\n'),
    val: fc.ident({ minLength: 1, maxLength: 8 }),
  }),
  ({ bom, blanks, eol, val }) => {
    const src = `${bom ? '\uFEFF' : ''}[A]${eol}X=1${eol}${eol.repeat(blanks)}[B]${eol}Y=2${eol}`
    const doc = IniDocument.parse(src)
    assert.equal(doc.set('A', 'Z', val), true)
    const expected = `${bom ? '\uFEFF' : ''}[A]${eol}X=1${eol}Z=${val}${eol}${eol.repeat(blanks)}[B]${eol}Y=2${eol}`
    assert.equal(doc.toString(), expected)
  },
  { runs: 60, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'IniDocument parse cache isolates independent mutations across instances',
  fc.record({
    docText: fc.iniDoc({ maxSections: 5 }),
    section: fc.ident({ minLength: 1, maxLength: 8 }),
    key: fc.ident({ minLength: 1, maxLength: 8 }),
    val: fc.ascii({ minLength: 0, maxLength: 12, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_' }),
  }),
  ({ docText, section, key, val }) => {
    const a = IniDocument.parse(docText)
    const b = IniDocument.parse(docText)
    a.appendSection(section, [{ key, value: val }])
    a.sections().push('POISON')
    assert.equal(b.toString(), docText)
    assert.ok(!a.sections().includes('POISON'))
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'IniDocument state machine: indexed get/set/remove/append/removeSections match fresh re-parse under both policies',
  fc.record({
    initial: fc.iniDoc({ maxSections: 4, maxEntries: 4 }),
    policy: fc.constantFrom('first', 'last'),
    ops: fc.array(
      fc.oneOf(
        fc.record({
          op: fc.constant('set'),
          section: fc.constantFrom('PANEL', 'STYLE1', 'STYLE2', 'KEY1', 'KEY2', 'NEWSEC'),
          key: fc.constantFrom('A', 'B', 'SHOW', 'NM_IMG'),
          value: fc.ascii({ minLength: 0, maxLength: 12, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_- \t' }),
        }),
        fc.record({
          op: fc.constant('remove'),
          section: fc.constantFrom('PANEL', 'STYLE1', 'STYLE2', 'KEY1', 'KEY2'),
          key: fc.constantFrom('A', 'B', 'SHOW', 'NM_IMG'),
        }),
        fc.record({
          op: fc.constant('append'),
          section: fc.constantFrom('STYLE1', 'STYLE2', 'KEY4', 'KEY5', 'EXTRA'),
          entries: fc.array(
            fc.record({
              key: fc.constantFrom('A', 'B', 'SHOW', 'NM_IMG'),
              value: fc.ascii({ minLength: 0, maxLength: 10, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_ \t' }),
            }),
            { minLength: 0, maxLength: 3 },
          ),
        }),
        fc.record({
          op: fc.constant('removeSections'),
          sections: fc.array(fc.constantFrom('PANEL', 'STYLE1', 'KEY1', 'EXTRA'), { minLength: 1, maxLength: 2 }),
        }),
      ),
      { minLength: 1, maxLength: 12 },
    ),
  }),
  ({ initial, policy, ops }) => {
    const doc = IniDocument.parse(initial, policy)
    for (const step of ops) {
      if (step.op === 'set') doc.set(step.section, step.key, step.value)
      else if (step.op === 'remove') doc.remove(step.section, step.key)
      else if (step.op === 'append') doc.appendSection(step.section, step.entries)
      else if (step.op === 'removeSections') doc.removeSections(step.sections)

      const reparsed = IniDocument.parse(doc.toString(), policy)
      assert.deepEqual(doc.sections(), reparsed.sections())
      assert.deepEqual([...doc.sectionSet()], [...reparsed.sectionSet()])
      assert.deepEqual(doc.entries(), reparsed.entries())
      for (const sec of reparsed.sections()) {
        assert.equal(doc.hasSection(sec), true)
        assert.deepEqual(doc.entries(sec), reparsed.entries(sec))
        for (const entry of reparsed.entries(sec)) {
          assert.equal(doc.get(sec, entry.key), reparsed.get(sec, entry.key))
        }
      }
    }
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'IniDocument.renumberSections produces contiguous indices and preserves section values',
  fc.record({
    prefix: fc.constantFrom('KEY', 'IMG', 'STYLE'),
    order: fc.constantFrom('index', 'file'),
    indices: fc.uniqueArray(fc.integer(0, 40), { minLength: 1, maxLength: 8 }),
  }),
  ({ prefix, order, indices }) => {
    const lines = indices.map((n) => `[${prefix}${n}]\nID=${n}\n`).join('')
    const doc = IniDocument.parse(lines)
    const renamed = doc.renumberSections(prefix, order)
    const after = doc.sections()
    assert.equal(after.length, indices.length)

    const expectedStart = order === 'file' ? 1 : Math.min(1, Math.min(...indices))
    const actualNumbers = after.map((s) => Number(s.slice(prefix.length))).sort((a, b) => a - b)
    for (let i = 0; i < actualNumbers.length; i++) {
      assert.equal(actualNumbers[i], expectedStart + i)
    }
    for (const oldIdx of indices) {
      const oldName = `${prefix}${oldIdx}`
      const newName = renamed.get(oldName) ?? oldName
      assert.equal(doc.get(newName, 'ID'), String(oldIdx))
    }
    assert.deepEqual(IniDocument.parse(doc.toString()).sections(), after)
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'IniDocument.mergedStyleText eliminates duplicate STYLE sections while preserving winning values under both policies',
  fc.record({
    policy: fc.constantFrom('first', 'last'),
    blocks: fc.array(
      fc.record({
        id: fc.integer(1, 4),
        entries: fc.array(
          fc.record({
            key: fc.constantFrom('NM_IMG', 'HL_IMG', 'SHOW', 'FONT_COLOR'),
            val: fc.ascii({ minLength: 1, maxLength: 8, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,' }),
          }),
          { minLength: 1, maxLength: 3 },
        ),
      }),
      { minLength: 2, maxLength: 8 },
    ),
  }),
  ({ policy, blocks }) => {
    const text = blocks
      .map((b) => `[STYLE${b.id}]\n` + b.entries.map((e) => `${e.key}=${e.val}`).join('\n') + '\n')
      .join('')
    const doc = IniDocument.parse(text, policy)
    const finalText = doc.mergedStyleText() ?? text
    const asFirst = IniDocument.parse(finalText, 'first')
    const asLast = IniDocument.parse(finalText, 'last')
    for (const sec of doc.sections()) {
      for (const entry of doc.entries(sec)) {
        const expected = doc.get(sec, entry.key)
        assert.equal(asFirst.get(sec, entry.key), expected)
        assert.equal(asLast.get(sec, entry.key), expected)
      }
    }
    assert.equal(IniDocument.parse(finalText, policy).mergedStyleText(), undefined)
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'IniDocument.mergedIniText(true) eliminates duplicate BDS sections (including replacing ANIM blocks) so first/last/bds agree',
  fc.array(
    fc.record({
      kind: fc.constantFrom('ANIM', 'STYLE', 'KEY'),
      id: fc.integer(1, 3),
      entries: fc.array(
        fc.record({
          key: fc.constantFrom('TYPE', 'BUILD_LIST', 'FROM', 'TO', 'VIEW_RECT'),
          val: fc.ascii({ minLength: 1, maxLength: 8, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,' }),
        }),
        { minLength: 1, maxLength: 3 },
      ),
    }),
    { minLength: 2, maxLength: 10 },
  ),
  (blocks) => {
    const text = blocks
      .map((b) => `[${b.kind}${b.id}]\n` + b.entries.map((e) => `${e.key}=${e.val}`).join('\n') + '\n')
      .join('')
    const doc = IniDocument.parse(text, 'bds')
    const finalText = doc.mergedIniText(true) ?? text
    const asFirst = IniDocument.parse(finalText, 'first')
    const asBds = IniDocument.parse(finalText, 'bds')
    for (const sec of doc.sections()) {
      for (const entry of doc.entries(sec)) {
        const expected = doc.get(sec, entry.key)
        assert.equal(asFirst.get(sec, entry.key), expected)
        assert.equal(asBds.get(sec, entry.key), expected)
      }
      for (const entry of asFirst.entries(sec)) {
        assert.equal(entry.value, doc.get(sec, entry.key))
      }
    }
    assert.equal(IniDocument.parse(finalText, 'bds').mergedIniText(true), undefined)
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'layerSlots preserves exact comma-slot count and fills empty tokens with "0"',
  fc.array(fc.oneOf(fc.constant(''), fc.constant('  '), fc.ident({ minLength: 1, maxLength: 6 })), { minLength: 0, maxLength: 8 }),
  (tokens) => {
    const joined = tokens.join(',')
    const slots = layerSlots(joined)
    if (!joined.trim()) {
      assert.deepEqual(slots, [])
    } else {
      assert.equal(slots.length, tokens.length)
      for (let i = 0; i < tokens.length; i++) {
        assert.equal(slots[i], tokens[i].trim() || '0')
      }
    }
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

propertyTest(
  'decodeSkinText round-trips UTF-8 strings and withoutTextNoise strips FF FE prefix & trailing NULs',
  fc.record({
    text: fc.unicode({ minLength: 1, maxLength: 32, noControl: true }),
    addPrefix: fc.boolean(),
    nulPad: fc.integer(0, 8),
  }),
  ({ text, addPrefix, nulPad }) => {
    const body = strToU8(text)
    assert.equal(decodeSkinText(body), text)
    assert.equal(decodeSkinText(strToU8('\uFEFF' + text)), text)
    const buf = new Uint8Array((addPrefix ? 2 : 0) + body.length + nulPad)
    if (addPrefix) {
      buf[0] = 0xff
      buf[1] = 0xfe
    }
    buf.set(body, addPrefix ? 2 : 0)
    const cleaned = withoutTextNoise(buf)
    if (!addPrefix && nulPad === 0) assert.equal(cleaned, undefined)
    else assert.equal(decodeSkinText(cleaned), text)
  },
  { runs: 80, sync: true, family: 'INI-PARSE-03', commits: INI_PARSE_COMMITS },
)

// ---------------------------------------------------------------------------
// XML Plist parser & cloneJson invariants
// ---------------------------------------------------------------------------

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function serializePlistValue(val) {
  if (typeof val === 'boolean') return val ? '<true/>' : '<false/>'
  if (typeof val === 'number') return Number.isInteger(val) ? `<integer>${val}</integer>` : `<real>${val}</real>`
  if (typeof val === 'string') return `<string>${escapeXml(val)}</string>`
  if (Array.isArray(val)) return `<array>${val.map(serializePlistValue).join('')}</array>`
  return `<dict>${Object.entries(val).map(([k, v]) => `<key>${escapeXml(k)}</key>${serializePlistValue(v)}`).join('')}</dict>`
}

const plistScalarArb = fc.oneOf(
  fc.boolean(),
  fc.integer(-100000, 100000),
  fc.ascii({ minLength: 1, maxLength: 16, charset: 'abcdefghijklmnopqrstuvwxyz0123456789_-&<>"\'/' }).map((s) => s.trim() || 'x'),
)

const plistValueArb = fc.oneOf(
  plistScalarArb,
  fc.array(plistScalarArb, { minLength: 0, maxLength: 5 }),
  fc.dict(fc.ident({ minLength: 1, maxLength: 10 }), plistScalarArb, { minLength: 0, maxLength: 5 }),
)

propertyTest(
  'parseXmlPlist round-trips structured XML plists including entities and comments',
  fc.record({ value: plistValueArb, includeComment: fc.boolean() }),
  ({ value, includeComment }) => {
    const comment = includeComment ? '<!-- generated plist comment -->' : ''
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist>\n<plist version="1.0">${comment}${serializePlistValue(value)}</plist>`
    assert.deepEqual(parseXmlPlist(strToU8(xml)), value)
  },
  { runs: 80, sync: true },
)

propertyTest(
  'cloneJson produces deep-equal isolated copies for arbitrary JSON values',
  fc.oneOf(
    fc.integer(),
    fc.boolean(),
    fc.string({ maxLength: 20, noControl: true }),
    fc.array(fc.oneOf(fc.integer(), fc.boolean(), fc.ascii({ maxLength: 8 })), { maxLength: 6 }),
    fc.dict(fc.ident({ minLength: 1, maxLength: 8 }), fc.oneOf(fc.integer(), fc.boolean(), fc.ascii({ maxLength: 8 })), { maxLength: 6 }),
  ),
  (val) => {
    const copy = cloneJson(val)
    assert.deepEqual(copy, val)
    if (copy && typeof copy === 'object') assert.notEqual(copy, val)
  },
  { runs: 60, sync: true },
)
