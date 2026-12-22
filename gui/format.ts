// Pure formatting helpers for the GUI. No host APIs here, so they can be unit-tested.

export type UsageWindow = { id: string; label: string; percent: number; resetsAt: string | null }
// "accent" (blue in the default theme) means a weekly limit is well behind pace: plenty of room left.
export type Tone = "accent" | "success" | "warning" | "danger"
export type PillMode = "auto" | "always" | "never"

export const PILL_MODES: readonly PillMode[] = ["auto", "always", "never"]
export const isPillMode = (v: unknown): v is PillMode => typeof v === "string" && (PILL_MODES as readonly string[]).includes(v)

/** The two windows shown in the pill and the header, in this order: 5-hour session, then weekly. */
export const MAIN_WINDOWS = ["five_hour", "seven_day"] as const

export function mainWindows(windows: UsageWindow[]): UsageWindow[] {
  return MAIN_WINDOWS.map((id) => windows.find((w) => w.id === id)).filter((w): w is UsageWindow => !!w)
}

export const pct = (p: number) => `${Math.round(p)}%`

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** How long a window lasts, from its id: 5 hours for session limits, 7 days for weekly ones. */
export function windowLengthMs(id: string): number | null {
  if (id === "five_hour" || id.startsWith("session:")) return 5 * HOUR
  if (id.startsWith("seven_day") || id.startsWith("weekly:")) return 7 * DAY
  return null
}

/**
 * The part of the window that has passed, 0..1 ("pace"): with 2h left of 5h it's 0.6.
 * Null when unknown, such as a session that hasn't started (no reset time).
 */
export function elapsedFraction(w: UsageWindow, now = Date.now()): number | null {
  const length = windowLengthMs(w.id)
  if (!length || !w.resetsAt) return null
  const remaining = Date.parse(w.resetsAt) - now
  if (Number.isNaN(remaining) || remaining > length * 1.05) return null
  return Math.min(1, Math.max(0, 1 - remaining / length))
}

/** Below this part of the window, usage is too noisy to call anything "relaxed". */
export const RELAXED_MIN_ELAPSED = 0.1
/** Relaxed when usage is at most this share of the pace: 8% used with 20% of the week gone. */
export const RELAXED_SHARE = 0.5

/**
 * The color of a window: danger at or above `critical`, warning at or above `warning`,
 * accent when there's plenty of room, success otherwise.
 * Plenty of room: nothing used yet (shown as 0%), or well behind pace.
 * Only weekly limits can be accent: a 5-hour session resets too soon for "room left" to mean much.
 * With `relaxed` off, accent is never used.
 */
export function toneOf(w: UsageWindow, warning: number, critical: number, now = Date.now(), relaxed = true): Tone {
  if (w.percent >= critical) return "danger"
  if (w.percent >= warning) return "warning"
  if (!relaxed) return "success"
  const length = windowLengthMs(w.id)
  if (length === null || length < DAY) return "success"
  if (w.percent < 0.5) return "accent"
  const pace = elapsedFraction(w, now)
  if (pace !== null && pace >= RELAXED_MIN_ELAPSED && w.percent <= RELAXED_SHARE * pace * 100) return "accent"
  return "success"
}

const SEVERITY: Tone[] = ["accent", "success", "warning", "danger"]
/** The most severe tone: a single red window makes the whole thing red. */
export const worstTone = (tones: Tone[]): Tone =>
  tones.reduce<Tone>((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a), "accent")

/** The text color token for a tone. */
export const toneColor = (t: Tone) => (t === "accent" ? "accent" : `status-${t}`)

/** A duration in two units: "45m", "2h 59m", "1d 10h". */
export function durationLong(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 60) return `${min}m`
  if (min < 24 * 60) return `${Math.floor(min / 60)}h ${min % 60}m`
  return `${Math.floor(min / 1440)}d ${Math.floor((min % 1440) / 60)}h`
}

/** "2h 59m of 5h elapsed", or "" when the pace is unknown. */
export function elapsedText(w: UsageWindow, now = Date.now()): string {
  const length = windowLengthMs(w.id)
  const pace = elapsedFraction(w, now)
  if (!length || pace === null) return ""
  return `${durationLong(pace * length)} of ${length >= DAY ? `${length / DAY}d` : `${length / HOUR}h`} elapsed`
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
  return Number.isNaN(ms) ? "" : durationLong(ms)
}

/** One window as a compact label: "47% 3h". */
export function windowShort(w: UsageWindow, now = Date.now()): string {
  return `${pct(w.percent)} ${resetShort(w.resetsAt, now)}`.trim()
}

/** Text for the composer pill: "mine · 47% 3h · 6% 5d". */
export function pillLabel(account: string | null, windows: UsageWindow[], now = Date.now()): string {
  return [account, ...mainWindows(windows).map((w) => windowShort(w, now))].filter(Boolean).join(" · ")
}
