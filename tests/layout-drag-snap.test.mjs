import { test } from "node:test"
import assert from "node:assert/strict"
import { createDragSnap, keySpacingGuides } from "../src/layout.ts"

const rect = (x, y) => ({ x, y, width: 20, height: 20 })
const tolerance = { x: 4, y: 4 }
const distances = (result, axis) => result.guides.filter(guide => guide.axis === axis && guide.kind === "distance").map(guide => guide.end - guide.start)

test("aligns parallel edges and centers while snapping the key between equal gaps", () => {
  const snap = createDragSnap([rect(27, 0)], [rect(0, 0), rect(60, 0)])
  const result = snap({ x: 1, y: 2 }, tolerance)
  assert.equal(result.x, 3)
  assert.equal(result.y, 0)
  assert.deepEqual(distances(result, "x"), [10])
  assert.deepEqual(result.guides.filter(guide => guide.kind === "alignment").map(guide => guide.start), [0, 10, 20])
})

test("snaps to a neighboring gap but shows a repeated row measurement only once", () => {
  const snap = createDragSnap([rect(58, 0)], [rect(0, 0), rect(26, 0)])
  const result = snap({ x: -4, y: 1 }, tolerance)
  assert.equal(result.x, -6)
  assert.deepEqual(result.guides.filter(guide => guide.kind === "distance"),
    [{ axis: "x", kind: "distance", start: 46, end: 52, low: 0, high: 20 }])
  const free = snap({ x: 7, y: 1 }, tolerance)
  assert.equal(free.x, 7)
  assert.deepEqual(distances(free, "x"), [6, 19])
})

test("centers a rigid selection between its outside neighbors on either axis", () => {
  const moving = [rect(30, 0), rect(64, 0)]
  const fixed = [rect(0, 0), rect(100, 0)]
  const result = createDragSnap(moving, fixed)({ x: 1, y: 0 }, tolerance)
  assert.equal(result.x, 3)
  assert.deepEqual(distances(result, "x"), [13, 14])
  const transpose = ({ x, y }) => rect(y, x)
  const vertical = createDragSnap(moving.map(transpose), fixed.map(transpose))({ x: 0, y: 1 }, tolerance)
  assert.equal(vertical.y, 3)
  assert.deepEqual(distances(vertical, "y"), [13, 14, 13])
})

test("shows no distance to an overlapping or unrelated key and never snaps a zero drag", () => {
  const snap = createDragSnap([rect(15, 0)], [rect(0, 0), rect(40, 100)])
  assert.deepEqual(snap({ x: 0, y: 0 }, tolerance), { x: 0, y: 0, guides: [] })
  const result = snap({ x: -1, y: 0 }, { x: 2, y: 4 })
  assert.deepEqual(distances(result, "x"), [])
  assert.equal(result.x, -1)
})

test("keeps distinct gaps across the selected key's row and staggered columns", () => {
  const selected = rect(30, 30)
  const fixed = [rect(0, 30), rect(100, 30), rect(130, 30), rect(200, 30),
    rect(15, 0), rect(40, 8), rect(15, 60), rect(15, 92), rect(70, 0)]
  const guides = keySpacingGuides([selected], fixed)
  assert.deepEqual(distances({ guides }, "x"), [10, 50])
  assert.deepEqual(guides.filter(guide => guide.axis === "y").map(({ start, end, low, high }) => [start, end, low, high]),
    [[20, 30, 30, 35], [50, 60, 30, 35], [80, 92, 30, 35], [28, 30, 40, 50]])
  const snap = createDragSnap([selected], fixed)
  assert.deepEqual(snap({ x: 0, y: 0 }, tolerance), { x: 0, y: 0, guides })
  const moved = snap({ x: 6, y: 2 }, tolerance)
  assert.deepEqual(moved.guides.filter(guide => guide.kind === "distance"),
    keySpacingGuides([rect(selected.x + moved.x, selected.y + moved.y)], fixed))
})

test("shows 20 or 21 once per pair of rows, not once per selected column", () => {
  const selected = [rect(0, 41), rect(30, 41)]
  const fixed = [0, 81, 122].flatMap(y => [rect(0, y), rect(30, y)])
  const guides = keySpacingGuides(selected, fixed).filter(guide => guide.axis === "y")
  assert.deepEqual(guides.map(({ start, end }) => [start, end]), [[20, 41], [61, 81], [101, 122]])
  assert.ok(guides.every(({ low, high }) => low === 0 && high === 20), "keeps one real measurement near the selection")
  assert.deepEqual(distances({ guides: keySpacingGuides([...selected, ...fixed.slice(0, 2)], fixed.slice(2)) }, "x"), [10, 10],
    "an equal horizontal gap in a separate row still appears")
})

test("subtracts overlapping spans and merges an uninterrupted gap across strips", () => {
  const guides = keySpacingGuides([rect(0, 0)], [rect(12, 0), rect(40, 0), rect(40, 10), rect(5, 100)])
  assert.deepEqual(guides.filter(guide => guide.axis === "x"),
    [{ axis: "x", kind: "distance", start: 32, end: 40, low: 0, high: 20 }])
})
