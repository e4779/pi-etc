> **Call notation.** `server.tool({ ...args... })` below is one
> `mcporter call <server>.<tool> --args '<args as JSON>'` (legend: `../SKILL.md`,
> "How to read the examples and recipes").

# Z.AI MCP — Recipes

> **Read on demand.** Worked scenarios in call notation (`server.tool({ ...args... })`).
> Tools are in `tools.md`; the core workflow (search → reader) is in `../SKILL.md`.

**Drawn from real sessions**: the research loop is the heaviest pattern
(~830 of ~900 recorded calls are search + reader). Vision and zread are rarer
(~6% and ~1%) but high-value when you need them.

## Conventions

- Park large outputs under a private directory (`d=$(mktemp -d)`, never a
  shared `/tmp` name — see "How to call" in `../SKILL.md`) and read what you
  need — keeps raw bytes out of context. Every path written `"$d/…"` below
  lives in that directory; when the block does not produce the file itself
  (a pasted screenshot, a chart from a paper), park it there first.
- Tool names are **EXACT** (`web_search_prime` vs `webReader`). When unsure,
  `mcporter list <server> --schema`.
- `image_source` / `video_source` accepts a URL **or** a local path.

---

## Recipe 1 — Research loop (the main event)

> *Pattern behind research-llm-wiki (114 reader calls), invest-research
> (finam / MOEX / dohod), 9P_Ecosystem, etc.*

Goal: research a topic and produce a synthesis (wiki page, report, summary).

```ts
// 1. SEARCH — cast a wide net
zai-search.web_search_prime({
  search_query: "GLM-4.6V vision benchmarks 2026",
  content_size: "high",
});
// inspect the hits (title, link, content snippet per result)
// pick 2–4 promising URLs

// 2. READ — each URL → markdown, parked on disk: the call's stdout is the file
//    (`> "$d/src-article-1.md.json"`); independent URLs fan out in the shell
zai-reader.webReader({ url: "https://example.com/article-1" });
zai-reader.webReader({ url: "https://example.com/article-2",
  with_links_summary: true });

// 3. SYNTHESIZE — read the saved files, cross-reference, write
```

**Why park on disk:** a single `webReader` call can return tens of KB. Sending
it to a file under `$d` and reading that (with offset/limit) keeps your context
lean; you can also `rg` the saved files for specific facts.

**When to narrow:** add `search_recency_filter: "oneMonth"` for news, or
`search_domain_filter: "site:arxiv.org"` for papers.

---

## Recipe 2 — GitHub repo dive (without cloning)

> *When the repo is huge, or you only need to understand one corner.*

`zai-zread` indexes `owner/repo` on demand and answers structurally.

```ts
// 1. orient — what's at the root?
zai-zread.get_repo_structure({ repo_name: "9fans/go" })

// 2. find — semantic search for the concept
zai-zread.search_doc({
  repo_name: "9fans/go",
  query: "9p protocol attach handshake",
  language: "en",
})

// 3. confirm — read the exact file
zai-zread.read_file({
  repo_name: "9fans/go",
  file_path: "9p/9p.go",
})
```

**When to prefer this over `git clone` + `rg`:**
- the repo is very large and you need one answer
- you want semantic ("how does auth work") not literal ("fn attach") search
- quick orientation on an unfamiliar codebase

**When to just clone:** you'll read many files, or need full local tooling
(lsp, type-check, run tests).

---

## Recipe 3 — OCR an error screenshot

> *User pastes a screenshot of a crash / log / stack trace.*

```ts
zai-vision.extract_text_from_screenshot({
  image_source: "$d/error.png",
  prompt: "Transcribe the full stack trace verbatim, preserving indentation.",
  programming_language: "rust",
})
```

Then read the transcription into your reasoning. If it's a build/runtime error,
`diagnose_error_screenshot` adds a diagnosis on top of OCR:

```ts
zai-vision.diagnose_error_screenshot({
  image_source: "$d/error.png",
  prompt: "What's the root cause and the fix?",
  context: "cargo build on nightly, feature gate async closure",
})
```

---

## Recipe 4 — Analyze a chart or technical diagram

> *Chart from a PDF / paper, or an architecture diagram you can't parse by eye.*

```ts
// data chart — read values and trend
zai-vision.analyze_data_visualization({
  image_source: "$d/chart.png",
  prompt: "Read the y-axis values at each labeled x. State the trend.",
  analysis_focus: "values",
})

// architecture / flow / schema
zai-vision.understand_technical_diagram({
  image_source: "$d/arch.png",
  prompt: "Trace the request path from client to database, naming each hop.",
  diagram_type: "architecture",
})
```

---

## Recipe 5 — UI diff (expected vs actual)

> *Visual regression check — compare a reference screenshot to current state.*

```ts
zai-vision.ui_diff_check({
  expected_image_source: "$d/expected.png",
  actual_image_source: "$d/actual.png",
  prompt: "List every visual difference: spacing, color, text, position. Ignore anti-aliasing.",
})
```

Pairs well with the `layout-check` skill (coordinate-table layout verification)
for pixel-precise assertions.

---

## Recipe 6 — Long-video analysis

> *Demo videos, conference talks — too long to watch, need a summary.*

```ts
zai-vision.analyze_video({
  video_source: "https://example.com/demo.mp4",
  prompt: "Summarize the demo as a numbered step list. Note any UI shown and any numbers mentioned.",
})
```

Prefer a **URL** for large videos (passing a big local file over STDIO is slow).
The first call may take a few seconds (cold start + processing).

---

## Recipe 7 — Screenshot → HTML/CSS artifact

> *Recreate a UI from a screenshot.*

```ts
// get code directly
zai-vision.ui_to_artifact({
  image_source: "$d/target-ui.png",
  output_type: "code",
  prompt: "Self-contained HTML+CSS; match the layout, spacing and colors exactly. No external assets.",
})

// or get a spec to implement yourself
zai-vision.ui_to_artifact({
  image_source: "$d/target-ui.png",
  output_type: "spec",
  prompt: "A component spec: layout grid, typography scale, color tokens, states.",
})
```

`output_type` options: `code` (ready-to-paste), `prompt` (a prompt for another
model), `spec` (implementation spec), `description` (prose description).

---

## Recipe 8 — Render verification loop (chrome-devtools → zai-vision)

> *You rendered an HTML page / dashboard / chart and want to verify it looks
> right — without eyeballing the pixels yourself (or when your model can't
> see images). The two skills compose: chrome-devtools captures, zai-vision
> judges.*

This catches bugs that code review misses. The code *looked* correct — but a
JS charting library defaulted to a `category` axis where a numeric/`linear` one
was needed, so the axis labels showed the array indices (`0–9`) instead of the
real data range, and an annotation plugin silently never fired. The screenshot
+ vision analysis proved it was broken.

Whatever your stack — static HTML, a dev server, a built report, a generated
PDF opened in a browser — the loop is the same: **rebuild → screenshot the
live page → ask vision to check it against a structured checklist.**

```ts
// 1. rebuild the artifact through WHATEVER pipeline it uses
//    (make, cargo, npm run build, a doc generator, a CI step…)
// <your build command>

// 2. load the page in chrome, FRESH each iteration.
//    Append a cache-buster query param (?v=2, ?cb=3, ...) so chrome never
//    serves a stale render of the old template from its HTTP cache.
//    Call notation of the chrome-devtools skill: one call per line, on the machine's door.
new_page({
  url: "http://localhost:8000/path/to/page.html?v=2" });
// pageId — from list_pages / new_page (written bare below, for pageId: pageId)

// 3. scroll the target region into view, then screenshot TO A FILE.
//    (inline base64 bloats context; a file path stays cheap and reusable
//    across iterations and comparisons.) "$d" is this block's private
//    directory (`d=$(mktemp -d)`), never a shared /tmp name.
evaluate_script({ pageId,
  function: '() => { const el = document.querySelector("#target");
    el.scrollIntoView({ block: "center" }); return { ok: true }; }' });
take_screenshot({ pageId, filePath: "$d/shot.png" })

// 4. analyze with a STRUCTURED prompt — numbered yes/no beats vague prose.
//    Pick the prompt to match what you changed; pick the tool to match what
//    the artifact IS (see the table below).
zai-vision.analyze_data_visualization({
  image_source: "$d/shot.png",
  prompt: "Answer each yes/no: 1) <expected visual fact>? 2) <label/axis/legend present and correct>? 3) <colors as intended>? 4) Anything clipped, overlapping, or missing? Final verdict: OK or list the concrete problems.",
})
```

Tool choice by what you're verifying:

| Artifact | vision tool |
|---|---|
| Chart / plot / data table | `analyze_data_visualization` |
| General layout, spacing, typography | `analyze_image` |
| Regression vs a known-good reference | `ui_diff_check` (pass both images) |
| Text content / labels / numbers | `extract_text_from_screenshot` |

**The prompt is the lever.** A vague prompt ("does this look ok?") gets a vague
yes. A structured prompt with numbered, checkable assertions gets a reliable
per-item verdict and surfaces the one thing that's wrong. Write the checklist
you'd hand a human QA: "is the axis linear 0–100?", "is the legend on the
right?", "is the warning badge amber, not red?".

**Cold start:** a cold `zai-vision` call may time out (STDIO server spinning
up). Retry once. The server is cold on the first call after
`mcporter daemon restart` when its entry is `keep-alive`, and on every call
otherwise.

Iterate: fix → rebuild → `?v=3` → screenshot → analyze, until the verdict is
OK. Two to four rounds is typical for a non-trivial artifact.

---

## See also

- `../SKILL.md` — top tools and the research loop
- `tools.md` — every tool, every param
- the `chrome-devtools` skill — capture half of this loop
