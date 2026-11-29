---
name: chrome-devtools
description: >
  Drive a real Chrome tab via the chrome-devtools MCP. Use when the user asks
  to scrape a website, test a frontend, click buttons, fill out or submit
  forms, log in, debug console errors, inspect network requests, take page
  screenshots, or measure page performance. Workflow: navigate, take a11y
  snapshots (every element gets a uid), click/fill/hover via uid, evaluate
  JS, read console & network, capture screenshots, run performance traces.
  Calls go through the machine's door: the official chrome-devtools CLI or the mcporter CLI.
  RU: заскрейпить сайт, потестировать фронтенд, заполнить форму, скриншот страницы, ошибки консоли, запросы сети.
---

# Chrome DevTools

Drive a real Chrome tab through the `chrome-devtools` MCP server. Calls go
through the machine's door — two are known:

- **Door A — the official `chrome-devtools` CLI**, shipped in the same package: a thin client of a
  background daemon. **Door B — mcporter**: `mcporter call chrome-devtools.<tool> --args '{json}'`.

## When to use

Browser automation, front-end debugging, UI verification after code changes — anything
where you'd reach for Playwright/Puppeteer. Chrome is for *live* / JS-rendered pages.

## Setup — check before the first call

Which door a machine uses is its wiring, in its dot-pi profile, not here: go through the door the profile
names, wrapper included. Check once per session; missing or refused → [references/install.md](references/install.md).

```bash
chrome-devtools list_pages                 # door A — smoke test
mcporter call chrome-devtools.list_pages   # door B — smoke test
```

## Core workflow

`list_pages` → `select_page` → `navigate_page` → `take_snapshot` → (act) → verify

## ⚠️ Check the schema first — seven times measure, once cut

> The stupidest question is the one you didn't ask. A schema check is free,
> hallucinated args are not. A 2-second check beats a 20-minute debugging detour.

Before **any** tool you haven't called in this session, read its live schema — always more current
than any static doc, and the source of truth; this skill adds only what it cannot tell you.

```bash
chrome-devtools <tool> --help             # door A
mcporter list chrome-devtools --schema    # door B
```

## How to read the examples

Examples here and in `references/recipes.md` are written in call notation — `tool_name({ ...args... })`,
as if the tool were a function. Each call is one CLI command on the machine's door:

```bash
mcporter call chrome-devtools.<tool_name> --args '<args as JSON>'   # door B
chrome-devtools <tool_name> <required args…> --key value …           # door A
```

So `take_snapshot({ pageId: 1 })` is `mcporter call chrome-devtools.take_snapshot --args '{"pageId":1}'`,
or on door A `chrome-devtools take_snapshot 1`: required arguments go positional, optional
ones as flags; arrays by repeating the flag or listing its values (`--types error --types warn` —
a JSON array is rejected). Door A's positional form of every tool is in the command reference
shipped with the package (`skills/chrome-devtools-cli/SKILL.md` in `chrome-devtools-mcp`).

- A bare `pageId` means `pageId: pageId`. A multi-line `function` goes through a file:
  `function=@fn.js` on door B (`key=@path`), `--sourcePath fn.js` on door A.

## Top tools

```ts
// Navigate — all page tools require pageId (get it from list_pages)
list_pages({});                              // door A prints: 2: Title (url) [selected]
navigate_page({ pageId: 1, type: "url", url: "https://example.com" });
new_page({ url: "https://example.com" });
navigate_page({ pageId: 1, type: "reload", ignoreCache: true });
select_page({ pageId: 2 });   close_page({ pageId: 2 });

// See — snapshot (a11y tree, primary view) or screenshot (colors/layout)
take_snapshot({ pageId: 1 });                // door A prints: uid=1_7 link "…" url="…"
take_snapshot({ pageId: 1, verbose: true });
take_screenshot({ pageId: 1, filePath: `${tmp}/page.png` });   // tmp — references/screenshots.md

// Interact (need a uid from a snapshot) — references/interactions.md
click({ pageId: 1, uid: "1_5", includeSnapshot: true });
fill({ pageId: 1, uid: "1_7", value: "hello" });
// fill_form and wait_for exist on door B only — the 1.14.0 CLI has neither (fill per field; wait in evaluate_script)
fill_form({ pageId: 1, elements: [{ uid: "1_7", value: "user" }, { uid: "1_8", value: "pass" }] });
hover({ pageId: 1, uid: "1_3" });
press_key({ pageId: 1, key: "Enter" });
wait_for({ pageId: 1, text: ["Welcome", "Error"] });

// Evaluate JS — read state, returns JSON.
// No `awaitPromise` argument (that's the Playwright API — it is rejected);
// to wait, RETURN a promise from the function; it will be awaited.
evaluate_script({ pageId: 1, function: "() => document.title" });
evaluate_script({ pageId: 1, function: '() => fetch("/api/x").then(r => r.json()).then(j => ({ total: j.totalCount }))' });
```

## Rules that keep you honest

1. **`take_snapshot` is your eyes** — the a11y tree with a `uid` per element. Prefer it over
   `take_screenshot`: text is cheaper and more precise than pixels.
2. **Act like a user, never through a script.** Click, fill, scroll and submit with the input tools;
   `evaluate_script` is for *reading* state. `form.submit()` fires no `submit` (handlers and
   validation are skipped); `el.value = …` fires no `input`/`change`; `el.click()` skips the mouse
   and pointer events → [references/interactions.md](references/interactions.md).
3. **A uid belongs to one document.** It stays valid across snapshots of the same page and dies on
   navigation or when the element is replaced — snapshot again after those, or pass
   `includeSnapshot: true` on click/fill.
4. **Screenshots: resolve `os.tmpdir()` once in the shell**, never hardcode `/tmp`
   (door B rejects it on macOS; door A may write anywhere) → [references/screenshots.md](references/screenshots.md).
5. **Static HTML needs no Chrome** — read the file.
6. **Door A reports tool errors on stdout with exit code 0** — `Error: …`, `Input validation error: …`.
   Read the output; do not trust `$?`.

## Need → read

| Need | Read |
|---|---|
| A door is missing or refused; attach vs launch; verify a setup | [references/install.md](references/install.md) |
| Take or view a screenshot; where a file may land on this door and OS | [references/screenshots.md](references/screenshots.md) |
| Fill, submit, drag, upload; wait for the page; verify the result or a tooltip | [references/interactions.md](references/interactions.md) |
| A call failed, hangs or misbehaves — error text → fix, both doors | [references/troubleshooting.md](references/troubleshooting.md) |
| Worked scenarios (table scraping, lazy-load, login, SPA debug, perf trace); when another tool fits better | [references/recipes.md](references/recipes.md) |
| Colors and box model through `evaluate_script` | the `chrome-css` skill (`pi-design-skill`) |
