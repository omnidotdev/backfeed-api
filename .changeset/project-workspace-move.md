---
"@omnidotdev/backfeed-api": patch
---

`updateProject` now refuses a patch that changes a project's `organizationId` ("Projects cannot be moved to another workspace"). Previously the permission check covered only the project's current workspace, so a project could be moved into a workspace the caller does not belong to and past that workspace's project limit. A patch that repeats the current workspace is still accepted
