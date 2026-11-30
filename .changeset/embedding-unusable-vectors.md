---
"@omnidotdev/backfeed-api": patch
---

AI triage no longer spends the workspace's included AI allowance embedding blank feedback, and a malformed or zero embedding from the gateway now falls back to lexical dedupe instead of being stored on the signal or folded into a cluster
