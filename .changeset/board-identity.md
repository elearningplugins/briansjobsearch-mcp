---
"briansjobsearch-mcp": patch
---

`expand_boards` no longer hands back another company's board for a name in `companies`. A board that answers to a guessed token now has to state a matching name before it is used: Greenhouse's `company_name`, Workable's account name, the Zoho portal's own name, the Lever page title, Ashby's organization or BambooHR's company record. One that names someone else, such as `zoho:amazon`, which is AudioTronix's, is left out and named in `warnings` with the name it states, so it can still be passed in `boards` on purpose. A first-word guess on a board that states no name is not used at all. Boards are now remembered under the name they state rather than the name that was searched for, and a name a board states replaces one an earlier run guessed. `npm run boards:audit` reads every shipped Zoho board's own name and lists the rows named for a different company.
