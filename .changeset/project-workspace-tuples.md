---
"@omnidotdev/backfeed-api": patch
---

Projects now register with the authorization service through their workspace, in the shape it accepts, instead of a link it refused. Failed registrations waiting in the retry queue are resent in the new shape, and `bun authz:retry-dead` puts records that ran out of retries back in line.
