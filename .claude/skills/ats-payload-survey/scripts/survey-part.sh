#!/bin/bash
N=$1
B="https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket/resolve/data/full"
curl -sL -m 900 -o /tmp/fullN.parquet "$B/part-$N.parquet" || exit 1
/tmp/pqenv/bin/python - "$N" <<'PY'
import pyarrow.parquet as pq, json, collections, sys
N=sys.argv[1]
f=pq.ParquetFile("/tmp/fullN.parquet")
print(f"### part-{N}: {f.metadata.num_rows:,} rows, {f.metadata.num_row_groups} row groups")
keys=collections.defaultdict(collections.Counter); tot=collections.Counter()
for rg in range(f.metadata.num_row_groups):
    t=f.read_row_group(rg, columns=["id","entire_json"])
    for i,j in zip(t["id"].to_pylist(), t["entire_json"].to_pylist()):
        ats=i.split(":",1)[0] if i and ":" in i else "?"
        tot[ats]+=1
        try: d=json.loads(j) if isinstance(j,str) else j
        except: continue
        if isinstance(d,dict):
            for k,v in d.items():
                if v not in (None,"",[],{}): keys[ats][k]+=1
for ats,c in tot.most_common():
    print(f"\n=== {ats}  ({c:,} postings)")
    dateish=[(k,n) for k,n in keys[ats].items() if any(w in k.lower() for w in ["date","posted","created","published","opened","start"])]
    payish=[(k,n) for k,n in keys[ats].items() if any(w in k.lower() for w in ["salary","compensation","pay","wage","rate"])]
    remoteish=[(k,n) for k,n in keys[ats].items() if any(w in k.lower() for w in ["remote","telecommute","workplace"])]
    for label,grp in [("DATE",dateish),("PAY",payish),("REMOTE",remoteish)]:
        if grp: print(f"   {label:<7}", ", ".join(f"{k}({n/c*100:.0f}%)" for k,n in sorted(grp,key=lambda x:-x[1])[:6]))
PY
rm -f /tmp/fullN.parquet
