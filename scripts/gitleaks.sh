#!/usr/bin/env bash
# Scans Git history, merge resolutions and decompressed .gz files for secrets with a checksum-verified pinned Gitleaks release; CI runs this same script (`npm run check:secrets`).
set -euo pipefail

VERSION="8.30.1"

usage() {
  echo "usage: scripts/gitleaks.sh [BASE HEAD]" >&2
  echo "  no arguments  scan every commit reachable from any branch, tag or remote-tracking ref" >&2
  echo "  BASE HEAD     scan the commits HEAD has that BASE does not; an empty, all-zero or unknown BASE scans all history instead" >&2
  exit 2
}

cd "$(dirname "$0")/.."

if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  echo "this clone is shallow, so a history scan would silently skip commits; fetch full history (actions/checkout fetch-depth: 0, or git fetch --unshallow)" >&2
  exit 1
fi

# Only the pinned built-in rules apply, so a local environment variable or a committed .gitleaks.toml cannot quietly replace them.
unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML
if [ -e .gitleaks.toml ]; then
  echo ".gitleaks.toml would replace the built-in rules this script pins; review it with scripts/gitleaks.sh and docs/secret-scanning-plan.md" >&2
  exit 1
fi

# Plain `git log -p` shows no diff for a merge commit; --remerge-diff (Git 2.36+) shows what it changed beyond the automatic merge, such as a conflict resolution.
if ! git log -1 --remerge-diff --format= >/dev/null 2>&1; then
  echo "$(git version) has no --remerge-diff, so merge resolutions cannot be scanned; install Git 2.36 or later" >&2
  exit 1
fi

revs=(--exclude=refs/stash --all)
case $# in
  0) ;;
  2)
    base=$1
    head=$2
    if ! git rev-parse --verify --quiet "$head^{commit}" >/dev/null; then
      echo "head commit '$head' is not in this clone" >&2
      exit 1
    fi
    if [ -z "$base" ] || [[ $base =~ ^0+$ ]]; then
      echo "no base commit, so scanning all reachable history" >&2
    elif ! git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
      echo "base commit '$base' is not in this clone, so scanning all reachable history" >&2
    else
      revs=("$base..$head")
    fi
    ;;
  *) usage ;;
esac

# --remerge-diff shows nothing for a merge of three or more parents, so the scan refuses one rather than skip what it changed.
octopus=$(git rev-list --min-parents=3 "${revs[@]}")
if [ -n "$octopus" ]; then
  echo "these octopus merges cannot be scanned for what they change; split them into two-parent merges:" >&2
  echo "$octopus" >&2
  exit 1
fi

# Checksums are from https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_checksums.txt
case "$(uname -s)_$(uname -m)" in
  Linux_x86_64) platform=linux_x64; sha256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  Linux_aarch64 | Linux_arm64) platform=linux_arm64; sha256=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  Darwin_x86_64) platform=darwin_x64; sha256=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
  Darwin_arm64) platform=darwin_arm64; sha256=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
  *) echo "no pinned gitleaks build for $(uname -s)/$(uname -m); add its checksum from the release above" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

cache="${XDG_CACHE_HOME:-$HOME/.cache}/briansjobsearch-mcp/gitleaks-${VERSION}-${platform}"
if [ ! -x "$cache/gitleaks" ]; then
  archive="gitleaks_${VERSION}_${platform}.tar.gz"
  curl -fsSL -o "$work/$archive" "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${archive}"
  if command -v sha256sum >/dev/null; then
    echo "$sha256  $work/$archive" | sha256sum -c - >/dev/null
  else
    echo "$sha256  $work/$archive" | shasum -a 256 -c - >/dev/null
  fi
  tar xzf "$work/$archive" -C "$work" gitleaks
  mkdir -p "$cache"
  mv "$work/gitleaks" "$cache/gitleaks.partial.$$"
  mv "$cache/gitleaks.partial.$$" "$cache/gitleaks"
fi
gitleaks="$cache/gitleaks"

status=0

echo "gitleaks $VERSION: git log --remerge-diff ${revs[*]}" >&2
# --redact keeps secret values out of the log; each finding still names its rule, commit, file, line and fingerprint.
"$gitleaks" git --no-banner --redact --verbose --gitleaks-ignore-path .gitleaksignore --log-opts="--remerge-diff ${revs[*]}" . || status=1

# git log sees a .gz file as binary, so every version the scanned commits add is decompressed, split to one JSON row per line, and scanned with the exact-value exceptions in scripts/gitleaks-compressed.toml.
blobs=$(git rev-list --objects "${revs[@]}" | sed -n 's/^\([0-9a-f]\{40,64\}\) \(.*\.gz\)$/\1 \2/p')
while read -r blob path; do
  [ -n "$blob" ] || continue
  echo "gitleaks $VERSION: $path at blob $blob, decompressed (find its commits with: git log --all --find-object=$blob)" >&2
  if ! git cat-file blob "$blob" | gzip -dc | perl -pe 's/\],\[/],\n[/g' >"$work/decompressed"; then
    echo "could not decompress $path at blob $blob" >&2
    status=1
    continue
  fi
  "$gitleaks" stdin --no-banner --redact --verbose --config scripts/gitleaks-compressed.toml <"$work/decompressed" || status=1
done <<<"$blobs"

exit "$status"
