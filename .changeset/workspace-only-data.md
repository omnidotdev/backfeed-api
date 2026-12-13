---
"@omnidotdev/backfeed-api": patch
---

Signals, the clusters built from them, and each project's inbound email key are now visible only to members of the project's workspace, on public projects too. A signal holds raw feedback, such as an inbound email's body and sender, and the key is the project's inbound address. `projectByInboundEmailKey` is gone, and projects can no longer be filtered or sorted by the key, or filtered or sorted by their signals and clusters. Posting, commenting, voting, reacting, tagging and attaching files on a private project now require membership in its workspace; public projects keep accepting these from anyone signed in. The authorization tuple export at `/authz/tuples` now requires the authorization service key in `x-service-key`.
