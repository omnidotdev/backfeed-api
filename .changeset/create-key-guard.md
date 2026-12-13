---
"@omnidotdev/backfeed-api": patch
---

Creates can no longer make rows for another user or point them at another workspace. `createAttachment` now requires the caller as the uploader and a file from the caller's own uploads, and `updateAttachment` no longer accepts `storageKey`. `createProjectStatusConfig` and `changePostStatus` only accept the workspace's own statuses, a reply must be on the same post as its parent comment, and `ingestSignal` only routes to the workspace's own projects. Posts no longer accept `duplicateOfId` or `clusterId`, which signal promotion sets. `createUser` is refused, since accounts are created at sign-in.
