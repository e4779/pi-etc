# pi-etc

The private root of an npm workspace with seven public packages for the
[pi coding agent](https://buildwithpi.ai). The root itself is not published.

## Packages

| Package | What it is |
|---|---|
| [`@e4779/skills`](packages/skills/README.md) | A skill pack: plain markdown with a pi manifest |
| [`@e4779/shell-gate`](packages/shell-gate/README.md) | Extension: checks bash commands (parse + ShellCheck) before they run |
| [`@e4779/whoami`](packages/whoami/README.md) | Extension: the model's name and its strengths into the system prompt |
| [`@e4779/co-author`](packages/co-author/README.md) | Extension: a `Co-authored-by:` trailer for `git commit` |
| [`@e4779/pi-recall`](packages/pi-recall/README.md) | Cross-session memory: search over transcripts, the `pi-recall` CLI |
| [`@e4779/pi-context-control`](packages/context-control/README.md) | Extension: the model sees its own context usage and prunes on demand |
| [`@e4779/pi-roam-memory-door`](packages/pi-roam-memory-door/README.md) | Pi Roam plugin: continuity push, topic-pointer pull and kb tools over a shared OKF store |

Current versions live in `packages/<name>/package.json` or in the output of
`npm view @e4779/<name> version`.

## Installing on a machine

Entries in the `packages` list of the pi agent's `settings.json`, with exact
versions:

```json
{
  "packages": ["npm:@e4779/skills@0.2.1", "npm:@e4779/whoami@0.2.0"]
}
```

Each machine installs only what it needs.

## Development

```bash
npm install          # dependencies + pre-commit hook (postinstall)
npm run lint:skills  # frontmatter of every SKILL.md + skill data
npm run typecheck    # tsc: extension packages, the pi-recall project and riff
npm test             # bun test: all *.test.ts from the root
npm run gate         # gate over staged files — the same one as in pre-commit
```

Needs node, npm and bun. The pre-commit hook runs `lint:skills`, `gate` and
`tsk check .`; the working rules live in `AGENTS.md`.

## Structure

```
packages/                  six packages, one directory per package
  skills/<name>/           a skill: SKILL.md (+ references/, scripts/)
apps/riff/                 console agent on pi-durable for a local llama.cpp;
                           private, not published: apps/riff/README.md
tasks/                     task cards (tsk)
tools/                     gate.sh, install-hooks.mjs
scripts/                   lint-skills-data.sh
.github/workflows/         publish.yml
```

## Publishing

A push to `main` runs `publish.yml`: typecheck, tests, then publishing
through OIDC trusted publishing — no tokens in the repository. A package
reaches npm only if its version is not there yet: a release is a raised
`version` in the package's `package.json`.

## Boundary

Machine wiring — machine names, profile paths, addresses, proxies — lives in
the private dot-pi profile, not here.
