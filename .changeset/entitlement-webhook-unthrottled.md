---
"@omnidotdev/backfeed-api": patch
---

Entitlement updates from Aether are no longer throttled. The signed `/webhooks/entitlements` route is exempt from the per-IP rate limit, so a burst of deliveries from the event worker no longer fails with 429 and leaves plan changes waiting on retries; every other route keeps its limit.
