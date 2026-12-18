---
"briansjobsearch-mcp": patch
---

Request timeouts now cover the response body. The per-request timer used to stop at headers, so a body that trickled in afterwards was bounded only by the overall deadline. It now covers the read, a stalled body fails with a `TimeoutError` that `httpText` retries, and a body nobody reads is cancelled when the timer expires. Unread 429 and 5xx bodies are cancelled before the retry backoff instead of holding their connection. Cancelling a `scan_site`, `expand_career_page`, `discover_wellfound`, `discover_hacker_news` or `discover_bluesky` call now aborts its requests in flight.
