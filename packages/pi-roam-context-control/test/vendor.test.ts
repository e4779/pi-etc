import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../vendor/pi-vcc/compile.ts";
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