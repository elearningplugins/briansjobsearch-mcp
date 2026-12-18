---
"briansjobsearch-mcp": patch
---

The server stops its network activity when it should. Closing stdin or sending `SIGINT`, `SIGTERM` or `SIGHUP` now stops every sweep, aborts requests in flight, refuses new ones and exits within two seconds; before, a sweep kept fetching for a client that had gone. A request cancelled while queued for a busy host now leaves the queue at once and hands any slot it was granted to the next request, instead of stranding the request behind it. A sweep with `include_unclassified: false` is no longer served by a running broad sweep, or the reverse. A new hidden `cancel_sweep` tool stops one sweep for hosts that keep a server alive.
