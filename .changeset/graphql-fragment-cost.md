---
"@omnidotdev/backfeed-api": patch
---

GraphQL queries are no longer rejected as too expensive or too deep just for being written with fragments: a fragment now counts the same as the fields it selects
