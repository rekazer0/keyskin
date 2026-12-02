import { test } from "node:test"
import assert from "node:assert/strict"
import { createDragSnap } from "../src/layout.ts"

const rect = (x, y) => ({ x, y, width: 20, height: 20 })
const tolerance = { x: 4, y: 4 }
const distances = (result, axis) => result.guides.filter(guide => guide.axis === axis && guide.kind === "distance").map(guide => guide.end - guide.start)

test("aligns parallel edges and centers while snapping the key between equal gaps", () => {
  const snap = createDragSnap([rect(27, 0)], [rect(0, 0), rect(60, 0)])
  const result = snap({ x: 1, y: 2 }, tolerance)
  assert.equal(result.x, 3)
  assert.equal(result.y, 0)
  assert.deepEqual(distances(result, "x"), [10, 10])
  assert.deepEqual(result.guides.filter(guide => guide.kind === "alignment").map(guide => guide.start), [0, 10, 20])
})

test("repeats a neighboring gap and returns both matching measurements", () => {
  const snap = createDragSnap([rect(58, 0)], [rect(0, 0), rect(26, 0)])
  const result = snap({ x: -4, y: 1 }, tolerance)
  assert.equal(result.x, -6)
  assert.deepEqual(distances(result, "x"), [6, 6])
  const free = snap({ x: 7, y: 1 }, tolerance)
  assert.equal(free.x, 7)
  assert.deepEqual(distances(free, "x"), [19])
})

test("centers a rigid selection between its outside neighbors on either axis", () => {
  const moving = [rect(30, 0), rect(64, 0)]
  const fixed = [rect(0, 0), rect(100, 0)]
  const result = createDragSnap(moving, fixed)({ x: 1, y: 0 }, tolerance)
  assert.equal(result.x, 3)
  assert.deepEqual(distances(result, "x"), [13, 13])
  const transpose = ({ x, y }) => rect(y, x)
  const vertical = createDragSnap(moving.map(transpose), fixed.map(transpose))({ x: 0, y: 1 }, tolerance)
  assert.equal(vertical.y, 3)
  assert.deepEqual(distances(vertical, "y"), [13, 13])
})

test("shows no distance to an overlapping or unrelated key and never snaps a zero drag", () => {
  const snap = createDragSnap([rect(15, 0)], [rect(0, 0), rect(40, 100)])
  assert.deepEqual(snap({ x: 0, y: 0 }, tolerance), { x: 0, y: 0, guides: [] })
  const result = snap({ x: -1, y: 0 }, { x: 2, y: 4 })
  assert.deepEqual(distances(result, "x"), [])
  assert.equal(result.x, -1)
})
