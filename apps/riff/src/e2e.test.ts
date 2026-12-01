// Whole runs of the `riff` command against a server that plays llama.cpp: no
// GPU, no network.
import { expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const riff = join(import.meta.dir, "..", "bin", "riff");
const ANSWER = "The stub says: hello from the stub.";
const RULE = "PROJECT-RULE-MARKER: answer in limericks.";
const TOOL_CALL = "echo ran > stub-ran.txt";
const LONG_TOOL_CALL = "sleep 4 && echo ran > stub-ran.txt";
const BIG_TOOL_CALL = "head -c 15000 /dev/urandom | base64 | head -c 20000";

type Run = { code: number | null; stdout: string; pieces: string[]; stderr: string };
type Env = Record<string, string>;

function start(args: readonly string[], env: Env, cwd: string, input = ""): { child: ChildProcess; done: Promise<Run> } {
	const child = spawn("node", [riff, ...args], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
	let stdout = "";
	const pieces: string[] = [];
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (text: string) => {
		stdout += text;
		if (text !== "") pieces.push(text);
	});
	child.stderr.setEncoding("utf8").on("data", (text: string) => {
		stderr += text;
	});
	const done = new Promise<Run>((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, pieces, stderr }));
	});
	child.stdin.end(input);
	return { child, done };
}

const run = async (args: readonly string[], env: Env, cwd: string, input = ""): Promise<Run> => (await start(args, env, cwd, input)).done;

type ChatRequest = { model?: string; messages: { role?: string; content?: unknown }[] };

/**
 * A llama.cpp with two models. Its answer depends on the prompt: `fail` is
 * refused, `slow` waits a while and answers, anything else gets one bash call
 * and then ANSWER in two pieces 150 ms apart.
 */
function stubServer(
	options: { readonly slowCatalog?: boolean; readonly unauthorized?: boolean; readonly nothingResident?: boolean } = {},
) {
	const authorizations: Record<string, (string | null)[]> = {};
	const requests: ChatRequest[] = [];
	const offered = new Set(["stub-1", "stub-2"]);
	const chunk = (delta: object, finish: string | null): string =>
		`data: ${JSON.stringify({
			id: "chatcmpl-stub",
			object: "chat.completion.chunk",
			created: 1,
			model: "stub-1",
			choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`;
	const answer = (): string[] => [
		chunk({ role: "assistant", content: ANSWER.slice(0, 14) }, null),
		chunk({ content: ANSWER.slice(14) }, "stop"),
	];
	const toolCall = (command: string): string[] => [
		chunk(
			{ role: "assistant", tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "bash", arguments: "" } }] },
			null,
		),
		chunk(
			{ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ command }) } }] },
			"tool_calls",
		),
	];
	const encoder = new TextEncoder();
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			(authorizations[pathname] ??= []).push(request.headers.get("authorization"));
			if (pathname === "/v1/models" && options.unauthorized === true) {
			return Response.json(
				{ error: { message: "Invalid API Key", type: "authentication_error", code: 401 } },
				{ status: 401 },
			);
			}
			if (pathname === "/v1/models") {
				if (options.slowCatalog === true) await Bun.sleep(1500);
				const status = options.nothingResident === true ? "unloaded" : "loaded";
				const presets: Record<string, { readonly value: string; readonly args: string[] }> = {
					"stub-1": { value: status, args: ["--ctx-size", "4096"] },
					"stub-2": { value: "unloaded", args: ["--ctx-size=98304"] },
					"stub-3": { value: "unloaded", args: ["--ctx-size=8192"] },
				};
				return Response.json({ data: [...offered].map((id) => ({ id, status: presets[id] })) });
			}
			if (pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
			const body = (await request.json()) as ChatRequest;
			requests.push(body);
			const lastUser = body.messages.filter((message) => message.role === "user").at(-1);
			const prompt = JSON.stringify(lastUser);
			if (prompt?.includes("fail")) {
				return Response.json(
					{ error: { message: "the stub refuses this prompt", type: "invalid_request_error" } },
					{ status: 400 },
				);
			}
			// What this prompt got so far: the messages after its user message.
			let answered = false;
			for (let index = body.messages.length - 1; index >= 0; index--) {
				const role = body.messages[index].role;
				if (role === "user") break;
				if (role === "tool") answered = true;
			}
			// The result of a prompt that says `overflow` does not fit, as llama.cpp reports it.
			if (answered && prompt?.includes("overflow") === true) {
				return Response.json(
					{
						error: {
							code: 400,
							message:
								"request (27729 tokens) exceeds the available context size (24576 tokens), try increasing it",
								type: "exceed_context_size_error",
						},
					},
					{ status: 400 },
				);
			}
			const long = prompt?.includes("longtool") === true;
			const slow = prompt?.includes("slow") === true || (answered && long);
			const command = long ? LONG_TOOL_CALL : prompt?.includes("bigoutput") === true ? BIG_TOOL_CALL : TOOL_CALL;
			const pieces = answered || slow ? answer() : toolCall(command);
			const stream = new ReadableStream<Uint8Array>({
				async start(controller) {
					if (slow) await Bun.sleep(1500);
					for (const [index, piece] of pieces.entries()) {
						if (index > 0) await Bun.sleep(150);
						controller.enqueue(encoder.encode(piece));
					}
					controller.enqueue(encoder.encode("data: [DONE]\n\n"));
					controller.close();
				},
			});
			return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		authorizations,
		requests,
		/** What the server serves from now on, as a rename leaves it. */
		offer: (ids: readonly string[]): void => {
			offered.clear();
			for (const id of ids) offered.add(id);
		},
		stop: () => server.stop(true),
	};
}

/** A project with an AGENTS.md, and a home and riff directory of their own. */
async function withProject(use: (place: { project: string; home: string; riffDir: string }) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "riff-test-"));
	const place = { project: join(root, "project"), home: join(root, "home"), riffDir: join(root, "riff") };
	await mkdir(place.project);
	await writeFile(join(place.project, "AGENTS.md"), `${RULE}\n`);
	try {
		await use(place);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

const good = (url: string, riffDir: string, home: string, more: Env = {}): Env => ({
	HOME: home,
	RIFF_DIR: riffDir,
	LLAMA_BASE_URL: url,
	...more,
});

/** Every session file under a riff directory, oldest first. */
async function sessionFiles(riffDir: string): Promise<string[]> {
	const root = join(riffDir, "sessions");
	try {
		const dirs = await readdir(root);
		const files = await Promise.all(
			dirs.map(async (dir) => (await readdir(join(root, dir))).map((file) => join(root, dir, file))),
		);
		return files.flat().filter((file) => file.endsWith(".sqlite")).sort();
	} catch {
		return [];
	}
}

/** A port nothing listens on: opened, then closed. */
async function closedPort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

async function until(condition: () => boolean): Promise<void> {
	for (let tries = 0; !condition(); tries++) {
		if (tries > 400) throw new Error("the condition never became true");
		await Bun.sleep(50);
	}
}

test("one prompt: the tool runs in the directory, and the answer alone is on stdout", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run(["say it"], good(stub.url, riffDir, home, { LLAMA_API_KEY: "test-key" }), project);
			expect(result.stderr).toBe(`  bash: ${TOOL_CALL}\n`);
			expect(result.stdout).toBe(`${ANSWER}\n`);
			expect(result.code).toBe(0);
			expect(await readFile(join(project, "stub-ran.txt"), "utf8")).toBe("ran\n");
		});
		expect(stub.authorizations["/v1/models"]).toEqual(["Bearer test-key"]);
		expect(stub.authorizations["/v1/chat/completions"]?.length).toBe(2);
		expect(stub.authorizations["/v1/chat/completions"]?.every((value) => value === "Bearer test-key")).toBe(true);
		const system = stub.requests[0].messages.filter((message) => message.role === "system");
		expect(system.length).toBeGreaterThan(0);
		expect(JSON.stringify(system)).toContain("You are riff");
		expect(JSON.stringify(system)).toContain(RULE);
	} finally {
		stub.stop();
	}
});

test("the loop: two prompts give two answers, once each, streamed in pieces", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run([], good(stub.url, riffDir, home), project, "one\ntwo\n/q\n");
			expect(result.stdout).toBe(`${ANSWER}\n${ANSWER}\n`);
			expect(result.stderr.split(`  bash: ${TOOL_CALL}\n`).length - 1).toBe(2);
			expect(result.pieces.length).toBeGreaterThanOrEqual(4);
			expect(result.code).toBe(0);
		});
	} finally {
		stub.stop();
	}
});

test("-c continues the last real session: a server down, a wrong model and an empty start leave nothing behind", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			expect((await run(["say it"], env, project)).code).toBe(0);
			const files = await sessionFiles(riffDir);
			expect(files.length).toBe(1);

			const down = await run(["say it"], good(`http://127.0.0.1:${await closedPort()}`, riffDir, home), project);
			expect(down.stderr).toMatch(/^riff: the llama.cpp server did not answer: .+\n$/);
			expect(down.code).toBe(1);

			const wrong = await run(["-m", "no-such-model", "say it"], env, project);
			expect(wrong.stderr).toContain('model "no-such-model" is not served; served: stub-1, stub-2');
			expect(wrong.code).toBe(1);

			const empty = await run([], env, project, "/q\n");
			expect(empty.code).toBe(0);
			expect(await sessionFiles(riffDir)).toEqual(files);

			const again = await run(["-c"], env, project, "again\n/q\n");
			expect(again.stderr).toContain(`session ${files[0]}\n`);
			expect(again.stderr).toContain("> say it\n< The stub says: hello from the stub.\n");
			expect(again.stdout).toBe(`${ANSWER}\n`);
			expect(await sessionFiles(riffDir)).toEqual(files);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("/model switches the model of the next request", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run([], good(stub.url, riffDir, home), project, "/model stub-2\nsay it\n/q\n");
			expect(result.stderr).toContain("model: stub-2\n");
			expect(result.stdout).toBe(`${ANSWER}\n`);
		});
		expect(stub.requests.at(-1)?.model).toBe("stub-2");
	} finally {
		stub.stop();
	}
});

test("a server that wants a key gets one line naming the variable, and exit 1", async () => {
	const stub = stubServer({ unauthorized: true });
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const unset = await run(["say it"], good(stub.url, riffDir, home), project);
			expect(unset.stderr).toBe(
				`riff: the llama.cpp server did not answer: GET ${stub.url}/v1/models: 401 Unauthorized; LLAMA_API_KEY is not set\n`,
			);
			expect(unset.code).toBe(1);

			const wrong = await run(["say it"], good(stub.url, riffDir, home, { LLAMA_API_KEY: "nope" }), project);
			expect(wrong.stderr).toContain("401 Unauthorized; LLAMA_API_KEY is not the server's key\n");
			expect(wrong.code).toBe(1);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("with nothing of the server in memory, the start says how the model was chosen", async () => {
	const stub = stubServer({ nothingResident: true });
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run([], good(stub.url, riffDir, home), project, "/q\n");
			expect(result.stderr).toContain(
				"nothing of the server is in memory: stub-1 is the first of its catalog; -m <id> or RIFF_MODEL names another\n",
			);
			expect(result.code).toBe(0);
		});
	} finally {
		stub.stop();
	}
});

test("a tool result is bounded by the model's window, and re-sized when the model changes", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run([], good(stub.url, riffDir, home), project, "bigoutput one\n/model stub-2\nbigoutput two\n/q\n");
			expect(result.stderr).not.toContain("nothing of the server");
			expect(result.code).toBe(0);
		});
		const text = (content: unknown): string => (typeof content === "string" ? content : JSON.stringify(content));
		const last = stub.requests.at(-1);
		if (last === undefined) throw new Error("no request reached the stub");
		const results = last.messages.filter((message) => message.role === "tool").map((message) => text(message.content));
		// stub-1 has a 4096 window: its result is cut to about 4 KB. stub-2 has 98304: 20000 bytes fit whole.
		expect(results.length).toBe(2);
		expect(results[0].length).toBeGreaterThan(4000);
		expect(results[0].length).toBeLessThan(6000);
		expect(results[1].length).toBe(20000);
	} finally {
		stub.stop();
	}
}, 30_000);

test("an overflow prints its reason and the way out", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const result = await run(["make it overflow"], good(stub.url, riffDir, home), project);
			expect(result.stderr).toContain("  unanswered: model_error: 400: ");
			expect(result.stderr).toContain("exceeds the available context size");
			expect(result.stderr).toContain(
				"  the model's context is full: /model <id> for one with a larger window, or /q and a new session\n",
			);
			expect(result.code).toBe(1);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("Ctrl-C in one-prompt mode stops the run: nothing on stdout, exit 1", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const { child, done } = start(["take it slow"], good(stub.url, riffDir, home), project);
			await until(() => stub.requests.length > 0);
			child.kill("SIGINT");
			const result = await done;
			expect(result.stderr).toContain("unanswered: aborted\n");
			expect(result.stdout).toBe("");
			expect(result.code).toBe(1);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("Ctrl-C while the session is still opening ends the process at once", async () => {
	const stub = stubServer({ slowCatalog: true });
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const { child, done } = start(["say it"], good(stub.url, riffDir, home), project);
			await until(() => (stub.authorizations["/v1/models"]?.length ?? 0) > 0);
			child.kill("SIGINT");
			expect((await done).code).toBe(130);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("-c after the server stopped serving the session's model", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			expect((await run(["one"], env, project)).code).toBe(0);

			// The model is served: RIFF_MODEL does not move the session, and nothing is said.
			const kept = await run(["-c"], { ...env, RIFF_MODEL: "stub-2" }, project, "again\n/q\n");
			expect(kept.stderr).not.toContain("not served");
			expect(stub.requests.at(-1)?.model).toBe("stub-1");

			// A rename: only stub-2 and stub-3 are left.
			stub.offer(["stub-2", "stub-3"]);

			// Nothing names a served model: the run ends with no_model, and the way out is on stderr.
			const stuck = await run(["-c"], env, project, "again\n/q\n");
			expect(stuck.stderr).toContain(
				"this session kept stub-1, which is not served: /model <id> names another\n",
			);
			expect(stuck.stderr).toMatch(/^  unanswered: no_model/m);
			expect(stuck.stderr).toContain(
				"  /model <id> names a model the server serves; -m <id> moves the session for good\n",
			);
			expect(stuck.stdout).toBe("");

			// RIFF_MODEL names a served model: the session continues there, and the start says so.
			const moved = await run(["-c"], { ...env, RIFF_MODEL: "stub-2" }, project, "again\n/q\n");
			expect(moved.stderr).toContain("this session kept stub-1, which is not served; it continues on stub-2\n");
			expect(moved.stdout).toBe(`${ANSWER}\n`);
			expect(stub.requests.at(-1)?.model).toBe("stub-2");

			// Moved once, it stays; and -m wins over RIFF_MODEL.
			const stays = await run(["-c"], { ...env, RIFF_MODEL: "stub-3" }, project, "again\n/q\n");
			expect(stays.stderr).not.toContain("not served");
			expect(stub.requests.at(-1)?.model).toBe("stub-2");
			const chosen = await run(["-c", "-m", "stub-3"], { ...env, RIFF_MODEL: "stub-2" }, project, "again\n/q\n");
			expect(chosen.stderr).not.toContain("not served");
			expect(chosen.stdout).toBe(`${ANSWER}\n`);
			expect(stub.requests.at(-1)?.model).toBe("stub-3");
		});
	} finally {
		stub.stop();
	}
}, 60_000);

test("-c that finishes an interrupted run settles the model first", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			const before = stub.requests.length;
			const cut = start(["longtool one"], env, project);
			await until(() => stub.requests.length > before);
			await Bun.sleep(300);
			cut.child.kill("SIGKILL");
			await cut.done;

			// The rename, then the start that resumes the run.
			stub.offer(["stub-2"]);
			const after = await run(["-c"], { ...env, RIFF_MODEL: "stub-2" }, project, "/q\n");
			expect(after.stdout).toBe(`${ANSWER}\n`);
			expect(after.stderr).toContain("it continues on stub-2\n");
			expect(stub.requests.slice(before + 1).map((request) => request.model)).toEqual(["stub-2"]);
		});
	} finally {
		stub.stop();
	}
}, 60_000);

test("a prompt the server refuses ends the run unanswered: exit 1, and the reason every time", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			const result = await run(["make it fail"], env, project);
			expect(result.stdout).toBe("");
			expect(result.stderr).toMatch(/^  unanswered: [\s\S]*the stub refuses this prompt[\s\S]*\n$/);
			expect(result.code).toBe(1);

			// The same failure again is not mistaken for the one before it.
			const twice = await run([], env, project, "make it fail\nmake it fail\n/q\n");
			expect(twice.stdout).toBe("");
			expect(twice.stderr.split("the stub refuses this prompt").length - 1).toBe(2);
		});
	} finally {
		stub.stop();
	}
}, 30_000);

test("a run cut off by a crash is finished by the next start, before its own prompt", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			const { child, done } = start(["take it slow"], env, project);
			await until(() => stub.requests.length > 0);
			await Bun.sleep(300);
			child.kill("SIGKILL");
			await done;

			const after = await run(["-c", "and then this"], env, project);
			expect(after.stdout).toBe(`${ANSWER}\n${ANSWER}\n`);
			expect(after.code).toBe(0);
		});
	} finally {
		stub.stop();
	}
}, 60_000);

test("-c after a crash shows the resumed run only: no earlier answer, no earlier tool line", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			expect((await run(["one"], env, project)).stdout).toBe(`${ANSWER}\n`);

			// A second prompt, cut off while its bash call runs.
			const seen = stub.requests.length;
			const cut = start(["-c", "longtool two"], env, project);
			await until(() => stub.requests.length > seen);
			await Bun.sleep(300);
			cut.child.kill("SIGKILL");
			await cut.done;

			const after = await run(["-c"], env, project, "/q\n");
			expect(after.stdout).toBe(`${ANSWER}\n`);
			const [, resumed] = after.stderr.split("resuming the run the last process left\n");
			expect(resumed).toBeDefined();
			expect(resumed).not.toContain(`  bash: ${TOOL_CALL}\n`);
			expect(after.code).toBe(0);
		});
	} finally {
		stub.stop();
	}
}, 60_000);

test("Ctrl-C during the resumed run of riff -c with a prompt ends the start: its own prompt is never asked", async () => {
	const stub = stubServer();
	try {
		await withProject(async ({ project, home, riffDir }) => {
			const env = good(stub.url, riffDir, home);
			expect((await run(["one"], env, project)).code).toBe(0);

			const seen = stub.requests.length;
			const cut = start(["longtool two"], env, project);
			await until(() => stub.requests.length > seen);
			await Bun.sleep(300);
			cut.child.kill("SIGKILL");
			await cut.done;

			// The resumed run answers slowly: Ctrl-C lands inside it.
			const pending = stub.requests.length;
			const resumed = start(["-c", "and this"], env, project);
			await until(() => stub.requests.length > pending);
			resumed.child.kill("SIGINT");
			const stopped = await resumed.done;
			expect(stopped.stderr).toContain("unanswered: aborted\n");
			expect(stopped.code).toBe(1);
			expect(stub.requests.length).toBe(pending + 1);
		});
	} finally {
		stub.stop();
	}
}, 60_000);
