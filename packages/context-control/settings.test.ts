import { expect, test } from "bun:test";
import { loadSettings } from "./settings.ts";

const missing = () => {
	throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};

test("defaults with no env and no file", () => {
	expect(loadSettings({}, missing)).toEqual({
		enabled: true,
		engine: "auto",
		handoffMaxChars: 4000,
	});
});

test("PI_CONTEXT_CONTROL=off disables the extension", () => {
	expect(loadSettings({ PI_CONTEXT_CONTROL: "off" }, missing)).toEqual({
		enabled: false,
		engine: "auto",
		handoffMaxChars: 4000,
	});
});

test("file settings are reflected", () => {
	expect(
		loadSettings({}, () => '{"enabled":false,"engine":"pi-vcc"}'),
	).toEqual({ enabled: false, engine: "pi-vcc", handoffMaxChars: 4000 });
});

test("unknown engine string falls back to auto", () => {
	expect(loadSettings({}, () => '{"engine":"banana"}')).toEqual({
		enabled: true,
		engine: "auto",
		handoffMaxChars: 4000,
	});
});

test("malformed JSON yields defaults without throwing", () => {
	expect(loadSettings({}, () => "{not json")).toEqual({
		enabled: true,
		engine: "auto",
		handoffMaxChars: 4000,
	});
});

test("PI_CONTEXT_CONTROL_CONFIG overrides the config path", () => {
	let seen = "";
	loadSettings({ PI_CONTEXT_CONTROL_CONFIG: "/x/y.json" }, (p) => {
		seen = p;
		return "{}";
	});
	expect(seen).toBe("/x/y.json");
});

test("handoffMaxChars from file is reflected", () => {
	expect(loadSettings({}, () => '{"handoffMaxChars":8000}')).toEqual({
		enabled: true,
		engine: "auto",
		handoffMaxChars: 8000,
	});
});

test("non-positive or non-integer handoffMaxChars falls back to the default", () => {
	const bad = [
		'{"handoffMaxChars":0}',
		'{"handoffMaxChars":-5}',
		'{"handoffMaxChars":1.5}',
		'{"handoffMaxChars":"big"}',
		'{"handoffMaxChars":null}',
	];
	for (const raw of bad) {
		expect(loadSettings({}, () => raw)).toEqual({
			enabled: true,
			engine: "auto",
			handoffMaxChars: 4000,
		});
	}
});