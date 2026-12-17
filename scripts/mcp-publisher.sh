#!/usr/bin/env bash
# Runs the MCP registry's mcp-publisher from a checksum-verified pinned release, so PR checks and the release job validate server.json with the same binary.
set -euo pipefail

VERSION="1.8.35"

cd "$(dirname "$0")/.."

# Checksums are from https://github.com/modelcontextprotocol/registry/releases/download/v${VERSION}/registry_${VERSION}_checksums.txt
case "$(uname -s)_$(uname -m)" in
  Linux_x86_64) platform=linux_amd64; sha256=df99bce9318f8d3361b866c6eef51342fa9cfb88f6e31ee2e9c21e424dbaf704 ;;
  Darwin_x86_64) platform=darwin_amd64; sha256=b86d6a7b96525aec54022a4e0ca1f3c320b88d24fb8c617ccfbf26517431db04 ;;
  Darwin_arm64) platform=darwin_arm64; sha256=d4885a9d0506b1c11638d510b7e789e7dbf8b3f8315fc0d066f7ee8cbeeb95ea ;;
  *) echo "no pinned mcp-publisher build for $(uname -s)/$(uname -m)" >&2; exit 1 ;;
esac

cache="${XDG_CACHE_HOME:-$HOME/.cache}/briansjobsearch-mcp/mcp-publisher-${VERSION}-${platform}"
if [ ! -x "$cache/mcp-publisher" ]; then
  mkdir -p "$cache"
  archive="mcp-publisher_${platform}.tar.gz"
  curl -fsSL -o "$cache/$archive" "https://github.com/modelcontextprotocol/registry/releases/download/v${VERSION}/${archive}"
  if command -v sha256sum >/dev/null; then
    echo "$sha256  $cache/$archive" | sha256sum -c - >/dev/null
  else
    echo "$sha256  $cache/$archive" | shasum -a 256 -c - >/dev/null
  fi
  tar xzf "$cache/$archive" -C "$cache" mcp-publisher
  rm "$cache/$archive"
fi

exec "$cache/mcp-publisher" "$@"
