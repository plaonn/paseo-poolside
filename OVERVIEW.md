Poolside adds host-side usage summaries to the Paseo sidebar and opens an adaptive usage dialog with reset countdowns, five-hour pace markers, measured weekly scales, sidebar pins, and manual refresh.

## How it works

The server plugin polls the host's Paseo CLI every minute and pairs unambiguous five-hour and weekly quota windows for each account. As usage moves across both windows, Poolside estimates how much weekly quota one full five-hour allowance consumes and renders tick marks and an active five-hour slot along the weekly bar.

- Selecting **Poolside (Header)** or **Poolside (Footer)** opens the **Poolside** dialog over the current workspace (a centered dialog on desktop and a bottom sheet on narrow screens).
- **Percentages** default to **Remaining** and can be switched to **Used** from the gear menu in the dialog header. In **Used** mode, fills, five-hour pace markers, weekly scales, and active five-hour slots mirror left-to-right from 0% to 100%, and any five-hour tail blocked by the weekly quota cap is hatched so usable headroom keeps the normal track look.
- **Forecast** in the same gear menu picks the **Cumulative** (default) or **Recent** (last three qualifying five-hour windows) estimate for the weekly scale; row details show both.
- **One-line summary** fits multiple pools side by side in the sidebar when space permits, while the default layout aligns each pool on its own row with fixed percentage and period slots.
- Pin icons in the **Poolside** dialog choose which windows and balances appear in Poolside's sidebar entries without affecting built-in Paseo usage pins. Drag handles or keyboard arrow keys reorder cards for all clients on the host.

## Setup

- Requires Paseo `0.21.3` or later on both the daemon host and the app.
- Requires the `paseo` CLI on the daemon's `PATH` or configured through `PASEO_CLI`.
- Enable plugins on the target host, then enable **Poolside (Header)**, **Poolside (Footer)**, or both in **Settings → Sidebar** on each device.
- Open the gear menu in the **Poolside** dialog to set **Percentages** (**Remaining** or **Used**). Choose **Plugin settings → Sidebar** to toggle **One-line summary**. Both options are saved per host and shared across connected clients.
- **Plugin settings → Refresh** holds **Refresh after a limit resets**, on by default.

## Capabilities, data access, and limitations

- **Local commands**: Runs `paseo --home <home> usage ls --json` at startup and once per minute on the daemon host. Forced provider refreshes happen when you press a refresh button (`usage ls --refresh --json` for all accounts, or `usage inspect <report-id> --refresh --json` for a single card) and, unless turned off, once per report just after an announced five-hour or weekly reset (`usage inspect`, including manual-only sources). Only while the read-only web view is listening, it also runs `paseo --home <home> ls --global --background --json` and `workspace ls --background --json` once per minute to count running agents.
- **Local storage**: Saves paired measurement history in `<paseo-home>/plugin-data/poolside/history-v1.json` (up to 80 segments per pair, pruned after 14 days), card order in `card-order.json` and scheduled reset reads in `reset-v1.json` using SHA-256 hashed identifiers. Saves display options and pin overrides in Paseo host settings.
- **Privacy and network**: Poolside has no external upload endpoint, never starts agents, and never sends model prompts. Its isolated HTML detail view has no network access or browser storage. Provider-supplied account labels (such as email addresses) and display details are shown in the usage dialog but excluded from disk history, card order, and pin settings. An optional **Read-only web view** (off by default) serves a page and `/usage.json` on `127.0.0.1` only, with a loopback `Host`/`Origin` check and no login. Framing is refused unless **Allow embedding in other pages** (off by default) is turned on. It has no host write controls and omits account identities. For Claude, Codex and Antigravity it publishes allowlisted plans, icons, window names, balances and running-agent counts with model names. Its page keeps the view mode and card order in the browser's local storage.
- **Estimation limits**: Weekly scales are measurements derived from observed deltas, not provider guarantees. Weak or single-sample estimates show faded cuts without an active window, and measured cuts stay until the weekly reset. The 20-minute observation freshness window gates the active five-hour interval, time markers and run-out forecasts, while last reported allowances stay visible until their own resets.
- **Built-in compatibility**: Poolside does not modify Paseo's built-in Usage row or built-in usage preferences.
