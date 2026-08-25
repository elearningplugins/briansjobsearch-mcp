#!/bin/bash
# Extract board tokens from the Jobs-Dataset companies file.
#
# The `slug` column is the board token a board-expansion API needs. This pulls
# tokens for the platforms that publish a whole board in one request, which is
# what makes them worth sweeping.
#
#   ./board-tokens.sh                      # all board-publishing platforms
#   ./board-tokens.sh greenhouse           # one platform
#   ./board-tokens.sh greenhouse "united states"
#
# Writes JSON to stdout: [{"source":"greenhouse","token":"..."}, ...]
set -euo pipefail

PLATFORM="${1:-}"
COUNTRY="${2:-}"
CACHE=/tmp/companies.parquet
URL="https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/companies/companies.parquet"

[ -f "$CACHE" ] || curl -sL -m 300 -o "$CACHE" "$URL"
[ -x /tmp/pqenv/bin/python ] || { python3 -m venv /tmp/pqenv && /tmp/pqenv/bin/pip install -q pyarrow; }

/tmp/pqenv/bin/python - "$PLATFORM" "$COUNTRY" <<'PY'
import pyarrow.parquet as pq, json, sys, collections
platform = (sys.argv[1] or "").lower()
country  = (sys.argv[2] or "").lower()

# The dataset labels Ashby "ashbyhq". Getting this wrong silently drops 2,477
# boards, which is exactly the sort of miss this whole survey exists to prevent.
MAP = {"greenhouse": "greenhouse", "lever": "lever", "ashbyhq": "ashby"}

t = pq.read_table("/tmp/companies.parquet", columns=["ats", "slug", "country"])
ats, slug, ctry = (t[c].to_pylist() for c in ("ats", "slug", "country"))

seen, out = set(), []
for a, s, c in zip(ats, slug, ctry):
    if a not in MAP or not s:
        continue
    if platform and MAP[a] != platform and a != platform:
        continue
    if country and (c or "").lower() != country:
        continue
    key = (MAP[a], s)
    if key in seen:
        continue
    seen.add(key)
    out.append({"source": MAP[a], "token": s})

print(json.dumps(out))
sys.stderr.write(f"{len(out):,} tokens {dict(collections.Counter(o['source'] for o in out))}\n")
PY
