#!/usr/bin/env node
/**
 * Reproducible CPU/latency benchmark suite for KeySkin core hot paths.
 *
 * Usage:
 *   node scripts/bench-perf.mjs [--json] [--filter=<regex>] [--save=<path>] [--compare=<path>]
 */

import { readFileSync, writeFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { strToU8, zipSync } from "fflate"

import { IniDocument } from "../src/ini.ts"
import { parseIniSections } from "../src/palm/palm-ini.ts"
import { crc32 } from "../src/zip-write.ts"
import { parseZip, patchZip, unpackArchiveSync, validateArchiveLimits } from "../src/skin-zip.ts"
import { normalizeArchive } from "../src/skin-zip-repair.ts"
import { SkinArchive } from "../src/skin.ts"
import {
  compositeImage,
  decodePng,
  encodePng,
  resizeImage,
} from "../src/png-codec.ts"
import { decodeGifRgbaFrames, encodeAnimatedGif } from "../src/gif-encode.ts"
import { decodeWav } from "../src/wav.ts"
import {
  decodeBdaAnimation,
  decodeBdaAppearanceUncached,
} from "../src/bda-decode.ts"
import {
  applyBdaAnimationEffects,
  convertBdaAppearancePlatform,
  encodedField,
  encodeVarint,
  join,
} from "../src/bda-encode.ts"
import { iosTileSection, updateTileSlice } from "../src/tiles.ts"
import { previewItems } from "../src/preview-items.ts"
import { compareScreenshots } from "../src/xunfei/xunfei-diff.ts"
import { SsfPackage } from "../src/ssf/ssf-package.ts"
import { convertSsfToBaidu } from "../src/ssf/ssf-to-baidu.ts"
import { convertBaiduToSsf } from "../src/ssf/baidu-to-ssf.ts"
import { ssfFixture } from "../tests/helpers/ssf-fixture.mjs"

// ---------------------------------------------------------------------------
// CLI flags
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2)
const jsonMode = argv.includes("--json")
const filterArg = argv.find((arg) => arg.startsWith("--filter="))?.slice("--filter=".length)
const filterRe = filterArg ? new RegExp(filterArg, "i") : null
const savePath = argv.find((arg) => arg.startsWith("--save="))?.slice("--save=".length)
const comparePath = argv.find((arg) => arg.startsWith("--compare="))?.slice("--compare=".length)

// ---------------------------------------------------------------------------
// Deterministic PRNG & Fixture Builders
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildLargeIniText(sectionCount) {
  const lines = ["[GLOBAL]", `STYLE_NUM=${sectionCount}`, ""]
  for (let i = 1; i <= sectionCount; i++) {
    lines.push(
      `[STYLE${i}]`,
      `NM_IMG=back_${i % 16},${i}`,
      `HL_IMG=back_${i % 16},${i + 1}`,
      `NM_COLOR=${((0xff000000 | (i * 2654435761)) >>> 0).toString(16).padStart(8, "0")}`,
      `HL_COLOR=${((0xff000000 | ((i + 7) * 2654435761)) >>> 0).toString(16).padStart(8, "0")}`,
      `FONT_SIZE=${18 + (i % 24)}`,
      "",
    )
  }
  return lines.join("\n")
}

function buildLayoutIniText(keyCount) {
  const lines = [
    "[PANEL]",
    "SIZE=1080,680",
    `KEY_NUM=${keyCount}`,
    "BACK_STYLE=1",
    "",
    "[CAND]",
    "VIEW_RECT=0,0,1080,120",
    "BACK_STYLE=2",
    "FORE_STYLE=3",
    "",
    "[LIST]",
    "TYPE=0",
    "POS=0,120",
    "CELL_SIZE=180,100",
    "LIST_NUM=4",
    "NAMES=， 。 ？ ！",
    "FORE_STYLE=4",
    "",
  ]
  for (let i = 1; i <= keyCount; i++) {
    const col = (i - 1) % 10
    const row = Math.floor((i - 1) / 10)
    lines.push(
      `[KEY${i}]`,
      `VIEW_RECT=${col * 108},${120 + row * 120},104,116`,
      `SHOW=K${i}`,
      `CENTER=KEY_${i}`,
      `BACK_STYLE=${10 + (i % 5)}`,
      `FORE_STYLE=${20 + (i % 5)},${30 + (i % 5)}`,
      `POS_TYPE=1,2`,
      `FORE_OFFSET=0,0;4,-4`,
      i % 4 === 0 ? `STAT_STYLE=S1_${i}|S2_${i}` : "",
      "",
    )
  }
  for (let i = 1; i <= 25; i++) {
    lines.push(
      `[TIP${i * 4}]`,
      `SHOW=T${i}`,
      `FORE_STYLE=${40 + (i % 5)}`,
      "",
    )
  }
  for (let i = 1; i <= 8; i++) {
    lines.push(
      `[ICON${i}]`,
      `SIZE=80,80`,
      `POS=${i * 100},20`,
      `ANCHOR_TYPE=1`,
      `BACK_STYLE=50`,
      `FORE_STYLE=51`,
      `KEY=F${i}`,
      "",
    )
  }
  return lines.filter((l) => l !== "").join("\n") + "\n"
}

function buildTilesIniText(tileCount) {
  const lines = ["[GLOBAL]", "USE_ALPHA=1", `TILE_NUM=${tileCount}`, ""]
  for (let i = 1; i <= tileCount; i++) {
    lines.push(
      `[IMG${i}]`,
      `SOURCE_RECT=${(i % 16) * 64},${Math.floor(i / 16) * 64},64,64`,
      `INNER_RECT=${(i % 16) * 64 + 8},${Math.floor(i / 16) * 64 + 8},48,48`,
      "",
    )
  }
  return lines.join("\n")
}

function buildRgbaGradient(width, height, indexed = false) {
  const data = new Uint8Array(width * height * 4)
  if (indexed) {
    // <= 128 distinct colors with semi-transparent edges
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4
        const band = ((x >> 4) + (y >> 4)) & 63
        data[idx] = (band * 4) & 255
        data[idx + 1] = ((63 - band) * 4) & 255
        data[idx + 2] = ((band * 7) & 127) + 64
        data[idx + 3] = (x < 8 || y < 8) ? 0 : 255
      }
    }
  } else {
    // Rich full-color gradient + deterministic high-frequency texture
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4
        const n = ((x * 37 + y * 17) ^ (x * y)) & 31
        data[idx] = ((x * 255) / width + n) & 255
        data[idx + 1] = ((y * 255) / height + (n >> 1)) & 255
        data[idx + 2] = (((x + y) * 127) / (width + height) + n) & 255
        data[idx + 3] = (x + y) % 19 === 0 ? 128 : 255
      }
    }
  }
  return { width, height, data }
}

function buildOverlayRgba(width, height) {
  // Sparse overlay (typical key glyph/glow layer: ~80% transparent, ~10% opaque, ~10% translucent)
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const mod = (x + y) % 10
      if (mod < 8) continue
      data[idx] = 240
      data[idx + 1] = 180
      data[idx + 2] = 90
      data[idx + 3] = mod === 8 ? 255 : 128
    }
  }
  return { width, height, data }
}

function buildGifFrames(count, width, height) {
  const frames = []
  for (let f = 0; f < count; f++) {
    const data = new Uint8Array(width * height * 4)
    const cx = width * (0.25 + 0.5 * (f / count))
    const cy = height * 0.5
    const rMax = Math.min(width, height) * 0.35
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = x - cx
        const dy = y - cy
        const dist = Math.sqrt(dx * dx + dy * dy)
        if (dist > rMax) continue
        const t = 1 - dist / rMax
        const idx = (y * width + x) * 4
        data[idx] = Math.round(120 + 135 * t)
        data[idx + 1] = Math.round(80 + 150 * (f / count))
        data[idx + 2] = Math.round(255 * (1 - t * 0.5))
        data[idx + 3] = Math.round(255 * t)
      }
    }
    frames.push({ image: { width, height, data }, delayMs: 40 })
  }
  return frames
}

function buildWav(sampleRate, channels, durationSec) {
  const samples = Math.floor(sampleRate * durationSec)
  const dataSize = samples * channels * 2
  const buf = new Uint8Array(44 + dataSize)
  const view = new DataView(buf.buffer)
  buf.set(strToU8("RIFF"), 0)
  view.setUint32(4, 36 + dataSize, true)
  buf.set(strToU8("WAVEfmt "), 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  buf.set(strToU8("data"), 36)
  view.setUint32(40, dataSize, true)
  let off = 44
  for (let i = 0; i < samples; i++) {
    const v = Math.round(Math.sin(i * 0.08) * 16000)
    for (let c = 0; c < channels; c++) {
      view.setInt16(off, v, true)
      off += 2
    }
  }
  return buf
}

function buildRealisticSkinZip(fileCount) {
  const rand = mulberry32(42)
  const entries = {}
  entries["Info.txt"] = strToU8("Name=BenchSkin\r\nAuthor=KeySkin\r\nSupportPlatform=A\r\nSupportDarkMode=1\r\n")
  entries["light/res/default.css"] = strToU8(buildLargeIniText(600))
  entries["light/port/gen.ini"] = strToU8(buildLayoutIniText(40))
  entries["light/port/py_26.ini"] = strToU8(buildLayoutIniText(40))
  entries["light/res/main.til"] = strToU8(buildTilesIniText(200))
  // Add realistic semi-compressible PNG-like & INI-like entries totaling ~3.5-4 MB
  const basePng = encodePng(buildRgbaGradient(160, 120, false))
  for (let i = 0; i < fileCount; i++) {
    if (i % 5 === 0) {
      // Slightly vary payload so each file is distinct
      const copy = basePng.slice()
      copy[copy.length - 1] ^= i & 255
      entries[`light/res/asset_${i}.png`] = copy
    } else if (i % 5 === 1) {
      entries[`light/res/asset_${i}.til`] = strToU8(buildTilesIniText(12))
    } else {
      const len = 2048 + Math.floor(rand() * 4096)
      const txt = `[SECTION_${i}]\nDATA=${"ABCDEFGHIJ0123456789".repeat(Math.ceil(len / 20))}\n`
      entries[`light/port/panel_${i}.ini`] = strToU8(txt)
    }
  }
  return zipSync(entries, { level: 6, mtime: new Date(1980, 0, 1) })
}

function corruptCentralOffsets(zipBytes) {
  const copy = zipBytes.slice()
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  // Find EOCD
  let end = copy.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
  const count = view.getUint16(end + 10, true)
  let off = view.getUint32(end + 16, true)
  for (let i = 0; i < count; i++) {
    view.setUint32(off + 42, 0xffffffff, true)
    const nLen = view.getUint16(off + 28, true)
    const eLen = view.getUint16(off + 30, true)
    const cLen = view.getUint16(off + 32, true)
    off += 46 + nLen + eLen + cLen
  }
  return copy
}

function encodeFloat32(v) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setFloat32(0, v, true)
  return b
}

function buildBdaAppearanceBytes(imageCount, textCount, colorCount, panelCount, keysPerPanel) {
  const enc = new TextEncoder()
  const parts = [encodedField(6, 0, encodeVarint(1080))]

  const makeResource = (id) => join([
    encodedField(1, 0, encodeVarint(1)),
    encodedField(2, 2, enc.encode(id)),
  ])
  const makeRect = (x, y, w, h) => join([
    encodedField(1, 2, join([encodedField(1, 0, encodeVarint(x)), encodedField(2, 0, encodeVarint(y))])),
    encodedField(2, 2, join([encodedField(1, 0, encodeVarint(w)), encodedField(2, 0, encodeVarint(h))])),
  ])
  const makeImageAtom = (id) => join([
    encodedField(1, 2, makeResource(id)),
    encodedField(2, 2, makeRect(8, 8, 48, 48)),
    encodedField(3, 2, join([
      encodedField(1, 5, encodeFloat32(1.5)),
      encodedField(2, 5, encodeFloat32(2.0)),
      encodedField(3, 5, encodeFloat32(1.5)),
      encodedField(4, 5, encodeFloat32(2.0)),
    ])),
    encodedField(4, 5, encodeFloat32(0.95)),
  ])
  const makeStyleRef = (typeIdx, key) => join([
    encodedField(1, 0, encodeVarint(typeIdx)),
    encodedField(2, 0, encodeVarint(key)),
  ])
  const makeOffset = (x, y) => join([
    encodedField(1, 5, encodeFloat32(x)),
    encodedField(2, 5, encodeFloat32(y)),
  ])

  for (let i = 1; i <= imageCount; i++) {
    const val = join([
      encodedField(1, 2, makeImageAtom(`img_${i}_n`)),
      encodedField(2, 2, makeImageAtom(`img_${i}_h`)),
    ])
    const entry = join([encodedField(1, 0, encodeVarint(i)), encodedField(2, 2, val)])
    parts.push(encodedField(1, 2, entry))
  }
  for (let i = 1; i <= textCount; i++) {
    const val = join([
      encodedField(2, 2, enc.encode("PingFangSC")),
      encodedField(3, 0, encodeVarint(28 + (i % 16))),
      encodedField(4, 0, encodeVarint(0xff222222)),
      encodedField(5, 0, encodeVarint(0xffffffff)),
      encodedField(6, 2, enc.encode(`T${i}`)),
    ])
    const entry = join([encodedField(1, 0, encodeVarint(i)), encodedField(2, 2, val)])
    parts.push(encodedField(2, 2, entry))
  }
  for (let i = 1; i <= colorCount; i++) {
    const val = join([
      encodedField(1, 0, encodeVarint(0xff112233 + i)),
      encodedField(2, 0, encodeVarint(0xff445566 + i)),
    ])
    const entry = join([encodedField(1, 0, encodeVarint(i)), encodedField(2, 2, val)])
    parts.push(encodedField(3, 2, entry))
  }

  const panelNames = [
    "py_26", "py_9", "en_26", "en_26s", "num_9", "num_26", "symbol", "sym_26_cn",
    "sym_26_en", "bh", "hw_grid", "url", "email", "def_26", "def_9",
  ]
  for (let p = 0; p < panelCount; p++) {
    const panelName = panelNames[p % panelNames.length] + (p >= panelNames.length ? `_${p}` : "")
    const panelFields = [
      encodedField(7, 2, makeStyleRef(0, 1)),
      encodedField(10, 2, makeStyleRef(0, 2)),
      encodedField(8, 0, encodeVarint(1)),
    ]
    for (let k = 0; k < keysPerPanel; k++) {
      const keyVal = join([
        encodedField(1, 2, makeStyleRef(0, (k % imageCount) + 1)),
        encodedField(2, 2, makeStyleRef(2, (k % textCount) + 1)),
        encodedField(2, 2, makeStyleRef(0, ((k + 5) % imageCount) + 1)),
        encodedField(3, 2, makeOffset(0.1, -0.1)),
        encodedField(3, 2, makeOffset(-0.05, 0.05)),
      ])
      const keyEntry = join([
        encodedField(1, 2, enc.encode(`KEY_${k}`)),
        encodedField(2, 2, keyVal),
      ])
      panelFields.push(encodedField(3, 2, keyEntry))
    }
    const panelEntry = join([
      encodedField(1, 2, enc.encode(panelName)),
      encodedField(2, 2, join(panelFields)),
    ])
    parts.push(encodedField(4, 2, panelEntry))
  }
  return join(parts)
}

function buildBdaAnimationBytes(effectCount, targetCount) {
  const enc = new TextEncoder()
  const parts = [encodedField(12, 0, encodeVarint(1080))]

  const intRange = (min, max) => join([
    encodedField(1, 0, encodeVarint(min)),
    encodedField(2, 0, encodeVarint(max)),
  ])
  const vecRange = (x0, x1, y0, y1) => join([
    encodedField(1, 2, intRange(x0, x1)),
    encodedField(2, 2, intRange(y0, y1)),
  ])
  const floatRange = (loc, len) => join([
    encodedField(1, 5, encodeFloat32(loc)),
    encodedField(2, 5, encodeFloat32(len)),
  ])

  for (let i = 0; i < effectCount; i++) {
    const mod = i % 4
    if (mod === 0) {
      // alpha (field 4)
      const val = join([
        encodedField(1, 0, encodeVarint(1)),
        encodedField(3, 0, encodeVarint(0)),
        encodedField(4, 0, encodeVarint(1)),
        encodedField(5, 2, intRange(0, 50)),
        encodedField(6, 2, intRange(100, 100)),
        encodedField(7, 0, encodeVarint(250)),
      ])
      parts.push(encodedField(4, 2, join([encodedField(1, 2, enc.encode(`a_${i}`)), encodedField(2, 2, val)])))
    } else if (mod === 1) {
      // scale (field 5)
      const val = join([
        encodedField(1, 0, encodeVarint(1)),
        encodedField(5, 2, vecRange(80, 90, 80, 90)),
        encodedField(6, 2, vecRange(100, 110, 100, 110)),
        encodedField(7, 0, encodeVarint(200)),
      ])
      parts.push(encodedField(5, 2, join([encodedField(1, 2, enc.encode(`s_${i}`)), encodedField(2, 2, val)])))
    } else if (mod === 2) {
      // emitter (field 10)
      const edge = join([
        encodedField(1, 5, encodeFloat32(0)),
        encodedField(2, 5, encodeFloat32(0)),
        encodedField(3, 5, encodeFloat32(100)),
        encodedField(4, 5, encodeFloat32(100)),
      ])
      const val = join([
        encodedField(3, 0, encodeVarint(1)),
        encodedField(6, 5, encodeFloat32(0.8)),
        encodedField(7, 0, encodeVarint(20)),
        encodedField(8, 0, encodeVarint(40)),
        encodedField(12, 2, edge),
        encodedField(14, 2, floatRange(0.3, 0.5)),
        encodedField(17, 2, floatRange(0.5, 0.5)),
        encodedField(21, 2, floatRange(100, 150)),
      ])
      parts.push(encodedField(10, 2, join([encodedField(1, 2, enc.encode(`e_${i}`)), encodedField(2, 2, val)])))
    } else {
      // image sequence (field 9)
      const frames = []
      for (let f = 0; f < 6; f++) {
        const res = join([encodedField(1, 0, encodeVarint(1)), encodedField(2, 2, enc.encode(`frame_${i}_${f}`))])
        frames.push(encodedField(5, 2, join([encodedField(1, 2, res), encodedField(2, 0, encodeVarint(33))])))
      }
      const val = join([encodedField(1, 0, encodeVarint(1)), ...frames])
      parts.push(encodedField(9, 2, join([encodedField(1, 2, enc.encode(`img_${i}`)), encodedField(2, 2, val)])))
    }
  }

  for (let t = 0; t < targetCount; t++) {
    const item = join([
      encodedField(1, 0, encodeVarint(1)),
      encodedField(2, 0, encodeVarint(1)), // alpha
      encodedField(4, 2, enc.encode(`a_${(t % Math.floor(effectCount / 4)) * 4}`)),
      encodedField(5, 0, encodeVarint(1)),
    ])
    const listFields = [encodedField(1, 2, item)]
    const entry = join([
      encodedField(1, 2, enc.encode(`KEY_${t}`)),
      encodedField(2, 2, join(listFields)),
    ])
    parts.push(encodedField(1, 2, entry))
  }
  return join(parts)
}

function buildDiffImages(width, height) {
  const data1 = new Uint8ClampedArray(width * height * 4)
  const data2 = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const r = (x * 255 / width) | 0
      const g = (y * 255 / height) | 0
      const b = ((x + y) * 127 / (width + height)) | 0
      data1[idx] = r
      data1[idx + 1] = g
      data1[idx + 2] = b
      data1[idx + 3] = 255
      // Create a large contiguous diff region (~25% of pixels) + a smaller second region
      const inBig = x >= 40 && x < 240 && y >= 40 && y < 190
      const inSmall = x >= 270 && x < 350 && y >= 150 && y < 230
      data2[idx] = inBig || inSmall ? (r ^ 0x7f) : r
      data2[idx + 1] = inBig ? (g ^ 0x3f) : g
      data2[idx + 2] = b
      data2[idx + 3] = 255
    }
  }
  return [
    { width, height, data: data1 },
    { width, height, data: data2 },
  ]
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
async function measure(name, fn, { warmup = 2, minRuns = 5, maxRuns = 30, targetMs = 250 } = {}) {
  for (let i = 0; i < warmup; i++) await fn()
  const samples = []
  let total = 0
  for (let i = 0; i < maxRuns; i++) {
    const t0 = performance.now()
    const sink = await fn()
    const dt = performance.now() - t0
    if (sink === "__never__") console.log(sink)
    samples.push(dt)
    total += dt
    if (i + 1 >= minRuns && total >= targetMs) break
  }
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  const mean = total / samples.length
  const min = samples[0]
  return { name, runs: samples.length, medianMs: median, meanMs: mean, minMs: min }
}

// ---------------------------------------------------------------------------
// Prepare Fixtures (outside timed sections)
// ---------------------------------------------------------------------------
const largeIni3000 = buildLargeIniText(3000)
const mediumIni1500 = buildLargeIniText(1500)
const layoutIni100 = buildLayoutIniText(100)
const tilesIni500 = buildTilesIniText(500)
const palmIni2000 = buildLargeIniText(2000)

const skinZipBytes = buildRealisticSkinZip(250)
const corruptZipBytes = corruptCentralOffsets(skinZipBytes)
const parsedSkinZip = parseZip(skinZipBytes)
const patchChanges = new Map()
for (let i = 0; i < 10; i++) {
  patchChanges.set(`light/port/panel_${i * 5 + 2}.ini`, strToU8(`[UPDATED_${i}]\nVAL=${i}\n`))
  patchChanges.set(`light/port/added_${i}.ini`, strToU8(`[ADDED_${i}]\nVAL=${i}\n`))
}

const crcBuf4MB = new Uint8Array(4 * 1024 * 1024)
for (let i = 0; i < crcBuf4MB.length; i++) crcBuf4MB[i] = (i * 31) & 255

const rgba1080 = buildRgbaGradient(1080, 720, false)
const indexed1080 = buildRgbaGradient(1080, 720, true)
const overlay1080 = buildOverlayRgba(1080, 720)
const encodedRgbaPng = encodePng(rgba1080)
const encodedIndexedPng = encodePng(indexed1080)

const gifFrames16 = buildGifFrames(16, 240, 180)
const encodedGifBytes = encodeAnimatedGif(gifFrames16, { loop: 0, ditherAlpha: true })

const wavBytes = buildWav(44100, 2, 2.0)

const bdaAppearanceBytes = buildBdaAppearanceBytes(500, 200, 100, 15, 40)
const bdaAnimationBytes = buildBdaAnimationBytes(100, 80)
const decodedBdaAnim = decodeBdaAnimation(bdaAnimationBytes)
const currentEffectsObj = Object.fromEntries(decodedBdaAnim.effects)
const desiredEffectsObj = structuredClone(currentEffectsObj)
for (let i = 0; i < 20; i++) {
  const key = `a_${i * 4}`
  if (desiredEffectsObj[key]) desiredEffectsObj[key].duration = 350 + i
}

const [diffImg1, diffImg2] = buildDiffImages(400, 300)

const sogouBaseBytes = new Uint8Array(readFileSync(new URL("../public/sogou-template.bds", import.meta.url)))
const sogouBase = SkinArchive.open(sogouBaseBytes)
const bdsDefaultBytes = new Uint8Array(readFileSync(new URL("../public/default-template.bds", import.meta.url)))
const bdsDefault = SkinArchive.open(bdsDefaultBytes)
const ssfFixtureBytes = ssfFixture()
const ssfPkg = await SsfPackage.open(ssfFixtureBytes)

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------
let parseCounter = 0
const benchmarks = [
  // INI
  {
    name: "ini.parse_uncached_3000",
    fn: () => IniDocument.parse(largeIni3000 + `;${++parseCounter}\n`),
    opts: { warmup: 2, minRuns: 5, targetMs: 300 },
  },
  {
    name: "ini.parse_cached_3000",
    fn: () => IniDocument.parse(largeIni3000),
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "ini.set_insert_500_into_1500",
    fn: () => {
      const doc = IniDocument.parse(mediumIni1500)
      for (let i = 1; i <= 500; i++) {
        doc.set(`STYLE${i * 3}`, "EXTRA_KEY", `val_${i}`)
      }
      return doc.toString().length
    },
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 400 },
  },
  {
    name: "ini.remove_500_from_1500",
    fn: () => {
      const doc = IniDocument.parse(mediumIni1500)
      for (let i = 1; i <= 500; i++) {
        doc.remove(`STYLE${i * 3}`, "FONT_SIZE")
      }
      return doc.toString().length
    },
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 400 },
  },
  {
    name: "ini.appendSection_2000_after_read",
    fn: () => {
      const doc = IniDocument.parse("[GLOBAL]\nSTYLE_NUM=0\n")
      doc.sections() // primes sectionList
      for (let i = 1; i <= 2000; i++) {
        doc.appendSection(`STYLE${i}`, [{ key: "NM_COLOR", value: "FF112233" }])
      }
      return doc.sections().length
    },
    opts: { warmup: 1, minRuns: 5, targetMs: 250 },
  },
  {
    name: "ini.entries_all_3000",
    fn: () => {
      const doc = IniDocument.parse(largeIni3000)
      return doc.entries().length
    },
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "palm.parseIniSections_2000",
    fn: () => parseIniSections(palmIni2000).length,
    opts: { warmup: 2, minRuns: 5, targetMs: 250 },
  },

  // ZIP & SkinArchive
  {
    name: "zip.crc32_4MB",
    fn: () => crc32(crcBuf4MB),
    opts: { warmup: 2, minRuns: 5, targetMs: 250 },
  },
  {
    name: "zip.normalizeArchive_250files",
    fn: () => normalizeArchive(skinZipBytes).length,
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "zip.validateArchiveLimits_250files",
    fn: () => { validateArchiveLimits(skinZipBytes); return 1 },
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "zip.unpackArchiveSync_250files",
    fn: () => Object.keys(unpackArchiveSync(skinZipBytes)).length,
    opts: { warmup: 2, minRuns: 5, targetMs: 300 },
  },
  {
    name: "zip.parseZip_corrupt_recover",
    fn: () => parseZip(corruptZipBytes).entries.length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 15, targetMs: 300 },
  },
  {
    name: "zip.patchZip_20_changes",
    fn: () => patchZip(parsedSkinZip, patchChanges).length,
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "skin.open_edit5_save",
    fn: () => {
      const archive = SkinArchive.open(skinZipBytes)
      for (let i = 0; i < 5; i++) {
        archive.setText(`light/skin/port/panel_${i * 5 + 2}.ini`, `[EDITED_${i}]\nKEY=1\n`)
      }
      return archive.toBytes().length
    },
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },

  // PNG / GIF / WAV Codecs
  {
    name: "png.decode_rgba_1080x720",
    fn: () => decodePng(encodedRgbaPng).data.length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "png.decode_indexed_1080x720",
    fn: () => decodePng(encodedIndexedPng).data.length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "png.encode_rgba_1080x720",
    fn: () => encodePng(rgba1080).length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 8, targetMs: 400 },
  },
  {
    name: "png.encode_indexed_1080x720",
    fn: () => encodePng(indexed1080).length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 300 },
  },
  {
    name: "png.resize_1080x720_to_540x360",
    fn: () => resizeImage(rgba1080, 540, 360).data.length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "png.composite_1080x720_sparse",
    fn: () => compositeImage(rgba1080, overlay1080).data.length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "gif.encode_16frames_240x180",
    fn: () => encodeAnimatedGif(gifFrames16, { loop: 0, ditherAlpha: true }).length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 400 },
  },
  {
    name: "gif.decode_16frames_240x180",
    fn: () => decodeGifRgbaFrames(encodedGifBytes).length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "wav.decode_44k_stereo_2s",
    fn: () => decodeWav(wavBytes).samplesDecoded,
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },

  // BDA Protobuf Decode / Encode
  {
    name: "bda.decodeAppearance_large",
    fn: () => decodeBdaAppearanceUncached(bdaAppearanceBytes).panels.size,
    opts: { warmup: 2, minRuns: 5, targetMs: 300 },
  },
  {
    name: "bda.decodeAnimation_large",
    fn: () => decodeBdaAnimation(bdaAnimationBytes).effects.size,
    opts: { warmup: 2, minRuns: 5, targetMs: 300 },
  },
  {
    name: "bda.applyAnimationEffects_20",
    fn: () => applyBdaAnimationEffects(bdaAnimationBytes, desiredEffectsObj, currentEffectsObj).length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },
  {
    name: "bda.convertPlatform_ios",
    fn: () => convertBdaAppearancePlatform(bdaAppearanceBytes, "ios").length,
    opts: { warmup: 1, minRuns: 5, targetMs: 300 },
  },

  // Tiles / Preview / Xunfei Diff
  {
    name: "tiles.iosTileSection_500x500",
    fn: () => {
      const doc = IniDocument.parse(tilesIni500)
      let hits = 0
      for (let i = 1; i <= 500; i++) {
        if (iosTileSection(doc, i)) hits++
      }
      return hits
    },
    opts: { warmup: 1, minRuns: 5, targetMs: 250 },
  },
  {
    name: "tiles.updateTileSlice_200",
    fn: () => {
      const doc = IniDocument.parse(tilesIni500)
      for (let i = 1; i <= 200; i++) {
        updateTileSlice(doc, { index: 500 + i, source: [0, 0, 64, 64] })
      }
      return doc.sections().length
    },
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 300 },
  },
  {
    name: "preview.previewItems_100keys",
    fn: () => {
      const doc = IniDocument.parse(layoutIni100)
      return previewItems(doc, 1080, 680).length
    },
    opts: { warmup: 2, minRuns: 10, targetMs: 250 },
  },
  {
    name: "xunfei.compareScreenshots_400x300",
    fn: () => compareScreenshots(diffImg1, diffImg2).hotspots.length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 10, targetMs: 400 },
  },

  // SSF Cross-Format Conversion
  {
    name: "ssf.convertSsfToBaidu",
    fn: () => convertSsfToBaidu(ssfPkg, sogouBase).archive.names().length,
    opts: { warmup: 1, minRuns: 3, maxRuns: 6, targetMs: 500 },
  },
  {
    name: "ssf.convertBaiduToSsf",
    fn: async () => (await convertBaiduToSsf(bdsDefault)).bytes.length,
    opts: { warmup: 1, minRuns: 2, maxRuns: 5, targetMs: 500 },
  },
]

const selected = filterRe ? benchmarks.filter((b) => filterRe.test(b.name)) : benchmarks
const results = []
for (const b of selected) {
  results.push(await measure(b.name, b.fn, b.opts))
}

if (savePath) {
  writeFileSync(savePath, JSON.stringify({ node: process.version, timestamp: new Date().toISOString(), results }, null, 2))
}

let baselineMap = null
if (comparePath) {
  const prev = JSON.parse(readFileSync(comparePath, "utf8"))
  baselineMap = new Map(prev.results.map((r) => [r.name, r]))
}

if (jsonMode) {
  console.log(JSON.stringify({ node: process.version, results }, null, 2))
} else {
  const pad = (s, n) => String(s).padEnd(n)
  const rpad = (s, n) => String(s).padStart(n)
  if (baselineMap) {
    console.log(`${pad("Benchmark", 36)} ${rpad("Before", 10)} ${rpad("After", 10)} ${rpad("Speedup", 10)}`)
    console.log("-".repeat(70))
    for (const r of results) {
      const b = baselineMap.get(r.name)
      const beforeStr = b ? `${b.medianMs.toFixed(2)} ms` : "n/a"
      const afterStr = `${r.medianMs.toFixed(2)} ms`
      const speedup = b ? `${(b.medianMs / r.medianMs).toFixed(2)}x` : "n/a"
      console.log(`${pad(r.name, 36)} ${rpad(beforeStr, 10)} ${rpad(afterStr, 10)} ${rpad(speedup, 10)}`)
    }
  } else {
    console.log(`${pad("Benchmark", 36)} ${rpad("Median", 10)} ${rpad("Min", 10)} ${rpad("Runs", 6)}`)
    console.log("-".repeat(66))
    for (const r of results) {
      console.log(`${pad(r.name, 36)} ${rpad(r.medianMs.toFixed(2) + " ms", 10)} ${rpad(r.minMs.toFixed(2) + " ms", 10)} ${rpad(r.runs, 6)}`)
    }
  }
}
