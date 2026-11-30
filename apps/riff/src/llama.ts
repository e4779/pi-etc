// The model catalog and the auth of one llama.cpp server. A catalog entry is
// read the way the pi coding agent's llama.cpp extension reads it
// (earendil-works/pi, MIT); the provider is pi-ai's `createProvider`.
import type { Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";

export const PROVIDER_ID = "llama.cpp";
/** The server URL, with or without `/v1`. */
export const SERVER_URL_ENV = "LLAMA_BASE_URL";
/** The key of a server started with `--api-key`; unset for a server without one. */
export const API_KEY_ENV = "LLAMA_API_KEY";
const DEFAULT_SERVER_URL = "http://127.0.0.1:8080";
/** For a model that reports no context size: room for the compaction reserves, and small enough to be safe. */
const DEFAULT_CONTEXT_WINDOW = 16384;

type Status = "unloaded" | "loading" | "loaded" | "downloading" | "sleeping";

/** One entry of `GET /v1/models`, as far as riff reads it. */
export interface ServerModel {
	readonly id: string;
	readonly status: { readonly value: Status; readonly args?: readonly string[]; readonly failed?: boolean };
	readonly meta?: { readonly n_ctx?: number };
	readonly architecture?: { readonly input_modalities?: readonly string[] };
}

let catalog: readonly ServerModel[] = [];

/** The models of the last catalog fetch: what the server has, and which are in memory. */
export const lastCatalog = (): readonly ServerModel[] => catalog;

/** The OpenAI-compatible base of a server. */
export function inferenceUrl(serverUrl: string): string {
	return `${serverUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`;
}

/** The context a model runs with: its `--ctx-size` when it is a preset, else what the server reports. */
export function contextWindowOf(model: ServerModel): number {
	const args = model.status.args ?? [];
	for (const [index, arg] of args.entries()) {
		const match = /^(?:--ctx-size|-c|-ctx)(?:=(.*))?$/.exec(arg);
		if (match === null) continue;
		const size = Number(match[1] ?? args[index + 1]);
		if (Number.isSafeInteger(size) && size > 0) return size;
	}
	return model.meta?.n_ctx || DEFAULT_CONTEXT_WINDOW;
}

function toModel(model: ServerModel, baseUrl: string): Model<"openai-completions"> {
	const contextWindow = contextWindowOf(model);
	return {
		id: model.id,
		name: model.id,
		api: "openai-completions",
		provider: PROVIDER_ID,
		baseUrl,
		reasoning: false,
		input: model.architecture?.input_modalities?.includes("image") ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: contextWindow,
		compat: {
			supportsStore: false,
			supportsReasoningEffort: false,
			supportsUsageInStreaming: true,
			supportsStrictMode: false,
			maxTokensField: "max_tokens",
		},
	};
}

/** The flags of a preset that is not a chat model: llama.cpp's `--embedding` and `--rerank`, either spelling. */
const NOT_CHAT_FLAGS = ["--embedding", "--embeddings", "--rerank", "--reranking"];

/** A model riff can talk to: one the server has not given up on, and not an embedding or reranking preset. */
export function isChatModel(value: unknown): value is ServerModel {
	if (typeof value !== "object" || value === null) return false;
	const model = value as Partial<ServerModel>;
	const args = model.status?.args ?? [];
	return (
		typeof model.id === "string" &&
		typeof model.status?.value === "string" &&
		!model.status.failed &&
		!args.some((arg) => NOT_CHAT_FLAGS.includes(arg))
	);
}

async function listModels(baseUrl: string, signal: AbortSignal): Promise<ServerModel[]> {
	const apiKey = process.env[API_KEY_ENV];
	const url = `${baseUrl}/models`;
	let response: Response;
	try {
		response = await fetch(url, {
			headers: apiKey === undefined || apiKey === "" ? {} : { Authorization: `Bearer ${apiKey}` },
			signal,
		});
	} catch (error) {
		const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
		throw new Error(`GET ${url}: ${cause}`);
	}
	if (!response.ok) {
		// A 401 is the one failure the reader can fix on the spot: say which.
		const hint =
			response.status === 401 ? `; ${API_KEY_ENV} ${apiKey ? "is not the server's key" : "is not set"}` : "";
		throw new Error(`GET ${url}: ${response.status} ${response.statusText}${hint}`);
	}
	const body = (await response.json()) as { data?: unknown[] };
	catalog = (body.data ?? []).filter(isChatModel);
	return [...catalog];
}

/** The llama.cpp provider of this process's environment; its models arrive with the first refresh. */
export function createLlamaProvider(
	serverUrl = process.env[SERVER_URL_ENV] || DEFAULT_SERVER_URL,
): Provider<"openai-completions"> {
	const baseUrl = inferenceUrl(serverUrl);
	return createProvider({
		id: PROVIDER_ID,
		name: "llama.cpp",
		baseUrl,
		auth: {
			apiKey: {
				name: "llama.cpp server",
				// A server started without `--api-key` takes any key.
				resolve: async () => ({ auth: { apiKey: process.env[API_KEY_ENV] || "local", baseUrl }, source: API_KEY_ENV }),
			},
		},
		models: [],
		fetchModels: async (context) => (await listModels(baseUrl, context.signal)).map((model) => toModel(model, baseUrl)),
		api: { "openai-completions": openAICompletionsApi() },
	});
}
