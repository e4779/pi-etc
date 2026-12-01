// The session on a real terminal: the transcript, a footer, and pi-tui's
// editor, in the main screen, so the terminal keeps its own scrollback. The
// editor stays up while the model works: what a person types waits there.
import {
	Container,
	type Component,
	Editor,
	type EditorTheme,
	getKeybindings,
	isKeyRelease,
	matchesKey,
	ProcessTerminal,
	type Terminal,
	Text,
	type TUI,
	TuiMainScreen,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { Spacer } from "@earendil-works/pi-tui";
import { open, sessionDeps, type Say, type Sink } from "./console.ts";
import { Chat } from "./loop.ts";
import type { RiffSession } from "./session.ts";

const dim = (text: string): string => `\x1b[2m${text}\x1b[22m`;
const bold = (text: string): string => `\x1b[1m${text}\x1b[22m`;

const theme: EditorTheme = {
	borderColor: dim,
	selectList: {
		selectedPrefix: (text) => text,
		selectedText: bold,
		description: dim,
		scrollInfo: dim,
		noMatch: dim,
	},
};

/** The keys that need saying; the rest of the help is every terminal's. */
const KEYS = "Alt+Enter breaks the line, Ctrl-D quits";

// The editor breaks a line on Shift+Enter and Ctrl+J by default. Alt+Enter works on a legacy terminal
// through an old escape; on one that speaks the kitty protocol (kitty, ghostty, WezTerm, foot, tmux 3.3
// and later) it sends another sequence, which the editor ignores. So it is named as a line break itself.
getKeybindings().setUserBindings({ "tui.input.newLine": ["shift+enter", "ctrl+j", "alt+enter"] });

/** What a tool printed may carry escape sequences and control bytes: a transcript line shows text only. */
const printable = (text: string): string =>
	text
		.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
		// Tab stays: the text block lays it out; the other C0 bytes do not.
		.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");

/** What the session shows, as text blocks: one per line, one per answer. */
export class Transcript implements Sink {
	readonly blocks = new Container();
	#answerBlock: Text | undefined;
	#answerText = "";
	readonly #changed: () => void;

	constructor(changed: () => void) {
		this.#changed = changed;
	}

	/** A line of the session that is not a run. A blank line is a spacer: a text of spaces alone draws nothing. */
	readonly say: Say = (line) => {
		this.endText();
		const shown = printable(line);
		this.blocks.addChild(shown.trim() === "" ? new Spacer(1) : new Text(shown, 0, 0));
		this.#changed();
	};

	note(line: string): void {
		this.endText();
		this.blocks.addChild(new Text(`  ${dim(printable(line))}`, 0, 0));
		this.#changed();
	}

	text(piece: string): void {
		if (this.#answerBlock === undefined) {
			this.#answerBlock = new Text("", 0, 0);
			this.#answerText = "";
			this.blocks.addChild(this.#answerBlock);
		}
		this.#answerText += piece;
		this.#answerBlock.setText(this.#answerText);
		this.#changed();
	}

	endText(): void {
		this.#answerBlock = undefined;
	}

	answer(whole: string): void {
		this.endText();
		this.text(whole);
		this.endText();
	}
}

/** One line between the transcript and the editor: the model, the fill, what waits. */
export class Footer implements Component {
	private line = "";

	set(line: string): void {
		this.line = line;
	}

	invalidate(): void {
		// Nothing cached: the line is one string.
	}

	render(width: number): string[] {
		return [truncateToWidth(dim(this.line), width, undefined, true)];
	}
}

/** Talks to the session on a real terminal until `/q` or Ctrl-D. */
export async function chat(session: RiffSession, terminal: Terminal = new ProcessTerminal()): Promise<void> {
	const tui: TUI = new TuiMainScreen(terminal);
	const transcript = new Transcript(() => tui.requestRender());
	const footer = new Footer();
	const chat = new Chat(sessionDeps(session), transcript, transcript.say, (line) => {
		footer.set(line);
		tui.requestRender();
	});
	const editor = new Editor(tui, theme);
	tui.addChild(transcript.blocks);
	tui.addChild(footer);
	tui.addChild(editor);
	tui.setFocus(editor);
	editor.onSubmit = (text) => chat.submit(text);
	// In raw mode Ctrl-C and Ctrl-D are keys, not signals.
	/** Asks the session to stop the run in flight; then `after`, or a line about why the stop failed. */
	const stopping = (after?: () => void): void => {
		void chat
			.interrupt()
			.then((stopped) => {
				if (!stopped) after?.();
				tui.requestRender();
			})
			.catch((error: unknown) => {
				chat.show(`error: ${error instanceof Error ? error.message : String(error)}`);
			});
	};
	tui.addInputListener((data) => {
		// A terminal that speaks the kitty protocol reports a key twice, as press and release. The
		// release is not a second press: taken for one, Ctrl-C's release would wipe what was typed.
		if (isKeyRelease(data)) return undefined;
		if (matchesKey(data, "ctrl+c")) {
			// Ctrl-C stops whatever run is on, and clears the line only when there is none.
			stopping(() => editor.setText(""));
		} else if (matchesKey(data, "ctrl+d") && editor.getText().trim() === "") {
			// Ctrl-D quits at once: the run in flight is stopped first, as by Ctrl-C, so `-c` finds nothing half-done.
			chat.close();
			stopping();
		}
		return undefined;
	});
	let started = false;
	try {
		tui.start();
		started = true;
		// Held from the first tick: a key that lands before the start's run is finished waits its turn.
		await chat.resume(async () => {
			await chat.refresh();
			await open(session, chat.show.bind(chat), chat.sink, KEYS);
		});
		await chat.refresh();
		await chat.closed;
		// The prompt stopped on the way out ends here, and says so before the terminal is given back.
		await chat.settled();
		// A scheduled render would not come: what was said last is drawn now.
		tui.renderNow();
	} finally {
		if (started) tui.stop();
	}
}
