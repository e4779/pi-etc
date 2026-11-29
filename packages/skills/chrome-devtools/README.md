# chrome-devtools skill

Drive a real Chrome tab from a pi agent through the `chrome-devtools` MCP
server without an MCP tool listing in the system prompt. `SKILL.md` carries
only what almost every use needs — when to use, the setup check, the core
workflow, the call notation, the top tools — and the rest loads on demand from
`references/`.

## What it does

- Browser automation & scraping (navigate, snapshot, click, fill forms)
- Front-end debugging (console errors, network requests, computed styles)
- UI verification after code changes (snapshot diff, screenshots)
- Performance measurement (Core Web Vitals, traces)

## The two doors

Calls go through the machine's door. Which door a machine uses — which Chrome,
on which ports, behind which proxy, through which command — is its wiring and
lives in its dot-pi profile, not in this package.

- **Door A — the official CLI.** `chrome-devtools` ships in the
  `chrome-devtools-mcp` npm package as a second bin. `chrome-devtools start …`
  runs the server as a background daemon; every later command is a thin client
  of it. It takes the flags that reach an existing browser (`--browserUrl`,
  `--autoConnect`).
- **Door B — mcporter.** `mcporter call chrome-devtools.<tool> --args '{json}'`.
  Since 0.13.9 mcporter refuses entries that select a browser with flags
  (`--browserUrl`, `--userDataDir`, `--channel`, …) with `browser_owner_conflict`,
  and accepts only a plain launch or `--autoConnect`; both need a platform where
  puppeteer provides or detects Chrome.

`SKILL.md` and `references/recipes.md` share one call notation —
`tool_name({ ...args... })` for a single CLI call; the legend is in `SKILL.md`.
The recipes are drawn from real scraping sessions (finam.ru, MOEX, dohod.ru,
ЦБ РФ, FRED — ~1300 recorded calls), not invented examples.

## File map

```
chrome-devtools/
├── README.md                 # this file (for humans)
├── SKILL.md                  # always-on: when to use, setup check, workflow, top tools, rules
└── references/
    ├── install.md            # both doors: install, attach vs launch, platforms, verify
    ├── screenshots.md        # where a screenshot may land per door and OS; how to view it
    ├── interactions.md       # forms and input: act as the user, tool semantics, waits, verification
    ├── troubleshooting.md    # errors → fixes, both doors
    └── recipes.md            # worked end-to-end scenarios (load on demand)
```

## Related

- **`chrome-css`** skill (`pi-design-skill`) — ready-made `evaluate_script` patterns for `getComputedStyle` / box model
- **`layout-check`** skill (in this repo) — coordinate-table layout verification; pair with screenshots for visual regressions
- Upstream MCP: [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)
- Upstream CLI reference: `skills/chrome-devtools-cli/SKILL.md` inside `chrome-devtools-mcp` — it always matches the installed version; lean on it, this skill goes stale
- Config: `~/.mcporter/mcporter.json` (mcporter format); the [mcporter](../mcporter/SKILL.md) skill is the overview

## License

ISC
