---
"briansjobsearch-mcp": patch
---

Search accuracy fixes from the pre-publication review:

- **Pay:** Ashby pay now comes only from the same opening's own record. Before, a role with no stated pay could inherit the pay of another opening with the same title. Greenhouse verification reads pay from the whole description, so pay stated at the end of a long posting is no longer lost.
- **Freshness after Workday details:** when a Workday detail page dates a posting outside the requested window, the posting is now dropped and the result list is refilled. Results are sorted with undated postings last.
- **Dates:** vendor-index postings dated more than an hour ahead are dropped instead of being reported at high confidence. A Greenhouse posting without `first_published` is undated; its last-edit time is no longer used as its publication date. `verify_jobs` applies `drop_undated` even when `freshness_hours` is 0.
- **Role widening:** a catalog sweep resolves its roles once. A literal sweep (`widen_roles: false`) no longer matches adjacent titles, and the default sweep no longer widens twice. `find_jobs` passes `role_breadth` through to board expansion.
- **Plans:** `plan_search` lists every platform `expand_boards` can read, so Workday is no longer reported as missing from the catalog. It leaves out the catalog step when the catalog is off, or when none of the named sources has catalog rows, instead of returning an empty source list that would select every row.
- **Report:** undated postings stay visible whichever time filter is selected. A job passed without an `id` gets its own reviewed checkbox state.
