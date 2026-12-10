---
"@omnidotdev/backfeed-api": patch
---

The API no longer checks a feature flag for maintenance mode, and `FLAGS_API_HOST` / `FLAGS_CLIENT_KEY` are no longer read. Maintenance mode is now switched on at the platform edge, which serves the maintenance page without reaching the API
