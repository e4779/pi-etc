import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../vendor/pi-vcc/compile.ts";
import { sanitize } from "../vendor/pi-vcc/core/sanitize.ts";
import { stripCapMarker } from "../vendor/pi-vcc/core/format.ts";
import type { Message } from "@earendil-works/pi-ai";

test("compile is deterministic and non-empty", () => {
  // Cast: the brief's literal omits pi-ai Message's required fields
  // (timestamp, api, provider, model, usage); the engine reads only role/content.
  const messages = [
    { role: "user", content: [{ type: "text", text: "Investigate the cache bug." }] },
    { role: "assistant", content: [{ type: "text", text: "Found it in lru.ts." }] },
  ] as unknown as Message[];
  const a = compile(messages);
  const b = compile(messages);
  assert.equal(a, b);
  assert.ok(a.length > 0);
  assert.match(a, /lru\.ts|cache/i);
});

test("sanitize strips ANSI escapes and control characters", () => {
  const dirty = "ok\u001b[31m red\u001b[0m \u0007bell\u001b[1;32m green";
  assert.equal(sanitize(dirty), "ok red bell green");
});

test("stripCapMarker removes the earlier cap marker", () => {
  assert.equal(stripCapMarker("(+3 earlier) last line"), "last line");
  assert.equal(stripCapMarker("last line (+3 more)"), "last line");
});
