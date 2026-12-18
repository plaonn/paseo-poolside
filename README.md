# Poolside

Poolside is a read-only usage panel for Paseo. It shows remaining allowances, reset countdowns and a measured weekly scale for matching five-hour windows. It runs on the selected host without a separate dashboard service.

## Install

Use Paseo 0.21.3 or later on both the host and the app. The host needs the Paseo CLI on its daemon PATH or in `PASEO_CLI`. Enable plugins on the intended host before installing. Review the code first, since Paseo plugins run unsandboxed.

```sh
paseo plugin install github:plaonn/paseo-poolside
paseo plugin ls poolside
```

Allow Poolside in the app. Open **Poolside** in the sidebar footer, or **More → Poolside** on compact layouts. You can move the entry or hide the built-in Usage row in Settings → Sidebar. Poolside leaves those preferences alone.

## Read the meters

The sidebar opens the dashboard in a full Paseo screen. The Activity tab shows quota rulers without agent activity. Select a five-hour or weekly row to see its details. Paseo switches to the plain bars. Order changes and tab selection are kept per host in the current client session. The isolated HTML frame has no network or persistent browser storage.

- The fill shows the percentage remaining. The vertical marker tracks time remaining in the current five-hour window. A fill ending before the marker means usage is ahead of an even pace.
- Weekly cuts estimate how much of the week one full five-hour allowance consumes. The outlined interval is aligned to the estimated opening when uncertainty permits. Otherwise it starts at the remaining balance.
- One sample gives a baseline. The scale needs movement in both windows. Weak estimates have no cuts. Preliminary estimates have wider uncertainty. Even a precise estimate is a measurement, not a provider guarantee.
- Empty lists, unfetched reports, missing percentages and expired windows do not imply zero usage. Readings older than 20 minutes lose their live overlays. A failed host read shows a load error.

## Collection and privacy

The server plugin runs a normal `paseo usage ls --json` at startup and every minute, including while the panel is closed. It targets the daemon home. Paseo may fetch automatic sources after cache expiry. Manual sources can remain unfetched. Poolside never requests a forced refresh, starts an agent or sends a model prompt. Opening the panel reads the host's in-memory view.

The legacy public SDK list omits report IDs, per-report success times and unfetched reports. Poolside uses the common CLI instead. It pairs one unambiguous 5h and 7d window per report. Multi-pool reports require a verified mapping. The only exception table comes from the dashboard and matches Antigravity's separate Gemini and third-party window IDs. Unknown combinations still show individual meters.

Only a newer provider observation (or successful fetch timestamp if observation time is absent) advances paired history. Changing reset times split measurements. Saturated endpoints and discontinuities do not become consumption deltas. Different reports, plans and window IDs have separate histories.

History lives in `plugin-data/poolside/history-v1.json` under the host's Paseo home. The file contains hashed keys, numerical segment endpoints, flags and sample counts. It retains up to 80 segments per pair and prunes segments older than 14 days on successful reads. Counts are cumulative while a pair is retained. Treat usage timing as private. The app receives source and window labels, filtered icons, recognized plan tiers, numeric balances and meter data. Account fields, report IDs, raw errors and CLI output are excluded from the view. Poolside has no external upload endpoint.

## Remove

```sh
paseo plugin remove poolside
paseo plugin ls
```

Removal stops collection. A host history file may remain for reinstalls. To discard history, remove only that file after uninstalling.

## Development

Use Node.js 22.13+ and npm. Run `npm ci`, `npm run check` and `npm test`. Tests use synthetic data and temporary storage. For a local install use `paseo plugin install "$PWD"` in a disposable Paseo environment with synthetic usage sources.

MIT. See [NOTICE](NOTICE) for the adaptations from [paseo-usage-dashboard](https://github.com/plaonn/paseo-usage-dashboard).
