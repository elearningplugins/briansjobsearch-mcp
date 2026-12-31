---
"briansjobsearch-mcp": patch
---

Gem is now a fully readable platform. `expand_boards` reads whole Gem boards through Gem's public job board API, and a company name can now be matched to a Gem board. `verify_jobs` takes a Gem posting's publish time, place and remote, hybrid or on-site status from that API and the employer's name from the board page, instead of using the job title as the company. A Gem posting the API no longer has is rejected as closed, even though its page still loads.
