> Read this when a call fails or misbehaves on either door — the error text or symptom, and the fix.

# Troubleshooting

Doors and call notation: [../SKILL.md](../SKILL.md). Most failures are cold starts or
stale uids, not crashes — **wait and retry first**, except the 60-second cases marked
below, where a blind retry costs another 60 s.

## First aid

Wedged? **Door A:** `chrome-devtools status` (pid, version and the `args=` it was started
with), then `stop` and `start` again with the same arguments. Never just call after a
`stop`: the CLI would auto-start a daemon with default options — a plain launch, telemetry
on. **Door B:** config changed mid-session → `mcporter daemon restart` (drains and stops
the daemon, starts a fresh one).

## Errors → fixes

| Error or symptom | Fix |
|---|---|
| `MCP error -32001: Request timed out` on the first call after idle | cold start (`npx -y chrome-devtools-mcp@latest` + Chrome launch) or a slow page, not a crash → wait ~8s, retry once; the server stays up afterwards |
| `MCP error -32000: Connection closed` | tab/process crashed → retry `list_pages`; persistent → restart the Chrome instance and the daemon; still dead → fix the machine wiring (dot-pi profile) |
| `Element uid "…" not found on page N.` | the page navigated or the element was replaced since the snapshot → `take_snapshot` again |
| `Failed to interact with the element with uid …. The element did not become interactive within the configured timeout.` | the element is in the tree but not interactive (a labelled `span`, a covered control) → click what a user can click; look at a screenshot |
| `No page found` | bad `pageId` → `list_pages`; on door A ids are renumbered on every daemon start |
| `Navigation timeout of 10000 ms exceeded` | slow site → retry `navigate_page` (often lands 2nd try); or raise `timeout` |
| `must have required properties pageId` | schema drift — you skipped `pageId` → get it from `list_pages`; check the live schema first |
| `Could not find option with text "…"` | `fill` on a combobox with option children matches the option's **text** → pass the option text as the snapshot shows it |
| `Checkboxes, radio boxes and toggles require "true" or "false" value, but … was used` | `fill` a checkbox, radio or switch with the string `"true"` or `"false"` → [interactions.md](interactions.md) |
| `The element was clicked and it opened a dialog.` (fill, hover, drag, key press and typed text report the same way) | not a failure: a JavaScript dialog now blocks the page → `handle_dialog({ pageId, action: "accept" })` (or `"dismiss"`); after `fill_form`, the elements that follow were not filled |
| `Failed to upload file. The element could not accept the file directly, and clicking it did not trigger a file chooser.` | the uid is neither a file input nor an element that opens one → snapshot again, target the file input or its trigger |
| `Access denied: path … is not within any of the configured workspace roots` | the path is outside the server's roots → [screenshots.md](screenshots.md): resolve `os.tmpdir()`, don't retry `$HOME` or the project dir |
| `Timeout waiting for daemon response` (door A, after 60 s) | one call is blocking the shared daemon: a promise that never resolves in `evaluate_script`, or a screenshot of a background tab → [interactions.md](interactions.md): bound the wait. The daemon recovers by itself in about 3 minutes; to speed that up, restart it — `chrome-devtools stop`, then `chrome-devtools start --browserUrl=…` again (a bare call would auto-start a plain launch) — or close the blocking tab when it is yours |
| a screenshot never arrives | a background tab may produce no frames (headless, virtual displays) → `select_page({ pageId, bringToFront: true })` first → [screenshots.md](screenshots.md) |
| `Cannot download a binary for the provided platform: freebsd (x64)` / `Could not detect required browser platform` | a launch on a platform where puppeteer has no Chrome → [install.md](install.md): door A with `--browserUrl`, against a Chrome you start yourself |
| `Existing Chrome request refused …` (`code: 'browser_owner_conflict'`) | door B, not a timeout, not retried → see below |

### `browser_owner_conflict` (door B)

Since mcporter 0.13.9 one daemon per user owns a single existing Chrome, so a
`chrome-devtools` entry that reaches a browser through flags (`--browserUrl`,
`--userDataDir`, `--channel`, `--executablePath`, `--ws-endpoint`, `--ws-headers` and
their aliases) or hides its launch behind an opaque wrapper is refused. Fastest fix:
door A — the official CLI takes these flags (`chrome-devtools start --browserUrl=…`).
Keeping door B: edit `~/.mcporter/mcporter.json` to a plain launch (starts its own
browser) or canonical auto-connect — both forms are in [install.md](install.md) — then
`mcporter daemon restart`. Both need a platform where puppeteer provides or detects
Chrome; elsewhere they fail with the platform errors above (seen on FreeBSD).

Sources: mcporter `docs/daemon.md` ("Existing Chrome ownership"),
`src/chrome-devtools-command.ts`; chrome-devtools-mcp `docs/advanced-usage.md`.

On door A a tool error arrives on stdout with exit code 0 — check the output for `Error:`
and `Input validation error`, not `$?`. Argument errors do exit 1.

## Traps that look like bugs

- **`get_network_request` truncates large response bodies** (~10KB observed of a 29KB
  body). A field missing from the captured slice is NOT evidence it is absent — verify by
  re-fetching in page context: `evaluate_script` with
  `() => fetch(url).then(r => r.json()).then(j => j.field)`.
- **HMR staleness**: after editing frontend code, hard-reload
  (`navigate_page({ type: "reload", ignoreCache: true })`) before measuring — HMR
  propagation to the open tab is unreliable, and measurements on the stale bundle give
  false "fix didn't work" conclusions.

Cold starts and stale uids cover the vast majority of real-world failures — Chrome is
the flaky part, not the MCP.
