---
"briansjobsearch-mcp": patch
---

Deduplication no longer loses separate requisitions. When two postings on the employer's own ATS share a company, title and location, the row kept lists the other links in `alternate_urls`, and the report links each one. Careers-page mirrors and aggregator reposts still fold in silently. A company named in `companies` is now exempt from the many-locations collapse, so the warning's advice to name the company shows every location.
