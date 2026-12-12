/**
 * Self-tests for the deterministic Property-Based Testing engine (`tests/helpers/prop-test.mjs`).
 * Verifies PRNG determinism, rose-tree shrinking minimality, combinator invariants,
 * domain generators, and async/sync failure reporting.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { unzipSync } from 'fflate'
import {
  Rng,
  assertProperty,
  assertPropertySync,
  fc,
  formatValue,
  propertyTest,
  sample,
} from './helpers/prop-test.mjs'

test('Rng is deterministic for equal seeds and distinct across different seeds', () => {
  const a = new Rng(123456)
  const b = new Rng(123456)
  const c = new Rng(654321)
  const seqA = Array.from({ length: 32 }, () => a.nextU32())
  const seqB = Array.from({ length: 32 }, () => b.nextU32())
  const seqC = Array.from({ length: 32 }, () => c.nextU32())
  assert.deepEqual(seqA, seqB)
  assert.notDeepEqual(seqA, seqC)
})

test('integer shrinking finds exact minimal failing bound', () => {
  let caught
  try {
    assertPropertySync(
      fc.integer(0, 10000),
      (n) => {
        assert.ok(n < 37, `expected < 37, got ${n}`)
      },
      { runs: 200, seed: 42, name: 'int-bound' },
    )
  } catch (err) {
    caught = err
  }
  assert.ok(caught, 'expected property to fail')
  assert.equal(caught.counterexample, 37)
  assert.match(caught.message, /PROP_SEED=\d+/)
})

test('array shrinking reduces failing array to minimal single element', () => {
  let caught
  try {
    assertPropertySync(
      fc.array(fc.integer(0, 200), { minLength: 0, maxLength: 30 }),
      (arr) => !arr.some((x) => x >= 15),
      { runs: 200, seed: 99, name: 'array-shrink' },
    )
  } catch (err) {
    caught = err
  }
  assert.ok(caught)
  assert.deepEqual(caught.counterexample, [15])
})

test('record & flatMap shrinking reduces structured counterexamples deterministically', async () => {
  const arb = fc.record({
    a: fc.integer(0, 500),
    b: fc.integer(0, 500),
    tag: fc.ascii({ minLength: 0, maxLength: 10 }),
  })
  let first
  let second
  try {
    await assertProperty(arb, async ({ a, b }) => a + b < 25, { runs: 200, seed: 7 })
  } catch (err) {
    first = err
  }
  try {
    await assertProperty(arb, async ({ a, b }) => a + b < 25, { runs: 200, seed: 7 })
  } catch (err) {
    second = err
  }
  assert.ok(first && second)
  assert.deepEqual(first.counterexample, second.counterexample)
  assert.equal(first.counterexample.a + first.counterexample.b, 25)
  assert.equal(first.counterexample.tag, '')
})

propertyTest(
  'domain generators produce well-formed rect, color, rgbaImage, iniDoc, and zipArchive',
  fc.record({
    rect: fc.rect(),
    color: fc.color(),
    img: fc.rgbaImage({ maxWidth: 8, maxHeight: 8 }),
    ini: fc.iniDoc({ maxSections: 4 }),
    zip: fc.zipArchive({ maxFiles: 4, maxFileSize: 32 }),
  }),
  ({ rect, color, img, ini, zip }) => {
    assert.equal(rect.length, 4)
    assert.ok(rect[2] >= 1 && rect[3] >= 1)
    assert.equal(typeof color, 'string')
    assert.equal(img.rgba.length, img.width * img.height * 4)
    assert.equal(typeof ini, 'string')
    const unzipped = unzipSync(zip.bytes)
    assert.equal(Object.keys(unzipped).length, zip.files.size)
    for (const [k, v] of zip.files) {
      assert.deepEqual(unzipped[k], v)
    }
  },
  { runs: 40, sync: true },
)

test('sample and formatValue handle binary and nested structures', () => {
  const s = sample(fc.bytes({ minLength: 30, maxLength: 30 }), 2, 11)
  assert.equal(s.length, 2)
  assert.match(formatValue(s[0]), /^Uint8Array\(30\)\[/)
})
