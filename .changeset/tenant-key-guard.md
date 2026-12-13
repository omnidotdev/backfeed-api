---
"@omnidotdev/backfeed-api": patch
---

Updates can no longer move a row to another workspace, project, post or owner. `projectId` is gone from the project link, tag, status config and post update inputs. `statusTemplateId` is gone from the status config update input, and `organizationId` from the status template update input. `postId`, `parentId` and `commentId` are gone from the comment, attachment, vote and reaction update inputs, and `userId` from the attachment update input. A failed authorization sync is now retried instead of dropped, and project create and delete keep their authorization tuples in sync.
