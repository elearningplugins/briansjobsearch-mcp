---
"briansjobsearch-mcp": patch
---

Fix the sixth staff review's findings. US towns named after foreign cities (Dublin, OH; Paris, TX; Athens, GA) are American again, so a location search no longer drops them as abroad, while Pune, IN and other Indian cities still read as India. GoHire and Breezy dates read from a posting page keep day precision, so a day-only date is medium confidence and cannot pass a window under 24 hours. Wellfound reports every matching posting it found, says when some were cut before verification, and marks its sweep leg capped. Every sweep leg now applies the caller's `widen_roles` and `role_breadth`, so "near" leaves hardware test roles out on Wellfound and the cross-company indexes as it does on the catalog, and a full sweep widens at the requested breadth. The sweep stream indexes each posting's stated id, so a second link to one requisition is a duplicate however the links arrive. A sweep polled after it expired is reported as expired rather than unknown.
