> Read this when the setup check in [../SKILL.md](../SKILL.md) is missing or refused, or when wiring a new machine: both doors, attach versus launch, platforms, verification.

# Install — the two doors

Which door, which Chrome, on which ports, behind which proxy, reached through which
command is **machine wiring**: it lives in the machine's dot-pi profile, not here. This
file is the generic fallback for a machine whose profile has none. Without a profile,
door A works wherever Chrome already runs with a debugging port; door B only where
mcporter accepts the entry.

## Door A — the official CLI

`chrome-devtools` ships in the `chrome-devtools-mcp` npm package as a second bin.

```bash
npm i chrome-devtools-mcp@latest -g
chrome-devtools --version   # 1.14.0 at the time of this skill
chrome-devtools status      # "chrome-devtools-mcp daemon is not running." — or its pid, socket, version and start args
```

`command not found` → the global npm `bin` directory is not on `PATH`.

**Daemon.** `chrome-devtools start …` runs the server as a background daemon — one per
user; every later command is a thin client of it. The daemon starts by itself on the
first tool call, so `start` / `status` / `stop` are not needed before each use. Telemetry
is on by default: start with `--usageStatistics=false --performanceCrux=false`.

### Attach versus launch

| | `start` with | Reaches |
|---|---|---|
| **Attach** | `--browserUrl=http://127.0.0.1:9222` | any running Chrome with a debugging port |
| **Attach** | `--autoConnect` | Chrome 144+, its default profile, remote debugging enabled at `chrome://inspect/#remote-debugging` |
| **Launch** | nothing | a Chrome the server starts itself |

**Attach with `--browserUrl`** — works wherever Chrome runs. Start that Chrome with a
debugging port and a non-default profile (Chrome requires one for
`--remote-debugging-port`; from then on any local process can drive it), attach the
daemon once, verify:

```bash
/path/to/chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-profile-stable
chrome-devtools start --browserUrl=http://127.0.0.1:9222 --usageStatistics=false --performanceCrux=false
chrome-devtools list_pages     # verify — shows that Chrome's real tabs
```

**Launch** — `chrome-devtools start` starts Chrome itself, headless unless
`--headless=false`, on a temporary profile: `--isolated` is on unless `--userDataDir` is
given (`chrome-devtools start --help`). It needs a platform where puppeteer provides
Chrome — see Platforms.

**Files.** The daemon has full filesystem access by default;
`--allowUnrestrictedPaths=false` at `start` restricts it. Where screenshots go:
[screenshots.md](screenshots.md).

## Door B — mcporter

The entry lives in `~/.mcporter/mcporter.json` under `mcpServers`. mcporter accepts one
of two forms:

```jsonc
// plain launch — starts its own browser on a persistent profile, ~/.cache/chrome-devtools-mcp/chrome-profile
"chrome-devtools": { "command": "npx", "args": ["-y", "chrome-devtools-mcp@latest"] }
```

```jsonc
// auto-connect — Chrome 144+, default profile, remote debugging enabled at chrome://inspect/#remote-debugging;
// accept Chrome's connection prompt
"chrome-devtools": { "command": "npx", "args": ["-y", "chrome-devtools-mcp@latest", "--autoConnect"] }
```

Since 0.13.9 one mcporter daemon per user owns a single existing Chrome, so an entry
that reaches a browser with flags — `--browserUrl`, `--userDataDir`, `--channel`,
`--executablePath`, `--ws-endpoint`, `--ws-headers` and their aliases — or hides its
launch behind an opaque wrapper is refused with `browser_owner_conflict`. Those flags
belong to door A.

After editing the config: `mcporter daemon restart`. Verify:
`mcporter call chrome-devtools.list_pages`.

## Platforms

- **Attach** (door A, `--browserUrl`) works wherever Chrome runs with a debugging port.
- **Launch**, and `--autoConnect`, need a platform where puppeteer provides or detects
  Chrome. Where it has none, both fail the same way through door A and through mcporter:
  `Cannot download a binary for the provided platform: freebsd (x64)`,
  `Could not detect required browser platform` (seen on FreeBSD). Attach
  with `--browserUrl` there.
