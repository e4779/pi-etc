// riff: a console coding agent on a local llama.cpp server.
import { ask, sigint, type Say, settleResumed, streamSink } from "./console.ts";
import { editorFor, repl } from "./loop.ts";
import { MODEL_ENV, openSession } from "./session.ts";
import { shell } from "./shell.ts";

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

let options: Options;
try {
	options = parse(process.argv.slice(2));
} catch (error) {
	console.error((error as Error).message);
	process.exit(2);
}

// Ctrl-C stops the run in progress. With none on, a pipe or a one-shot ends, as any command does.
// The shell brings its own listener for its session, and asks again instead.
const onShell = !("help" in options) && options.prompt === undefined && editorFor(process.stdin, process.stdout);
if (!onShell) process.on("SIGINT", sigint(() => process.exit(130)));

try {
	if ("help" in options) {
		console.log(USAGE);
	} else {
		const session = await openSession({ cwd: process.cwd(), continue: options.latest, model: options.model });
		try {
			if (options.prompt === undefined) {
				// A real terminal gets the prompt on the line of the input; anything else gets lines.
				if (editorFor(process.stdin, process.stdout)) {
					// How the session ended: a Ctrl-C ended the whole session, and is 130.
					if ((await shell(session)) === "ctrl-c") process.exitCode = 130;
				} else await repl(session);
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
