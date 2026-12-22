# opencode-claude-accounts

[![Experimental version](https://img.shields.io/badge/-experimental-red)](#)

An [OpenCode](https://opencode.ai) Desktop plugin that shows your Claude subscription usage (the 5-hour session and weekly limits, the same numbers as Claude Code's `/usage`) and lets you switch Claude Code between several saved Claude accounts.

<p>
  <img src="docs/popover.png" alt="Details popover opened from the header indicator" width="318">
  <img src="docs/switch.png" alt="Previewing another saved account, with Make active" width="318">
</p>

- **Header indicator:** <img src="docs/indicator.png" alt="58% 2h, 8% 6d" height="24" align="center"> in the session header: how much of each limit you've used, and when it resets. Colored by how close you are to each limit and how fast you're using it.
- **Composer pill:** <img src="docs/pill.png" alt="work · 58% 2h · 8% 6d" height="32" align="center"> above the chat input.
- **Details popover** (click either one): every limit your plan has (including per-model weekly limits) with a progress bar and exact reset time, a preview of any saved account's usage, and **Make active** to switch accounts.
- **Commands:** `/claude-usage`, `/claude-account [name]`, `/claude-account-save [name]`.

> [!WARNING]
> This is an unofficial plugin, not affiliated with Anthropic or OpenCode. It uses the same undocumented OAuth endpoints as Claude Code, so it can break whenever they change. The OpenCode GUI plugin API is experimental too.
>
> The plugin never uses your subscription to run models. It only reads your usage statistics and renews the logins you saved, with Claude Code's own OAuth client. Anthropic could still restrict that kind of use by third-party tools at any time.

## Requirements

- OpenCode Desktop with GUI plugin contract `1.22` or newer.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) logged in with a Claude subscription (Pro or Max). The plugin reads `~/.claude/.credentials.json`. On macOS, Claude Code keeps its login in the Keychain rather than in that file, so this plugin currently works on Linux, WSL and Windows only.

## Install

Clone the repository, then add the absolute path of its folder to `plugins` in your global config, `~/.config/opencode/opencode.json`:

```sh
git clone https://github.com/erbelion/opencode-claude-accounts
```

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/home/me/opencode-claude-accounts"],
}
```

On first start, OpenCode asks you to approve the plugin and lists the one capability it needs: `server-rpc`, which lets the GUI talk to the plugin's own server part.

## Reading the numbers

`47% 3h` means 47% of the limit is used and it resets in about 3 hours. The first value is the 5-hour session limit and the second one is the weekly limit. Plans without a 5-hour limit show only the weekly one.

Reset times are rounded to the nearest unit: minutes under an hour, hours under a day, days after that. For example, 3h 40m shows as `4h` and 5d 13h as `6d`. Hover the indicator or open the popover for the exact time.

### Colors

| Color | Meaning |
| --- | --- |
| Red | At or above the critical threshold (90% by default). |
| Yellow | At or above the warning threshold (75% by default). |
| Blue (theme accent) | Weekly limits only. Plenty of room: nothing used yet, or well behind pace, meaning you've used at most half as much as the time that has passed (for example 8% of the weekly limit with 20% of the week gone). The pace rule starts once 10% of the window has passed. The 5-hour limit is never blue, since it resets within hours anyway. You can turn blue off. |
| Green | Anything else. |

The thresholds come from Anthropic's usage API. The pill and the popover icon take the most severe color of all your limits.

## Where it shows up

| Element | Default | Shows |
| --- | --- | --- |
| Header indicator | On | Usage and time to reset for both limits. Click it to open the details popover. |
| Composer pill | `auto` | Account name and usage. `auto` shows it only when you have two or more saved accounts. |
| Blue when there's plenty of room | On | See [Colors](#colors). |
| Only with a Claude agent provider | On | Show the indicator and pill, and refresh usage every 5 minutes, only while the model selected in the chat input comes from the Claude agent provider (your Claude subscription). With other providers, including Claude models through the Anthropic API, nothing shows up and the plugin sends no requests. |

<img src="docs/settings.png" alt="Settings › Claude accounts" width="600">

Change these in **Settings › Claude accounts**, or set defaults in `opencode.json` with the object form of the plugin entry:

```jsonc
{
  "plugins": [
    {
      "package": "/home/me/opencode-claude-accounts",
      "options": {
        "indicator": true, // header indicator: true | false
        "pill": "auto",    // composer pill: "auto" | "always" | "never"
        "relaxedColor": true, // blue when there's plenty of room: true | false
        "onlyClaude": true,   // show and refresh only with the Claude agent provider: true | false
        "providers": ["claude-agent"], // which composer providers count as Claude
      },
    },
  ],
}
```

Settings changed on the Settings page override `opencode.json`. **Reset to defaults** goes back to the `opencode.json` values.

## Saved accounts

Claude Code keeps its login in `~/.claude/.credentials.json`. This plugin stores each saved account next to it as `~/.claude/.credentials.json.<name>`, for example `.credentials.json.work` and `.credentials.json.personal`.

### Add an account

1. Close running `claude` sessions.
2. Run `claude`, then `/login`, and log in to the account.
3. In OpenCode, run `/claude-account-save work`, or open the popover and choose **Save current login…**.

Repeat for every account. Each login gets its own tokens, so accounts don't interfere with each other.

### Switch accounts

Open the popover, pick an account in the list, then choose **Make active**. You can also use `/claude-account work`, or `/claude-account` with no name to pick from a list.

**Close running `claude` sessions before you switch.** A running session keeps the old login in memory and may write it back when it refreshes its token. Sessions started after the switch use the new account.

### How tokens stay valid

Anthropic rotates refresh tokens: every refresh returns a new refresh token and invalidates the old one. The plugin handles this as follows:

- It never refreshes the active login. Claude Code does that itself.
- It copies Claude Code's newest tokens back into the active account's saved file. A later switch therefore never restores a dead token.
- Previewing a saved account whose access token has expired refreshes it, and the rotated tokens are written back to that file right away.

**Don't copy credential files between computers.** Both copies share one refresh token. The first computer that refreshes it invalidates the other copy, which then fails with `invalid_grant`. Log in on each computer separately instead.

### Safety

- Tokens stay in the plugin's server part. The GUI only receives account names, plan names and percentages.
- Every overwrite of a credentials file is backed up first to `~/.claude/backups/claude-accounts/`. The 60 newest backups are kept. Files are written atomically with mode `0600`.
- The plugin only talks to `api.anthropic.com` (usage) and `platform.claude.com` (token refresh).
- It never sends prompts or runs models with your subscription. The only requests are the usage statistics and token refreshes above.
- If two saved names hold the same Claude account (for example after a manual `cp` went wrong), the plugin can't tell which file is which. It shows a warning and blocks switching until you delete the wrong file and save that account again.

## Troubleshooting

| Message | What to do |
| --- | --- |
| `invalid_grant` / "no longer valid" | That account's refresh token was used somewhere else. Make it active, run `claude /login` for it, and it stays in sync after that. |
| "The active Claude Code token has expired" | Run `claude` once. It refreshes the token. |
| "…hold the same Claude account" | One saved file was overwritten with another account's login. Delete the wrong `~/.claude/.credentials.json.<name>` (a copy is in the backups folder), log in to that account and save it again. |
| HTTP 429 | Anthropic is rate-limiting requests. Wait a few minutes. |
| Nothing shows up | Pick a model from the Claude agent provider in the chat input, or turn off **Only with a Claude agent provider**. If your subscription provider has an id other than `claude-agent`, add its id to `providers`. |

## Development

```text
src/index.ts      Server part: usage, saved accounts, token refresh, backups
src/rpc.ts        RPC contract between the server part and the GUI
src/usage.ts      Parsing of the usage response (pure)
gui/plugin.toml   GUI manifest
gui/init.ts       Indicator, pill, popover, settings page, commands
gui/format.ts     Pure formatting helpers
test/             Unit tests for src/usage.ts and gui/format.ts
```

```sh
npm test
```

Tests need Node.js 22.18 or newer (they run the TypeScript files directly).

Run OpenCode Desktop with `--plugin-hot` to reload the plugin when you save a file.

## Terms of use

Use this plugin only with accounts that are yours. Anthropic's terms don't allow sharing a Claude subscription with other people.

## License

[MIT](LICENSE)
