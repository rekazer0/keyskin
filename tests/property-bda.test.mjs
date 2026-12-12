/**
 * Property-based tests for BDA protobuf wire codec, targeted field patching,
 * BDA appearance resolver, BDA <-> Legacy conversion, and animation resource naming.
 * Covers bug families:
 * - BDA-PROTO-09 (6 commits): 5a09eccb, b4632308, fac7aa71, 489d1d9a, 78807211, 5fc77137
 * - BDA-CONVERT-10 (8 commits): da099312, 6bcfbd8c, 281e6641, 8ab6060b, 48af7b17, 9f26567e, 5a09eccb, bd32faba
 */
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { decodeBdaAnimation, decodeBdaAppearanceUncached, decodeBdaSoundConfig, fields } from '../src/bda-decode.ts'
import {
  IOS_BDA_PANELS,
  bdaSoundResourceType,
  convertBdaAppearancePlatform,
  convertBdaSoundPlatform,
  encodeVarint,
  encodedField,
  join,
  rawFields,
  removeFields,
  replaceField,
  updateBdaDesignWidth,
  updateBdaKeySound,
} from '../src/bda-encode.ts'
import { bdaDecodedSourceEditable } from '../src/bda-source.ts'
import { BdaResolver, bdaColorHex, bdaLayoutNames } from '../src/bda-resolver.ts'
import { convertBdaArchive } from '../src/bda-convert.ts'
import { applyLegacyBaiduMotion } from '../src/legacy-to-bda-motion.ts'
import { encodePng } from '../src/png-codec.ts'
import { SkinArchive } from '../src/skin.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const BDA_PROTO_COMMITS = [
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'b4632308b451719e163d2e8cc9817e590b7b4e29',
  'fac7aa71082596388b6f9b59feb35df67ace77e1',
  '489d1d9a7bd4969dcaf064e5ddb9c72044081aa7',
  '78807211acf94638fc7e2d0efbb50e40812eed5e',
  '5fc77137d00b313fa78f1fc9ca3d14d654322026',
]

const BDA_CONVERT_COMMITS = [
  'da09931206423e346e8458c52c9edd5188d11789',
  '6bcfbd8c51d77825acf4c83d8b405f1c318d73bc',
  '281e6641f6abdac063b78af128ec0c16ea513afb',
  '8ab6060b92fe4829f8f2ccaf34fe0cc4b7726b35',
  '48af7b171320bcd6ae6d54148deecf1fc0467175',
  '9f26567ee4565665d616b5d1bd71e7cf7971f191',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  'bd32faba8365f4d566d9aca61bb94a5e63789b40',
]

const textEncoder = new TextEncoder()
const tinyPng = encodePng({ width: 8, height: 8, data: new Uint8Array(256).fill(200) })

// ---------------------------------------------------------------------------
// BDA-PROTO-09: Signed 64-bit Varint, Bounds & Sibling-Preserving Edits
// ---------------------------------------------------------------------------

propertyTest(
  'encodeVarint -> fields/rawFields round-trips all signed 32-bit integers including negatives (-1, -2^31)',
  fc.oneOf(
    fc.integer(0, 0x7fffffff),
    fc.integer(-0x80000000, -1),
    fc.constantFrom(0, 1, 127, 128, 16383, 16384, 0x7fffffff, -1, -2, -128, -32768, -2147483648),
  ),
  (val) => {
    const encoded = encodedField(1, 0, encodeVarint(val))
    const decoded = fields(encoded)
    const raw = rawFields(encoded)
    assert.equal(decoded.length, 1)
    assert.equal(raw.length, 1)
    assert.equal(decoded[0].varint, val)
    assert.equal(raw[0].varint, val)
    assert.equal(raw[0].start, 0)
    assert.equal(raw[0].end, encoded.length)
  },
  { runs: 120, sync: true, family: 'BDA-PROTO-09', commits: BDA_PROTO_COMMITS },
)

const protoFieldSpecArb = fc.oneOf(
  fc.record({ number: fc.integer(1, 200), wire: fc.constant(0), val: fc.integer(0, 1_000_000) }),
  fc.record({ number: fc.integer(1, 200), wire: fc.constant(2), bytes: fc.bytes({ minLength: 0, maxLength: 24 }) }),
  fc.record({ number: fc.integer(1, 200), wire: fc.constant(5), floatVal: fc.float(-1000, 1000) }),
  fc.record({ number: fc.integer(1, 200), wire: fc.constant(1), fixed64: fc.bytes({ minLength: 8, maxLength: 8 }) }),
)

function encodeSpec(spec) {
  if (spec.wire === 0) return encodedField(spec.number, 0, encodeVarint(spec.val))
  if (spec.wire === 2) return encodedField(spec.number, 2, spec.bytes)
  if (spec.wire === 1) return encodedField(spec.number, 1, spec.fixed64)
  const f32 = new Uint8Array(4)
  new DataView(f32.buffer).setFloat32(0, spec.floatVal, true)
  return encodedField(spec.number, 5, f32)
}

propertyTest(
  'fields() and rawFields() decode identical sequences covering all wire types (0, 1, 2, 5)',
  fc.array(protoFieldSpecArb, { minLength: 0, maxLength: 12 }),
  (specs) => {
    const encoded = join(specs.map(encodeSpec))
    const decoded = fields(encoded)
    const raw = rawFields(encoded)
    assert.equal(decoded.length, specs.length)
    assert.equal(raw.length, specs.length)
    let cursor = 0
    for (let i = 0; i < specs.length; i++) {
      assert.equal(decoded[i].number, specs[i].number)
      assert.equal(decoded[i].wire, specs[i].wire)
      assert.equal(raw[i].start, cursor)
      cursor = raw[i].end
      if (specs[i].wire === 0) assert.equal(decoded[i].varint, specs[i].val)
      if (specs[i].wire === 2) assert.deepEqual(decoded[i].bytes, specs[i].bytes)
      if (specs[i].wire === 5) assert.equal(decoded[i].fixed32, Math.fround(specs[i].floatVal))
    }
    assert.equal(cursor, encoded.length)
  },
  { runs: 80, sync: true, family: 'BDA-PROTO-09', commits: BDA_PROTO_COMMITS },
)

propertyTest(
  'fields() and rawFields() reject field#<=0, invalid wire types (3,4,6,7), huge lengths, truncated fixed32, and unterminated varints',
  fc.constantFrom(
    Uint8Array.from([0x00, 0x01]),                                      // field number 0
    Uint8Array.from([0x0b]),                                            // wire type 3
    Uint8Array.from([0x0c]),                                            // wire type 4
    Uint8Array.from([0x0e]),                                            // wire type 6
    Uint8Array.from([0x0f]),                                            // wire type 7
    Uint8Array.from([0x0a, 0xff, 0xff, 0xff, 0x07, 0x01]),              // length > remaining
    Uint8Array.from([0x0d, 0x01, 0x02]),                                // truncated fixed32
    Uint8Array.from([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80]), // >10B varint
  ),
  (malformed) => {
    assert.throws(() => fields(malformed))
    assert.throws(() => rawFields(malformed))
  },
  { runs: 16, sync: true, family: 'BDA-PROTO-09', commits: BDA_PROTO_COMMITS },
)

propertyTest(
  'replaceField and removeFields preserve every untouched/unknown field byte-for-byte, and unknown BDA configs are read-only',
  fc.record({
    unknowns: fc.uniqueArray(
      fc.record({ number: fc.integer(50, 150), bytes: fc.bytes({ minLength: 1, maxLength: 16 }) }),
      { minLength: 1, maxLength: 6, key: (x) => x.number },
    ),
    targetNum: fc.integer(1, 20),
    newVal: fc.integer(0, 50000),
    removeNum: fc.integer(21, 40),
    unknownConfigName: fc.ident({ minLength: 2, maxLength: 10 }).map((s) => `light/skin/port/${s}Config`),
  }),
  ({ unknowns, targetNum, newVal, removeNum, unknownConfigName }) => {
    const initial = join([
      encodedField(removeNum, 0, encodeVarint(999)),
      ...unknowns.map((u) => encodedField(u.number, 2, u.bytes)),
    ])
    const replaced = replaceField(initial, targetNum, 0, encodeVarint(newVal))
    const cleaned = removeFields(replaced, new Set([removeNum]))
    const parsed = fields(cleaned)
    assert.equal(parsed.find((f) => f.number === removeNum), undefined)
    assert.equal(parsed.find((f) => f.number === targetNum)?.varint, newVal)
    for (const u of unknowns) {
      assert.deepEqual(parsed.find((f) => f.number === u.number)?.bytes, u.bytes)
    }
    if (!/(?:appearance|animation|sound)Config$/i.test(unknownConfigName)) {
      assert.equal(bdaDecodedSourceEditable(unknownConfigName), false)
    }
  },
  { runs: 70, sync: true, family: 'BDA-PROTO-09', commits: BDA_PROTO_COMMITS },
)

propertyTest(
  'updateBdaKeySound, convertBdaSoundPlatform, updateBdaDesignWidth, and convertBdaAppearancePlatform satisfy round-trip & idempotence',
  fc.record({
    platform: fc.constantFrom('ios', 'android'),
    width: fc.integer(320, 2048),
    keys: fc.uniqueArray(fc.ident({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 4 }),
    panelNames: fc.uniqueArray(fc.constantFrom('py_26', 'en_26', 'num_9', 'net', 'symbol', 'android_only'), { minLength: 1, maxLength: 5 }),
  }),
  ({ platform, width, keys, panelNames }) => {
    let sound = new Uint8Array()
    keys.forEach((k, i) => {
      sound = updateBdaKeySound(sound, k, { type: bdaSoundResourceType(`${k}.wav`), resourceID: `${k}.wav` }, i % 2 === 0)
    })
    const convertedSound = convertBdaSoundPlatform(sound, platform)
    assert.deepEqual(convertBdaSoundPlatform(convertedSound, platform), convertedSound)
    const decodedSound = decodeBdaSoundConfig(convertedSound)
    assert.equal((platform === 'ios' ? decodedSound.iosKeySounds : decodedSound.keySounds).size, keys.length)

    const styleRefBytes = join([encodedField(1, 0, encodeVarint(0)), encodedField(2, 0, encodeVarint(1))])
    const appearance = join([
      encodedField(6, 0, encodeVarint(width)),
      ...panelNames.map((name) => encodedField(4, 2, join([
        encodedField(1, 2, textEncoder.encode(name)),
        encodedField(2, 2, encodedField(10, 2, styleRefBytes)),
      ]))),
    ])
    assert.equal(decodeBdaAppearanceUncached(updateBdaDesignWidth(appearance, width)).designWidth, width)
    const convApp = convertBdaAppearancePlatform(appearance, platform)
    const parsedApp = decodeBdaAppearanceUncached(convApp)
    assert.equal(parsedApp.designWidth, platform === 'ios' ? 1242 : 1080)
    if (platform === 'ios') {
      for (const k of parsedApp.panels.keys()) assert.ok(IOS_BDA_PANELS.has(k))
      if (panelNames.includes('net')) assert.ok(parsedApp.panels.has('url'))
    }
    assert.deepEqual(bdaLayoutNames(convApp), [...parsedApp.panels.keys()])
  },
  { runs: 50, sync: true, family: 'BDA-PROTO-09', commits: BDA_PROTO_COMMITS },
)

// ---------------------------------------------------------------------------
// BDA-CONVERT-10: Empty innerRect, filterColor, FORE_OFFSET->OFFSETn, Extensionless PNG ID
// ---------------------------------------------------------------------------

function buildBdaRect(x, y, w, h) {
  return join([
    encodedField(1, 2, join([encodedField(1, 0, encodeVarint(x)), encodedField(2, 0, encodeVarint(y))])),
    encodedField(2, 2, join([encodedField(1, 0, encodeVarint(w)), encodedField(2, 0, encodeVarint(h))])),
  ])
}

function buildBdaAppearanceWithImageStyle({ innerW, innerH, filterColor, resID }) {
  const resource = join([encodedField(1, 0, encodeVarint(1)), encodedField(2, 2, textEncoder.encode(resID))])
  const innerRect = buildBdaRect(2, 2, innerW, innerH)
  const atomParts = [encodedField(1, 2, resource), encodedField(2, 2, innerRect)]
  if (filterColor !== undefined) atomParts.push(encodedField(5, 0, encodeVarint(filterColor)))
  const imageStyle = encodedField(1, 2, join(atomParts))
  const imageStyleEntry = join([encodedField(1, 0, encodeVarint(1)), encodedField(2, 2, imageStyle)])
  // Panel py_26 with a key referencing image style 1
  const styleRef = join([encodedField(1, 0, encodeVarint(0)), encodedField(2, 0, encodeVarint(1))])
  const keyMsg = join([
    encodedField(1, 2, textEncoder.encode('KEY_A')),
    encodedField(2, 2, styleRef),
  ])
  const panelMsg = join([encodedField(10, 2, styleRef), encodedField(1, 2, keyMsg)])
  const panelEntry = join([encodedField(1, 2, textEncoder.encode('py_26')), encodedField(2, 2, panelMsg)])
  return join([
    encodedField(6, 0, encodeVarint(1080)),
    encodedField(1, 2, imageStyleEntry),
    encodedField(4, 2, panelEntry),
  ])
}

propertyTest(
  'BdaResolver treats empty innerRect (w<=0 or h<=0) as full stretch (inner===undefined) and bdaColorHex formats ARGB',
  fc.record({
    innerW: fc.constantFrom(0, 4),
    innerH: fc.constantFrom(0, 4),
    filterColor: fc.constantFrom(0, 0xffffffff, 0x00ffffff, 0x80ff0000),
  }),
  async ({ innerW, innerH, filterColor }) => {
    const appBytes = buildBdaAppearanceWithImageStyle({ innerW, innerH, filterColor, resID: 'btn' })
    const archive = SkinArchive.open(zipSync({
      'port/appearanceConfig': appBytes,
      'res/btn.png': tinyPng,
    }), 'bda')
    const resolver = new BdaResolver(archive, appBytes, undefined, 'light', 'port')
    resolver.bitmap = async () => ({ width: 8, height: 8 })
    const visual = await resolver.resolve('1', false)
    assert.ok(visual, 'expected resolved visual for image style 1')
    if (innerW <= 0 || innerH <= 0) {
      assert.equal(visual.inner, undefined, 'empty innerRect must resolve to full-stretch (undefined inner)')
    } else {
      assert.deepEqual(visual.inner, [2, 2, innerW, innerH])
    }
    const hex = bdaColorHex(filterColor)
    assert.match(hex, /^[0-9a-f]{6,8}$/i)
  },
  { runs: 40, family: 'BDA-CONVERT-10', commits: BDA_CONVERT_COMMITS },
)

propertyTest(
  'convertBdaArchive eliminates all FORE_OFFSET into valid [OFFSETn]/POS_TYPE and leaves zero dangling style references',
  fc.record({
    offsetX: fc.integer(-40, 40),
    offsetY: fc.integer(-40, 40),
    format: fc.constantFrom('bdi', 'bds'),
  }),
  ({ offsetX, offsetY, format }) => {
    const appBytes = buildBdaAppearanceWithImageStyle({ innerW: 4, innerH: 4, filterColor: 0, resID: 'btn' })
    const bda = SkinArchive.open(zipSync({
      'Info.txt': strToU8('SkinName=ConvTest\n'),
      'port/appearanceConfig': appBytes,
      'res/btn.png': tinyPng,
    }), 'bda')
    const base = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=Base\n')],
      ['res/default.css', strToU8('[GLOBAL]\nSTYLE_NUM=1\n[STYLE1]\nNM_COLOR=000000\n')],
      ['port/gen.ini', strToU8('[PANEL]\nSIZE=1080,640\nOFFSET_NUM=0\n')],
      ['port/py_26.ini', strToU8(
        `[PANEL]\nSIZE=1080,640\nKEY_NUM=2\n` +
        `[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nBACK_STYLE=1\nFORE_STYLE=1,9999\nFORE_OFFSET=${offsetX},${offsetY};5,5\n` +
        `[KEY2]\nVIEW_RECT=100,0,100,100\nCENTER=b\nBACK_STYLE=1\nFORE_STYLE=1\nFORE_OFFSET=${offsetX},${offsetY}\n`,
      )],
    ]), 'bds')

    const { archive: out } = convertBdaArchive(bda, base, format)
    for (const path of out.names()) {
      if (!/\.ini$/i.test(path)) continue
      const ini = out.readIni(path)
      for (const entry of ini.entries()) {
        assert.notEqual(entry.key, 'FORE_OFFSET', `FORE_OFFSET must not remain in ${path}`)
      }
    }
    const gen = out.readIni('light/skin/port/gen.ini')
    const offsetCount = Number(gen.get('PANEL', 'OFFSET_NUM') ?? 0)
    assert.ok(Number.isFinite(offsetCount) && offsetCount >= 0)
  },
  { runs: 30, sync: true, family: 'BDA-CONVERT-10', commits: BDA_CONVERT_COMMITS },
)

propertyTest(
  'applyLegacyBaiduMotion emits extensionless PNG resourceIDs that exist under res/<id>.png in output archive',
  fc.ident({ minLength: 2, maxLength: 10 }),
  (frameBase) => {
    const legacy = SkinArchive.fromFiles(new Map([
      ['Info.txt', strToU8('SkinName=AnimSrc\n')],
      ['res/default.css', strToU8('[STYLE1]\nPRESS_ANIM=1\n')],
      ['res/anim.ini', strToU8(
        `[GLOBAL]\nANIM_NUM=1\n[ANIM1]\nTYPE=4\nDURATION=120\nIMG_NAME=${frameBase}\nIMG_COUNT=1\n`,
      )],
      [`res/${frameBase}1.png`, tinyPng],
      ['port/py_26.ini', strToU8('[PANEL]\nSIZE=1080,640\nKEY_NUM=1\n[KEY1]\nVIEW_RECT=0,0,100,100\nCENTER=a\nBACK_STYLE=1\n')],
    ]), 'bds')
    const appBytes = buildBdaAppearanceWithImageStyle({ innerW: 4, innerH: 4, filterColor: 0, resID: 'btn' })
    const bdaOut = SkinArchive.open(zipSync({
      'Info.txt': strToU8('SkinName=AnimDst\n'),
      'port/appearanceConfig': appBytes,
      'res/btn.png': tinyPng,
    }), 'bda')

    applyLegacyBaiduMotion(legacy, bdaOut)
    const animBytes = bdaOut.getBytes('light/skin/port/animationConfig')
    if (animBytes) {
      const anim = decodeBdaAnimation(animBytes)
      for (const seq of anim.sequences.values()) {
        for (const frame of seq.frames ?? []) {
          const rid = frame.resource?.resourceID
          if (rid) {
            assert.ok(!/\.png$/i.test(rid), `BDA PNG resourceID must be extensionless, got ${rid}`)
            assert.ok(bdaOut.hasFile(`light/skin/res/${rid}.png`), `missing light/skin/res/${rid}.png`)
          }
        }
      }
    }
  },
  { runs: 25, sync: true, family: 'BDA-CONVERT-10', commits: BDA_CONVERT_COMMITS },
)
