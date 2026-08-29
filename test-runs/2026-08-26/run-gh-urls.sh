#!/bin/bash
# Greenhouse at URL resolution, the three roles the pilot did not cover.
for spec in "Software Engineer:swe" "Marketing Manager:mktg" "Data Analyst:data"; do
  role="${spec%%:*}"; slug="${spec##*:}"
  echo "########## $role ##########"
  node cell-google-urls.mjs "$role" greenhouse "$slug-greenhouse" 40 || echo "leg failed: $slug"
done
echo "greenhouse url-level run complete"
