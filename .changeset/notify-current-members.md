---
"@omnidotdev/backfeed-api": patch
---

Notifications about a post on a private project now only reach people who are still members of the workspace that owns it. Someone who upvoted, reported, commented on or was mentioned in a private post while a member no longer gets status emails or in-app notifications about it after leaving, and notifications they already had about it are hidden from their notification list and unread count. If membership cannot be checked, private posts send no notifications rather than risk reaching a former member. Public projects are unchanged.
