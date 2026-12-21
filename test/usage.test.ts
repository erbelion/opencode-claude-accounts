import assert from "node:assert/strict"
import { test } from "node:test"
import { limitToWindow, parseUsage } from "../src/usage.ts"

// Shape of a real response from a Pro account (values changed).
const PRO = {
  five_hour: { utilization: 58.0, resets_at: "2026-12-21T21:10:00+00:00" },
  seven_day: { utilization: 8.0, resets_at: "2026-12-27T08:00:00+00:00" },
  seven_day_opus: null,
  seven_day_omelette: null,
  extra_usage: { utilization: null },
  limits: [
    { kind: "session", group: "session", percent: 58, percent_precise: 57.4, resets_at: "2026-12-21T21:10:00+00:00", scope: null },
    { kind: "weekly_all", group: "weekly", percent: 8, percent_precise: 7.6, resets_at: "2026-12-27T08:00:00+00:00", scope: null },
  ],
  meter: { show_from: 70.0, warning: 75.0, critical: 90.0 },
}

test("limits: session and weekly map to the windows the GUI shows", () => {
  const r = parseUsage(PRO)
  assert.deepEqual(
    r.windows.map((w) => [w.id, w.label, w.percent]),
    [
      ["five_hour", "Session (5h)", 57.4],
      ["seven_day", "Weekly (all models)", 7.6],
    ],
  )
  assert.equal(r.windows[0].resetsAt, "2026-12-21T21:10:00+00:00")
})

test("limits: extra weekly limits are listed after the main two", () => {
  const r = parseUsage({
    limits: [
      { kind: "weekly_model", group: "weekly", percent: 12, scope: { display_name: "Fable" }, resets_at: null },
      { kind: "weekly_all", group: "weekly", percent: 8 },
      { kind: "session", group: "session", percent: 58 },
    ],
  })
  assert.deepEqual(r.windows.map((w) => w.label), ["Session (5h)", "Weekly (all models)", "Weekly (Fable)"])
})

test("limits: no session entry means no 5-hour window", () => {
  const r = parseUsage({ five_hour: null, limits: [{ kind: "weekly_all", group: "weekly", percent: 8 }] })
  assert.deepEqual(r.windows.map((w) => w.id), ["seven_day"])
})

test("limitToWindow: labels without a scope, and unusable entries", () => {
  assert.equal(limitToWindow({ kind: "weekly_fable", group: "weekly", percent: 1 })?.label, "Weekly (Fable)")
  assert.equal(limitToWindow({ kind: "session", group: "session", percent: null }), null)
  assert.equal(limitToWindow(null), null)
})

test("fallback to the older fields: known ones only, codenames ignored", () => {
  const { limits, ...legacy } = PRO
  const r = parseUsage({ ...legacy, seven_day_omelette: { utilization: 5 } })
  assert.deepEqual(r.windows.map((w) => w.id), ["five_hour", "seven_day"])
})

test("thresholds and empty bodies", () => {
  assert.equal(parseUsage({ meter: { warning: 80, critical: 95 } }).warning, 80)
  assert.equal(parseUsage(null).critical, 90)
  assert.deepEqual(parseUsage({}).windows, [])
  assert.deepEqual(parseUsage({ limits: [] }).windows, [])
})
