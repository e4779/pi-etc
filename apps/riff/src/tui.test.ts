// The two things the terminal shows that are riff's own: the transcript's blocks and the footer.
import { describe, expect, test } from "bun:test";
import { Footer, Transcript } from "./tui.ts";

const plain = (line: string): string => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();

describe("Transcript", () => {
	test("a line is a block; an answer is one block that grows until it ends", () => {
		let redraws = 0;
		const transcript = new Transcript(() => {
			redraws++;
		});
		transcript.say("riff m");
		transcript.note("bash: ls -la");
		transcript.text("Hel");
		transcript.text("lo");
		transcript.endText();
		transcript.note("read: notes.txt");
		transcript.answer("whole answer");
		expect(transcript.blocks.render(80).map(plain)).toEqual([
			"riff m",
			"  bash: ls -la",
			"Hello",
			"  read: notes.txt",
			"whole answer",
		]);
		// Every change asks for a redraw; ending an answer that is not there asks for none.
		expect(redraws).toBe(6);
	});

	test("a note ends the answer before it: what comes after the note is a new answer", () => {
		const transcript = new Transcript(() => {});
		transcript.text("half");
		transcript.note("bash: true");
		transcript.text("after");
		transcript.endText();
		expect(transcript.blocks.render(80).map(plain)).toEqual(["half", "  bash: true", "after"]);
	});

	test("a blank line is a line of its own: a text of spaces alone would draw nothing", () => {
		const transcript = new Transcript(() => {});
		transcript.say("first turn");
		transcript.say(" ");
		transcript.say("second turn");
		expect(transcript.blocks.render(80).map(plain)).toEqual(["first turn", "", "second turn"]);
	});

	test("a line with escape codes of its own is shown as text only", () => {
		const transcript = new Transcript(() => {});
		transcript.say("\x1b[31mred\x1b[0m and \x1b]8;;https://x\x07a link\x1b]8;;\x07");
		expect(transcript.blocks.render(80).map(plain)).toEqual(["red and a link"]);
	});

	test("what a tool printed loses its escape sequences and control bytes; a tab stays", () => {
		const transcript = new Transcript(() => {});
		transcript.note("\x1b[31mred\x1b[0m done\x07\x1b]8;;https://x\x07link\x1b]8;;\x07\ttab");
		expect(transcript.blocks.render(80).map(plain)).toEqual(["  red donelink   tab"]);
	});

	test("a line wraps to the terminal's width, and rewraps when it changes", () => {
		const transcript = new Transcript(() => {});
		transcript.say("one two three four five six");
		expect(transcript.blocks.render(18).map(plain)).toEqual(["one two three four", "five six"]);
		expect(transcript.blocks.render(40).map(plain)).toEqual(["one two three four five six"]);
	});
});

describe("Footer", () => {
	test("one line, as wide as the terminal, never wider", () => {
		const footer = new Footer();
		footer.set("gemma-4-31b-heretic 38% · 1 waiting");
		const [line] = footer.render(60);
		expect(plain(line)).toBe("gemma-4-31b-heretic 38% · 1 waiting");
		expect(line.replace(/\x1b\[[0-9;]*m/g, "").length).toBe(60);
		const [narrow] = footer.render(20);
		expect(plain(narrow)).toBe("gemma-4-31b-heret...");
		expect(narrow.replace(/\x1b\[[0-9;]*m/g, "").length).toBe(20);
	});
});

describe("Transcript, style", () => {
	test("a note is drawn dim, with its own escape codes stripped first", () => {
		const transcript = new Transcript(() => {});
		transcript.note("\x1b[31mbash: ls\x1b[0m");
		const [line] = transcript.blocks.render(80);
		expect(plain(line)).toBe("  bash: ls");
		expect(line.includes("\x1b[2m")).toBe(true);
		expect(line.includes("\x1b[31m")).toBe(false);
	});
});
