---
"briansjobsearch-mcp": patch
---

Sweeps no longer read a board first just because it carried the role more than a quarter ago. A board that keeps matching stays at the front, and older records are dropped from the memory file when it is next rewritten.
