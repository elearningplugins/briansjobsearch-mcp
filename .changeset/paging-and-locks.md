---
"briansjobsearch-mcp": patch
---

Incremental `sweep_results` pages are cut at whole revisions and always try the first whole revision on its own, so a page that fits is no longer refused as too large (changes at revisions 1, 1 and 2 used to be tried as three, then one, which snapped back to none). Shared state files are written only while holding their lock: a line that cannot get the lock within 100 ms waits in memory and is written once the lock is free, instead of blocking for two seconds and then writing anyway, where a compaction's rename could erase it. Each lock records its holder, a holder removes only its own lock, a stale lock is moved aside before it is cleared, and a compaction whose lock was taken over does not replace the file.
