#!/usr/bin/env bash
# Builds a throwaway repository and checks that scripts/gitleaks.sh still catches a generated fake token wherever history can hide one (`npm run test:secrets`).
set -euo pipefail

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
repo="$tmp/repo"
log="$tmp/log"

git init -q -b main "$repo"
mkdir -p "$repo/scripts"
cp scripts/gitleaks.sh scripts/gitleaks-compressed.toml "$repo/scripts/"

g() { git -C "$repo" -c user.name=selftest -c user.email=selftest@example.invalid -c commit.gpgsign=false "$@"; }
put() { mkdir -p "$(dirname "$repo/$1")" && printf '%s\n' "$2" >"$repo/$1" && g add "$1"; }
put_gz() { mkdir -p "$(dirname "$repo/$1")" && printf '%s\n' "$2" | gzip -n >"$repo/$1" && g add "$1"; }
random() { head -c 600 /dev/urandom | LC_ALL=C tr -dc "$2" | cut -c "1-$1"; }

# Generated per run, so no token-shaped value is ever committed to this repository.
fake="ghp_$(random 36 'A-Za-z0-9')"
failures=0

expect() {
  local want=$1 name=$2 got=pass
  shift 2
  (cd "$repo" && scripts/gitleaks.sh "$@") >"$log" 2>&1 || got=fail
  if grep -qF "$fake" "$log"; then
    echo "FAIL  $name: the log contains the fake token" >&2
    failures=$((failures + 1))
  elif [ "$got" != "$want" ]; then
    echo "FAIL  $name: expected the scan to $want, but it did not" >&2
    sed 's/^/      /' "$log" >&2
    failures=$((failures + 1))
  else
    echo "ok    $name ($want)"
  fi
}

put README.md "clean history"
put conflict.txt "base"
put_gz data/catalog/boards-v1.json.gz '{"rows":[["lever","example","Example Co","software","",""]]}'
g commit -qm base
expect pass "clean history, full scan"

g switch -qc plain main
put src/token.ts "const token = \"$fake\";"
g commit -qm "plain commit"
expect fail "fake token in an ordinary commit" main plain

g switch -qc theirs main
put conflict.txt "theirs"
g commit -qm theirs
g switch -qc resolution main
put conflict.txt "ours"
g commit -qm ours
g merge -q theirs >/dev/null 2>&1 || true
put conflict.txt "const token = \"$fake\";"
g commit -q --no-edit
expect fail "fake token only in a merge-conflict resolution" main resolution

g switch -qc compressed main
put_gz data/catalog/boards-v1.json.gz "{\"rows\":[[\"lever\",\"example\",\"Example Co\",\"software\",\"\",\"\"],[\"lever\",\"leak\",\"$fake\",\"\",\"\",\"\"]]}"
g commit -qm "token in the catalog"
put_gz data/catalog/boards-v1.json.gz '{"rows":[["lever","example","Example Co","renamed","",""]]}'
g commit -qm "catalog without it"
expect fail "fake token in an earlier version of a .gz file" main compressed

# Names that make each rule read the next field as a value; they stay apart from the values in this file so its own history never matches.
school="Papillon School"
board="linkedin-example"

g switch -qc reviewed main
put_gz data/catalog/boards-v1.json.gz "{\"rows\":[[\"x\",\"school\",\"$school\",\"primary/secondary education\",\"\",\"\"],[\"join\",\"$board\",\"ETABLISSEMENTS EXAMPLE\",\"\",\"\",\"\"]]}"
g commit -qm "reviewed catalog false positives"
expect pass "reviewed .gz false positives stay allowed" main reviewed

g switch -qc near-miss main
put_gz data/catalog/boards-v1.json.gz "{\"rows\":[[\"x\",\"school\",\"$school\",\"primary/secondari education\",\"\",\"\"]]}"
g commit -qm "one letter from an allowed value"
expect fail "a value one letter from an allowed one" main near-miss

g switch -qc linkedin main
put_gz data/catalog/boards-v1.json.gz "{\"rows\":[[\"join\",\"$board\",\"$(random 14 'a-z0-9') EXAMPLE\",\"\",\"\",\"\"]]}"
g commit -qm "an unreviewed value where an allowed one appears"
expect fail "another value in an allowed value's place" main linkedin

g switch -q main
expect fail "full scan reads branches that are not checked out"

for branch in left right; do
  g switch -qc "$branch" main
  put "$branch.txt" "$branch"
  g commit -qm "$branch"
done
g switch -qc octopus main
g merge -q --no-ff --no-edit left right >/dev/null 2>&1 || true
put evil.ts "const token = \"$fake\";"
g commit -q --amend --no-edit
if [ "$(g rev-list --min-parents=3 --count HEAD)" = 1 ]; then
  expect fail "fake token added by an octopus merge" main octopus
else
  echo "FAIL  octopus merge is refused: could not create the octopus merge" >&2
  failures=$((failures + 1))
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures secret-scan self-test case(s) failed" >&2
  exit 1
fi
echo "all secret-scan self-test cases passed"
