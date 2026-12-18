---
"briansjobsearch-mcp": patch
---

Reliability fixes from the pre-publication review:

- **Outages:** a failed search is no longer reported as an empty one. When every search query fails or is refused, `find_jobs` says the search did not complete, and when some fail it says coverage is incomplete. A fallback chain whose providers all error now raises the error instead of returning nothing. `expand_boards` no longer says "no postings matched" about boards it could not read.
- **Sweep IDs:** an empty `find_jobs` result still carries `meta.sweep.id` and the other legs' metadata, so a client never has to parse the ID out of a warning.
- **Catalog sweeps:** boards on a page that fails are counted in `boards_failed`. A catalog leg with failed boards, or boards still refused with HTTP 429, reports `capped` with the reason instead of `complete`.
- **Paging:** when a single sweep job is too large for the result limit, `sweep_results` returns an error naming its cursor. It used to return an empty page whose cursor skipped every unseen job.
- **Cancellation:** a nested time budget now also stops when the caller's own cancellation fires, and the reverse.
- **Malformed records:** a posting whose title or link is not text is skipped and counted. Before, one such record threw away its whole board and page.
- **URL limit:** `verify_jobs` applies its 100-URL limit before resolving any hostname.
