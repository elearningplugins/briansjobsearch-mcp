---
"briansjobsearch-mcp": patch
---

A posting takes its details only from markup for that posting. Markup whose link or title names a different job is ignored, and a link that now redirects to another job no longer takes on that job's title or date.

A link is confirmed only when the job appears in text a reader can see, so a job title inside a script no longer counts. A page headed "Sign in to apply for QA Engineer" is treated as a sign-in page. Dayforce apply links now show their posting date.

`find_jobs` applies its time limit to every step, including Wellfound checks. It returns what it read in time and says what it did not reach.

Workday postings with the same title are each checked before they are grouped, so an old requisition cannot hide a new one. A board whose later page is empty, broken or refused keeps the jobs already read and is reported as read in part. Jobs "Posted Today" no longer sort below day-old jobs late in the UTC day.

A careers page date with no time stays a day and is no longer marked high confidence. Reports count a day-only date from the past 24 hours up, never in "Past Hour" or other shorter windows.
