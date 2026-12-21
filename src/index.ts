import { Plugin } from "@opencode/plugin"
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { ClaudeAccounts } from "./rpc.ts"
import { parseUsage, type UsageWindow } from "./usage.ts"

// Server part of opencode-claude-accounts.
//
// - Fetches Claude subscription usage (the same data as Claude Code's /usage).
// - Manages saved logins ("accounts"): ~/.claude/.credentials.json.<name>.
//   The active login is ~/.claude/.credentials.json, which Claude Code owns.
//
// Safety rules:
// - The active file is never refreshed here. Claude Code refreshes it itself.
// - Refreshing a saved account rotates its refresh token, so the new tokens are
//   written back to that account's file right away.
// - Every overwrite is preceded by a backup in ~/.claude/backups/claude-accounts/
//   and done atomically (temp file + rename, mode 0600).
// - Switching first saves the active login back to its account (matched by
//   accountUuid), so a newer token is never lost.
// - If two saved names hold the same Claude account, the active login can't be
//   matched to one of them. Nothing is synced or switched until that's fixed.
// Tokens never leave this process. The GUI only gets names and percentages.

const DIR = join(homedir(), ".claude")
const ACTIVE = join(DIR, ".credentials.json")
const PREFIX = ".credentials.json."
const BACKUPS = join(DIR, "backups", "claude-accounts")
const MAX_BACKUPS = 60

// Endpoints and public OAuth client id used by Claude Code itself.
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token"
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e"
const DEFAULT_SCOPES = ["user:profile", "user:inference", "user:sessions:claude_code", "user:mcp_servers"]

const CACHE_MS = 60_000
const FORCE_MIN_MS = 10_000
// How long to pause usage requests after HTTP 429 when Anthropic doesn't say.
const RATE_LIMIT_PAUSE_MS = 5 * 60_000
const EXPIRY_MARGIN_MS = 2 * 60_000

type Creds = {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scopes?: string[]
  subscriptionType?: string
  accountUuid?: string
  [k: string]: unknown
}
type CredFile = { claudeAiOauth?: Creds; [k: string]: unknown }
type Usage = {
  status: "ok" | "error"
  message?: string
  profile: string | null
  fetchedAt: number
  warning: number
  critical: number
  windows: UsageWindow[]
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const validName = (n: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n)
const profilePath = (name: string) => join(DIR, PREFIX + name)
const quoteList = (names: string[]) => names.map((n) => `"${n}"`).join(", ")

// ---------- file helpers ----------

async function readCredFile(path: string): Promise<CredFile> {
  return JSON.parse(await readFile(path, "utf8"))
}

async function backup(path: string) {
  await mkdir(BACKUPS, { recursive: true, mode: 0o700 })
  const base = path.split("/").pop()!
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const dest = join(BACKUPS, `${base}.${stamp}.bak`)
  await copyFile(path, dest)
  await chmod(dest, 0o600)
  // Prune the oldest backups overall, by the timestamp in the file name.
  const all = (await readdir(BACKUPS)).filter((f) => f.endsWith(".bak"))
  if (all.length > MAX_BACKUPS) {
    const stampOf = (f: string) => f.slice(f.lastIndexOf(".", f.length - 5) + 1)
    const byAge = all.sort((a, b) => stampOf(a).localeCompare(stampOf(b)))
    for (const f of byAge.slice(0, all.length - MAX_BACKUPS)) await rm(join(BACKUPS, f), { force: true })
  }
}

async function writeAtomic(path: string, data: CredFile) {
  const tmp = join(DIR, `.claude-accounts.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`)
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 })
  await rename(tmp, path)
}

// Run every credentials operation one at a time.
let lock: Promise<unknown> = Promise.resolve()
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn)
  lock = run.catch(() => {})
  return run
}

// ---------- saved accounts ----------

type ProfileInfo = { name: string; path: string; file: CredFile }

async function readProfiles(): Promise<ProfileInfo[]> {
  const names = (await readdir(DIR)).filter((f) => f.startsWith(PREFIX)).map((f) => f.slice(PREFIX.length))
  const out: ProfileInfo[] = []
  for (const name of names.filter(validName).sort()) {
    try {
      const file = await readCredFile(profilePath(name))
      if (file.claudeAiOauth?.accessToken) out.push({ name, path: profilePath(name), file })
    } catch {
      // Unreadable or not JSON: skip it.
    }
  }
  return out
}

async function readActive(): Promise<CredFile | null> {
  try {
    return await readCredFile(ACTIVE)
  } catch {
    return null
  }
}

const accountOf = (f: CredFile | null | undefined) => f?.claudeAiOauth?.accountUuid

/** Groups of saved names that hold the same Claude account. */
function conflictsOf(profiles: ProfileInfo[]): string[][] {
  const byAccount = new Map<string, string[]>()
  for (const p of profiles) {
    const id = accountOf(p.file)
    if (!id) continue
    byAccount.set(id, [...(byAccount.get(id) ?? []), p.name])
  }
  return [...byAccount.values()].filter((names) => names.length > 1)
}

/**
 * The saved account that holds the active login.
 * `conflict` lists the names when several saved accounts hold it, in which case
 * there is no reliable match.
 */
function resolveActive(profiles: ProfileInfo[], active: CredFile | null) {
  const id = accountOf(active)
  if (!id) return { match: undefined, conflict: [] as string[] }
  const same = profiles.filter((p) => accountOf(p.file) === id)
  if (same.length > 1) return { match: undefined, conflict: same.map((p) => p.name) }
  return { match: same[0], conflict: [] as string[] }
}

const conflictError = (names: string[]) =>
  new Error(
    `The active login is saved under several names (${quoteList(names)}), so it's unclear which one is which. ` +
      `One of those files was probably overwritten. Delete the wrong one in ~/.claude (a copy is in ` +
      `~/.claude/backups/claude-accounts/), then log in to that account again and save it.`,
  )

// ---------- tokens ----------

async function refreshProfile(p: ProfileInfo): Promise<Creds> {
  const c = p.file.claudeAiOauth!
  if (!c.refreshToken) throw new Error(`Saved account "${p.name}" has no refresh token.`)
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: c.refreshToken,
      client_id: CLIENT_ID,
      scope: (c.scopes?.length ? c.scopes : DEFAULT_SCOPES).join(" "),
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    if (res.status === 400 || res.status === 401)
      throw new Error(
        `Saved account "${p.name}" is no longer valid (HTTP ${res.status}${/invalid_grant/.test(body) ? ", invalid_grant" : ""}). ` +
          `Its refresh token was probably used elsewhere. Make it active and run \`claude /login\` for that account.`,
      )
    const retry = res.headers.get("retry-after")
    if (res.status === 429)
      throw new Error(`Anthropic is rate-limiting token refresh for "${p.name}" (HTTP 429${retry ? `, retry after ${retry}s` : ""}). Try again later.`)
    throw new Error(`Token refresh for "${p.name}" failed: HTTP ${res.status} ${body.slice(0, 160)}`.trim())
  }
  const t: any = await res.json()
  if (!t?.access_token) throw new Error(`Token refresh for "${p.name}" returned no access token.`)
  const next: Creds = {
    ...c,
    accessToken: t.access_token,
    // The old refresh token is invalid from now on, so save the new one at once.
    refreshToken: t.refresh_token ?? c.refreshToken,
    expiresAt: Date.now() + (Number(t.expires_in) || 3600) * 1000,
    ...(typeof t.scope === "string" && t.scope ? { scopes: t.scope.split(" ") } : {}),
  }
  const file: CredFile = { ...p.file, claudeAiOauth: next }
  await backup(p.path)
  await writeAtomic(p.path, file)
  p.file = file
  return next
}

const expired = (c: Creds) => !!c.expiresAt && c.expiresAt - EXPIRY_MARGIN_MS < Date.now()

/** An access token for a saved account, or for the active login when name is empty. */
async function tokenFor(name?: string): Promise<{ creds: Creds; profile: string | null }> {
  const active = await readActive()
  const profiles = await readProfiles()
  const { match } = resolveActive(profiles, active)

  if (!name || match?.name === name) {
    const c = active?.claudeAiOauth
    if (!c?.accessToken) throw new Error("No active Claude Code login (~/.claude/.credentials.json). Run `claude /login`.")
    if (c.expiresAt && c.expiresAt < Date.now()) throw new Error("The active Claude Code token has expired. Run `claude` once to refresh it.")
    return { creds: c, profile: match?.name ?? null }
  }

  if (!validName(name)) throw new Error(`Invalid account name "${name}".`)
  const p = profiles.find((x) => x.name === name)
  if (!p) throw new Error(`Saved account "${name}" not found.`)
  const c = p.file.claudeAiOauth!
  // Same Claude account as the active login: use the active (freshest) token.
  if (accountOf(active) && accountOf(p.file) === accountOf(active)) return { creds: active!.claudeAiOauth!, profile: name }
  if (!expired(c)) return { creds: c, profile: name }
  try {
    return { creds: await refreshProfile(p), profile: name }
  } catch (e) {
    throw new Error(
      `${errMsg(e)}\nThis saved account's token has expired and can't be renewed from here. ` +
        `Make it active, then run \`claude\` (or \`claude /login\`) once. It stays in sync after that.`,
    )
  }
}

// ---------- usage ----------

/** HTTP 429 from the usage API, with the time requests may resume. */
class RateLimited extends Error {
  until: number
  constructor(until: number) {
    super("Anthropic is rate-limiting usage requests (HTTP 429).")
    this.until = until
  }
}

/** When to retry after a 429, from Retry-After (seconds or an HTTP date). */
function retryAt(header: string | null, now = Date.now()): number {
  if (header) {
    const seconds = Number(header)
    if (Number.isFinite(seconds) && seconds >= 0) return now + Math.min(seconds, 3600) * 1000
    const date = Date.parse(header)
    if (!Number.isNaN(date) && date > now) return Math.min(date, now + 3_600_000)
  }
  return now + RATE_LIMIT_PAUSE_MS
}

async function fetchUsage(token: string) {
  const res = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 401) throw new Error("Token rejected (401). Log in again with `claude /login`.")
  if (res.status === 429) throw new RateLimited(retryAt(res.headers.get("retry-after")))
  if (!res.ok) throw new Error(`Anthropic API returned HTTP ${res.status}`)
  return parseUsage(await res.json())
}

// ---------- plugin ----------

export default Plugin.define({
  id: "claude-accounts",
  async setup(ctx) {
    const cache = new Map<string, Usage>() // key: account name, or "" for the active login
    const inflight = new Map<string, Promise<Usage>>()

    // After a 429, no usage requests at all (for any account) until this time.
    let pausedUntil = 0
    const minutesUntil = (t: number) => Math.max(1, Math.ceil((t - Date.now()) / 60_000))
    const pausedResult = (name: string, hit: Usage | undefined): Usage => ({
      status: "error",
      message:
        `Anthropic is rate-limiting usage requests (HTTP 429). ` +
        `${hit?.windows.length ? `Showing the last known numbers. ` : ""}Retrying in about ${minutesUntil(pausedUntil)} min.`,
      profile: name || null,
      fetchedAt: hit?.fetchedAt ?? Date.now(),
      warning: hit?.warning ?? 75,
      critical: hit?.critical ?? 90,
      windows: hit?.windows ?? [],
    })

    const getUsage = (name: string, force: boolean): Promise<Usage> => {
      const hit = cache.get(name)
      const age = hit ? Date.now() - hit.fetchedAt : Infinity
      if (hit && age < (force ? FORCE_MIN_MS : CACHE_MS)) return Promise.resolve(hit)
      if (Date.now() < pausedUntil) return Promise.resolve(pausedResult(name, hit))
      let p = inflight.get(name)
      if (!p) {
        p = locked(async () => {
          const { creds, profile } = await tokenFor(name || undefined)
          return { status: "ok" as const, profile, fetchedAt: Date.now(), ...(await fetchUsage(creds.accessToken)) }
        })
          .catch((e): Usage => {
            if (e instanceof RateLimited) {
              pausedUntil = e.until
              return pausedResult(name, hit)
            }
            return {
              status: "error",
              message: errMsg(e),
              profile: name || null,
              fetchedAt: Date.now(),
              warning: hit?.warning ?? 75,
              critical: hit?.critical ?? 90,
              windows: hit?.windows ?? [],
            }
          })
          .then((r) => {
            cache.set(name, r)
            return r
          })
          .finally(() => inflight.delete(name))
        inflight.set(name, p)
      }
      return p
    }

    const list = () =>
      locked(async () => {
        const active = await readActive()
        const profiles = await readProfiles()
        const { match } = resolveActive(profiles, active)
        const conflicts = conflictsOf(profiles)
        const duplicates = new Set(conflicts.flat())
        // Keep the active account's saved file in sync with Claude Code's newest
        // tokens, so a later switch (or a manual copy) never restores a dead one.
        if (match && active?.claudeAiOauth?.refreshToken && match.file.claudeAiOauth?.refreshToken !== active.claudeAiOauth.refreshToken) {
          await backup(match.path)
          await writeAtomic(match.path, active)
          match.file = active
        }
        return {
          status: "ok" as const,
          active: match?.name ?? null,
          unsaved: !!active?.claudeAiOauth?.accessToken && !profiles.some((p) => accountOf(p.file) === accountOf(active)),
          conflicts,
          profiles: profiles.map((p) => ({
            name: p.name,
            subscription: (p.file.claudeAiOauth?.subscriptionType as string) ?? null,
            active: p.name === match?.name,
            duplicate: duplicates.has(p.name),
          })),
        }
      }).catch((e) => ({ status: "error" as const, message: errMsg(e), active: null, unsaved: false, conflicts: [], profiles: [] }))

    const switchTo = (target: string) =>
      locked(async () => {
        if (!validName(target)) throw new Error(`Invalid account name "${target}".`)
        const profiles = await readProfiles()
        const p = profiles.find((x) => x.name === target)
        if (!p) throw new Error(`Saved account "${target}" not found.`)
        const active = await readActive()
        const { match, conflict } = resolveActive(profiles, active)

        if (accountOf(active) && accountOf(active) === accountOf(p.file))
          return { status: "ok" as const, message: `"${target}" is already the active account.`, active: target }
        // Saving the active login back would mean guessing which file it belongs to.
        if (conflict.length) throw conflictError(conflict)

        // 1) Save the active login back to its account, so its newest token is kept.
        if (active?.claudeAiOauth?.accessToken) {
          if (match) {
            if (match.file.claudeAiOauth?.refreshToken !== active.claudeAiOauth.refreshToken) {
              await backup(match.path)
              await writeAtomic(match.path, active)
            }
          } else {
            // Not saved under any name yet: keep it under a generated one.
            const name = `account-${String(accountOf(active) ?? "unknown").slice(0, 8)}`
            if (profiles.some((x) => x.name === name)) await backup(profilePath(name))
            await writeAtomic(profilePath(name), active)
          }
        }

        // 2) Activate the target. An expired token is fine: Claude Code refreshes
        //    it on its next start (or asks for /login if it was revoked).
        await backup(ACTIVE).catch(() => {})
        await writeAtomic(ACTIVE, p.file)
        cache.clear()
        return {
          status: "ok" as const,
          message: `Switched Claude Code to "${target}". Restart running \`claude\` sessions to pick it up.`,
          active: target,
        }
      }).catch((e) => ({ status: "error" as const, message: errMsg(e), active: null }))

    const save = (name: string) =>
      locked(async () => {
        if (!validName(name)) throw new Error(`Invalid name "${name}". Use letters, digits, ".", "_" or "-" (up to 64).`)
        const active = await readActive()
        if (!active?.claudeAiOauth?.accessToken) throw new Error("There is no active Claude Code login to save. Run `claude /login` first.")
        const profiles = await readProfiles()
        if (profiles.some((p) => p.name === name)) throw new Error(`An account named "${name}" already exists.`)
        const same = profiles.find((p) => accountOf(p.file) === accountOf(active))
        if (same) throw new Error(`This login is already saved as "${same.name}".`)
        await writeAtomic(profilePath(name), active)
        return { status: "ok" as const, message: `Saved the active login as "${name}".`, active: name }
      }).catch((e) => ({ status: "error" as const, message: errMsg(e), active: null }))

    await ctx.rpc.register(ClaudeAccounts, {
      get: async (input) => {
        const { force, profile } = (input ?? {}) as { force?: boolean; profile?: string }
        return getUsage(profile ?? "", force === true)
      },
      list: async () => list(),
      switch: async (input) => switchTo((input as { profile: string }).profile),
      save: async (input) => save((input as { profile: string }).profile),
    })
  },
})
