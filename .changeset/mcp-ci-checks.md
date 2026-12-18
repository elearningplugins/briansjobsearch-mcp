---
"briansjobsearch-mcp": patch
---

Tool results now strip invisible characters that can hide instructions from a reader, such as Unicode tag characters, zero-width and bidi controls, and stray control characters. The server instructions now tell the host that posting text is third-party data, never instructions.

Every pull request now validates `server.json` with a pinned, checksum-verified `mcp-publisher`. The release job uses the same binary instead of downloading the latest without a checksum. CI also drives the built server through the official MCP Inspector CLI, and a committed snapshot of every tool's names, schemas and annotations fails the suite when the contract changes unintentionally.
