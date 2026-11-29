// Whole runs of the `riff` command against a server that plays llama.cpp: no
// GPU, no network.
import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const riff = join(import.meta.dir, "..", "bin", "riff");
const ANSWER = "The stub says: hello from the stub.";

type Run = { code: number | null; stdout: string; stderr: string };

function run(args: readonly string[], env: Record<string, string>, cwd: string, input = ""): Promise<Run> {
	return new Promise((resolve, reject) => {
		const child = spawn("node", [riff, ...args], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			stdout += text;
		});
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			stderr += text;
		});
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
		child.stdin.end(input);
	});
}

/** A llama.cpp with one model: it answers with one bash call, then with `ANSWER` in two pieces. */
function stubServer() {
	const authorizations: (string | null)[] = [];
	const chunk = (delta: object, finish: string | null): string =>
		`data: ${JSON.stringify({
			id: "chatcmpl-stub",
			object: "chat.completion.chunk",
			created: 1,
			model: "stub-1",
			choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`;
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			if (pathname === "/v1/models") {
				authorizations.push(request.headers.get("authorization"));
				return Response.json({ data: [{ id: "stub-1", status: { value: "loaded", args: ["--ctx-size", "4096"] } }] });
			}
			if (pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
			const body = (await request.json()) as { messages: { role: string }[] };
			const answered = body.messages.some((message) => message.role === "tool");
			const pieces = answered
				? [chunk({ role: "assistant", content: ANSWER.slice(0, 14) }, null), chunk({ content: ANSWER.slice(14) }, "stop")]
				: [
						chunk(
							{
								role: "assistant",
								tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "bash", arguments: "" } }],
							},
							null,
						),
						chunk(
							{ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ command: "echo ran > stub-ran.txt" }) } }] },
							"tool_calls",
						),
					];
			return new Response([...pieces, "data: [DONE]\n\n"].join(""), { headers: { "Content-Type": "text/event-stream" } });
		},
	});
	return { url: `http://127.0.0.1:${server.port}`, authorizations, stop: () => server.stop(true) };
}

async function withProject(use: (project: string, riffDir: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "riff-test-"));
	const project = join(root, "project");
	await mkdir(project);
	try {
		await use(project, join(root, "riff"));
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("one prompt: the tool runs in the directory, and the answer alone is on stdout", async () => {
	const stub = stubServer();
	try {
		await withProject(async (project, riffDir) => {
			const result = await run(["say it"], { LLAMA_BASE_URL: stub.url, LLAMA_API_KEY: "test-key", RIFF_DIR: riffDir }, project);
			expect(result.stderr).toBe("  bash: echo ran > stub-ran.txt\n");
			expect(result.stdout).toBe(`${ANSWER}\n`);
			expect(result.code).toBe(0);
			expect(await readFile(join(project, "stub-ran.txt"), "utf8")).toBe("ran\n");
		});
		expect(stub.authorizations.length).toBeGreaterThan(0);
		expect(stub.authorizations.every((value) => value === "Bearer test-key")).toBe(true);
	} finally {
		stub.stop();
	}
});

test("the loop streams the answer once to stdout, the tool call to stderr, and /q ends it", async () => {
	const stub = stubServer();
	try {
		await withProject(async (project, riffDir) => {
			const result = await run([], { LLAMA_BASE_URL: stub.url, RIFF_DIR: riffDir }, project, "say it\n/q\n");
			expect(result.stdout).toBe(`${ANSWER}\n`);
			expect(result.stderr).toContain("  bash: echo ran > stub-ran.txt\n");
			expect(result.stderr).toContain("riff stub-1  ");
			expect(result.code).toBe(0);
		});
	} finally {
		stub.stop();
	}
});

test("a server that does not answer is one line on stderr and exit 1", async () => {
	await withProject(async (project, riffDir) => {
		const result = await run(["say it"], { LLAMA_BASE_URL: "http://127.0.0.1:9", RIFF_DIR: riffDir }, project);
		expect(result.stderr).toMatch(/^riff: the llama.cpp server did not answer: .+\n$/);
		expect(result.stdout).toBe("");
		expect(result.code).toBe(1);
	});
});
