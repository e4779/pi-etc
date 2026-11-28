---
name: zai-mcp
description: >
  Web search, page-to-markdown, and image/video analysis via four Z.AI MCP
  servers (search / reader / zread / vision), called through the mcporter CLI.
  Use whenever the task needs ANY external or time-sensitive information:
  current docs or API references, library versions and release notes, recent
  events, error messages from the wild, package/framework comparisons — do not
  answer these from training data and do not raw-fetch pages when the reader
  exists. Also: fetch a page as markdown, research a topic, read a GitHub repo
  semantically, OCR a screenshot, analyze an image or video, compare UI
  screenshots. Load this skill BEFORE the first zai call — arg names are not
  guessable (web_search_prime takes `search_query`, not `query` or `num`) and
  search results arrive double-encoded. RU: поищи в интернете,
  погугли, найди актуальную информацию, проверь версию/релиз/документацию,
  разбери ошибку, открой страницу как markdown, проанализуй скриншот или видео.
---

# Z.AI MCP (zai-search / zai-reader / zai-zread / zai-vision)

Four MCP servers, called through the **mcporter CLI** — the only door. Search +
reader cover the bulk of real use (46% + 41% across ~2600 recorded calls);
`zai-zread` and `zai-vision` load on demand from `references/`.

## Prerequisites

- Servers present in `~/.mcporter/mcporter.json`: `zai-search`, `zai-reader`,
  `zai-zread` (HTTP) and `zai-vision` (STDIO, needs `Z_AI_API_KEY` in the
  server `env`). Check live: `mcporter list`.
- **No Chrome.** mcporter 0.17.0 keeps a `keep-alive` server
  (`"lifecycle": "keep-alive"` in its entry) connected across calls — its
  daemon holds it until `mcporter daemon restart` or its `idleTimeoutMs`
  passes — and connects any other server afresh on every call.

## How to call

Park output in a private directory, never under a shared name — `/tmp/hits.json`
is one file for every session on the machine, so two concurrent sessions
overwrite each other's sources. pi runs each shell block in a fresh shell, so
the block that parks files makes its own directory first and prints it last:

```sh
d=$(mktemp -d)

# search — arg names are part of the contract:
mcporter call zai-search web_search_prime \
  --args '{"search_query":"GLM-4.6 release notes","content_size":"high"}' \
  > "$d/search.json"

# reader — page to markdown:
mcporter call zai-reader webReader \
  --args '{"url":"https://example.com/post"}' > "$d/page.json"

echo "$d"    # a later shell block reaches these files only through this path
```

Park on disk, slice on demand — the shell IS the context discipline. Slice in
the same block (`$d` still set), or in a later one with the printed path:

```sh
jq -RR 'fromjson | fromjson' "$d/search.json" |
  jq -r '.[] | "• \(.title)\n  \(.link | .[:100])\n  \(.content[:180])"' | head
```

Batch independent calls as a shell fan-out (one round trip of attention):

```sh
d=$(mktemp -d)
( mcporter call zai-reader webReader --args '{"url":"https://first.example"}' > "$d/a.json" ) &
( mcporter call zai-reader webReader --args '{"url":"https://second.example"}' > "$d/b.json" ) &
wait
```

⚠️ **Double-encoding quirk** (server-side, hits every transport; seen
2026-09-08): the search envelope arrives as a JSON string wrapping a JSON
array — decode twice (`fromjson | fromjson` in jq). A *string* where you expect
an array is this quirk. A silent empty `[]` (5 bytes, exit 0) right after a
burst of calls is not: that is the rate limit — the same query returns its hits
a few seconds later. Sleep and retry the same call, and never conclude "no
results" from it (see Troubleshooting).

Computed refs and raw hyphenated server names:

```sh
mcporter call zai-zread get_repo_structure --args '{"repo_name":"9fans/go"}'
mcporter call zai-zread read_file --args '{"repo_name":"9fans/go","file_path":"README.md"}'
```

## How to read the examples and recipes

The examples in `references/` are written in call notation —
`server.tool({ ...args... })`, as if the tool were a function. Each call is one
CLI command,

```sh
mcporter call <server>.<tool> --args '<args as JSON>'
```

so `zai-search.web_search_prime({ search_query: "…" })` is
`mcporter call zai-search.web_search_prime --args '{"search_query":"…"}'`.
Arguments are JSON: a double quote inside a string value is written `\"`.

## When to use

- "Search the web for …", "find sources on …", "what's new on …" → `zai-search`
- "Fetch / read this URL", "turn this page into markdown" → `zai-reader`
- Research loop: search → read → synthesize (the bread-and-butter workflow)

## Top tools

### `zai-search.web_search_prime` — web search (41% of calls)
Returns `[{title, link, content, refer}, ...]`. Optional: `content_size`
(low|medium|high), `search_recency_filter` (oneDay|oneWeek|oneMonth|oneYear|noLimit),
`search_domain_filter` (e.g. `site:github.com`), `location`.

### `zai-reader.webReader` — page → markdown (46%, the single most-used tool)
Optional: `return_format` (markdown|html|text), `retain_images`, `no_gfm`,
`keep_img_data_url`, `with_images_summary`, `with_links_summary`, `no_cache`,
`timeout`.

### The research loop (search → read → park → synthesize)
```sh
d=$(mktemp -d)
mcporter call zai-search web_search_prime \
  --args '{"search_query":"…","content_size":"high"}' > "$d/hits.json"
jq -RR 'fromjson | fromjson' "$d/hits.json" | jq -r '.[].link' | head -2 > "$d/links"
[ -s "$d/links" ] || { echo "search gave no links — rate limit or no hits, see Troubleshooting"; exit 1; }
( mcporter call zai-reader webReader --args "{\"url\":\"$(sed -n 1p "$d/links")\"}" > "$d/source-1.md.json" ) &
( mcporter call zai-reader webReader --args "{\"url\":\"$(sed -n 2p "$d/links")\"}" > "$d/source-2.md.json" ) &
wait
echo "$d"
```
Parking on disk keeps the raw bytes out of context — the pattern behind the
heaviest real sessions (research-llm-wiki: 114 reader calls; invest-research:
finam/MOEX/dohod). The `[ -s ]` line is what stops a rate-limited search (a
bare `[]`) from fanning out two reader calls with an empty `url`.

## ⚠️ Tool names are EXACT — the #1 agent error

Agents routinely invent plausible names that **do not exist** — this accounted
for 19 logged failures. When unsure, check the live schema:
`mcporter list <server> --schema`.

| ❌ Doesn't exist | ✅ Correct |
|---|---|
| `zai-search.search` | `zai-search.web_search_prime` |
| `zai-search.zai_search` | `zai-search.web_search_prime` |
| `zai-search.web_reader_prime` | `zai-search.web_search_prime` |
| `zai-reader.read_url` | `zai-reader.webReader` |
| `zai-reader.zai_read` | `zai-reader.webReader` |
| `zai-reader.get_markdown` | `zai-reader.webReader` |

The trap is the inconsistency: search is `web_search_prime` (snake_case) but
reader is `webReader` (camelCase). Memorize both, or always check first. Server
names keep their hyphen — `zai_search` is not a configured server.

## When you need more

- **Live schemas** → `mcporter list <server> --schema --all-parameters` —
  always current; this file documents only what a schema cannot tell (quirks,
  traps)

### Reference loading (on demand)

- **Full tool inventory** (all 13 tools + full signatures: 3 `zai-zread` repo
  tools, 8 `zai-vision` image/video tools, every optional param) → read
  `references/tools.md` in this skill's directory
- **Worked scenarios** (GitHub repo dive, OCR an error screenshot, chart
  analysis, UI diff, long-video summary, screenshot → HTML/CSS) → read
  `references/recipes.md`

Load these only when the task needs them — that's the whole point.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Unknown MCP server 'X'` | the selector's server (`zai-search` in `zai-search.web_search_prime`) must be a name from `~/.mcporter/mcporter.json`, hyphen included — `zai_search` is unknown; a server that is really missing has to be added there, `mcporter list` to verify |
| `401` / auth error | `Z_AI_API_KEY` (vision env) or `Authorization` header (http servers) wrong in mcporter.json |
| `429` / quota | rate/quota limit — wait and retry, or lower `content_size` |
| search output is a string where an array is expected | not broken: double-encoded JSON — parse twice (see quirk above) |
| search returns `MCP error -429 … Rate limit reached` or a bare `[]` right after a burst of calls | rate limit, not "no results" — sleep a few seconds and retry the same call. Check the exit status *and* the payload: the `MCP error` form fails, the `[]` form exits 0 with 5 bytes |
| `Tool X not found` | name is exact — see the anti-pattern table; `mcporter list <server> --schema` shows the live tools, references/tools.md the signatures |
| `repo not found` on zread | `repo_name` is not a github.com `owner/repo` — other forges are not indexed |
| Empty / truncated reader output | retry with `no_cache: true`, or raise `timeout`; some sites block bots |
| `vision` tool times out / errors | STDIO cold start — retry once; large videos need a URL, not a local path |
