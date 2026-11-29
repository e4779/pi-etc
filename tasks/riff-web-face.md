---
status: pending
blocked-by: [riff-durable-agent-skeleton.md]
---

# riff — optional web face

## Objective

Optional, last in line: reach a riff conversation from a browser. The
console stays the primary interface; this card waits until the skeleton
and [the prose contour](riff-prose-contour.md) work.

## Checklist

- [ ] Choose the base: port the zero-build face of durable-homelab
      (server-rendered fragments over SSE plus htmx, `src/web.ts`, 732
      lines, written against pi-durable 1.0.0) to the current API, or
      build on p3 once it has a page and runs on the host's Node.
- [ ] Deliver what made the old face useful and no more: transcript
      stream, submit, mid-run steering, resume after a restart.

## Context (baked)

- Operator 2026-11-29: a web interface would be convenient but is not
  required; the terminal is enough.
- Upstream 2026-11-29: p2 is "a prototype. It will be gone soon"; p3, its
  successor, is "headless (no page yet)" and needs Node 26.3.1 or newer.
  Building on p2 is out, and p3 has no page to build on yet.
- Ruling 2026-11-17 stands: riff does not take upstream's web lane; a
  face here is riff's own.
