---
"briansjobsearch-mcp": patch
---

Fix `find_jobs` failing in clients that validate tool results. Published output schemas forbade fields the server returned, so every ordinary search was rejected with "Structured content does not match the tool's output schema". Output schemas now allow additional fields.
