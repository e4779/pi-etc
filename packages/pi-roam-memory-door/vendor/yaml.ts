/**
 * Minimal YAML subset for OKF frontmatter — parse and serialize, zero deps.
 *
 * Scope is deliberately narrow: exactly what OKF v0.2 frontmatter needs and
 * nothing more. Maps (nested), block sequences, flow sequences `[a, b]` and
 * flow maps `{by: x, at: y}` — parsed recursively wherever values and sequence
 * items appear — plain/quoted scalars, numbers, booleans, null.
 * Comments: full-line only (trailing comments are unsafe — URLs may contain `#`).
 * Block scalars (`|`, `>`) are NOT supported; never emitted by this plugin.
 *
 * @module yaml
 */

export class YamlError extends Error {
	override name = "YamlError"
}

interface Line {
	indent: number
	text: string
	/** Original 1-based line number, for error messages. */
	no: number
}

function stripComments(raw: string): Line[] {
	const lines: Line[] = []
	raw.split("\n").forEach((l, i) => {
		if (l.trim() === "" || l.trimStart().startsWith("#")) return
		const indent = l.length - l.trimStart().length
		lines.push({ indent, text: l.trim(), no: i + 1 })
	})
	return lines
}

function unquote(s: string): string {
	if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
		const inner = s.slice(1, -1)
		// Double quotes: unescape \" and \\; single quotes: '' is a literal '.
		if (s.startsWith('"')) return inner.replaceAll('\\"', '"').replaceAll("\\\\", "\\")
		return inner.replaceAll("''", "'")
	}
	return s
}

/** A fully quoted scalar: balanced matching quote pair, allowing surrounding whitespace. */
function isQuotedScalar(s: string): boolean {
	return s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
}

function scalar(raw: string): unknown {
	const s = raw.trim()
	if (s === "" || s === "~" || s === "null" || s === "Null" || s === "NULL") return null
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return unquote(s)
	if (s === "true" || s === "True" || s === "TRUE") return true
	if (s === "false" || s === "False" || s === "FALSE") return false
	if (/^-?\d+$/.test(s)) return Number(s)
	if (/^-?\d+\.\d+$/.test(s)) return Number(s)
	// Dates, URLs, versions: stay strings (no implicit date coercion).
	return s
}

function splitInlineItems(s: string): string[] {
	// Split on commas not inside quotes or nested brackets. Quote semantics mirror
	// unquote(): inside double quotes a backslash escapes the next character,
	// inside single quotes '' is a literal '.
	const items: string[] = []
	let depth = 0
	let quote: string | undefined
	let cur = ""
	for (let i = 0; i < s.length; i += 1) {
		const ch = s[i]
		if (quote !== undefined) {
			cur += ch
			if (quote === '"' && ch === "\\") {
				if (i + 1 < s.length) {
					cur += s[i + 1]
					i += 1
				}
				continue
			}
			if (ch === quote) {
				if (quote === "'" && s[i + 1] === "'") {
					cur += s[i + 1]
					i += 1
					continue
				}
				quote = undefined
			}
			continue
		}
		if (ch === '"' || ch === "'") {
			quote = ch
			cur += ch
			continue
		}
		if (ch === "[" || ch === "{") depth += 1
		if (ch === "]" || ch === "}") depth -= 1
		if (ch === "," && depth === 0) {
			items.push(cur)
			cur = ""
			continue
		}
		cur += ch
	}
	if (cur.trim() !== "") items.push(cur)
	return items.map((x) => x.trim()).filter((x) => x !== "")
}

/** Split `key: value` at the first `: ` (or trailing `:`); key may be quoted. */
function splitKeyValue(text: string, no: number): { key: string; value: string } {
	const m = /^("([^"]*)"|'([^']*)'|[^:]+):(?::?\s(.*))?$/.exec(text)
	if (m === null || (m[4] === undefined && !text.endsWith(":"))) {
		throw new YamlError(`yaml: line ${no}: expected "key: value", got "${text}"`)
	}
	const key = m[2] ?? m[3] ?? m[1]
	const value = (m[4] ?? "").trim()
	return { key: unquote(key), value }
}

function parseBlock(lines: Line[], start: number, indent: number): { value: unknown; next: number } {
	if (start >= lines.length) return { value: null, next: start }
	const first = lines[start]
	if (first.text.startsWith("- ") || first.text === "-") {
		return parseBlockArray(lines, start, indent)
	}
	return parseBlockMap(lines, start, indent)
}

/** Parse a sequence starting at `start`; items are scalars, flow collections, nested blocks, or inline-key maps. */
function parseBlockArray(lines: Line[], start: number, indent: number): { value: unknown[]; next: number } {
	const arr: unknown[] = []
	let i = start
	while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith("- ") || lines[i].text === "-")) {
		const raw = lines[i].text === "-" ? "" : lines[i].text.slice(2).trim()
		if (raw === "") {
			// Bare "-": nested block belongs to this item.
			if (i + 1 < lines.length && lines[i + 1].indent > indent) {
				const nested = parseBlock(lines, i + 1, lines[i + 1].indent)
				arr.push(nested.value)
				i = nested.next
			} else {
				arr.push(null)
				i += 1
			}
			continue
		}
		if (isQuotedScalar(raw)) {
			// Fully quoted scalar first: a quoted item containing `: ` is a string
			// (e.g. `- "id-token: write"`), never an inline map. The writer quotes
			// such scalars (needsQuote), so parse must read back exactly what it wrote.
			arr.push(scalar(raw))
			i += 1
			continue
		}
		if (isBalancedFlow(raw)) {
			// Flow collection as the whole item: `- { resource: "x" }`, `- [1, 2]`.
			arr.push(parseFlowValue(raw))
			i += 1
			continue
		}
		if (raw.includes(": ") || raw.endsWith(":")) {
			// Map item: first key inline after "- ", continuation keys at indent+2.
			const item: Record<string, unknown> = {}
			const { key, value } = splitKeyValue(raw, lines[i].no)
			i += 1
			if (value === "") {
				if (i < lines.length && lines[i].indent > indent) {
					const nested = parseBlock(lines, i, lines[i].indent)
					item[key] = nested.value
					i = nested.next
				} else {
					item[key] = null
				}
			} else {
				item[key] = parseFlowValue(value)
			}
			while (i < lines.length && lines[i].indent === indent + 2 && !lines[i].text.startsWith("- ")) {
				const consumed = parseMapEntryInto(item, lines, i)
				i = consumed
			}
			arr.push(item)
			continue
		}
		arr.push(scalar(raw))
		i += 1
	}
	return { value: arr, next: i }
}

/**
 * True when s (trimmed) is a balanced flow collection: the opening bracket's
 * matching close is the last character. Quote- and escape-aware, bracket-kind
 * matching included. Unbalanced text is NOT a flow collection here — callers
 * keep the lenient scalar fallback, exactly as before flow support.
 */
function isBalancedFlow(s: string): boolean {
	if (s.length < 2) return false
	const open = s[0]
	if (open !== "[" && open !== "{") return false
	const stack: string[] = []
	let quote: string | undefined
	for (let i = 0; i < s.length; i += 1) {
		const ch = s[i]
		if (quote !== undefined) {
			if (quote === '"' && ch === "\\") {
				i += 1
				continue
			}
			if (ch === quote) {
				if (quote === "'" && s[i + 1] === "'") {
					i += 1
					continue
				}
				quote = undefined
			}
			continue
		}
		if (ch === '"' || ch === "'") {
			quote = ch
			continue
		}
		if (ch === "[" || ch === "{") {
			stack.push(ch)
			continue
		}
		if (ch === "]" || ch === "}") {
			if (stack.pop() !== (ch === "]" ? "[" : "{")) return false
			if (stack.length === 0) return i === s.length - 1
		}
	}
	return false
}

/**
 * Parse one flow-style value: a flow sequence `[a, b]`, a flow map `{k: v, ...}`
 * (both recursive — arbitrary nesting, quoted scalars with colons/commas/braces
 * and minimal escapes inside), or a plain/quoted scalar. Text that is not a
 * balanced flow collection falls through to `scalar`, preserving the old
 * lenient behavior for malformed input.
 */
function parseFlowValue(raw: string): unknown {
	const s = raw.trim()
	if (isBalancedFlow(s)) {
		const inner = s.slice(1, -1).trim()
		if (s.startsWith("[")) {
			return inner === "" ? [] : splitInlineItems(inner).map((x) => parseFlowValue(x))
		}
		const item: Record<string, unknown> = {}
		if (inner !== "") {
			for (const pair of splitInlineItems(inner)) {
				const kv = splitKeyValue(pair, 0)
				item[kv.key] = parseFlowValue(kv.value)
			}
		}
		return item
	}
	return scalar(s)
}

/** Parse one `key: value` line into `obj`; returns the next line index. */
function parseMapEntryInto(obj: Record<string, unknown>, lines: Line[], i: number): number {
	const { key, value } = splitKeyValue(lines[i].text, lines[i].no)
	if (value === "") {
		if (i + 1 < lines.length && lines[i + 1].indent > lines[i].indent) {
			const nested = parseBlock(lines, i + 1, lines[i + 1].indent)
			obj[key] = nested.value
			return nested.next
		}
		obj[key] = null
		return i + 1
	}
	obj[key] = parseFlowValue(value)
	return i + 1
}

function parseBlockMap(lines: Line[], start: number, indent: number): { value: Record<string, unknown>; next: number } {
	const obj: Record<string, unknown> = {}
	let i = start
	while (i < lines.length && lines[i].indent === indent && !lines[i].text.startsWith("- ")) {
		i = parseMapEntryInto(obj, lines, i)
	}
	return { value: obj, next: i }
}

/** Parse the YAML subset into a plain JS value (object at top level). */
export function parseYaml(text: string): Record<string, unknown> {
	const lines = stripComments(text)
	if (lines.length === 0) return {}
	const { value, next } = parseBlock(lines, 0, lines[0].indent)
	if (next < lines.length) {
		throw new YamlError(`yaml: line ${lines[next].no}: inconsistent indentation near "${lines[next].text}"`)
	}
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new YamlError("yaml: top-level must be a mapping")
	}
	return value as Record<string, unknown>
}

/** True when a scalar needs quoting on output (empty, special, or ambiguous). */
function needsQuote(s: string): boolean {
	if (s === "") return true
	if (/^[\s]|[\s]$/.test(s)) return true
	if (/^(true|false|null|True|False|Null|TRUE|FALSE|NULL|~|yes|no|on|off)$/i.test(s)) return true
	if (/^-?\d+(\.\d+)?$/.test(s)) return true
	if (/^202\d-/.test(s)) return false // ISO dates are unambiguous and safe unquoted
	if (/[:#{}[\],&*'?"|>%@`!]/.test(s)) return true
	if (/^\s+-/.test(s)) return true
	return false
}

function quote(s: string): string {
	return `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

function scalarOut(v: unknown): string {
	if (v === null || v === undefined) return "null"
	if (typeof v === "boolean") return v ? "true" : "false"
	if (typeof v === "number") return String(v)
	const s = String(v)
	return needsQuote(s) ? quote(s) : s
}

function isPlainKey(k: string): boolean {
	return k !== "" && !/[:#\s]/.test(k)
}

function writeMap(obj: Record<string, unknown>, indent: number, out: string[]): void {
	const pad = "  ".repeat(indent)
	for (const [key, value] of Object.entries(obj)) {
		const k = isPlainKey(key) ? key : quote(key)
		if (value === null || value === undefined) {
			out.push(`${pad}${k}: null`)
		} else if (Array.isArray(value)) {
			if (value.length === 0) {
				out.push(`${pad}${k}: []`)
			} else {
				out.push(`${pad}${k}:`)
				writeArray(value, indent + 1, out)
			}
		} else if (typeof value === "object") {
			const entries = Object.entries(value as Record<string, unknown>)
			if (entries.length === 0) {
				out.push(`${pad}${k}: {}`)
			} else {
				out.push(`${pad}${k}:`)
				writeMap(value as Record<string, unknown>, indent + 1, out)
			}
		} else {
			out.push(`${pad}${k}: ${scalarOut(value)}`)
		}
	}
}

function writeArray(arr: unknown[], indent: number, out: string[]): void {
	const pad = "  ".repeat(indent)
	for (const item of arr) {
		if (item === null || item === undefined) {
			out.push(`${pad}- null`)
		} else if (typeof item === "object" && !Array.isArray(item)) {
			const entries = Object.entries(item as Record<string, unknown>)
			if (entries.length === 0) {
				out.push(`${pad}- {}`)
				continue
			}
			entries.forEach(([k, v], idx) => {
				const kk = isPlainKey(k) ? k : quote(k)
				if (v === null || v === undefined) {
					out.push(`${pad}${idx === 0 ? "- " : "  "}${kk}: null`)
				} else if (typeof v === "object") {
					out.push(`${pad}${idx === 0 ? "- " : "  "}${kk}:`)
					writeMap(v as Record<string, unknown>, indent + 2, out)
				} else {
					out.push(`${pad}${idx === 0 ? "- " : "  "}${kk}: ${scalarOut(v)}`)
				}
			})
		} else if (Array.isArray(item)) {
			out.push(`${pad}-`)
			writeArray(item, indent + 1, out)
		} else {
			out.push(`${pad}- ${scalarOut(item)}`)
		}
	}
}

/** Serialize a plain JS value into the YAML subset (deterministic, stable). */
export function stringifyYaml(value: Record<string, unknown>): string {
	const out: string[] = []
	writeMap(value, 0, out)
	return out.join("\n") + "\n"
}
