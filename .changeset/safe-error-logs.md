---
"@omnidotdev/backfeed-api": patch
---

Server logs and traces no longer record a user's email and name, a post's title and description, or an inbound feedback email when a database query fails. Failures are recorded by the database's own error, without the query's parameters.
