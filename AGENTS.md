# pi-etc — agent guide

A private npm-workspaces root with seven public packages. The catalog and the
installation live in `README.md`; this file says where what lives and how to
check it.

## Extensions

Six packages, each with its own instructions next to the code — read them
before editing:

- `packages/whoami/` — model identity in the system prompt. Model profiles
  are behavioral strengths, not characteristics: `packages/whoami/README.md`.
- `packages/co-author/` — the `Co-authored-by:` trailer; the format of the
  identity map: `packages/co-author/README.md`.
- `packages/shell-gate/` — the valve for bash commands; layers, codes,
  switches: `packages/shell-gate/README.md`.
- `packages/pi-recall/` — memory between sessions: CLI, extension and skill;
  how to use it: `packages/pi-recall/README.md`.
- `packages/context-control/` — the model sees its own context usage and
  prunes on demand: `packages/context-control/README.md`.
- `packages/pi-roam-memory-door/` — a Pi Roam plugin (not a pi-agent
  extension): continuity push + topic-pointer pull + kb tools over a shared
  OKF git store; surfaces, budgets, gating and the vendored core:
  `packages/pi-roam-memory-door/README.md`.

## Apps

- `apps/riff/` — a console agent on pi-durable for a local llama.cpp.
  Private, not published; instructions next to the code:
  `apps/riff/README.md`.

## Skills

A skill is a `packages/skills/<name>/` directory with a `SKILL.md`. A new
skill is two things: the directory and a `"./<name>"` line in `pi.skills` of
`packages/skills/package.json`. Without the manifest entry pi does not load
the skill.

## Development

```bash
npm install          # dependencies + pre-commit hook
npm run lint:skills  # frontmatter of every SKILL.md + skill data
npm run typecheck
npm test
npm run gate         # gate over staged files, as in pre-commit
```

Needs node, npm and bun; the third hook step needs tsk (without it the step
is skipped with a warning).

## Pre-commit gate

The hook is installed by `tools/install-hooks.mjs` (run from `postinstall`).
Three steps in a row, any failure blocks the commit:

1. `npm run lint:skills`.
2. `npm run gate` — `tools/gate.sh` over the staged files: `bash -n` for
   `.sh`; `node --check` for the JS files tsc never reads; typecheck if any
   staged `.ts` or `.mjs` lives under `packages/` or `apps/`; tests if
   `packages/pi-recall`, `packages/co-author`, `apps/riff` or any
   `*.test.ts` is touched.
3. `tsk check .`.

The hook checks the working tree, not the index.

## Tasks — `tasks/`

Cards are kept with the tsk tool; the file path is the card's identifier.

- Statuses: `pending` | `in-progress` | `done` | `cancelled`. The status is
  the only lifecycle.
- Cards are never deleted, renamed or archived. A decision is free text in
  the body.
- Took a task — set `in-progress`; closed it — `done` with the decision
  text.
- Before reporting ready — `tsk check .` from the repository root.

## Public repository

The repository is public: files and commit messages never carry machine
names, profile paths, addresses, proxies or the working identity. All of
that lives in the private dot-pi profile.

Commits: Conventional Commits, English subject up to 72 characters, the
"why" in the body.

## Publishing

A push to `main` runs `.github/workflows/publish.yml`: typecheck, tests,
then publishing through OIDC trusted publishing. A package reaches npm only
if its version is not there yet: a release is a raised `version` in the
package's `package.json`.
