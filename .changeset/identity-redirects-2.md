---
"briansjobsearch-mcp": patch
---

Posting identity is stricter. A Workday reference such as `QA-Engineer_JR-0042` is read whole, so it no longer matches `REQ-0042`. A path id is scoped to its tenant, so two Dayforce tenants sharing a number stay separate. Two employer pages whose ids come from different issuers no longer merge, while an aggregator repost still folds into the posting it copies. A JOIN posting's id is the number its slug starts with, so a renamed slug such as `8123456-qa-engineer-2` is the same posting. A redirect that drops the posting id to a page whose closure notice sits beside the title, such as "This position has been filled", is now closed rather than unconfirmed.
