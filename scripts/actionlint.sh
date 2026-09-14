#!/usr/bin/env bash
# Lints the GitHub Actions workflows with actionlint, and ShellCheck for their inline shell, using a checksum-verified pinned release.
# CI runs the same version; locally an `actionlint` already on PATH is used as is.
set -euo pipefail

VERSION="1.7.12"

cd "$(dirname "$0")/.."

if ! command -v shellcheck >/dev/null; then
  echo "shellcheck is not installed; inline shell steps will not be checked (brew install shellcheck / apt-get install shellcheck)" >&2
fi

if command -v actionlint >/dev/null; then
  exec actionlint -no-color "$@"
fi

# Checksums are from https://github.com/rhysd/actionlint/releases/download/v${VERSION}/actionlint_${VERSION}_checksums.txt
case "$(uname -s)_$(uname -m)" in
  Linux_x86_64) platform=linux_amd64; sha256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 ;;
  Darwin_x86_64) platform=darwin_amd64; sha256=5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644 ;;
  Darwin_arm64) platform=darwin_arm64; sha256=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f ;;
  *) echo "no pinned actionlint build for $(uname -s)/$(uname -m); install it from https://github.com/rhysd/actionlint" >&2; exit 1 ;;
esac

cache="${XDG_CACHE_HOME:-$HOME/.cache}/briansjobsearch-mcp/actionlint-${VERSION}-${platform}"
if [ ! -x "$cache/actionlint" ]; then
  mkdir -p "$cache"
  archive="actionlint_${VERSION}_${platform}.tar.gz"
  curl -fsSL -o "$cache/$archive" "https://github.com/rhysd/actionlint/releases/download/v${VERSION}/${archive}"
  if command -v sha256sum >/dev/null; then
    echo "$sha256  $cache/$archive" | sha256sum -c - >/dev/null
  else
    echo "$sha256  $cache/$archive" | shasum -a 256 -c - >/dev/null
  fi
  tar xzf "$cache/$archive" -C "$cache" actionlint
  rm "$cache/$archive"
fi

exec "$cache/actionlint" -no-color "$@"
