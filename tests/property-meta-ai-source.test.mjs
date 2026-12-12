/**
 * Property-based tests for SemVer update ordering, export metadata/warning grouping,
 * credential redaction, Sogou share packaging, AI model thinking/tinting/workspace,
 * and source workspace write-echo suppression & value-range replacement.
 * Covers bug families:
 * - EXPORT-META-20 (7 commits): ec50fbca, 3a59d50e, f0e7dd13, 13b0a848, 1719f06f, 8d340386, 8af1ee63
 * - AI-MODEL-21 (4 commits): 7ede584a, d415a81d, 5a09eccb, 76122849
 * - SOURCE-SYNC-23 (5 commits): efc71109, 794a474a, 6ad760cf, e1811140, b5ec5e8c
 */
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { IniDocument } from '../src/ini.ts'
import { checkForUpdate } from '../src/update.ts'
import { exportFormatFromPath, exportName, skinFileName, summarizeWarnings } from '../src/export.ts'
import { operationError, operationErrorDetail, operationErrorLog, operationLogText } from '../src/operations.ts'
import { styleCategory, styleMatches } from '../src/style-card.ts'
import { prepareSogouShare } from '../src/adb-package.ts'
import { modelThinking, modelThinkingLevel } from '../src/model-thinking.ts'
import { MODEL_PROVIDER_PRESETS, MODEL_THINKING_LEVELS, modelProviderPreset } from '../src/model-providers.ts'
import { base64, parseHexColor, tintPixels } from '../src/ai-skin-images.ts'
import { AiSkinWorkspace } from '../src/ai-skin-workspace.ts'
import {
  consumeSourceWriteSnapshot,
  prefixedSourcePath,
  sourcePathLookup,
  writePendingSourcePaths,
} from '../src/source-tree.ts'
import { replacedSourceColor, replacedSourceStyle, sourceValueRanges } from '../src/source-value-ranges.ts'
import { fc, propertyTest } from './helpers/prop-test.mjs'

const EXPORT_META_COMMITS = [
  'ec50fbca77a8d12a255cc8e8052b53f924857d85',
  '3a59d50efce07c89a807cc0692499e20b8916bc5',
  'f0e7dd13d7aafc5244ae407a39e71dc3f57af454',
  '13b0a848eace7717b9cb2a338982fd9f3b3a576e',
  '1719f06f09ff93ce79988321a78fef202eb2b002',
  '8d3403863e8ef1f3b699d4d287b1dbda0a8a96ae',
  '8af1ee63c2ed3cfce692909beadae5a35d259b73',
]

const AI_MODEL_COMMITS = [
  '7ede584aef70bd977e209c0c01aeb59c84e351ad',
  'd415a81dac46efb7f48840f83368efc68704eb6a',
  '5a09eccbd660dc4efa0b4bd099dee91a11c91d45',
  '7612284908294b624a4202c73d10424c0e6f848d',
]

const SOURCE_SYNC_COMMITS = [
  'efc71109843b7ab18c6a7158f3defac7fcb6eb31',
  '794a474a8276140204bc5c549189e1975ec8dd11',
  '6ad760cf6944cc92314014a87f5b8c94de494e4e',
  'e18111407d9271aab5dde6aa86cc7290018ab861',
  'b5ec5e8c49de1fc402cb8c215abc979fbde57056',
]

// ---------------------------------------------------------------------------
// EXPORT-META-20: SemVer Pre-Release Ordering, Warning Grouping, Sanitization, Share Package
// ---------------------------------------------------------------------------

propertyTest(
  'checkForUpdate enforces SemVer pre-release ordering (beta9 < beta10 < release) across version tuples',
  fc.record({
    major: fc.integer(1, 5),
    minor: fc.integer(0, 9),
    patch: fc.integer(0, 20),
    betaLow: fc.integer(1, 9),
    betaHigh: fc.integer(10, 25),
  }),
  async ({ major, minor, patch, betaLow, betaHigh }) => {
    const vBetaLow = `${major}.${minor}.${patch}-beta${betaLow}`
    const vBetaHigh = `${major}.${minor}.${patch}-beta${betaHigh}`
    const vRelease = `${major}.${minor}.${patch}`
    const mockFetch = (tag) => async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ tag_name: `v${tag}` }),
    })
    // betaLow < betaHigh
    const r1 = await checkForUpdate(vBetaLow, mockFetch(vBetaHigh))
    assert.equal(r1.status, 'available')
    // betaHigh is NOT older than betaLow
    const r2 = await checkForUpdate(vBetaHigh, mockFetch(vBetaLow))
    assert.equal(r2.status, 'latest')
    // betaHigh < release
    const r3 = await checkForUpdate(vBetaHigh, mockFetch(vRelease))
    assert.equal(r3.status, 'available')
    // release is NOT older than betaHigh
    const r4 = await checkForUpdate(vRelease, mockFetch(vBetaHigh))
    assert.equal(r4.status, 'latest')
  },
  { runs: 30, family: 'EXPORT-META-20', commits: EXPORT_META_COMMITS },
)

propertyTest(
  'summarizeWarnings deduplicates and groups >=4 similar key/style/anim warnings, skinFileName sanitizes all forbidden chars, and operationLogText redacts secrets',
  fc.record({
    repeatCount: fc.integer(0, 12),
    rawName: fc.oneOf(
      fc.constantFrom('', '   ', '../bad/name:a*b?c', '中文皮肤.bdi', 'a<b|c>d"e'),
      fc.unicode({ minLength: 0, maxLength: 20 }),
    ),
    format: fc.constantFrom('bdi', 'bds', 'bda', 'ssf', 'sxi'),
    secret: fc.ident({ minLength: 8, maxLength: 16 }),
  }),
  ({ repeatCount, rawName, format, secret }) => {
    const warnings = []
    for (let i = 1; i <= repeatCount; i++) {
      warnings.push(`[KEY${i}] 缺少背景样式`)
      warnings.push(`[KEY${i}] 缺少背景样式`) // exact duplicate
    }
    const summarized = summarizeWarnings(warnings)
    assert.equal(new Set(summarized).size, summarized.length, 'summarizeWarnings must not emit duplicates')
    if (repeatCount >= 4) {
      assert.ok(summarized.length < repeatCount, `expected >=4 similar warnings to group, got ${summarized.length}`)
    }

    const fileName = skinFileName(rawName, format)
    assert.ok(fileName.endsWith(`.${format}`) && fileName.length > format.length + 1)
    assert.ok(!/[<>:"/\\|?*\x00-\x1f]/.test(fileName), `forbidden char in skinFileName: ${fileName}`)
    assert.equal(exportFormatFromPath(fileName), format)
    assert.ok(exportName(rawName || 'skin', format).endsWith(`.${format}`))

    // Credential redaction & operationError formatting
    const err = new Error(`Authorization: Bearer ${secret} at /Users/alice/skin.bds`)
    const detail = operationErrorDetail(err)
    assert.ok(!detail.includes(secret) && !detail.includes('/Users/alice'))
    assert.ok(!operationError('导出', err).includes(secret))
    assert.ok(!operationErrorLog(err).includes(secret))
    assert.ok(!operationLogText(`api_key=${secret}`).includes(secret))

    // styleCategory & styleMatches
    assert.equal(typeof styleCategory('empty'), 'string')
    assert.equal(styleMatches({ kind: 'empty', categories: ['other'], search: 'STYLE1' }, 'all', 'all', 'style1'), true)
  },
  { runs: 60, sync: true, family: 'EXPORT-META-20', commits: EXPORT_META_COMMITS },
)

propertyTest(
  'prepareSogouShare preserves operational_skin bit 32 in main package while clearing cloud bits in listing copy',
  fc.record({
    extraOpBits: fc.integer(0, 15),
    extraTypeBits: fc.integer(0, 15),
  }),
  ({ extraOpBits, extraTypeBits }) => {
    const opVal = 32 | extraOpBits
    const typeVal = 2048 | extraTypeBits
    const ssfZip = zipSync({
      'phoneTheme.ini': strToU8(`[General]\nskin_name=CloudSkin\noperational_skin=${opVal}\nskin_type=${typeVal}\n`),
      '1080/phoneSkin.ini': strToU8('[BACKGROUND]\nBACK_IMG=bg.png\n'),
    })
    const { bytes, name, listing } = prepareSogouShare(ssfZip)
    assert.ok(name.endsWith('.ssf'))
    assert.ok(listing, 'operational/cloud skin must emit listing copy')

    const mainTheme = IniDocument.parse(strFromU8(unzipSync(bytes)['phoneTheme.ini']))
    assert.equal(Number(mainTheme.get('General', 'operational_skin')) & 32, 32, 'main bytes must keep bit 32')

    const listTheme = IniDocument.parse(strFromU8(unzipSync(listing)['phoneTheme.ini']))
    assert.equal(Number(listTheme.get('General', 'operational_skin')) & 32, 0, 'listing must clear bit 32')
    assert.equal(Number(listTheme.get('General', 'skin_type')) & 2048, 0, 'listing must clear bit 2048')
  },
  { runs: 25, sync: true, family: 'EXPORT-META-20', commits: EXPORT_META_COMMITS },
)

// ---------------------------------------------------------------------------
// AI-MODEL-21: Model Thinking-Level Resolution, Image Tinting & Workspace Patch Safety
// ---------------------------------------------------------------------------

propertyTest(
  'modelThinking & modelThinkingLevel return valid deterministic configs for known and arbitrary custom model IDs',
  fc.record({
    preset: fc.constantFrom(...MODEL_PROVIDER_PRESETS),
    modelId: fc.oneOf(
      fc.constantFrom('glm-4.7', 'glm-5.3', 'gpt-5', 'o3', 'claude-sonnet-4', 'gemini-2.5-pro', 'deepseek-r1', ''),
      fc.ident({ minLength: 1, maxLength: 14 }),
    ),
    requested: fc.constantFrom(...MODEL_THINKING_LEVELS),
  }),
  ({ preset, modelId, requested }) => {
    const lookedUp = modelProviderPreset(preset.id)
    assert.equal(lookedUp?.id, preset.id)
    const config = {
      provider: preset.id,
      protocol: preset.protocol,
      apiUrl: preset.apiUrl,
      apiKey: 'test-key',
      model: modelId,
      thinkingLevel: requested,
    }
    const info = modelThinking(config)
    const level = modelThinkingLevel(config, requested)
    assert.ok(MODEL_THINKING_LEVELS.includes(level), `invalid thinking level: ${level}`)
    assert.deepEqual(modelThinking(config), info, 'modelThinking must be deterministic')
    assert.equal(modelThinkingLevel(config, requested), level)
  },
  { runs: 60, sync: true, family: 'AI-MODEL-21', commits: AI_MODEL_COMMITS },
)

propertyTest(
  'parseHexColor validates hex strings, tintPixels preserves alpha & [0,255] bounds, and AiSkinWorkspace edit/revert restores original text',
  fc.record({
    hex: fc.color({ format: 'hex6' }),
    badHex: fc.constantFrom('#GGGGGG', '', '#12345', 'rgba(0,0,0,1)'),
    img: fc.rgbaImage({ minWidth: 1, maxWidth: 8, minHeight: 1, maxHeight: 8 }),
    preserveNeutral: fc.boolean(),
    newVal: fc.ident({ minLength: 1, maxLength: 10 }),
  }),
  ({ hex, badHex, img, preserveNeutral, newVal }) => {
    const rgb = parseHexColor(hex)
    assert.ok(Array.isArray(rgb) && rgb.length === 3 && rgb.every((c) => c >= 0 && c <= 255))
    assert.throws(() => parseHexColor(badHex))

    const buf = new Uint8ClampedArray(img.rgba)
    const origAlpha = Array.from({ length: img.width * img.height }, (_, i) => buf[i * 4 + 3])
    tintPixels(buf, rgb, preserveNeutral)
    assert.equal(buf.length, img.rgba.length)
    for (let i = 0; i < origAlpha.length; i++) {
      assert.equal(buf[i * 4 + 3], origAlpha[i], 'tintPixels must preserve alpha channel exactly')
    }
    assert.equal(typeof base64(img.rgba), 'string')

    // AiSkinWorkspace edit -> revert restores zero pending changes
    const iniText = '[STYLE1]\nNM_COLOR=112233\n'
    const jsonText = JSON.stringify({ theme: 'light', count: 1 }, null, 2)
    const ws = new AiSkinWorkspace([
      { path: 'res/default.css', syntax: 'ini', text: iniText },
      { path: 'skin.json', syntax: 'json', text: jsonText },
    ])
    ws.readFile('res/default.css')
    ws.setIniValue('res/default.css', 'STYLE1', 'NM_COLOR', newVal)
    assert.equal(ws.changes().length, 1)
    ws.setIniValue('res/default.css', 'STYLE1', 'NM_COLOR', '112233')
    assert.equal(ws.changes().length, 0, 'reverting value must restore clean workspace')

    ws.readFile('skin.json')
    ws.setJsonValue('skin.json', 'count', '42')
    assert.equal(ws.changes().length, 1)
    ws.setJsonValue('skin.json', 'count', '1')
    assert.equal(ws.changes().length, 0)
  },
  { runs: 60, sync: true, family: 'AI-MODEL-21', commits: AI_MODEL_COMMITS },
)

// ---------------------------------------------------------------------------
// SOURCE-SYNC-23: Write-Echo Suppression & Source Value Range Replacement
// ---------------------------------------------------------------------------

propertyTest(
  'consumeSourceWriteSnapshot suppresses exact echo bytes but NEVER suppresses a 1-byte external edit',
  fc.record({
    path: fc.array(fc.ident({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 3 }).map((p) => p.join('/') + '.ini'),
    payload: fc.bytes({ minLength: 1, maxLength: 64 }),
    flipIndex: fc.integer(0, 63),
  }),
  async ({ path, payload, flipIndex }) => {
    const snapshots = new Map([[path, [payload.slice()]]])
    // 1-byte mutated external edit must NOT be suppressed
    const external = payload.slice()
    external[flipIndex % external.length] ^= 0x01
    assert.equal(consumeSourceWriteSnapshot(snapshots, path, external), false)
    assert.equal(snapshots.has(path), true, 'snapshot must remain queued after non-matching external edit')
    // Exact echo bytes MUST be suppressed and cleared
    assert.equal(consumeSourceWriteSnapshot(snapshots, path, payload.slice()), true)
    assert.equal(snapshots.has(path), false)

    // writePendingSourcePaths flushes pending set and clears it
    const pending = new Set([path])
    const written = []
    await writePendingSourcePaths(pending, async (paths) => { written.push(...paths) })
    assert.deepEqual(written, [path])
    assert.equal(pending.size, 0)

    // prefixedSourcePath & sourcePathLookup round-trip
    const prefixed = prefixedSourcePath(path, 'skin')
    const lookup = sourcePathLookup([prefixed], 'skin')
    assert.equal(lookup(path), prefixed)
  },
  { runs: 50, family: 'SOURCE-SYNC-23', commits: SOURCE_SYNC_COMMITS },
)

propertyTest(
  'sourceValueRanges returns sorted non-overlapping spans inside [0, text.length] and replacedSourceColor/Style preserve surrounding lines',
  fc.record({
    c1: fc.color({ format: 'bare6' }),
    c2: fc.color({ format: 'bare6' }),
    nextRgb: fc.color({ format: 'bare6' }),
    styleId: fc.integer(1, 500).map(String),
    nextStyleId: fc.integer(1, 500).map(String),
    eol: fc.constantFrom('\n', '\r\n'),
  }),
  ({ c1, c2, nextRgb, styleId, nextStyleId, eol }) => {
    const text = `[STYLE1]${eol}NM_COLOR=${c1}${eol}HL_COLOR=#${c2}${eol}BACK_STYLE=${styleId}${eol}`
    const ranges = sourceValueRanges(text, 'ini')
    assert.ok(ranges.length >= 3)
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i]
      assert.ok(r.from >= 0 && r.to <= text.length && r.from < r.to)
      assert.equal(text.slice(r.from, r.to), r.value)
      if (i > 0) assert.ok(ranges[i - 1].to <= r.from, 'ranges must be sorted and non-overlapping')
    }
    const colorRange = ranges.find((r) => r.kind === 'color')
    assert.ok(colorRange)
    const nextColor = replacedSourceColor(colorRange.value, nextRgb)
    assert.ok(nextColor)
    const patchedColor = text.slice(0, colorRange.from) + nextColor + text.slice(colorRange.to)
    assert.equal(IniDocument.parse(patchedColor).get('STYLE1', 'HL_COLOR'), `#${c2}`)

    const styleRange = ranges.find((r) => r.kind === 'style')
    assert.ok(styleRange)
    const nextStyle = replacedSourceStyle(styleRange.value, nextStyleId)
    assert.equal(nextStyle, nextStyleId)
  },
  { runs: 60, sync: true, family: 'SOURCE-SYNC-23', commits: SOURCE_SYNC_COMMITS },
)
