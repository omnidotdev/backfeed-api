---
"@omnidotdev/backfeed-api": patch
---

Content moderation sends `SAY_LESS_API_KEY` to Say Less in the `x-api-key` header, so moderation keeps working once Say Less requires API keys. A warning is logged on boot when `SAY_LESS_URL` is set without a key
