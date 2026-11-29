> Read this before you fill, submit, drag or upload on a page — how the input tools behave, how to act as the user would, how to wait and verify.

# Interactions — forms and input

**Submitting through a script call is usually the wrong move: the user's path is
different, and so is the behavior.** Locate, fill and submit the way a user would — with
the input tools — and use `evaluate_script` to read. Call notation:
`tool_name({ ...args... })` — legend in [../SKILL.md](../SKILL.md).

## Why: the input tools dispatch real input

What the 1.14.0 server does for each input tool (`tools/input.js`):

- `click`, `hover` go through Puppeteer Locators — real mouse events after scrolling into
  view; `drag` drags by element handle.
- `fill` is `Locator.fill` — it replaces the field content by real typing (trusted `input`
  events; `change` fires when the field loses focus). Values of 100 characters or more are
  set directly, with untrusted `input`/`change` events (puppeteer-core 25.18.1).
- `type_text` is `keyboard.type` with an optional submit key; `press_key` is keyboard
  down / press / up with modifiers.
- `upload_file` uploads, or drives a file chooser by clicking.
- `click`, `hover`, `drag`, `fill`, `type_text`, `press_key` are each followed by a
  server-side wait for page events; `upload_file` is not — take a snapshot after it.

JS shortcuts are not user actions: `form.submit()` does not dispatch `submit`, so
`onSubmit` handlers and validation are skipped; `el.value = x` fires no `input`/`change`
and controlled inputs ignore it; `el.click()` runs the handlers but skips the mouse and
pointer events, and the click is untrusted.

## The user's path

1. **Locate** — `take_snapshot`. The `uid` addresses the element in `click` / `fill` /
   `hover` / `drag`. A `<span>` without text is no click target: it never becomes
   interactive — click what a user can click. A uid belongs to one document: it stays valid
   across snapshots of the same page and dies on navigation or when the element is
   replaced — snapshot again after those.
2. **Fill** — `fill({ uid, value })`. For keystroke-driven widgets (autocomplete, OTP,
   code editors): `click` the field, then `type_text({ text })`.
3. **Submit** the way a user would: `click` the submit button — or
   `press_key({ key: "Enter" })` where a user would press it.
4. **Verify** — `take_snapshot` (or `includeSnapshot: true` on the click), `evaluate_script`
   reading `location.href`, `list_console_messages` for errors, `list_network_requests`.

```bash
# door A
chrome-devtools take_snapshot 2
chrome-devtools fill 2 1_7 "alice@example.com"
chrome-devtools click 2 1_5 --includeSnapshot true   # "Successfully clicked on the element" + a fresh snapshot
chrome-devtools evaluate_script "() => location.href" --pageId 2
chrome-devtools list_console_messages 2 --types error --types warn
chrome-devtools list_network_requests 2
```

```bash
# door B
mcporter call chrome-devtools.fill --args '{"pageId":2,"uid":"1_7","value":"alice@example.com"}'
mcporter call chrome-devtools.click --args '{"pageId":2,"uid":"1_5","includeSnapshot":true}'
```

### `fill` details

- A combobox with option children is handled as a select: `value` is the option's **text**;
  no match → `Could not find option with text "…"`.
- A checkbox, radio or switch (input type or ARIA role) takes the string `"true"` or
  `"false"`; anything else → `Checkboxes, radio boxes and toggles require "true" or "false" value, but … was used`.
- A native `<select>` on macOS cannot be operated with ArrowDown/Enter through
  `press_key` — `fill` the combobox or `click` the option (`chrome-devtools --help`).

### A whole form

- **Door B:** `fill_form({ pageId, elements: [{ uid, value }, …] })` — one round trip.
- **Door A (CLI 1.14.0):** no `fill_form` — `fill` per field.

## Wait for the page

- Add `includeSnapshot: true` to click, fill, hover, drag, press_key or upload_file to get
  the fresh tree in the same call.
- **Door B:** `wait_for({ pageId, text: ["Welcome", "Error"] })`.
- **Both doors:** `evaluate_script` has no `awaitPromise` argument (that's the Playwright
  API — it is rejected); to wait, RETURN a promise from the function — it will be awaited
  — then take a fresh snapshot:
  `evaluate_script({ pageId, function: '() => fetch("/api/x").then(r => r.json()).then(j => ({ total: j.totalCount }))' })`.
- **Bound every wait.** A promise that never resolves blocks the shared daemon for about three
  minutes; the caller gives up after 60 s with `Timeout waiting for daemon response`. Poll
  with a deadline well under 60 s:

```ts
// resolves true once .done appears, rejects after 10 s
evaluate_script({ pageId, function: `() => { const end = Date.now() + 10000;
  return new Promise((ok, no) => { const t = setInterval(() => {
    if (document.querySelector(".done")) { clearInterval(t); ok(true) }
    else if (Date.now() > end) { clearInterval(t); no(new Error("timeout")) } }, 200) }) }` });
```

On door A a tool error arrives on stdout with exit code 0 (`Error: …`,
`Input validation error: …`): read the output, do not trust `$?`.

## Use the semantic tool, not `evaluate_script`

`evaluate_script` is for **reading** state (DOM, styles, text, tables). For **actions** —
click, fill, scroll, hover — it is the *wrong* tool: slower (no `includeSnapshot`), brittle
(skips real event listeners), harder to debug.

| Want to… | ❌ Don't | ✅ Do |
|---|---|---|
| Click a button/link | `el.click()` in evaluate_script | `click({ uid: "1_5" })` |
| Type into a field | `el.value = 'x'` | `fill({ uid: "1_7", value: "x" })` |
| Type into a keystroke-driven widget | `dispatchEvent(new InputEvent(…))` | `click` the field, then `type_text({ text: "x" })` |
| Fill a form | multiple `fill`s | `fill_form({ elements: [...] })` — door B only; the 1.14.0 CLI has none, `fill` per field |
| Submit a form | `form.submit()` | `click` the submit button |
| Scroll the page | `window.scrollTo(...)` | `press_key({ key: "End" })` |
| Hover for a tooltip/menu | `dispatchEvent(...)` | `hover({ uid: "1_3" })` |
| Drag one element onto another | dispatching `dragstart` / `drop` | `drag({ from_uid: "1_4", to_uid: "1_6" })` |
| Upload a file | stuffing `input.files` through a `DataTransfer` | `upload_file({ uid: "1_8", filePaths: ["file.txt"] })` |
| Read N items / styles / text | — | **`evaluate_script` is correct here** |

## Verify a tooltip or popover

**DOM text probes false-negative on tooltips/popovers**: text nodes may have children, so
`e.children.length === 0 && textContent === X` misses them. For "is text X rendered?"
checks, trust the screenshot or scrollWidth metrics.
