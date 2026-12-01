---
"@omnidotdev/backfeed-api": patch
---

Entitlement updates from Aether are no longer throttled. A delivery to `/webhooks/entitlements` that carries its signature and a body of at most 64KB is exempt from the per-IP rate limit, so a burst of deliveries from the event worker no longer fails with 429 and leaves plan changes waiting on retries. A request without a signature is refused before its body is read, and every other request, including any to that route with no signature or a larger body, keeps its limit.
