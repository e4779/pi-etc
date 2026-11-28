---
name: mcporter
description: >
  MCP servers via the mcporter CLI: config, discovery, and calls. Servers
  live in ~/.mcporter/mcporter.json; the CLI is the door — see what is
  registered with `mcporter list`, call any tool with
  `mcporter call <server>.<tool> key=value` or `--args '{json}'`. Overview
  skill — per-server details live in their own skills.
  RU: MCP-сервер не отвечает, неизвестный тул, конфиг mcporter, добавить сервер.
---

# mcporter (MCP from the shell)

The CLI is the door. Every MCP tool is one `mcporter call` away; each server
has a skill that carries its own details (table below). This file is the
overview — config, discovery, and the flags that are the same for any server.

```bash
mcporter list                                   # what's registered?
mcporter list <server> --schema                 # one server's tools + schemas
mcporter call zai-search web_search_prime --args '{"search_query":"..."}'
```

Rules of thumb:

- **Calling a tool** → `mcporter call <server>.<tool> key=value ...` or
  `--args '{json}'`. Names are exact — `mcporter list <server> --brief`
  when unsure.
- **"What servers/tools exist?"** → `mcporter list`; one schema →
  `mcporter list <server> --schema`.
- **Config changed** → `mcporter daemon restart`.
- **Server not in the config** → ad-hoc call, see "Ad-hoc without config".

## When to use the CLI

Always — there is no other door. Beyond plain calls it is also how you:

- Debug a server (`mcporter list <server> --status`)
- Manage the keep-alive **daemon** (`mcporter daemon status` shows which servers
  are active)
- Import servers from other clients (`mcporter config import cursor --copy`)
- Run an ad-hoc server from a shell script

## CLI reference

```bash
mcporter call <server>.<tool> key=value ...
mcporter call '<server>.<tool>(key: "value", num: 1)'     # function-call syntax
mcporter call <server>.<tool> --args '{"key":"value"}'    # JSON payload
mcporter list                       # configured servers
mcporter list <server> --brief      # tool names (exact!)
mcporter list <server> --schema     # full signatures
mcporter list <server> --status     # connectivity check
mcporter daemon status|start|stop|restart   # keep-alive daemon
mcporter config list|add|remove|get        # config surgery
mcporter config import cursor --copy        # steal servers from other clients
```

Flags on `call`: `--timeout <ms>`, `--output json|text|markdown|raw`,
`--save-images <dir>`, `--raw-strings`, `--no-coerce`, `--tail-log`.

Ad-hoc without config:

```bash
mcporter call --stdio "npx -y @modelcontextprotocol/server-filesystem" --tool read_file path=/tmp/data.txt
mcporter call https://api.example.com/mcp.fetch url=https://example.com
```

## Config

`~/.mcporter/mcporter.json` → `{ "mcpServers": { <name>: { command+args | baseUrl+headers, env } } }`.
Priority: `./config/mcporter.json` (project) > `~/.mcporter/mcporter.json`.
After editing: `mcporter daemon restart`.

Auth lives per-server: `env` (e.g. `GITHUB_PERSONAL_ACCESS_TOKEN`,
`Z_AI_API_KEY`) or `headers.Authorization` for HTTP servers.

## Per-server skills

The CLI is the same everywhere; each skill below carries one server's details —
tool names, argument contracts, quirks, worked flows.

| skill | servers | purpose |
|---|---|---|
| [chrome-devtools](../chrome-devtools/SKILL.md) | `chrome-devtools`, `chrome-devtools-proxy` | Drive a real Chrome tab (scrape, test, debug) |
| [zai-mcp](../zai-mcp/SKILL.md) | `zai-search`, `zai-reader`, `zai-zread`, `zai-vision` | Web search, page-to-markdown, repo knowledge, image/video analysis |
| [mcpls](../mcpls/SKILL.md) | `mcpls` (ad-hoc stdio) | Semantic code navigation via LSP |
