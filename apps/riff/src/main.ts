// riff: a console coding agent on a local llama.cpp server.
import { ask, interrupt, type Say, settleResumed, streamSink } from "./console.ts";
import { repl } from "./loop.ts";
import { MODEL_ENV, openSession } from "./session.ts";
import { chat } from "./tui.ts";

const USAGE = `usage: riff [-c] [-m <id>] [prompt]
  -c, --continue    continue the newest session of this directory
  -m, --model <id>  the model to start with (default: ${MODEL_ENV}, else the one in memory)
  prompt            answer one prompt and exit; without it, talk`;

type Options = { readonly help: true } | { readonly latest: boolean; readonly model?: string; readonly prompt?: string };

function parse(argv: readonly string[]): Options {
	let latest = false;
	let model: string | undefined;
	const words: string[] = [];
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "-c" || arg === "--continue") latest = true;
		else if (arg === "-m" || arg === "--model") {
			if (argv[index + 1] === undefined) throw new Error(`${arg} needs a model id\n${USAGE}`);
			model = argv[++index];
		} else if (arg.startsWith("--model=")) model = arg.slice("--model=".length);
		else if (arg === "-h" || arg === "--help") return { help: true };
		else if (arg === "--") {
			words.push(...argv.slice(index + 1));
			break;
		} else if (arg.startsWith("-") && arg !== "-") throw new Error(`unknown option ${arg}\n${USAGE}`);
		else words.push(arg);
	}
	return { latest, model, prompt: words.length === 0 ? undefined : words.join(" ") };
}

process.on("SIGINT", async () => {
	if (!(await interrupt())) process.exit(130);
});

let options: Options;
try {
	options = parse(process.argv.slice(2));
} catch (error) {
	console.error((error as Error).message);
	process.exit(2);
}

try {
	if ("help" in options) {
		console.log(USAGE);
	} else {
		const session = await openSession({ cwd: process.cwd(), continue: options.latest, model: options.model });
		try {
			if (options.prompt === undefined) {
				// A real terminal gets the editor on both sides of the pipe; anything else gets lines.
				if (process.stdin.isTTY === true && process.stdout.isTTY === true) await chat(session);
				else await repl(session);
			} else {
				// A continued session may carry an unfinished run: its answer comes first,
				// and a Ctrl-C there ends this start.
				const say: Say = (line) => process.stderr.write(`${line}\n`);
				if (options.latest && !(await settleResumed(session, streamSink, say))) process.exitCode = 1;
				else {
					process.exitCode = (await ask(session.root, options.prompt, { sink: streamSink, stream: false }))
						? 0
						: 1;
				}
			}
		} finally {
			await session.close();
		}
	}
} catch (error) {
	console.error(`riff: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
