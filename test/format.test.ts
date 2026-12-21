import assert from "node:assert/strict"
import { test } from "node:test"
import { isPillMode, mainWindows, pillLabel, resetLong, resetShort, toneOf, windowShort } from "../gui/format.ts"

const NOW = Date.parse("2026-01-01T12:00:00Z")
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString()

test("resetShort: minutes under an hour, never 0m", () => {
  assert.equal(resetShort(at(0.2), NOW), "1m")
  assert.equal(resetShort(at(45), NOW), "45m")
  assert.equal(resetShort(at(58.5), NOW), "59m")
})

test("resetShort: hours rounded to nearest under a day", () => {
  assert.equal(resetShort(at(59.5), NOW), "1h")
  assert.equal(resetShort(at(3 * 60 + 20), NOW), "3h")
  assert.equal(resetShort(at(3 * 60 + 40), NOW), "4h")
  assert.equal(resetShort(at(23 * 60 + 20), NOW), "23h")
  assert.equal(resetShort(at(23 * 60 + 40), NOW), "1d")
})

test("resetShort: days rounded to nearest", () => {
  assert.equal(resetShort(at(5 * 1440 + 11 * 60), NOW), "5d")
  assert.equal(resetShort(at(5 * 1440 + 13 * 60), NOW), "6d")
})

test("resetShort: edge cases", () => {
  assert.equal(resetShort(null, NOW), "")
  assert.equal(resetShort("not a date", NOW), "")
  assert.equal(resetShort(at(-5), NOW), "now")
})

test("resetLong", () => {
  assert.equal(resetLong(at(45), NOW), "45m")
  assert.equal(resetLong(at(3 * 60 + 12), NOW), "3h 12m")
  assert.equal(resetLong(at(5 * 1440 + 4 * 60), NOW), "5d 4h")
})

const windows = [
  { id: "seven_day", label: "Weekly", percent: 6.2, resetsAt: at(5 * 1440) },
  { id: "seven_day_opus", label: "Opus", percent: 1, resetsAt: null },
  { id: "five_hour", label: "Session", percent: 47.4, resetsAt: at(3 * 60) },
]

test("mainWindows: 5h first, then weekly, others dropped", () => {
  assert.deepEqual(mainWindows(windows).map((w) => w.id), ["five_hour", "seven_day"])
})

test("labels: percent first, then time to reset", () => {
  assert.equal(windowShort(windows[2], NOW), "47% 3h")
  assert.equal(windowShort({ ...windows[2], resetsAt: null }, NOW), "47%")
  assert.equal(pillLabel("mine", windows, NOW), "mine · 47% 3h · 6% 5d")
  assert.equal(pillLabel(null, windows, NOW), "47% 3h · 6% 5d")
})

test("toneOf and isPillMode", () => {
  assert.equal(toneOf(74, 75, 90), "success")
  assert.equal(toneOf(75, 75, 90), "warning")
  assert.equal(toneOf(90, 75, 90), "danger")
  assert.ok(isPillMode("auto") && isPillMode("always") && isPillMode("never"))
  assert.ok(!isPillMode("sometimes") && !isPillMode(undefined))
})
