// The session on a real terminal: the transcript, a footer, and pi-tui's
// editor, in the main screen, so the terminal keeps its own scrollback. The
// editor stays up while the model works: what a person types waits there.
import {
	Container,
	type Component,
	Editor,
	type EditorTheme,
	matchesKey,
	ProcessTerminal,
	type Terminal,
	Text,
	type TUI,
	TuiMainScreen,
	truncateToWidth,
} from "@earendil-works/pi-tui";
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

/** What the session shows, as text blocks: one per line, one per answer. */
export class Transcript implements Sink {
	readonly blocks = new Container();
	#answerBlock: Text | undefined;
	#answerText = "";
	readonly #changed: () => void;

	constructor(changed: () => void) {
		this.#changed = changed;
	}

	/** A line of the session that is not a run. */
	readonly say: Say = (line) => {
		this.endText();
		this.blocks.addChild(new Text(line, 0, 0));
		this.#changed();
	};
	note(line: string): void {
		this.say(`  ${dim(line)}`);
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
	// In raw mode Ctrl-C is a key, not a signal: it stops the run, or clears the line when no run is on.
	tui.addInputListener((data) => {
		if (matchesKey(data, "ctrl+c")) {
			void chat.interrupt().then((stopped) => {
				if (!stopped) editor.setText("");
				tui.requestRender();
			});
		} else if (matchesKey(data, "ctrl+d") && editor.getText().trim() === "") {
			chat.close();
		}
		return undefined;
	});
	try {
		tui.start();
		await open(session, chat.show.bind(chat), chat.sink, KEYS);
		await chat.refresh();
		await chat.closed;
	} finally {
		tui.stop();
	}
}
