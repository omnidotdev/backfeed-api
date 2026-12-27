---
"@omnidotdev/backfeed-api": patch
---

When an Omni account is deleted, Backfeed now remembers the deletion, so the account's user is not created again afterwards. The account a user belongs to can no longer be changed with `updateUser`.
