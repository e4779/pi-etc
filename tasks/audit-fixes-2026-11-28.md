---
status: in-progress
---

# Audit fixes 2026-11-28

## Objective

Close the 20 findings of the 2026-11-28 audit of this repository.

## Checklist

Ticked means closed on main; unticked means something is still OPEN or sits in another lane.

- [ ] 1 leak in a public repo — tree neutralized (f1d44cd, fb446c5), machine wiring moved to dot-pi; history rewrite OPEN (owner's decision).
- [x] 2 type-check — done (404740a).
- [x] 3 shell-gate retry valve — done (966ea22).
- [x] 4 shell-gate info-level blocks — done (12e2d47, 7fe08d7).
- [ ] 5 pi-recall nested sessions — wrapper side done (8f1f465), engine enumeration OPEN (needs a change in the @e4779/pi-fabric dependency).
- [x] 6 pi-recall maxEntryChars — done (f81d8ca).
- [x] 7 pi-recall --regex — done (eca38d0).
- [x] 8 layout-check — done (824c763, 6665a20, ef1efc1).
- [x] 9 sobesednik journal — done (359c1cc, b7dccc9).
- [x] 10 README / AGENTS.md / TODO.md / docs / package READMEs — done: root README and AGENTS.md rewritten, TODO.md and docs/ deleted (5c6e3dd, a86f324), READMEs for pi-recall and skills (89c0e8a).
- [ ] 11 skills speaking the retired fabric contour — done for mcporter, chrome-devtools, gh-cli, mindmap, grill (aa7eba9, fff9206, f48a772, 7d23a15 is wrong, use 7d23d15; ae6cb5c), zai-mcp residue in another lane.
- [x] 12 skill texts naming flags and values that do not exist — done (54e8536, 1de0005, d336b69, 2944eec, aca6ba3, 13ab13a).
- [ ] 13 pi-recall silently smaller corpus with exit 0 — done (eca38d0, efd3e5d), `sessions` consistency in another lane.
- [ ] 14 pi-recall speed — OPEN (dependency side: every call re-reads and re-hashes the store).
- [x] 15 gates that do not gate — done: the skills validator skips an unmatched glob and is pinned (43ed290), the data gates look at packages/skills (0ce5bc5), gate.sh runs typecheck and tests (68a9096), publish.yml checks before packing (c6cbaed).
- [x] 16 whoami profiles — done (56645c7, cd2d30a).
- [x] 17 co-author — done (6fa5ea8, 3aa4d13, a042178).
- [ ] 18 shell-taste handbook without exemplar code — OPEN (the generator lives in a private repo; needs the owner's go there).
- [x] 19 fixed scratch names shared by concurrent sessions — done (c56fa5f is wrong, use c56fa5c; 13ab13a).
- [x] 20 dead code — pi-recall done (e55ba2a), pi-session / root dependencies / cards done (8f3241e, 9b4bffc, 823d74d and this card).
