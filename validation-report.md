# Validation report

Generated 2026-08-23T18:01:34.971Z · provider `chrome:google`

Ground truth is the union of results behind every per-ATS search link
briansjobsearch.com generates for the same query. See METHODOLOGY.md.

## Summary

| Query | Shape | BJS jobs | MCP jobs | Recall | Dead links | Freshness (high conf.) |
| --- | --- | --- | --- | --- | --- | --- |
| common-role-remote-us | common | 65 | 21 | 21.5% | 0.0% | n/a |

## Acceptance bar

| Metric | Bar | Actual | Result |
| --- | --- | --- | --- |
| Recall on common roles | >= 70.0% | 21.5% | FAIL |
| Dead-link rate | <= 5.0% | 0.0% | PASS |
| Freshness accuracy (high confidence) | >= 90.0% | n/a | no data |

## Per-query detail

### common-role-remote-us

- BJS oracle: 65 jobs from 38 searches (1 blocked or empty)
- MCP returned: 21; matched 14 of the oracle set
- High-confidence timestamps: 0

**Missed by the MCP** (fix the query pattern or source coverage for these):

- `greenhouse` Staff Software Engineer, Voice AI Platform — https://job-boards.greenhouse.io/toast/jobs/8131117
- `greenhouse` Software Engineer, Payments — https://job-boards.greenhouse.io/airbnb/jobs/8146265
- `greenhouse` Software Engineer, Test Infrastructure (Application Software) — https://job-boards.greenhouse.io/spacex/jobs/8585072002?gh_jid=8585072002&gh_src=Blind
- `greenhouse` Software Development Engineer, Digital Assets & Web3 — https://job-boards.greenhouse.io/drivewealth/jobs/7781508003?gh_jid=7781508003&ref=levels.fyi&utm_source=levels.fyi
- `greenhouse` Job Application for Principal Software Engineer at Imagine ... — https://job-boards.greenhouse.io/imaginepediatrics/jobs/4724139005
- `greenhouse` Python - Ubuntu Pro client - graduate level at Canonical — https://job-boards.greenhouse.io/canonicaljobs/jobs/6908738
- `lever` Lone Wolf Technologies - Software Engineering Manager . ... — https://jobs.lever.co/lwolf/bb194147-dcfb-4520-907f-22110ff3f3ef/apply?lever-origin=applied&lever-source%5B%5D=BuiltInNationwide
- `lever` Senior Security Engineer - Gauntlet — https://jobs.lever.co/gauntlet/5df7d87c-08df-475b-8328-bf2b8169030e
- `lever` AHEAD - Principal Solution Architect — https://jobs.lever.co/thinkahead/9e42dbe2-f93e-4528-9bae-399ba6554418
- `lever` Wade Trim - Natural Gas Project Manager - # 2981 — https://jobs.lever.co/wadetrim/a33b7d25-f1a6-40d2-a86b-9b460ab799ad

**Found beyond the oracle** (coverage upside, or noise — inspect):

- `smartrecruiters` Executive Assistant at ServiceNow — https://jobs.smartrecruiters.com/ServiceNow/744000144165679-sr-executive-assistant
- `oracle` Domain Engineer - PowerEdge XE - Oklahoma City, Oklahoma at Dell — https://iawmqy.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/careers/requisitions/job/298049
- `oracle` Vanuatu: Infield Mentor (12-month Fixed-Term) at Church — https://epej.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/ChurchEmployment/job/375422/?via=https%25252525253A%25252525252F%25252525252Fwww.internshipshq.com
- `workatastartup` Software Engineer, Applications at Weave Robotics(S24) at workatastartup — https://www.workatastartup.com/jobs/105878
- `other-ats` Technology at community — https://community.successfactors.com/t5/technology/ct-p/technology
- `web` Software Development Engineer, Compute Platform at en us — https://jobs.apple.com/en-us/details/200678571-3337/software-development-engineer-compute-platform?team=SFTWR
- `web` Software at go — https://jobs.deere.com/go/Software/6675300/

**Run warnings:**

- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge cleared, search resumed.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge cleared, search resumed.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge cleared, search resumed.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge was not solved in time; results for this run are incomplete.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge was not solved in time; results for this run are incomplete.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge was not solved in time; results for this run are incomplete.
- google showed a CAPTCHA or rate-limit challenge. It is open in the browser window on your screen — solve it there and the search will carry on by itself. Waiting up to 600s.
- google challenge was not solved in time; results for this run are incomplete.
- The chrome:google search provider rate-limited or challenged 3 of 38 queries; coverage for this run is incomplete.
- Sources with no usable results this run: icims, workable, workday.
- 17 posting(s) carry no trustworthy timestamp; they are returned with posted_at: null and freshness_confidence: "low" so you can judge them yourself.

