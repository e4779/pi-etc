#!/bin/sh
# gate - deterministic staged-file quality gate (pre-commit; manual: npm run gate).
# Layers: bash -n for staged .sh; typecheck when a staged .ts/.mjs lives under
# packages/ or apps/; tests when a staged file is under packages/pi-recall, apps/riff or
# packages/co-author or is a *.test.ts.
# The npm layers read the working tree, not the index: a half-staged file is
# checked as it lies on disk.
# Style judgment (decomposition, naming) is NOT here by design: hooks must be
# fast and deterministic.
set -eu
cd "$(dirname "$0")/.." || exit 1

staged=$(git diff --cached --name-only --diff-filter=ACMR)
[ -n "$staged" ] || exit 0

fail=0

# shell: syntax check
for f in $(printf '%s\n' "$staged" | grep '\.sh$' || true); do
	bash -n "$f" 2>/dev/null || {
		echo "gate: FAIL bash -n: $f" >&2
		fail=1
	}
done

# scripts: a syntax check for the JS files tsc never reads — .mjs, .js and
# the extensionless launchers (a basename without a dot)
for f in $(printf '%s\n' "$staged" | grep -E -e '^(packages|apps)/(.*/)?[^/.][^/.]*$' -e '^(packages|apps)/(.*/)?[^/.][^/]*\.(mjs|js)$' || true); do
	node --check "$f" >/dev/null 2>&1 || {
		echo "gate: FAIL node --check: $f" >&2
		fail=1
	}
done

# types: one source file can break any package, so the workspace is checked whole
if printf '%s\n' "$staged" | grep -Eq '^(packages|apps)/.*\.(ts|mjs)$'; then
	npm run --silent typecheck || {
		echo "gate: FAIL typecheck" >&2
		fail=1
	}
fi

# tests: packages that carry a suite, and every test file wherever it lives
if printf '%s\n' "$staged" | grep -Eq '^packages/(pi-recall|co-author|continuity)/|^apps/riff/|\.test\.ts$'; then
	npm test --silent || {
		echo "gate: FAIL test" >&2
		fail=1
	}
fi

[ "$fail" -eq 0 ] || {
	echo "gate: commit blocked" >&2
	exit 1
}
exit 0
