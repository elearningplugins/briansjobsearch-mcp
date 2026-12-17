#!/usr/bin/env bash
# Drives the built stdio server through the official MCP Inspector CLI: listing in both modes, a structured call, an error call and a report write.
set -euo pipefail

VERSION="2.19.0"

cd "$(dirname "$0")/.."
server="$PWD/dist/src/mcp/index.js"
[ -f "$server" ] || { echo "build first: $server is missing" >&2; exit 1; }

tools="${XDG_CACHE_HOME:-$HOME/.cache}/briansjobsearch-mcp/inspector-${VERSION}"
if [ ! -x "$tools/node_modules/.bin/mcp-inspector" ]; then
  mkdir -p "$tools"
  npm install --prefix "$tools" --no-audit --no-fund --silent "@modelcontextprotocol/inspector@${VERSION}"
fi

reports="$(mktemp -d)"
trap 'rm -rf "$reports"' EXIT
# The Inspector starts the server with only the variables passed by -e.
env_args=(-e BJS_LOG_LEVEL=silent -e BJS_BOARD_REFRESH=off -e BJS_LEARNED_BOARDS=off -e BJS_FAMILY_MEMORY=off -e "BJS_REPORT_DIR=$reports")

inspect() { "$tools/node_modules/.bin/mcp-inspector" --cli "${env_args[@]}" node "$server" "$@" 2>/dev/null; }
inspect_advanced() { "$tools/node_modules/.bin/mcp-inspector" --cli "${env_args[@]}" -e BJS_ADVANCED_TOOLS=1 node "$server" "$@" 2>/dev/null; }
expect() {
  local label="$1" filter="$2" json="$3"
  if jq -e "$filter" >/dev/null <<<"$json"; then echo "ok   $label"; else echo "FAIL $label: $(head -c 400 <<<"$json")" >&2; exit 1; fi
}

expect "tools/list offers the default tools" '.tools | length >= 10 and length <= 11 and all(.[]; .inputSchema.type == "object")' "$(inspect --method tools/list)"
expect "tools/list offers the advanced tools when enabled" '.tools | length >= 16' "$(inspect_advanced --method tools/list)"
expect "list_sources returns structured content" '(.isError != true) and (.structuredContent.sources | length > 0)' \
  "$(inspect --method tools/call --tool-name list_sources)"
expect "catalog_boards pages the shipped catalog" '(.isError != true) and (.structuredContent.boards | length == 3)' \
  "$(inspect --method tools/call --tool-name catalog_boards --tool-arg 'sources=["ashby"]' --tool-arg limit=3)"
expect "plan_search answers without starting a sweep" '(.isError != true) and (.structuredContent.sweep_id == null)' \
  "$(inspect --method tools/call --tool-name plan_search --tool-arg 'roles=["QA Engineer"]' --tool-arg full_sweep=false)"
expect "an unknown sweep id is a tool error, not a crash" '.isError == true' \
  "$(inspect --method tools/call --tool-name sweep_results --tool-arg sweep_id=missing)"
expect "render_report writes a file without opening it" '(.isError != true) and (.structuredContent.opened == false)' \
  "$(inspect --method tools/call --tool-name render_report --tool-arg 'jobs=[{"title":"QA Engineer","company":"Acme","apply_url":"https://example.com/jobs/1"}]' --tool-arg open=false)"
