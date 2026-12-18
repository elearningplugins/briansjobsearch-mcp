---
"briansjobsearch-mcp": patch
---

Two server sessions no longer lose each other's learned boards or family matches. When the learned-boards or matched-boards file passes its cap, compaction now takes a lock, re-reads the file from disk, merges in this process's entries, and replaces the file atomically. It used to rewrite the file from one process's memory, dropping lines another session had appended. A lock left by a crashed process is cleared after a minute. New state files and directories are created owner-only.
