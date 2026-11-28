---
status: pending
---

# shell-taste handbook: show the exemplars, or stop promising them

## Objective

The handbook of the shell-taste skill keeps its promises on every
machine: a record that says "canon exemplar" shows the exemplar, or the
handbook stops offering what it cannot show.

## Origin

Finding 18 of the audit of 2026-11-28
([audit-fixes-2026-11-28.md](audit-fixes-2026-11-28.md)). The handbook is
generated in the private shell-atlas repository (`bin/handbook`,
`mk handbook`) from a canon corpus and a wild corpus of about 900
repositories. Its 448 `body:` and `query:` lines are coordinates into
data that exists only where that repository is checked out, while the
skill's description and section 5 promise canon exemplars and copy-paste
queries. The audit removed one machine path from the skill and corrected
the generated index by hand (59d45f8), so the next regeneration brings
the path back.

## Decision for the owner, in shell-atlas

One of the two, then done in the generator:

- inline the rank-1 exemplar body (6–13 lines per canon family) into
  each record, and keep the promises; or
- emit no `body:` and `query:` lines, and drop "canon exemplars",
  "exemplar body" and "copy-paste queries" from the skill.

## Checklist

- [ ] shell-atlas: the generator follows the decision and prints no
      machine path in what it emits.
- [ ] Here: the handbook is regenerated from that generator, and nothing
      is left to correct by hand.
- [ ] Here: the skill's text and description say what the handbook shows;
      `npm run lint:skills` passes under an empty `$HOME`.

## Acceptance Criteria

- No line of the handbook points at a path outside this repository.
- On a machine without shell-atlas, every promise in the skill's
  description is kept by the files it ships.
