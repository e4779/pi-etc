// Drives the real before_agent_start handler with fake pi and model objects.
import { describe, expect, test } from "bun:test";
import whoami from "./index.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<{ systemPrompt?: string } | undefined>;

const run = async (
  model: { id: string; provider?: string; name?: string },
  systemPrompt = "BASE PROMPT",
): Promise<{ systemPrompt?: string } | undefined> => {
  const handlers = new Map<string, Handler>();
  (whoami as (pi: unknown) => void)({
    on(event: string, handler: Handler) {
      handlers.set(event, handler);
      return () => undefined;
    },
  });
  return handlers.get("before_agent_start")!({ type: "before_agent_start", systemPrompt }, { model });
};

// The identity section the extension appends: from its marker to the last of its bullet lines.
const section = (prompt: string | undefined): string =>
  (prompt ?? "").slice(prompt?.indexOf("- You are powered by the model") ?? 0);

describe("whoami identity section", () => {
  test("the registry display name wins over the profile name", async () => {
    const { systemPrompt } = (await run({ id: "deepseek-v4-pro", provider: "p", name: "DeepSeek V4 Pro" })) ?? {};
    expect(section(systemPrompt)).toContain("(DeepSeek V4 Pro)");
    expect(section(systemPrompt)).not.toContain("(DeepSeek V4)");
  });

  test("a model without a profile gets its identity only — no strengths", async () => {
    const { systemPrompt } = (await run({ id: "GigaChat/GigaChat-unknown-9", name: "GigaChat Unknown" })) ?? {};
    expect(section(systemPrompt)).toContain("(GigaChat Unknown)");
    expect(section(systemPrompt)).not.toContain("Your strengths");
  });

  test("no catch-all tells an unknown model it has no native reasoning", async () => {
    for (const id of ["ai-sage/GigaChat-4-708B-A41", "gigachat-ultra", "some-other-vendor/gigachat"]) {
      const { systemPrompt } = (await run({ id, name: "Whatever" })) ?? {};
      expect(section(systemPrompt)).not.toContain("no native reasoning");
    }
  });

  test("strengths are behavior, not specifications", async () => {
    for (const id of ["glm-5.3-flash", "glm-5.3", "glm-4.6v-flash", "glm-4.5-flash", "glm-4.7", "deepseek-v4-flash", "ai-sage/GigaChat3.5-432B-A28B"]) {
      const { systemPrompt } = (await run({ id })) ?? {};
      const text = section(systemPrompt);
      expect(text).toContain("Your strengths");
      // The strengths line only: the id line may legitimately carry a size in its name.
      const strengths = text.split("\n").find((line) => line.startsWith("- Your strengths")) ?? "";
      expect(strengths).not.toMatch(/\d+\s*B\b|quantized|free tier|context window|tokens/i);
    }
  });

  test("idempotent: a prompt that already carries the section is left alone", async () => {
    const first = await run({ id: "glm-5.3", provider: "zai", name: "GLM-5.3" });
    expect(first?.systemPrompt).toContain("zai/glm-5.3");
    expect(await run({ id: "glm-5.3", provider: "zai", name: "GLM-5.3" }, first?.systemPrompt)).toBeUndefined();
  });

  test("a model switch replaces the stale section instead of adding a second one", async () => {
    const first = (await run({ id: "glm-5.3", name: "GLM-5.3" }))?.systemPrompt;
    const second = (await run({ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" }, first))?.systemPrompt ?? "";
    expect(second.match(/- You are powered by the model/g)).toHaveLength(1);
    expect(second).toContain("deepseek-v4-pro");
    expect(second).not.toContain("glm-5.3");
  });
});
