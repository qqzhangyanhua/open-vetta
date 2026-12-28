#!/usr/bin/env bash

set -euo pipefail

BUN_BIN="${BUN_BIN:-bun}"

if ! command -v "$BUN_BIN" >/dev/null 2>&1; then
	echo "Error: bun is not installed or not in PATH."
	exit 1
fi

BUN_GLOBAL_BIN="$("$BUN_BIN" pm bin -g 2>/dev/null || true)"
if [[ -z "$BUN_GLOBAL_BIN" ]]; then
	echo "Error: could not determine bun global bin directory."
	exit 1
fi

echo "Unlinking @vetta/cli-host executables from $BUN_GLOBAL_BIN..."
for bin in vetta vetta-agent vetta-agent-rpc; do
	target="$BUN_GLOBAL_BIN/$bin"
	if [[ -L "$target" || -e "$target" ]]; then
		rm -f "$target"
		echo "  removed $target"
	fi
done

echo ""
echo "Done. Global links removed for @vetta/cli-host."
