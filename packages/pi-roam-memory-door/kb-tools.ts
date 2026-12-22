// The kb tools (B6): pi-roam defineTool wrappers over the pure handlers in kb-protocol.ts. All four are
// direct (offered to the model, never behind code mode) and `scope: "main"` — the harness refuses
// them in a subagent's conversation whoever calls it (B1's gate verdict is the request-side
// mechanism; this is the tool-side one). Names keep underscores: a dash is not an identifier a
// code-mode script can call as it is, and the harness refuses such a tool outright. Unnamespaced
// on purpose: a direct tool on an extension is checked under free naming (only the identifier
// fixed point), so `kb_save` installs as it is — no `<extension-id>__` prefix needed.
import { arr, checkValue, described, obj, opt, str, type Static } from "@earendil-works/pi-roam/v1";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { kbHandlers, type KbHandlers, type KbResult } from "./kb-protocol.ts";

/** One handler set per store root: the BundleStore's write queue serializes the worker's kb
 *  writes, so the tools share it instead of building a store per call. */
const handlerCache = new Map<string, KbHandlers>();
function handlersFor(root: string): KbHandlers {
	let h = handlerCache.get(root);
	if (h === undefined) {
		h = kbHandlers(root);
		handlerCache.set(root, h);
	}
	return h;
}

const SaveArgs = obj({
	slug: opt(described(str({ min: 1, max: 64 }), "Existing topic slug to revise; omit to create from the title.")),
	title: described(str({ min: 1, max: 200 }), "Human-readable topic name."),
	body: described(
		str({ min: 1, max: 100_000 }),
		"The current best conclusion, self-contained markdown prose. Re-saving a slug replaces it.",
	),
	tags: opt(
		arr(described(str({ min: 1, max: 40 }), "Cross-cutting tag (project, domain, component); lowercased on save.")),
	),
});
const ObserveArgs = obj({
	text: described(str({ min: 1, max: 10_000 }), "The observation, one atomic statement."),
});
const SearchArgs = obj({
	query: described(str({ min: 1, max: 2_000 }), "What to recall from topic memory."),
});
const OpenArgs = obj({
	slug: described(str({ min: 1, max: 64 }), "Topic slug (from a pointer or a kb_search hit)."),
});

/** A handler result as a tool execution result: the text the model reads, error or not. */
function run(result: KbResult): { readonly output: KbResult["output"]; readonly isError: boolean } {
	return { output: result.output, isError: result.error !== undefined };
}

/**
 * The door's four kb tools over the store at `root()` — resolved per call, not captured, so a
 * fixture's PI_TOPICS_HOME is honored by every call (the same laziness as worker.ts's storeRoot).
 */
export function kbTools(root: () => string) {
	return [
		defineTool({
			name: "kb_save",
			direct: true,
			callers: ["model"],
			scope: "main",
			description:
				"Create or update one topic in the long-term memory (a shared OKF git store). Use when a durable " +
				"conclusion crystallizes: the topic name and the current best conclusion, self-contained prose. " +
				"Pass `slug` to revise an existing topic; omit it to create a new one from the title. The write is " +
				"committed to the store's git history.",
			parameters: SaveArgs,
			// Check before Durable's coercion: a scalar such as null must not become the whole body.
			prepareArguments(args) {
				if (checkValue(SaveArgs, args) !== undefined)
					throw new Error("Pass { title, body } (and optionally { slug, tags }).");
				return args as Static<typeof SaveArgs>;
			},
			// A rerun rewrites the same conclusion: idempotent in effect.
			replay: "safe",
			execute: async (args) => run(await handlersFor(root()).save(args)),
		}),
		defineTool({
			name: "kb_observe",
			direct: true,
			callers: ["model"],
			scope: "main",
			description:
				"Record one atomic observation (a finding, decision, constraint or open question) as raw material " +
				"for later distillation into topics. Cheap and safe to call mid-task; prefer kb_save when a full " +
				"conclusion is already settled.",
			parameters: ObserveArgs,
			prepareArguments(args) {
				if (checkValue(ObserveArgs, args) !== undefined)
					throw new Error("Pass { text } with a non-empty observation.");
				return args as Static<typeof ObserveArgs>;
			},
			// No replay: a rerun would append the observation twice.
			execute: async (args) => run(await handlersFor(root()).observe(args)),
		}),
		defineTool({
			name: "kb_search",
			direct: true,
			callers: ["model"],
			scope: "main",
			description:
				"Search the long-term topic memory by keywords (no LLM, milliseconds). Use when the user references " +
				"past work, or when injected topic pointers hint at related history. Returns pointers — kb_open a " +
				"slug to read the full topic.",
			parameters: SearchArgs,
			prepareArguments(args) {
				if (checkValue(SearchArgs, args) !== undefined)
					throw new Error("Pass { query } with a non-empty search query.");
				return args as Static<typeof SearchArgs>;
			},
			replay: "safe",
			execute: async (args) => run(await handlersFor(root()).search(args)),
		}),
		defineTool({
			name: "kb_open",
			direct: true,
			callers: ["model"],
			scope: "main",
			description:
				"Open one topic from the long-term memory in full: conclusion, open questions, recommendations. Use " +
				"when an injected pointer or a kb_search hit is actually relevant — pointers are one-line hints; " +
				"this fetches the real content.",
			parameters: OpenArgs,
			prepareArguments(args) {
				if (checkValue(OpenArgs, args) !== undefined)
					throw new Error("Pass { slug } with the topic slug.");
				return args as Static<typeof OpenArgs>;
			},
			replay: "safe",
			execute: async (args) => run(await handlersFor(root()).open(args)),
		}),
	];
}