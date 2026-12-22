import assert from "node:assert/strict"
import { test } from "node:test"
import { elapsedFraction, elapsedText, isPillMode, mainWindows, pillLabel, resetLong, resetShort, toneOf, worstTone, windowShort } from "../gui/format.ts"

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

const win = (id: string, percent: number, minutesLeft: number | null) => ({
  id,
  label: id,
  percent,
  resetsAt: minutesLeft === null ? null : at(minutesLeft),
})

test("elapsedFraction and elapsedText", () => {
  // 2h 1m left of 5h: 2h 59m (about 60%) elapsed.
  assert.equal(elapsedFraction(win("five_hour", 58, 121), NOW)!.toFixed(3), "0.597")
  assert.equal(elapsedText(win("five_hour", 58, 121), NOW), "2h 59m of 5h elapsed")
  // Day 2 of 7: 5d 14h left.
  assert.equal(elapsedText(win("seven_day", 8, (5 * 24 + 14) * 60), NOW), "1d 10h of 7d elapsed")
  assert.equal(elapsedFraction(win("weekly:weekly_model:Fable", 1, 7 * 1440), NOW), 0)
  assert.equal(elapsedFraction(win("five_hour", 1, null), NOW), null)
  assert.equal(elapsedFraction(win("five_hour", 1, 10 * 60), NOW), null) // reset further away than the window
  assert.equal(elapsedFraction(win("unknown", 1, 60), NOW), null)
})

test("toneOf: thresholds first, then pace", () => {
  assert.equal(toneOf(win("five_hour", 95, 60), 75, 90, NOW), "danger")
  assert.equal(toneOf(win("five_hour", 80, 60), 75, 90, NOW), "warning")
  // The two windows from the example: session on pace, week well behind.
  assert.equal(toneOf(win("five_hour", 58, 121), 75, 90, NOW), "success")
  assert.equal(toneOf(win("seven_day", 8, (5 * 24 + 14) * 60), 75, 90, NOW), "accent")
  // Just over half the pace is not relaxed.
  assert.equal(toneOf(win("seven_day", 11, (5 * 24 + 14) * 60), 75, 90, NOW), "success")
  // Too early in the window, or no pace: plain success...
  assert.equal(toneOf(win("five_hour", 3, 280), 75, 90, NOW), "success")
  assert.equal(toneOf(win("five_hour", 3, null), 75, 90, NOW), "success")
  // ...unless nothing is used yet.
  assert.equal(toneOf(win("seven_day", 0, 7 * 1440 - 60), 75, 90, NOW), "accent")
  // Session limits are never blue, even when unused or well behind pace.
  assert.equal(toneOf(win("five_hour", 0.4, null), 75, 90, NOW), "success")
  assert.equal(toneOf(win("five_hour", 5, 60), 75, 90, NOW), "success")
  // Turned off: never accent.
  assert.equal(toneOf(win("seven_day", 0, 7 * 1440 - 60), 75, 90, NOW, false), "success")
  assert.equal(toneOf(win("seven_day", 8, (5 * 24 + 14) * 60), 75, 90, NOW, false), "success")
})

test("worstTone", () => {
  assert.equal(worstTone(["accent", "success"]), "success")
  assert.equal(worstTone(["accent", "accent"]), "accent")
  assert.equal(worstTone(["success", "danger", "warning"]), "danger")
})

test("isPillMode", () => {
  assert.ok(isPillMode("auto") && isPillMode("always") && isPillMode("never"))
  assert.ok(!isPillMode("sometimes") && !isPillMode(undefined))
})
