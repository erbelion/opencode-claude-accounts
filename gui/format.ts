// Pure formatting helpers for the GUI. No host APIs here, so they can be unit-tested.

export type UsageWindow = { id: string; label: string; percent: number; resetsAt: string | null }
export type Tone = "success" | "warning" | "danger"
export type PillMode = "auto" | "always" | "never"

export const PILL_MODES: readonly PillMode[] = ["auto", "always", "never"]
export const isPillMode = (v: unknown): v is PillMode => typeof v === "string" && (PILL_MODES as readonly string[]).includes(v)

/** The two windows shown in the pill and the header, in this order: 5-hour session, then weekly. */
export const MAIN_WINDOWS = ["five_hour", "seven_day"] as const

export function mainWindows(windows: UsageWindow[]): UsageWindow[] {
  return MAIN_WINDOWS.map((id) => windows.find((w) => w.id === id)).filter((w): w is UsageWindow => !!w)
}

export const pct = (p: number) => `${Math.round(p)}%`

export function toneOf(percent: number, warning: number, critical: number): Tone {
  return percent >= critical ? "danger" : percent >= warning ? "warning" : "success"
}

/**
 * Time until a reset in one unit, for compact labels: "45m", "3h", "5d".
 *
 * Minutes under an hour (rounded up, so it never shows "0m"), hours under a day,
 * days after that. Hours and days are rounded to the nearest unit: 3h 40m shows
 * "4h", 5d 13h shows "6d". The tooltip and popover show the exact time.
 */
export function resetShort(iso: string | null, now = Date.now()): string {
  if (!iso) return ""
  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) return ""
  if (ms <= 0) return "now"
  const min = ms / 60_000
  if (min < 59) return `${Math.max(1, Math.ceil(min))}m`
  const h = Math.round(min / 60)
  if (h < 24) return `${h}h`
  return `${Math.max(1, Math.round(min / 1440))}d`
}

/** Time until a reset in two units, for tooltips and the popover: "45m", "3h 12m", "5d 4h". */
export function resetLong(iso: string | null, now = Date.now()): string {
  if (!iso) return ""
  const ms = Date.parse(iso) - now
  if (Number.isNaN(ms)) return ""
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 60) return `${min}m`
  if (min < 48 * 60) return `${Math.floor(min / 60)}h ${min % 60}m`
  return `${Math.floor(min / 1440)}d ${Math.floor((min % 1440) / 60)}h`
}

/** One window as a compact label: "47% 3h". */
export function windowShort(w: UsageWindow, now = Date.now()): string {
  return `${pct(w.percent)} ${resetShort(w.resetsAt, now)}`.trim()
}

/** Text for the composer pill: "mine · 47% 3h · 6% 5d". */
export function pillLabel(account: string | null, windows: UsageWindow[], now = Date.now()): string {
  return [account, ...mainWindows(windows).map((w) => windowShort(w, now))].filter(Boolean).join(" · ")
}
