// Parsing of Anthropic's OAuth usage response. Pure, so it can be unit-tested.
//
// The response has two shapes of the same data:
// - `limits`: a list of every limit the account has, such as
//   { kind: "session", group: "session", percent_precise: 57.4, resets_at, scope }
//   or { kind: "weekly_all", group: "weekly", ... }. Per-model weekly limits
//   (for example Fable on Max) show up here as more "weekly" entries.
// - Older top-level fields: five_hour, seven_day, seven_day_opus, ...
// `limits` is used when present; the older fields are a fallback.
// A limit the account doesn't have is simply absent (or null), so an account
// without a 5-hour limit has no "five_hour" window.

export type UsageWindow = { id: string; label: string; percent: number; resetsAt: string | null }

// Window ids the GUI knows; the first two are the ones in the indicator and the pill.
const LEGACY: Record<string, string> = {
  five_hour: "Session (5h)",
  seven_day: "Weekly (all models)",
  seven_day_opus: "Weekly (Opus)",
  seven_day_sonnet: "Weekly (Sonnet)",
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined)
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** A readable name for a limit's scope: a string, or an object with a name. */
function scopeName(scope: unknown): string | undefined {
  if (typeof scope === "string") return scope || undefined
  if (scope && typeof scope === "object") {
    const s = scope as Record<string, unknown>
    return str(s.display_name) ?? str(s.name) ?? str(s.model) ?? str(s.key)
  }
  return undefined
}

/** One entry of `limits` as a window, or null when it isn't usable. */
export function limitToWindow(l: any): UsageWindow | null {
  if (!l || typeof l !== "object") return null
  const percent = num(l.percent_precise) ?? num(l.percent)
  if (percent === undefined) return null
  const kind = str(l.kind) ?? ""
  const group = str(l.group) ?? ""
  const resetsAt = str(l.resets_at) ?? null
  const scope = scopeName(l.scope)

  if (kind === "session" && !scope) return { id: "five_hour", label: LEGACY.five_hour, percent, resetsAt }
  if (kind === "weekly_all" && !scope) return { id: "seven_day", label: LEGACY.seven_day, percent, resetsAt }

  // Anything else, such as a per-model weekly limit.
  const base = group === "session" ? "Session" : group === "weekly" ? "Weekly" : capitalize(group || "Limit")
  const detail = scope ?? kind.replace(new RegExp(`^${group}_?`), "").replace(/_/g, " ")
  return {
    id: `${group || "limit"}:${kind}${scope ? `:${scope}` : ""}`,
    label: detail ? `${base} (${capitalize(detail)})` : base,
    percent,
    resetsAt,
  }
}

export function parseUsage(body: any): { warning: number; critical: number; windows: UsageWindow[] } {
  let windows: UsageWindow[] = []

  if (Array.isArray(body?.limits) && body.limits.length) {
    const seen = new Set<string>()
    for (const l of body.limits) {
      const w = limitToWindow(l)
      if (w && !seen.has(w.id)) {
        seen.add(w.id)
        windows.push(w)
      }
    }
    // Session first, then the all-models weekly limit, then the rest as listed.
    const rank = (id: string) => (id === "five_hour" ? 0 : id === "seven_day" ? 1 : 2)
    windows = windows.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w.id) - rank(b.w.id) || a.i - b.i).map((x) => x.w)
  } else {
    for (const [id, label] of Object.entries(LEGACY)) {
      const w = body?.[id]
      const percent = num(w?.utilization_precise) ?? num(w?.utilization)
      if (percent === undefined) continue
      windows.push({ id, label, percent, resetsAt: str(w.resets_at) ?? null })
    }
  }

  return {
    warning: num(body?.meter?.warning) ?? 75,
    critical: num(body?.meter?.critical) ?? 90,
    windows,
  }
}
