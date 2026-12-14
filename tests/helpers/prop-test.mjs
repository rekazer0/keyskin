/**
 * Zero-dependency deterministic Property-Based Testing (PBT) engine for KeySkin.
 *
 * Features:
 * - Seeded xoshiro128** PRNG with SplitMix32 seeding
 * - Environment overrides: PROP_SEED=<int|str>, PROP_RUNS=<int>
 * - Lazy rose-tree shrinking for compositional minimal counterexamples
 * - Primitive, combinator, and KeySkin-domain generators (INI, rect, color, RGBA, ZIP)
 * - Seamless integration with `node:test` and `node:assert/strict`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zipSync } from 'fflate'

// ---------------------------------------------------------------------------
// Deterministic PRNG: SplitMix32 + xoshiro128**
// ---------------------------------------------------------------------------

export function hashString(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

export function parseSeed(raw, fallback = 0x5eed1234) {
  if (raw === undefined || raw === null || raw === '') return fallback >>> 0
  if (typeof raw === 'number' && Number.isFinite(raw)) return (raw | 0) >>> 0
  const s = String(raw).trim()
  if (/^-?(?:0x[0-9a-f]+|\d+)$/i.test(s)) return (Number(s) | 0) >>> 0
  return hashString(s)
}

function splitmix32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x9e3779b9) >>> 0
    let t = a ^ (a >>> 16)
    t = Math.imul(t, 0x21f0aaad) >>> 0
    t = t ^ (t >>> 15)
    t = Math.imul(t, 0x735a2d97) >>> 0
    return (t ^ (t >>> 15)) >>> 0
  }
}

function rotl32(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0
}

export class Rng {
  constructor(seed) {
    const sm = splitmix32(parseSeed(seed))
    this.s0 = sm()
    this.s1 = sm()
    this.s2 = sm()
    this.s3 = sm()
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 1
  }

  /** Uniform uint32 in [0, 0xffffffff] */
  nextU32() {
    const result = Math.imul(rotl32(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0
    const t = (this.s1 << 9) >>> 0
    this.s2 ^= this.s0
    this.s3 ^= this.s1
    this.s1 ^= this.s2
    this.s0 ^= this.s3
    this.s2 ^= t
    this.s3 = rotl32(this.s3, 11)
    return result
  }

  /** Uniform float in [0, 1) */
  nextFloat() {
    return this.nextU32() / 4294967296
  }

  /** Uniform integer in [min, max] inclusive */
  int(min, max) {
    if (min > max) throw new RangeError(`Rng.int: min (${min}) > max (${max})`)
    if (min === max) return min
    const range = max - min + 1
    if (range <= 0x100000000) {
      // Rejection sampling to avoid modulo bias
      const limit = Math.floor(0x100000000 / range) * range
      let v = this.nextU32()
      while (v >= limit) v = this.nextU32()
      return min + (v % range)
    }
    return Math.floor(min + this.nextFloat() * range)
  }

  bool(probTrue = 0.5) {
    return this.nextFloat() < probTrue
  }

  pick(items) {
    if (!items.length) throw new RangeError('Rng.pick: empty array')
    return items[this.int(0, items.length - 1)]
  }

  fork() {
    return new Rng(this.nextU32() ^ (this.nextU32() * 0x9e3779b1))
  }
}

// ---------------------------------------------------------------------------
// ShrinkTree (Rose Tree)
// ---------------------------------------------------------------------------

export function shrinkTree(value, shrinkFn = emptyIter) {
  return { value, shrink: shrinkFn }
}

function* emptyIter() {}

function mapTree(tree, fn) {
  return {
    value: fn(tree.value),
    *shrink() {
      for (const child of tree.shrink()) {
        yield mapTree(child, fn)
      }
    },
  }
}

function flatMapTree(tree, fn) {
  const inner = fn(tree.value)
  return {
    value: inner.value,
    *shrink() {
      // First try shrinking the outer value (often makes big structural jumps)
      for (const outerChild of tree.shrink()) {
        yield flatMapTree(outerChild, fn)
      }
      // Then shrink the inner value
      for (const innerChild of inner.shrink()) {
        yield innerChild
      }
    },
  }
}

function filterTree(tree, pred) {
  return {
    value: tree.value,
    *shrink() {
      for (const child of tree.shrink()) {
        if (pred(child.value)) {
          yield filterTree(child, pred)
        }
      }
    },
  }
}

// Binary search integer shrinking toward target (0 if in [min, max], else nearest bound)
function* shrinkIntValues(value, min, max) {
  const target = min <= 0 && 0 <= max ? 0 : (Math.abs(min) <= Math.abs(max) ? min : max)
  if (value === target) return
  yield target
  let diff = value - target
  while (Math.abs(diff) > 1) {
    diff = diff > 0 ? Math.trunc(diff / 2) : Math.trunc(diff / 2)
    const candidate = value - diff
    if (candidate !== value && candidate !== target && candidate >= min && candidate <= max) {
      yield candidate
    }
  }
  const step = value > target ? value - 1 : value + 1
  if (step !== target && step >= min && step <= max) {
    yield step
  }
}

function intTree(value, min, max) {
  return {
    value,
    *shrink() {
      for (const next of shrinkIntValues(value, min, max)) {
        yield intTree(next, min, max)
      }
    },
  }
}

function floatTree(value, min, max) {
  return {
    value,
    *shrink() {
      if (!Number.isFinite(value)) {
        if (min <= 0 && 0 <= max) yield floatTree(0, min, max)
        yield floatTree(min, min, max)
        return
      }
      const target = min <= 0 && 0 <= max ? 0 : (Math.abs(min) <= Math.abs(max) ? min : max)
      if (value === target) return
      yield floatTree(target, min, max)
      const trunc = Math.trunc(value)
      if (trunc !== value && trunc >= min && trunc <= max) {
        yield floatTree(trunc, min, max)
      }
      const mid = (value + target) / 2
      if (mid !== value && mid !== target && Number.isFinite(mid) && mid >= min && mid <= max) {
        yield floatTree(mid, min, max)
      }
    },
  }
}

function arrayTree(trees, minLength) {
  return {
    value: trees.map((t) => t.value),
    *shrink() {
      const len = trees.length
      if (len > minLength) {
        // Jump straight to minLength
        if (minLength === 0) {
          yield arrayTree([], 0)
        } else {
          yield arrayTree(trees.slice(0, minLength), minLength)
        }
        // Try halves / chunks removal
        let chunk = Math.floor(len / 2)
        while (chunk >= 1) {
          for (let start = 0; start + chunk <= len; start += chunk) {
            if (len - chunk >= minLength) {
              const next = trees.slice(0, start).concat(trees.slice(start + chunk))
              yield arrayTree(next, minLength)
            }
          }
          if (chunk === 1) break
          chunk = Math.floor(chunk / 2)
        }
      }
      // Shrink individual elements in place
      for (let i = 0; i < len; i++) {
        for (const child of trees[i].shrink()) {
          const next = trees.slice()
          next[i] = child
          yield arrayTree(next, minLength)
        }
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Arbitrary class & fluent combinators
// ---------------------------------------------------------------------------

export class Arbitrary {
  /** @param {(rng: Rng, size: number) => { value: any, shrink: () => Iterable<any> }} generate */
  constructor(generate) {
    this.generate = generate
  }

  map(fn) {
    return new Arbitrary((rng, size) => mapTree(this.generate(rng, size), fn))
  }

  flatMap(fn) {
    return new Arbitrary((rng, size) => {
      const innerSeed = rng.nextU32()
      const outer = this.generate(rng, size)
      return flatMapTree(outer, (val) => fn(val).generate(new Rng(innerSeed), size))
    })
  }

  chain(fn) {
    return this.flatMap(fn)
  }

  filter(pred, maxTries = 64) {
    return new Arbitrary((rng, size) => {
      for (let i = 0; i < maxTries; i++) {
        const tree = this.generate(rng, size)
        if (pred(tree.value)) return filterTree(tree, pred)
      }
      throw new Error(`Arbitrary.filter failed to satisfy predicate after ${maxTries} attempts`)
    })
  }
}

// ---------------------------------------------------------------------------
// Primitive & Combinator Generators
// ---------------------------------------------------------------------------

export const fc = {
  constant(value) {
    return new Arbitrary(() => shrinkTree(value))
  },

  constantFrom(...values) {
    if (!values.length) throw new RangeError('constantFrom requires at least one value')
    return new Arbitrary((rng) => {
      const idx = rng.int(0, values.length - 1)
      return {
        value: values[idx],
        *shrink() {
          for (let i = 0; i < idx; i++) {
            yield shrinkTree(values[i])
          }
        },
      }
    })
  },

  boolean(probTrue = 0.5) {
    return new Arbitrary((rng) => {
      const v = rng.bool(probTrue)
      return {
        value: v,
        *shrink() {
          if (v) yield shrinkTree(false)
        },
      }
    })
  },

  integer(min = -1000, max = 1000) {
    if (typeof min === 'object' && min !== null) {
      const opts = min
      min = opts.min ?? -1000
      max = opts.max ?? 1000
    }
    if (min > max) throw new RangeError(`integer: min (${min}) > max (${max})`)
    const edges = [min, max, 0, 1, -1, 2, -2].filter((v, i, a) => v >= min && v <= max && a.indexOf(v) === i)
    return new Arbitrary((rng) => {
      const v = edges.length > 0 && rng.bool(0.12) ? rng.pick(edges) : rng.int(min, max)
      return intTree(v, min, max)
    })
  },

  nat(max = 1000) {
    return fc.integer(0, max)
  },

  float(min = -1000, max = 1000, opts = {}) {
    if (typeof min === 'object' && min !== null) {
      opts = min
      min = opts.min ?? -1000
      max = opts.max ?? 1000
    }
    const { allowNaN = false, allowInfinity = false, noDefaultInfinity = true } = opts
    const edges = [0, -0, 1, -1, 0.5, -0.5, min, max].filter((v) => v >= min && v <= max)
    return new Arbitrary((rng) => {
      if (allowNaN && rng.bool(0.05)) return floatTree(NaN, min, max)
      if ((allowInfinity || !noDefaultInfinity) && rng.bool(0.05)) {
        return floatTree(rng.bool() ? Infinity : -Infinity, min, max)
      }
      const v = edges.length && rng.bool(0.12)
        ? rng.pick(edges)
        : min + rng.nextFloat() * (max - min)
      return floatTree(v, min, max)
    })
  },

  oneOf(...arbs) {
    if (arbs.length === 1 && Array.isArray(arbs[0])) arbs = arbs[0]
    if (!arbs.length) throw new RangeError('oneOf requires at least one arbitrary')
    return new Arbitrary((rng, size) => {
      const idx = rng.int(0, arbs.length - 1)
      const chosen = arbs[idx].generate(rng, size)
      if (idx === 0) return chosen
      const fallbackSeed = rng.nextU32()
      return {
        value: chosen.value,
        *shrink() {
          yield arbs[0].generate(new Rng(fallbackSeed), size)
          yield* chosen.shrink()
        },
      }
    })
  },

  frequency(...weighted) {
    if (weighted.length === 1 && Array.isArray(weighted[0]) && Array.isArray(weighted[0][0])) {
      weighted = weighted[0]
    }
    const total = weighted.reduce((sum, [w]) => sum + w, 0)
    if (total <= 0) throw new RangeError('frequency requires positive total weight')
    return new Arbitrary((rng, size) => {
      let pick = rng.nextFloat() * total
      let chosenIdx = weighted.length - 1
      for (let i = 0; i < weighted.length; i++) {
        pick -= weighted[i][0]
        if (pick < 0) {
          chosenIdx = i
          break
        }
      }
      const tree = weighted[chosenIdx][1].generate(rng, size)
      if (chosenIdx === 0) return tree
      const fallbackSeed = rng.nextU32()
      return {
        value: tree.value,
        *shrink() {
          yield weighted[0][1].generate(new Rng(fallbackSeed), size)
          yield* tree.shrink()
        },
      }
    })
  },

  option(arb, nilProb = 0.2) {
    return new Arbitrary((rng, size) => {
      if (rng.bool(nilProb)) return shrinkTree(undefined)
      const inner = arb.generate(rng, size)
      return {
        value: inner.value,
        *shrink() {
          yield shrinkTree(undefined)
          yield* inner.shrink()
        },
      }
    })
  },

  nullable(arb, nilProb = 0.2) {
    return new Arbitrary((rng, size) => {
      if (rng.bool(nilProb)) return shrinkTree(null)
      const inner = arb.generate(rng, size)
      return {
        value: inner.value,
        *shrink() {
          yield shrinkTree(null)
          yield* inner.shrink()
        },
      }
    })
  },

  tuple(...arbs) {
    return new Arbitrary((rng, size) => {
      const trees = arbs.map((a) => a.generate(rng, size))
      const build = (current) => ({
        value: current.map((t) => t.value),
        *shrink() {
          for (let i = 0; i < current.length; i++) {
            for (const child of current[i].shrink()) {
              const next = current.slice()
              next[i] = child
              yield build(next)
            }
          }
        },
      })
      return build(trees)
    })
  },

  record(shape) {
    const keys = Object.keys(shape)
    const arbs = keys.map((k) => shape[k])
    return fc.tuple(...arbs).map((values) => {
      const obj = {}
      for (let i = 0; i < keys.length; i++) obj[keys[i]] = values[i]
      return obj
    })
  },

  array(arb, opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 20
    return new Arbitrary((rng, size) => {
      const effMax = Math.max(minLength, Math.min(maxLength, minLength + Math.ceil((maxLength - minLength) * Math.min(1, size / 20))))
      const len = rng.bool(0.1) ? minLength : rng.int(minLength, effMax)
      const trees = []
      for (let i = 0; i < len; i++) trees.push(arb.generate(rng, size))
      return arrayTree(trees, minLength)
    })
  },

  uniqueArray(arb, opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 15
    const keyFn = opts.key ?? ((v) => v)
    return new Arbitrary((rng, size) => {
      const targetLen = rng.int(minLength, maxLength)
      const seen = new Set()
      const trees = []
      for (let attempt = 0; trees.length < targetLen && attempt < targetLen * 8 + 16; attempt++) {
        const t = arb.generate(rng, size)
        const k = keyFn(t.value)
        if (!seen.has(k)) {
          seen.add(k)
          trees.push(t)
        }
      }
      // Filter shrinking to maintain uniqueness
      const base = arrayTree(trees, minLength)
      return filterTree(base, (arr) => {
        const s = new Set()
        for (const item of arr) {
          const k = keyFn(item)
          if (s.has(k)) return false
          s.add(k)
        }
        return true
      })
    })
  },

  dict(keyArb, valArb, opts = {}) {
    return fc.uniqueArray(fc.tuple(keyArb, valArb), {
      minLength: opts.minLength ?? 0,
      maxLength: opts.maxLength ?? 12,
      key: ([k]) => k,
    }).map((entries) => Object.fromEntries(entries))
  },

  char(charset) {
    const chars = typeof charset === 'string'
      ? Array.from(charset)
      : charset ?? Array.from('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- .')
    return fc.constantFrom(...chars)
  },

  ascii(opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 24
    const charset = opts.charset ?? 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./:,= [](){}'
    return fc.array(fc.char(charset), { minLength, maxLength }).map((a) => a.join(''))
  },

  ident(opts = {}) {
    const minLength = opts.minLength ?? 1
    const maxLength = opts.maxLength ?? 16
    return fc.array(fc.char('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'), { minLength, maxLength })
      .map((a) => a.join(''))
  },

  unicode(opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 24
    const pool = [
      'a', 'b', 'Z', '0', '9', '_', '-', ' ', '.', ',', '=', '[', ']',
      '中', '文', '键', '设', '上', '档', '符', '号', 'あ', 'カ', '한',
      '😀', '🎨', '✨', '\t', '\r', '\n', '\uFEFF', '\0',
    ]
    const filtered = opts.noControl
      ? pool.filter((c) => c !== '\r' && c !== '\n' && c !== '\0' && c !== '\uFEFF')
      : pool
    return fc.array(fc.constantFrom(...filtered), { minLength, maxLength }).map((a) => a.join(''))
  },

  string(opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 24
    return fc.frequency(
      [5, fc.ascii({ minLength, maxLength })],
      [3, fc.unicode({ minLength, maxLength, noControl: opts.noControl })],
      [2, fc.ident({ minLength, maxLength: Math.max(minLength, Math.min(maxLength, 12)) })],
    )
  },

  bytes(opts = {}) {
    const minLength = opts.minLength ?? 0
    const maxLength = opts.maxLength ?? 64
    return fc.array(fc.integer(0, 255), { minLength, maxLength }).map((arr) => Uint8Array.from(arr))
  },

  sized(fn) {
    return new Arbitrary((rng, size) => fn(size).generate(rng, size))
  },

  // -------------------------------------------------------------------------
  // KeySkin Domain Generators
  // -------------------------------------------------------------------------

  /** [x, y, w, h] rectangle tuple */
  rect(opts = {}) {
    const minCoord = opts.minCoord ?? 0
    const maxCoord = opts.maxCoord ?? 1080
    const minDim = opts.minDim ?? 1
    const maxDim = opts.maxDim ?? 1080
    const num = opts.float
      ? (a, b) => fc.float(a, b)
      : (a, b) => fc.integer(a, b)
    return fc.tuple(num(minCoord, maxCoord), num(minCoord, maxCoord), num(minDim, maxDim), num(minDim, maxDim))
  },

  /** Color string in various skin formats */
  color(opts = {}) {
    const format = opts.format ?? 'any'
    const hexByte = fc.integer(0, 255).map((n) => n.toString(16).padStart(2, '0'))
    const rgb6 = fc.tuple(hexByte, hexByte, hexByte).map(([r, g, b]) => `${r}${g}${b}`)
    const argb8 = fc.tuple(hexByte, hexByte, hexByte, hexByte).map(([a, r, g, b]) => `${a}${r}${g}${b}`)
    if (format === 'hex6') return rgb6.map((s) => `#${s}`)
    if (format === 'hex8') return argb8.map((s) => `#${s}`)
    if (format === '0x') return fc.oneOf(rgb6.map((s) => `0x${s}`), argb8.map((s) => `0x${s}`))
    if (format === 'bare6') return rgb6
    return fc.oneOf(
      rgb6.map((s) => `#${s}`),
      argb8.map((s) => `#${s}`),
      rgb6.map((s) => `0x${s}`),
      rgb6,
      rgb6.map((s) => `#${s.toUpperCase()}`),
    )
  },

  /** Realistic INI document string with configurable sections, duplicates, CRLF, BOM, comments */
  iniDoc(opts = {}) {
    const maxSections = opts.maxSections ?? 8
    const maxEntries = opts.maxEntries ?? 6
    const allowDuplicateSections = opts.allowDuplicateSections ?? true
    const allowNotes = opts.allowNotes ?? true
    const allowBom = opts.allowBom ?? true
    const sectionNameArb = fc.oneOf(
      fc.constantFrom('PANEL', 'GLOBAL', 'STYLE1', 'STYLE2', 'KEY1', 'KEY2', 'KEY3', 'IMG1', 'IMG2'),
      fc.ident({ minLength: 1, maxLength: 10 }).map((s) => s.toUpperCase()),
    )
    const keyNameArb = fc.oneOf(
      fc.constantFrom('VIEW_RECT', 'TOUCH_RECT', 'NM_IMG', 'HL_IMG', 'SHOW', 'CENTER', 'SOURCE_RECT', 'INNER_RECT', 'TILE_NUM', 'KEY_NUM'),
      fc.ident({ minLength: 1, maxLength: 12 }).map((s) => s.toUpperCase()),
    )
    const valArb = fc.oneOf(
      fc.constantFrom('0,0,100,80', '1', '0', 'keys,1', '#ff00aa', '', '上档', 'a=b,c'),
      fc.ascii({ minLength: 0, maxLength: 16, charset: 'abcdefghijklmnopqrstuvwxyz0123456789,_-.#/: ' }),
    )
    const noteArb = allowNotes
      ? fc.constantFrom('', '', '', '上档', ' 符号', ' ; note')
      : fc.constant('')
    const sectionArb = fc.record({
      name: sectionNameArb,
      note: noteArb,
      entries: fc.array(fc.record({ key: keyNameArb, value: valArb }), { minLength: 0, maxLength: maxEntries }),
      comment: fc.constantFrom('', '', '; comment line', '# hash comment'),
      trailingBlanks: fc.integer(0, 2),
    })
    const sectionsArb = allowDuplicateSections
      ? fc.array(sectionArb, { minLength: 0, maxLength: maxSections })
      : fc.uniqueArray(sectionArb, { minLength: 0, maxLength: maxSections, key: (s) => s.name })
    return fc.record({
      bom: allowBom ? fc.boolean(0.2) : fc.constant(false),
      eol: fc.constantFrom('\n', '\r\n'),
      trailingEol: fc.boolean(0.7),
      sections: sectionsArb,
    }).map(({ bom, eol, trailingEol, sections }) => {
      const lines = []
      for (const sec of sections) {
        if (sec.comment) lines.push(sec.comment)
        lines.push(`[${sec.name}]${sec.note}`)
        for (const { key, value } of sec.entries) {
          lines.push(`${key}=${value}`)
        }
        for (let b = 0; b < sec.trailingBlanks; b++) lines.push('')
      }
      const body = lines.join(eol) + (trailingEol && lines.length ? eol : '')
      return (bom ? '\uFEFF' : '') + body
    })
  },

  /** Small RGBA image `{ width, height, rgba }` for fast codec property testing */
  rgbaImage(opts = {}) {
    const minW = opts.minWidth ?? 1
    const maxW = opts.maxWidth ?? 16
    const minH = opts.minHeight ?? 1
    const maxH = opts.maxHeight ?? 16
    const opaque = opts.opaque ?? false
    return fc.tuple(fc.integer(minW, maxW), fc.integer(minH, maxH)).flatMap(([width, height]) => {
      const pixelCount = width * height
      // Generate a small palette + indices so shrinking & generation stay fast and cover both flat & noisy images
      return fc.record({
        mode: fc.constantFrom('solid', 'palette', 'gradient', 'noise'),
        palette: fc.array(
          fc.tuple(
            fc.integer(0, 255),
            fc.integer(0, 255),
            fc.integer(0, 255),
            opaque ? fc.constant(255) : fc.frequency([4, fc.constant(255)], [2, fc.constant(0)], [4, fc.integer(1, 254)]),
          ),
          { minLength: 1, maxLength: 8 },
        ),
        seed: fc.integer(0, 0xffff),
      }).map(({ mode, palette, seed }) => {
        const rgba = new Uint8Array(pixelCount * 4)
        const prng = new Rng(seed)
        for (let i = 0; i < pixelCount; i++) {
          let r, g, b, a
          if (mode === 'solid') {
            ;[r, g, b, a] = palette[0]
          } else if (mode === 'palette') {
            ;[r, g, b, a] = palette[i % palette.length]
          } else if (mode === 'gradient') {
            const x = i % width
            const y = Math.floor(i / width)
            r = Math.round((x * 255) / Math.max(1, width - 1))
            g = Math.round((y * 255) / Math.max(1, height - 1))
            b = (seed + x + y) & 255
            a = opaque ? 255 : palette[0][3]
          } else {
            r = prng.int(0, 255)
            g = prng.int(0, 255)
            b = prng.int(0, 255)
            a = opaque ? 255 : prng.int(0, 255)
          }
          const o = i * 4
          rgba[o] = r
          rgba[o + 1] = g
          rgba[o + 2] = b
          rgba[o + 3] = a
        }
        return { width, height, rgba }
      })
    })
  },

  /** Valid ZIP archive `{ files: Map<string, Uint8Array>, bytes: Uint8Array }` */
  zipArchive(opts = {}) {
    const minFiles = opts.minFiles ?? 0
    const maxFiles = opts.maxFiles ?? 8
    const maxFileSize = opts.maxFileSize ?? 128
    const nameArb = opts.nameArb ?? fc.oneOf(
      fc.constantFrom('res/default.css', 'skin/res/default.css', 'light/skin/res/keys.png', 'skin.ini', 'info.plist', 'a/b/c.txt'),
      fc.array(fc.ident({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('/') + '.txt'),
    )
    const entryArb = fc.tuple(nameArb, fc.bytes({ minLength: 0, maxLength: maxFileSize }))
    return fc.uniqueArray(entryArb, {
      minLength: minFiles,
      maxLength: maxFiles,
      key: ([name]) => name.toLowerCase(),
    }).map((entries) => {
      const files = new Map(entries)
      const obj = {}
      for (const [k, v] of entries) obj[k] = v
      const bytes = zipSync(obj)
      return { files, bytes }
    })
  },

  /** Safe and adversarial archive paths */
  skinPath(opts = {}) {
    if (opts.adversarial) {
      return fc.oneOf(
        fc.constantFrom(
          '../evil.txt',
          '../../etc/passwd',
          'a/../../evil.txt',
          '/absolute/path.png',
          '\\windows\\path.png',
          'C:\\Windows\\win.ini',
          'dir/..\\escape.png',
          'null\0byte.png',
          '',
          '.',
          '..',
          'a/./b/../c.ini',
        ),
        fc.array(fc.constantFrom('..', '.', 'skin', 'res', 'a', '', '中文'), { minLength: 1, maxLength: 5 })
          .map((parts) => parts.join('/')),
      )
    }
    return fc.array(fc.ident({ minLength: 1, maxLength: 10 }), { minLength: 1, maxLength: 4 })
      .map((parts) => parts.join('/'))
  },
}

// ---------------------------------------------------------------------------
// Formatting helpers for counterexample reports
// ---------------------------------------------------------------------------

export function formatValue(val, depth = 0) {
  if (depth > 4) return '…'
  if (val === null) return 'null'
  if (val === undefined) return 'undefined'
  if (typeof val === 'string') return JSON.stringify(val.length > 200 ? val.slice(0, 200) + `…(${val.length})` : val)
  if (typeof val === 'number') return Object.is(val, -0) ? '-0' : String(val)
  if (typeof val === 'boolean' || typeof val === 'bigint') return String(val)
  if (val instanceof Uint8Array) {
    const hex = Array.from(val.slice(0, 24), (b) => b.toString(16).padStart(2, '0')).join(' ')
    return `Uint8Array(${val.length})[${hex}${val.length > 24 ? ' …' : ''}]`
  }
  if (val instanceof Map) {
    const items = Array.from(val.entries()).slice(0, 8).map(([k, v]) => `${formatValue(k, depth + 1)} => ${formatValue(v, depth + 1)}`)
    return `Map(${val.size}){ ${items.join(', ')}${val.size > 8 ? ', …' : ''} }`
  }
  if (val instanceof Set) {
    const items = Array.from(val.values()).slice(0, 8).map((v) => formatValue(v, depth + 1))
    return `Set(${val.size}){ ${items.join(', ')}${val.size > 8 ? ', …' : ''} }`
  }
  if (Array.isArray(val)) {
    const items = val.slice(0, 12).map((v) => formatValue(v, depth + 1))
    return `[${items.join(', ')}${val.length > 12 ? `, …(${val.length})` : ''}]`
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val)
    const items = keys.slice(0, 12).map((k) => `${k}: ${formatValue(val[k], depth + 1)}`)
    return `{ ${items.join(', ')}${keys.length > 12 ? `, …(${keys.length})` : ''} }`
  }
  return String(val)
}

// ---------------------------------------------------------------------------
// Execution & Shrinking Engine
// ---------------------------------------------------------------------------

function resolveRuns(optionRuns) {
  const envRuns = process.env.PROP_RUNS
  if (envRuns !== undefined && envRuns !== '') {
    const parsed = Number.parseInt(envRuns, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return optionRuns ?? 80
}

function resolveSeed(optionSeed, name) {
  const envSeed = process.env.PROP_SEED
  const baseSeed = envSeed !== undefined && envSeed !== ''
    ? parseSeed(envSeed)
    : optionSeed !== undefined
      ? parseSeed(optionSeed)
      : 0x5eed1234
  const streamSeed = (baseSeed ^ (name ? hashString(name) : 0)) >>> 0
  return { baseSeed, streamSeed }
}

async function evaluatePredicate(predicate, value) {
  try {
    const result = await predicate(value)
    if (result === false) {
      return { failed: true, error: new assert.AssertionError({ message: 'Property predicate returned false' }) }
    }
    return { failed: false, error: null }
  } catch (error) {
    return { failed: true, error }
  }
}

function evaluatePredicateSync(predicate, value) {
  try {
    const result = predicate(value)
    if (result && typeof result.then === 'function') {
      throw new TypeError('Async predicate passed to assertPropertySync; use await assertProperty instead')
    }
    if (result === false) {
      return { failed: true, error: new assert.AssertionError({ message: 'Property predicate returned false' }) }
    }
    return { failed: false, error: null }
  } catch (error) {
    return { failed: true, error }
  }
}

async function shrinkFailure(tree, predicate, initialError, maxShrinks) {
  let current = tree
  let currentError = initialError
  let shrinkSteps = 0
  let evaluations = 0

  while (evaluations < maxShrinks) {
    let improved = false
    for (const candidate of current.shrink()) {
      evaluations++
      const outcome = await evaluatePredicate(predicate, candidate.value)
      if (outcome.failed) {
        current = candidate
        currentError = outcome.error
        shrinkSteps++
        improved = true
        break
      }
      if (evaluations >= maxShrinks) break
    }
    if (!improved) break
  }

  return { value: current.value, error: currentError, shrinkSteps, evaluations }
}

function shrinkFailureSync(tree, predicate, initialError, maxShrinks) {
  let current = tree
  let currentError = initialError
  let shrinkSteps = 0
  let evaluations = 0

  while (evaluations < maxShrinks) {
    let improved = false
    for (const candidate of current.shrink()) {
      evaluations++
      const outcome = evaluatePredicateSync(predicate, candidate.value)
      if (outcome.failed) {
        current = candidate
        currentError = outcome.error
        shrinkSteps++
        improved = true
        break
      }
      if (evaluations >= maxShrinks) break
    }
    if (!improved) break
  }

  return { value: current.value, error: currentError, shrinkSteps, evaluations }
}

function buildFailureError({ name, seed, trial, runs, original, shrunk, shrinkSteps, error }) {
  const errMsg = error instanceof Error ? error.message : String(error)
  const lines = [
    `Property failed${name ? ` (${name})` : ''} on trial ${trial + 1}/${runs}`,
    `  Seed: ${seed} (reproduce with PROP_SEED=${seed})`,
    `  Shrink steps: ${shrinkSteps}`,
    `  Counterexample: ${formatValue(shrunk)}`,
  ]
  if (shrinkSteps > 0) {
    lines.push(`  Original input: ${formatValue(original)}`)
  }
  lines.push(`  Cause: ${errMsg}`)
  const wrapped = new assert.AssertionError({
    message: lines.join('\n'),
    actual: shrunk,
    expected: 'property to hold for all generated inputs',
    operator: 'property',
  })
  wrapped.cause = error
  wrapped.counterexample = shrunk
  wrapped.seed = seed
  wrapped.shrinkSteps = shrinkSteps
  return wrapped
}

/**
 * Run a property check (sync or async predicate) with deterministic shrinking.
 */
export async function assertProperty(arb, predicate, options = {}) {
  const runs = resolveRuns(options.runs)
  const { baseSeed, streamSeed } = resolveSeed(options.seed, options.name)
  const maxShrinks = options.maxShrinks ?? 400
  const rng = new Rng(streamSeed)

  for (let trial = 0; trial < runs; trial++) {
    const size = Math.min(40, Math.floor((trial * 40) / Math.max(1, runs - 1)) + 1)
    const tree = arb.generate(rng, size)
    const outcome = await evaluatePredicate(predicate, tree.value)
    if (outcome.failed) {
      const shrunk = await shrinkFailure(tree, predicate, outcome.error, maxShrinks)
      throw buildFailureError({
        name: options.name,
        seed: baseSeed,
        trial,
        runs,
        original: tree.value,
        shrunk: shrunk.value,
        shrinkSteps: shrunk.shrinkSteps,
        error: shrunk.error,
      })
    }
  }
}

/**
 * Synchronous property check (zero Promise overhead for hot pure-function tests).
 */
export function assertPropertySync(arb, predicate, options = {}) {
  const runs = resolveRuns(options.runs)
  const { baseSeed, streamSeed } = resolveSeed(options.seed, options.name)
  const maxShrinks = options.maxShrinks ?? 400
  const rng = new Rng(streamSeed)

  for (let trial = 0; trial < runs; trial++) {
    const size = Math.min(40, Math.floor((trial * 40) / Math.max(1, runs - 1)) + 1)
    const tree = arb.generate(rng, size)
    const outcome = evaluatePredicateSync(predicate, tree.value)
    if (outcome.failed) {
      const shrunk = shrinkFailureSync(tree, predicate, outcome.error, maxShrinks)
      throw buildFailureError({
        name: options.name,
        seed: baseSeed,
        trial,
        runs,
        original: tree.value,
        shrunk: shrunk.value,
        shrinkSteps: shrunk.shrinkSteps,
        error: shrunk.error,
      })
    }
  }
}

/**
 * Register a `node:test` property test with optional bug-family metadata annotation.
 *
 * Options:
 * - runs: number of trials (default 80, overridable via PROP_RUNS)
 * - seed: explicit seed (overridable via PROP_SEED)
 * - maxShrinks: shrink evaluation budget (default 400)
 * - family: bug family ID (e.g., 'BUG-INI-01')
 * - commits: array of git commit SHAs covered by this property
 * - sync: if true, uses zero-async assertPropertySync
 */
export function propertyTest(name, arb, predicate, options = {}) {
  const tag = options.family ? `[${options.family}] ` : ''
  const fullName = `${tag}${name}`
  if (options.sync) {
    return test(fullName, () => {
      assertPropertySync(arb, predicate, { ...options, name: fullName })
    })
  }
  return test(fullName, async () => {
    await assertProperty(arb, predicate, { ...options, name: fullName })
  })
}

/** Generate `count` sample values from an arbitrary (useful for debugging). */
export function sample(arb, count = 10, seed = 42) {
  const rng = new Rng(seed)
  const out = []
  for (let i = 0; i < count; i++) {
    out.push(arb.generate(rng, Math.min(40, i + 1)).value)
  }
  return out
}
