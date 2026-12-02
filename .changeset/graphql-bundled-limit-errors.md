---
"@omnidotdev/backfeed-api": patch
---

GraphQL queries refused for being too expensive or too deep now really get the readable limit error in production (the previous fix only covered the unbundled dev server).
