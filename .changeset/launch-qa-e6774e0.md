---
"briansjobsearch-mcp": patch
---

Fix the e6774e0 launch QA findings. A development allowance, stipend, reimbursement or bonus is no longer reported as salary. "Pune, IN" and other known Indian cities read as India rather than Indiana, and Workday's stated requisition country now outranks a two-letter guess. Verified links take the catalog's employer name when the platform gives none or only its board ID (ADP, "bjakcareer"), and escaped descriptions no longer show "&amp;". One Oracle requisition under several site names, or one Workday posting under a differently cased site name, is now one row. GoHire postings past their stated expiry are left out and the rest are dated from their pages. Titles from another engineering discipline and postings without the requested skills rank lower. Reports label an estimated date "date estimated" instead of "date unknown". Learned-board exports skip case variants of shipped boards, and the CLI refuses an empty item in a comma-separated list.
