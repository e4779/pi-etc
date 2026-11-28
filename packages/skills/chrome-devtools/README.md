# chrome-devtools skill

Drive a real Chrome tab from a pi agent through the `chrome-devtools` MCP
server. The door is the mcporter CLI —
`mcporter call chrome-devtools.<tool> --args '{json}'` — so the agent needs
no MCP tool listing in its system prompt: `SKILL.md` teaches the calls and
workflows it actually needs, and the rest loads on demand (full schemas via
`mcporter list chrome-devtools --schema`, worked recipes from `references/`).

## What it does

- Browser automation & scraping (navigate, snapshot, click, fill forms)
- Front-end debugging (console errors, network requests, computed styles)
- UI verification after code changes (snapshot diff, screenshots)
- Performance measurement (Core Web Vitals, traces)

## Structure

```
chrome-devtools/
├── SKILL.md              # always-on: when to use + top tools + workflow
├── README.md             # this file (for humans)
└── references/
    └── recipes.md        # worked end-to-end scenarios (load on demand)
```

`SKILL.md` and `recipes.md` share one call notation — `tool_name({ ...args... })`
for a single CLI call; the legend is in `SKILL.md`.

The recipes in `references/recipes.md` are drawn from real scraping sessions
(finam.ru, MOEX, dohod.ru, ЦБ РФ, FRED — ~1300 recorded calls), not invented
examples.

## Server entry

Which Chrome, on which ports, behind which proxies is machine wiring: it lives
in the machine's dot-pi profile, not in this package. What the skill does
document is what mcporter 0.17.0 accepts in `~/.mcporter/mcporter.json`:
the plain launch (`npx -y chrome-devtools-mcp@latest`, starts its own
browser) or auto-connect (`… --autoConnect`, attaches to a running Chrome).
Entries that select a browser with flags (`--browserUrl`, `--userDataDir`,
`--channel`, …) are refused with `browser_owner_conflict` — see
Troubleshooting in `SKILL.md`.

## Related

- **`chrome-css`** skill (`pi-design-skill`) — ready-made `evaluate_script` patterns for `getComputedStyle` / box model
- **`layout-check`** skill (in this repo) — coordinate-table layout verification; pair with screenshots for visual regressions
- Upstream MCP: [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)
- Config: `~/.mcporter/mcporter.json` (mcporter format); the [mcporter](../mcporter/SKILL.md) skill is the overview

## License

ISC
