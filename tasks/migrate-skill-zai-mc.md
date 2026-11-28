---
status: cancelled
---

# Migrate skill: zai-mc → packages/skills

Verdict: moves to `@e4779/skills` as-is. RU-provider docs; publish (public knowledge, no secrets post-sanitize).

- [ ] `git mv skills/{name} packages/skills/{name}` + skills-package manifest covers it
- [ ] Relative links (../mindmap etc.) stay green
- [ ] Gate green

## Resolution (2026-11-28)

No skill named zai-mc ever existed in any commit: the card was a typo for
zai-mcp, which migrated and closed (migrate-skill-zai-mcp.md). Nothing to migrate.
