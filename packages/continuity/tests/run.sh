#!/bin/sh
# Continuity probe runner.
#
# Each probe gets its own isolated HOME: under bun os.homedir() resolves from the
# STARTUP $HOME and ignores runtime mutation, so the engine's store root is fixed
# per process by the launcher. The build runs first, from the package root — the
# probes import the emitted JS from /tmp/continuity-probe (tsconfig.build.json).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
npx tsc -p tsconfig.build.json
cd tests
for p in journal audit certify inject delivery refine counters vcc search notes; do
	H=$(mktemp -d)
	HOME="$H" node "$p.probe.mjs"
	rm -rf "$H"
done