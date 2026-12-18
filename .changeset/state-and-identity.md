---
"briansjobsearch-mcp": patch
---

Postings in any script keep their identity, shared state no longer loses writes, and long sweeps stay responsive. Company, title and location are normalized with Unicode letters, numbers and marks, so two Japanese postings at different employers are no longer folded into one job, and an identity that normalizes to nothing never groups postings in deduplication, location-spread collapsing or the sweep stream. Appends to the learned-boards and role-family files now take the same lock compaction holds, so a line written by another session while a compaction runs is kept, and a state file that exists but cannot be read is left untouched rather than rebuilt from nothing. A duplicate arriving in a sweep no longer walks every key the stream holds; a merge repoints only the merged slots' keys.
