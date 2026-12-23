// Facade over the vendored pi-vcc compile core (see vendor/VENDOR.md).
// Contract: compile(messages, input?) — the second argument is
// CompileInput-shaped, minus `messages` (it is the first argument here).
// Deterministic: same input twice -> byte-identical output. No LLM calls.
import type { Message } from "@earendil-works/pi-ai";
import { compile as compileCore, type CompileInput } from "./core/summarize.ts";

export type { CompileInput };

export interface CompileFacadeInput {
  previousSummary?: string;
  fileOps?: CompileInput["fileOps"];
  sourceIndices?: CompileInput["sourceIndices"];
  trackCommands?: CompileInput["trackCommands"];
}

export const compile = (messages: Message[], input: CompileFacadeInput = {}): string =>
  compileCore({ messages, ...input });
