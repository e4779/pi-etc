---
name: chrome-devtools
description: >
  Drive a real Chrome tab via the chrome-devtools MCP. Use when the user asks
  to scrape a website, test a frontend, click buttons, fill out or submit
  forms, log in, debug console errors, inspect network requests, take page
  screenshots, or measure page performance. Workflow: navigate, take a11y
  snapshots (every element gets a uid), click/fill/hover via uid, evaluate
  JS, read console & network, capture screenshots, run performance traces.
  The door is the mcporter CLI: `mcporter call chrome-devtools.<tool> --args '{json}'`.
  RU: заскрейпить сайт, потестировать фронтенд, заполнить форму, скриншот страницы, ошибки консоли, запросы сети.
---

# Chrome DevTools

Drive a real Chrome tab through the `chrome-devtools` MCP server. The door is
the mcporter CLI — one `mcporter call` per tool call:

```bash
mcporter call chrome-devtools.list_pages    # smoke test
mcporter call chrome-devtools.navigate_page --args '{"pageId":1,"type":"url","url":"https://example.com"}'
```

## Prerequisites

A `chrome-devtools` server in `~/.mcporter/mcporter.json` — check with
`mcporter list chrome-devtools --status`. The smoke test above may time out on
a cold start (see Troubleshooting).

Missing or broken? The Chrome instance, its ports, proxies and the server config
are machine-specific — they live in the machine's dot-pi profile, not here.

## When to use

- Browser automation / scraping, front-end debugging, UI verification after code changes.
- Any task where you'd reach for Playwright/Puppeteer.

**Don't** use it for static HTML — read the file. Chrome is for *live* /
JS-rendered pages.

## Core workflow

```
list_pages → select_page → navigate_page → take_snapshot → (act) → verify
```

### ⚠️ Seven times measure, once cut — check the schema before you call

> The stupidest question is the one you didn't ask. `mcporter list --schema` is
> free, hallucinated args are not. A 2-second check beats a 20-minute debugging
> detour.

Before using **any** tool you haven't called in this session, check its live
schema — it is always more current than any static doc:

```bash
# Every tool, full schema: types, enums, defaults, required fields
mcporter list chrome-devtools --schema
```

Do this especially after updating the MCP package — tools are added/renamed
between versions. The schema is the source of truth; this skill documents only
what the schema *cannot* tell you (gotchas, behavioral traps).

1. **`take_snapshot`** is your eyes — the a11y tree with a `uid` per element.
   Prefer it over `take_screenshot` (text is cheaper and more precise than pixels).
2. **`uid`** from the snapshot addresses elements in `click` / `fill` / `hover`.
   Only a11y-tree elements get a uid — a plain `<span>` (even with `aria-label`)
   is invisible. Give decorative icons `role="img"` (or `role="button"`) so they
   can be targeted — this is also correct a11y.
3. After any action, re-snapshot — the uid prefix changes with EVERY new
   snapshot (not only on DOM change), so never reuse uids from an old snapshot.
   Pass `includeSnapshot: true` on click/fill to get the fresh tree in the same call.

### ⚠️ Use the semantic tool, not `evaluate_script`

`evaluate_script` is for **reading** state (DOM, styles, text, tables). For
**actions** — click, fill, scroll, hover — it is the *wrong* tool: slower (no
`includeSnapshot`), brittle (skips real event listeners), harder to debug.

| Want to… | ❌ Don't | ✅ Do |
|---|---|---|
| Click a button/link | `el.click()` in evaluate_script | `click({ uid: "1_5" })` |
| Type into a field | `el.value = 'x'` | `fill({ uid: "1_7", value: "x" })` |
| Fill a form | multiple `fill`s | `fill_form({ elements: [...] })` |
| Scroll the page | `window.scrollTo(...)` | `press_key({ key: "End" })` |
| Submit a form | `form.submit()` | `click` the submit button |
| Hover for a tooltip/menu | `dispatchEvent(...)` | `hover({ uid: "1_3" })` |
| Read N items / styles / text | — | **`evaluate_script` is correct here** |

## How to read the examples and recipes

Examples below and every recipe in `references/recipes.md` are written in call
notation — `tool_name({ ...args... })`, as if the tool were a function. Each call
is one CLI command,

```bash
mcporter call chrome-devtools.<tool_name> --args '<args as JSON>'
```

so `take_snapshot({ pageId: 1 })` is
`mcporter call chrome-devtools.take_snapshot --args '{"pageId":1}'`.

- A bare `pageId` means `pageId: pageId` — the number `list_pages` returned.
- `function` values go as strings. Short ones fit inline in the JSON; for a
  multi-line function park the source in a file and pass `function=@fn.js`
  (`key=@path` reads a UTF-8 string from a file — `mcporter call --help`).

## Top tools

```ts
// Navigate — all page tools require pageId (get it from list_pages)
navigate_page({ pageId: 1, type: "url", url: "https://example.com" });
new_page({ url: "https://example.com" });
navigate_page({ pageId: 1, type: "reload", ignoreCache: true });

// See — snapshot (a11y tree, primary view) or screenshot (colors/layout)
take_snapshot({ pageId: 1 });
take_snapshot({ pageId: 1, verbose: true });
// tmp = os.tmpdir() resolved in the shell — the only workspace root by default (Screenshots)
take_screenshot({ pageId: 1, filePath: `${tmp}/page.png` });

// Interact (need a uid from a snapshot)
click({ pageId: 1, uid: "1_5", includeSnapshot: true });
fill({ pageId: 1, uid: "1_7", value: "hello" });
fill_form({ pageId: 1, elements: [{ uid: "1_7", value: "user" }, { uid: "1_8", value: "pass" }] });
hover({ pageId: 1, uid: "1_3" });
press_key({ pageId: 1, key: "Enter" });
wait_for({ pageId: 1, text: ["Welcome", "Error"] });

// Evaluate JS — read state, returns JSON.
// No `awaitPromise` argument (that's the Playwright API — it is rejected);
// to wait, RETURN a promise from the function; it will be awaited.
// Valid args: pageId, function, args, filePath, dialogAction, waitForStableDom.
evaluate_script({ pageId: 1, function: "() => document.title" });
evaluate_script({ pageId: 1, function: '() => fetch("/api/x").then(r => r.json()).then(j => ({ total: j.totalCount }))' });

// Pages
list_pages({});
select_page({ pageId: 2 });
close_page({ pageId: 2 });
```

## Screenshots — where to save & how to read

> **Prefer `take_snapshot` for verification** — the a11y tree text is cheaper, more precise,
> and doesn't need a vision-capable model. Use screenshots only when you need to see
> colors/layout/visual regressions.

`take_screenshot` writes to `filePath`. **The path must be inside an allowed
workspace root**, otherwise you get `Access denied: path … is not within any of
the configured workspace roots`.

### Where to save — `os.tmpdir()` is the ONLY root by default

`chrome-devtools-mcp` (v1.12.0+) sets `DEFAULT_FILESYSTEM_ROOT = [os.tmpdir()]`.
That is the **only** workspace root unless the server is launched with
`--workspace=<path>`. The MCP `roots` capability from the client is ignored
in practice. Consequence per OS:

| OS | `os.tmpdir()` | What works | What does NOT |
|---|---|---|---|
| **Linux** | `/tmp` | `/tmp/…` | `$HOME`, project dir, arbitrary |
| **macOS** | `$TMPDIR` (`/var/folders/<hash>/T/`) | `$TMPDIR/…` | `/tmp` (→ `/private/tmp`), `$HOME`, project dir |

**⚠️ macOS trap:** `/tmp` is a symlink to `/private/tmp` and is NOT the
`os.tmpdir()` root — it is rejected even though it "looks like" the temp dir.
`$HOME` and the project directory are also rejected — they are not roots.
Only `$TMPDIR` works. Verified 2026-10-28 on macOS 15.7.

**Rule: always resolve `os.tmpdir()` first, don't hardcode `/tmp`.**
Resolve it once in the shell and reuse it:

```bash
# One directory per session under the only workspace root (os.tmpdir()).
# A bare /tmp/<name> is shared by every concurrent session on the machine.
tmp="$(node -p 'require("os").tmpdir()')/chrome-devtools-$PI_SESSION_ID"
mkdir -p "$tmp"    # pi passes PI_SESSION_ID to bash; without it: tmp=$(mktemp -d)
# Linux:  /tmp/chrome-devtools-<session id>
# macOS:  $TMPDIR/chrome-devtools-<session id>

mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"filePath\":\"$tmp/page.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"uid\":\"1_5\",\"filePath\":\"$tmp/el.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"fullPage\":true,\"filePath\":\"$tmp/full.png\"}"
mcporter call chrome-devtools.take_screenshot --args "{\"pageId\":1,\"format\":\"jpeg\",\"quality\":70,\"filePath\":\"$tmp/page.jpg\"}"
```

If a path is rejected with `Access denied: … not within any of the configured
workspace roots`, you used a hardcoded `/tmp` on macOS or a non-root path —
switch to the resolved `os.tmpdir()` above. Do NOT retry `$HOME` or the
project dir: they are not roots and will also fail.

> **To broaden roots** (trusted local client only): launch the server with
> `--workspace=<path>` (repeatable) or `--workspace=/` (deprecated, full FS).
> This is a server-side flag in `~/.mcporter/mcporter.json` `mcpServers`,
> not a runtime argument — edit the config, then `mcporter daemon restart`.
> Don't do this for shared/CI environments.

### How to view the screenshot

Read the file with your `read` tool — but **only vision-capable models see
images**. A non-vision model gets
`[Current model does not support images. The image will be omitted from this request.]`
instead of the picture.

> **If you can't see, ask someone who can.** Delegate to a vision-capable
> subagent, or ask the user. Don't guess what a screenshot shows — either see
> it or have it described to you.

### Element screenshots vs full page

`uid: "1_5"` screenshots **just that element** (clipped to its bounding box).
Without `uid`, you get the **current viewport**. `fullPage: true` captures the
entire scrollable page (incompatible with `uid`).

## Pitfalls

- **`get_network_request` truncates large response bodies** (~10KB observed of a
  29KB body). A field missing from the captured slice is NOT evidence it is
  absent — verify by re-fetching in page context:
  `evaluate_script` with `() => fetch(url).then(r => r.json()).then(j => j.field)`.
- **HMR staleness**: after editing frontend code, hard-reload
  (`navigate_page { type: "reload", ignoreCache: true }`) before measuring — HMR
  propagation to the open tab is unreliable, and measurements on the stale
  bundle give false "fix didn't work" conclusions.
- **DOM text probes false-negative on tooltips/popovers**: text nodes may have
  children, so `e.children.length === 0 && textContent === X` misses them. For
  "is text X rendered?" checks, trust the screenshot or scrollWidth metrics.
## When you need more

- **Tool schemas** → `mcporter list chrome-devtools --schema` — live, always current. Don't read static tool lists.
- **Cookbook workflows** (table scraping, lazy-load, login, SPA debug, perf trace) → read `references/recipes.md` in this skill's directory

Load these only when the task needs them — that's the whole point.

## Anti-patterns

- ❌ `take_screenshot` to read text/DOM → use `take_snapshot` (cheaper, precise)
- ❌ Screenshot paths outside workspace roots → `Access denied`; resolve `os.tmpdir()` first (NOT hardcoded `/tmp` — fails on macOS) → see Screenshots section
- ❌ Multiple `fill` calls for one form → use `fill_form` (one round-trip)
- ❌ Guessing selectors when you have a `uid` → snapshot first, use the uid
- ❌ **`evaluate_script` for actions** (`.click()`, `.value=`, `scrollTo`) → use `click` / `fill` / `press_key` (real events + snapshot)
- ❌ Fresh `evaluate_script` for colors/box-model → see the `chrome-css` skill
- ❌ First-call `MCP error -32001: Request timed out` → cold start, not a crash → wait ~8s and retry
- ❌ `--browserUrl` / `--userDataDir` / `--channel` in the server entry → refused by mcporter 0.17.0 (`browser_owner_conflict`) → plain launch or `--autoConnect`, see Troubleshooting

## Troubleshooting

Most failures are cold starts or stale uids, not crashes — **wait and retry**
first. Config changed mid-session? Force a reconnect with
`mcporter daemon restart` (drains and stops the daemon, starts a fresh one).

| Symptom | Fix |
|---|---|
| `MCP error -32001: Request timed out` on first call after idle | cold start (`npx -y chrome-devtools-mcp@latest` + Chrome launch) → wait ~8s, retry; the server stays up afterwards |
| `appears offline` / `Connection closed` | tab/process crashed → retry `list_pages`; if persistent, fix the machine wiring (dot-pi profile) |
| `Element with uid … not found` | stale uid, or element missing from the a11y tree (add a `role`) → `take_snapshot` again, use the fresh uid |
| `Navigation timeout of 10000 ms exceeded` | slow site → retry `navigate_page` (often lands 2nd try); or raise `timeout` |
| `Existing Chrome request refused: connection or browser-selection flags and ambiguous wrappers may reach an existing browser; only canonical auto-connect is supported` (`code: 'browser_owner_conflict'`) | not a timeout, not retried. mcporter 0.17.0's daemon refuses a `chrome-devtools` entry that reaches a browser through flags (`--browserUrl`, `--userDataDir`, `--channel`, `--executablePath`, `--ws-endpoint`, `--ws-headers` and their aliases) or hides its launch behind an opaque wrapper. Fix the entry in `~/.mcporter/mcporter.json`, then `mcporter daemon restart`. Accepted forms: the plain launch, `"args": ["-y","chrome-devtools-mcp@latest"]` (starts its own browser), or the canonical auto-connect, `"args": ["-y","chrome-devtools-mcp@latest","--autoConnect"]` (attaches to a running Chrome 144+ with remote debugging enabled at `chrome://inspect/#remote-debugging`). Sources: mcporter's own `docs/daemon.md` ("Existing Chrome ownership") and `dist/daemon/browser-owner.js` in its install directory; chrome-devtools-mcp's shipped `skills/troubleshooting/SKILL.md` for the Chrome-side requirement |
