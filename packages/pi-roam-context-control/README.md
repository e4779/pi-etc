# Context control

`@e4779/pi-roam-context-control` — a Pi Roam plugin that shows the model its own context usage: one request-only
line appended to every model request. The line never reaches the transcript and
leaves the cached prompt prefix untouched.

```
[context] 41.2k / 200.0k tokens (20.6%) · from the last reply; newest tool
results may not be counted.
```

Right after a compaction, or before the first reply, the line says usage is
unknown:

```
[context] usage unknown (just compacted or no reply yet).
```

## Usage

The line reads `used / window (percent)`: the token usage of the newest committed
reply against the model's context window. Tokens are `input + cache read +
cache write`.

The reading is the newest committed assistant message, hence "from the last
reply": the very newest tool results may not be counted yet, so treat the number
as a slight lower bound rather than an exact total. Right after a compaction, or
before the first reply, there is no reading to report and the line says usage is
unknown.

## Install

```
pi-roam plugin install <folder>
```

Turn it off with `pi-roam plugin off e4779.context-control`.

## Development note

`@earendil-works/p4` is not published on npm yet. During development, link the
installed Pi Roam release's `@earendil-works` packages into this package's
`node_modules` (gitignored) so `tsc` and the tests resolve them; re-link after
any root `npm install` prunes the link. When p4 lands on npm, drop the optional
peer meta and use a real devDependency.
