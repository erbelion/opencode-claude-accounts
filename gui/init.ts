import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  isPillMode,
  mainWindows,
  pct,
  pillLabel,
  resetLong,
  toneColor,
  toneOf,
  worstTone,
  elapsedText,
  windowShort,
  type PillMode,
  type Tone,
  type UsageWindow,
} from "./format.ts"

// GUI part of opencode-claude-accounts.
//
// - Header indicator: usage badges in the session header ("47% 3h", "6% 5d").
//   Clicking it opens the details popover with the account switcher.
// - Composer pill: account name + usage above the chat input, same popover.
// - Settings page and opencode.json options decide which of the two show up.
// - Commands: /claude-usage, /claude-account [name], /claude-account-save [name].
//
// Data comes from the server part over RPC ("claude-accounts"), so OAuth tokens
// never reach the desktop app.

type Usage = {
  status: "loading" | "ok" | "error"
  message: string
  fetchedAt: number
  warning: number
  critical: number
  windows: UsageWindow[]
}
type Profile = { name: string; subscription: string | null; active: boolean; duplicate: boolean }
type DisplayOverrides = { indicator?: boolean | null; pill?: PillMode | null; relaxedColor?: boolean | null; onlyClaude?: boolean | null }

const RPC = "claude-accounts"
const REFRESH_MINUTES = 5
// Composer providers that run on a Claude subscription (Claude Code's login).
const DEFAULT_PROVIDERS = ["claude-agent"]
const ACTIVE_KEY = "" // usage key for whatever login is active
const INDICATOR_KEY = "claude-accounts-indicator"
// The popover is anchored to a badge: the host can't place popovers beside plain rows.
const badgeKey = (id: string) => `claude-accounts-badge-${id}`
const POPOVER_ID = "details"
const DIALOG_ID = "details-dialog"
const emptyUsage = (): Usage => ({ status: "loading", message: "", fetchedAt: 0, warning: 75, critical: 90, windows: [] })

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Toast = ctx.GetService("Toast")
  const Store = ctx.GetService("Store")
  const Popover = ctx.GetService("Popover")
  const Dialog = ctx.GetService("Dialog")
  const Layout = ctx.GetService("Layout")
  const Composer = ctx.GetService("Composer")
  const changed = ctx.CreateSignal()

  // ---------- display settings ----------
  // Defaults come from the plugin's options in opencode.json. Values set on the
  // Settings page override them; "Reset" goes back to the opencode.json values.

  const options = (ctx.options ?? {}) as Record<string, unknown>
  const configIndicator = typeof options.indicator === "boolean" ? options.indicator : true
  const configPill: PillMode = isPillMode(options.pill) ? options.pill : "auto"
  const configRelaxed = typeof options.relaxedColor === "boolean" ? options.relaxedColor : true
  const configOnlyClaude = typeof options.onlyClaude === "boolean" ? options.onlyClaude : true
  const claudeProviders = Array.isArray(options.providers) && options.providers.every((x) => typeof x === "string")
    ? (options.providers as string[])
    : DEFAULT_PROVIDERS
  const display = Store.Value<DisplayOverrides>("display", {})
  display.Changed.Connect(() => changed.Fire())

  const indicatorOn = () => display.Get().indicator ?? configIndicator
  const pillMode = (): PillMode => {
    const v = display.Get().pill
    return isPillMode(v) ? v : configPill
  }
  const relaxedOn = () => display.Get().relaxedColor ?? configRelaxed
  const onlyClaudeOn = () => display.Get().onlyClaude ?? configOnlyClaude
  const setDisplay = (patch: DisplayOverrides) => display.Set({ ...display.Get(), ...patch })

  // ---------- state ----------

  const usage = new Map<string, Usage>() // key: account name, or ACTIVE_KEY
  const busy = new Set<string>()
  let profiles: Profile[] = []
  let activeName: string | null = null
  let unsaved = false
  let conflicts: string[][] = []
  let selected: string | null = null // account shown in the popover; null = the active one
  let confirmSwitch = false
  let switching = false
  let lastRefresh = 0
  // Whether the composer's model runs on Claude. null until a composer has been seen.
  let claudeModel: boolean | null = null

  // ---------- helpers ----------

  const unwrap = (res: any) => {
    const body = res?.json
    return body && typeof body === "object" && "output" in body ? body.output : body
  }
  const call = async (method: string, input: Record<string, unknown> = {}) => {
    const res = await Server.RpcAsync(RPC, method, input)
    const data = res.ok ? unwrap(res) : undefined
    if (!data) return { status: "error", message: res.json?.message ?? res.error ?? `RPC ${method} failed (HTTP ${res.status})` }
    return data
  }

  const u = (key: string) => usage.get(key) ?? emptyUsage()
  const tone = (x: Usage, w: UsageWindow): Tone => toneOf(w, x.warning, x.critical, Date.now(), relaxedOn())
  const worst = (x: Usage): Tone => worstTone(x.windows.map((w) => tone(x, w)))
  const viewKey = () => (selected && selected !== activeName ? selected : ACTIVE_KEY)
  const minute = () => Math.floor(Date.now() / 60_000)
  const ago = (ts: number) => {
    if (!ts) return "never"
    const s = Math.round((Date.now() - ts) / 1000)
    return s < 60 ? "just now" : `${Math.round(s / 60)}m ago`
  }
  // Show and refresh usage only while the composer model comes from the Claude agent provider (the subscription)
  // (unless that's turned off). Other models don't touch the Claude limits.
  const inUse = () => !onlyClaudeOn() || claudeModel === true
  const pillVisible = () => {
    if (!inUse()) return false
    const mode = pillMode()
    return mode === "always" || (mode === "auto" && profiles.length >= 2)
  }
  const accountLabel = () => activeName ?? (unsaved ? "unsaved login" : null)
  const tooltip = (x: Usage) =>
    [
      `Account: ${accountLabel() ?? "none"}`,
      ...x.windows.map((w) => {
        const behind = tone(x, w) !== "accent" ? "" : w.percent < 0.5 ? ", nothing used yet" : ", well behind pace"
        return `${w.label}: ${pct(w.percent)}${w.resetsAt ? `, resets in ${resetLong(w.resetsAt)}` : ""}${behind}`
      }),
      "Click for details and accounts",
    ].join("\n")

  // ---------- data ----------

  async function loadProfiles() {
    const r = await call("list")
    if (r.status === "ok") {
      profiles = r.profiles ?? []
      activeName = r.active ?? null
      unsaved = r.unsaved === true
      conflicts = r.conflicts ?? []
      if (selected && !profiles.some((p) => p.name === selected)) selected = null
    }
    changed.Fire()
  }

  async function loadUsage(key: string, force = false) {
    if (busy.has(key)) return
    busy.add(key)
    changed.Fire()
    const r = await call("get", key ? { force, profile: key } : { force })
    const prev = u(key)
    usage.set(
      key,
      r.status === "ok"
        ? { status: "ok", message: "", fetchedAt: r.fetchedAt, warning: r.warning, critical: r.critical, windows: r.windows ?? [] }
        : {
            ...prev,
            status: "error",
            message: r.message ?? "Unknown error",
            fetchedAt: r.fetchedAt ?? Date.now(),
            windows: r.windows?.length ? r.windows : prev.windows,
          },
    )
    busy.delete(key)
    changed.Fire()
  }

  async function refreshAll(force = false) {
    lastRefresh = Date.now()
    await loadProfiles()
    await loadUsage(ACTIVE_KEY, force)
    const k = viewKey()
    if (k !== ACTIVE_KEY) await loadUsage(k, force)
  }

  async function select(name: string | null) {
    selected = name
    confirmSwitch = false
    changed.Fire()
    const k = viewKey()
    if (!usage.has(k) || u(k).status !== "ok") await loadUsage(k)
  }

  async function makeActive(name: string) {
    switching = true
    changed.Fire()
    const r = await call("switch", { profile: name })
    switching = false
    confirmSwitch = false
    if (r.status === "ok") {
      Toast.Success("Claude account switched", r.message ?? `Active account: ${name}`)
      usage.clear()
      selected = null
      await refreshAll(true)
    } else {
      Toast.Error("Couldn't switch Claude account", r.message)
      changed.Fire()
    }
  }

  async function saveActive(name?: string) {
    const picked =
      name?.trim() ||
      (await Dialog.PromptAsync({
        title: "Save current Claude login",
        body: "Give the account that's logged in to Claude Code right now a name, such as \"work\" or \"personal\".",
        placeholder: "Name",
        confirmLabel: "Save",
      }))?.trim()
    if (!picked) return
    const r = await call("save", { profile: picked })
    if (r.status === "ok") Toast.Success("Claude account saved", r.message)
    else Toast.Error("Couldn't save Claude account", r.message)
    await refreshAll()
  }

  // There's no "model changed" signal: check when the model picker closes, and
  // every couple of seconds (switching sessions changes the model too).
  function checkModel() {
    if (!Composer.Active()) return // no composer on screen: keep the last answer
    const model = Composer.Model()
    const now = model ? claudeProviders.includes(model.providerId) : false
    if (now !== claudeModel) {
      claudeModel = now
      changed.Fire()
    }
  }
  Composer.PickerChanged.Connect(() => checkModel())

  // Refresh usage every few minutes, but only while it's shown; redraw every
  // minute so reset times count down.
  task.spawn(async () => {
    let shownMinute = minute()
    for (;;) {
      checkModel()
      if (inUse() && Date.now() - lastRefresh >= REFRESH_MINUTES * 60_000) await refreshAll().catch(() => {})
      else if (minute() !== shownMinute) changed.Fire()
      shownMinute = minute()
      await task.wait(2)
    }
  })

  // ---------- UI ----------

  function usageRows(x: Usage) {
    return x.windows.map((w) =>
      ui.col({ key: w.id, gap: 4 }, [
        ui.row({ align: "center" }, [
          ui.text(w.label, { size: 12, color: "text-base" }),
          ui.spacer(),
          ui.text(pct(w.percent), { size: 12, weight: "semibold", tabular: true, color: toneColor(tone(x, w)) }),
        ]),
        ui.progressBar({ value: Math.min(100, w.percent), max: 100, tone: tone(x, w), height: 6, label: w.label }),
        w.resetsAt
          ? ui.text([`Resets in ${resetLong(w.resetsAt)}`, elapsedText(w)].filter(Boolean).join(" · "), { size: 11, color: "text-weaker" })
          : null,
      ].filter(Boolean)),
    )
  }

  function switchControls(view: any, key: string) {
    return ui.col({ gap: 6 }, [
      confirmSwitch
        ? ui.text(`Switch Claude Code to "${key}"? Close running \`claude\` sessions first, or they may switch it back.`, {
            size: 12,
            color: "status-warning",
            wrap: true,
          })
        : null,
      ui.row({ gap: 6, justify: "end" }, [
        confirmSwitch
          ? ui.button({
              text: "Cancel",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                confirmSwitch = false
                changed.Fire()
              }),
            })
          : null,
        ui.button({
          text: confirmSwitch ? `Switch to ${key}` : "Make active",
          size: "small",
          variant: confirmSwitch ? "primary" : "outline",
          loading: switching,
          onPress: view.Handler(() => {
            if (confirmSwitch) return makeActive(key)
            confirmSwitch = true
            changed.Fire()
          }),
        }),
      ].filter(Boolean)),
    ].filter(Boolean))
  }

  // The popover shared by the pill and the header indicator.
  // `framed` draws an opaque background: the pill's menu gets one from the host,
  // a standalone popover doesn't.
  function details(view: any, framed = false) {
    const key = viewKey()
    const x = u(key)
    const isActive = key === ACTIVE_KEY
    const shown = isActive ? activeName : key

    return view.Memo("details", `${changed.Version()}:${minute()}:${framed}`, () =>
      ui.col({ w: "full", pad: 12, gap: 12, ...(framed ? { fill: "bg-base", border: "border-weak", radius: 8, shadow: "floating" } : {}) }, [
        ui.row({ align: "center", gap: 8 }, [
          ui.icon("gauge", { size: 16, color: x.windows.length ? toneColor(worst(x)) : "icon-weak" }),
          ui.text("Claude usage", { weight: "semibold", color: "text-strong" }),
          ui.spacer(),
          isActive ? ui.badge({ text: "active", variant: "success" }) : ui.badge({ text: "preview", variant: "neutral" }),
        ]),

        profiles.length
          ? ui.select({
              w: "full",
              value: shown ?? "__active__",
              placeholder: "Active login",
              options: [
                ...(activeName ? [] : [{ value: "__active__", label: unsaved ? "Active login (not saved)" : "Active login" }]),
                ...profiles.map((p) => ({
                  value: p.name,
                  label: `${p.name}${p.subscription ? ` (${p.subscription})` : ""}${p.active ? " · active" : ""}${p.duplicate ? " · duplicate" : ""}`,
                })),
              ],
              onChange: view.Handler((ev: any) => select(ev.value === "__active__" || ev.value === activeName ? null : ev.value)),
            })
          : ui.text("No saved accounts yet. Save the current login to start switching between accounts.", {
              size: 11,
              color: "text-weaker",
              wrap: true,
            }),

        ...conflicts.map((names) =>
          ui.text(
            `${names.map((n) => `"${n}"`).join(" and ")} hold the same Claude account. One of them was probably overwritten. ` +
              `Switching is blocked until you delete the wrong file in ~/.claude and save that account again.`,
            { size: 12, color: "status-warning", wrap: true, selectable: true },
          ),
        ),

        ...(x.windows.length ? usageRows(x) : []),
        busy.has(key) && !x.windows.length ? ui.progressBar({ indeterminate: true, height: 4, label: "Loading" }) : null,
        x.status === "error" ? ui.text(x.message, { size: 12, color: "status-danger", wrap: true, selectable: true }) : null,

        !isActive ? switchControls(view, key) : null,
        isActive && unsaved
          ? ui.row({ justify: "end" }, [
              ui.button({ text: "Save current login…", size: "small", variant: "outline", onPress: view.Handler(() => saveActive()) }),
            ])
          : null,

        ui.divider(),
        ui.row({ align: "center", gap: 4 }, [
          ui.text(`Updated ${ago(x.fetchedAt)}`, { size: 11, color: "text-weaker" }),
          ui.spacer(),
          ui.button({
            icon: "sliders",
            size: "small",
            variant: "ghost",
            label: "Display settings",
            help: "Display settings",
            onPress: view.Handler(() => {
              Popover.Close()
              Layout.OpenSettings("display")
            }),
          }),
          ui.button({
            text: "Refresh",
            size: "small",
            variant: "ghost",
            loading: busy.has(key),
            onPress: view.Handler(async () => {
              await loadProfiles()
              await loadUsage(key, true)
            }),
          }),
        ]),
      ].filter(Boolean)),
    )
  }

  ctx.AddPopover({ id: POPOVER_ID, title: "Claude usage", width: 320, render: (view) => details(view, true) })
  // Fallback when the popover can't be anchored to the indicator.
  ctx.AddDialog({ id: DIALOG_ID, title: "Claude usage", render: (view) => details(view, true) })

  function openDetailsFromIndicator() {
    if (Popover.IsOpen(POPOVER_ID)) return Popover.Close()
    const shown = mainWindows(u(ACTIVE_KEY).windows)
    const anchor = shown.length ? badgeKey(shown[shown.length - 1].id) : INDICATOR_KEY
    try {
      Popover.Open({ id: POPOVER_ID, anchorKey: anchor, triggerKey: INDICATOR_KEY, side: "bottom", align: "end", gap: 6 })
    } catch (e) {
      console.warn("[claude-accounts] Popover.Open failed:", e)
    }
    // If the host couldn't place the popover, show the same content as a dialog.
    task.spawn(async () => {
      await task.wait(0.2)
      if (!Popover.IsOpen(POPOVER_ID)) {
        console.warn("[claude-accounts] popover did not open, using the dialog")
        Dialog.Open(DIALOG_ID)
      }
    })
  }

  // 1) Header indicator: one badge per window ("47% 3h", "6% 5d"). Click: details popover.
  ctx.AddSlot({
    id: "indicator",
    at: "session.header",
    order: 0,
    render: (view, props) =>
      view.Memo("indicator", `${changed.Version()}:${display.Version()}:${minute()}:${props.compact ? 1 : 0}`, () => {
        if (!indicatorOn() || !inUse()) return null
        const x = u(ACTIVE_KEY)
        if (!x.windows.length) return null
        const now = Date.now()
        return ui.row(
          {
            key: INDICATOR_KEY,
            gap: 4,
            align: "center",
            focusable: true,
            label: "Claude usage",
            help: tooltip(x),
            onPress: view.Handler(() => openDetailsFromIndicator()),
          },
          [
            ...mainWindows(x.windows).map((w) =>
              ui.badge({ key: badgeKey(w.id), text: props.compact ? pct(w.percent) : windowShort(w, now), variant: tone(x, w), mono: true }),
            ),
          ],
        )
      }),
  })

  // 2) Composer pill: "mine · 47% 3h · 6% 5d". Click: the same details.
  ctx.AddComposerPill({
    id: "usage",
    order: 100,
    show: () => {
      changed.Version()
      display.Version()
      if (!pillVisible()) return null
      const x = u(ACTIVE_KEY)
      const label = x.windows.length
        ? pillLabel(accountLabel(), x.windows)
        : x.status === "loading"
          ? "Claude …"
          : `${accountLabel() ? `${accountLabel()} · ` : ""}Claude usage unavailable`
      return { label, icon: "gauge", tone: x.windows.length ? worst(x) : undefined, title: "Claude usage" }
    },
    renderMenu: (view) => details(view),
  })

  // 3) Settings › Claude accounts.
  ctx.AddSettingsPage({
    id: "display",
    title: "Claude accounts",
    description: "Where Claude usage and the account switcher show up.",
    icon: "gauge",
    entries: [
      { id: "indicator", title: "Header indicator", keywords: "claude usage limits badge" },
      { id: "pill", title: "Composer pill", keywords: "claude usage account switcher" },
      { id: "relaxed", title: "Blue when there's plenty of room", keywords: "color pace accent" },
      { id: "only-claude", title: "Only with a Claude agent provider", keywords: "provider model subscription agent hide refresh" },
    ],
    render: (view) =>
      view.Memo("settings", `${display.Version()}`, () =>
        ui.col({ gap: 16 }, [
          ui.settingsList({ title: "Display" }, [
            ui.settingsRow(
              {
                id: "indicator",
                title: "Header indicator",
                description: "Usage and time to reset in the session header. Click it to see details and switch accounts.",
              },
              ui.switch({ checked: indicatorOn(), onChange: view.Handler((ev: any) => setDisplay({ indicator: ev.checked === true })) }),
            ),
            ui.settingsRow(
              {
                id: "pill",
                title: "Composer pill",
                description: "Account and usage above the chat input. Auto shows it only when two or more accounts are saved.",
              },
              ui.segmented({
                value: pillMode(),
                showLabels: true,
                items: [
                  { id: "auto", label: "Auto" },
                  { id: "always", label: "Always" },
                  { id: "never", label: "Never" },
                ],
                onChange: view.Handler((ev: any) => isPillMode(ev.value) && setDisplay({ pill: ev.value })),
              }),
            ),
            ui.settingsRow(
              {
                id: "relaxed",
                title: "Blue when there's plenty of room",
                description: "Color a limit blue when nothing is used yet, or you've used at most half as much as the time that has passed.",
              },
              ui.switch({ checked: relaxedOn(), onChange: view.Handler((ev: any) => setDisplay({ relaxedColor: ev.checked === true })) }),
            ),
            ui.settingsRow(
              {
                id: "only-claude",
                title: "Only with a Claude agent provider",
                description: "Show and refresh usage only while the selected model comes from the Claude agent provider, i.e. runs on your Claude subscription. With other providers nothing shows up and no requests are sent.",
              },
              ui.switch({ checked: onlyClaudeOn(), onChange: view.Handler((ev: any) => setDisplay({ onlyClaude: ev.checked === true })) }),
            ),
          ]),
          ui.row({ align: "center", gap: 8 }, [
            ui.text('Defaults come from this plugin\'s "options" in opencode.json.', { size: 11, color: "text-weaker", wrap: true, grow: 1 }),
            ui.button({ text: "Reset to defaults", size: "small", variant: "ghost", onPress: view.Handler(() => display.Set({})) }),
          ]),
        ]),
      ),
  })

  // 4) Commands.
  ctx.AddCommand({
    id: "refresh",
    title: "Claude: Refresh usage",
    description: "Fetch Claude subscription usage for the active account now.",
    keywords: "limits quota",
    group: "Claude",
    slash: { name: "claude-usage" },
    run: async () => {
      await refreshAll(true)
      const x = u(ACTIVE_KEY)
      if (x.status === "error") Toast.Error("Claude usage", x.message)
      else
        Toast.Info(
          `Claude usage${accountLabel() ? ` · ${accountLabel()}` : ""}`,
          x.windows.map((w) => `${w.label}: ${pct(w.percent)}, resets in ${resetLong(w.resetsAt)}`).join("\n"),
        )
    },
  })

  ctx.AddCommand({
    id: "switch",
    title: "Claude: Switch account",
    description: "Pick a saved account, or type /claude-account <name>.",
    keywords: "login profile",
    group: "Claude",
    slash: { name: "claude-account", arguments: true },
    run: async (input?: string) => {
      await loadProfiles()
      let name = input?.trim()
      if (!name) {
        if (!profiles.length) return Toast.Info("Claude accounts", "No saved accounts yet. Use /claude-account-save to save the current login.")
        name =
          (await Dialog.SelectAsync({
            title: "Switch Claude account",
            body: "Close running `claude` sessions first, or they may switch it back.",
            value: activeName ?? undefined,
            options: profiles.map((p) => ({
              value: p.name,
              label: p.name,
              description: [p.subscription, p.active ? "active" : null, p.duplicate ? "duplicate" : null].filter(Boolean).join(" · ") || undefined,
            })),
          })) ?? undefined
        if (!name || name === activeName) return
      }
      if (!profiles.some((p) => p.name === name)) return Toast.Error("Claude account", `No saved account "${name}".`)
      await makeActive(name)
    },
  })

  ctx.AddCommand({
    id: "save",
    title: "Claude: Save current login",
    description: "Save the account that's logged in to Claude Code under a name.",
    keywords: "account profile add",
    group: "Claude",
    slash: { name: "claude-account-save", arguments: true },
    run: (input?: string) => saveActive(input),
  })

  ctx.AddCommand({
    id: "settings",
    title: "Claude: Display settings",
    description: "Choose where Claude usage shows up.",
    group: "Claude",
    run: () => Layout.OpenSettings("display"),
  })
})
