// One riff session: a SQLite file under the riff directory, the coding tools,
// the prompt, and the llama.cpp provider.
import { createHash } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { createRegistry, type Conversation, Harness, type HarnessSettings } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { createLlamaProvider, lastCatalog, PROVIDER_ID, type ServerModel } from "./llama.ts";
import { RiffPrompt } from "./prompt.ts";

export const context = BACKGROUND_CONTEXT;
/** Where riff keeps its sessions; the default follows p2 and p3. */
export const RIFF_DIR_ENV = "RIFF_DIR";
/** The model a session starts with, when the arguments name none. */
export const MODEL_ENV = "RIFF_MODEL";

// Small contexts need small reserves: a 24K model cannot spare the default 16K.
// A cold model loads from disk before its first token.
const settings: HarnessSettings = {
	compaction: { reserveTokens: 4096, keepRecentTokens: 6144, backgroundTokens: 0 },
	stream: { timeoutMs: 600_000 },
};

const riffDir = (): string => process.env[RIFF_DIR_ENV] || join(homedir(), ".pi", "riff");

/**
 * The sessions of one working directory: `<riff dir>/sessions/<path>.<hash>/`.
 * The path has `/` as `-`; the hash tells `/a-b/c` from `/a/b-c`.
 */
export function sessionDir(cwd: string): string {
	const key = cwd.replaceAll("/", "-");
	return join(riffDir(), "sessions", `${key}.${createHash("sha256").update(cwd).digest("hex").slice(0, 8)}`);
}

const newSessionFile = (cwd: string): string =>
	join(sessionDir(cwd), `${new Date().toISOString().replaceAll(":", "-")}.sqlite`);

/** The newest session file of a working directory, or undefined when it has none. */
export async function latestSessionFile(cwd: string): Promise<string | undefined> {
	try {
		const files = (await readdir(sessionDir(cwd))).filter((file) => file.endsWith(".sqlite")).sort();
		const newest = files.at(-1);
		return newest === undefined ? undefined : join(sessionDir(cwd), newest);
	} catch {
		return undefined;
	}
}

/**
 * The model a session starts with: `wanted` when the server has it, else the
 * one already in memory, else the first of the catalog.
 */
export function pickModel(models: readonly ServerModel[], wanted?: string): string {
	if (wanted !== undefined) {
		if (!models.some((model) => model.id === wanted)) {
			const served = models.map((model) => model.id).join(", ") || "none";
			throw new Error(`model "${wanted}" is not served; served: ${served}`);
		}
		return wanted;
	}
	const resident = models.find((model) => model.status.value === "loaded" || model.status.value === "sleeping");
	const first = resident ?? models[0];
	if (first === undefined) throw new Error("the server serves no model");
	return first.id;
}

export interface RiffSession {
	readonly file: string;
	readonly root: Conversation;
	readonly models: Models;
	/** Asks the server for its models again; throws when it does not answer. */
	refresh(): Promise<readonly ServerModel[]>;
	close(): Promise<void>;
}

/** Opens a new session in `cwd`, or with `continue` the newest one there, and resumes its run. */
export async function openSession(options: {
	readonly cwd: string;
	readonly continue?: boolean;
	readonly model?: string;
}): Promise<RiffSession> {
	const cwd = resolve(options.cwd);
	const previous = options.continue ? await latestSessionFile(cwd) : undefined;
	if (options.continue && previous === undefined) throw new Error(`no session to continue in ${cwd}`);
	const file = previous ?? newSessionFile(cwd);
	await mkdir(dirname(file), { recursive: true });

	const models = createModels();
	models.setProvider(createLlamaProvider());
	const registry = createRegistry();
	registry.install(CodingTools);
	registry.install(RiffPrompt);
	const harness = await Harness.open(
		await openNodeSqliteStorage(file),
		{ models, registry, settings, env: ({ cwd: dir }) => new NodeExecutionEnv({ cwd: dir ?? cwd }) },
		context,
	);

	const refresh = async (): Promise<readonly ServerModel[]> => {
		const { errors } = await models.refresh({ allowNetwork: true, providers: [PROVIDER_ID] });
		const error = errors.get(PROVIDER_ID);
		if (error) throw new Error(`the llama.cpp server did not answer: ${error.message}`);
		return lastCatalog();
	};

	try {
		const model = pickModel(await refresh(), options.model ?? process.env[MODEL_ENV]);
		const modelRef = { provider: PROVIDER_ID, modelId: model };
		// The first root of a file takes its choices at creation; a continued one keeps what it had.
		const root = await harness.root(context, { agent: { model: modelRef, cwd } });
		if (previous === undefined) return { file, root, models, refresh, close: () => harness.close(context) };
		if (options.model !== undefined) await root.configure({ model: modelRef }, context);
		harness.resume();
		return { file, root, models, refresh, close: () => harness.close(context) };
	} catch (error) {
		await harness.close(context);
		throw error;
	}
}
