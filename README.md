<img src="assets/icon.png" alt="Poolside logo: a swimming pool with three lanes filled to different levels" width="96">

# Poolside

Poolside is a usage panel for Paseo. It shows remaining allowances, reset countdowns and a measured weekly scale for matching five-hour windows. It runs on the selected host without a separate dashboard service.

![Poolside usage overview with sample data](assets/hero-ratios.png)

![Poolside panel and web dashboard compared using sample data](assets/comparison-ratios.png)

Screenshots use sample data.

## Install

Use Paseo 0.21.3 or later on both the host and the app. The host needs the Paseo CLI on its daemon PATH or in `PASEO_CLI`. Enable plugins on the intended host before installing. Review the code first, since Paseo plugins run unsandboxed.

```sh
paseo plugin install github:plaonn/paseo-poolside
paseo plugin ls poolside
```

Allow Poolside in the app. Choose **Poolside (Header)** for the top of the sidebar or **Poolside (Footer)** for the bottom on wide layouts. Settings → Sidebar controls each entry independently on each device. Both entries can be visible together. Poolside leaves the built-in Usage row and its settings alone.

Select either summary to open usage over the current workspace. Paseo shows a centered dialog on wide screens and a bottom sheet on narrow screens. Close it with the × button or tap outside. With keyboard focus in the dashboard, Escape closes an expanded meter first, then the dialog.

## Sidebar layout

![Sidebar with one pool per row by default, next to the One-line summary layout with several pools on each line](assets/sidebar-layouts.png)

Both layouts use provider icons. Short labels distinguish pools such as Gemini and 3P, and numbers distinguish multiple accounts. Sources without a known icon keep their names.

By default each pool gets a row. As the sidebar narrows, Poolside shortens pool names (Gemini → Gem… → G…) while preserving account numbers. It then shrinks the bars, hides them, and finally hides period labels on paired readings (5h first, 1w second). Each step restores as much of the name as fits. Single readings keep their period. If the pair still cannot fit, the readings stack with labels restored and the pool icon aligned to the first reading.

In the **Poolside** dialog, open the gear menu and choose **Plugin settings**. Under **Sidebar**, enable **One-line summary** to fit multiple pools on a line. Poolside measures the whole entry before showing bars. As space shrinks it drops all bars together, then period labels on pairs, then the remaining period labels. Paired percentages always read 5h first and 1w second. Pools wrap as needed, with no line limit. Open the summary for full names and periods.

The gear menu also lets you switch **Percentages** from **Remaining** (default) to **Used** for both the sidebar and the dialog, and **Forecast** from **Cumulative** (default) to **Recent** for the dialog and web view. **One-line summary** applies only to the two sidebar entries. Paseo saves both options on the host and shares them across connected clients. Built-in Paseo preferences are unchanged. Each device still controls entry visibility in **Settings → Sidebar**.

## Choose sidebar items

Open either entry and use the pin beside a period or balance. All periods start pinned and balances start unpinned. Changes apply to both Poolside entries on this host and leave the built-in pins alone. The detail screen keeps every row. With everything unpinned, open **Poolside · —** to choose items again. The header gear opens display options and links to **Plugin settings**.

## Read the meters

![Poolside dialog in Used mode, with the part of the Codex five-hour meter blocked by the weekly cap hatched](assets/used-mode.png)

Both sidebar entries show the remaining percentages for each pool and add neutral bars when space permits. A dash marks a missing value or a period whose reset has passed. Open either entry to see the same dashboard. Select a five-hour or weekly row for details. Drag a card by its handle or focus the handle and use the up and down arrow keys to change the order. The host saves the order for all its clients in `plugin-data/poolside/card-order.json` using hashed identifiers. The isolated HTML frame has no network or persistent browser storage.

- In **Remaining** mode (default), the fill shows the percentage remaining and the vertical marker tracks time remaining in the current five-hour window (fill ending before the marker means usage is ahead of an even pace). In **Used** mode, the fill, five-hour time marker, weekly cuts and active five-hour slot mirror left-to-right from 0% to 100% used, while any five-hour tail blocked by the weekly cap is hatched so the usable gap keeps the normal track look. Warning colors and forecasts stay based on actual usage.
- Weekly cuts estimate how much of the week one full five-hour allowance consumes. The outlined interval shows consumption only when Poolside saw the current five-hour window at 0% used and the latest reading belongs to that window. Its details give the range that the provider's rounding allows. A reading that contradicts the current window (usage going backwards) drops that window from the scale and from the measured outline, while earlier windows keep the weekly estimate. A running window then shades the measured use and the estimated headroom separately, and grows past the estimate rather than truncating. A used-up window covers exactly the weekly usage it took, or shows no outline and says the usage was not measured. Without a measured opening, a running window's outline is only an estimate positioned around the current weekly balance from the five-hour window's remaining share (shading only the estimated remaining headroom, with no measured consumption). When the five-hour window is idle, expired, mismatched or missing a reading, no outline is shown while the weekly cuts remain. An old reading has no outline. The outline also needs a weekly scale, so it is absent while the scale is withheld.
- The gear menu's **Forecast** option picks which estimate the bars use: **Cumulative** (default), every valid window kept in the history (up to 14 days), or **Recent**, the last three valid windows that each used at least 10% of the five-hour allowance, weighted the same way. Poolside never switches or blends the two. A row's details show both, their difference, how many windows each uses and when the latest one ended. If **Recent** has no qualifying window, its cuts are withheld rather than borrowed from **Cumulative**.
- Windows that disagree no longer hide the scale. The range widens to cover them, the estimate is marked preliminary or uncertain, and the details say so.
- One sample gives a baseline. The scale needs movement in both windows. A weak estimate, whose range reaches down to zero, keeps its central value: faded cuts, a **≈** count and an **Uncertain** line in the details, but no outline, usable share or run-out claim derived from it. Preliminary estimates have wider uncertainty. Even a precise estimate is a measurement, not a provider guarantee.
- Empty lists, unfetched reports, missing percentages and expired windows do not imply zero usage. The last reported allowance stays visible until its own reset, including for manual sources. The measured weekly cuts stay until the weekly reset, even after the five-hour allowance is spent. Once a reading is more than 20 minutes old, the active five-hour interval, time markers and run-out forecasts are hidden until the next reading, and the row is dimmed and marked **Earlier reading**. A five-hour window without a reset time is marked **Reset time unknown**; Poolside does not guess when it starts or ends. Click any bar for its details. For an older reading, they include when it was measured. A failed read suppresses forecasts and dims any retained readings on both surfaces.

## Collection and privacy

The server plugin runs a normal `paseo usage ls --json` at startup and every minute, including while the panel is closed. It targets the daemon home. Paseo may fetch automatic sources after cache expiry. Manual sources can remain unfetched. A forced refresh is requested when you press a refresh button, or once after a limit resets (see below). The top button runs `usage ls --refresh --json` for all reports, including manual sources. The card button uses `usage inspect <report-id> --refresh --json`. Paseo 0.21.3 performs a normal list before refreshing that report. These requests can contact providers. Poolside never starts an agent or sends a model prompt. The sidebar and detail screen otherwise read the host's in-memory view. If a fetch fails, the card can show Paseo's last successful reading with a warning. Retained data never advances the scale.

The legacy public SDK list omits report IDs, per-report success times and unfetched reports. Poolside uses the common CLI instead. It pairs one unambiguous 5h and 7d window per report. Multi-pool reports require a verified mapping. The only exception table comes from the dashboard and matches Antigravity's separate Gemini and third-party window IDs. Unknown combinations still show individual meters.

Only a newer provider observation (or successful fetch timestamp if observation time is absent) advances paired history. Changing reset times split measurements. Saturated endpoints and discontinuities do not become consumption deltas. Different reports, plans and window IDs have separate histories.

History lives in `plugin-data/poolside/history-v1.json` under the host's Paseo home. The file contains hashed keys, numerical segment endpoints, flags and sample counts. It retains up to 80 segments per pair and prunes segments older than 14 days on successful reads. Counts are cumulative while a pair is retained. Treat usage timing as private. Clients on this host can see provider labels, plans, filtered icons, balances and meters. The detail screen also shows provider-supplied account labels (which may be email addresses) and display details. Be mindful of this when sharing screenshots. Poolside keeps these labels out of its history, order file and pin preferences. Pins use hashed report and item keys in host settings. Poolside excludes raw report IDs, authentication inputs, raw errors and CLI dumps from the view. Poolside has no external upload endpoint.

## Running agent counts

**Plugin settings → Activity → Running agent counts** is on by default and saved per host; an explicit off setting is preserved. When on, each account card in the dialog and the web view shows the running foreground (FG) and background (BG) agents of its provider, with model and thinking names in the detail. A provider with more than one account shows a dash, because an agent does not say which account it uses. Turning it on does not depend on the web view.

Poolside counts through the plugin SDK. It lists running agents, and their workspaces when there are any, after an agent is created, starts or ends a turn, closes or is archived, after a workspace is archived, and through a separate asynchronous activity RPC prompted by an open app's existing usage read when the last listing is at least a minute old. Usage reads always answer from the cache without waiting for the activity listing; the next ordinary view read sees updated counts. It runs no separate timer, CLI command or subscription for this. Turning the setting off removes those hooks, drops the counts and makes no further listing.

The SDK gives a plugin no access to agents at startup. Until an app reads usage or an agent does something, for example after a restart with only the web view in use, the counts show a dash rather than zero. A change that raises no hook, such as moving a workspace between foreground and background, appears at the next of those reads. The detail shows when the counts were taken, and a failed listing shows a dash. Only the counts, model names and thinking levels are kept; agent names, IDs, paths and workspaces are discarded after counting.

## Refresh after a reset

**Plugin settings → Refresh → Refresh after a limit resets** is on by default, including for existing installs, and is saved per host. About 30 seconds after an announced five-hour or weekly reset, Poolside runs `usage inspect <report-id> --refresh --json` once for that report. This includes manual-only sources such as Antigravity, whose provider asks for usage to be read only on request. Turn the setting off if you don't want that.

- Only a future reset seen on a window with usage above zero is scheduled. Unused, undated, errored and deferred readings schedule nothing. A changed reset moves the read and a cleared one cancels it. Monthly windows and balances are not included.
- Five-hour and weekly resets within two minutes of each other share one read. If a poll or manual refresh already shows the new window, no extra read is made.
- A failed read is not retried. While the regular poll is failing, or a report is errored or deferred, the read waits.
- A reset that passed while the plugin was stopped or the machine slept is read at most once on return. Turning the setting off drops scheduled reads, and turning it on does not replay past resets.

## Optional read-only web view

Under **Plugin settings → Read-only web view**, you can optionally enable a loopback HTTP server bound only to `127.0.0.1` on an unprivileged port (`1024`–`65535`, default `4787`). It is off by default, so existing installs do not open any listening port.

When enabled, Poolside serves a read-only usage page at `/` and an anonymized `/usage.json`. The page is another output of what the plugin already holds: the same readings, expiry rules, weekly scales, running counts, **Percentages** and **Forecast** settings and card order as the **Poolside** dialog. Requests never collect anything, refresh usage or send a model prompt. Refresh, pin, reorder and settings controls are left out, account names and labels are anonymized, and the sidebar-only options don't apply. Change the card order, **Percentages** or **Forecast** in Paseo and the page follows on its next update. The server has no login, so anyone who can reach the port can read the page.

**JSON fields.** `version` stays `1`. Each entry of `activity.rulers` keeps its existing fields, which always hold the cumulative estimate. Optional additions: `estimateBasis` (`"cumulative"` or `"recent"`, the host's choice) on the document; `recent` on a ruler, holding the recent estimate with the same `status`, `confidence`, `slotPct`, `slotLow`, `slotHigh` and `slot` fields; and `intervals` (windows used), `through` (end of the latest one) and `varied` (windows disagreed) on either estimate. A reader that ignores them sees the cumulative estimate.

**What is published.** For Claude, Codex and Antigravity: plan names, provider icons, window names, balances (**Credits**, **Extra usage**, **Spend credits**, **Spend limit**) and the **Extra usage** enabled state. Each passes an allowlist, so an unrecognized plan, icon, name or detail is left out or replaced by a generic name. Other sources publish meters only. Account labels and emails, report IDs, stable account hashes and pin keys, custom labels, paths, tokens and raw errors are never published. Responses use `Cache-Control: no-store`.

**Embedding.** By default the page refuses to be shown inside another page (`X-Frame-Options: DENY` and `frame-ancestors 'none'`). **Plugin settings → Read-only web view → Allow embedding in other pages** removes those two restrictions from the page at `/` only, for example so a browser sidebar extension can frame it. It is off by default, saved per host, applies to the next page load without restarting the server, and does not turn the server on. While it is on, *any* website or extension can frame the page, including any public address that forwards to this server, and so display it. The browser's same-origin policy keeps the embedding page from reading it: there is no CORS header, and `/usage.json`, the assets, errors and the `Host`/`Origin` check are unchanged. A reverse proxy or its sign-in step may still refuse framing on its own.

**Host check.** To block DNS rebinding, a request is answered only if its `Host` header is `127.0.0.1` or `localhost` (any port) and any `Origin` header matches it. Other requests get 403. A local port forward keeps working. A reverse proxy must send a loopback `Host` and needs its own authentication.

## Remove

```sh
paseo plugin remove poolside
paseo plugin ls
```

Removal stops collection. A host history file may remain for reinstalls. To discard history, remove only that file after uninstalling.

## Development

Use Node.js 22.13+ and npm. Run `npm ci`, `npm run check` and `npm test`. Tests use synthetic data and temporary storage. For a local install use `paseo plugin install "$PWD"` in a disposable Paseo environment with synthetic usage sources.

MIT. See [NOTICE](NOTICE) for the adaptations from [paseo-usage-dashboard](https://github.com/plaonn/paseo-usage-dashboard).
