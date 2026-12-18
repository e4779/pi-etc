# @e4779/skills

A pack of skills for coding agents: one directory per skill with a
`SKILL.md`, plain markdown that other agents can read too. pi loads
the skills listed under `pi.skills` in `package.json`.

## Install

With the [skills](https://github.com/vercel-labs/skills) CLI, from this
repository — it discovers the skills through `skills.sh.json` at the repo
root (`paths: ["./packages/skills"]`):

```bash
npx skills add e4779/pi-etc        # per project
npx skills add e4779/pi-etc -g    # user-wide, across projects
```

With pi, an entry in the `packages` list of the agent's `settings.json`:

```json
"npm:@e4779/skills@0.2.1"
```

## Skills

- `drawio` — create, read and edit diagrams: flowcharts, architecture, ER, sequence, wireframes.
- `mindmap` — create, grow or fix drawio mindmaps from an idea, an outline or notes.
- `skill-author` — authoring and validating skills: frontmatter rules, YAML pitfalls.
- `gh-cli` — GitHub through the `gh` CLI: issues, pull requests, releases, Actions, the REST API.
- `mcpls` — semantic code navigation through the mcpls MCP→LSP bridge: definitions, references, diagnostics, rename.
- `mcporter` — MCP servers through the mcporter CLI: config, discovery, calls.
- `chrome-devtools` — drive a real Chrome tab: scraping, front-end debugging, UI checks.
- `grill` — Socratic refinement sessions that grow a visual mindmap.
- `layout-check` — CSS layout verification from element coordinates.
- `opensource-contribution` — upstream messages that maintainers read: bug reports, pull request descriptions.
- `shell-taste` — taste for shell code: POSIX idioms, a delivery ritual, a handbook of measured idioms.
- `sobesednik` — persona cards for a thinking partner: therapy, decision analysis, debate, wisdom.
- `zai-mcp` — web search, page to markdown, image and video analysis through four Z.AI MCP servers.

## Add a skill

A new skill is two things: the directory `packages/skills/<name>/` with
its `SKILL.md`, and a `"./<name>"` entry in `pi.skills`
(`packages/skills/package.json`). Validate both with `npm run lint:skills`
from the repo root: pi loads neither a directory without the entry nor an
entry without the directory.
