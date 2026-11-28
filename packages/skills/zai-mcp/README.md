# zai-mcp skill

Web search, page-to-markdown, semantic GitHub-repo reads, and image/video
analysis — four Z.AI MCP servers called through the **mcporter CLI**
(`mcporter call zai-search.web_search_prime --args '{…}'` etc.), without the
~8k-token schema dump that MCP tool listings load into context every turn.

The servers live in `~/.mcporter/mcporter.json`; the CLI is the only door —
every call is one `mcporter call` (a process spawn per call, results on
stdout, which is why the skill parks them on disk).

## Prerequisites

- Servers in `~/.mcporter/mcporter.json`: `zai-search`, `zai-reader`,
  `zai-zread` (HTTP), `zai-vision` (STDIO)
- **`Z_AI_API_KEY`** in `zai-vision`'s `env`; `Authorization` header on the
  HTTP servers

Verify from any shell:

```sh
mcporter list
```

## What it does

- **Search** the web and **fetch pages as markdown** (the research loop)
- **Read a GitHub repo semantically** without cloning (`zai-zread`)
- **OCR screenshots**, analyze charts/diagrams, compare UI screenshots, and
  summarize videos (`zai-vision`, GLM-4.6V)

All through the `mcporter call` CLI — search + reader are stateless HTTP
servers, `zai-vision` is STDIO; no Chrome involved.

## Structure

```
zai-mcp/
├── SKILL.md              # always-on: when to use + top tools + workflow (~1.5k tokens)
├── README.md             # this file (for humans)
└── references/
    ├── tools.md          # all 13 tools with full signatures (load on demand)
    └── recipes.md        # worked scenarios (load on demand)
```

## Token economics

| Approach | Tokens in system prompt (every turn) |
|---|---|
| Full MCP tool listings (4 zai servers) | ~8 000 |
| This skill (SKILL.md only) | ~1 500 |
| This skill + `references/tools.md` | ~3 500 (one-shot) |

## Related

- **`chrome-devtools`** skill — live JS pages that need clicks / login / network inspection
- Upstream: Z.AI MCP servers (`zai-search`, `zai-reader`, `zai-zread`, `zai-vision`)
- MCP runtime config: `~/.mcporter/mcporter.json` (mcporter format); the [mcporter](../mcporter/SKILL.md) skill is the overview

## License

ISC
